/* Pollen Studio v2 shell: tabs, theme, storage, history, gallery, models, log, text and voice.
 * Image/video generation lives in script.js and talks to this file through window.PS events. */
(function () {
  'use strict';
  const S = window.PSStore, P = window.PS;
  if (!S || !P) return;
  const GEN = P.GEN, esc = P.esc, fmt = P.fmt, mb = P.mb;
  const $ = (q, el) => (el || document).querySelector(q);
  const $$ = (q, el) => Array.from((el || document).querySelectorAll(q));
  const urls = {}; // object URLs by item id
  const cat = { text: null, audio: null };
  let currentTab = 'image';

  // ---------------------------------------------------------------- helpers
  const num = (v) => { const n = Number(v); return isFinite(n) ? n : 0; };
  const kebab = (k) => k.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
  const when = (ts) => { const d = new Date(ts); return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }); };
  const pollen = (c) => c == null ? '—' : c === 0 ? 'free' : fmt(c) + ' pollen';
  function headersObj(h) { const o = {}; try { h.forEach((v, k) => { o[k] = v; }); } catch (e) {} return o; }
  function costFromHeaders(h, pricing) {
    if (!pricing) return null; let total = 0, seen = false;
    Object.keys(pricing).forEach((k) => { if (k === 'currency') return; const v = h.get('x-usage-' + kebab(k)); if (v != null) { total += num(v) * num(pricing[k]); seen = true; } });
    return seen ? total : null;
  }
  function urlFor(it) { if (it.external) return it.external; if (!it.blob) return ''; if (!urls[it.id]) urls[it.id] = URL.createObjectURL(it.blob); return urls[it.id]; }
  function dropUrl(id) { if (urls[id]) { URL.revokeObjectURL(urls[id]); delete urls[id]; } }
  function download(blobOrUrl, name) {
    const a = document.createElement('a'); a.href = typeof blobOrUrl === 'string' ? blobOrUrl : URL.createObjectURL(blobOrUrl); a.download = name;
    if (typeof blobOrUrl === 'string' && /^https?:/.test(blobOrUrl)) a.target = '_blank';
    document.body.appendChild(a); a.click(); a.remove();
  }
  function note(sel, text, kind) { const el = $(sel); if (!el) return; el.textContent = text || ''; el.className = 'note' + (kind ? ' ' + kind : ''); }
  function fetchJson(url, ms) { const c = new AbortController(); const t = setTimeout(() => c.abort(), ms || 12000); return fetch(url, { signal: c.signal }).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); }).finally(() => clearTimeout(t)); }
  function loadCatalog(kind) {
    if (cat[kind]) return Promise.resolve(cat[kind]);
    const live = GEN + '/' + kind + '/models', snap = 'models-' + kind + '.json?v=9';
    return fetchJson(live).catch(() => fetchJson(snap)).then((l) => { cat[kind] = (l || []).filter((m) => m && m.name && !(m.health && m.health.status === 'down')); return cat[kind]; });
  }
  function healthRank(m) { const h = m.health && m.health.status; return h === 'healthy' ? 1 : (!h || h === 'unknown') ? 2 : 3; }
  function sortFn(kind, priceOf) {
    const byName = (a, b) => String(a.title || a.name).localeCompare(String(b.title || b.name));
    if (kind === 'name') return byName;
    if (kind === 'newest') return (a, b) => ((b.added_date || 0) - (a.added_date || 0)) || byName(a, b);
    if (kind === 'health') return (a, b) => (healthRank(a) - healthRank(b)) || (((b.health || {}).success_rate || 0) - ((a.health || {}).success_rate || 0)) || byName(a, b);
    return (a, b) => { const pa = priceOf(a) || Infinity, pb = priceOf(b) || Infinity; return (pa === pb ? 0 : pa < pb ? -1 : 1) || byName(a, b); };
  }
  const RATE_LABEL = { promptTextTokens: ['input', 1e6, '1M tokens'], promptCachedTokens: ['cached input', 1e6, '1M tokens'], completionTextTokens: ['output', 1e6, '1M tokens'], promptImageTokens: ['image input', 1e6, '1M tokens'], completionImageTokens: ['image output', 1e6, '1M tokens'], completionAudioTokens: ['speech', 1e3, '1K characters'], completionAudioSeconds: ['audio out', 1, 'second'], promptAudioSeconds: ['audio in', 60, 'minute'], promptAudioTokens: ['audio in', 1e6, '1M tokens'], completionVideoSeconds: ['video', 1, 'second'], completionVideoTokens: ['video', 1e6, '1M tokens'], promptVideoSeconds: ['video in', 1, 'second'] };
  function priceText(m) {
    const p = m.pricing || {}; const parts = [];
    Object.keys(p).forEach((k) => { if (k === 'currency' || !num(p[k])) return; const L = RATE_LABEL[k] || [k, 1, 'unit']; parts.push(fmt(num(p[k]) * L[1]) + ' / ' + L[2] + ' ' + L[0]); });
    return parts.join(' · ') || 'see provider';
  }
  function textPrice(m) { const p = m.pricing || {}; return num(p.promptTextTokens) * 500 + num(p.completionTextTokens) * 500; } // ~1K-token exchange
  function badges(m) {
    const b = [];
    b.push(m.paid_only ? '<span class="badge paid">Paid pollen only</span>' : '<span class="badge quest">Quest pollen OK</span>');
    if (m.community) b.push('<span class="badge">Community</span>');
    if (m.health && m.health.status) b.push('<span class="badge h-' + esc(m.health.status) + '">' + esc(m.health.status) + (m.health.success_rate != null ? ' ' + Math.round(m.health.success_rate) + '%' : '') + '</span>');
    return b.join(' ');
  }
  function modelCard(m, extra) {
    return '<div class="card-title"><b>' + esc(m.title || m.name) + '</b> <span class="muted small">' + esc(m.name) + (m.publisher ? ' · ' + esc(m.publisher) : '') + '</span></div>' +
      (m.description ? '<p class="small">' + esc(m.description) + '</p>' : '') +
      '<div class="small">' + badges(m) + '</div><div class="small price-line">💰 ' + esc(priceText(m)) + (extra || '') + '</div>';
  }
  function logCall(rec) { rec.id = rec.id || P.uid('log'); rec.ts = rec.ts || Date.now(); return S.put('logs', rec).then(() => { refreshViews('log'); return rec; }); }
  function keyOrConnect(noteSel) { const k = P.getKey(); if (!k) { note(noteSel, 'Connect Pollen or paste a key first (top right). Quest pollen is enough for the cheap models.', 'error'); return null; } return k; }
  function maskedHeaders(extra) { return Object.assign({ Authorization: 'Bearer ' + P.maskedKey() }, extra || {}); }

  // ---------------------------------------------------------------- theme
  function setTheme(t) { document.documentElement.dataset.theme = t; S.setPref('theme', t); const mc = $('meta[name="theme-color"]'); if (mc) mc.content = t === 'light' ? '#f6f7fb' : '#0d0f14'; }
  $('#btn-theme').addEventListener('click', () => setTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'));
  matchMedia('(prefers-color-scheme: light)').addEventListener('change', (e) => { if (!S.prefs().theme) document.documentElement.dataset.theme = e.matches ? 'light' : 'dark'; });

  // ---------------------------------------------------------------- tabs
  function showTab(t) {
    if (!$('[data-tab="' + t + '"]')) t = 'image';
    currentTab = t;
    $$('#tabs [data-tab]').forEach((b) => { b.classList.toggle('on', b.dataset.tab === t); b.setAttribute('aria-current', b.dataset.tab === t ? 'page' : 'false'); });
    const view = (t === 'image' || t === 'video') ? 'studio' : t;
    $$('.view').forEach((v) => { v.hidden = v.dataset.view !== view; });
    if (view === 'studio') P.setForceType(t);
    if (location.hash !== '#' + t && !/api_key|error=/.test(location.hash)) history.replaceState(null, '', '#' + t);
    const btn = $('#tabs [data-tab="' + t + '"]'); if (btn && btn.scrollIntoView) btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    refreshViews(t);
  }
  $$('#tabs [data-tab]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
  function refreshViews(which) {
    if (which && which !== currentTab) return;
    const t = currentTab;
    if (t === 'history') renderHistory(); else if (t === 'gallery') renderGallery(); else if (t === 'log') renderLog();
    else if (t === 'storage') renderStorage(); else if (t === 'models') renderModels(); else if (t === 'text') initText(); else if (t === 'voice') initVoice();
  }

  // ---------------------------------------------------------------- events from the generator
  P.on('result', (item) => { S.put('items', item).then(() => refreshViews(currentTab)); });
  P.on('log', (rec) => { S.put('logs', rec); });
  P.on('prompt', (p) => savePrompt(p));
  P.on('ref-added', (r) => { S.put('refs', r); });
  P.on('ref-removed', (id) => { S.del('refs', id); });
  P.on('key', (has) => {
    if (has && $('#key-save') && $('#key-save').checked) { S.saveKey(P.getKey()); $('#key-save').checked = false; $('#key-save-warn').hidden = true; P.showMsg('Key saved on this device. Remove it any time in Storage.', 'ok'); }
    if (!has) S.saveKey(null);
    if (currentTab === 'storage') renderStorage();
    if (currentTab === 'text') updateTextCode();
  });
  $('#key-save').addEventListener('change', (e) => { $('#key-save-warn').hidden = !e.target.checked; });

  function savePrompt(p) {
    return S.all('prompts').then((list) => {
      const same = list.find((x) => x.text === p.text && x.model === p.model && x.kind === p.kind);
      if (same) { same.ts = p.ts; same.values = p.values || same.values; same.addons = p.addons || same.addons; same.uses = (same.uses || 1) + 1; return S.put('prompts', same); }
      p.uses = 1; return S.put('prompts', p);
    });
  }

  // ---------------------------------------------------------------- reuse
  function reuse(e) {
    const kind = e.kind;
    if (kind === 'image' || kind === 'video') {
      showTab(kind);
      const go = () => { if (!P.restore({ model: e.model, values: e.values, addons: e.addons, text: e.rawPrompt != null ? e.rawPrompt : (e.text != null ? e.text : e.prompt) })) P.showMsg('That model is no longer in the catalog. Prompt restored; pick another model.', 'error'); window.scrollTo({ top: 0, behavior: 'smooth' }); };
      if (P.models().length > 1) go(); else P.on('models', go);
      return;
    }
    if (kind === 'text' || kind === 'chat') {
      showTab('text');
      initText().then(() => { if (e.model && $('#tx-model option[value="' + CSS.escape(e.model) + '"]')) $('#tx-model').value = e.model; else if (e.model) { $('#tx-quest').checked = false; fillTextModels(e.model); } $('#tx-input').value = e.text != null ? e.text : (e.prompt || ''); renderTextCard(); $('#tx-input').focus(); });
      return;
    }
    if (kind === 'audio' || kind === 'speech') {
      showTab('voice');
      initVoice().then(() => { if (e.model) { $('#tts-model').value = e.model; renderTts(); } if (e.values && e.values.voice) $('#tts-voice').value = e.values.voice; $('#tts-text').value = e.text != null ? e.text : (e.prompt || ''); renderTtsEst(); });
    }
  }

  // ---------------------------------------------------------------- modal
  function openModal(html, wire) { $('#modal-body').innerHTML = html; $('#modal').hidden = false; if (wire) wire($('#modal-body')); $('#modal-x').focus(); }
  function closeModal() { $('#modal').hidden = true; $('#modal-body').innerHTML = ''; }
  $('#modal-x').addEventListener('click', closeModal);
  $('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#modal').hidden) closeModal(); });

  function media(it, big) {
    const u = urlFor(it);
    if (it.kind === 'video') return '<video src="' + esc(u) + '" ' + (big ? 'controls autoplay loop playsinline' : 'muted playsinline preload="metadata"') + '></video>';
    if (it.kind === 'audio') return big ? '<audio src="' + esc(u) + '" controls></audio>' : '<div class="tile-icon">🔊</div>';
    if (it.kind === 'text') return '<div class="tile-icon">💬</div>';
    return '<img src="' + esc(u) + '" alt="' + esc((it.prompt || '').slice(0, 120)) + '" loading="lazy" />';
  }
  function openItem(it) {
    const ext = it.ext || (it.kind === 'audio' ? 'mp3' : it.kind === 'text' ? 'txt' : 'png');
    const body = (it.kind === 'text' ? '<pre class="code wrap">' + esc(it.output || '') + '</pre>' : '<div class="modal-media">' + media(it, true) + '</div>') +
      '<p class="small"><b>' + esc(it.kind === 'text' ? 'Input' : 'Prompt') + ':</b> ' + esc(it.prompt || it.text || '') + '</p>' +
      '<p class="muted small">' + esc(it.model || '') + (it.modelUsed && it.modelUsed !== it.model ? ' (served by ' + esc(it.modelUsed) + ')' : '') + ' · ' + when(it.ts) + ' · ' + esc(pollen(it.cost)) + (it.seed ? ' · seed ' + esc(it.seed) : '') + (it.dims ? ' · ' + esc(it.dims) : '') + '</p>' +
      '<div class="actions wrap"><button type="button" class="btn small" data-a="reuse">Reuse settings</button>' +
      (it.blob || it.external || it.kind === 'text' ? '<button type="button" class="btn small ghost" data-a="dl">Download</button>' : '') +
      (it.kind === 'image' && it.blob ? '<button type="button" class="btn small ghost" data-a="ref">Use as reference</button>' : '') +
      (it.logId ? '<button type="button" class="btn small ghost" data-a="log">View request</button>' : '') +
      '<button type="button" class="btn small danger" data-a="del">Delete</button></div>';
    openModal(body, (el) => {
      el.querySelector('[data-a="reuse"]').addEventListener('click', () => { closeModal(); reuse(it); });
      const dl = el.querySelector('[data-a="dl"]'); if (dl) dl.addEventListener('click', () => it.kind === 'text' ? download(new Blob([it.output || ''], { type: 'text/plain' }), 'pollen-studio-' + it.id + '.txt') : download(it.blob || it.external, 'pollen-studio-' + it.id + '.' + ext));
      const rf = el.querySelector('[data-a="ref"]'); if (rf) rf.addEventListener('click', () => { closeModal(); showTab('image'); setTimeout(() => P.addRefBlob(it.blob, 'gallery-' + it.id + '.' + ext), 50); });
      const lg = el.querySelector('[data-a="log"]'); if (lg) lg.addEventListener('click', () => { closeModal(); showTab('log'); setTimeout(() => { const d = $('#log-' + CSS.escape(it.logId)); if (d) { d.open = true; d.scrollIntoView({ block: 'center' }); } }, 120); });
      el.querySelector('[data-a="del"]').addEventListener('click', () => { if (!confirm('Delete this item from this device?')) return; S.del('items', it.id).then(() => { dropUrl(it.id); closeModal(); refreshViews(currentTab); }); });
    });
  }

  // ---------------------------------------------------------------- history
  let hiMode = 'gen';
  $$('[data-hi]').forEach((b) => b.addEventListener('click', () => { hiMode = b.dataset.hi; $$('[data-hi]').forEach((x) => x.classList.toggle('active', x === b)); renderHistory(); }));
  $('#hi-search').addEventListener('input', () => renderHistory());
  function renderHistory() {
    const q = ($('#hi-search').value || '').toLowerCase(), list = $('#hi-list');
    const store = hiMode === 'gen' ? 'items' : 'prompts';
    Promise.all([S.all(store), hiMode === 'gen' ? Promise.resolve([]) : Promise.resolve([])]).then(([rows]) => {
      rows = rows.filter((r) => !q || ((r.prompt || '') + ' ' + (r.text || '') + ' ' + (r.model || '')).toLowerCase().includes(q));
      if (!rows.length) { list.innerHTML = '<p class="muted">' + (q ? 'No matches.' : hiMode === 'gen' ? 'Nothing generated yet. Your generations appear here.' : 'No prompts yet. Every prompt you send is saved here to edit and reuse.') + '</p>'; return; }
      Promise.all(rows.map((r) => S.isStored(store, r.id))).then((stored) => {
        list.innerHTML = rows.map((r, i) => {
          const tag = '<span class="badge">' + esc(r.kind) + '</span>' + (stored[i] ? '' : ' <span class="badge" title="This tab only (not saved on the device)">session</span>');
          if (hiMode === 'gen') return '<div class="row-item" data-id="' + esc(r.id) + '"><button type="button" class="row-thumb" data-a="open">' + media(r) + '</button><div class="row-main"><div class="small clamp">' + esc(r.prompt || r.text || '') + '</div><div class="muted small">' + tag + ' ' + esc(r.model || '') + ' · ' + when(r.ts) + ' · ' + esc(pollen(r.cost)) + '</div></div><div class="row-act"><button type="button" class="btn small" data-a="reuse">Reuse</button><button type="button" class="btn small ghost icon" data-a="del" aria-label="Delete">🗑</button></div></div>';
          return '<div class="row-item" data-id="' + esc(r.id) + '"><div class="row-main"><textarea class="prompt-edit" rows="2" aria-label="Edit prompt">' + esc(r.text || '') + '</textarea><div class="muted small">' + tag + ' ' + esc(r.model || '') + ' · ' + when(r.ts) + (r.uses > 1 ? ' · used ' + r.uses + '×' : '') + (r.addons && r.addons.length ? ' · ' + r.addons.length + ' add-on' + (r.addons.length > 1 ? 's' : '') : '') + '</div></div><div class="row-act"><button type="button" class="btn small" data-a="reuse">Reuse</button><button type="button" class="btn small ghost icon" data-a="del" aria-label="Delete">🗑</button></div></div>';
        }).join('');
        $$('.row-item', list).forEach((el) => {
          const r = rows.find((x) => x.id === el.dataset.id);
          const op = el.querySelector('[data-a="open"]'); if (op) op.addEventListener('click', () => openItem(r));
          el.querySelector('[data-a="reuse"]').addEventListener('click', () => { const ta = el.querySelector('.prompt-edit'); reuse(ta ? Object.assign({}, r, { text: ta.value }) : r); });
          el.querySelector('[data-a="del"]').addEventListener('click', () => { S.del(store, r.id).then(() => { dropUrl(r.id); renderHistory(); }); });
          const ta = el.querySelector('.prompt-edit'); if (ta) ta.addEventListener('change', () => { r.text = ta.value; S.put('prompts', r); });
        });
      });
    });
  }

  // ---------------------------------------------------------------- gallery
  $('#ga-kind').addEventListener('change', () => renderGallery());
  $('#ga-sort').addEventListener('change', () => renderGallery());
  function renderGallery() {
    S.all('items').then((rows) => {
      const k = $('#ga-kind').value, s = $('#ga-sort').value;
      rows = rows.filter((r) => r.kind !== 'text' && (!k || r.kind === k));
      const c = (r) => r.cost == null ? -1 : r.cost;
      rows.sort(s === 'old' ? (a, b) => a.ts - b.ts : s === 'model' ? (a, b) => String(a.model).localeCompare(String(b.model)) || b.ts - a.ts : s === 'cost-hi' ? (a, b) => c(b) - c(a) : s === 'cost-lo' ? (a, b) => c(a) - c(b) : (a, b) => b.ts - a.ts);
      const g = $('#ga-grid');
      if (!rows.length) { g.innerHTML = '<p class="muted">Nothing here yet. Images, videos and speech you generate are kept here.</p>'; return; }
      g.innerHTML = rows.map((r) => '<button type="button" class="tile" data-id="' + esc(r.id) + '" title="' + esc(r.prompt || '') + '">' + media(r) + '<span class="tile-meta">' + esc((r.model || '').split('/').pop()) + ' · ' + esc(pollen(r.cost)) + '</span></button>').join('');
      $$('.tile', g).forEach((el) => el.addEventListener('click', () => openItem(rows.find((x) => x.id === el.dataset.id))));
    });
  }

  // ---------------------------------------------------------------- log
  $('#lg-clear').addEventListener('click', () => { if (confirm('Clear the whole request log?')) S.clear('logs').then(renderLog); });
  function renderLog() {
    S.all('logs').then((rows) => {
      const total = rows.reduce((s, r) => s + (r.cost || 0), 0);
      $('#lg-total').textContent = rows.length + ' call' + (rows.length === 1 ? '' : 's') + (total ? ' · ' + fmt(total) + ' pollen' : '');
      const l = $('#lg-list');
      if (!rows.length) { l.innerHTML = '<p class="muted">No calls yet.</p>'; return; }
      l.innerHTML = rows.slice(0, 300).map((r) => {
        const rq = r.request || {};
        const reqText = (rq.method || 'GET') + ' ' + (rq.url || '') + '\n' + Object.keys(rq.headers || {}).map((k) => k + ': ' + rq.headers[k]).join('\n') + (rq.body ? '\n\n' + (Array.isArray(rq.body) ? rq.body.join('\n') : typeof rq.body === 'string' ? rq.body : JSON.stringify(rq.body, null, 2)) : '');
        const resText = 'HTTP ' + (r.status || '—') + (r.note ? '  (' + r.note + ')' : '') + '\n' + Object.keys(r.responseHeaders || {}).sort().map((k) => k + ': ' + r.responseHeaders[k]).join('\n') + '\n\n' + (r.responseBody == null ? '' : typeof r.responseBody === 'string' ? r.responseBody : JSON.stringify(r.responseBody, null, 2));
        return '<details class="log-item' + (r.error || (r.status && r.status >= 400) ? ' bad' : '') + '" id="log-' + esc(r.id) + '"><summary><span class="badge">' + esc(r.kind || '') + '</span> <b>' + esc(r.status || 'ERR') + '</b> ' + esc(r.model || '') + ' <span class="muted small">' + when(r.ts) + (r.ms ? ' · ' + (r.ms / 1000).toFixed(1) + ' s' : '') + (r.cost != null ? ' · ' + esc(pollen(r.cost)) : '') + '</span></summary>' +
          '<div class="log-body"><div class="flabel">Request</div><pre class="code">' + esc(reqText) + '</pre><div class="flabel">Response</div><pre class="code">' + esc(resText.slice(0, 12000)) + '</pre>' +
          '<div class="actions wrap"><button type="button" class="btn small ghost" data-copy>Copy</button><button type="button" class="btn small ghost" data-del>Delete</button></div></div></details>';
      }).join('');
      $$('.log-item', l).forEach((d) => {
        const id = d.id.slice(4);
        d.querySelector('[data-copy]').addEventListener('click', () => { const t = $$('pre', d).map((p) => p.textContent).join('\n\n----\n\n'); if (navigator.clipboard) navigator.clipboard.writeText(t); });
        d.querySelector('[data-del]').addEventListener('click', () => S.del('logs', id).then(renderLog));
      });
    });
  }

  // ---------------------------------------------------------------- storage manager
  const STORE_NAMES = { items: 'Gallery & history', refs: 'Reference images', prompts: 'Prompts', logs: 'Request log' };
  $('#st-remember').addEventListener('change', (e) => {
    if (!e.target.checked && !confirm('Stop saving new work on this device? What is already saved stays until you clear it.')) { e.target.checked = true; return; }
    S.setRemember(e.target.checked); renderStorage();
  });
  function renderStorage() {
    $('#st-remember').checked = S.remember();
    S.usage().then((u) => {
      const tot = u.stores.reduce((s, x) => s + x.bytes, 0);
      $('#st-usage').innerHTML = '<table class="tbl"><thead><tr><th>What</th><th>Items</th><th>Size</th><th></th></tr></thead><tbody>' +
        u.stores.map((s) => '<tr><td>' + STORE_NAMES[s.store] + '</td><td>' + s.count + '</td><td>' + mb(s.bytes) + '</td><td><button type="button" class="btn small ghost" data-clear="' + s.store + '"' + (s.count ? '' : ' disabled') + '>Clear</button></td></tr>').join('') +
        '<tr><td>Preferences</td><td>—</td><td>' + (u.prefsBytes ? (u.prefsBytes / 1024).toFixed(1) + ' KB' : '0') + '</td><td></td></tr></tbody><tfoot><tr><td><b>Total</b></td><td></td><td><b>' + mb(tot) + '</b></td><td></td></tr></tfoot></table>' +
        (u.quota ? '<p class="muted small">This browser lets the page use up to about ' + (u.quota > 1073741824 ? (u.quota / 1073741824).toFixed(1) + ' GB' : mb(u.quota)) + '. Delete single items in Gallery, History, Log, or the reference gallery on the Image tab.</p>' : '');
      $$('[data-clear]').forEach((b) => b.addEventListener('click', () => {
        const st = b.dataset.clear; if (!confirm('Delete all ' + STORE_NAMES[st].toLowerCase() + ' on this device?')) return;
        S.clear(st).then(() => { if (st === 'refs') P.clearRefs(); if (st === 'items') Object.keys(urls).forEach(dropUrl); renderStorage(); });
      }));
      const k = $('#st-key');
      if (u.keySaved) k.innerHTML = '🔑 <b>A key is saved on this device</b> (localStorage). <button type="button" class="btn small danger" id="st-key-del">Delete saved key</button>';
      else if (P.getKey()) k.innerHTML = '🔑 Your key is in this tab’s memory only and is forgotten on reload. <button type="button" class="btn small ghost" id="st-key-save">Save it on this device…</button>';
      else k.innerHTML = '🔑 No key saved. Keys are only stored if you choose “Remember this key” when pasting one.';
      const del = $('#st-key-del'); if (del) del.addEventListener('click', () => { S.saveKey(null); renderStorage(); });
      const sv = $('#st-key-save'); if (sv) sv.addEventListener('click', () => {
        if (!confirm('Save your secret key in this browser?\n\nIt will be readable by anything running on this page and by anyone using this device. Use a key with a small budget. You can delete it here any time.')) return;
        S.saveKey(P.getKey()); renderStorage();
      });
    });
  }
  $('#st-export').addEventListener('click', () => {
    note('#st-note', 'Preparing export…');
    S.exportAll().then((blob) => { download(blob, 'pollen-studio-export-' + new Date().toISOString().slice(0, 10) + '.json'); note('#st-note', 'Exported ' + mb(blob.size) + '. The file does not contain your key.', 'ok'); }, (e) => note('#st-note', 'Export failed: ' + e.message, 'error'));
  });
  $('#st-import').addEventListener('click', () => $('#st-file').click());
  $('#st-file').addEventListener('change', (e) => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    note('#st-note', 'Restoring…');
    S.restore(f).then((n) => S.all('refs').then((r) => { P.loadRefs(r); note('#st-note', 'Restored ' + n + ' records from ' + f.name + '.', 'ok'); renderStorage(); }), (err) => note('#st-note', 'Restore failed: ' + err.message, 'error'));
  });
  $('#st-clear').addEventListener('click', () => {
    if (!confirm('Delete EVERYTHING Pollen Studio saved on this device: gallery, history, prompts, reference images, log, preferences and any saved key?')) return;
    S.clearAll().then(() => { P.clearRefs(); Object.keys(urls).forEach(dropUrl); note('#st-note', 'All local data deleted.', 'ok'); renderStorage(); });
  });

  // ---------------------------------------------------------------- models tab
  let moCat = 'image';
  $$('[data-mc]').forEach((b) => b.addEventListener('click', () => { moCat = b.dataset.mc; $$('[data-mc]').forEach((x) => x.classList.toggle('active', x === b)); $('#mo-pub').value = ''; renderModels(); }));
  ['#mo-search', '#mo-sort', '#mo-pub', '#mo-free'].forEach((s) => $(s).addEventListener(s === '#mo-search' ? 'input' : 'change', () => renderModels()));
  function moList() {
    if (moCat === 'image' || moCat === 'video') return Promise.resolve(P.models().filter((m) => !P.isClassic(m) && (moCat === 'video') === !!P.isVideo(m)));
    return loadCatalog(moCat);
  }
  function renderModels() {
    $('#mo-status').textContent = 'Loading…';
    moList().then((list) => {
      const pubs = [...new Set(list.map((m) => m.publisher).filter(Boolean))].sort();
      const ps = $('#mo-pub'), pv = ps.value; ps.innerHTML = '<option value="">All</option>' + pubs.map((p) => '<option>' + esc(p) + '</option>').join(''); ps.value = pubs.includes(pv) ? pv : '';
      const q = ($('#mo-search').value || '').toLowerCase();
      const priceOf = moCat === 'text' ? textPrice : moCat === 'audio' ? (m) => Object.keys(m.pricing || {}).reduce((s, k) => s + (k === 'currency' ? 0 : num(m.pricing[k])), 0) : (m) => P.estimate(m).total;
      let rows = list.filter((m) => (!ps.value || m.publisher === ps.value) && (!$('#mo-free').checked || (!m.paid_only && moCat !== 'video')) && (!q || (m.name + ' ' + (m.title || '') + ' ' + (m.publisher || '') + ' ' + (m.description || '')).toLowerCase().includes(q)));
      rows.sort(sortFn($('#mo-sort').value, priceOf));
      $('#mo-status').textContent = rows.length + ' of ' + list.length + ' models · live from gen.pollinations.ai/' + (moCat === 'video' ? 'image' : moCat) + '/models';
      $('#mo-list').innerHTML = rows.map((m) => {
        const est = (moCat === 'image' || moCat === 'video') ? ' · ' + esc(P.estimate(m).text) + ' each (default size)' : '';
        const caps = [].concat(m.capabilities || [], (m.input_modalities || []).map((x) => 'in: ' + x), (m.output_modalities || []).map((x) => 'out: ' + x), m.context_length ? ['context ' + Math.round(m.context_length / 1000) + 'K'] : [], m.max_reference_images ? ['≤ ' + m.max_reference_images + ' ref images'] : [], m.voices ? [m.voices.length + ' voices'] : []);
        return '<div class="row-item model-row"><div class="row-main">' + modelCard(m, est) + '<div class="caps">' + caps.map((c) => '<span class="cap">' + esc(c) + '</span>').join('') + '</div></div><div class="row-act"><button type="button" class="btn small" data-use="' + esc(m.name) + '">Use</button></div></div>';
      }).join('') || '<p class="muted">No models match.</p>';
      $$('[data-use]').forEach((b) => b.addEventListener('click', () => useModel(b.dataset.use)));
    }, () => { $('#mo-status').textContent = 'Could not load the catalog. Check your connection.'; });
  }
  function useModel(name) {
    if (moCat === 'image' || moCat === 'video') { showTab(moCat); P.selectModel(name); window.scrollTo({ top: 0 }); return; }
    if (moCat === 'text') { showTab('text'); initText().then(() => { $('#tx-quest').checked = false; fillTextModels(name); }); return; }
    const m = (cat.audio || []).find((x) => x.name === name); showTab('voice');
    initVoice().then(() => { if (m && (m.supported_endpoints || []).includes('/v1/audio/transcriptions')) { $('#stt-model').value = name; renderStt(); } else { $('#tts-model').value = name; renderTts(); } });
  }

  // ---------------------------------------------------------------- text tab
  let textReady = null; const chat = [];
  function textModels() { return (cat.text || []).filter((m) => (m.supported_endpoints || []).includes('/v1/chat/completions') && (m.output_modalities || ['text']).includes('text')); }
  function fillTextModels(want) {
    const q = ($('#tx-filter').value || '').toLowerCase(), quest = $('#tx-quest').checked, cur = want || $('#tx-model').value;
    const list = textModels().filter((m) => (!quest || !m.paid_only) && (!q || (m.name + ' ' + (m.title || '') + ' ' + (m.publisher || '')).toLowerCase().includes(q))).sort(sortFn($('#tx-sort').value, textPrice));
    $('#tx-model').innerHTML = list.map((m) => '<option value="' + esc(m.name) + '">' + esc(m.title || m.name) + ' · ' + (textPrice(m) ? '≈' + fmt(textPrice(m)) + '/1K tok' : '?') + (m.paid_only ? ' · paid' : '') + '</option>').join('') || '<option value="">No models match</option>';
    const pick = list.find((m) => m.name === cur) || list.find((m) => m.name === 'openai/gpt-oss-20b') || list[0];
    if (pick) $('#tx-model').value = pick.name;
    renderTextCard();
  }
  function curText() { return (cat.text || []).find((m) => m.name === $('#tx-model').value); }
  function renderTextCard() {
    const m = curText(); if (!m) { $('#tx-card').innerHTML = ''; return; }
    $('#tx-card').innerHTML = modelCard(m, m.context_length ? ' · context ' + Math.round(m.context_length / 1000) + 'K' : '');
    const sp = m.supported_parameters || [];
    $('#tx-temp-wrap').hidden = !sp.includes('temperature');
    updateTextCode();
  }
  function textBody() {
    const m = curText(), sp = (m && m.supported_parameters) || [], sys = $('#tx-system').value.trim(), msgs = [];
    if (sys) msgs.push({ role: 'system', content: sys });
    chat.forEach((c) => msgs.push({ role: c.role, content: c.content }));
    const body = { model: m ? m.name : '', messages: msgs };
    const max = parseInt($('#tx-max').value, 10) || 800;
    if (sp.includes('max_tokens')) body.max_tokens = max; else if (sp.includes('max_completion_tokens')) body.max_completion_tokens = max;
    if (sp.includes('temperature')) body.temperature = num($('#tx-temp').value);
    return body;
  }
  function updateTextCode() {
    if (!$('#tx-code')) return;
    const b = textBody(); if (!b.messages.length) b.messages.push({ role: 'user', content: $('#tx-input').value || 'Hello!' });
    $('#tx-code').textContent = 'curl ' + GEN + '/v1/chat/completions \\\n  -H "Authorization: Bearer ' + P.maskedKey() + '" \\\n  -H "Content-Type: application/json" \\\n  -d \'' + JSON.stringify(b).replace(/'/g, "'\\''") + '\'';
  }
  function renderChat() {
    const el = $('#tx-chat');
    if (!chat.length) { el.innerHTML = '<div class="placeholder muted">Ask anything. Needs a key; most small models cost well under 0.001 pollen per reply.</div>'; return; }
    el.innerHTML = chat.map((c) => '<div class="bubble ' + c.role + '"><div class="who">' + (c.role === 'user' ? 'You' : esc(c.model || 'Assistant')) + (c.cost != null ? ' <span class="muted small">· ' + esc(pollen(c.cost)) + '</span>' : '') + '</div><div class="say">' + esc(c.content) + '</div></div>').join('');
    el.scrollTop = el.scrollHeight;
  }
  function initText() {
    if (!textReady) {
      textReady = loadCatalog('text').then(() => fillTextModels(), () => { $('#tx-model').innerHTML = '<option value="">Could not load models</option>'; });
      $('#tx-filter').addEventListener('input', () => fillTextModels());
      $('#tx-quest').addEventListener('change', () => fillTextModels());
      $('#tx-sort').addEventListener('change', () => fillTextModels());
      $('#tx-model').addEventListener('change', renderTextCard);
      $('#tx-temp').addEventListener('input', () => { $('#tx-temp-v').textContent = num($('#tx-temp').value).toFixed(1); updateTextCode(); });
      ['#tx-system', '#tx-max', '#tx-input'].forEach((s) => $(s).addEventListener('input', updateTextCode));
      $('#tx-send').addEventListener('click', sendText);
      $('#tx-input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) sendText(); });
      $('#tx-clear').addEventListener('click', () => { chat.length = 0; renderChat(); note('#tx-note', ''); updateTextCode(); });
    }
    return textReady;
  }
  function sendText() {
    const k = keyOrConnect('#tx-note'); if (!k) return;
    const m = curText(), text = $('#tx-input').value.trim();
    if (!m) { note('#tx-note', 'Pick a model.', 'error'); return; }
    if (!text) { note('#tx-note', 'Type a message first.', 'error'); return; }
    chat.push({ role: 'user', content: text }); renderChat(); $('#tx-input').value = '';
    const body = textBody(), t0 = Date.now();
    savePrompt({ id: P.uid('p'), ts: Date.now(), kind: 'text', text: text, model: m.name, values: {} });
    $('#tx-send').disabled = true; note('#tx-note', 'Thinking…');
    let res;
    fetch(GEN + '/v1/chat/completions', { method: 'POST', headers: { Authorization: 'Bearer ' + k, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then((r) => { res = r; return r.text(); })
      .then((t) => {
        let j = null; try { j = JSON.parse(t); } catch (e) {}
        const cost = costFromHeaders(res.headers, m.pricing);
        const rec = { kind: 'text', model: m.name, ms: Date.now() - t0, request: { method: 'POST', url: GEN + '/v1/chat/completions', headers: maskedHeaders({ 'Content-Type': 'application/json' }), body: body }, status: res.status, ok: res.ok, responseHeaders: headersObj(res.headers), responseBody: t.slice(0, 12000), cost: cost, error: !res.ok };
        return logCall(rec).then((lr) => {
          if (!res.ok) { chat.pop(); renderChat(); $('#tx-input').value = text; throw new Error((j && j.error && (j.error.message || j.error)) || ('HTTP ' + res.status)); }
          const msg = j && j.choices && j.choices[0] && j.choices[0].message; const out = (msg && (msg.content || msg.reasoning_content)) || '(empty reply)';
          chat.push({ role: 'assistant', content: out, model: (j && j.model) || m.name, cost: cost });
          renderChat();
          const u = j && j.usage;
          note('#tx-note', 'Reply in ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s' + (u ? ' · ' + (u.prompt_tokens || 0) + ' in / ' + (u.completion_tokens || 0) + ' out tokens' : '') + ' · cost ' + pollen(cost), 'ok');
          return S.put('items', { id: P.uid('it'), ts: Date.now(), kind: 'text', model: m.name, prompt: text, text: text, output: out, cost: cost, logId: lr.id });
        });
      })
      .catch((e) => note('#tx-note', String(e.message || e).slice(0, 300), 'error'))
      .finally(() => { $('#tx-send').disabled = false; updateTextCode(); });
  }

  // ---------------------------------------------------------------- voice tab
  let voiceReady = null, lastSpeech = null, sttFile = null;
  const ttsModels = () => (cat.audio || []).filter((m) => (m.supported_endpoints || []).includes('/v1/audio/speech'));
  const sttModels = () => (cat.audio || []).filter((m) => (m.supported_endpoints || []).includes('/v1/audio/transcriptions'));
  const opt = (m) => '<option value="' + esc(m.name) + '">' + esc(m.title || m.name) + (m.paid_only ? ' · paid' : ' · quest OK') + '</option>';
  const sortQuest = (a, b) => (a.paid_only - b.paid_only) || String(a.title || a.name).localeCompare(String(b.title || b.name));
  function initVoice() {
    if (!voiceReady) {
      voiceReady = loadCatalog('audio').then(() => {
        $('#tts-model').innerHTML = ttsModels().sort(sortQuest).map(opt).join(''); if (ttsModels().some((m) => m.name === 'openai/tts-1')) $('#tts-model').value = 'openai/tts-1';
        $('#stt-model').innerHTML = sttModels().sort(sortQuest).map(opt).join(''); if (sttModels().some((m) => m.name === 'microsoft/mai-transcribe-2')) $('#stt-model').value = 'microsoft/mai-transcribe-2';
        renderTts(); renderStt();
      }, () => { $('#tts-model').innerHTML = $('#stt-model').innerHTML = '<option value="">Could not load models</option>'; });
      $('#tts-model').addEventListener('change', renderTts); $('#stt-model').addEventListener('change', renderStt);
      ['#tts-text', '#tts-dur'].forEach((s) => $(s).addEventListener('input', renderTtsEst));
      $('#tts-go').addEventListener('click', speak); $('#stt-go').addEventListener('click', transcribe);
      const drop = $('#stt-drop'), inp = $('#stt-input');
      drop.addEventListener('click', () => inp.click());
      drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); inp.click(); } });
      ['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('over'); }));
      ['dragleave', 'drop'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
      drop.addEventListener('drop', (e) => setSttFile(e.dataTransfer.files[0]));
      inp.addEventListener('change', () => { setSttFile(inp.files[0]); inp.value = ''; });
    }
    return voiceReady;
  }
  const curTts = () => ttsModels().find((m) => m.name === $('#tts-model').value);
  const curStt = () => sttModels().find((m) => m.name === $('#stt-model').value);
  const isSfx = (m) => !(m.voices && m.voices.length) && /music|sound|sfx|effect|song/i.test(m.name + ' ' + (m.description || ''));
  function renderTts() {
    const m = curTts(); if (!m) return;
    $('#tts-card').innerHTML = modelCard(m);
    const v = m.voices || []; $('#tts-voice-wrap').hidden = !v.length; $('#tts-voice').innerHTML = v.map((x) => '<option>' + esc(x) + '</option>').join('');
    $('#tts-dur-wrap').hidden = !isSfx(m);
    renderTtsEst();
  }
  function renderTtsEst() {
    const m = curTts(), n = $('#tts-text').value.length; $('#tts-count').textContent = n + ' / 10000'; if (!m) return;
    const p = m.pricing || {}; let e = null;
    if (num(p.completionAudioTokens) && m.voices) e = n * num(p.completionAudioTokens);
    else if (num(p.completionAudioSeconds)) e = (isSfx(m) ? num($('#tts-dur').value) : n / 15) * num(p.completionAudioSeconds);
    $('#tts-est').textContent = e != null && n ? 'Estimated ≈ ' + fmt(e) + ' pollen' + (isSfx(m) || !num(p.completionAudioTokens) ? ' (rough)' : '') : '';
  }
  function renderStt() { const m = curStt(); if (m) $('#stt-card').innerHTML = modelCard(m); }
  function setSttFile(f) {
    if (!f) return;
    if (f.size > 25 * 1048576) { note('#stt-note', 'That file is ' + mb(f.size) + '; the limit is 25 MB.', 'error'); return; }
    sttFile = f; $('#stt-file').textContent = 'Selected: ' + (f.name || 'audio') + ' · ' + mb(f.size); note('#stt-note', '');
  }
  function speak() {
    const k = keyOrConnect('#tts-note'); if (!k) return;
    const m = curTts(), text = $('#tts-text').value.trim(); if (!m) return;
    if (!text) { note('#tts-note', 'Type some text first.', 'error'); return; }
    const body = { model: m.name, input: text, response_format: $('#tts-format').value };
    if (m.voices && m.voices.length) body.voice = $('#tts-voice').value;
    if (isSfx(m)) body.duration = num($('#tts-dur').value) || 8;
    const t0 = Date.now(); let res; $('#tts-go').disabled = true; note('#tts-note', 'Generating speech…');
    savePrompt({ id: P.uid('p'), ts: Date.now(), kind: 'audio', text: text, model: m.name, values: { voice: body.voice } });
    fetch(GEN + '/v1/audio/speech', { method: 'POST', headers: { Authorization: 'Bearer ' + k, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then((r) => { res = r; return r.ok ? r.blob() : r.text().then((t) => { throw { t: t }; }); })
      .then((blob) => {
        const cost = costFromHeaders(res.headers, m.pricing);
        return logCall({ kind: 'audio', model: m.name, ms: Date.now() - t0, request: { method: 'POST', url: GEN + '/v1/audio/speech', headers: maskedHeaders({ 'Content-Type': 'application/json' }), body: body }, status: res.status, ok: true, responseHeaders: headersObj(res.headers), responseBody: '<' + (blob.type || 'audio') + ', ' + mb(blob.size) + '>', cost: cost }).then((lr) => {
          const ext = body.response_format === 'opus' ? 'ogg' : body.response_format;
          const it = { id: P.uid('it'), ts: Date.now(), kind: 'audio', blob: blob, type: blob.type, ext: ext, model: m.name, prompt: text, text: text, values: { voice: body.voice }, cost: cost, logId: lr.id };
          lastSpeech = it;
          $('#tts-out').innerHTML = '<audio controls autoplay src="' + esc(urlFor(it)) + '"></audio><div class="actions wrap"><button type="button" class="btn small ghost" id="tts-dl">Download</button><button type="button" class="btn small ghost" id="tts-tr">Transcribe this →</button></div>';
          $('#tts-dl').addEventListener('click', () => download(blob, 'pollen-speech-' + it.id + '.' + ext));
          $('#tts-tr').addEventListener('click', () => { setSttFile(new File([blob], 'speech.' + ext, { type: blob.type || 'audio/mpeg' })); $('#stt-go').scrollIntoView({ block: 'center' }); });
          note('#tts-note', 'Done in ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s · cost ' + pollen(cost), 'ok');
          return S.put('items', it);
        });
      })
      .catch((e) => {
        const t = e && e.t; let msg = t; try { const j = JSON.parse(t); msg = (j.error && (j.error.message || j.error)) || t; } catch (x) {}
        if (res) logCall({ kind: 'audio', model: m.name, ms: Date.now() - t0, request: { method: 'POST', url: GEN + '/v1/audio/speech', headers: maskedHeaders(), body: body }, status: res.status, ok: false, error: true, responseHeaders: headersObj(res.headers), responseBody: String(t || e).slice(0, 4000) });
        note('#tts-note', (res ? 'HTTP ' + res.status + ': ' : 'Network error: ') + String(msg || e.message || e).slice(0, 300), 'error');
      })
      .finally(() => { $('#tts-go').disabled = false; });
  }
  function transcribe() {
    const k = keyOrConnect('#stt-note'); if (!k) return;
    const m = curStt(); if (!m) return;
    if (!sttFile && lastSpeech) setSttFile(new File([lastSpeech.blob], 'speech.' + lastSpeech.ext, { type: lastSpeech.type || 'audio/mpeg' }));
    if (!sttFile) { note('#stt-note', 'Choose an audio file first (or make one in Speech).', 'error'); return; }
    const fd = new FormData(), fmtSel = $('#stt-format').value, lang = $('#stt-lang').value.trim();
    fd.append('file', sttFile, sttFile.name || 'audio.mp3'); fd.append('model', m.name); fd.append('response_format', fmtSel); if (lang) fd.append('language', lang);
    const summary = ['file=<' + (sttFile.name || 'audio') + ', ' + mb(sttFile.size) + '>', 'model=' + m.name, 'response_format=' + fmtSel].concat(lang ? ['language=' + lang] : []);
    const t0 = Date.now(); let res; $('#stt-go').disabled = true; note('#stt-note', 'Transcribing…');
    fetch(GEN + '/v1/audio/transcriptions', { method: 'POST', headers: { Authorization: 'Bearer ' + k }, body: fd })
      .then((r) => { res = r; return r.text(); })
      .then((t) => {
        const cost = costFromHeaders(res.headers, m.pricing);
        return logCall({ kind: 'transcription', model: m.name, ms: Date.now() - t0, request: { method: 'POST', url: GEN + '/v1/audio/transcriptions', headers: maskedHeaders({ 'Content-Type': 'multipart/form-data' }), body: summary }, status: res.status, ok: res.ok, error: !res.ok, responseHeaders: headersObj(res.headers), responseBody: t.slice(0, 12000), cost: cost }).then((lr) => {
          let j = null; try { j = JSON.parse(t); } catch (e) {}
          if (!res.ok) throw new Error('HTTP ' + res.status + ': ' + ((j && j.error && (j.error.message || j.error)) || t).toString().slice(0, 300));
          const out = fmtSel === 'json' && j ? (j.text || '') : fmtSel === 'verbose_json' && j ? JSON.stringify(j, null, 2) : t;
          $('#stt-out').hidden = false; $('#stt-out').textContent = out;
          note('#stt-note', 'Done in ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s · cost ' + pollen(cost), 'ok');
          return S.put('items', { id: P.uid('it'), ts: Date.now(), kind: 'text', model: m.name, prompt: 'Transcription of ' + (sttFile.name || 'audio'), output: out, cost: cost, logId: lr.id });
        });
      })
      .catch((e) => note('#stt-note', String(e.message || e).slice(0, 300), 'error'))
      .finally(() => { $('#stt-go').disabled = false; });
  }

  // ---------------------------------------------------------------- start
  const saved = S.savedKey(); if (saved) P.setKey(saved);
  S.all('refs').then((r) => P.loadRefs(r));
  const h = (location.hash || '').slice(1);
  showTab(/^[a-z]+$/.test(h) ? h : 'image');
  window.__app = { showTab: showTab, store: S };
})();
