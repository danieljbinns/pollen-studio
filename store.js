/* Pollen Studio storage: IndexedDB for generations, reference images, prompts and logs; localStorage for small prefs.
 * "Remember on this device" (default on) controls whether new things are written to IndexedDB.
 * The API key is only persisted if the user explicitly opts in. Everything can be exported, restored and wiped. */
(function () {
  'use strict';
  var DB_NAME = 'pollen-studio', DB_VER = 1, STORES = ['items', 'refs', 'prompts', 'logs'];
  var PREFS_KEY = 'ps.prefs', KEY_KEY = 'ps.key';
  var dbp = null, mem = { items: {}, refs: {}, prompts: {}, logs: {} };
  var lsOk = (function () { try { localStorage.setItem('ps.t', '1'); localStorage.removeItem('ps.t'); return true; } catch (e) { return false; } })();

  function open() {
    if (dbp) return dbp;
    dbp = new Promise(function (ok, fail) {
      if (!window.indexedDB) { fail(new Error('IndexedDB unavailable')); return; }
      var r = indexedDB.open(DB_NAME, DB_VER);
      r.onupgradeneeded = function () { var db = r.result; STORES.forEach(function (s) { if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: 'id' }); }); };
      r.onsuccess = function () { ok(r.result); };
      r.onerror = function () { fail(r.error); };
    });
    dbp.catch(function () {});
    return dbp;
  }
  function tx(store, mode, fn) {
    return open().then(function (db) {
      return new Promise(function (ok, fail) {
        var t = db.transaction(store, mode), s = t.objectStore(store), out = fn(s);
        t.oncomplete = function () { ok(out && out.result !== undefined ? out.result : out); };
        t.onerror = function () { fail(t.error); }; t.onabort = function () { fail(t.error); };
      });
    });
  }
  function prefs() { if (!lsOk) return {}; try { return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') || {}; } catch (e) { return {}; } }
  function setPref(k, v) { if (!lsOk) return; var p = prefs(); p[k] = v; localStorage.setItem(PREFS_KEY, JSON.stringify(p)); }
  function remember() { var p = prefs(); return p.remember !== false; }

  var Store = {
    available: function () { return open().then(function () { return true; }, function () { return false; }); },
    prefs: prefs, setPref: setPref, remember: remember,
    setRemember: function (on) { setPref('remember', !!on); },
    // explicit opt-in only
    savedKey: function () { if (!lsOk) return null; var k = localStorage.getItem(KEY_KEY); return /^sk_[A-Za-z0-9_\-]{8,}$/.test(k || '') ? k : null; },
    saveKey: function (k) { if (lsOk) { if (k) localStorage.setItem(KEY_KEY, k); else localStorage.removeItem(KEY_KEY); } },
    put: function (store, rec) {
      mem[store][rec.id] = rec;
      if (!remember()) return Promise.resolve(rec);
      return tx(store, 'readwrite', function (s) { s.put(rec); }).then(function () { return rec; }, function () { return rec; });
    },
    del: function (store, id) {
      delete mem[store][id];
      return tx(store, 'readwrite', function (s) { s.delete(id); }).catch(function () {});
    },
    clear: function (store) {
      mem[store] = {};
      return tx(store, 'readwrite', function (s) { s.clear(); }).catch(function () {});
    },
    // merged view: stored records + this session's in-memory ones
    all: function (store) {
      return tx(store, 'readonly', function (s) { return s.getAll(); }).catch(function () { return []; }).then(function (rows) {
        var byId = {}; (rows || []).forEach(function (r) { byId[r.id] = r; });
        Object.keys(mem[store]).forEach(function (id) { byId[id] = mem[store][id]; });
        return Object.keys(byId).map(function (id) { return byId[id]; }).sort(function (a, b) { return (b.ts || 0) - (a.ts || 0); });
      });
    },
    isStored: function (store, id) { return tx(store, 'readonly', function (s) { return s.getKey(id); }).then(function (k) { return k !== undefined; }, function () { return false; }); },
    usage: function () {
      return Promise.all(STORES.map(function (st) {
        return Store.all(st).then(function (rows) {
          var bytes = 0;
          rows.forEach(function (r) { bytes += (r.blob && r.blob.size) || 0; bytes += JSON.stringify(r, function (k, v) { return k === 'blob' ? undefined : v; }).length; });
          return { store: st, count: rows.length, bytes: bytes };
        });
      })).then(function (list) {
        var est = navigator.storage && navigator.storage.estimate ? navigator.storage.estimate().catch(function () { return null; }) : Promise.resolve(null);
        return est.then(function (e) { return { stores: list, quota: e && e.quota, usage: e && e.usage, prefsBytes: lsOk ? (localStorage.getItem(PREFS_KEY) || '').length : 0, keySaved: !!Store.savedKey() }; });
      });
    },
    clearAll: function () {
      return Promise.all(STORES.map(Store.clear)).then(function () { if (lsOk) { localStorage.removeItem(PREFS_KEY); localStorage.removeItem(KEY_KEY); } });
    },
    // ---------- export / restore (single JSON file, blobs embedded as data URLs; never includes the key)
    exportAll: function () {
      return Promise.all(STORES.map(function (st) { return Store.all(st); })).then(function (sets) {
        var out = { app: 'pollen-studio', format: 1, exportedAt: new Date().toISOString(), prefs: prefs() };
        var jobs = [];
        STORES.forEach(function (st, i) {
          out[st] = sets[i].map(function (r) {
            var c = {}; Object.keys(r).forEach(function (k) { if (k !== 'blob' && k !== 'url') c[k] = r[k]; });
            if (r.blob) jobs.push(blobToDataUrl(r.blob).then(function (d) { c.blob = d; }));
            return c;
          });
        });
        return Promise.all(jobs).then(function () { return new Blob([JSON.stringify(out)], { type: 'application/json' }); });
      });
    },
    restore: function (file) {
      return file.text().then(function (t) {
        var d = JSON.parse(t);
        if (!d || d.app !== 'pollen-studio') throw new Error('Not a Pollen Studio export file.');
        var n = 0, jobs = [];
        STORES.forEach(function (st) {
          (d[st] || []).forEach(function (r) {
            if (!r || !r.id) return;
            var p = r.blob && /^data:/.test(r.blob) ? dataUrlToBlob(r.blob) : Promise.resolve(null);
            jobs.push(p.then(function (b) { if (b) r.blob = b; else delete r.blob; n++; return Store.put(st, r); }));
          });
        });
        if (d.prefs && lsOk) { var p = prefs(); Object.keys(d.prefs).forEach(function (k) { if (k !== 'key') p[k] = d.prefs[k]; }); localStorage.setItem(PREFS_KEY, JSON.stringify(p)); }
        return Promise.all(jobs).then(function () { return n; });
      });
    }
  };
  function blobToDataUrl(b) { return new Promise(function (ok, fail) { var r = new FileReader(); r.onload = function () { ok(r.result); }; r.onerror = fail; r.readAsDataURL(b); }); }
  function dataUrlToBlob(d) { return fetch(d).then(function (r) { return r.blob(); }); }
  Store.uid = function (p) { var a = new Uint8Array(8); crypto.getRandomValues(a); return (p || '') + Date.now().toString(36) + Array.prototype.map.call(a, function (x) { return ('0' + x.toString(16)).slice(-2); }).join(''); };
  window.PSStore = Store;
})();
