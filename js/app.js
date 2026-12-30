/* J2M Prints Ops — plain JS, no build step.
   Data lives in a shared database (db) when there is one (Supabase, set in js/config.js, or the claude.ai
   artifact host) and in this browser otherwise; receipt photos and previews go through assets.
   The Claude API key is never saved to a database: it stays in this browser. */
(function () {
  'use strict';

  // ---------- helpers ----------
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const peso = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP', maximumFractionDigits: 0 });
  const fmt = (n) => peso.format(Math.round(Number(n) || 0));
  const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };   // local date, not UTC
  const daysUntil = (d) => Math.round((Date.parse(d) - Date.parse(today())) / 864e5);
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
    name: 'J2M Prints', payinfo: '', goal: 0, deposit: 50, leadtime: 7, minpx: 2400,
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
  const S = { orders: {}, payments: {}, expenses: {}, stock: {}, settings: null, loaded: { orders: false, payments: false, expenses: false, stock: false }, view: 'dashboard', range: 'month', rkind: '', editing: null };
  let db = null, assets = null, sample = null, downloads = null, user = null, auth = null, me = null, canWrite = true, local = false, assetUrl = (id) => '/_blob/' + id;

  // ---------- storage layer ----------
  const COLS = ['orders', 'payments', 'expenses', 'stock'];
  const LS = 'j2m-ops-local';
  function loadLocal() { try { const d = JSON.parse(localStorage.getItem(LS) || '{}'); S.orders = d.orders || {}; S.payments = d.payments || {}; S.expenses = d.expenses || {}; S.stock = d.stock || {}; S.settings = Object.assign({}, DEFAULT_SETTINGS, d.settings || {}); } catch { S.settings = Object.assign({}, DEFAULT_SETTINGS); } }
  function saveLocal() { try { localStorage.setItem(LS, JSON.stringify({ orders: S.orders, payments: S.payments, expenses: S.expenses, stock: S.stock, settings: S.settings })); } catch { /* ignore */ } }

  async function put(col, obj) {
    obj.updatedAt = new Date().toISOString();
    if (db) { await db.doc(col + '/' + obj.id).set(obj); }
    else { S[col][obj.id] = obj; saveLocal(); renderAll(); }
  }
  async function del(col, id) {
    if (db) { await db.doc(col + '/' + id).delete(); }
    else { delete S[col][id]; saveLocal(); renderAll(); }
  }
  // With a shared database the Claude API key stays behind in this browser; everything else in Settings is shared.
  const KEY = 'j2m-ops-key';
  const localKey = { get() { try { return localStorage.getItem(KEY) || ''; } catch { return ''; } }, set(v) { try { if (v) localStorage.setItem(KEY, v); else localStorage.removeItem(KEY); } catch { /* ignore */ } } };
  const withoutKey = (s) => { const { apiKey, ...shared } = s; return shared; };
  async function saveSettings(s) {
    S.settings = s;
    if (db) { localKey.set(s.apiKey); await db.doc('settings/main').set(withoutKey(s)); } else { saveLocal(); }
    renderAll();
  }

  function subscribe() {
    const timer = setTimeout(() => { if (!S.loaded.orders) banner('Taking a while to load your data. Check your connection; the page will fill in when it responds.'); }, 10000);
    for (const col of COLS) {
      db.collection(col).onSnapshot((snap) => {
        const next = {}; snap.docs.forEach((d) => { const x = d.data(); next[x.id || d.id] = x; });
        S[col] = next; S.loaded[col] = true; clearTimeout(timer); banner(null); renderAll();
      }, (err) => { console.error(err); banner('Could not read ' + col + ': ' + (err.message || err)); });
    }
    db.doc('settings/main').onSnapshot((snap) => { S.hasSettings = snap.exists; S.settings = Object.assign({}, DEFAULT_SETTINGS, snap.exists ? snap.data() : {}, { apiKey: localKey.get() }); renderSettingsForm(); renderAll(); });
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

  // ---------- stock ----------
  // A stock item is counted by hand (base). An order writes down what it took (used) at the moment it moves to
  // Printing, so what is on hand is always the count minus what orders took. Moving an order back, or deleting
  // it, gives its stock back without anything else to update.
  const PRINTED = (o) => ['printing', 'framing', 'ready', 'delivered'].includes(o.status);
  const itemSig = (o) => (o.items || []).map((i) => `${+i.qty || 0}|${i.size}|${i.package}`).join(';');
  const stockState = (o) => ({ printed: PRINTED(o), sig: itemSig(o) });
  const fits = (x, i) => (!x.size || x.size === i.size) && (!(x.packages || []).length || x.packages.includes(i.package));
  function usage(o) { const u = {}; (o.items || []).forEach((i) => list('stock').forEach((x) => { if (fits(x, i)) u[x.id] = (u[x.id] || 0) + (+i.qty || 0); })); return u; }
  // was = how the order stood when it was last saved. An order that was already printed keeps what it took,
  // so orders printed before an item was counted never eat into the new count.
  function stamp(o, was) {
    if (o.status === 'cancelled') return;                             // what was printed stays used
    if (!PRINTED(o)) { delete o.used; delete o.usedAt; return; }      // not printed yet, or moved back
    if (was && was.printed && was.sig === itemSig(o)) return;
    o.used = usage(o); o.usedAt = today();
  }
  function stockView() {
    const took = {}, recent = {}, since = Date.now() - 30 * 864e5;
    list('orders').forEach((o) => Object.entries(o.used || {}).forEach(([id, n]) => { took[id] = (took[id] || 0) + (+n || 0); if (Date.parse(o.usedAt) >= since) recent[id] = (recent[id] || 0) + (+n || 0); }));
    return list('stock').map((x) => { const on = (+x.base || 0) - (took[x.id] || 0); return { x, on, took: took[x.id] || 0, recent: recent[x.id] || 0, st: !x.counted ? 'new' : on <= 0 ? 'out' : on <= (+x.low || 0) ? 'low' : 'ok' }; })
      .sort((a, b) => String(a.x.name).localeCompare(String(b.x.name), undefined, { numeric: true }));
  }
  const leftText = (v) => (v.st === 'out' ? 'out' : v.on + ' left');
  const addLog = (x, e) => [...(x.log || []), e].slice(-12);

  // ---------- routing ----------
  const VIEWS = ['dashboard', 'orders', 'stock', 'customers', 'money', 'receipts', 'assistant', 'settings'];
  function route() {
    const v = location.hash.replace('#', ''); S.view = VIEWS.includes(v) ? v : 'dashboard';
    VIEWS.forEach((x) => { $('view-' + x).hidden = x !== S.view; });
    document.querySelectorAll('#tabs a').forEach((a) => { a.classList.toggle('on', a.dataset.view === S.view); if (a.dataset.view === S.view) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    movePill(true);
    $('main').scrollTop = 0;
    if (S.view === 'dashboard' && S.settings) renderDashboard();
  }
  addEventListener('hashchange', route);

  // ---------- motion helpers ----------
  // Motion only marks a change: a figure counts to its new value, bars and the trend line redraw when their data changes.
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  function count(el, to, f) {
    to = Math.round(Number(to) || 0); if (el._to === to) return; const from = el._to ?? 0; el._to = to; cancelAnimationFrame(el._raf);
    if (calm.matches || el.offsetParent === null || document.hidden) { el.textContent = f(to); return; }
    const t0 = performance.now(), step = (now) => { const k = Math.min(1, (now - t0) / 450), e = 1 - Math.pow(1 - k, 4); el.textContent = f(from + (to - from) * e); if (k < 1) el._raf = requestAnimationFrame(step); };
    el._raf = requestAnimationFrame(step);
  }
  function flash(el) { if (calm.matches) return; el.classList.remove('anim'); void el.offsetWidth; el.classList.add('anim'); clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove('anim'), 1100); }
  // Ranked bars. Rows: { n: name, sub: quiet detail, v: value text, w: 0..1 bar length, on: click }. Rebuilt only when the data changes.
  function bars(el, rows, empty) {
    const sig = JSON.stringify(rows.map((r) => [r.n, r.sub, r.v, r.w])); if (el._sig === sig) return; el._sig = sig; el.innerHTML = '';
    if (!rows.length) { el.innerHTML = `<li class="empty">${esc(empty)}</li>`; return; }
    rows.forEach((r) => {
      const li = document.createElement('li'), b = document.createElement(r.on ? 'button' : 'div'); b.className = 'bar'; if (r.on) { b.type = 'button'; b.addEventListener('click', r.on); }
      b.innerHTML = `<span class="n">${esc(r.n)}${r.sub ? `<small>${esc(r.sub)}</small>` : ''}</span><b>${esc(r.v)}</b><span class="t"><i style="width:${r.w > 0 ? Math.max(1.5, r.w * 100) : 0}%"></i></span>`;
      li.appendChild(b); el.appendChild(li);
    });
    flash(el);
  }
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const X = '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';

  // ---------- render: home ----------
  function prevRangeFilter() {
    if (S.range === 'all') return () => false;
    const d = new Date(); let y = d.getFullYear(), m = d.getMonth() - (S.range === 'last' ? 2 : 1); while (m < 0) { m += 12; y -= 1; }
    const k = `${y}-${String(m + 1).padStart(2, '0')}`; return (iso) => monthKey(iso) === k;
  }
  function showOrders(status, q) { layout = 'list'; $('orderSearch').value = q || ''; $('orderStatusFilter').value = status || ''; location.hash = 'orders'; renderOrders(); }
  function renderDashboard() {
    const pays = list('payments').filter((p) => inRange(p.date));
    const exps = list('expenses').filter((e) => inRange(e.date));
    const collected = sum(pays), spent = sum(exps), profit = collected - spent;
    const prevF = prevRangeFilter(); const prevCollected = sum(list('payments').filter((p) => prevF(p.date)));
    count($('k-collected'), collected, fmt); count($('k-expenses'), spent, fmt); count($('k-profit'), profit, fmt);
    const dl = $('k-delta'); dl.hidden = !(prevCollected > 0 && S.range !== 'all');
    if (!dl.hidden) { const pct = Math.round(((collected - prevCollected) / prevCollected) * 100); dl.textContent = `${pct >= 0 ? '+' : '−'}${Math.abs(pct)}% vs ${S.range === 'last' ? 'the month before' : 'last month'}`; dl.classList.toggle('neg', pct < 0); }
    $('k-expenses-sub').textContent = exps.length ? plural(exps.length, 'entry').replace('entrys', 'entries') : 'Nothing logged';
    $('k-margin').textContent = collected ? Math.round((profit / collected) * 100) + '% margin' : 'No payments in this period';
    const open = list('orders').filter(OPEN), recv = open.reduce((a, o) => a + balance(o), 0);
    count($('k-receivable'), recv, fmt); $('k-open').textContent = String(open.length); $('k-open-l').textContent = open.length === 1 ? 'open order' : 'open orders';
    renderGoal(collected); renderBest(); renderDue();

    // collected by method
    const byM = {}; pays.forEach((p) => { byM[p.method || 'Other'] = (byM[p.method || 'Other'] || 0) + (+p.amount || 0); });
    bars($('methodBars'), Object.entries(byM).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => ({ n: k, v: fmt(v), w: v / (collected || 1) })), 'No payments in this period.');

    // open orders by stage: where the work is sitting right now
    const stages = STATUSES.filter((s) => !['delivered', 'cancelled'].includes(s.k)), at = stages.map((s) => open.filter((o) => o.status === s.k).length), most = Math.max(1, ...at);
    bars($('funnel'), stages.map((s, i) => ({ n: s.l, v: String(at[i]), w: at[i] / most, on: () => showOrders(s.k) })), '');
    const live = list('orders').filter((o) => o.status !== 'cancelled'), made = live.filter((o) => STATUSES.findIndex((s) => s.k === o.status) >= 3).length;
    $('pipeNote').textContent = live.length ? `${made} of ${plural(live.length, 'order')} made it to printing or further (${Math.round((made / live.length) * 100)}%).` : 'Orders show here as they move from inquiry to ready.';

    // needs attention
    const items = [];
    for (const o of open) {
      const age = daysSince(o.updatedAt || o.createdAt);
      if (o.status === 'quoted' && age >= 2) items.push({ o, c: 'c-quoted', t: `Quote sent ${age}d ago, no deposit yet`, k: 'Follow up' });
      if (['quoted', 'inquiry'].includes(o.status) && paid(o) > 0 && !o.imgReceived) items.push({ o, c: 'c-images', t: 'Deposit in, images not yet received', k: 'Ask for images' });
      if (o.due) { const left = daysUntil(o.due); if (left <= 2) items.push({ o, c: left < 0 ? 'c-cancelled' : 'c-images', t: left < 0 ? `Due ${-left}d ago` : left === 0 ? 'Due today' : `Due in ${left}d`, k: statusLabel(o.status) }); }
      if (o.status === 'ready' && balance(o) > 0) items.push({ o, c: 'c-ready', t: `Ready, balance ${fmt(balance(o))} unpaid`, k: 'Collect' });
      if (o.status === 'inquiry' && age >= 1) items.push({ o, c: 'c-inquiry', t: `Inquiry waiting ${age}d for a quote`, k: 'Send quote' });
    }
    const short = stockView().filter((v) => v.st === 'out' || v.st === 'low'), room = short.length ? 6 : 7;
    const ul = $('attention'); ul.innerHTML = items.length || short.length ? '' : '<li class="empty">Nothing urgent.</li>';
    const badge = $('hBadge'); badge.hidden = !(items.length + short.length); badge.textContent = String(items.length + short.length);
    if (short.length) {
      const li = document.createElement('li'), b = document.createElement('button'); b.type = 'button'; b.className = 'arow';
      b.innerHTML = `<span class="dot c-cancelled"></span><span><b>Stock</b> ${esc(short.slice(0, 3).map((v) => `${v.x.name} (${leftText(v)})`).join(', '))}${short.length > 3 ? ` and ${short.length - 3} more` : ''}</span><small>Restock</small>`;
      b.addEventListener('click', () => { location.hash = 'stock'; }); li.appendChild(b); ul.appendChild(li);
    }
    items.slice(0, room).forEach((it) => ul.appendChild(actionRow(it.o, it.c, it.t, it.k)));
    if (items.length > room) ul.insertAdjacentHTML('beforeend', `<li class="more">and ${items.length - room} more</li>`);

    // one sentence that says how the period is going
    const when = S.range === 'month' ? 'this month' : S.range === 'last' ? 'last month' : 'so far', need = new Set(items.map((i) => i.o.id)).size;
    $('dashLede').textContent = !list('orders').length && !list('payments').length && !list('expenses').length ? 'Add your first order and this page fills in with what you earned, what is due and who needs a follow-up.'
      : (!collected ? (spent ? `No payments ${when} yet, and ${fmt(spent)} in expenses.` : `No payments recorded ${when}.`) : !spent ? `${fmt(collected)} collected ${when}, with no expenses logged yet.` : profit < 0 ? `Expenses ran ${fmt(-profit)} over the ${fmt(collected)} collected ${when}.` : `You kept ${fmt(profit)} of the ${fmt(collected)} collected ${when}.`)
      + (need ? ` ${plural(need, 'order')} need${need === 1 ? 's' : ''} a follow-up.` : ' Nothing needs a follow-up right now.')
      + (short.length ? ` ${plural(short.length, 'stock item')} ${short.length === 1 ? 'is' : 'are'} running low.` : '');
    drawTrend(true);
  }
  function actionRow(o, dot, text, tag) {
    const li = document.createElement('li'), b = document.createElement('button'); b.type = 'button'; b.className = 'arow';
    b.innerHTML = `<span class="dot ${dot}"></span><span><b>${esc(o.customer)}</b> ${esc(text)}</span><small>${esc(tag)}</small>`;
    b.addEventListener('click', () => openOrder(o.id)); li.appendChild(b); return li;
  }
  function renderGoal(collected) {
    const g = $('goal'), goal = +S.settings.goal || 0; g.hidden = S.range === 'all'; if (g.hidden) return;
    const sig = goal + '|' + collected; if (g._sig === sig) return; g._sig = sig;
    if (!goal) { g.innerHTML = '<a class="link" href="#settings">Set a monthly goal</a>'; return; }
    const pct = Math.round((collected / goal) * 100);
    g.innerHTML = `<span><b>${pct}%</b> of ${fmt(goal)} goal</span><span>${collected >= goal ? 'Goal reached' : fmt(goal - collected) + ' to go'}</span><span class="t"><i style="width:${Math.min(100, pct)}%"></i></span>`; flash(g);
  }
  function renderBest() {
    const by = {};
    list('orders').filter((o) => o.status !== 'cancelled' && inRange(o.createdAt)).forEach((o) => (o.items || []).forEach((i) => { const k = `${i.size} · ${i.package}`; const b = (by[k] = by[k] || { q: 0, v: 0 }); b.q += +i.qty || 0; b.v += (+i.qty || 0) * (+i.unit || 0); }));
    const top = Object.entries(by).sort((a, b) => b[1].q - a[1].q || b[1].v - a[1].v).slice(0, 5);
    bars($('bestSellers'), top.map(([k, b]) => ({ n: k, sub: fmt(b.v), v: b.q + ' pcs', w: b.q / (top[0][1].q || 1) })), 'Your top sizes and packages show here once you add orders.');
  }
  function renderDue() {
    const due = list('orders').filter((o) => OPEN(o) && o.due).map((o) => ({ o, left: daysUntil(o.due) })).filter((x) => x.left < 7).sort((a, b) => a.left - b.left);
    const base = Date.parse(today());
    $('dueWeek').innerHTML = [0, 1, 2, 3, 4, 5, 6].map((n) => { const d = new Date(base + n * 864e5); const k = due.filter((x) => x.left === n).length; return `<div class="${n ? '' : 'now'}${k ? ' has' : ''}"><span>${d.toLocaleString('en-PH', { weekday: 'short', timeZone: 'UTC' })}</span><b>${d.getUTCDate()}</b><i>${k || ''}</i></div>`; }).join('');
    const ul = $('dueList'); ul.innerHTML = due.length ? '' : '<li class="empty">Nothing due. Add due dates to orders to plan your week.</li>';
    due.slice(0, 4).forEach(({ o, left }) => ul.appendChild(actionRow(o, left < 0 ? 'c-cancelled' : 'c-' + o.status, statusLabel(o.status), left < 0 ? -left + 'd late' : left === 0 ? 'Today' : left === 1 ? 'Tomorrow' : 'In ' + left + 'd')));
    if (due.length > 4) ul.insertAdjacentHTML('beforeend', `<li class="more">and ${due.length - 4} more</li>`);
  }

  // Last 6 months on one axis: collected (cyan), expenses (magenta), net profit (black). Hover, touch or arrow keys read out a month.
  let trend = null;
  const SERIES = [['inc', 'in', 'Collected'], ['out', 'out', 'Expenses'], ['net', 'net', 'Net profit']];
  const short = (v) => (v < 0 ? '−' : '') + '₱' + (Math.abs(v) >= 1e6 ? +(Math.abs(v) / 1e6).toFixed(1) + 'M' : Math.abs(v) >= 1000 ? +(Math.abs(v) / 1000).toFixed(1) + 'k' : Math.abs(v));
  function drawTrend(animate) {
    const el = $('trend'), plot = $('trendPlot'), W = el.clientWidth, H = el.clientHeight; if (!W) return;
    const d = new Date(), pts = [];
    for (let i = 5; i >= 0; i--) { const x = new Date(d.getFullYear(), d.getMonth() - i, 1), k = `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}`; const inc = sum(list('payments').filter((p) => monthKey(p.date) === k)), out = sum(list('expenses').filter((e) => monthKey(e.date) === k)); pts.push({ k, inc, out, net: inc - out }); }
    const sig = JSON.stringify(pts), changed = !trend || trend.sig !== sig; if (!changed && trend.W === W && trend.H === H) return;
    $('trendTip').hidden = true;
    if (!pts.some((p) => p.inc || p.out)) { plot.innerHTML = '<p class="empty">Record a payment or expense to see how the months compare.</p>'; trend = { sig, W, H, pts: [] }; return; }
    const all = pts.flatMap((p) => [p.inc, p.out, p.net]), pad = { l: 46, r: 14, t: 14, b: 26 };
    let lo = Math.min(0, ...all), hi = Math.max(0, ...all); if (hi === lo) hi = 1000;
    const raw = (hi - lo) / 4, mag = 10 ** Math.floor(Math.log10(raw)), m = raw / mag, step = (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * mag;
    lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
    const x = (i) => pad.l + ((W - pad.l - pad.r) * i) / (pts.length - 1), y = (v) => pad.t + (H - pad.t - pad.b) * (1 - (v - lo) / (hi - lo)), r = (n) => Math.round(n * 10) / 10;
    let g = ''; for (let v = lo; v <= hi + step / 2; v += step) g += `<line class="grid${Math.abs(v) < step / 2 ? ' zero' : ''}" x1="${pad.l}" x2="${W - pad.r}" y1="${r(y(v)) + .5}" y2="${r(y(v)) + .5}"/><text x="0" y="${r(y(v)) + 4}">${short(Math.round(v))}</text>`;
    const path = (f) => pts.map((p, i) => `${i ? 'L' : 'M'}${r(x(i))} ${r(y(p[f]))}`).join(''), last = pts.length - 1;
    plot.innerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-hidden="true">${g}${pts.map((p, i) => `<text x="${r(x(i))}" y="${H - 6}" text-anchor="middle">${esc(monthLabel(p.k).split(' ')[0])}</text>`).join('')}
      <path class="area" d="${path('net')}L${r(x(last))} ${r(y(0))}L${r(x(0))} ${r(y(0))}Z"/>${SERIES.map(([f, c]) => `<path class="line ${c}" pathLength="1" d="${path(f)}"/>`).join('')}
      <g id="trendHover" style="display:none"><line class="cross" y1="${pad.t}" y2="${H - pad.b}"/>${SERIES.map(([, c]) => `<circle class="dot ${c}" r="4.5"/>`).join('')}</g>
      <g class="at">${SERIES.map(([f, c]) => `<circle class="dot ${c}" r="4.5" cx="${r(x(last))}" cy="${r(y(pts[last][f]))}"/>`).join('')}</g></svg>`;
    trend = { sig, W, H, pts, x, y, i: -1 };
    if (animate && changed) flash(el);
  }
  function trendShow(i) {
    const tip = $('trendTip'), hov = $('trendHover'); if (!trend || !trend.pts.length || !hov) return;
    if (i < 0) { trend.i = -1; tip.hidden = true; hov.style.display = 'none'; return; }
    i = Math.max(0, Math.min(trend.pts.length - 1, i)); if (i === trend.i) return; trend.i = i;
    const p = trend.pts[i], px = trend.x(i), ys = SERIES.map(([f]) => trend.y(p[f])), py = Math.min(...ys); hov.style.display = '';
    hov.firstElementChild.setAttribute('x1', px); hov.firstElementChild.setAttribute('x2', px); [...hov.querySelectorAll('circle')].forEach((c, n) => { c.setAttribute('cx', px); c.setAttribute('cy', ys[n]); });
    tip.innerHTML = `<span>${esc(monthLabel(p.k))}</span>` + SERIES.map(([f, c, l]) => `<span class="${f === 'net' ? 'tot' : ''}"><i class="key k-${c}"></i>${l}<b>${esc(fmt(p[f]))}</b></span>`).join(''); tip.hidden = false;
    const half = tip.offsetWidth / 2, below = py < 110; tip.style.left = Math.max(half, Math.min(trend.W - half, px)) + 'px'; tip.style.top = (below ? Math.max(...ys) + 12 : py - 12) + 'px'; tip.style.transform = `translate(-50%,${below ? '0' : '-100%'})`;
  }

  // ---------- shell: sliding nav marker, sidebar rail ----------
  const narrow = matchMedia('(max-width:1100px)'), phone = matchMedia('(max-width:700px)');
  let railPref = false; try { railPref = localStorage.getItem('j2m-ops-rail') === '1'; } catch { /* default */ }
  function movePill(animate) {
    const t = $('tabs'), a = t.querySelector('a.on'), w = a ? a.offsetWidth : 0; if (!animate) t.classList.remove('ready');
    t.style.setProperty('--po', w ? 1 : 0);
    if (w) { t.style.setProperty('--px', a.offsetLeft + 'px'); t.style.setProperty('--py', a.offsetTop + 'px'); t.style.setProperty('--pw', w + 'px'); t.style.setProperty('--ph', a.offsetHeight + 'px'); }
    if (!animate) requestAnimationFrame(() => t.classList.add('ready'));
  }
  function setRail() {
    const on = !phone.matches && (narrow.matches || railPref), b = $('sideToggle'); $('shell').classList.toggle('rail', on);
    b.hidden = narrow.matches; b.setAttribute('aria-pressed', String(on)); b.title = on ? 'Expand sidebar' : 'Collapse sidebar'; b.querySelector('span').textContent = on ? 'Expand' : 'Collapse'; movePill(false);
  }

  // ---------- search and commands (Cmd/Ctrl+K or /) ----------
  let cmd = [], cmdAt = 0;
  function cmdBuild() {
    const raw = $('cmdkInput').value.trim(), q = raw.toLowerCase(), hit = (s) => !q || String(s || '').toLowerCase().includes(q), out = [];
    [['New order', () => openOrder(null)], ['Record a payment', () => openMoney('payment')], ['Add an expense', () => openMoney('expense')]].forEach(([n, f]) => { if (hit(n)) out.push({ n, k: 'Action', f }); });
    if (q) {
      list('orders').filter((o) => hit([o.customer, o.no, o.contact, itemsText(o)].join(' '))).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')).slice(0, 6).forEach((o) => out.push({ n: o.customer || 'Unknown', s: `${o.no}, ${statusLabel(o.status)}, ${fmt(o.total)}`, k: 'Order', f: () => openOrder(o.id) }));
      [...new Set(list('orders').map((o) => (o.customer || '').trim()).filter(Boolean))].filter(hit).slice(0, 4).forEach((n) => out.push({ n, s: 'all orders', k: 'Customer', f: () => showOrders('', n) }));
    }
    if (q) stockView().filter((v) => hit(v.x.name)).slice(0, 4).forEach((v) => out.push({ n: v.x.name, s: v.st === 'new' ? 'not counted yet' : v.on + ' on hand', k: 'Stock', f: () => { location.hash = 'stock'; } }));
    document.querySelectorAll('#tabs a').forEach((a) => { const n = a.textContent.trim(); if (hit(n)) out.push({ n, k: 'Page', f: () => { location.hash = a.dataset.view; } }); });
    [['Export CSV', exportCSV], ['Download backup', backup]].forEach(([n, f]) => { if (hit(n)) out.push({ n, k: 'Action', f }); });
    if (auth && me && hit('Sign out')) out.push({ n: 'Sign out', k: 'Action', f: signOut });
    if (q && sample) out.push({ n: `Ask the assistant: “${raw}”`, k: 'Assistant', f: () => { $('aiQuestion').value = raw; location.hash = 'assistant'; aiAsk(); } });
    cmd = out; cmdAt = 0; const ul = $('cmdkList'); ul.innerHTML = '';
    if (!out.length) { ul.innerHTML = '<li class="empty">Nothing matches. Try a customer name or an order number.</li>'; $('cmdkInput').removeAttribute('aria-activedescendant'); return; }
    out.forEach((it, i) => {
      const li = document.createElement('li'); li.id = 'cmdk-' + i; li.setAttribute('role', 'option');
      const n = document.createElement('span'); n.textContent = it.n; li.appendChild(n);
      if (it.s) { const s = document.createElement('span'); s.className = 's'; s.textContent = it.s; li.appendChild(s); }
      const k = document.createElement('small'); k.textContent = it.k; li.appendChild(k);
      li.addEventListener('pointermove', () => { if (cmdAt !== i) cmdMark(i); }); li.addEventListener('click', () => cmdRun(i)); ul.appendChild(li);
    });
    cmdMark(0);
  }
  function cmdMark(i) { cmdAt = (i + cmd.length) % cmd.length; [...$('cmdkList').children].forEach((li, x) => { li.setAttribute('aria-selected', String(x === cmdAt)); if (x === cmdAt) li.scrollIntoView({ block: 'nearest' }); }); $('cmdkInput').setAttribute('aria-activedescendant', 'cmdk-' + cmdAt); }
  function cmdRun(i) { const it = cmd[i]; if (!it) return; $('cmdk').close(); it.f(); }
  function cmdOpen() { const d = $('cmdk'); if (d.open || !$('login').hidden) return; $('cmdkInput').value = ''; d.showModal(); cmdBuild(); $('cmdkInput').focus(); }

  // ---------- render: orders ----------
  let layout = 'list'; try { layout = localStorage.getItem('j2m-ops-layout') === 'board' ? 'board' : 'list'; } catch { /* default */ }
  let glide = false;
  async function moveOrder(id, status) {
    const o = S.orders[id]; if (!o || o.status === status) return; const next = { ...o, status }; glide = true;
    if (status === 'delivered') next.deliveredAt = today(); else delete next.deliveredAt;
    stamp(next, stockState(o));
    try { await put('orders', next); toast(`${o.customer} moved to ${statusLabel(status)}.${stockNote(o, next)}`); } catch (err) { toast('Could not move: ' + (err.message || err)); }
  }
  // What a save did to stock, for the toast: what is now low, or that stock came back.
  function stockNote(before, after) {
    const had = Object.keys((before && before.used) || {}).length, ids = Object.keys(after.used || {});
    if (had && !ids.length) return ' Stock put back.';
    if (after.used === (before && before.used) || !ids.length) return '';
    const low = stockView().filter((v) => ids.includes(v.x.id) && (v.st === 'out' || v.st === 'low'));
    return low.length ? ` Low stock: ${low.slice(0, 3).map((v) => `${v.x.name} (${leftText(v)})`).join(', ')}.` : ' Stock updated.';
  }
  function renderBoard(q) {
    if (glide && document.startViewTransition && !calm.matches && S.view === 'orders') { glide = false; document.startViewTransition(() => renderBoard(q)); return; }
    glide = false; const el = $('orderList'); const cols = STATUSES.filter((s) => s.k !== 'cancelled'); el.innerHTML = '';
    cols.forEach((s, x) => {
      const rows = list('orders').filter((o) => o.status === s.k && (!q || [o.customer, o.no, o.contact, itemsText(o)].join(' ').toLowerCase().includes(q))).sort((a, b) => (a.due || '9').localeCompare(b.due || '9'));
      const col = document.createElement('section'); col.className = 'bcol'; col.setAttribute('aria-label', s.l);
      col.innerHTML = `<header><span class="dot c-${s.k}"></span><b>${esc(s.l)}</b><span>${rows.length}</span></header>`;
      col.addEventListener('dragover', (e) => { e.preventDefault(); col.classList.add('over'); });
      col.addEventListener('dragleave', (e) => { if (!col.contains(e.relatedTarget)) col.classList.remove('over'); });
      col.addEventListener('drop', (e) => { e.preventDefault(); col.classList.remove('over'); moveOrder(e.dataTransfer.getData('text/plain'), s.k); });
      rows.forEach((o) => {
        const d = document.createElement('div'); d.className = 'bcard'; d.draggable = true; d.dataset.id = o.id; d.style.viewTransitionName = 'card-' + String(o.id).replace(/[^a-zA-Z0-9_-]/g, ''); const bal = balance(o), left = o.due ? daysUntil(o.due) : null, next = cols[x + 1];
        d.innerHTML = `<button type="button" class="open"><b>${esc(o.customer)}</b><span>${(o.items || []).map((i) => `${esc(i.qty)}× ${esc(i.size)} ${esc(i.package)}`).join(', ')}</span></button><div class="bfoot"><span>${fmt(o.total)}${bal > 0 ? ` <em class="owe">${fmt(bal)} due</em>` : ''}</span>${left !== null && OPEN(o) ? `<span class="${left < 0 ? 'late' : ''}">${left < 0 ? -left + 'd late' : left === 0 ? 'Today' : esc(o.due.slice(5))}</span>` : ''}</div>${next ? `<button type="button" class="next">Move to ${esc(next.l)}</button>` : ''}`;
        d.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', o.id); e.dataTransfer.effectAllowed = 'move'; });
        d.querySelector('.open').addEventListener('click', () => openOrder(o.id));
        if (next) d.querySelector('.next').addEventListener('click', () => moveOrder(o.id, next.k));
        col.appendChild(d);
      });
      el.appendChild(col);
    });
  }
  function renderOrders() {
    const board = layout === 'board'; $('orderList').classList.toggle('board', board); $('orderStatusFilter').hidden = board;
    [...$('orderLayout').children].forEach((b) => { b.classList.toggle('on', b.dataset.l === layout); b.setAttribute('aria-pressed', String(b.dataset.l === layout)); });
    if (board) { renderBoard(($('orderSearch').value || '').toLowerCase()); return; }
    const q = ($('orderSearch').value || '').toLowerCase(); const st = $('orderStatusFilter').value;
    const rows = list('orders').filter((o) => (!st || o.status === st) && (!q || [o.customer, o.no, o.contact, itemsText(o)].join(' ').toLowerCase().includes(q)))
      .sort((a, b) => (OPEN(b) - OPEN(a)) || (b.createdAt || '').localeCompare(a.createdAt || ''));
    const el = $('orderList'); el.innerHTML = '';
    if (!rows.length) { el.innerHTML = `<div class="empty">${list('orders').length ? 'No orders match.' : 'No orders yet. Use <b>New order</b> at the top, or paste a customer message in the Assistant.'}</div>`; return; }
    rows.forEach((o) => {
      const b = document.createElement('button'); b.className = 'orow'; const bal = balance(o);
      const ini = (o.customer || '?').trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
      b.innerHTML = `<span class="av" aria-hidden="true">${esc(ini)}</span><span class="no">${esc(o.no)}</span><span class="oinfo"><span class="cust">${esc(o.customer)}</span><span class="items">${(o.items || []).map((i) => `<span class="chipitem">${esc(i.qty)}× ${esc(i.size)} · ${esc(i.package)}</span>`).join('')}${o.due ? `<span class="chipitem">due ${esc(o.due)}</span>` : ''}</span></span><span class="pill s-${esc(o.status)}"><i></i>${esc(statusLabel(o.status))}</span><span class="amt ${bal > 0 && OPEN(o) ? 'due' : ''}"><b>${fmt(o.total)}</b><small${bal > 0 && o.status !== 'cancelled' ? ' class="owe"' : ''}>${bal > 0 ? 'balance ' + fmt(bal) : 'paid'}</small></span>`;
      b.addEventListener('click', () => openOrder(o.id)); el.appendChild(b);
    });
  }

  // ---------- render: stock ----------
  let counting = false;
  const ruleText = (x) => `${x.size || 'Every size'} · ${(x.packages || []).length ? x.packages.join(', ') : 'every package'}`;
  const ruleBroken = (x) => (x.size && !S.settings.sizes.includes(x.size)) || (x.packages || []).some((p) => !S.settings.packages.includes(p));
  function renderStock() {
    const all = stockView(), n = (st) => all.filter((v) => v.st === st).length; if (!all.length) counting = false;
    $('stockEmpty').hidden = !!all.length; $('stockTiles').hidden = $('stockCard').hidden = !all.length;
    $('stockCount').hidden = counting || !all.length; $('stockAdd').hidden = counting; $('stockSave').hidden = $('stockCancel').hidden = !counting;
    $('stockLede').textContent = counting ? 'Type what is on the shelf right now. Leave a box empty to skip that item.' : 'Counts go down by themselves when an order moves to Printing, and come back if it moves back.';
    if (!all.length) return;
    $('stockTiles').innerHTML = [['Items tracked', all.length, n('new') ? n('new') + ' not counted yet' : 'all counted'], ['Running low', n('low'), n('low') ? 'at or under their warning level' : 'nothing low'], ['Out of stock', n('out'), n('out') ? 'restock before the next print' : 'nothing out']].map(([t, v, s]) => `<div class="stat"><span class="k">${t}</span><div class="big">${v}</div><p class="hint">${s}</p></div>`).join('');
    const tb = $('stockTable').querySelector('tbody'); if (counting && tb.querySelector('.countin')) return;   // keep what is being typed
    tb.innerHTML = '';
    all.forEach((v) => {
      const x = v.x, tr = document.createElement('tr'), tag = v.st === 'out' ? '<span class="out">Out</span> ' : v.st === 'low' ? '<span class="owe">Low</span> ' : '';
      tr.innerHTML = `<td><button type="button" class="cname">${esc(x.name)}</button><small class="sub">${esc(ruleText(x))}${ruleBroken(x) ? ' <span class="warn">· not in the price list</span>' : ''}</small></td>`
        + (counting ? `<td class="num"><input type="number" class="countin" min="0" step="1" inputmode="numeric" data-id="${esc(x.id)}" value="${v.st === 'new' ? '' : v.on}" placeholder="Count" aria-label="Count for ${esc(x.name)}"></td><td class="num">${v.recent || '—'}</td><td></td>`
          : `<td class="num">${v.st === 'new' ? '<span class="muted">Not counted</span>' : tag + `<b>${v.on}</b>`}</td><td class="num">${v.recent || '—'}</td><td class="num"><button type="button" class="btn small">Add stock</button></td>`);
      tr.querySelector('.cname').addEventListener('click', () => openStock(x.id));
      if (!counting) tr.querySelector('.btn').addEventListener('click', () => openStock(x.id, true));
      tb.appendChild(tr);
    });
  }
  function setCounting(on) { counting = on; $('stockTable').querySelector('tbody').innerHTML = ''; renderStock(); if (on) { const first = document.querySelector('#stockTable .countin'); if (first) first.focus(); } }
  async function saveCounts() {
    const view = Object.fromEntries(stockView().map((v) => [v.x.id, v])), at = new Date().toISOString(); let n = 0;
    try {
      for (const inp of document.querySelectorAll('#stockTable .countin')) {
        const v = view[inp.dataset.id]; if (!v || inp.value === '') continue; const want = Math.max(0, Math.round(+inp.value || 0));
        if (v.x.counted && want === v.on) continue;
        await put('stock', { ...v.x, base: want + v.took, counted: true, log: addLog(v.x, { at, set: want }) }); n++;
      }
      setCounting(false); toast(n ? `${plural(n, 'count')} saved` : 'No counts changed');
    } catch (err) { toast('Could not save: ' + (err.message || err)); }
  }
  // One item per size for paper, frames and glass, matched to the packages that use them. Nothing is counted yet.
  async function stockStarter() {
    const s = S.settings, using = (w) => s.packages.filter((p) => p.toLowerCase().includes(w)), fr = using('frame'), gl = using('glass'), at = new Date().toISOString();
    const mk = (name, size, packages) => ({ id: uid(), name, size, packages, base: 0, low: 5, counted: false, log: [], createdAt: at });
    const items = []; s.sizes.forEach((z) => { items.push(mk('Paper ' + z, z, [])); if (fr.length) items.push(mk('Frame ' + z, z, fr)); if (gl.length) items.push(mk('Glass ' + z, z, gl)); });
    $('stockStart').disabled = true;
    try { for (const x of items) await put('stock', x); setCounting(true); toast(`${plural(items.length, 'item')} added. Type in what you have, then save.`); }
    catch (err) { toast('Could not add: ' + (err.message || err)); } finally { $('stockStart').disabled = false; }
  }
  // The stock dialog has two faces: the item itself (name, what uses it, count, warning level) and a quick "some arrived".
  function openStock(id, arriving) {
    const x = id ? S.stock[id] : null; if (id && !x) return; const v = x && stockView().find((r) => r.x.id === id), s = S.settings;
    $('st-id').value = id || ''; $('stockForm').hidden = !!arriving; $('restockForm').hidden = !arriving;
    $('st-title').textContent = arriving ? 'Add stock: ' + x.name : x ? 'Edit stock item' : 'New stock item';
    if (arriving) { $('rs-now').textContent = v.st === 'new' ? 'Not counted yet. What you enter becomes the count.' : `${v.on} on hand now.`; $('rs-qty').value = ''; $('rs-status').textContent = ''; }
    else {
      $('st-name').value = x ? x.name : ''; $('st-low').value = x ? (x.low ?? 0) : 5; $('st-count').value = v && v.st !== 'new' ? v.on : ''; $('st-countLabel').textContent = x ? 'On hand now' : 'How many you have now';
      const sizes = x && x.size && !s.sizes.includes(x.size) ? s.sizes.concat(x.size) : s.sizes, packs = [...new Set(s.packages.concat((x && x.packages) || []))];
      $('st-size').innerHTML = '<option value="">Every size</option>' + sizes.map((z) => `<option ${x && x.size === z ? 'selected' : ''}>${esc(z)}</option>`).join('');
      $('st-packages').innerHTML = '<legend>Used by these packages</legend>' + packs.map((p) => `<label class="chk"><input type="checkbox" value="${esc(p)}" ${x && (x.packages || []).includes(p) ? 'checked' : ''}> ${esc(p)}</label>`).join('');
      const log = ((x && x.log) || []).slice(-4).reverse().map((e) => `${String(e.at).slice(0, 10)}: ${e.set != null ? 'counted ' + e.set : '+' + e.d + ' added'}`);
      $('st-history').hidden = !x; $('st-history').textContent = x ? `Orders have taken ${v.took} so far.` + (log.length ? ' Recent changes: ' + log.join('; ') + '.' : '') : '';
      $('st-delete').hidden = !x; $('st-status').textContent = ''; stockRule();
    }
    $('stockDialog').hidden = false; $('dialogScrim').hidden = false; (arriving ? $('rs-qty') : $('st-name')).focus();
  }
  function stockRule() {
    const size = $('st-size').value, p = [...$('st-packages').querySelectorAll('input:checked')].map((i) => i.value);
    $('st-rule').textContent = `One is taken for every ${size ? size + ' piece' : 'piece of any size'} ordered as ${p.length ? p.join(' or ') : 'any package'}, when the order moves to Printing. Tick no package to mean all of them.`;
  }
  function closeStock() { $('stockDialog').hidden = true; $('dialogScrim').hidden = true; }
  async function saveStock(e) {
    e.preventDefault(); const id = $('st-id').value, old = id && S.stock[id], v = old && stockView().find((r) => r.x.id === id), at = new Date().toISOString();
    const x = Object.assign({ id: uid(), base: 0, counted: false, log: [], createdAt: at }, old || {});
    x.name = $('st-name').value.trim(); x.size = $('st-size').value; x.packages = [...$('st-packages').querySelectorAll('input:checked')].map((i) => i.value); x.low = Math.max(0, Math.round(+$('st-low').value || 0));
    const c = $('st-count').value; if (c !== '') { const want = Math.max(0, Math.round(+c || 0)); if (!x.counted || want !== v.on) { x.base = want + (v ? v.took : 0); x.counted = true; x.log = addLog(x, { at, set: want }); } }
    $('st-status').textContent = 'Saving…';
    try { await put('stock', x); closeStock(); toast(x.name + ' saved'); } catch (err) { $('st-status').textContent = 'Could not save: ' + (err.message || err); }
  }
  async function saveRestock(e) {
    e.preventDefault(); const x = S.stock[$('st-id').value], v = x && stockView().find((r) => r.x.id === x.id), n = Math.round(+$('rs-qty').value || 0); if (!x || n < 1) return;
    $('rs-status').textContent = 'Saving…';
    try { await put('stock', { ...x, base: x.counted ? (+x.base || 0) + n : n + v.took, counted: true, log: addLog(x, { at: new Date().toISOString(), d: n }) }); closeStock(); toast(`${n} added to ${x.name}`); }
    catch (err) { $('rs-status').textContent = 'Could not save: ' + (err.message || err); }
  }

  // ---------- render: customers (built from orders, matched by name) ----------
  function renderCustomers() {
    const by = {};
    list('orders').forEach((o) => {
      const k = (o.customer || 'Unknown').trim().toLowerCase().replace(/\s+/g, ' '); const x = (by[k] = by[k] || { name: o.customer || 'Unknown', contact: '', n: 0, paid: 0, bal: 0, last: null });
      if (o.contact && !x.contact) x.contact = o.contact; x.paid += paid(o);
      if (o.status !== 'cancelled') { x.n++; x.bal += balance(o); }
      if (!x.last || (o.createdAt || '') > (x.last.createdAt || '')) x.last = o;
    });
    const all = Object.values(by), repeat = all.filter((x) => x.n > 1).length, owing = all.filter((x) => x.bal > 0);
    $('custTiles').innerHTML = [['Customers', all.length, 'with at least one order'], ['Repeat customers', repeat, all.length ? Math.round((repeat / all.length) * 100) + '% came back' : 'none yet'], ['Still owing', fmt(owing.reduce((a, x) => a + x.bal, 0)), owing.length + (owing.length === 1 ? ' customer' : ' customers')]].map(([t, v, s]) => `<div class="stat"><span class="k">${t}</span><div class="big">${v}</div><p class="hint">${s}</p></div>`).join('');
    const q = ($('custSearch').value || '').toLowerCase(); const tb = $('custTable').querySelector('tbody'); tb.innerHTML = '';
    const rows = all.filter((x) => (x.name + ' ' + x.contact).toLowerCase().includes(q)).sort((a, b) => b.paid - a.paid || b.n - a.n);
    if (!rows.length) tb.innerHTML = `<tr><td colspan="7" class="muted">${all.length ? 'No customers match.' : 'Customers appear here when you add orders.'}</td></tr>`;
    rows.forEach((x) => {
      const tr = document.createElement('tr'); tr.innerHTML = `<td><button type="button" class="cname">${esc(x.name)}</button>${x.n > 1 ? ' <span class="pill s-ready">Repeat</span>' : ''}</td><td>${esc(x.contact || '—')}</td><td class="num">${x.n}</td><td class="num">${fmt(x.paid)}</td><td class="num">${x.bal > 0 ? `<span class="owe">${fmt(x.bal)}</span>` : fmt(x.bal)}</td><td>${esc((x.last.createdAt || '').slice(0, 10))}</td><td class="num"><button type="button" class="btn small">Repeat order</button></td>`;
      tr.querySelector('.cname').addEventListener('click', () => showOrders('', x.name));
      tr.querySelector('.btn').addEventListener('click', () => repeatOrder(x.last)); tb.appendChild(tr);
    });
  }
  // Same customer and items as a past order, at today's price-list prices where there is one.
  function repeatOrder(o) {
    openOrder(null, { customer: o.customer, contact: o.contact, channel: o.channel, type: o.type, fulfil: o.fulfil, items: (o.items || []).map((i) => ({ size: i.size, package: i.package, qty: i.qty, unit: S.settings.prices[i.package + '|' + i.size] ?? i.unit })) });
    toast('New order from ' + o.no + '. Check it, then save.');
  }
  function printOrder(o) {
    const s = S.settings, row = (a, b, k) => `<tr class="${k || ''}"><td colspan="3">${a}</td><td>${b}</td></tr>`;
    $('printDoc').innerHTML = `<header><div><div class="lock">${$('logoMark').outerHTML.replace(' id="logoMark"', '')}${document.querySelector('.brand .logo-word').outerHTML}</div><h1>${esc(s.name)}</h1></div><div><b>Order summary</b><br>${esc(o.no)}<br>${esc((o.createdAt || '').slice(0, 10))}</div></header>
      <p><b>${esc(o.customer)}</b><br>${esc(o.contact || '')}</p><p>${[o.fulfil, o.due && 'Due ' + o.due].filter(Boolean).map(esc).join(' · ')}</p>
      <table><thead><tr><th>Item</th><th>Qty</th><th>Each</th><th>Amount</th></tr></thead><tbody>${(o.items || []).map((i) => `<tr><td>${esc(i.size)} ${esc(i.package)}</td><td>${esc(i.qty)}</td><td>${fmt(i.unit)}</td><td>${fmt(i.qty * i.unit)}</td></tr>`).join('')}</tbody>
      <tfoot>${o.discount ? row('Discount', '−' + fmt(o.discount)) : ''}${o.delivery ? row('Delivery', fmt(o.delivery)) : ''}${row('Total', fmt(o.total), 'tot')}${row('Paid', fmt(paid(o)))}${row('Balance', fmt(balance(o)), 'tot')}</tfoot></table>
      ${s.payinfo && balance(o) > 0 ? `<p class="pay">${esc(s.payinfo)}</p>` : ''}<p class="fine">This is an order summary, not an official receipt or invoice.</p>`;
    window.print();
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
    const s = S.settings; if (!s) return; takeRenames();
    $('s-apikey').value = s.apiKey || ''; $('s-model').value = s.model || 'claude-sonnet-5-6';
    $('s-name').value = s.name; $('s-payinfo').value = s.payinfo; $('s-goal').value = s.goal || ''; $('s-deposit').value = s.deposit; $('s-leadtime').value = s.leadtime; $('s-minpx').value = s.minpx; $('s-root').value = s.root; $('s-subfolders').value = s.subfolders;
    ['quote', 'images', 'paid', 'ready'].forEach((k) => { $('t-' + k).value = s.templates[k]; });
    renderPriceTable(s); renderFolderPreview();
  }
  function renderPriceTable(s) {
    const t = $('priceTable'); t.querySelector('thead').innerHTML = '<tr><th>Size \\ Package</th>' + s.packages.map((p, i) => `<th><input type="text" data-pkg="${i}" value="${esc(p)}"> <button type="button" class="rm" data-rmpkg="${i}" title="Remove package" aria-label="Remove package">${X}</button></th>`).join('') + '</tr>';
    t.querySelector('tbody').innerHTML = s.sizes.map((sz, i) => `<tr><td><input type="text" data-size="${i}" value="${esc(sz)}"> <button type="button" class="rm" data-rmsize="${i}" title="Remove size" aria-label="Remove size">${X}</button></td>` + s.packages.map((p) => `<td><input type="number" min="0" data-price="${esc(p)}|${esc(sz)}" value="${s.prices[p + '|' + sz] ?? ''}" placeholder="—"></td>`).join('') + '</tr>').join('');
  }
  function renderFolderPreview() {
    const root = $('s-root').value || '~/J2M Orders'; const subs = ($('s-subfolders').value || '').split(',').map((x) => x.trim()).filter(Boolean);
    $('folderPreview').textContent = `${root}/\n└── 2026/\n    └── ORD-0012 Maria Santos/\n` + subs.map((x, i) => `        ${i === subs.length - 1 ? '└──' : '├──'} ${x}/`).join('\n');
  }
  const renamed = { sizes: {}, packages: {} };   // old name -> new name, kept until Settings is saved
  function noteRenames(kind, was, now) { was.forEach((a, i) => { const b = now[i]; if (!b || a === b) return; const m = renamed[kind], from = Object.keys(m).find((k) => m[k] === a) || a; if (from === b) delete m[from]; else m[from] = b; }); }
  function takeRenames() { const r = { z: renamed.sizes, p: renamed.packages }; renamed.sizes = {}; renamed.packages = {}; return r; }
  // A renamed size or package keeps working: stock items that use it follow, and so do orders that are not printed yet.
  async function followRenames({ z, p }) {
    if (!Object.keys(z).length && !Object.keys(p).length) return;
    for (const x of list('stock')) { const size = z[x.size] || x.size, packages = (x.packages || []).map((n) => p[n] || n); if (size !== x.size || packages.join('|') !== (x.packages || []).join('|')) await put('stock', { ...x, size, packages }); }
    for (const o of list('orders')) { if (PRINTED(o) || o.status === 'cancelled' || !(o.items || []).some((i) => z[i.size] || p[i.package])) continue; await put('orders', { ...o, items: o.items.map((i) => ({ ...i, size: z[i.size] || i.size, package: p[i.package] || i.package })) }); }
  }
  function collectSettings() {
    const s = Object.assign({}, S.settings);
    s.apiKey = $('s-apikey').value.trim(); s.model = $('s-model').value.trim() || 'claude-sonnet-5-6';
    s.name = $('s-name').value.trim() || 'J2M Prints'; s.payinfo = $('s-payinfo').value.trim(); s.goal = +$('s-goal').value || 0; s.deposit = +$('s-deposit').value || 0; s.leadtime = +$('s-leadtime').value || 7; s.minpx = +$('s-minpx').value || 2400; s.root = $('s-root').value.trim() || '~/J2M Orders'; s.subfolders = $('s-subfolders').value.trim();
    s.templates = {}; ['quote', 'images', 'paid', 'ready'].forEach((k) => { s.templates[k] = $('t-' + k).value; });
    const pk = [...document.querySelectorAll('[data-pkg]')].map((i) => i.value.trim()); const sz = [...document.querySelectorAll('[data-size]')].map((i) => i.value.trim());
    const prices = {}; document.querySelectorAll('[data-price]').forEach((i) => { const [p, z] = i.dataset.price.split('|'); const np = pk[S.settings.packages.indexOf(p)] ?? p, nz = sz[S.settings.sizes.indexOf(z)] ?? z; if (i.value !== '') prices[np + '|' + nz] = +i.value; });
    noteRenames('packages', S.settings.packages, pk); noteRenames('sizes', S.settings.sizes, sz);
    s.packages = pk.filter(Boolean); s.sizes = sz.filter(Boolean); s.prices = prices; return s;
  }

  function renderAll() {
    if (!S.settings) return;
    const sf = $('orderStatusFilter'); if (sf.options.length === 1) STATUSES.forEach((s) => sf.add(new Option(s.l, s.k)));
    renderDashboard(); renderOrders(); renderStock(); renderCustomers(); renderMoney(); renderReceipts();
    if (S.editing && S.editing.id && S.orders[S.editing.id]) renderDrawerExtras(S.orders[S.editing.id]);
    if (S.editing) renderNeed();
  }

  // ---------- order drawer ----------
  function nextNo() { const n = list('orders').map((o) => +String(o.no || '').replace(/\D/g, '') || 0); return 'ORD-' + String(Math.max(0, ...n) + 1).padStart(4, '0'); }
  function openOrder(id, prefill) {
    const o = id ? S.orders[id] && JSON.parse(JSON.stringify(S.orders[id])) : Object.assign({ id: uid(), no: nextNo(), status: 'inquiry', channel: 'Facebook', type: 'Individual', fulfil: 'Pickup', items: [{ size: S.settings.sizes[0], package: S.settings.packages[1] || S.settings.packages[0], qty: 1 }], createdAt: new Date().toISOString(), thumbs: [] }, prefill || {});
    if (!o) return; S.editing = { id: id || null, draft: o, was: id ? stockState(o) : null };
    $('d-no').textContent = o.no; $('d-title').textContent = id ? o.customer : 'New order'; ['d-delete', 'd-after', 'd-repeat', 'd-print'].forEach((x) => { $(x).hidden = !id; });
    $('o-customer').value = o.customer || ''; $('o-contact').value = o.contact || ''; $('o-channel').value = o.channel || 'Facebook'; $('o-type').value = o.type || 'Individual'; $('o-due').value = o.due || ''; $('o-fulfil').value = o.fulfil || 'Pickup';
    $('o-discount').value = o.discount || 0; $('o-delivery').value = o.delivery || 0; $('o-notes').value = o.notes || '';
    $('o-imgReceived').checked = !!o.imgReceived; $('o-imgResOk').checked = !!o.imgResOk; $('o-imgApproved').checked = !!o.imgApproved;
    $('o-status').textContent = ''; $('d-reply').value = ''; $('d-replyStatus').textContent = '';
    renderItems(o.items || []); renderStepper(o.status); if (id) renderDrawerExtras(S.orders[id]);
    $('drawer').hidden = false; $('drawerScrim').hidden = false; $('o-customer').focus();
  }
  function closeDrawer() { $('drawer').hidden = true; $('drawerScrim').hidden = true; S.editing = null; }
  function renderStepper(status) {
    const st = $('d-stepper'); st.innerHTML = ''; const idx = STATUSES.findIndex((s) => s.k === status);
    STATUSES.forEach((s, i) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = s.l; b.className = (s.k === status ? 'on' : i < idx && status !== 'cancelled' ? 'done' : '') + (s.k === 'cancelled' ? ' cancel' : ''); b.addEventListener('click', () => { S.editing.draft.status = s.k; renderStepper(s.k); renderNeed(); }); st.appendChild(b); });
  }
  function renderItems(items) {
    const el = $('o-items'); el.innerHTML = ''; const s = S.settings;
    items.forEach((it, i) => {
      if (it.unit == null) it.unit = s.prices[it.package + '|' + it.size];   // count the price-list price, not just show it
      const row = document.createElement('div'); row.className = 'item';
      row.innerHTML = `<select data-f="size" aria-label="Size">${s.sizes.map((z) => `<option ${z === it.size ? 'selected' : ''}>${esc(z)}</option>`).join('')}${s.sizes.includes(it.size) ? '' : `<option selected>${esc(it.size)}</option>`}</select><select data-f="package" aria-label="Package">${s.packages.map((p) => `<option ${p === it.package ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select><input type="number" data-f="qty" min="1" value="${+it.qty || 1}" aria-label="Quantity"><input type="number" data-f="unit" min="0" placeholder="₱ each" value="${it.unit ?? (s.prices[it.package + '|' + it.size] ?? '')}" aria-label="Unit price"><button type="button" class="rm" title="Remove item" aria-label="Remove item">${X}</button>`;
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
    $('o-total').textContent = fmt(t); renderNeed(); return t;
  }
  // Under the items: what this order needs from stock, or what it already took.
  function renderNeed() {
    const el = $('o-stock'), e = S.editing; if (!e || !list('stock').length) { el.hidden = true; return; }
    const d = e.draft, view = Object.fromEntries(stockView().map((v) => [v.x.id, v])), name = (id) => (view[id] ? view[id].x.name : 'a removed item');
    const kept = d.status === 'cancelled' || (PRINTED(d) && e.was && e.was.printed && e.was.sig === itemSig(d));
    if (kept) { const got = Object.entries(d.used || {}); el.hidden = !got.length; el.textContent = got.length ? 'Taken from stock: ' + got.map(([id, n]) => `${n}× ${name(id)}`).join(', ') + '.' : ''; return; }
    const need = Object.entries(usage(d)); el.hidden = !need.length; if (!need.length) return;
    el.innerHTML = (PRINTED(d) ? 'Saving takes from stock: ' : 'Needs from stock: ') + need.map(([id, n]) => {
      const v = view[id], have = v.on + ((d.used || {})[id] || 0);
      return `${n}× ${esc(v.x.name)} <span class="${v.st !== 'new' && have < n ? 'warn' : ''}">(${v.st === 'new' ? 'not counted yet' : have < n ? `only ${Math.max(0, have)} on hand` : have + ' on hand'})</span>`;
    }).join(', ') + '.';
  }
  async function saveOrder(e) {
    e.preventDefault(); const d = S.editing.draft;
    d.customer = $('o-customer').value.trim(); d.contact = $('o-contact').value.trim(); d.channel = $('o-channel').value; d.type = $('o-type').value; d.due = $('o-due').value; d.fulfil = $('o-fulfil').value;
    d.discount = +$('o-discount').value || 0; d.delivery = +$('o-delivery').value || 0; d.notes = $('o-notes').value.trim();
    d.imgReceived = $('o-imgReceived').checked; d.imgResOk = $('o-imgResOk').checked; d.imgApproved = $('o-imgApproved').checked;
    d.items = (d.items || []).map((i) => ({ size: i.size, package: i.package, qty: +i.qty || 1, unit: +i.unit || 0 })); d.total = calcTotal(d.items);
    if (d.status === 'delivered' && !d.deliveredAt) d.deliveredAt = today(); d.folder = orderFolder(d);
    const saved = S.editing.id && S.orders[S.editing.id]; if (saved) d.thumbs = saved.thumbs || [];   // previews save on their own; keep the newest list
    const before = { used: d.used }; stamp(d, S.editing.was);
    $('o-status').textContent = 'Saving…';
    try { await put('orders', JSON.parse(JSON.stringify(d))); $('o-status').textContent = 'Saved.' + stockNote(before, d); S.editing.was = stockState(d); renderNeed(); const wasNew = !S.editing.id; S.editing.id = d.id; $('d-title').textContent = d.customer; ['d-delete', 'd-after', 'd-repeat', 'd-print'].forEach((x) => { $(x).hidden = false; }); renderDrawerExtras(S.orders[d.id] || d); if (wasNew) toast(d.no + ' created'); }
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
    (o.thumbs || []).forEach((t, i) => { const d = document.createElement('div'); d.className = 't'; d.innerHTML = `<img src="${esc(assetUrl(t.id))}" alt="${esc(t.name || 'preview')}" title="${esc(t.name || '')}"><button type="button" class="x" title="Remove preview" aria-label="Remove preview">${X}</button>`; d.querySelector('img').addEventListener('click', () => lightbox(assetUrl(t.id), t.name)); d.querySelector('.x').addEventListener('click', async () => { if (!confirmInline('Remove this preview?')) return; o.thumbs.splice(i, 1); await put('orders', o); if (assets) assets.delete(t.id).catch(() => {}); }); th.appendChild(d); });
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
    const data = { today: today(), orders: list('orders').map((o) => ({ no: o.no, customer: o.customer, type: o.type, channel: o.channel, status: statusLabel(o.status), items: o.items, total: o.total, paid: paid(o), balance: balance(o), costs: sum(orderCosts(o.id)), created: (o.createdAt || '').slice(0, 10), due: o.due })), payments: list('payments').map((p) => ({ date: p.date, amount: p.amount, method: p.method, order: S.orders[p.orderId]?.no })), expenses: list('expenses').map((e) => ({ date: e.date, amount: e.amount, category: e.category, note: e.note, order: S.orders[e.orderId]?.no })), stock: stockView().map((v) => ({ item: v.x.name, onHand: v.st === 'new' ? 'not counted' : v.on, warnAt: v.x.low, usedLast30Days: v.recent })) };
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
    const setRange = (r) => { S.range = r; [...$('dashRange').children].forEach((x) => { x.classList.toggle('on', x.dataset.range === r); x.setAttribute('aria-pressed', String(x.dataset.range === r)); }); renderDashboard(); };
    $('dashRange').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setRange(b.dataset.range); });
    // shell
    $('topNew').addEventListener('click', () => openOrder(null));
    $('sideToggle').addEventListener('click', () => { railPref = !railPref; try { localStorage.setItem('j2m-ops-rail', railPref ? '1' : '0'); } catch { /* ignore */ } setRail(); });
    narrow.addEventListener('change', setRail); phone.addEventListener('change', setRail); setRail();
    new ResizeObserver(() => movePill(false)).observe($('tabs'));
    $('hBell').addEventListener('click', () => setTimeout(() => $('attnCard').scrollIntoView({ block: 'nearest', behavior: calm.matches ? 'auto' : 'smooth' }), 60));
    if (!/Mac|iPhone|iPad/.test(navigator.platform)) $('hKey').textContent = 'Ctrl K';
    // search and commands
    $('hSearch').addEventListener('click', cmdOpen); $('cmdkInput').addEventListener('input', cmdBuild);
    $('cmdkInput').addEventListener('keydown', (e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (cmd.length) cmdMark(cmdAt + (e.key === 'ArrowDown' ? 1 : -1)); } else if (e.key === 'Enter') { e.preventDefault(); cmdRun(cmdAt); } });
    $('cmdk').addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
    addEventListener('keydown', (e) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
      if ((e.key === 'k' || e.key === 'K') && (e.metaKey || e.ctrlKey)) { e.preventDefault(); if ($('cmdk').open) $('cmdk').close(); else cmdOpen(); }
      else if (e.key === '/' && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); cmdOpen(); }
    });
    // profit trend: pointer, touch and arrow keys
    const tr = $('trend'), nearest = (e) => { if (!trend || !trend.pts.length) return -1; const px = e.clientX - tr.getBoundingClientRect().left; return Math.round((px - trend.x(0)) / (trend.x(1) - trend.x(0))); };
    tr.addEventListener('pointermove', (e) => trendShow(Math.max(0, nearest(e)))); tr.addEventListener('pointerdown', (e) => trendShow(Math.max(0, nearest(e)))); tr.addEventListener('pointerleave', () => trendShow(-1));
    tr.addEventListener('focus', () => { if (tr.matches(':focus-visible')) trendShow(trend && trend.pts.length ? trend.pts.length - 1 : -1); }); tr.addEventListener('blur', () => trendShow(-1));
    tr.addEventListener('keydown', (e) => { if (!trend || !trend.pts.length) return; if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); trendShow((trend.i < 0 ? trend.pts.length - 1 : trend.i) + (e.key === 'ArrowRight' ? 1 : -1)); } else if (e.key === 'Escape') trendShow(-1); });
    new ResizeObserver(() => { if (S.settings) drawTrend(false); }).observe(tr);
    $('signOutBtn').addEventListener('click', signOut);
    $('acctPassBtn').addEventListener('click', async () => {
      const pw = $('acctPass').value, st = $('acctStatus'); if (pw.length < 10) { st.textContent = 'Use at least 10 characters.'; return; }
      st.textContent = 'Saving…'; try { await auth.setPassword(pw); $('acctPass').value = ''; st.textContent = 'Password changed.'; } catch (err) { st.textContent = 'Could not change it: ' + (err.message || err); }
    });
    $('backupBtn').addEventListener('click', backup); $('restoreFile').addEventListener('change', (e) => { if (e.target.files[0]) restore(e.target.files[0]); e.target.value = ''; });
    $('receiptKind').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; S.rkind = b.dataset.kind; [...$('receiptKind').children].forEach((x) => x.classList.toggle('on', x === b)); renderReceipts(); });
    $('orderLayout').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; layout = b.dataset.l; try { localStorage.setItem('j2m-ops-layout', layout); } catch { /* ignore */ } renderOrders(); });
    $('custSearch').addEventListener('input', renderCustomers);
    $('d-repeat').addEventListener('click', () => repeatOrder(S.orders[S.editing.id])); $('d-print').addEventListener('click', () => printOrder(S.orders[S.editing.id]));
    $('orderSearch').addEventListener('input', renderOrders); $('orderStatusFilter').addEventListener('change', renderOrders);
    $('d-close').addEventListener('click', closeDrawer); $('drawerScrim').addEventListener('click', closeDrawer);
    $('orderForm').addEventListener('submit', saveOrder);
    $('o-addItem').addEventListener('click', () => { const it = S.editing.draft.items; it.push({ size: S.settings.sizes[0], package: S.settings.packages[0], qty: 1 }); renderItems(it); });
    ['o-discount', 'o-delivery'].forEach((id) => $(id).addEventListener('input', () => calcTotal(S.editing.draft.items)));
    $('d-delete').addEventListener('click', async () => { if (!confirmInline('Delete this order?')) return; const took = Object.keys((S.orders[S.editing.id] || {}).used || {}).length; await del('orders', S.editing.id); closeDrawer(); toast(took ? 'Order deleted. Its stock was put back.' : 'Order deleted'); });
    $('d-addPayment').addEventListener('click', () => openMoney('payment')); $('d-addCost').addEventListener('click', () => openMoney('expense'));
    $('d-copyFolder').addEventListener('click', () => copy($('d-folder').textContent));
    $('d-thumbFile').addEventListener('change', (e) => { addThumbs([...e.target.files]); e.target.value = ''; });
    $('d-templates').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; const o = S.orders[S.editing.id] || S.editing.draft; if (b.dataset.t === 'ai') aiDraftReply(o); else { $('d-reply').value = fillTemplate(b.dataset.t, o); $('d-replyStatus').textContent = ''; } });
    $('d-copyReply').addEventListener('click', () => copy($('d-reply').value, $('d-replyStatus')));
    $('addPaymentBtn').addEventListener('click', () => openMoney('payment')); $('addExpenseBtn').addEventListener('click', () => openMoney('expense'));
    $('m-close').addEventListener('click', closeMoney); $('dialogScrim').addEventListener('click', () => { closeMoney(); closeStock(); }); $('moneyForm').addEventListener('submit', saveMoney);
    // stock
    $('stockAdd').addEventListener('click', () => openStock(null)); $('stockAddFirst').addEventListener('click', () => openStock(null)); $('stockStart').addEventListener('click', stockStarter);
    $('stockCount').addEventListener('click', () => setCounting(true)); $('stockCancel').addEventListener('click', () => setCounting(false)); $('stockSave').addEventListener('click', saveCounts);
    $('stockTable').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.classList.contains('countin')) { e.preventDefault(); const all = [...document.querySelectorAll('#stockTable .countin')], next = all[all.indexOf(e.target) + 1]; if (next) next.focus(); else $('stockSave').focus(); } });
    $('st-close').addEventListener('click', closeStock); $('stockForm').addEventListener('submit', saveStock); $('restockForm').addEventListener('submit', saveRestock);
    $('st-size').addEventListener('change', stockRule); $('st-packages').addEventListener('change', stockRule);
    $('st-delete').addEventListener('click', async () => { if (!confirmInline('Delete this stock item?')) return; try { await del('stock', $('st-id').value); closeStock(); toast('Stock item deleted'); } catch (err) { $('st-status').textContent = 'Could not delete: ' + (err.message || err); } });
    $('m-receipt').addEventListener('change', (e) => { const f = e.target.files[0]; $('m-receiptPreview').innerHTML = f ? `<img src="${URL.createObjectURL(f)}" alt="Receipt">` : ''; });
    $('m-delete').addEventListener('click', async () => { if (!confirmInline('Delete this record?')) return; const kind = $('m-kind').value; await del(kind + 's', $('m-id').value); closeMoney(); toast('Deleted'); });
    $('expCatFilter').addEventListener('change', renderMoney); $('exportBtn').addEventListener('click', exportCSV);
    $('lightboxClose').addEventListener('click', () => ($('lightbox').hidden = true)); $('lightbox').addEventListener('click', (e) => { if (e.target === e.currentTarget) $('lightbox').hidden = true; });
    $('aiParseBtn').addEventListener('click', aiParse); $('aiReceiptBtn').addEventListener('click', aiReceipt); $('aiAskBtn').addEventListener('click', aiAsk); $('aiQuestion').addEventListener('keydown', (e) => { if (e.key === 'Enter') aiAsk(); });
    $('saveSettingsBtn').addEventListener('click', async () => { try { const s = collectSettings(), names = takeRenames(); await saveSettings(s); await followRenames(names); toast('Settings saved'); } catch (err) { toast('Could not save: ' + (err.message || err)); } });
    ['s-root', 's-subfolders'].forEach((id) => $(id).addEventListener('input', renderFolderPreview));
    $('addSizeBtn').addEventListener('click', () => { const s = collectSettings(); s.sizes.push('New size'); S.settings = s; renderPriceTable(s); });
    $('addPackageBtn').addEventListener('click', () => { const s = collectSettings(); s.packages.push('New package'); S.settings = s; renderPriceTable(s); });
    $('priceTable').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; const s = collectSettings(); if (b.dataset.rmpkg != null) s.packages.splice(+b.dataset.rmpkg, 1); if (b.dataset.rmsize != null) s.sizes.splice(+b.dataset.rmsize, 1); S.settings = s; renderPriceTable(s); });
    addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('cmdk').open) { if (!$('lightbox').hidden) $('lightbox').hidden = true; else if (!$('stockDialog').hidden) closeStock(); else if (!$('moneyDialog').hidden) closeMoney(); else if (!$('drawer').hidden) closeDrawer(); } });
  }

  // ---------- boot ----------
  // ---------- sign-in and the shared database ----------
  function lock(on, msg, waiting) {
    const box = $('loginLogo'); if (on && !box.firstChild) box.innerHTML = $('logoMark').outerHTML.replace(' id="logoMark"', '') + document.querySelector('.brand .logo-word').outerHTML;
    $('login').hidden = !on; $('shell').inert = on; $('loginForm').classList.toggle('wait', !!waiting); if (msg !== undefined) $('l-status').textContent = msg;
  }
  function askSignIn(msg) {
    return new Promise((resolve) => {
      lock(true, msg || ''); const go = $('l-go'); go.disabled = false; ($('l-email').value ? $('l-pass') : $('l-email')).focus();
      $('loginForm').onsubmit = async (e) => {
        e.preventDefault(); go.disabled = true; $('l-status').textContent = 'Signing in…';
        try { const u = await auth.signIn($('l-email').value.trim(), $('l-pass').value); $('l-pass').value = ''; resolve(u); }
        catch (err) { $('l-status').textContent = err.message || String(err); go.disabled = false; $('l-pass').select(); }
      };
    });
  }
  async function signOut() { try { await auth.signOut(); } finally { location.reload(); } }
  // Signs in (asking if needed), checks the member list, then starts reading the shared data.
  async function enterShared(p, mine) {
    auth = p.auth; let msg = '';
    for (;;) {
      me = (await auth.user()) || (await askSignIn(msg)); lock(true, 'Opening your workspace…', true);
      try { if (await auth.isMember()) break; msg = `${me.email} is not on the J2M member list yet. Ask the owner to add this account, then sign in again.`; }
      catch (err) { msg = err.message || String(err); }
      try { await auth.signOut(); } catch { /* ignore */ } me = null;
    }
    const who = $('who'); who.textContent = (me.email || '?').replace(/[^a-z0-9]/gi, '').slice(0, 2).toUpperCase(); who.title = me.email; $('acctEmail').textContent = me.email;
    document.querySelectorAll('.shared-only').forEach((el) => (el.hidden = false));
    local = false; subscribe(); db.start(); await Promise.race([db.ready(), new Promise((r) => setTimeout(r, 8000))]); lock(false);
    auth.onSignedOut(() => location.reload());
    offerImport(p, mine);
  }
  // First sign-in on a browser that was used before the database existed: offer to copy its data in.
  function offerImport(p, mine) {
    const cols = COLS, n = cols.map((c) => Object.keys(mine[c] || {}).length);
    if (!n.some(Boolean) || cols.some((c) => list(c).length)) return;
    try { if (sessionStorage.getItem('j2m-ops-noimport')) return; } catch { /* ask */ }
    const bar = $('importBar'), text = $('importText'), yes = $('importYes'), no = $('importNo');
    text.textContent = `This browser has ${n[0]} order${n[0] === 1 ? '' : 's'}, ${n[1]} payment${n[1] === 1 ? '' : 's'} and ${n[2]} expense${n[2] === 1 ? '' : 's'}${n[3] ? ` (plus ${n[3]} stock item${n[3] === 1 ? '' : 's'})` : ''} saved from before the shared database. Copy them in?`; bar.hidden = false;
    no.onclick = () => { bar.hidden = true; try { sessionStorage.setItem('j2m-ops-noimport', '1'); } catch { /* ignore */ } };
    yes.onclick = async () => {
      yes.disabled = no.disabled = true; let lost = 0;
      try {
        const photos = new Set(); Object.values(mine.payments).concat(Object.values(mine.expenses)).forEach((x) => x.receiptId && photos.add(x.receiptId)); Object.values(mine.orders).forEach((o) => (o.thumbs || []).forEach((t) => t.id && photos.add(t.id)));
        let i = 0; for (const id of photos) { text.textContent = `Copying photos… ${++i} of ${photos.size}`; try { const blob = await p.localAssets.get(id); if (blob) await assets.put(id, blob); else lost++; } catch { lost++; } }
        text.textContent = 'Copying records…';
        for (const c of cols) for (const x of Object.values(mine[c] || {})) await db.doc(c + '/' + x.id).set(x);
        if (!S.hasSettings) await db.doc('settings/main').set(withoutKey(mine.settings));
        bar.hidden = true; toast(lost ? `Copied. ${lost} photo${lost === 1 ? '' : 's'} could not be copied.` : 'Copied. Your data is now in the shared database.');
      } catch (err) { text.textContent = 'Copy stopped: ' + (err.message || err) + ' You can press Copy again.'; yes.disabled = no.disabled = false; }
    };
  }

  async function boot() {
    wire(); route();
    loadLocal(); let mine = null;
    if (window.J2MPlatform.shared()) {   // nothing from this browser shows until someone has signed in
      mine = { orders: S.orders, payments: S.payments, expenses: S.expenses, stock: S.stock, settings: S.settings };
      if (S.settings.apiKey && !localKey.get()) localKey.set(S.settings.apiKey);
      COLS.forEach((c) => { S[c] = {}; }); S.settings = Object.assign({}, DEFAULT_SETTINGS, { apiKey: localKey.get() }); lock(true, 'Connecting…', true);
    }
    renderSettingsForm(); renderAll();   // show something immediately
    let p; try { p = await window.J2MPlatform.init({ getKey: () => S.settings.apiKey, getModel: () => S.settings.model }); }
    catch (err) { lock(true, 'Could not connect to the database: ' + (err.message || err) + ' Reload the page to try again.', true); return; }
    db = p.db; assets = p.assets; sample = p.sample; downloads = p.downloads; user = p.user; assetUrl = p.assetUrl;
    if (p.mode === 'supabase') { document.querySelectorAll('.standalone-only').forEach((el) => (el.hidden = false)); await enterShared(p, mine); }
    else if (db) { local = false; COLS.forEach((c) => { S[c] = {}; }); subscribe(); }
    else if (p.mode === 'claude') { local = true; banner('Not signed in: changes stay in this browser only. Sign in to claude.ai to save to the shared J2M database.'); }
    else { local = true; $('who').textContent = 'JC'; $('who').title = 'Standalone mode'; }
    document.querySelectorAll('.standalone-only').forEach((el) => (el.hidden = p.mode === 'claude'));
    if (user) {
      try { const me = await user.me(); const ps = await user.profiles([me.id]); const name = ps[me.id]?.name || ''; const owner = await user.isOwner(); const el = $('who'); el.textContent = name ? name.trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase() : el.textContent; el.title = (name || 'Signed in') + (owner ? ' · owner' : ''); } catch { /* ignore */ }
      try { canWrite = (await user.can('data.write')) ?? true; } catch { canWrite = true; }
      if (canWrite === false) banner('You can view this page but not edit it. Ask the owner for edit access.');
    }
    if (!sample) document.querySelectorAll('.chip.ai').forEach((c) => (c.hidden = true));
    renderAll();
  }
  // backup / restore (standalone)
  // The API key never goes into a backup, and restoring keeps the key already saved here.
  async function backup() { const { apiKey, ...settings } = S.settings; const data = JSON.stringify({ exportedAt: new Date().toISOString(), orders: S.orders, payments: S.payments, expenses: S.expenses, stock: S.stock, settings }, null, 2); if (downloads) await downloads.save({ filename: `j2m-backup-${today()}.json`, data }); else await copy(data); }
  async function restore(file) {
    try { const d = JSON.parse(await file.text()); if (!d.orders) throw new Error('Not a J2M backup.'); const apiKey = S.settings?.apiKey || ''; COLS.forEach((c) => { S[c] = d[c] || {}; }); S.settings = Object.assign({}, DEFAULT_SETTINGS, d.settings || {}, { apiKey }); if (db) { for (const col of COLS) for (const x of Object.values(S[col])) await db.doc(col + '/' + x.id).set(x); await db.doc('settings/main').set(withoutKey(S.settings)); } else saveLocal(); renderSettingsForm(); renderAll(); toast('Backup restored'); }
    catch (err) { toast('Could not restore: ' + (err.message || err)); }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
