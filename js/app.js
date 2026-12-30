/* J2M Prints Ops — plain JS, no build step.
   Data lives in the artifact database (db) when signed in; receipt photos and previews in assets.
   Claude features use the viewer's own claude.ai account through the sample capability. */
(function () {
  'use strict';

  // ---------- helpers ----------
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const peso = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP', maximumFractionDigits: 0 });
  const fmt = (n) => peso.format(Math.round(Number(n) || 0));
  const today = () => new Date().toISOString().slice(0, 10);
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const monthKey = (d) => (d || '').slice(0, 7);
  const monthLabel = (k) => { const [y, m] = k.split('-'); return new Date(+y, +m - 1, 1).toLocaleString('en-PH', { month: 'short', year: 'numeric' }); };
  const daysSince = (iso) => Math.floor((Date.now() - new Date(iso).getTime()) / 864e5);
  let toastT; const toast = (m) => { const t = $('toast'); t.textContent = m; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 2600); };
  const copy = async (text, statusEl) => { try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { if (statusEl) statusEl.textContent = 'Copy blocked. Select the text and copy manually.'; } };

  const STATUSES = [
    { k: 'inquiry', l: 'Inquiry' }, { k: 'quoted', l: 'Quoted' }, { k: 'images', l: 'Images in' },
    { k: 'printing', l: 'Printing' }, { k: 'framing', l: 'Framing' }, { k: 'ready', l: 'Ready' },
    { k: 'delivered', l: 'Delivered' }, { k: 'cancelled', l: 'Cancelled' },
  ];
  const statusLabel = (k) => (STATUSES.find((s) => s.k === k) || STATUSES[0]).l;
  const OPEN = (o) => !['delivered', 'cancelled'].includes(o.status);

  const DEFAULT_SETTINGS = {
    name: 'J2M Prints', payinfo: '', deposit: 50, leadtime: 7, minpx: 2400,
    apiKey: '', model: 'claude-sonnet-5-6',
    root: '~/Pictures/J2M Orders', subfolders: '01 Raw, 02 Edited, 03 Print-ready, 04 Proof photos',
    sizes: ['A4', '8x10', '11x14', '12x18', '16x20', '18x24', '20x30', '24x36'],
    packages: ['Print only', 'Print + Frame', 'Print + Frame + Glass'],
    prices: {},
    templates: {
      quote: 'Hi {name}! Thanks for reaching out to J2M Prints. 😊\n\nHere\'s your quote:\n{items}\nTotal: {total}\n\nTo start, we need a {depositpct}% deposit ({deposit}). {payinfo}\n\nTurnaround is about {leadtime} days after we receive your images and deposit. Let me know if you\'d like to proceed!',
      images: 'Hi {name}! To get the sharpest print, please send your photos as original files (not screenshots). For {items}, the image should be at least {minpx}px on the long side. You can send them here or via Google Drive link. Thank you!',
      paid: 'Hi {name}, payment received, thank you! 🙏 Your order is now in production. We\'ll update you once it\'s ready. Remaining balance: {balance}.',
      ready: 'Hi {name}! Great news, your order is ready. 🖼️ Remaining balance: {balance}. Let us know your preferred pickup/delivery schedule.',
    },
  };

  // ---------- state ----------
  const S = { orders: {}, payments: {}, expenses: {}, settings: null, loaded: { orders: false, payments: false, expenses: false }, view: 'dashboard', range: 'month', rkind: '', editing: null };
  let db = null, assets = null, sample = null, downloads = null, user = null, canWrite = true, local = false, assetUrl = (id) => '/_blob/' + id;

  // ---------- storage layer ----------
  const LS = 'j2m-ops-local';
  function loadLocal() { try { const d = JSON.parse(localStorage.getItem(LS) || '{}'); S.orders = d.orders || {}; S.payments = d.payments || {}; S.expenses = d.expenses || {}; S.settings = Object.assign({}, DEFAULT_SETTINGS, d.settings || {}); } catch { S.settings = Object.assign({}, DEFAULT_SETTINGS); } }
  function saveLocal() { try { localStorage.setItem(LS, JSON.stringify({ orders: S.orders, payments: S.payments, expenses: S.expenses, settings: S.settings })); } catch { /* ignore */ } }

  async function put(col, obj) {
    obj.updatedAt = new Date().toISOString();
    if (db) { await db.doc(col + '/' + obj.id).set(obj); }
    else { S[col][obj.id] = obj; saveLocal(); renderAll(); }
  }
  async function del(col, id) {
    if (db) { await db.doc(col + '/' + id).delete(); }
    else { delete S[col][id]; saveLocal(); renderAll(); }
  }
  async function saveSettings(s) {
    S.settings = s;
    if (db) { await db.doc('settings/main').set(s); } else { saveLocal(); }
    renderAll();
  }

  function subscribe() {
    const timer = setTimeout(() => { if (!S.loaded.orders) banner('Taking a while to load your data. Check your connection; the page will fill in when it responds.'); }, 10000);
    for (const col of ['orders', 'payments', 'expenses']) {
      db.collection(col).onSnapshot((snap) => {
        const next = {}; snap.docs.forEach((d) => { const x = d.data(); next[x.id || d.id] = x; });
        S[col] = next; S.loaded[col] = true; clearTimeout(timer); banner(null); renderAll();
      }, (err) => { console.error(err); banner('Could not read ' + col + ': ' + (err.message || err)); });
    }
    db.doc('settings/main').onSnapshot((snap) => { S.settings = Object.assign({}, DEFAULT_SETTINGS, snap.exists ? snap.data() : {}); renderSettingsForm(); renderAll(); });
  }

  function banner(msg) { const b = $('banner'); b.hidden = !msg; b.textContent = msg || ''; }

  // ---------- derived ----------
  const list = (col) => Object.values(S[col]);
  const orderPayments = (id) => list('payments').filter((p) => p.orderId === id);
  const orderCosts = (id) => list('expenses').filter((e) => e.orderId === id);
  const paid = (o) => orderPayments(o.id).reduce((a, p) => a + (+p.amount || 0), 0);
  const balance = (o) => Math.max(0, (o.total || 0) - paid(o));
  const sum = (arr) => arr.reduce((a, x) => a + (+x.amount || 0), 0);
  function itemsText(o) { return (o.items || []).map((i) => `${i.qty}× ${i.size} ${i.package}${i.unit ? ' @ ' + fmt(i.unit) : ''}`).join('\n'); }
  function orderFolder(o) {
    const s = S.settings; const year = (o.createdAt || today()).slice(0, 4);
    const safe = (o.customer || 'Customer').replace(/[\\/:*?"<>|]+/g, '').trim();
    return `${s.root.replace(/\/$/, '')}/${year}/${o.no} ${safe}`;
  }
  function inRange(dateIso) {
    if (S.range === 'all') return true;
    const d = new Date(); let y = d.getFullYear(), m = d.getMonth();
    if (S.range === 'last') { m -= 1; if (m < 0) { m = 11; y -= 1; } }
    return monthKey(dateIso) === `${y}-${String(m + 1).padStart(2, '0')}`;
  }

  // ---------- routing ----------
  const VIEWS = ['dashboard', 'orders', 'money', 'receipts', 'assistant', 'settings'];
  function route() {
    const v = location.hash.replace('#', ''); S.view = VIEWS.includes(v) ? v : 'dashboard';
    VIEWS.forEach((x) => { $('view-' + x).hidden = x !== S.view; });
    document.querySelectorAll('#tabs a').forEach((a) => a.classList.toggle('on', a.dataset.view === S.view));
    $('main').scrollTop = 0;
    if (S.view === 'dashboard' && S.settings) renderDashboard();
  }
  addEventListener('hashchange', route);

  // ---------- render: dashboard ----------
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  function prevRangeFilter() {
    if (S.range === 'all') return () => false;
    const d = new Date(); let y = d.getFullYear(), m = d.getMonth() - (S.range === 'last' ? 2 : 1); while (m < 0) { m += 12; y -= 1; }
    const k = `${y}-${String(m + 1).padStart(2, '0')}`; return (iso) => monthKey(iso) === k;
  }
  function renderDashboard() {
    const pays = list('payments').filter((p) => inRange(p.date));
    const exps = list('expenses').filter((e) => inRange(e.date));
    const collected = sum(pays), spent = sum(exps), profit = collected - spent;
    const prevF = prevRangeFilter(); const prevCollected = sum(list('payments').filter((p) => prevF(p.date)));
    $('k-collected').textContent = fmt(collected);
    const dl = $('k-delta'); if (prevCollected > 0 && S.range !== 'all') { const pct = Math.round(((collected - prevCollected) / prevCollected) * 100); dl.hidden = false; dl.textContent = (pct >= 0 ? '▲ ' : '▼ ') + Math.abs(pct) + '%'; dl.classList.toggle('neg', pct < 0); } else dl.hidden = true;
    $('k-expenses').textContent = fmt(spent); $('k-expenses-sub').textContent = String(exps.length);
    $('k-profit').textContent = fmt(profit); $('k-margin').textContent = collected ? Math.round((profit / collected) * 100) + '% margin on ' + fmt(collected) + ' collected' : 'No payments in this period yet';
    const open = list('orders').filter(OPEN); $('k-open').textContent = String(open.length); $('k-receivable').textContent = fmt(open.reduce((a, o) => a + balance(o), 0));

    // collected by method
    const byM = {}; pays.forEach((p) => { byM[p.method || 'Other'] = (byM[p.method || 'Other'] || 0) + (+p.amount || 0); });
    const colors = [css('--green'), css('--blue'), css('--pink'), css('--amber'), css('--muted')];
    const mb = $('methodBars'); mb.innerHTML = '';
    let ents = Object.entries(byM).sort((a, b) => b[1] - a[1]);
    for (const m of ['GCash', 'Bank transfer', 'Cash']) if (ents.length < 3 && !ents.find((e) => e[0] === m)) ents.push([m, 0]);
    ents.slice(0, 4).forEach(([k, v], i) => { const d = document.createElement('div'); d.className = 'bar'; d.innerHTML = `<span>${esc(k)}</span><span class="v">${fmt(v)}</span><span class="t"><i style="width:${collected ? Math.max(2, (v / collected) * 100) : 0}%;background:${colors[i % colors.length]}"></i></span>`; mb.appendChild(d); });
    const badge = $('hBadge');

    // funnel labels + chart
    const stages = STATUSES.filter((s) => !['framing', 'cancelled'].includes(s.k));
    const reached = stages.map((s, i) => list('orders').filter((o) => { const oi = STATUSES.findIndex((x) => x.k === o.status); return o.status !== 'cancelled' && oi >= STATUSES.findIndex((x) => x.k === s.k); }).length);
    const fl = $('funnelLabels'); fl.innerHTML = '';
    const sitting = stages.map((s) => list('orders').filter((o) => o.status === s.k || (s.k === 'printing' && o.status === 'framing')).length); const hot = sitting.indexOf(Math.max(...sitting));
    stages.forEach((s, i) => { const d = document.createElement('div'); d.className = i === hot && sitting[hot] ? 'hot' : ''; d.innerHTML = `<span>${esc(s.l === 'Images in' ? 'Images received' : s.l)}</span><b>${reached[i]}</b>`; d.addEventListener('click', () => { $('orderStatusFilter').value = s.k; location.hash = 'orders'; renderOrders(); }); d.style.cursor = 'pointer'; fl.appendChild(d); });
    drawFunnel(reached);

    // dots: orders created by weekday (last 8 weeks), expenses by weekday
    dots($('dotsOrders'), list('orders').map((o) => o.createdAt), 'Peak');
    dots($('dotsExpenses'), list('expenses').map((e) => e.date), 'Highest');

    // insight
    const margin = collected ? Math.round((profit / collected) * 100) : 0;
    const stuck = open.filter((o) => ['quoted', 'inquiry'].includes(o.status) && daysSince(o.updatedAt || o.createdAt) >= 2).length;
    if (!list('orders').length && !pays.length) { $('i-big').textContent = '—'; $('i-lead').textContent = 'Add your first order to see insights.'; $('i-text').textContent = 'This card tracks your margin, what is slowing orders down, and how collections compare with last month.'; }
    else {
      $('i-big').textContent = margin + '%';
      $('i-lead').textContent = collected ? `Margin ${margin >= 40 ? 'is healthy' : margin >= 20 ? 'is thin' : 'needs attention'} this period.` : 'No income recorded this period.';
      const parts = [];
      if (prevCollected > 0 && S.range !== 'all') parts.push(`Collections ${collected >= prevCollected ? 'up' : 'down'} ${fmt(Math.abs(collected - prevCollected))} vs the previous month.`);
      if (stuck) parts.push(`${stuck} order${stuck > 1 ? 's' : ''} waiting 2+ days for a deposit or quote; a follow-up usually recovers these.`);
      const recv = open.reduce((a, o) => a + balance(o), 0); if (recv) parts.push(`${fmt(recv)} is still uncollected across open orders.`);
      $('i-text').textContent = parts.join(' ') || 'Log costs per order to see which sizes and packages earn the most.';
    }
    [...$('i-prog').children].forEach((i, k) => i.classList.toggle('on', k < Math.max(1, Math.min(4, Math.ceil(margin / 25)))));

    // attention list
    const items = [];
    for (const o of list('orders')) {
      if (!OPEN(o)) continue;
      const age = daysSince(o.updatedAt || o.createdAt);
      if (o.status === 'quoted' && age >= 2) items.push({ o, c: 'c-quoted', t: `Quote sent ${age}d ago, no deposit yet`, k: 'Follow up' });
      if (['quoted', 'inquiry'].includes(o.status) && paid(o) > 0 && !o.imgReceived) items.push({ o, c: 'c-images', t: 'Deposit in, images not yet received', k: 'Ask for images' });
      if (o.due) { const left = Math.ceil((new Date(o.due) - Date.now()) / 864e5); if (left <= 2) items.push({ o, c: left < 0 ? 'c-cancelled' : 'c-images', t: left < 0 ? `Due ${-left}d ago` : left === 0 ? 'Due today' : `Due in ${left}d`, k: statusLabel(o.status) }); }
      if (o.status === 'ready' && balance(o) > 0) items.push({ o, c: 'c-ready', t: `Ready, balance ${fmt(balance(o))} unpaid`, k: 'Collect' });
      if (o.status === 'inquiry' && age >= 1) items.push({ o, c: 'c-inquiry', t: `Inquiry waiting ${age}d for a quote`, k: 'Send quote' });
    }
    const ul = $('attention'); ul.innerHTML = '';
    if (!items.length) ul.innerHTML = '<li class="empty">Nothing urgent.</li>';
    badge.hidden = !items.length; badge.textContent = String(items.length);
    items.slice(0, 8).forEach((it) => { const li = document.createElement('li'); li.innerHTML = `<span class="dot ${it.c}"></span><span><b>${esc(it.o.customer)}</b> · ${esc(it.t)}</span><small>${esc(it.k)}</small>`; li.addEventListener('click', () => openOrder(it.o.id)); ul.appendChild(li); });
    drawPink();
  }

  function dots(el, dates, word) {
    const names = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']; const n = [0, 0, 0, 0, 0, 0, 0];
    dates.filter(Boolean).forEach((d) => { const w = (new Date(d).getDay() + 6) % 7; n[w]++; });
    const max = Math.max(1, ...n); const peak = n.indexOf(max); el.innerHTML = '';
    if (max > 0 && dates.length) { const t = document.createElement('span'); t.className = 'tag'; t.innerHTML = `${esc(word)}: <b>${names[peak]}</b>`; el.appendChild(t); }
    n.forEach((v, i) => { const c = document.createElement('div'); c.className = 'col' + (i === peak && v ? ' peak' : ''); const k = Math.max(1, Math.round((v / max) * 5)); for (let j = 0; j < k; j++) c.appendChild(document.createElement('i')); c.title = `${names[i]}: ${v}`; el.appendChild(c); });
  }

  function setupCanvas(c, H) { const W = c.clientWidth || 600; c.width = W * devicePixelRatio; c.height = H * devicePixelRatio; c.style.height = H + 'px'; const ctx = c.getContext('2d'); ctx.scale(devicePixelRatio, devicePixelRatio); return { ctx, W, H }; }
  function hatch(ctx, color, alpha) {
    const p = document.createElement('canvas'); p.width = p.height = 8; const x = p.getContext('2d'); x.strokeStyle = color; x.lineWidth = 1; x.globalAlpha = alpha || .38;
    x.beginPath(); x.moveTo(0, 8); x.lineTo(8, 0); x.moveTo(-2, 2); x.lineTo(2, -2); x.moveTo(6, 10); x.lineTo(10, 6); x.stroke(); return ctx.createPattern(p, 'repeat');
  }
  function drawFunnel(vals) {
    const c = $('funnel'); const { ctx, W, H } = setupCanvas(c, 200); const pad = { l: 40, r: 0, t: 10, b: 6 }; const n = vals.length; const cw = (W - pad.l) / n;
    const max = Math.max(5, ...vals); const yOf = (v) => pad.t + (H - pad.t - pad.b) * (1 - v / max);
    ctx.clearRect(0, 0, W, H); ctx.font = '10px Inter, sans-serif'; ctx.fillStyle = css('--muted'); ctx.strokeStyle = css('--line'); ctx.textAlign = 'right';
    const ticks = 4; for (let i = 0; i <= ticks; i++) { const v = Math.round((max * i) / ticks); const y = yOf(v); ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(W, y); ctx.stroke(); ctx.fillText(String(v), pad.l - 8, y + 3); }
    ctx.setLineDash([3, 3]); for (let i = 1; i < n; i++) { ctx.beginPath(); ctx.moveTo(pad.l + i * cw, pad.t); ctx.lineTo(pad.l + i * cw, H - pad.b); ctx.stroke(); } ctx.setLineDash([]);
    const blue = css('--blue'); const base = H - pad.b;
    vals.forEach((v, i) => {
      const x0 = pad.l + i * cw, y = yOf(v); const next = vals[i + 1] ?? v; const yn = yOf(next);
      ctx.fillStyle = hatch(ctx, blue); ctx.fillRect(x0, y, cw, base - y);
      const band = Math.min(base - y, 34); const g = ctx.createLinearGradient(0, y, 0, y + band); g.addColorStop(0, blue + 'e6'); g.addColorStop(1, blue + '00'); ctx.fillStyle = g; ctx.fillRect(x0, y, cw, band);
      ctx.fillStyle = blue; ctx.fillRect(x0 + 4, y - 1.5, cw - 8, 3);
      if (i < n - 1 && yn > y) { const s = ctx.createLinearGradient(x0 + cw - 14, 0, x0 + cw, 0); s.addColorStop(0, blue + '00'); s.addColorStop(1, blue + '33'); ctx.fillStyle = s; ctx.beginPath(); ctx.moveTo(x0 + cw - 14, y); ctx.lineTo(x0 + cw, yn); ctx.lineTo(x0 + cw, base); ctx.lineTo(x0 + cw - 14, base); ctx.closePath(); ctx.fill(); }
    });
  }
  function drawPink() {
    const c = $('pinkchart'); const { ctx, W, H } = setupCanvas(c, 160); const pad = { l: 4, r: 4, t: 26, b: 18 };
    const keys = []; const d = new Date(); for (let i = 5; i >= 0; i--) { const x = new Date(d.getFullYear(), d.getMonth() - i, 1); keys.push(`${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}`); }
    const vals = keys.map((k) => sum(list('payments').filter((p) => monthKey(p.date) === k)) - sum(list('expenses').filter((e) => monthKey(e.date) === k)));
    const max = Math.max(1000, ...vals.map(Math.abs)); const cw = (W - pad.l - pad.r) / keys.length; const base = H - pad.b; const yOf = (v) => pad.t + (base - pad.t) * (1 - Math.max(0, v) / max);
    const pink = css('--pink'); ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = hatch(ctx, pink, .45); ctx.beginPath(); ctx.moveTo(pad.l, base); vals.forEach((v, i) => { const x = pad.l + i * cw, y = yOf(v); ctx.lineTo(x, y); ctx.lineTo(x + cw, y); }); ctx.lineTo(W - pad.r, base); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = pink; ctx.lineWidth = 2; ctx.beginPath(); vals.forEach((v, i) => { const x = pad.l + i * cw, y = yOf(v); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); ctx.lineTo(x + cw, y); }); ctx.stroke();
    ctx.font = '10px Inter, sans-serif'; ctx.fillStyle = css('--muted'); ctx.textAlign = 'center'; keys.forEach((k, i) => ctx.fillText(monthLabel(k).split(' ')[0], pad.l + i * cw + cw / 2, H - 4));
    const pi = vals.indexOf(Math.max(...vals)); const tag = $('peaktag'); if (vals[pi] > 0) { tag.hidden = false; tag.textContent = fmt(vals[pi]); tag.style.left = `calc(${((pad.l + pi * cw + cw / 2) / W) * 100}% - ${tag.offsetWidth / 2 || 24}px)`; tag.style.top = Math.max(0, yOf(vals[pi]) - 24) + 'px'; } else tag.hidden = true;
  }
  function drawChart() { drawFunnel(STATUSES.filter((s) => !['framing', 'cancelled'].includes(s.k)).map(() => 0)); drawPink(); }

  // ---------- render: orders ----------
  function renderOrders() {
    const q = ($('orderSearch').value || '').toLowerCase(); const st = $('orderStatusFilter').value;
    const rows = list('orders').filter((o) => (!st || o.status === st) && (!q || [o.customer, o.no, o.contact, itemsText(o)].join(' ').toLowerCase().includes(q)))
      .sort((a, b) => (OPEN(b) - OPEN(a)) || (b.createdAt || '').localeCompare(a.createdAt || ''));
    const el = $('orderList'); el.innerHTML = '';
    if (!rows.length) { el.innerHTML = `<div class="empty">${list('orders').length ? 'No orders match.' : 'No orders yet. Click <b>+ New order</b> or paste a customer message in the Assistant.'}</div>`; return; }
    rows.forEach((o) => {
      const b = document.createElement('button'); b.className = 'orow'; const bal = balance(o);
      const ini = (o.customer || '?').trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase(); const hue = [...(o.customer || '')].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 360, 7);
      b.innerHTML = `<span class="av" style="--a1:hsl(${hue} 70% 62%);--a2:hsl(${(hue + 40) % 360} 70% 48%)">${esc(ini)}</span><span class="no">${esc(o.no)}</span><span><span class="cust">${esc(o.customer)}</span><span class="items">${(o.items || []).map((i) => `<span class="chipitem">${esc(i.qty)}× ${esc(i.size)} · ${esc(i.package)}</span>`).join('')}${o.due ? `<span class="chipitem">due ${esc(o.due)}</span>` : ''}</span></span><span class="pill s-${esc(o.status)}"><i></i>${esc(statusLabel(o.status))}</span><span class="amt ${bal > 0 && OPEN(o) ? 'due' : ''}"><b>${fmt(o.total)}</b><small>${bal > 0 ? 'balance ' + fmt(bal) : 'paid'}</small></span>`;
      b.addEventListener('click', () => openOrder(o.id)); el.appendChild(b);
    });
  }

  // ---------- render: money ----------
  function renderMoney() {
    const months = {}; const add = (k) => (months[k] = months[k] || { inc: 0, out: 0, n: 0 });
    list('payments').forEach((p) => { add(monthKey(p.date)).inc += +p.amount || 0; });
    list('expenses').forEach((e) => { add(monthKey(e.date)).out += +e.amount || 0; });
    list('orders').filter((o) => o.status === 'delivered').forEach((o) => { add(monthKey(o.deliveredAt || o.updatedAt)).n++; });
    const tb = $('plTable').querySelector('tbody'); tb.innerHTML = '';
    const keys = Object.keys(months).filter(Boolean).sort().reverse();
    if (!keys.length) tb.innerHTML = '<tr><td colspan="5" class="muted">Record a payment or expense to see profit here.</td></tr>';
    keys.forEach((k) => { const m = months[k]; const p = m.inc - m.out; tb.insertAdjacentHTML('beforeend', `<tr><td>${esc(monthLabel(k))}</td><td class="num">${fmt(m.inc)}</td><td class="num">${fmt(m.out)}</td><td class="num ${p >= 0 ? 'pos' : 'neg'}">${fmt(p)}</td><td class="num">${m.n}</td></tr>`); });

    const cat = $('expCatFilter'); const cats = [...new Set(list('expenses').map((e) => e.category))].sort();
    const cur = cat.value; cat.innerHTML = '<option value="">All categories</option>' + cats.map((c) => `<option ${c === cur ? 'selected' : ''}>${esc(c)}</option>`).join('');
    renderRows($('expenseList'), list('expenses').filter((e) => !cat.value || e.category === cat.value), 'expense');
    renderRows($('paymentList'), list('payments'), 'payment');
  }
  function renderRows(el, arr, kind) {
    el.innerHTML = ''; arr = arr.slice().sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    if (!arr.length) { el.innerHTML = `<div class="empty">No ${kind}s recorded.</div>`; return; }
    arr.slice(0, 60).forEach((x) => {
      const o = x.orderId && S.orders[x.orderId]; const b = document.createElement('button'); b.className = 'mrow';
      const th = x.receiptId ? `<img class="th" src="${esc(assetUrl(x.receiptId))}" alt="">` : `<span class="th">${kind === 'payment' ? 'IN' : 'OUT'}</span>`;
      b.innerHTML = `${th}<span><span class="what">${esc(kind === 'payment' ? (x.method || 'Payment') : (x.category || 'Expense'))}${x.note ? ' · ' + esc(x.note) : ''}</span><span class="meta">${esc(x.date)}${o ? ' · ' + esc(o.no) + ' ' + esc(o.customer) : ''}</span></span><span class="amt ${kind === 'payment' ? 'in' : 'out'}">${kind === 'payment' ? '+' : '−'}${fmt(x.amount)}</span>`;
      b.addEventListener('click', () => openMoney(kind, x)); el.appendChild(b);
    });
  }

  // ---------- render: receipts ----------
  function renderReceipts() {
    const all = [...list('payments').map((p) => ({ ...p, kind: 'payment' })), ...list('expenses').map((e) => ({ ...e, kind: 'expense' }))].filter((x) => x.receiptId && (!S.rkind || x.kind === S.rkind)).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    const g = $('receiptGrid'); g.innerHTML = '';
    if (!all.length) { g.innerHTML = '<div class="empty">No receipts yet. Attach a photo when you record a payment or expense.</div>'; return; }
    all.forEach((x) => {
      const o = x.orderId && S.orders[x.orderId]; const b = document.createElement('button'); b.className = 'rcard';
      b.innerHTML = `<img src="${esc(assetUrl(x.receiptId))}" alt="Receipt" loading="lazy"><div class="rc"><b>${x.kind === 'payment' ? '+' : '−'}${fmt(x.amount)}</b>${esc(x.date)} · ${esc(x.kind === 'payment' ? x.method : x.category)}${o ? '<br>' + esc(o.customer) : ''}</div>`;
      b.addEventListener('click', () => openMoney(x.kind, S[x.kind + 's'][x.id])); g.appendChild(b);
    });
  }

  // ---------- render: settings ----------
  function renderSettingsForm() {
    const s = S.settings; if (!s) return;
    $('s-apikey').value = s.apiKey || ''; $('s-model').value = s.model || 'claude-sonnet-5-6';
    $('s-name').value = s.name; $('s-payinfo').value = s.payinfo; $('s-deposit').value = s.deposit; $('s-leadtime').value = s.leadtime; $('s-minpx').value = s.minpx; $('s-root').value = s.root; $('s-subfolders').value = s.subfolders;
    ['quote', 'images', 'paid', 'ready'].forEach((k) => { $('t-' + k).value = s.templates[k]; });
    renderPriceTable(s); renderFolderPreview();
  }
  function renderPriceTable(s) {
    const t = $('priceTable'); t.querySelector('thead').innerHTML = '<tr><th>Size \\ Package</th>' + s.packages.map((p, i) => `<th><input type="text" data-pkg="${i}" value="${esc(p)}"> <button type="button" class="rm" data-rmpkg="${i}" title="Remove package">✕</button></th>`).join('') + '</tr>';
    t.querySelector('tbody').innerHTML = s.sizes.map((sz, i) => `<tr><td><input type="text" data-size="${i}" value="${esc(sz)}"> <button type="button" class="rm" data-rmsize="${i}" title="Remove size">✕</button></td>` + s.packages.map((p) => `<td><input type="number" min="0" data-price="${esc(p)}|${esc(sz)}" value="${s.prices[p + '|' + sz] ?? ''}" placeholder="—"></td>`).join('') + '</tr>').join('');
  }
  function renderFolderPreview() {
    const root = $('s-root').value || '~/J2M Orders'; const subs = ($('s-subfolders').value || '').split(',').map((x) => x.trim()).filter(Boolean);
    $('folderPreview').textContent = `${root}/\n└── 2026/\n    └── ORD-0012 Maria Santos/\n` + subs.map((x, i) => `        ${i === subs.length - 1 ? '└──' : '├──'} ${x}/`).join('\n');
  }
  function collectSettings() {
    const s = Object.assign({}, S.settings);
    s.apiKey = $('s-apikey').value.trim(); s.model = $('s-model').value.trim() || 'claude-sonnet-5-6';
    s.name = $('s-name').value.trim() || 'J2M Prints'; s.payinfo = $('s-payinfo').value.trim(); s.deposit = +$('s-deposit').value || 0; s.leadtime = +$('s-leadtime').value || 7; s.minpx = +$('s-minpx').value || 2400; s.root = $('s-root').value.trim() || '~/J2M Orders'; s.subfolders = $('s-subfolders').value.trim();
    s.templates = {}; ['quote', 'images', 'paid', 'ready'].forEach((k) => { s.templates[k] = $('t-' + k).value; });
    const pk = [...document.querySelectorAll('[data-pkg]')].map((i) => i.value.trim()); const sz = [...document.querySelectorAll('[data-size]')].map((i) => i.value.trim());
    const prices = {}; document.querySelectorAll('[data-price]').forEach((i) => { const [p, z] = i.dataset.price.split('|'); const np = pk[S.settings.packages.indexOf(p)] ?? p, nz = sz[S.settings.sizes.indexOf(z)] ?? z; if (i.value !== '') prices[np + '|' + nz] = +i.value; });
    s.packages = pk.filter(Boolean); s.sizes = sz.filter(Boolean); s.prices = prices; return s;
  }

  function renderAll() {
    if (!S.settings) return;
    const sf = $('orderStatusFilter'); if (sf.options.length === 1) STATUSES.forEach((s) => sf.add(new Option(s.l, s.k)));
    renderDashboard(); renderOrders(); renderMoney(); renderReceipts();
    if (S.editing && S.editing.id && S.orders[S.editing.id]) renderDrawerExtras(S.orders[S.editing.id]);
  }

  // ---------- order drawer ----------
  function nextNo() { const n = list('orders').map((o) => +String(o.no || '').replace(/\D/g, '') || 0); return 'ORD-' + String(Math.max(0, ...n) + 1).padStart(4, '0'); }
  function openOrder(id, prefill) {
    const o = id ? S.orders[id] : Object.assign({ id: uid(), no: nextNo(), status: 'inquiry', channel: 'Facebook', type: 'Individual', fulfil: 'Pickup', items: [{ size: S.settings.sizes[0], package: S.settings.packages[1] || S.settings.packages[0], qty: 1 }], createdAt: new Date().toISOString(), thumbs: [] }, prefill || {});
    if (!o) return; S.editing = { id: id || null, draft: o };
    $('d-no').textContent = o.no; $('d-title').textContent = id ? o.customer : 'New order'; $('d-delete').hidden = !id; $('d-after').hidden = !id;
    $('o-customer').value = o.customer || ''; $('o-contact').value = o.contact || ''; $('o-channel').value = o.channel || 'Facebook'; $('o-type').value = o.type || 'Individual'; $('o-due').value = o.due || ''; $('o-fulfil').value = o.fulfil || 'Pickup';
    $('o-discount').value = o.discount || 0; $('o-delivery').value = o.delivery || 0; $('o-notes').value = o.notes || '';
    $('o-imgReceived').checked = !!o.imgReceived; $('o-imgResOk').checked = !!o.imgResOk; $('o-imgApproved').checked = !!o.imgApproved;
    $('o-status').textContent = ''; $('d-reply').value = ''; $('d-replyStatus').textContent = '';
    renderItems(o.items || []); renderStepper(o.status); if (id) renderDrawerExtras(o);
    $('drawer').hidden = false; $('drawerScrim').hidden = false; $('o-customer').focus();
  }
  function closeDrawer() { $('drawer').hidden = true; $('drawerScrim').hidden = true; S.editing = null; }
  function renderStepper(status) {
    const st = $('d-stepper'); st.innerHTML = ''; const idx = STATUSES.findIndex((s) => s.k === status);
    STATUSES.forEach((s, i) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = s.l; b.className = (s.k === status ? 'on' : i < idx && status !== 'cancelled' ? 'done' : '') + (s.k === 'cancelled' ? ' cancel' : ''); b.addEventListener('click', () => { S.editing.draft.status = s.k; renderStepper(s.k); }); st.appendChild(b); });
  }
  function renderItems(items) {
    const el = $('o-items'); el.innerHTML = ''; const s = S.settings;
    items.forEach((it, i) => {
      if (it.unit == null) it.unit = s.prices[it.package + '|' + it.size];   // count the price-list price, not just show it
      const row = document.createElement('div'); row.className = 'item';
      row.innerHTML = `<select data-f="size" aria-label="Size">${s.sizes.map((z) => `<option ${z === it.size ? 'selected' : ''}>${esc(z)}</option>`).join('')}${s.sizes.includes(it.size) ? '' : `<option selected>${esc(it.size)}</option>`}</select><select data-f="package" aria-label="Package">${s.packages.map((p) => `<option ${p === it.package ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select><input type="number" data-f="qty" min="1" value="${+it.qty || 1}" aria-label="Quantity"><input type="number" data-f="unit" min="0" placeholder="₱ each" value="${it.unit ?? (s.prices[it.package + '|' + it.size] ?? '')}" aria-label="Unit price"><button type="button" class="rm" title="Remove">✕</button>`;
      row.querySelectorAll('[data-f]').forEach((inp) => inp.addEventListener('input', () => {
        const f = inp.dataset.f; items[i][f] = f === 'qty' || f === 'unit' ? +inp.value : inp.value;
        if (f !== 'unit' && f !== 'qty') { const p = s.prices[items[i].package + '|' + items[i].size]; if (p != null) { items[i].unit = p; row.querySelector('[data-f=unit]').value = p; } }
        calcTotal(items);
      }));
      row.querySelector('.rm').addEventListener('click', () => { items.splice(i, 1); renderItems(items); });
      el.appendChild(row);
    });
    S.editing.draft.items = items; calcTotal(items);
  }
  function calcTotal(items) {
    const sub = items.reduce((a, i) => a + (+i.qty || 0) * (+i.unit || 0), 0); const t = Math.max(0, sub - (+$('o-discount').value || 0) + (+$('o-delivery').value || 0));
    $('o-total').textContent = fmt(t); return t;
  }
  async function saveOrder(e) {
    e.preventDefault(); const d = S.editing.draft;
    d.customer = $('o-customer').value.trim(); d.contact = $('o-contact').value.trim(); d.channel = $('o-channel').value; d.type = $('o-type').value; d.due = $('o-due').value; d.fulfil = $('o-fulfil').value;
    d.discount = +$('o-discount').value || 0; d.delivery = +$('o-delivery').value || 0; d.notes = $('o-notes').value.trim();
    d.imgReceived = $('o-imgReceived').checked; d.imgResOk = $('o-imgResOk').checked; d.imgApproved = $('o-imgApproved').checked;
    d.items = (d.items || []).map((i) => ({ size: i.size, package: i.package, qty: +i.qty || 1, unit: +i.unit || 0 })); d.total = calcTotal(d.items);
    if (d.status === 'delivered' && !d.deliveredAt) d.deliveredAt = today(); d.folder = orderFolder(d);
    $('o-status').textContent = 'Saving…';
    try { await put('orders', d); $('o-status').textContent = 'Saved'; const wasNew = !S.editing.id; S.editing.id = d.id; $('d-title').textContent = d.customer; $('d-delete').hidden = false; $('d-after').hidden = false; renderDrawerExtras(d); if (wasNew) toast(d.no + ' created'); }
    catch (err) { $('o-status').textContent = 'Could not save: ' + (err.message || err); }
  }
  function renderDrawerExtras(o) {
    const pays = orderPayments(o.id), costs = orderCosts(o.id);
    $('d-paysum').textContent = `${fmt(paid(o))} of ${fmt(o.total)} · balance ${fmt(balance(o))}`;
    const prof = (o.total || 0) - sum(costs); $('d-costsum').textContent = costs.length ? `${fmt(sum(costs))} spent · est. profit ${fmt(prof)} (${o.total ? Math.round((prof / o.total) * 100) : 0}%)` : 'none logged';
    renderRows($('d-payments'), pays, 'payment'); renderRows($('d-costs'), costs, 'expense');
    if (!pays.length) $('d-payments').innerHTML = '<div class="empty">No payments yet.</div>'; if (!costs.length) $('d-costs').innerHTML = '<div class="empty">Log frames, paper, printing, delivery for this order to see its real margin.</div>';
    $('d-folder').textContent = orderFolder(o);
    const th = $('d-thumbs'); th.innerHTML = '';
    (o.thumbs || []).forEach((t, i) => { const d = document.createElement('div'); d.className = 't'; d.innerHTML = `<img src="${esc(assetUrl(t.id))}" alt="${esc(t.name || 'preview')}" title="${esc(t.name || '')}"><button type="button" class="x" title="Remove preview">✕</button>`; d.querySelector('img').addEventListener('click', () => lightbox(assetUrl(t.id), t.name)); d.querySelector('.x').addEventListener('click', async () => { if (!confirmInline('Remove this preview?')) return; o.thumbs.splice(i, 1); await put('orders', o); if (assets) assets.delete(t.id).catch(() => {}); }); th.appendChild(d); });
    if (!(o.thumbs || []).length) th.innerHTML = '<div class="empty" style="grid-column:1/-1">No previews yet. Add small previews of what was printed; keep the full files in the folder above.</div>';
    $('d-thumbFile').parentElement.hidden = !assets;
  }
  let confirmPending = null;
  function confirmInline(msg) { if (confirmPending === msg) { confirmPending = null; return true; } confirmPending = msg; toast(msg + ' Click again to confirm.'); setTimeout(() => { confirmPending = null; }, 4000); return false; }

  async function shrink(file, max) {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); });
    const r = Math.min(1, max / Math.max(img.width, img.height)); const c = document.createElement('canvas'); c.width = Math.round(img.width * r); c.height = Math.round(img.height * r);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(img.src);
    return { blob: await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.82)), w: img.width, h: img.height };
  }
  async function addThumbs(files) {
    const o = S.orders[S.editing.id]; if (!o || !assets) return; const st = $('d-thumbStatus'); o.thumbs = o.thumbs || [];
    for (const f of files) {
      st.textContent = 'Uploading ' + f.name + '…';
      try { const { blob, w, h } = await shrink(f, 1000); const up = await assets.upload(blob); o.thumbs.push({ id: up.id, name: f.name, w, h }); if (Math.max(w, h) < S.settings.minpx) toast(`${f.name} is ${w}×${h}px — below your ${S.settings.minpx}px minimum`); }
      catch (err) { st.textContent = 'Upload failed: ' + (err.message || err); return; }
    }
    await put('orders', o); st.textContent = 'Previews added'; renderDrawerExtras(o);
  }

  function fillTemplate(key, o) {
    const s = S.settings; const dep = Math.round((o.total || 0) * (s.deposit / 100));
    return (s.templates[key] || '').replace(/\{(\w+)\}/g, (_, k) => ({ name: o.customer || 'there', items: itemsText(o), total: fmt(o.total), deposit: fmt(dep), depositpct: s.deposit, balance: fmt(balance(o)), payinfo: s.payinfo, folder: orderFolder(o), leadtime: s.leadtime, minpx: s.minpx })[k] ?? '');
  }
  async function aiDraftReply(o) {
    const st = $('d-replyStatus'); if (!sample) { st.textContent = 'Claude is not available on this account.'; return; }
    st.textContent = 'Drafting…'; $('d-reply').value = '';
    try {
      const r = await sample(`You write customer messages for ${S.settings.name}, a small Philippine business that prints and frames pictures. Write ONE short, warm Taglish-friendly message (mostly English, casual "po" is fine) to this customer for their current stage. No subject line, no placeholders, no markdown.\n\nOrder: ${JSON.stringify({ customer: o.customer, status: statusLabel(o.status), items: o.items, total: o.total, paid: paid(o), balance: balance(o), due: o.due, fulfil: o.fulfil, notes: o.notes, imagesReceived: o.imgReceived })}\nPayment instructions: ${S.settings.payinfo || '(none set)'}\nDeposit policy: ${S.settings.deposit}%\nLead time: ${S.settings.leadtime} days`, { onText: ({ text }) => { $('d-reply').value = text; } });
      $('d-reply').value = r.text; st.textContent = 'Drafted by Claude. Edit before sending.';
    } catch (err) { st.textContent = err.code === 'not_granted' ? 'Claude access was not granted.' : 'Could not draft: ' + (err.message || err); }
  }

  // ---------- money dialog ----------
  let pendingReceipt = null;
  function openMoney(kind, rec, prefill) {
    rec = rec || Object.assign({ id: uid(), date: today(), amount: '', orderId: S.editing?.id || '' }, prefill || {});
    $('m-kind').value = kind; $('m-id').value = rec.id; $('m-title').textContent = (S[kind + 's'][rec.id] ? 'Edit ' : 'Record ') + kind; $('m-delete').hidden = !S[kind + 's'][rec.id];
    $('m-methodWrap').hidden = kind !== 'payment'; $('m-catWrap').hidden = kind !== 'expense';
    $('m-date').value = rec.date || today(); $('m-amount').value = rec.amount ?? ''; $('m-method').value = rec.method || 'GCash'; $('m-category').value = rec.category || 'Frames'; $('m-note').value = rec.note || '';
    const sel = $('m-order'); sel.innerHTML = '<option value="">None / general</option>' + list('orders').sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')).map((o) => `<option value="${esc(o.id)}" ${o.id === rec.orderId ? 'selected' : ''}>${esc(o.no)} · ${esc(o.customer)}</option>`).join('');
    $('m-receipt').value = ''; pendingReceipt = prefill?.file || null; $('m-receipt').parentElement.hidden = !assets;
    $('m-receiptPreview').innerHTML = rec.receiptId ? `<img src="${esc(assetUrl(rec.receiptId))}" alt="Receipt">` : pendingReceipt ? `<img src="${URL.createObjectURL(pendingReceipt)}" alt="Receipt">` : '';
    $('m-status').textContent = ''; $('moneyDialog').hidden = false; $('dialogScrim').hidden = false; $('m-amount').focus();
  }
  function closeMoney() { $('moneyDialog').hidden = true; $('dialogScrim').hidden = true; pendingReceipt = null; }
  async function saveMoney(e) {
    e.preventDefault(); const kind = $('m-kind').value, col = kind + 's'; const rec = Object.assign({}, S[col][$('m-id').value] || { id: $('m-id').value, createdAt: new Date().toISOString() });
    rec.date = $('m-date').value; rec.amount = +$('m-amount').value || 0; rec.orderId = $('m-order').value; rec.note = $('m-note').value.trim();
    if (kind === 'payment') rec.method = $('m-method').value; else rec.category = $('m-category').value;
    const st = $('m-status'); const file = $('m-receipt').files[0] || pendingReceipt;
    try {
      if (file && assets) { st.textContent = 'Uploading receipt…'; const { blob } = await shrink(file, 1600); const up = await assets.upload(blob); rec.receiptId = up.id; }
      st.textContent = 'Saving…'; await put(col, rec); closeMoney(); toast((kind === 'payment' ? 'Payment' : 'Expense') + ' saved');
    } catch (err) { st.textContent = 'Could not save: ' + (err.message || err); }
  }

  function lightbox(src, cap) { $('lightboxImg').src = src; $('lightboxCap').textContent = cap || ''; $('lightbox').hidden = false; }

  // ---------- assistant ----------
  async function aiParse() {
    const st = $('aiParseStatus'); const msg = $('aiMessage').value.trim(); if (!msg) { st.textContent = 'Paste a message first.'; return; }
    if (!sample) { st.textContent = 'Claude is not available on this account.'; return; }
    st.textContent = 'Reading message…';
    try {
      const s = S.settings;
      const v = await sample.json(`Extract an order from this customer message for a framed-print business. Return ONLY JSON: {"customer":string,"contact":string,"channel":"Facebook"|"Instagram"|"Viber"|"Referral"|"Walk-in"|"Other","type":"Individual"|"Business","items":[{"size":string,"package":string,"qty":number}],"due":"YYYY-MM-DD"|"","fulfil":"Pickup"|"Delivery"|"Courier","notes":string}.\nAvailable sizes: ${s.sizes.join(', ')}. Available packages: ${s.packages.join(', ')} (map "with frame"→"${s.packages[1] || s.packages[0]}", "print only"→"${s.packages[0]}"). Today is ${today()}. Unknown fields: empty string, qty default 1, customer default "Unknown". Put anything else useful (frame colour, location, questions) in notes.\n\nMessage:\n${msg}`, { modelTier: 'default' });
      const items = (v.items || []).map((i) => ({ size: i.size, package: i.package, qty: +i.qty || 1, unit: s.prices[i.package + '|' + i.size] })).filter((i) => i.size);
      openOrder(null, { customer: v.customer || 'Unknown', contact: v.contact || '', channel: v.channel || 'Facebook', type: v.type || 'Individual', items: items.length ? items : undefined, due: v.due || '', fulfil: v.fulfil || 'Pickup', notes: (v.notes || '') + '\n\nOriginal message: ' + msg });
      st.textContent = 'Order drafted. Check the prices and save.'; $('aiMessage').value = '';
    } catch (err) { st.textContent = err.code === 'not_granted' ? 'Claude access was not granted.' : 'Could not read it: ' + (err.message || err); }
  }
  async function aiReceipt() {
    const st = $('aiReceiptStatus'); const f = $('aiReceiptFile').files[0]; if (!f) { st.textContent = 'Choose a receipt image first.'; return; }
    if (!sample) { st.textContent = 'Claude is not available on this account.'; return; }
    const lim = await sample.limits().catch(() => ({})); if (!lim.images) { st.textContent = 'Image reading is not available on this account. You can still attach the receipt when recording a payment or expense.'; return; }
    st.textContent = 'Reading receipt…'; $('aiReceiptOut').hidden = true;
    try {
      const { blob } = await shrink(f, 1400);
      const v = await sample.json('Read this Philippine receipt or payment screenshot (GCash, Maya, bank, store receipt). Return ONLY JSON: {"amount":number,"date":"YYYY-MM-DD","reference":string,"party":string,"kind":"payment"|"expense","summary":string}. "payment" if it looks like money received by a business from a customer (sent to the business), "expense" if it is a store/supplier receipt. party = sender or merchant name. summary = one short line.', { images: [blob] });
      const out = $('aiReceiptOut'); out.hidden = false; out.textContent = `${v.kind === 'payment' ? 'Payment in' : 'Expense'} · ${fmt(v.amount)} · ${v.date || 'date unknown'}\n${v.party || ''} ${v.reference ? '· ref ' + v.reference : ''}\n${v.summary || ''}`;
      const btn = document.createElement('div'); btn.className = 'actions';
      btn.innerHTML = '<button class="btn primary" type="button">Save as payment</button><button class="btn" type="button">Save as expense</button>';
      const pre = { date: v.date || today(), amount: v.amount || '', note: [v.party, v.reference].filter(Boolean).join(' · '), file: f };
      btn.children[0].addEventListener('click', () => openMoney('payment', null, pre)); btn.children[1].addEventListener('click', () => openMoney('expense', null, pre));
      out.appendChild(btn); st.textContent = 'Check the numbers, then save.';
    } catch (err) { st.textContent = err.code === 'not_granted' ? 'Claude access was not granted.' : 'Could not read it: ' + (err.message || err); }
  }
  async function aiAsk() {
    const st = $('aiAskStatus'); const q = $('aiQuestion').value.trim(); if (!q) return; if (!sample) { st.textContent = 'Claude is not available on this account.'; return; }
    st.textContent = 'Thinking…'; const out = $('aiAnswer'); out.hidden = false; out.textContent = '';
    const data = { today: today(), orders: list('orders').map((o) => ({ no: o.no, customer: o.customer, type: o.type, channel: o.channel, status: statusLabel(o.status), items: o.items, total: o.total, paid: paid(o), balance: balance(o), costs: sum(orderCosts(o.id)), created: (o.createdAt || '').slice(0, 10), due: o.due })), payments: list('payments').map((p) => ({ date: p.date, amount: p.amount, method: p.method, order: S.orders[p.orderId]?.no })), expenses: list('expenses').map((e) => ({ date: e.date, amount: e.amount, category: e.category, note: e.note, order: S.orders[e.orderId]?.no })) };
    try { const r = await sample(`You are the business analyst for ${S.settings.name}, a small framed-print business in the Philippines. Answer the owner's question using ONLY the data below. Amounts are in PHP. Be concrete, short, use plain language, and give one practical suggestion at the end if relevant. No markdown headings.\n\nDATA:\n${JSON.stringify(data)}\n\nQUESTION: ${q}`, { onText: ({ text }) => { out.textContent = text; } }); out.textContent = r.text; st.textContent = ''; }
    catch (err) { st.textContent = err.code === 'not_granted' ? 'Claude access was not granted.' : 'Could not answer: ' + (err.message || err); }
  }

  // ---------- export ----------
  async function exportCSV() {
    const rows = [['type', 'date', 'order', 'customer', 'status', 'category/method', 'amount', 'note']];
    list('orders').forEach((o) => rows.push(['order', (o.createdAt || '').slice(0, 10), o.no, o.customer, statusLabel(o.status), (o.items || []).map((i) => `${i.qty}x ${i.size} ${i.package}`).join('; '), o.total, o.notes]));
    list('payments').forEach((p) => rows.push(['payment', p.date, S.orders[p.orderId]?.no || '', S.orders[p.orderId]?.customer || '', '', p.method, p.amount, p.note]));
    list('expenses').forEach((e) => rows.push(['expense', e.date, S.orders[e.orderId]?.no || '', S.orders[e.orderId]?.customer || '', '', e.category, -e.amount, e.note]));
    const csv = rows.map((r) => r.map((c) => '"' + String(c ?? '').replace(/"/g, '""').replace(/\n/g, ' ') + '"').join(',')).join('\n');
    if (downloads) { try { await downloads.save({ filename: `j2m-books-${today()}.csv`, data: csv }); toast('CSV saved'); return; } catch { /* fall through */ } }
    await copy(csv); toast('Download unavailable here; CSV copied to clipboard instead');
  }

  // ---------- wiring ----------
  function wire() {
    const setRange = (r) => { S.range = r; document.querySelectorAll('#dashRange button,[data-range]').forEach((x) => x.classList.toggle('on', x.dataset.range === r)); renderDashboard(); };
    $('dashRange').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setRange(b.dataset.range); });
    $('rangeAll').addEventListener('click', () => setRange('all'));
    $('backupBtn').addEventListener('click', backup); $('restoreFile').addEventListener('change', (e) => { if (e.target.files[0]) restore(e.target.files[0]); e.target.value = ''; });
    $('hSearch').addEventListener('click', () => setTimeout(() => $('orderSearch').focus(), 60));
    $('copyLink').addEventListener('click', () => copy(location.href));
    $('receiptKind').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; S.rkind = b.dataset.kind; [...$('receiptKind').children].forEach((x) => x.classList.toggle('on', x === b)); renderReceipts(); });
    $('orderSearch').addEventListener('input', renderOrders); $('orderStatusFilter').addEventListener('change', renderOrders);
    $('newOrderBtn').addEventListener('click', () => openOrder(null)); $('dashNewOrder').addEventListener('click', () => openOrder(null));
    $('askForm').addEventListener('submit', (e) => { e.preventDefault(); const q = $('dashQuestion').value.trim(); if (!q) return; $('aiQuestion').value = q; $('dashQuestion').value = ''; location.hash = 'assistant'; aiAsk(); });
    $('d-close').addEventListener('click', closeDrawer); $('drawerScrim').addEventListener('click', closeDrawer);
    $('orderForm').addEventListener('submit', saveOrder);
    $('o-addItem').addEventListener('click', () => { const it = S.editing.draft.items; it.push({ size: S.settings.sizes[0], package: S.settings.packages[0], qty: 1 }); renderItems(it); });
    ['o-discount', 'o-delivery'].forEach((id) => $(id).addEventListener('input', () => calcTotal(S.editing.draft.items)));
    $('d-delete').addEventListener('click', async () => { if (!confirmInline('Delete this order?')) return; await del('orders', S.editing.id); closeDrawer(); toast('Order deleted'); });
    $('d-addPayment').addEventListener('click', () => openMoney('payment')); $('d-addCost').addEventListener('click', () => openMoney('expense'));
    $('d-copyFolder').addEventListener('click', () => copy($('d-folder').textContent));
    $('d-thumbFile').addEventListener('change', (e) => { addThumbs([...e.target.files]); e.target.value = ''; });
    $('d-templates').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; const o = S.orders[S.editing.id] || S.editing.draft; if (b.dataset.t === 'ai') aiDraftReply(o); else { $('d-reply').value = fillTemplate(b.dataset.t, o); $('d-replyStatus').textContent = ''; } });
    $('d-copyReply').addEventListener('click', () => copy($('d-reply').value, $('d-replyStatus')));
    $('addPaymentBtn').addEventListener('click', () => openMoney('payment')); $('addExpenseBtn').addEventListener('click', () => openMoney('expense'));
    $('m-close').addEventListener('click', closeMoney); $('dialogScrim').addEventListener('click', closeMoney); $('moneyForm').addEventListener('submit', saveMoney);
    $('m-receipt').addEventListener('change', (e) => { const f = e.target.files[0]; $('m-receiptPreview').innerHTML = f ? `<img src="${URL.createObjectURL(f)}" alt="Receipt">` : ''; });
    $('m-delete').addEventListener('click', async () => { if (!confirmInline('Delete this record?')) return; const kind = $('m-kind').value; await del(kind + 's', $('m-id').value); closeMoney(); toast('Deleted'); });
    $('expCatFilter').addEventListener('change', renderMoney); $('exportBtn').addEventListener('click', exportCSV);
    $('lightboxClose').addEventListener('click', () => ($('lightbox').hidden = true)); $('lightbox').addEventListener('click', (e) => { if (e.target === e.currentTarget) $('lightbox').hidden = true; });
    $('aiParseBtn').addEventListener('click', aiParse); $('aiReceiptBtn').addEventListener('click', aiReceipt); $('aiAskBtn').addEventListener('click', aiAsk); $('aiQuestion').addEventListener('keydown', (e) => { if (e.key === 'Enter') aiAsk(); });
    $('saveSettingsBtn').addEventListener('click', async () => { try { await saveSettings(collectSettings()); toast('Settings saved'); } catch (err) { toast('Could not save: ' + (err.message || err)); } });
    ['s-root', 's-subfolders'].forEach((id) => $(id).addEventListener('input', renderFolderPreview));
    $('addSizeBtn').addEventListener('click', () => { const s = collectSettings(); s.sizes.push('New size'); S.settings = s; renderPriceTable(s); });
    $('addPackageBtn').addEventListener('click', () => { const s = collectSettings(); s.packages.push('New package'); S.settings = s; renderPriceTable(s); });
    $('priceTable').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; const s = collectSettings(); if (b.dataset.rmpkg != null) s.packages.splice(+b.dataset.rmpkg, 1); if (b.dataset.rmsize != null) s.sizes.splice(+b.dataset.rmsize, 1); S.settings = s; renderPriceTable(s); });
    addEventListener('keydown', (e) => { if (e.key === 'Escape') { if (!$('lightbox').hidden) $('lightbox').hidden = true; else if (!$('moneyDialog').hidden) closeMoney(); else if (!$('drawer').hidden) closeDrawer(); } });
    addEventListener('resize', () => { if (S.view === 'dashboard') renderDashboard(); });
  }

  // ---------- boot ----------
  async function boot() {
    wire(); route();
    loadLocal(); renderSettingsForm(); renderAll();   // show something immediately
    const p = await window.J2MPlatform.init({ getKey: () => S.settings.apiKey, getModel: () => S.settings.model });
    db = p.db; assets = p.assets; sample = p.sample; downloads = p.downloads; user = p.user; assetUrl = p.assetUrl;
    if (db) { local = false; S.orders = {}; S.payments = {}; S.expenses = {}; subscribe(); }
    else if (p.mode === 'claude') { local = true; banner('Not signed in: changes stay in this browser only. Sign in to claude.ai to save to the shared J2M database.'); }
    else { local = true; $('who').textContent = 'JC'; $('who').title = 'Standalone mode'; }
    document.querySelectorAll('.standalone-only').forEach((el) => (el.hidden = p.mode !== 'standalone'));
    if (user) {
      try { const me = await user.me(); const ps = await user.profiles([me.id]); const name = ps[me.id]?.name || ''; const owner = await user.isOwner(); const el = $('who'); el.textContent = name ? name.trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase() : '✓'; el.title = (name || 'Signed in') + (owner ? ' · owner' : ''); } catch { /* ignore */ }
      try { canWrite = (await user.can('data.write')) ?? true; } catch { canWrite = true; }
      if (canWrite === false) banner('You can view this page but not edit it. Ask the owner for edit access.');
    }
    if (!sample) document.querySelectorAll('.chip.ai').forEach((c) => (c.hidden = true));
    renderAll();
  }
  // backup / restore (standalone)
  // The API key never goes into a backup, and restoring keeps the key already saved here.
  async function backup() { const { apiKey, ...settings } = S.settings; const data = JSON.stringify({ exportedAt: new Date().toISOString(), orders: S.orders, payments: S.payments, expenses: S.expenses, settings }, null, 2); if (downloads) await downloads.save({ filename: `j2m-backup-${today()}.json`, data }); else await copy(data); }
  async function restore(file) {
    try { const d = JSON.parse(await file.text()); if (!d.orders) throw new Error('Not a J2M backup.'); const apiKey = S.settings?.apiKey || ''; S.orders = d.orders || {}; S.payments = d.payments || {}; S.expenses = d.expenses || {}; S.settings = Object.assign({}, DEFAULT_SETTINGS, d.settings || {}, { apiKey }); if (db) { for (const col of ['orders', 'payments', 'expenses']) for (const x of Object.values(S[col])) await db.doc(col + '/' + x.id).set(x); await db.doc('settings/main').set(S.settings); } else saveLocal(); renderSettingsForm(); renderAll(); toast('Backup restored'); }
    catch (err) { toast('Could not restore: ' + (err.message || err)); }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
