/* Mes Artefacts — runtime de compatibilité injecté dans chaque artefact.
   Recrée window.claude.use(...) (db, user, downloads, sample) et un stockage local
   persistant, puis parle à l'app parente par postMessage. */
(function () {
  'use strict';
  var BOOT = window.__ARTEFACT_BOOT__ || {};
  try { delete window.__ARTEFACT_BOOT__; } catch (e) { window.__ARTEFACT_BOOT__ = undefined; }

  var host = window.parent && window.parent !== window ? window.parent : null;
  var seq = 0;
  var pending = Object.create(null);
  var hasOwn = Object.prototype.hasOwnProperty;

  function send(type, payload) {
    if (host) host.postMessage({ __art: 1, id: BOOT.id, type: type, payload: payload }, '*');
  }
  function request(type, payload, onStream) {
    var rid = ++seq;
    var promise = new Promise(function (resolve, reject) {
      if (!host) { reject({ code: 'unavailable', message: 'Aucune app hôte.' }); return; }
      pending[rid] = { resolve: resolve, reject: reject, onStream: onStream };
      host.postMessage({ __art: 1, id: BOOT.id, rid: rid, type: type, payload: payload }, '*');
    });
    return { rid: rid, promise: promise };
  }
  window.addEventListener('message', function (e) {
    if (!host || e.source !== host) return;
    var m = e.data;
    if (!m || !m.__artReply) return;
    var p = pending[m.rid];
    if (!p) return;
    if (m.stream) { if (p.onStream) { try { p.onStream(m.stream); } catch (err) { console.error(err); } } return; }
    delete pending[m.rid];
    if (m.error) p.reject(m.error); else p.resolve(m.result);
  });

  function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
  function later(fn) { setTimeout(fn, 0); }

  /* ---------- localStorage / sessionStorage persistants ---------- */
  function makeStorage(seed, persist) {
    var data = Object.create(null);
    if (seed) for (var k in seed) if (hasOwn.call(seed, k)) data[k] = String(seed[k]);
    var api = {
      getItem: function (k) { k = String(k); return k in data ? data[k] : null; },
      setItem: function (k, v) { k = String(k); v = String(v); data[k] = v; if (persist) send('storage.set', { k: k, v: v }); },
      removeItem: function (k) { k = String(k); if (k in data) { delete data[k]; if (persist) send('storage.remove', { k: k }); } },
      clear: function () { data = Object.create(null); if (persist) send('storage.clear', {}); },
      key: function (i) { var ks = Object.keys(data); return i >= 0 && i < ks.length ? ks[i] : null; }
    };
    Object.defineProperty(api, 'length', { get: function () { return Object.keys(data).length; } });
    if (typeof Proxy !== 'function') return api;
    return new Proxy(api, {
      get: function (t, p) { if (p in t) return t[p]; if (typeof p === 'string' && p in data) return data[p]; return undefined; },
      set: function (t, p, v) { if (p in t) return false; t.setItem(p, v); return true; },
      deleteProperty: function (t, p) { t.removeItem(p); return true; },
      has: function (t, p) { return p in t || p in data; },
      ownKeys: function () { return Object.keys(data); },
      getOwnPropertyDescriptor: function (t, p) {
        if (typeof p === 'string' && p in data) return { value: data[p], writable: true, enumerable: true, configurable: true };
        return undefined;
      }
    });
  }
  function install(obj, name, value) {
    try { Object.defineProperty(obj, name, { value: value, configurable: true, enumerable: true, writable: false }); return true; }
    catch (e) { return false; }
  }
  install(window, 'localStorage', makeStorage(BOOT.storage, true));
  install(window, 'sessionStorage', makeStorage(null, false));

  /* ---------- db : base de documents façon Firestore ---------- */
  var SEG = /^[A-Za-z0-9_\-.~:@+]+$/;
  function splitPath(path, wantDoc) {
    if (typeof path !== 'string' || !path) throw new TypeError('Chemin invalide');
    var s = path.split('/');
    for (var i = 0; i < s.length; i++) {
      if (!SEG.test(s[i]) || s[i] === '.' || s[i] === '..') throw new TypeError('Segment invalide : "' + s[i] + '"');
    }
    if (s.length > 16) throw new TypeError('Chemin trop long');
    if (wantDoc && s.length % 2 !== 0) throw new TypeError('Un document a un nombre pair de segments (' + s.length + ')');
    if (!wantDoc && s.length % 2 !== 1) throw new TypeError('Une collection a un nombre impair de segments (' + s.length + ')');
    return s;
  }
  function parentOf(p) { var i = p.lastIndexOf('/'); return i < 0 ? '' : p.slice(0, i); }
  function newId() {
    var a = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789', s = '';
    var r = new Uint8Array(20); crypto.getRandomValues(r);
    for (var i = 0; i < 20; i++) s += a[r[i] % a.length];
    return s;
  }
  var store = Object.create(null);
  (function () {
    var seed = BOOT.db || {};
    for (var p in seed) if (hasOwn.call(seed, p) && seed[p]) {
      store[p] = { data: seed[p].data || {}, version: seed[p].version || 1, updatedAt: seed[p].updatedAt || null };
    }
  })();
  var docListeners = [];
  var queryListeners = [];
  function meta() { return { fromCache: false, hasPendingWrites: false }; }
  function docSnap(path) {
    var d = store[path];
    var body = d ? clone(d.data) : undefined;
    if (body) Object.freeze(body);
    return Object.freeze({
      id: path.slice(path.lastIndexOf('/') + 1),
      exists: !!d,
      data: function () { return body; },
      metadata: meta(),
      ref: docRef(path)
    });
  }
  function cmp(a, b) {
    if (a === b) return 0;
    if (a === undefined) return 1;
    if (b === undefined) return -1;
    if (typeof a === typeof b) return a < b ? -1 : a > b ? 1 : 0;
    return String(a) < String(b) ? -1 : 1;
  }
  function test(v, op, x) {
    switch (op) {
      case '==': return JSON.stringify(v) === JSON.stringify(x);
      case '!=': return v !== undefined && JSON.stringify(v) !== JSON.stringify(x);
      case '<': return v !== undefined && cmp(v, x) < 0;
      case '<=': return v !== undefined && cmp(v, x) <= 0;
      case '>': return v !== undefined && cmp(v, x) > 0;
      case '>=': return v !== undefined && cmp(v, x) >= 0;
      case 'in': return Array.isArray(x) && x.some(function (y) { return JSON.stringify(y) === JSON.stringify(v); });
      case 'not-in': return v !== undefined && Array.isArray(x) && !x.some(function (y) { return JSON.stringify(y) === JSON.stringify(v); });
      case 'array-contains': return Array.isArray(v) && v.some(function (y) { return JSON.stringify(y) === JSON.stringify(x); });
    }
    throw { code: 'invalid_argument', message: 'Opérateur inconnu : ' + op };
  }
  function runQuery(q) {
    var out = [];
    for (var p in store) if (parentOf(p) === q.coll) out.push(p);
    out = out.filter(function (p) {
      var d = store[p].data;
      return q.wheres.every(function (w) { return test(d[w.field], w.op, w.value); });
    });
    if (q.order) {
      var f = q.order.field, dir = q.order.dir === 'desc' ? -1 : 1;
      out.sort(function (a, b) {
        var va = store[a].data[f], vb = store[b].data[f];
        if (va === undefined && vb !== undefined) return 1;
        if (vb === undefined && va !== undefined) return -1;
        return dir * cmp(va, vb) || cmp(a, b);
      });
    } else out.sort();
    if (q.lim) out = out.slice(0, q.lim);
    return out;
  }
  function querySnap(paths, prev) {
    var docs = paths.map(docSnap);
    var now = {};
    paths.forEach(function (p, i) { now[p] = { i: i, j: JSON.stringify(store[p].data) }; });
    var changes = [];
    if (!prev) {
      docs.forEach(function (d, i) { changes.push({ type: 'added', doc: d, oldIndex: -1, newIndex: i }); });
    } else {
      Object.keys(prev).forEach(function (p) {
        if (!(p in now)) changes.push({ type: 'removed', doc: prev[p].snap, oldIndex: prev[p].i, newIndex: -1 });
      });
      paths.forEach(function (p, i) {
        if (!(p in prev)) changes.push({ type: 'added', doc: docs[i], oldIndex: -1, newIndex: i });
        else if (prev[p].j !== now[p].j || prev[p].i !== i) changes.push({ type: 'modified', doc: docs[i], oldIndex: prev[p].i, newIndex: i });
      });
    }
    paths.forEach(function (p, i) { now[p].snap = docs[i]; });
    var snap = Object.freeze({
      docs: docs, size: docs.length, empty: docs.length === 0,
      docChanges: function () { return changes.slice(); },
      metadata: meta(),
      forEach: function (fn) { docs.forEach(fn); }
    });
    return { snap: snap, state: now };
  }
  function notify(path) {
    later(function () {
      docListeners.forEach(function (l) {
        if (l.path === path && !l.dead) { try { l.next(docSnap(path)); } catch (e) { console.error(e); } }
      });
      var coll = parentOf(path);
      queryListeners.forEach(function (l) {
        if (l.dead || l.q.coll !== coll) return;
        var r = querySnap(runQuery(l.q), l.state);
        var changed = r.snap.docChanges().length > 0;
        l.state = r.state;
        if (changed) { try { l.next(r.snap); } catch (e) { console.error(e); } }
      });
    });
  }
  function persist(path) {
    if (store[path]) send('db.set', { path: path, doc: store[path] });
    else send('db.delete', { path: path });
  }
  function isPlainObject(o) { return o !== null && typeof o === 'object' && !Array.isArray(o); }
  function checkBody(data) {
    if (!isPlainObject(data)) throw { code: 'invalid_argument', message: 'Le corps doit être un objet.' };
    var s = JSON.stringify(data);
    if (s.length > 262144) throw { code: 'invalid_argument', message: 'Document trop gros (256 Kio max).' };
    return JSON.parse(s);
  }
  function merge(target, src) {
    Object.keys(src).forEach(function (k) {
      if (isPlainObject(src[k]) && isPlainObject(target[k])) merge(target[k], src[k]);
      else target[k] = src[k];
    });
    return target;
  }
  function write(path, data) {
    var prev = store[path];
    store[path] = { data: data, version: (prev ? prev.version : 0) + 1, updatedAt: new Date().toISOString() };
    persist(path); notify(path);
  }
  function resolved(fn) {
    return new Promise(function (resolve, reject) {
      later(function () { try { resolve(fn()); } catch (e) { reject(e && e.code ? e : { code: 'invalid_argument', message: String(e && e.message || e) }); } });
    });
  }
  function docRef(path) {
    var s = splitPath(path, true);
    var ref = {
      id: s[s.length - 1],
      path: path,
      get: function () { return resolved(function () { return docSnap(path); }); },
      set: function (data) { return resolved(function () { write(path, checkBody(data)); }); },
      update: function (data) {
        return resolved(function () {
          if (!store[path]) throw { code: 'invalid_argument', message: 'Le document n\'existe pas.' };
          write(path, merge(clone(store[path].data), checkBody(data)));
        });
      },
      delete: function () { return resolved(function () { if (store[path]) { delete store[path]; persist(path); notify(path); } }); },
      acquire: function (opts) {
        return resolved(function () {
          opts = opts || {};
          var ttl = Math.min(600000, Math.max(1000, opts.ttlMs || 30000));
          if (opts.data) write(path, merge(store[path] ? clone(store[path].data) : {}, checkBody(opts.data)));
          return { acquired: true, version: store[path] ? store[path].version : 0, expiresAt: new Date(Date.now() + ttl).toISOString(), holder: opts.holder };
        });
      },
      onSnapshot: function (next, error) {
        var l = { path: path, next: typeof next === 'function' ? next : (next && next.next), dead: false };
        docListeners.push(l);
        later(function () { if (!l.dead) { try { l.next(docSnap(path)); } catch (e) { console.error(e); } } });
        return function () { l.dead = true; docListeners = docListeners.filter(function (x) { return x !== l; }); };
      },
      collection: function (sub) { return collRef(path + '/' + sub); },
      withConverter: function () { return ref; }
    };
    return Object.freeze(ref);
  }
  function makeQuery(q) {
    return Object.freeze({
      where: function (field, op, value) { if (q.wheres.length >= 10) throw new TypeError('10 filtres maximum'); return makeQuery({ coll: q.coll, wheres: q.wheres.concat([{ field: field, op: op, value: value }]), order: q.order, lim: q.lim }); },
      orderBy: function (field, dir) { return makeQuery({ coll: q.coll, wheres: q.wheres, order: { field: field, dir: dir || 'asc' }, lim: q.lim }); },
      limit: function (n) { return makeQuery({ coll: q.coll, wheres: q.wheres, order: q.order, lim: Math.max(1, Math.min(1000, n | 0)) }); },
      get: function () { return resolved(function () { return querySnap(runQuery(q), null).snap; }); },
      onSnapshot: function (next, error) {
        var l = { q: q, next: typeof next === 'function' ? next : (next && next.next), state: null, dead: false };
        queryListeners.push(l);
        later(function () {
          if (l.dead) return;
          try { var r = querySnap(runQuery(q), null); l.state = r.state; l.next(r.snap); }
          catch (e) { if (typeof error === 'function') error(e && e.code ? e : { code: 'invalid_argument', message: String(e) }); }
        });
        return function () { l.dead = true; queryListeners = queryListeners.filter(function (x) { return x !== l; }); };
      }
    });
  }
  function collRef(path) {
    splitPath(path, false);
    var base = makeQuery({ coll: path, wheres: [], order: null, lim: 0 });
    var c = Object.create(base);
    c.path = path;
    c.id = path.slice(path.lastIndexOf('/') + 1);
    c.doc = function (id) { return docRef(path + '/' + (id === undefined ? newId() : id)); };
    c.add = function (data) {
      var ref = c.doc();
      return ref.set(data).then(function () { return ref; });
    };
    return Object.freeze(c);
  }
  var dbNS = Object.freeze({
    doc: function (p) { return docRef(p); },
    collection: function (p) { return collRef(p); }
  });

  /* ---------- user ---------- */
  var uid = BOOT.uid || null;
  var uname = BOOT.name || '';
  var ucolor = '#0F6B5C';
  var initials = (uname || '?').slice(0, 1).toUpperCase();
  var avatar = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" rx="32" fill="' + ucolor + '"/>' +
    '<text x="32" y="42" font-family="-apple-system,Helvetica,Arial" font-size="28" font-weight="600" fill="#fff" text-anchor="middle">' + initials + '</text></svg>');
  function profile(id) {
    return { id: id, name: id === uid ? uname : '', avatarUrl: avatar, color: ucolor, email: null, isMe: id === uid, guest: false, roles: null };
  }
  var userNS = Object.freeze({
    isOwner: function () { return Promise.resolve(true); },
    canEdit: function () { return Promise.resolve(true); },
    can: function (n) { return Promise.resolve(['data.write', 'files.write', 'assets.write'].indexOf(n) >= 0); },
    me: function () { return Promise.resolve({ id: uid, name: uname, avatarUrl: avatar, color: ucolor, email: null, isOwner: true, canEdit: true }); },
    id: function () { return Promise.resolve(uid); },
    name: function () { return Promise.resolve(uname); },
    avatarUrl: function () { return Promise.resolve(avatar); },
    email: function () { return Promise.resolve(null); },
    profiles: function (ids) {
      var list = typeof ids === 'string' ? [ids] : (ids || []);
      var o = {}; list.forEach(function (i) { o[i] = profile(i); });
      return Promise.resolve(o);
    },
    search: function () { return Promise.resolve([]); }
  });

  /* ---------- downloads ---------- */
  var downloadsNS = Object.freeze({
    save: function (req) {
      if (!req || typeof req.filename !== 'string' || req.data == null || req.data === '') {
        return Promise.reject({ code: 'bad_request', message: 'filename et data sont requis.' });
      }
      var d = req.data;
      if (d instanceof ArrayBuffer) d = new Uint8Array(d.slice(0));
      else if (ArrayBuffer.isView(d)) d = new Uint8Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength));
      return request('download', { filename: req.filename, data: d }).promise;
    }
  });

  /* ---------- sample : demander à Claude (clé API de l'utilisateur) ---------- */
  function checkInput(input) {
    if (typeof input === 'string') { if (!input.trim()) throw { code: 'invalid_request', message: 'Entrée vide.' }; return input; }
    if (!Array.isArray(input) || !input.length) throw { code: 'invalid_request', message: 'Entrée invalide.' };
    input.forEach(function (t) {
      if (!t || (t.role !== 'user' && t.role !== 'assistant') || typeof t.content !== 'string' || !t.content) {
        throw { code: 'invalid_request', message: 'Tour de conversation invalide.' };
      }
    });
    if (input[0].role !== 'user' || input[input.length - 1].role !== 'user') throw { code: 'invalid_request', message: 'La conversation doit commencer et finir par un tour user.' };
    return input.map(function (t) { return { role: t.role, content: t.content }; });
  }
  function runSample(input, opts, asJson) {
    opts = opts || {};
    var clean;
    try { clean = checkInput(input); } catch (e) { return Promise.reject(e); }
    if (opts.tools && opts.tools.length) return Promise.reject({ code: 'tools_unavailable', message: 'Outils non disponibles ici.' });
    if (opts.images) return Promise.reject({ code: 'images_unavailable', message: 'Images non disponibles ici.' });
    var signal = opts.signal;
    if (signal && signal.aborted) return Promise.reject({ code: 'cancelled', message: 'Annulé.' });
    var text = '';
    var r = request('sample', { input: clean, modelTier: opts.modelTier || 'default', model: opts.model || null, json: !!asJson }, function (chunk) {
      if (!chunk || !chunk.delta) return;
      text += chunk.delta;
      if (typeof opts.onText === 'function' && !(signal && signal.aborted)) {
        try { opts.onText({ text: text, delta: chunk.delta }); } catch (e) { console.error(e); }
      }
    });
    if (signal) signal.addEventListener('abort', function () { send('sample.abort', { rid: r.rid }); }, { once: true });
    return r.promise.then(function (res) {
      if (signal && signal.aborted) throw { code: 'cancelled', message: 'Annulé.', text: text };
      return res;
    }, function (err) { if (err && text && !err.text) err.text = text; throw err; });
  }
  function parseJsonTolerant(t) {
    try { return JSON.parse(t); } catch (e) {}
    var m = /```(?:json)?\s*([\s\S]*?)```/i.exec(t);
    if (m) { try { return JSON.parse(m[1]); } catch (e) {} }
    var a = t.search(/[\[{]/), b = Math.max(t.lastIndexOf('}'), t.lastIndexOf(']'));
    if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch (e) {} }
    throw { code: 'invalid_json', message: 'Réponse sans JSON lisible.', text: t };
  }
  function sample(input, opts) {
    return runSample(input, opts, false).then(function (res) {
      return { text: res.text, truncated: !!res.truncated, modelTierApplied: res.modelTierApplied || (opts && opts.modelTier) || 'default' };
    });
  }
  sample.json = function (input, opts) {
    return runSample(input, opts, true).then(function (res) {
      if (res.truncated) throw { code: 'invalid_json', message: 'Réponse coupée.', text: res.text };
      return parseJsonTolerant(res.text);
    });
  };
  sample.limits = function () { return Promise.resolve({ maxPromptBytes: 262144, modelTiers: ['default', 'complex', 'quick'] }); };
  Object.freeze(sample);

  /* ---------- presse-papiers, liens, fenêtres ---------- */
  try {
    var clip = {
      writeText: function (t) { return request('clipboard', { text: String(t) }).promise.then(function () {}); },
      readText: function () { return Promise.reject(new DOMException('Lecture du presse-papiers non disponible.', 'NotAllowedError')); },
      write: function () { return Promise.reject(new DOMException('Non disponible.', 'NotAllowedError')); }
    };
    install(navigator, 'clipboard', clip);
  } catch (e) {}
  try { window.open = function (url) { if (url) send('open', { url: String(new URL(url, location.href)) }); return null; }; } catch (e) {}
  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a || e.defaultPrevented) return;
    var href = a.getAttribute('href') || '';
    if (!href || href.charAt(0) === '#' || /^javascript:/i.test(href) || a.hasAttribute('download')) return;
    if (/^(https?:|mailto:|tel:|sms:)/i.test(href)) { e.preventDefault(); send('open', { url: a.href }); }
  }, false);

  /* ---------- window.claude ---------- */
  var spaces = { db: dbNS, user: userNS, downloads: downloadsNS, sample: BOOT.ai ? sample : null };
  window.claude = Object.freeze({
    use: function (name) {
      return new Promise(function (resolve) {
        setTimeout(function () { resolve(hasOwn.call(spaces, name) ? spaces[name] : null); }, 0);
      });
    }
  });
  document.addEventListener('DOMContentLoaded', function () { send('ready', { title: document.title }); });
})();
