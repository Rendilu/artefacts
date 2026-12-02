/* Mes Artefacts — app iPhone (PWA) : coffre chiffré, bibliothèque, lecteur. */
(() => {
  'use strict';
  const APP_VERSION = '__APP_VERSION__';
  const V = 'vault/';
  const MAGIC = 'ART1';
  const MODELS = { quick: 'claude-haiku-5-5', default: 'claude-sonnet-5-5', complex: 'claude-opus-5-5' };
  const te = new TextEncoder();
  const td = new TextDecoder();
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

  /* ---------- petits utilitaires ---------- */
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const b64d = (s) => { const b = atob(s); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; };
  const normPass = (p) => String(p).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const icon = (n, cls = '') => `<svg class="ic ${cls}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
  const KIND = {
    page: { label: 'Page', plural: 'Pages', icon: 'page' },
    doc: { label: 'Doc', plural: 'Docs', icon: 'doc' },
    sheet: { label: 'Tableau', plural: 'Tableaux', icon: 'sheet' },
    design: { label: 'Design', plural: 'Designs', icon: 'design' }
  };
  const dateFmt = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
  const fmtDate = (iso) => { try { return dateFmt.format(new Date(iso)); } catch (e) { return ''; } };
  function relTime(iso) {
    const t = new Date(iso).getTime();
    if (!t) return '';
    const d = (Date.now() - t) / 86400000;
    if (d < 1 / 24) return 'à l\'instant';
    if (d < 1) return `il y a ${Math.max(1, Math.round(d * 24))} h`;
    if (d < 2) return 'hier';
    if (d < 30) return `il y a ${Math.round(d)} j`;
    return fmtDate(iso);
  }
  const kb = (n) => (n < 1024 ? `${n} o` : n < 1048576 ? `${Math.round(n / 1024)} Ko` : `${(n / 1048576).toFixed(1).replace('.', ',')} Mo`);

  /* ---------- IndexedDB ---------- */
  const idb = (() => {
    let dbp;
    const open = () => dbp || (dbp = new Promise((res, rej) => {
      const r = indexedDB.open('mes-artefacts', 1);
      r.onupgradeneeded = () => { const d = r.result; ['kv', 'artdb', 'artls'].forEach((s) => { if (!d.objectStoreNames.contains(s)) d.createObjectStore(s); }); };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    }));
    const run = async (store, mode, fn) => {
      const d = await open();
      return new Promise((res, rej) => {
        const t = d.transaction(store, mode);
        const req = fn(t.objectStore(store));
        t.oncomplete = () => res(req ? req.result : undefined);
        t.onerror = () => rej(t.error);
        t.onabort = () => rej(t.error);
      });
    };
    return {
      get: (s, k) => run(s, 'readonly', (o) => o.get(k)),
      set: (s, k, v) => run(s, 'readwrite', (o) => o.put(v, k)),
      del: (s, k) => run(s, 'readwrite', (o) => o.delete(k)),
      clear: (s) => run(s, 'readwrite', (o) => o.clear())
    };
  })();

  /* ---------- chiffrement ---------- */
  async function gunzip(buf) {
    const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  async function unwrapPrivate(pass, meta) {
    const base = await crypto.subtle.importKey('raw', te.encode(normPass(pass)), 'PBKDF2', false, ['deriveKey']);
    const kek = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', salt: b64d(meta.kdf.salt), iterations: meta.kdf.iter },
      base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    return crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64d(meta.priv.iv), additionalData: te.encode('artefacts-priv-v1') }, kek, b64d(meta.priv.ct));
  }
  const importPrivate = (pkcs8) => crypto.subtle.importKey('pkcs8', pkcs8, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  async function openBox(buf, priv) {
    const u = new Uint8Array(buf);
    if (td.decode(u.subarray(0, 4)) !== MAGIC) throw new Error('Format inconnu');
    const ephRaw = u.slice(4, 69);
    const iv = u.slice(69, 81);
    const eph = await crypto.subtle.importKey('raw', ephRaw, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: eph }, priv, 256);
    const hk = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: ephRaw, info: te.encode('artefacts-v1') }, hk, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: te.encode('artefacts-v1') }, key, u.slice(81));
    return gunzip(plain);
  }
  async function storeKey(pkcs8) {
    const key = await importPrivate(pkcs8);
    try { await idb.set('kv', 'privKey', key); const back = await idb.get('kv', 'privKey'); if (back && back.type === 'private') return key; } catch (e) { /* ignoré */ }
    await idb.set('kv', 'privRaw', new Uint8Array(pkcs8));
    return key;
  }
  async function loadKey() {
    try { const k = await idb.get('kv', 'privKey'); if (k && k.type === 'private') return k; } catch (e) { /* ignoré */ }
    try { const raw = await idb.get('kv', 'privRaw'); if (raw) return importPrivate(raw); } catch (e) { /* ignoré */ }
    return null;
  }
  async function forgetKey() { await idb.del('kv', 'privKey').catch(() => {}); await idb.del('kv', 'privRaw').catch(() => {}); S.priv = null; }

  /* ---------- état ---------- */
  const S = {
    meta: null, priv: null, catalog: null, payloads: new Map(), thumbs: new Map(), text: new Map(),
    filter: 'all', q: '', favs: new Set(), settings: {}, frame: null, current: null, samples: new Map(),
    offline: 0, offlineTotal: 0, sheetStars: {}
  };

  async function fetchVault(path, fresh) {
    const r = await fetch(path.startsWith(V) ? path : V + path, { cache: fresh ? 'no-cache' : 'default' });
    if (!r.ok) throw new Error(`${path} : ${r.status}`);
    return r;
  }
  async function decryptFile(path) { return openBox(await (await fetchVault(path)).arrayBuffer(), S.priv); }
  async function decryptJson(path) { return JSON.parse(td.decode(await decryptFile(path))); }

  async function loadCatalog() {
    S.catalog = await decryptJson(S.meta.catalog);
    S.catalog.items.forEach((it) => { if (it.pinned && !S.favsInit) S.favs.add(it.id); });
    if (!S.favsInit) { S.favsInit = true; idb.set('kv', 'favs', [...S.favs]); }
  }
  async function getPayload(it) {
    if (S.payloads.has(it.file)) return S.payloads.get(it.file);
    const p = await decryptJson(it.file);
    S.payloads.set(it.file, p);
    indexText(it, p);
    return p;
  }
  function indexText(it, p) {
    if (S.text.has(it.id)) return;
    let t = '';
    if (p.kind === 'doc') t = p.md;
    else if (p.kind === 'sheet') t = p.sheet.tabs.map((tab) => (tab.rows || []).map((r) => r.join(' ')).join(' ')).join(' ');
    else if (p.text) t = p.text;
    S.text.set(it.id, t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase());
  }

  /* ---------- démarrage ---------- */
  async function boot() {
    registerSW();
    S.settings = (await idb.get('kv', 'settings').catch(() => null)) || {};
    const favs = await idb.get('kv', 'favs').catch(() => null);
    if (favs) { S.favs = new Set(favs); S.favsInit = true; }
    S.sheetStars = (await idb.get('kv', 'sheetStars').catch(() => null)) || {};
    try { S.meta = await (await fetchVault('meta.json', true)).json(); }
    catch (e) { try { S.meta = await (await fetchVault('meta.json')).json(); } catch (e2) { S.meta = null; } }
    if (!S.meta) { showFatal('Impossible de charger le coffre. Vérifie ta connexion internet puis réessaie.'); return; }
    S.priv = await loadKey();
    if (!S.priv) { showLock(); return; }
    try { await loadCatalog(); }
    catch (e) {
      console.warn(e);
      if (e && e.name === 'OperationError') { await forgetKey(); showLock('Le coffre a changé de clé. Entre ta nouvelle phrase secrète.'); }
      else showFatal('Le coffre n\'a pas pu être ouvert. Vérifie ta connexion puis réessaie.');
      return;
    }
    showLibrary();
    routeFromHash();
    prefetchAll();
  }

  function showFatal(msg) {
    $('#app').innerHTML = `<section class="screen center"><div class="fatal">${icon('cloud-off', 'big')}<h1>Oups</h1><p>${esc(msg)}</p>
      <button class="btn primary" id="retry">Réessayer</button></div></section>`;
    $('#retry').onclick = () => location.reload();
  }

  /* ---------- écran de déverrouillage ---------- */
  function showLock(note) {
    $('#app').innerHTML = `<section class="screen lock">
      <div class="lock-card">
        <div class="emblem">${icon('logo', 'logo')}</div>
        <h1>Mes Artefacts</h1>
        <p class="sub">Tes créations avec Claude, dans ta poche.</p>
        ${note ? `<p class="note">${esc(note)}</p>` : ''}
        <form id="lockForm" autocomplete="off">
          <label for="pass">Phrase secrète</label>
          <input id="pass" name="pass" type="text" inputmode="text" autocapitalize="none" autocorrect="off" spellcheck="false"
            placeholder="mot-mot-mot-mot-mot-mot-00" enterkeyhint="go" required>
          <button class="btn primary wide" id="unlockBtn" type="submit">${icon('lock')}<span>Déverrouiller</span></button>
          <p class="err" id="lockErr" role="alert"></p>
        </form>
        <p class="hint">Elle se trouve dans ta conversation avec Claude. Tu ne la tapes qu'une fois : l'app la retient sur cet iPhone.</p>
      </div>
      ${installHint()}
    </section>`;
    bindInstallHint();
    const form = $('#lockForm');
    const input = $('#pass');
    setTimeout(() => input.focus(), 250);
    form.onsubmit = async (e) => {
      e.preventDefault();
      const btn = $('#unlockBtn');
      btn.disabled = true; btn.classList.add('busy'); $('#lockErr').textContent = '';
      await sleep(30);
      try {
        const pkcs8 = await unwrapPrivate(input.value, S.meta);
        S.priv = await storeKey(pkcs8);
        await loadCatalog();
        showLibrary();
        toast('Coffre ouvert. Bienvenue !');
        prefetchAll();
      } catch (err) {
        console.warn(err);
        $('#lockErr').textContent = err && err.name === 'OperationError'
          ? 'Phrase incorrecte. Vérifie les tirets et les mots.'
          : 'Impossible d\'ouvrir le coffre (connexion ?). Réessaie.';
        btn.disabled = false; btn.classList.remove('busy');
      }
    };
  }

  const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  function installHint() {
    if (isStandalone() || localStorage.getItem('hideInstall') === '1') return '';
    return `<div class="install" id="install">${icon('share')}
      <p><strong>Installe-la comme une app :</strong> touche <em>Partager</em> puis <em>Sur l'écran d'accueil</em>. Ensuite, ouvre-la depuis son icône.</p>
      <button class="x" aria-label="Masquer">${icon('close')}</button></div>`;
  }
  function bindInstallHint() {
    const b = $('#install .x');
    if (b) b.onclick = () => { localStorage.setItem('hideInstall', '1'); $('#install').remove(); };
  }

  /* ---------- bibliothèque ---------- */
  function counts() {
    const c = { all: S.catalog.items.length, fav: 0, page: 0, doc: 0, sheet: 0, design: 0 };
    S.catalog.items.forEach((it) => { c[it.kind]++; if (S.favs.has(it.id)) c.fav++; });
    return c;
  }
  function showLibrary() {
    const c = counts();
    const chips = [['all', 'Tout'], ['fav', 'Favoris'], ['page', 'Pages'], ['doc', 'Docs'], ['sheet', 'Tableau'], ['design', 'Design']]
      .filter(([k]) => k === 'all' || c[k])
      .map(([k, l]) => `<button class="chip${S.filter === k ? ' on' : ''}" data-f="${k}">${k === 'fav' ? icon('star-f', 'tiny') : ''}${l}<span>${c[k]}</span></button>`).join('');
    $('#app').innerHTML = `<section class="screen library" id="lib">
      <header class="top">
        <div class="brand">${icon('logo', 'logo-s')}<div><h1>Mes Artefacts</h1><p id="libSub">${c.all} artefacts · coffre du ${esc(fmtDate(S.catalog.build))}</p></div></div>
        <button class="iconbtn" id="openSettings" aria-label="Réglages">${icon('gear')}</button>
      </header>
      ${installHint()}
      <div class="searchbar">${icon('search')}<input id="q" type="search" placeholder="Chercher un titre ou un mot dans tes docs" value="${esc(S.q)}" autocapitalize="none" autocorrect="off" enterkeyhint="search"></div>
      <nav class="chips" id="chips">${chips}</nav>
      <div id="grid" class="grid"></div>
      <p class="foot" id="offlineInfo"></p>
    </section>`;
    bindInstallHint();
    $('#openSettings').onclick = openSettings;
    $('#chips').onclick = (e) => { const b = e.target.closest('.chip'); if (!b) return; S.filter = b.dataset.f; showLibrary(); };
    const q = $('#q');
    q.oninput = () => { S.q = q.value; renderGrid(); };
    renderGrid();
    updateOfflineInfo();
  }
  function matches(it, q) {
    if (!q) return true;
    const n = q.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
    const hay = `${it.title} ${it.desc || ''}`.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    return n.split(/\s+/).every((w) => hay.includes(w) || (S.text.get(it.id) || '').includes(w));
  }
  function renderGrid() {
    const grid = $('#grid');
    if (!grid) return;
    let items = S.catalog.items.slice();
    if (S.filter === 'fav') items = items.filter((it) => S.favs.has(it.id));
    else if (S.filter !== 'all') items = items.filter((it) => it.kind === S.filter);
    items = items.filter((it) => matches(it, S.q));
    items.sort((a, b) => (S.favs.has(b.id) - S.favs.has(a.id)) || (new Date(b.updatedAt) - new Date(a.updatedAt)));
    if (!items.length) {
      grid.innerHTML = `<div class="empty">${icon('search', 'big')}<p>Rien ne correspond${S.q ? ` à « ${esc(S.q)} »` : ''}.</p></div>`;
      return;
    }
    grid.innerHTML = items.map((it) => {
      const k = KIND[it.kind] || KIND.page;
      const badges = [];
      if ((it.caps || []).includes('sample')) badges.push(`<span class="badge ai" title="Utilise l'IA">${icon('spark', 'tiny')}IA</span>`);
      if ((it.caps || []).includes('db')) badges.push(`<span class="badge db" title="Garde tes données">${icon('save', 'tiny')}Sauvegarde</span>`);
      const fav = S.favs.has(it.id);
      return `<article class="card" data-id="${it.id}" tabindex="0">
        <div class="thumb k-${it.kind}" data-thumb="${it.id}">${icon(k.icon, 'kind')}</div>
        <button class="fav${fav ? ' on' : ''}" data-fav="${it.id}" aria-label="${fav ? 'Retirer des favoris' : 'Ajouter aux favoris'}">${icon(fav ? 'star-f' : 'star')}</button>
        <div class="body"><h2>${esc(it.title)}</h2>
          <p class="meta">${icon(k.icon, 'tiny')}${k.label} · ${esc(relTime(it.updatedAt))}</p>
          ${badges.length ? `<p class="badges">${badges.join('')}</p>` : ''}</div>
      </article>`;
    }).join('');
    grid.onclick = (e) => {
      const f = e.target.closest('[data-fav]');
      if (f) { e.stopPropagation(); toggleFav(f.dataset.fav); return; }
      const card = e.target.closest('.card');
      if (card) openItem(card.dataset.id);
    };
    grid.onkeydown = (e) => { if (e.key === 'Enter') { const card = e.target.closest('.card'); if (card) openItem(card.dataset.id); } };
    observeThumbs();
  }
  function toggleFav(id) {
    if (S.favs.has(id)) S.favs.delete(id); else S.favs.add(id);
    idb.set('kv', 'favs', [...S.favs]);
    if ($('#lib')) { const sc = $('#lib').scrollTop; showLibrary(); $('#lib').scrollTop = sc; }
    if (S.current && S.current.id === id) updateFavBtn();
  }
  let thumbObs = null;
  function observeThumbs() {
    if (thumbObs) thumbObs.disconnect();
    thumbObs = new IntersectionObserver((entries) => {
      entries.forEach((en) => { if (en.isIntersecting) { thumbObs.unobserve(en.target); loadThumb(en.target); } });
    }, { rootMargin: '300px' });
    $$('[data-thumb]').forEach((el) => {
      const url = S.thumbs.get(el.dataset.thumb);
      if (url) setThumb(el, url); else thumbObs.observe(el);
    });
  }
  function setThumb(el, url) { el.style.backgroundImage = `url("${url}")`; el.classList.add('has'); }
  async function loadThumb(el) {
    const it = S.catalog.items.find((x) => x.id === el.dataset.thumb);
    if (!it || !it.thumb) return;
    try {
      const bytes = await decryptFile(it.thumb);
      const url = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
      S.thumbs.set(it.id, url);
      setThumb(el, url);
    } catch (e) { console.warn('vignette', it.id, e); }
  }

  /* ---------- hors-ligne : tout précharger ---------- */
  function swControlled(ms = 6000) {
    if (!('serviceWorker' in navigator)) return Promise.resolve(false);
    if (navigator.serviceWorker.controller) return Promise.resolve(true);
    return new Promise((res) => {
      const t = setTimeout(() => res(false), ms);
      navigator.serviceWorker.addEventListener('controllerchange', () => { clearTimeout(t); res(true); }, { once: true });
    });
  }
  let prefetching = false;
  async function prefetchAll() {
    if (!S.catalog || prefetching) return;
    prefetching = true;
    try {
      // Au tout premier lancement, le service worker ne contrôle pas encore la page :
      // on l'attend, sinon les fichiers téléchargés ne seraient pas gardés pour le hors-ligne.
      await swControlled();
      await fetchVault('meta.json', true).catch(() => {});
      await fetchVault(S.meta.catalog).catch(() => {});
      S.offlineTotal = S.catalog.items.length;
      S.offline = 0;
      let done = 0;
      for (const it of S.catalog.items) {
        try {
          await fetchVault(it.file);
          if (it.thumb) await fetchVault(it.thumb);
          S.offline++;
          if (it.kind === 'doc' || it.kind === 'sheet') getPayload(it).catch(() => {});
          else if (!S.text.has(it.id)) decryptJson(it.file).then((pl) => indexText(it, pl)).catch(() => {}); // recherche plein texte des pages
        } catch (e) { /* hors ligne */ }
        done++;
        if (done % 4 === 0) updateOfflineInfo();
      }
    } finally { prefetching = false; }
    updateOfflineInfo();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    if (S.offline >= S.offlineTotal && navigator.serviceWorker && navigator.serviceWorker.controller) {
      const keep = [S.meta.catalog.split('/').pop()];
      S.catalog.items.forEach((it) => { keep.push(it.file.split('/').pop()); if (it.thumb) keep.push(it.thumb.split('/').pop()); });
      navigator.serviceWorker.controller.postMessage({ type: 'prune', keep });
    }
  }
  function updateOfflineInfo() {
    const el = $('#offlineInfo');
    if (!el || !S.offlineTotal) return;
    el.innerHTML = S.offline >= S.offlineTotal
      ? `${icon('check', 'tiny')} Tout est disponible hors-ligne`
      : `${icon('download', 'tiny')} Mise hors-ligne : ${S.offline}/${S.offlineTotal}`;
  }

  /* ---------- lecteur ---------- */
  function routeFromHash() {
    const h = location.hash.slice(1);
    if (!h) return;
    const it = S.catalog.items.find((x) => x.id.startsWith(h));
    if (it) openItem(it.id, true);
  }
  window.addEventListener('popstate', () => { if (S.current && !location.hash) closeViewer(true); });

  async function openItem(id, fromRoute) {
    const it = S.catalog.items.find((x) => x.id === id);
    if (!it) return;
    if (S.current) closeViewer(true);
    S.current = it;
    if (!fromRoute) history.pushState({ v: id }, '', `#${id.slice(0, 8)}`);
    const k = KIND[it.kind] || KIND.page;
    const v = document.createElement('section');
    v.className = 'viewer enter';
    v.id = 'viewer';
    v.innerHTML = `<header class="vbar">
        <button class="iconbtn" id="vBack" aria-label="Retour">${icon('back')}</button>
        <div class="vtitle"><span>${icon(k.icon, 'tiny')}${k.label}</span><strong>${esc(it.title)}</strong></div>
        <button class="iconbtn" id="vFav" aria-label="Favori"></button>
        <button class="iconbtn" id="vMenu" aria-label="Plus d'options">${icon('dots')}</button>
      </header>
      <div class="vbody" id="vbody"><div class="loading"><span class="spinner"></span>Ouverture…</div></div>`;
    document.body.appendChild(v);
    requestAnimationFrame(() => v.classList.remove('enter'));
    updateFavBtn();
    $('#vBack').onclick = () => history.state && history.state.v ? history.back() : closeViewer(true);
    $('#vFav').onclick = () => toggleFav(it.id);
    $('#vMenu').onclick = () => openMenu(it);
    try {
      const p = await getPayload(it);
      if (S.current !== it) return;
      if (p.kind === 'page') await mountPage(it, p);
      else if (p.kind === 'doc') mountDoc(it, p);
      else if (p.kind === 'sheet') mountSheet(it, p);
    } catch (e) {
      console.error(e);
      $('#vbody').innerHTML = `<div class="loading err">${icon('cloud-off', 'big')}<p>Cet artefact n'a pas pu s'ouvrir.<br>${navigator.onLine ? '' : 'Tu es hors-ligne et il n\'a pas encore été téléchargé.'}</p></div>`;
    }
  }
  function updateFavBtn() {
    const b = $('#vFav');
    if (!b || !S.current) return;
    const on = S.favs.has(S.current.id);
    b.innerHTML = icon(on ? 'star-f' : 'star');
    b.classList.toggle('on', on);
  }
  function closeViewer(skipHistory) {
    flushFrame();
    const v = $('#viewer');
    if (v) { v.classList.add('leave'); setTimeout(() => v.remove(), 220); }
    S.samples.forEach((c) => c.abort());
    S.frame = null;
    S.current = null;
    if (!skipHistory && history.state && history.state.v) history.back();
  }

  /* --- pages (HTML) dans un cadre isolé --- */
  let runtimeText = null;
  async function getRuntime() {
    if (!runtimeText) runtimeText = await (await fetch('runtime.js')).text();
    return runtimeText;
  }
  function inject(html, bootData, runtime) {
    const json = JSON.stringify(bootData).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
    const tag = `<script>window.__ARTEFACT_BOOT__=${json};</script><script>${runtime.replace(/<\/script/gi, '<\\/script')}</script>`;
    const head = /<head[^>]*>/i.exec(html);
    if (head) return html.slice(0, head.index + head[0].length) + tag + html.slice(head.index + head[0].length);
    const dt = /<!doctype[^>]*>/i.exec(html);
    if (dt) return html.slice(0, dt.index + dt[0].length) + tag + html.slice(dt.index + dt[0].length);
    return tag + html;
  }
  async function mountPage(it, p) {
    const [savedDb, savedLs] = await Promise.all([idb.get('artdb', it.id).catch(() => null), idb.get('artls', it.id).catch(() => null)]);
    const db = savedDb || p.db || {};
    const ls = savedLs || {};
    const runtime = await getRuntime();
    const bootData = { id: it.id, uid: S.catalog.owner.uid, name: S.catalog.owner.name, db, storage: ls, ai: !!S.settings.apiKey };
    const f = document.createElement('iframe');
    f.className = 'frame';
    f.title = it.title;
    f.setAttribute('sandbox', 'allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads allow-pointer-lock');
    f.setAttribute('allow', 'clipboard-write; fullscreen; autoplay; focus-without-user-activation');
    f.srcdoc = inject(p.html, bootData, runtime);
    S.frame = { el: f, id: it.id, db, ls, dirty: false, timer: null };
    const body = $('#vbody');
    body.innerHTML = '';
    body.classList.add('framed');
    body.appendChild(f);
    if ((it.caps || []).includes('sample') && !S.settings.apiKey) {
      showBanner(body, `${icon('spark', 'tiny')} Cet artefact utilise l'IA. Il marche en mode réduit ; ajoute ta clé dans Réglages pour tout débloquer.`);
    }
  }
  function showBanner(parent, html) {
    const b = document.createElement('div');
    b.className = 'vbanner';
    b.innerHTML = `<p>${html}</p><button aria-label="Fermer">${icon('close')}</button>`;
    b.querySelector('button').onclick = () => b.remove();
    parent.appendChild(b);
    setTimeout(() => b.classList.add('show'), 600);
    setTimeout(() => { b.classList.remove('show'); setTimeout(() => b.remove(), 400); }, 9000);
  }
  function persistFrame(F) {
    F.dirty = true;
    clearTimeout(F.timer);
    F.timer = setTimeout(() => flushFrame(F), 400);
  }
  function flushFrame(F = S.frame) {
    if (!F || !F.dirty) return;
    F.dirty = false;
    clearTimeout(F.timer);
    idb.set('artdb', F.id, F.db).catch((e) => console.warn(e));
    idb.set('artls', F.id, F.ls).catch((e) => console.warn(e));
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushFrame(); else checkUpdate(); });
  window.addEventListener('pagehide', () => flushFrame());

  window.addEventListener('message', (e) => {
    const F = S.frame;
    if (!F || e.source !== F.el.contentWindow) return;
    const m = e.data;
    if (!m || !m.__art) return;
    const target = F.el.contentWindow;
    const reply = (result, error) => { if (m.rid) target.postMessage({ __artReply: 1, rid: m.rid, result, error }, '*'); };
    const stream = (chunk) => target.postMessage({ __artReply: 1, rid: m.rid, stream: chunk }, '*');
    const p = m.payload || {};
    switch (m.type) {
      case 'db.set': F.db[p.path] = p.doc; persistFrame(F); break;
      case 'db.delete': delete F.db[p.path]; persistFrame(F); break;
      case 'storage.set': F.ls[p.k] = p.v; persistFrame(F); break;
      case 'storage.remove': delete F.ls[p.k]; persistFrame(F); break;
      case 'storage.clear': F.ls = {}; persistFrame(F); break;
      case 'open': openExternal(p.url); break;
      case 'clipboard': copyText(p.text).then(() => reply(true), () => reply(null, { code: 'not_allowed', message: 'Copie refusée.' })); break;
      case 'download': offerDownload(p).then((r) => reply(r), (err) => reply(null, err)); break;
      case 'sample': runSample(m, stream, reply); break;
      case 'sample.abort': { const c = S.samples.get(p.rid); if (c) c.abort(); break; }
      default: break;
    }
  });

  function openExternal(url) {
    if (!/^(https?:|mailto:|tel:|sms:)/i.test(url || '')) return;
    if (/^https?:/i.test(url)) window.open(url, '_blank', 'noopener');
    else location.href = url;
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return; } catch (e) { /* repli */ }
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, text.length);
    const ok = document.execCommand && document.execCommand('copy');
    ta.remove();
    if (ok) return;
    await sheet({ title: 'Copier le texte', body: `<textarea class="copyarea" readonly>${esc(text)}</textarea><p class="muted">Sélectionne le texte puis touche Copier.</p>`, actions: [{ label: 'Fermer', value: true }] });
  }
  const MIME = { csv: 'text/csv', tsv: 'text/tab-separated-values', json: 'application/json', txt: 'text/plain', md: 'text/markdown', html: 'text/html', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', zip: 'application/zip', mp4: 'video/mp4', webm: 'video/webm' };
  async function offerDownload(p) {
    const ext = (p.filename.split('.').pop() || '').toLowerCase();
    const type = MIME[ext] || 'application/octet-stream';
    const blob = p.data instanceof Blob ? p.data : new Blob([p.data], { type });
    const file = new File([blob], p.filename, { type });
    const ok = await sheet({
      title: 'Fichier prêt',
      body: `<p class="file">${icon('download')}<span><strong>${esc(p.filename)}</strong><br><small>${kb(blob.size)}</small></span></p>`,
      actions: [{ label: 'Annuler', value: false }, { label: 'Partager ou enregistrer', value: true, primary: true }]
    });
    if (!ok) throw { code: 'declined', message: 'Refusé.' };
    try {
      if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file] });
      else { const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = p.filename; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 30000); }
      return { status: 'saved' };
    } catch (e) { throw { code: 'declined', message: 'Annulé.' }; }
  }

  /* --- IA : appel direct à l'API Claude avec la clé de l'utilisateur --- */
  function mergeTurns(turns) {
    const out = [];
    turns.forEach((t) => { const last = out[out.length - 1]; if (last && last.role === t.role) last.content += `\n\n${t.content}`; else out.push({ role: t.role, content: t.content }); });
    return out;
  }
  function apiError(status, body) {
    let msg = '';
    try { msg = JSON.parse(body).error.message; } catch (e) { msg = body.slice(0, 200); }
    if (status === 401 || status === 403) return { code: 'not_granted', message: `Clé API refusée : ${msg}` };
    if (status === 429) return { code: 'rate_limited', message: msg };
    if (status === 400 && /credit|billing|balance/i.test(msg)) return { code: 'sampling_disabled', message: `Crédit API épuisé : ${msg}` };
    if (status === 400) return { code: 'invalid_request', message: msg };
    return { code: 'upstream_error', message: msg || `Erreur ${status}` };
  }
  async function runSample(m, stream, reply) {
    const key = S.settings.apiKey;
    if (!key) { reply(null, { code: 'not_granted', message: 'IA non configurée dans les Réglages.' }); return; }
    const p = m.payload;
    const model = S.settings.model && S.settings.model !== 'auto' ? S.settings.model : (MODELS[p.modelTier] || MODELS.default);
    const messages = typeof p.input === 'string' ? [{ role: 'user', content: p.input }] : mergeTurns(p.input);
    let system = 'Tu réponds à une demande envoyée par une page web interactive (un artefact) au nom de son utilisateur. Suis exactement les consignes du message, dans sa langue.';
    if (p.json) system += ' Ta réponse sera lue par un programme : réponds uniquement avec la valeur JSON demandée, sans texte autour ni bloc de code.';
    const ctl = new AbortController();
    S.samples.set(m.rid, ctl);
    try {
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST', signal: ctl.signal,
        headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
        body: JSON.stringify({ model, max_tokens: 16000, system, messages, stream: true })
      });
      if (!res.ok) { reply(null, apiError(res.status, await res.text())); return; }
      const reader = res.body.getReader();
      let buf = '';
      let text = '';
      let stop = null;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += td.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const ev = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const line = ev.split('\n').find((l) => l.startsWith('data:'));
          if (!line) continue;
          let j;
          try { j = JSON.parse(line.slice(5)); } catch (e) { continue; }
          if (j.type === 'content_block_delta' && j.delta && j.delta.type === 'text_delta') { text += j.delta.text; stream({ delta: j.delta.text }); }
          else if (j.type === 'message_delta' && j.delta) stop = j.delta.stop_reason;
          else if (j.type === 'error') throw { code: 'upstream_error', message: (j.error && j.error.message) || 'Erreur' };
        }
      }
      if (!text.trim()) { reply(null, { code: 'empty_completion', message: 'Réponse vide.' }); return; }
      reply({ text, truncated: stop === 'max_tokens', modelTierApplied: p.modelTier || 'default' });
    } catch (err) {
      if (ctl.signal.aborted) reply(null, { code: 'cancelled', message: 'Annulé.' });
      else reply(null, err && err.code ? err : { code: 'upstream_error', message: navigator.onLine ? String((err && err.message) || err) : 'Hors-ligne.' });
    } finally { S.samples.delete(m.rid); }
  }

  /* --- docs : rendu Markdown --- */
  function inline(src) {
    const keep = [];
    const ph = (html) => { keep.push(html); return `\u0000${keep.length - 1}\u0000`; };
    let s = src;
    s = s.replace(/\\([\\`*_{}[\]()#+\-.!|~<>])/g, (_, c) => ph(esc(c)));
    s = s.replace(/&#(\d+);/g, (_, n) => ph(esc(String.fromCodePoint(+n))));
    s = s.replace(/&(amp|lt|gt|quot|nbsp);/g, (x) => ph(x));
    s = s.replace(/`([^`]+)`/g, (_, c) => ph(`<code>${esc(c)}</code>`));
    s = s.replace(/<u>(.*?)<\/u>/g, (_, c) => ph(`<u>${inline(c)}</u>`));
    s = s.replace(/<b>(.*?)<\/b>/g, (_, c) => ph(`<strong>${inline(c)}</strong>`));
    s = s.replace(/<br\s*\/?>/g, () => ph('<br>'));
    s = esc(s);
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, t, u) => {
      const url = u.replace(/&amp;/g, '&');
      if (!/^(https?:|mailto:|tel:)/i.test(url)) return t;
      return `<a href="${esc(url)}" target="_blank" rel="noopener">${t}</a>`;
    });
    s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*\w])\*(?!\s)(.+?)\*(?!\w)/g, '$1<em>$2</em>');
    s = s.replace(/(^|[^\w])_(?!\s)(.+?)_(?!\w)/g, '$1<em>$2</em>');
    s = s.replace(/~~(.+?)~~/g, '<del>$1</del>');
    for (let k = 0; k < 3 && s.includes('\u0000'); k++) s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => keep[+i]);
    return s;
  }
  function renderMarkdown(md) {
    const lines = md.replace(/\r/g, '').split('\n');
    const out = [];
    let i = 0;
    const isTableSep = (l) => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(l);
    const cells = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim());
    const listRe = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }
      let m;
      if ((m = /^```\s*(\w*)/.exec(line))) {
        const lang = m[1];
        const buf = [];
        i++;
        while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
        i++;
        out.push(`<div class="codeblock"><button class="copy" data-copy>${icon('copy', 'tiny')}Copier</button><pre data-lang="${esc(lang)}"><code>${esc(buf.join('\n'))}</code></pre></div>`);
        continue;
      }
      if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) {
        const lvl = Math.min(4, m[1].length);
        out.push(`<h${lvl}>${inline(m[2])}</h${lvl}>`);
        i++; continue;
      }
      if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) { out.push('<hr>'); i++; continue; }
      if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        const head = cells(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]));
        out.push(`<div class="tablewrap"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${
          rows.map((r) => `<tr>${head.map((_, j) => `<td data-l="${esc(head[j].replace(/[*_`]/g, ''))}">${inline(r[j] || '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
        continue;
      }
      if (/^\s*>/.test(line)) {
        const buf = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, ''));
        out.push(`<blockquote>${renderMarkdown(buf.join('\n'))}</blockquote>`);
        continue;
      }
      if (listRe.test(line)) {
        const items = [];
        while (i < lines.length && (listRe.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
          const lm = listRe.exec(lines[i]);
          if (lm) items.push({ ind: lm[1].replace(/\t/g, '    ').length, ord: /\d/.test(lm[2]), text: lm[3] });
          else items[items.length - 1].text += `\n${lines[i].trim()}`;
          i++;
        }
        out.push(renderList(items, 0, items.length));
        continue;
      }
      const buf = [];
      while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|```|\s*>)/.test(lines[i]) && !listRe.test(lines[i]) &&
        !(lines[i].includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1]))) buf.push(lines[i++]);
      const html = buf.map((l, j) => {
        const hard = j < buf.length - 1 && (/\\$/.test(l) || / {2}$/.test(l));
        return inline(l.replace(/\\$/, '').replace(/ {2}$/, '')) + (hard ? '<br>' : (j < buf.length - 1 ? ' ' : ''));
      }).join('');
      const plain = buf.join(' ');
      let bm;
      if (/^\[?embedded content:/i.test(plain.replace(/^&#91;/, '['))) {
        const what = plain.replace(/^(&#91;|\[)embedded content:\s*/i, '').replace(/\\?\]\s*$/, '');
        out.push(`<div class="embed-note">${icon('chart')}<p><strong>Graphique interactif</strong><br>${esc(what)}<br><small>Visible dans la version live, sur claude.ai.</small></p></div>`);
      } else if ((bm = /^([A-Z][a-z]{2} \d{1,2}, \d{4})\s+·\s+@(\S+)$/.exec(plain.trim()))) {
        const d = new Date(`${bm[1]} 12:00`);
        out.push(`<p class="byline">${isNaN(d) ? esc(bm[1]) : esc(dateFmt.format(d))} · ${esc(bm[2])}</p>`);
      } else out.push(`<p>${html}</p>`);
    }
    return out.join('\n');
  }
  function renderList(items, from, to) {
    const base = items[from].ind;
    const ord = items[from].ord;
    let html = ord ? '<ol>' : '<ul>';
    let i = from;
    while (i < to) {
      const it = items[i];
      let j = i + 1;
      while (j < to && items[j].ind > base) j++;
      let text = it.text;
      let cls = '';
      const task = /^\[( |x|X)\]\s+(.*)$/s.exec(text);
      if (task) { cls = ` class="task${task[1] !== ' ' ? ' done' : ''}"`; text = task[2]; }
      const box = task ? `<span class="box">${task[1] !== ' ' ? icon('check', 'tiny') : ''}</span>` : '';
      html += `<li${cls}>${box}<span>${text.split('\n').map(inline).join('<br>')}</span>${j > i + 1 ? renderList(items, i + 1, j) : ''}</li>`;
      i = j;
    }
    return html + (ord ? '</ol>' : '</ul>');
  }
  function mountDoc(it, p) {
    const body = $('#vbody');
    body.classList.remove('framed');
    body.innerHTML = `<article class="doc">${renderMarkdown(p.md)}
      <p class="docfoot">Copie hors-ligne · mise à jour ${esc(fmtDate(it.updatedAt))}</p></article>`;
    body.scrollTop = 0;
    body.onclick = (e) => {
      const c = e.target.closest('[data-copy]');
      if (c) { copyText(c.parentElement.querySelector('code').textContent).then(() => toast('Copié')); return; }
      const a = e.target.closest('a[href]');
      if (a) { e.preventDefault(); openExternal(a.href); }
    };
  }

  /* --- tableau (générique, avec des bonus quand les colonnes s'y prêtent) --- */
  function mountSheet(it, p) {
    const sh = p.sheet;
    const body = $('#vbody');
    body.classList.remove('framed');
    const n = (s) => String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    const val = (v) => (v === null || v === undefined || v === '' || v === '—') ? '' : String(v);
    const MAX = 400;
    const colsOf = (tab) => {
      const h = (tab.header || []).map(n);
      const find = (re) => h.findIndex((x, i) => i > 0 && re.test(x));
      const c = { star: (tab.header || []).findIndex((x, i) => i > 0 && String(x).includes('⭐')), visa: find(/^visa/), id: find(/piece|identite/), warn: find(/securite|danger|risque/), group: -1 };
      const last = h.length - 1;
      if (last > 0 && /region|rattachement|categorie|groupe|zone|continent/.test(h[last])) c.group = last;
      c.pills = [c.id, c.visa, c.warn].filter((i) => i >= 0);
      c.details = h.map((_, i) => i).filter((i) => i > 0 && i !== c.star && !c.pills.includes(i));
      return c;
    };
    const stars = S.sheetStars[it.id] || null;
    const starSet = new Set(stars || []);
    if (!stars) sh.tabs.forEach((t) => {
      if (t.kind !== 'table') return;
      const c = colsOf(t);
      if (c.star >= 0) (t.rows || []).forEach((r) => { if (r[c.star] && String(r[c.star]) !== '0') starSet.add(String(r[0])); });
    });
    const saveStars = () => { S.sheetStars[it.id] = [...starSet]; idb.set('kv', 'sheetStars', S.sheetStars); };
    const visaClass = (v) => (/libre/i.test(v) ? 'free' : /✅/.test(v) ? 'ok' : /🟡/.test(v) ? 'arr' : /🟠/.test(v) ? 'evisa' : /🔴/.test(v) ? 'emb' : 'spec');
    const state = { tab: 0, q: '', f: 'all', group: '', starsOnly: false };
    const draw = () => {
      const tab = sh.tabs[state.tab];
      const tabs = sh.tabs.length > 1 ? `<div class="segs">${sh.tabs.map((t, i) => `<button class="seg${i === state.tab ? ' on' : ''}" data-tab="${i}">${esc(t.name)}</button>`).join('')}</div>` : '';
      let inner = '';
      let title = sh.title;
      if (tab.kind === 'table') {
        const c = colsOf(tab);
        const intro = tab.intro || [];
        if (intro.length) title = intro[0];
        const groups = c.group >= 0 ? [...new Set(tab.rows.map((r) => val(r[c.group])).filter(Boolean))].sort((x, y) => x.localeCompare(y, 'fr')) : [];
        const filters = [['all', 'Tous'], ['free', 'Libre circulation'], ['ok', 'Sans visa'], ['arr', 'À l\'arrivée'], ['evisa', 'E-visa'], ['emb', 'Ambassade']];
        const q = n(state.q.trim());
        const rows = tab.rows.filter((r) => (state.f === 'all' || c.visa < 0 || visaClass(String(r[c.visa])) === state.f) &&
          (!state.group || val(r[c.group]) === state.group) && (!state.starsOnly || starSet.has(String(r[0]))) &&
          (!q || n(r.join(' ')).includes(q)));
        const pill = (r, i) => {
          const v = val(r[i]);
          if (!v) return '';
          const cls = i === c.visa ? `v-${visaClass(v)}` : i === c.warn ? 'warn' : 'id';
          return `<span class="pill ${cls}">${esc(v)}</span>`;
        };
        inner = `${intro.length > 1 ? `<div class="sheet-intro">${intro.slice(1).map((t) => `<p>${inline(String(t))}</p>`).join('')}</div>` : ''}
          <div class="sheet-tools">
            <div class="searchbar small">${icon('search')}<input id="sq" type="search" placeholder="Chercher…" value="${esc(state.q)}" autocapitalize="none" autocorrect="off"></div>
            ${groups.length > 1 ? `<select id="sgroup" aria-label="${esc(tab.header[c.group])}"><option value="">${esc(tab.header[c.group])} : tout</option>${groups.map((g) => `<option${g === state.group ? ' selected' : ''}>${esc(g)}</option>`).join('')}</select>` : ''}
          </div>
          ${c.visa >= 0 || c.star >= 0 ? `<nav class="chips sm">${c.visa >= 0 ? filters.map(([k, l]) => `<button class="chip${state.f === k ? ' on' : ''}" data-vf="${k}">${l}</button>`).join('') : ''}
            ${c.star >= 0 ? `<button class="chip${state.starsOnly ? ' on' : ''}" data-stars>${icon('star-f', 'tiny')}${esc(String(tab.header[c.star]).replace('⭐', '').trim() || 'Favoris')}<span>${starSet.size}</span></button>` : ''}</nav>` : ''}
          <p class="count">${rows.length} sur ${tab.rows.length}${rows.length > MAX ? ` · ${MAX} affichés, affine la recherche` : ''}</p>
          <div class="rows">${rows.slice(0, MAX).map((r) => `<article class="row">
            <header><h3>${esc(val(r[0]) || '—')}</h3>${c.star >= 0 ? `<button class="star${starSet.has(String(r[0])) ? ' on' : ''}" data-star="${esc(String(r[0]))}" aria-label="Favori">${icon(starSet.has(String(r[0])) ? 'star-f' : 'star')}</button>` : ''}</header>
            ${c.pills.length ? `<p class="pills">${c.pills.map((i) => pill(r, i)).join('')}</p>` : ''}
            <dl>${c.details.map((i) => (val(r[i]) ? `<dt>${esc(tab.header[i])}</dt><dd>${esc(val(r[i]))}</dd>` : '')).join('')}</dl></article>`).join('') || '<div class="empty"><p>Aucun résultat.</p></div>'}</div>`;
      } else {
        title = tab.title || tab.name;
        inner = `<article class="doc sheet-doc">${tab.subtitle ? `<p class="byline">${esc(tab.subtitle)}</p>` : ''}
          ${(tab.tables || []).map((t) => `<h3>${esc(t.title || '')}</h3><div class="tablewrap keep"><table><thead><tr>${t.header.map((x) => `<th>${esc(x)}</th>`).join('')}</tr></thead><tbody>${t.rows.map((r) => `<tr>${r.map((x, j) => `<td${j ? ' class="num"' : ''}>${esc(x)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`).join('')}
          ${(tab.advice || []).length ? `<h3>${esc(tab.advice_title || 'Conseils')}</h3><ul>${tab.advice.map((x) => `<li><span>${inline(x)}</span></li>`).join('')}</ul>` : ''}
          ${(tab.sources || []).length ? `<h3>${esc(tab.sources_title || 'Sources')}</h3><ul>${tab.sources.map((x) => `<li><span>${inline(x)}</span></li>`).join('')}</ul>` : ''}</article>`;
      }
      body.innerHTML = `<div class="sheet">${tabs}<h1 class="sheet-title">${esc(title)}</h1>${inner}</div>`;
      const sq = $('#sq');
      if (sq) sq.oninput = () => { state.q = sq.value; const pos = sq.selectionStart; draw(); const n2 = $('#sq'); n2.focus(); n2.setSelectionRange(pos, pos); };
      const sg = $('#sgroup');
      if (sg) sg.onchange = () => { state.group = sg.value; draw(); };
    };
    body.onclick = (e) => {
      const t = e.target.closest('[data-tab]');
      if (t) { state.tab = +t.dataset.tab; state.q = ''; state.f = 'all'; state.group = ''; state.starsOnly = false; draw(); body.scrollTop = 0; return; }
      const vf = e.target.closest('[data-vf]');
      if (vf) { state.f = vf.dataset.vf; draw(); return; }
      if (e.target.closest('[data-stars]')) { state.starsOnly = !state.starsOnly; draw(); return; }
      const st = e.target.closest('[data-star]');
      if (st) { const k = st.dataset.star; if (starSet.has(k)) starSet.delete(k); else starSet.add(k); saveStars(); draw(); return; }
      const a = e.target.closest('a[href]');
      if (a) { e.preventDefault(); openExternal(a.href); }
    };
    draw();
  }

  /* --- menu d'actions --- */
  async function openMenu(it) {
    const acts = [];
    if (it.kind === 'page' || it.kind === 'design') acts.push({ label: 'Recharger', value: 'reload', icon: 'refresh' });
    if (it.kind === 'doc') { acts.push({ label: 'Copier le texte', value: 'copy', icon: 'copy' }); acts.push({ label: 'Imprimer ou PDF', value: 'print', icon: 'print' }); }
    if ((it.caps || []).includes('db')) acts.push({ label: 'Remettre mes données d\'origine', value: 'reset', icon: 'trash' });
    acts.push({ label: 'Ouvrir l\'original sur claude.ai', value: 'live', icon: 'external' });
    acts.push({ label: 'Copier le lien claude.ai', value: 'link', icon: 'link' });
    const info = `<p class="muted">${KIND[it.kind].label} · mis à jour ${esc(fmtDate(it.updatedAt))}${(it.caps || []).length ? ` · utilise : ${esc(it.caps.map((c) => ({ db: 'sauvegarde', sample: 'IA', downloads: 'téléchargements', user: 'profil' }[c] || c)).join(', '))}` : ''}</p>`;
    const v = await sheet({ title: it.title, body: info, list: acts, actions: [{ label: 'Fermer', value: null }] });
    if (v === 'reload') { flushFrame(); const p = S.payloads.get(it.file); if (p) mountPage(it, p); }
    else if (v === 'copy') { const p = await getPayload(it); await copyText(p.md); toast('Texte copié'); }
    else if (v === 'print') { window.print(); }
    else if (v === 'reset') {
      const ok = await sheet({ title: 'Remettre les données d\'origine ?', body: '<p>Ce que tu as fait dans cet artefact sur ce téléphone sera effacé, et il repartira de l\'état copié depuis claude.ai.</p>', actions: [{ label: 'Annuler', value: false }, { label: 'Effacer', value: true, danger: true }] });
      if (ok) { S.frame = null; await idb.del('artdb', it.id); await idb.del('artls', it.id); const p = await getPayload(it); mountPage(it, p); toast('Données remises à zéro'); }
    } else if (v === 'live') openExternal(it.url);
    else if (v === 'link') { await copyText(it.url); toast('Lien copié'); }
  }

  /* ---------- feuille modale générique ---------- */
  function sheet({ title, body = '', list = null, actions = [] }) {
    return new Promise((resolve) => {
      const wrap = document.createElement('div');
      wrap.className = 'sheetwrap';
      wrap.innerHTML = `<div class="scrim"></div><div class="msheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
        <div class="grab"></div><h2>${esc(title)}</h2>${body}
        ${list ? `<ul class="acts">${list.map((a, i) => `<li><button data-i="${i}">${icon(a.icon || 'dot')}<span>${esc(a.label)}</span></button></li>`).join('')}</ul>` : ''}
        <div class="btns">${actions.map((a, i) => `<button class="btn${a.primary ? ' primary' : ''}${a.danger ? ' danger' : ''}" data-a="${i}">${esc(a.label)}</button>`).join('')}</div></div>`;
      document.body.appendChild(wrap);
      requestAnimationFrame(() => wrap.classList.add('open'));
      const done = (v) => { wrap.classList.remove('open'); setTimeout(() => wrap.remove(), 250); resolve(v); };
      wrap.querySelector('.scrim').onclick = () => done(null);
      wrap.addEventListener('click', (e) => {
        const li = e.target.closest('[data-i]');
        if (li) { done(list[+li.dataset.i].value); return; }
        const b = e.target.closest('[data-a]');
        if (b) done(actions[+b.dataset.a].value);
      });
    });
  }
  let toastTimer = null;
  function toast(msg) {
    let t = $('#toast');
    if (!t) { t = document.createElement('div'); t.id = 'toast'; t.setAttribute('role', 'status'); document.body.appendChild(t); }
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
  }

  /* ---------- réglages ---------- */
  async function openSettings() {
    const s = S.settings;
    const wrap = document.createElement('section');
    wrap.className = 'viewer settings enter';
    wrap.id = 'settings';
    const est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate().catch(() => null) : null;
    wrap.innerHTML = `<header class="vbar"><button class="iconbtn" id="sBack" aria-label="Retour">${icon('back')}</button><div class="vtitle"><strong>Réglages</strong></div><span class="iconbtn"></span></header>
      <div class="vbody"><div class="prefs">
        <h3>Le coffre</h3>
        <div class="group">
          <div class="item"><span>Contenu du</span><strong>${esc(fmtDate(S.catalog.build))}</strong></div>
          <div class="item"><span>Artefacts</span><strong>${S.catalog.items.length}</strong></div>
          <div class="item"><span>Hors-ligne</span><strong id="offTxt">${S.offline}/${S.offlineTotal || S.catalog.items.length}</strong></div>
          ${est ? `<div class="item"><span>Place utilisée</span><strong>${kb(est.usage || 0)}</strong></div>` : ''}
          <button class="item act" id="sUpdate">${icon('refresh')}<span>Chercher une mise à jour</span></button>
        </div>
        <p class="help">Le coffre se remplit depuis claude.ai : demande à Claude « mets à jour mon app d'artefacts » quand tu veux y voir tes dernières créations.</p>
        <h3>IA dans les artefacts</h3>
        <div class="group">
          <label class="item col"><span>Clé API Claude (facultatif)</span>
            <input id="sKey" type="password" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="sk-ant-…" value="${esc(s.apiKey || '')}"></label>
          <label class="item col"><span>Modèle</span>
            <select id="sModel">${[['auto', 'Automatique (selon l\'artefact)'], ['claude-haiku-5-5', 'Claude Haiku 5.5 · rapide'], ['claude-sonnet-5-5', 'Claude Sonnet 5.5 · équilibré'], ['claude-opus-5-5', 'Claude Opus 5.5 · le plus fort']]
              .map(([v, l]) => `<option value="${v}"${(s.model || 'auto') === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
          <button class="item act" id="sTest">${icon('spark')}<span>Tester la clé</span></button>
        </div>
        <p class="help">Carpathia et Carnet de boucle inventent leurs histoires avec Claude. Sur claude.ai, c'est inclus dans ton abonnement ; ici, l'app appelle directement l'API Claude avec ta clé, facturée à l'usage par Anthropic (clé à créer sur platform.claude.com, rubrique API keys). Sans clé, ces deux artefacts marchent en mode réduit. La clé reste sur cet iPhone.</p>
        <h3>Sécurité</h3>
        <div class="group">
          <button class="item act danger" id="sLock">${icon('lock')}<span>Verrouiller et oublier la clé sur cet iPhone</span></button>
        </div>
        <p class="help">Tout le contenu est chiffré (AES-256). Seule ta phrase secrète permet de l'ouvrir.</p>
        <p class="ver">Mes Artefacts ${esc(APP_VERSION)}</p>
      </div></div>`;
    document.body.appendChild(wrap);
    requestAnimationFrame(() => wrap.classList.remove('enter'));
    const close = () => { wrap.classList.add('leave'); setTimeout(() => wrap.remove(), 220); };
    $('#sBack').onclick = close;
    const save = () => { S.settings = { ...S.settings, apiKey: $('#sKey').value.trim(), model: $('#sModel').value }; idb.set('kv', 'settings', S.settings); };
    $('#sKey').onchange = save;
    $('#sModel').onchange = save;
    $('#sTest').onclick = async () => {
      save();
      if (!S.settings.apiKey) { toast('Ajoute d\'abord une clé'); return; }
      toast('Test en cours…');
      try {
        const res = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-api-key': S.settings.apiKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
          body: JSON.stringify({ model: MODELS.quick, max_tokens: 20, messages: [{ role: 'user', content: 'Réponds juste : OK' }] })
        });
        if (res.ok) toast('La clé marche'); else { const e = apiError(res.status, await res.text()); toast(e.message.slice(0, 90)); }
      } catch (e) { toast('Pas de réponse (hors-ligne ?)'); }
    };
    $('#sUpdate').onclick = async () => { toast('Recherche…'); const changed = await checkUpdate(true); if (!changed) toast('Tu as déjà la dernière version'); };
    $('#sLock').onclick = async () => {
      const ok = await sheet({ title: 'Verrouiller ?', body: '<p>Il faudra retaper ta phrase secrète pour rouvrir le coffre. Tes sauvegardes de jeux restent sur l\'iPhone.</p>', actions: [{ label: 'Annuler', value: false }, { label: 'Verrouiller', value: true, danger: true }] });
      if (!ok) return;
      await forgetKey();
      close();
      showLock();
    };
  }

  /* ---------- mises à jour du coffre ---------- */
  let checking = false;
  async function checkUpdate(manual) {
    if (checking || !S.meta || !S.priv) return false;
    checking = true;
    try {
      const meta = await (await fetchVault('meta.json', true)).json();
      if (meta.build === S.meta.build) return false;
      if (meta.priv.ct !== S.meta.priv.ct) { S.meta = meta; await forgetKey(); showLock('Le coffre a une nouvelle clé. Entre ta nouvelle phrase secrète.'); return true; }
      const before = new Map(S.catalog.items.map((x) => [x.id, x.file]));
      S.meta = meta;
      await loadCatalog();
      const added = S.catalog.items.filter((x) => !before.has(x.id)).length;
      const changed = S.catalog.items.filter((x) => before.has(x.id) && before.get(x.id) !== x.file).length;
      if (!S.current && $('#lib')) showLibrary();
      toast(`Coffre mis à jour${added ? ` · ${added} nouveau${added > 1 ? 'x' : ''}` : ''}${changed ? ` · ${changed} modifié${changed > 1 ? 's' : ''}` : ''}`);
      prefetchAll();
      return true;
    } catch (e) { if (manual) toast('Pas de connexion'); return false; }
    finally { checking = false; }
  }

  /* ---------- service worker ---------- */
  function registerSW() {
    if (!('serviceWorker' in navigator)) return;
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW', e));
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      // Première installation : rien à faire. Mise à jour de l'app : on recharge seulement
      // si l'utilisateur est sur la bibliothèque (jamais au milieu d'un artefact ou d'une saisie).
      if (!hadController || reloaded || S.current || $('#settings') || !$('#lib')) return;
      reloaded = true;
      if (sessionStorage.getItem('swReloaded') !== APP_VERSION) { sessionStorage.setItem('swReloaded', APP_VERSION); location.reload(); }
    });
  }

  window.addEventListener('online', () => { prefetchAll(); });
  document.addEventListener('DOMContentLoaded', boot);
  // Aperçu direct d'un contenu en clair : sert à fabriquer les vignettes pendant une mise à jour,
  // sans coffre ni phrase secrète (tools/thumbs.py).
  async function preview(it, payload, owner) {
    const item = { ...it, file: 'preview:' + it.id };
    if (!S.catalog) S.catalog = { build: '', owner, items: [] };
    S.catalog.items = S.catalog.items.filter((x) => x.id !== item.id).concat([item]);
    S.payloads.set(item.file, payload);
    await openItem(item.id, true);
  }
  window.__MA__ = { S, renderMarkdown, openItem, decryptJson, preview };
})();
