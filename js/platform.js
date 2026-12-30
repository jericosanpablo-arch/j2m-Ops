/* platform.js — one small adapter so the app runs in three places:
   1. claude.ai artifact host: uses claude.use("db" | "assets" | "sample" | "downloads" | "user").
   2. Any static host with a database set in js/config.js: Supabase for sign-in, data and photos.
   3. Any static host without one: localStorage for data, IndexedDB for photos.
   Outside claude.ai, files download through <a download> and Claude runs on the Anthropic API key from Settings. */
window.J2MPlatform = (function () {
  'use strict';
  const hosted = () => !!(window.claude && typeof window.claude.use === 'function');

  // ---------- IndexedDB blob store (standalone assets) ----------
  const IDB = 'j2m-ops-blobs';
  function idb() {
    return new Promise((res, rej) => {
      const r = indexedDB.open(IDB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore('blobs');
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  }
  const urlCache = new Map();
  const localAssets = {
    async upload(blob) {
      const id = 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
      const d = await idb(); await new Promise((res, rej) => { const t = d.transaction('blobs', 'readwrite'); t.objectStore('blobs').put(blob, id); t.oncomplete = res; t.onerror = () => rej(t.error); });
      urlCache.set(id, URL.createObjectURL(blob));
      return { id, url: urlCache.get(id), sizeBytes: blob.size, contentType: blob.type };
    },
    async delete(id) { const d = await idb(); await new Promise((res, rej) => { const t = d.transaction('blobs', 'readwrite'); t.objectStore('blobs').delete(id); t.oncomplete = res; t.onerror = () => rej(t.error); }); urlCache.delete(id); },
    async list() { const d = await idb(); return new Promise((res, rej) => { const t = d.transaction('blobs'); const q = t.objectStore('blobs').getAllKeys(); q.onsuccess = () => res({ assets: q.result.map((id) => ({ id })) }); q.onerror = () => rej(q.error); }); },
    async preload() { try { const d = await idb(); const t = d.transaction('blobs'); const s = t.objectStore('blobs'); const keys = await new Promise((r) => { const q = s.getAllKeys(); q.onsuccess = () => r(q.result); }); for (const k of keys) { const b = await new Promise((r) => { const q = s.get(k); q.onsuccess = () => r(q.result); }); if (b) urlCache.set(k, URL.createObjectURL(b)); } } catch { /* no IDB */ } },
    url(id) { return urlCache.get(id) || ''; },
    async get(id) { const d = await idb(); return new Promise((res) => { const q = d.transaction('blobs').objectStore('blobs').get(id); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); }); },
  };

  // ---------- Anthropic API shim for sample() ----------
  function apiSample(getKey, getModel) {
    async function call(input, opts = {}) {
      const key = getKey(); if (!key) { const e = new Error('No API key set. Add one in Settings.'); e.code = 'not_granted'; throw e; }
      const messages = typeof input === 'string' ? [{ role: 'user', content: input }] : input.map((m) => ({ role: m.role, content: m.content }));
      if (opts.images && opts.images.length) {
        const last = messages[messages.length - 1];
        const parts = [];
        for (const b of opts.images) { const b64 = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result.split(',')[1]); r.readAsDataURL(b); }); parts.push({ type: 'image', source: { type: 'base64', media_type: b.type || 'image/jpeg', data: b64 } }); }
        parts.push({ type: 'text', text: last.content }); last.content = parts;
      }
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST', signal: opts.signal,
        headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
        body: JSON.stringify({ model: getModel(), max_tokens: 1500, messages }),
      });
      if (!r.ok) { const t = await r.text(); const e = new Error(r.status === 401 ? 'API key rejected.' : r.status === 429 ? 'Rate limited, try again in a minute.' : 'API error ' + r.status + ': ' + t.slice(0, 200)); e.code = r.status === 429 ? 'rate_limited' : 'error'; throw e; }
      const j = await r.json(); const text = (j.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
      if (opts.onText) opts.onText({ text, delta: text });
      return { text, truncated: j.stop_reason === 'max_tokens' };
    }
    call.json = async (input, opts) => { const { text } = await call(input, opts); const m = text.match(/\{[\s\S]*\}|\[[\s\S]*\]/); if (!m) throw new Error('Claude did not return JSON.'); return JSON.parse(m[0]); };
    call.limits = async () => ({ images: true, webSearch: false });
    return call;
  }

  // ---------- Supabase: sign-in, shared data, private photo storage ----------
  const cfg = () => window.J2M_CONFIG || {};
  const configured = () => !!(String(cfg().supabaseUrl || '').trim() && String(cfg().supabaseKey || '').trim());
  const loadScript = (src) => new Promise((res, rej) => { const el = document.createElement('script'); el.src = src; el.onload = res; el.onerror = () => rej(new Error('Could not load ' + src)); document.head.appendChild(el); });
  const TABLES = ['orders', 'payments', 'expenses', 'stock', 'settings'], BUCKET = 'j2m-files';
  // Stable text form of a value, so two copies of the same record compare equal whatever their key order.
  const canon = (v) => Array.isArray(v) ? '[' + v.map(canon).join(',') + ']' : v && typeof v === 'object' ? '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}' : JSON.stringify(v ?? null);
  const plain = (e) => { const m = String((e && e.message) || e || ''); return /failed to fetch|networkerror|load failed/i.test(m) ? 'No connection to the database. Check the internet and try again.' : (e && (e.code === 'PGRST205' || e.code === '42P01')) || /could not find the table/i.test(m) ? 'The database is missing a table. Run supabase/setup.sql again in the Supabase SQL Editor, then reload.' : (e && (e.code === '42501' || e.status === 401 || e.status === 403)) || /row-level security|permission denied/i.test(m) ? 'This account is not allowed to do that.' : m || 'The database did not answer.'; };

  async function supabaseMode(getKey, getModel, downloads) {
    if (!window.supabase) await loadScript('js/vendor/supabase.js');
    const sb = window.supabase.createClient(String(cfg().supabaseUrl).trim(), String(cfg().supabaseKey).trim(), { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } });

    // ---- data: one row per record ({ id, data }), kept in memory and refreshed when anything changes ----
    const cache = {}, subs = {}, errs = {}, loaded = {}, failed = {}, ver = {}, timers = {};
    TABLES.forEach((t) => { cache[t] = new Map(); subs[t] = new Set(); errs[t] = new Set(); loaded[t] = false; ver[t] = 0; });
    const emit = (t) => subs[t].forEach((fn) => { try { fn(); } catch (e) { console.error(e); } });
    const sig = (map) => canon([...map].sort((a, b) => (a[0] < b[0] ? -1 : 1)));
    let live = false, channel = null, poll = null, readyDone, ready = new Promise((r) => { readyDone = r; });
    async function load(t) {
      if (!live) return; const v0 = ver[t];
      const { data, error } = await sb.from(t).select('id,data');
      if (!live) return;
      if (error) { failed[t] = true; errs[t].forEach((fn) => fn(new Error(plain(error)))); if (TABLES.every((x) => loaded[x] || failed[x])) readyDone(); return; }   // say so and open, instead of waiting on a table that will not answer
      if (ver[t] !== v0) { soon(t); return; }   // something was saved here meanwhile; ask again instead of undoing it on screen
      const next = new Map(data.map((r) => [r.id, r.data])), same = loaded[t] && sig(next) === sig(cache[t]);
      cache[t] = next; const first = !loaded[t]; loaded[t] = true; if (!same) emit(t);
      if (first && TABLES.every((x) => loaded[x] || failed[x])) readyDone();
    }
    const soon = (t) => { clearTimeout(timers[t]); timers[t] = setTimeout(() => load(t), 250); };
    const refresh = () => { if (live && document.visibilityState === 'visible') TABLES.forEach(soon); };
    const db = {
      ready: () => ready,
      start() {
        if (live) return; live = true; TABLES.forEach(load);
        channel = sb.channel('j2m-records').on('postgres_changes', { event: '*', schema: 'public' }, (p) => { if (TABLES.includes(p.table)) soon(p.table); }).subscribe();
        poll = setInterval(refresh, 45000); addEventListener('focus', refresh); document.addEventListener('visibilitychange', refresh); addEventListener('online', refresh);
      },
      collection: (t) => ({ onSnapshot(cb, onErr) { const fn = () => cb({ docs: [...cache[t]].map(([id, d]) => ({ id, data: () => d })) }); subs[t].add(fn); if (onErr) errs[t].add(onErr); if (loaded[t]) fn(); return () => subs[t].delete(fn); } }),
      doc(path) {
        const [t, id] = path.split('/');
        const write = async (next) => {
          const had = cache[t].has(id), prev = cache[t].get(id); ver[t]++;
          if (next === undefined) cache[t].delete(id); else cache[t].set(id, next); emit(t);   // show it at once
          const { error } = next === undefined ? await sb.from(t).delete().eq('id', id) : await sb.from(t).upsert({ id, data: next });
          if (error) { ver[t]++; if (had) cache[t].set(id, prev); else cache[t].delete(id); emit(t); soon(t); throw new Error(plain(error)); }
        };
        return {
          set: (obj) => write(JSON.parse(JSON.stringify(obj))),
          delete: () => write(undefined),
          onSnapshot(cb) { const fn = () => cb({ exists: cache[t].has(id), data: () => cache[t].get(id) }); subs[t].add(fn); if (loaded[t]) fn(); return () => subs[t].delete(fn); },
        };
      },
    };

    // ---- photos: private bucket; an image is fetched only when it scrolls into view ----
    const urls = new Map(), inflight = new Map(), okId = (id) => /^[\w-]{1,64}$/.test(String(id));
    const BLANK = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==', MARK = '#j2m-photo=';
    const fetchUrl = (id) => {
      if (urls.has(id)) return Promise.resolve(urls.get(id));
      if (!inflight.has(id)) inflight.set(id, sb.storage.from(BUCKET).download(id).then(({ data, error }) => { if (error) throw error; const u = URL.createObjectURL(data); urls.set(id, u); return u; }).finally(() => inflight.delete(id)));
      return inflight.get(id);
    };
    const fill = (img) => { const src = img.getAttribute('src') || '', at = src.indexOf(MARK); if (at < 0) return; const id = src.slice(at + MARK.length); fetchUrl(id).then((u) => { if ((img.getAttribute('src') || '').endsWith(MARK + id)) img.src = u; }).catch(() => { /* stays blank; tried again next time it is shown */ }); };
    const seen = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { seen.unobserve(e.target); fill(e.target); } }), { rootMargin: '200px' });
    const watch = (n) => { if (n.nodeType !== 1) return; if (n.tagName === 'IMG') { if ((n.getAttribute('src') || '').includes(MARK)) seen.observe(n); } else n.querySelectorAll('img[src*="' + MARK + '"]').forEach((i) => seen.observe(i)); };
    new MutationObserver((ms) => ms.forEach((m) => { if (m.type === 'attributes') watch(m.target); else m.addedNodes.forEach(watch); })).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
    const put = async (id, blob, upsert) => { const { error } = await sb.storage.from(BUCKET).upload(id, blob, { contentType: blob.type || 'image/jpeg', upsert: !!upsert }); if (error) throw new Error(plain(error)); urls.set(id, URL.createObjectURL(blob)); };
    const assets = {
      async upload(blob) { const id = 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 9); await put(id, blob); return { id, url: urls.get(id), sizeBytes: blob.size, contentType: blob.type }; },
      put: (id, blob) => { if (!okId(id)) throw new Error('Bad photo id.'); return put(id, blob, true); },
      async delete(id) { if (!okId(id)) return; const { error } = await sb.storage.from(BUCKET).remove([id]); if (error) throw new Error(plain(error)); urls.delete(id); },
      url: (id) => (okId(id) ? urls.get(id) || BLANK + MARK + id : ''),
    };

    const auth = {
      async user() { const { data } = await sb.auth.getSession(); return data && data.session ? data.session.user : null; },
      async signIn(email, password) { const { data, error } = await sb.auth.signInWithPassword({ email, password }); if (error) throw new Error(/invalid login|invalid_credentials/i.test(error.message + ' ' + (error.code || '')) ? 'Wrong email or password.' : plain(error)); return data.user; },
      async signOut() { live = false; clearInterval(poll); if (channel) { try { await sb.removeChannel(channel); } catch { /* ignore */ } } await sb.auth.signOut({ scope: 'local' }); },
      async isMember() { const { data, error } = await sb.rpc('j2m_is_member'); if (error) throw new Error(plain(error)); return data === true; },
      async setPassword(password) { const { error } = await sb.auth.updateUser({ password }); if (error) throw new Error(plain(error)); },
      onSignedOut(cb) { sb.auth.onAuthStateChange((ev) => { if (ev === 'SIGNED_OUT') cb(); }); },
    };
    return { mode: 'supabase', db, assets, sample: apiSample(getKey, getModel), downloads, user: null, assetUrl: assets.url, auth, localAssets };
  }

  // ---------- public ----------
  return {
    hosted,
    shared: () => !hosted() && configured(),
    async init({ getKey, getModel }) {
      if (hosted()) {
        const use = (n) => window.claude.use(n);
        const [db, assets, sample, downloads, user] = await Promise.all([use('db'), use('assets'), use('sample'), use('downloads'), use('user')]);
        return { mode: 'claude', db, assets, sample, downloads, user, assetUrl: (id) => '/_blob/' + id };
      }
      const downloads = { async save({ filename, data }) { const blob = data instanceof Blob ? data : new Blob([data], { type: 'text/plain' }); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); } };
      if (configured()) return supabaseMode(getKey, getModel, downloads);
      await localAssets.preload();
      return { mode: 'standalone', db: null, assets: localAssets, sample: apiSample(getKey, getModel), downloads, user: null, assetUrl: (id) => localAssets.url(id) };
    },
  };
})();
