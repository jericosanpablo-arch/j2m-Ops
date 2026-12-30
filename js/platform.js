/* platform.js — one small adapter so the app runs in two places:
   1. claude.ai artifact host: uses claude.use("db" | "assets" | "sample" | "downloads" | "user").
   2. Any static host (GitHub Pages, local file): localStorage for data, IndexedDB for photos,
      <a download> for files, and the Anthropic Messages API for Claude when an API key is set. */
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

  // ---------- public ----------
  return {
    hosted,
    async init({ getKey, getModel }) {
      if (hosted()) {
        const use = (n) => window.claude.use(n);
        const [db, assets, sample, downloads, user] = await Promise.all([use('db'), use('assets'), use('sample'), use('downloads'), use('user')]);
        return { mode: 'claude', db, assets, sample, downloads, user, assetUrl: (id) => '/_blob/' + id };
      }
      await localAssets.preload();
      const downloads = { async save({ filename, data }) { const blob = data instanceof Blob ? data : new Blob([data], { type: 'text/plain' }); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); } };
      return { mode: 'standalone', db: null, assets: localAssets, sample: apiSample(getKey, getModel), downloads, user: null, assetUrl: (id) => localAssets.url(id) };
    },
  };
})();
