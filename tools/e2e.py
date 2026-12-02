#!/usr/bin/env python3
"""Test de bout en bout dans Chrome sans écran, format iPhone (390×844).

Ouvre l'app servie en local, la déverrouille, ouvre chaque artefact, vérifie la base de données,
le stockage, les téléchargements, l'IA (API simulée), la mise à jour du coffre et le hors-ligne.
Produit au passage les vignettes (--thumbs DIR) et des captures (--shots DIR).

  python3 tools/e2e.py --url http://127.0.0.1:8765/ --shots test-out --thumbs data/thumbs [--rebuild "cmd"]
"""
import argparse, io, json, os, re, subprocess, sys, time
from playwright.sync_api import sync_playwright
from PIL import Image

ap = argparse.ArgumentParser()
ap.add_argument('--url', default='http://127.0.0.1:8765/')
ap.add_argument('--shots', default='test-out')
ap.add_argument('--thumbs', default=None)
ap.add_argument('--rebuild', default=None, help='commande qui reconstruit le coffre (avec vignettes) au milieu du test')
ap.add_argument('--only', default=None, help='ne tester que les artefacts dont le titre contient ce texte')
a = ap.parse_args()
PASS = os.environ.get('ARTEFACTS_PASS') or open('/home/claude/secret/PHRASE-SECRETE.txt').read().strip()
os.makedirs(a.shots, exist_ok=True)
if a.thumbs:
    os.makedirs(a.thumbs, exist_ok=True)
UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1'
IGNORE = re.compile(r'fonts\.(googleapis|gstatic)\.com|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_TUNNEL|ERR_PROXY|net::ERR_FAILED|Failed to load resource|favicon')
results, problems = [], []


def ok(cond, label):
    results.append(('OK ' if cond else 'KO ') + label)
    if not cond:
        problems.append(label)
    print(('  ✓ ' if cond else '  ✗ ') + label, flush=True)


def slug(t):
    return re.sub(r'[^a-z0-9]+', '-', t.lower())[:40].strip('-')


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='/usr/bin/google-chrome', headless=True,
                                args=['--no-sandbox', '--disable-gpu', '--lang=fr-FR'])
    ctx = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True,
                              user_agent=UA, locale='fr-FR', timezone_id='Europe/Paris', color_scheme='light',
                              accept_downloads=True)
    page = ctx.new_page()
    logs = []
    page.on('console', lambda m: logs.append((m.type, m.text)))
    page.on('pageerror', lambda e: logs.append(('pageerror', str(e))))

    def errors_since(n):
        return [f'{t}: {x[:300]}' for t, x in logs[n:] if t in ('error', 'pageerror') and not IGNORE.search(x)]

    def frame():
        for f in page.frames:
            if f.parent_frame == page.main_frame:
                return f
        return None

    def shot(name, **kw):
        page.screenshot(path=os.path.join(a.shots, name + '.png'), **kw)

    # 1. déverrouillage
    print('Déverrouillage', flush=True)
    page.goto(a.url)
    page.wait_for_selector('#pass', timeout=20000)
    shot('01-verrou')
    page.fill('#pass', 'mauvaise phrase secrete')
    page.click('#unlockBtn')
    page.wait_for_function("document.querySelector('#lockErr') && document.querySelector('#lockErr').textContent.length > 0", timeout=30000)
    ok('incorrecte' in page.inner_text('#lockErr'), 'phrase fausse refusée : ' + page.inner_text('#lockErr'))
    page.fill('#pass', '  ' + PASS.upper().replace('-', ' ') + ' ')  # tolérance : majuscules, espaces
    t0 = time.time()
    page.click('#unlockBtn')
    page.wait_for_selector('#grid .card', timeout=30000)
    ok(True, f'coffre ouvert en {time.time() - t0:.1f} s (phrase en majuscules avec espaces)')
    cards = page.locator('#grid .card').count()
    catalog = page.evaluate("window.__MA__.S.catalog.items.map(i => ({id: i.id, kind: i.kind, title: i.title, caps: i.caps || []}))")
    ok(cards == len(catalog), f'{cards} cartes affichées sur {len(catalog)} artefacts')
    shot('02-bibliotheque')

    # 2. chaque artefact
    print('Ouverture de chaque artefact', flush=True)
    for it in catalog:
        if a.only and a.only.lower() not in it['title'].lower():
            continue
        n = len(logs)
        page.evaluate("id => window.__MA__.openItem(id)", it['id'])
        page.wait_for_selector('#viewer', timeout=5000)
        if it['kind'] in ('page', 'design'):
            page.wait_for_selector('#vbody iframe.frame', timeout=15000)
            page.wait_for_function("() => { const f = document.querySelector('#vbody iframe.frame'); return f && f.contentDocument === null; }", timeout=5000)
            time.sleep(2.8 if it['kind'] == 'page' else 1.5)
            fr = frame()
            info = fr.evaluate("() => ({title: document.title, h: document.body ? document.body.scrollHeight : 0, txt: (document.body ? document.body.innerText : '').trim().length, claude: typeof window.claude})") if fr else None
            good = bool(info) and info['claude'] == 'object' and (info['txt'] > 0 or info['h'] > 300)
        elif it['kind'] == 'doc':
            page.wait_for_selector('#vbody .doc', timeout=10000)
            time.sleep(0.3)
            info = {'txt': len(page.inner_text('#vbody .doc'))}
            good = info['txt'] > 200
        else:
            page.wait_for_selector('#vbody .sheet .row', timeout=10000)
            time.sleep(0.3)
            info = {'rows': page.locator('#vbody .row').count()}
            good = info['rows'] > 100
        errs = errors_since(n)
        shot(f"it-{slug(it['title'])}")
        if a.thumbs:
            box = page.locator('#vbody').bounding_box()
            png = page.screenshot(clip={'x': 0, 'y': box['y'], 'width': 390, 'height': 292.5})
            im = Image.open(io.BytesIO(png)).convert('RGB').resize((480, 360), Image.LANCZOS)
            im.save(os.path.join(a.thumbs, it['id'] + '.jpg'), quality=72, optimize=True, progressive=True)
        ok(good and not errs, f"{it['kind']:6} {it['title'][:50]} {json.dumps(info, ensure_ascii=False)[:90]}" + (f' ERREURS {errs}' if errs else ''))
        page.click('#vBack')
        page.wait_for_selector('#viewer', state='detached', timeout=5000)

    # 3. base de données + stockage local persistants
    print('Sauvegardes (db + localStorage)', flush=True)
    bassin = next(i for i in catalog if i['title'].startswith('Bassin'))
    page.evaluate("id => window.__MA__.openItem(id)", bassin['id'])
    page.wait_for_selector('#vbody iframe.frame')
    time.sleep(1.5)
    fr = frame()
    seed = fr.evaluate("""async () => {
        const db = await window.claude.use('db'); const user = await window.claude.use('user');
        const uid = await user.id();
        const s = await db.doc('data/users/' + uid + '/bassin').get();
        await db.doc('data/users/' + uid + '/e2e').set({n: 42, t: 'été'});
        await db.doc('data/users/' + uid + '/e2e').update({extra: {a: 1}});
        localStorage.setItem('e2e', 'ok'); localStorage.essai = 'proxy';
        return {uid, exists: s.exists, keys: Object.keys(s.data() || {}).length, ls: localStorage.getItem('e2e'), len: localStorage.length};
    }""")
    ok(seed['exists'] and seed['keys'] > 3, f"sauvegarde du jeu reprise de claude.ai ({seed['keys']} clés, uid {seed['uid']})")
    page.click('#vBack')
    page.wait_for_selector('#viewer', state='detached')
    time.sleep(0.6)
    page.evaluate("id => window.__MA__.openItem(id)", bassin['id'])
    page.wait_for_selector('#vbody iframe.frame')
    time.sleep(1.2)
    back = frame().evaluate("""async () => {
        const db = await window.claude.use('db'); const user = await window.claude.use('user'); const uid = await user.id();
        const d = await db.doc('data/users/' + uid + '/e2e').get();
        const q = await db.collection('data/users/' + uid).get();
        return {d: d.data(), n: q.size, ls: localStorage.getItem('e2e'), proxy: localStorage.essai};
    }""")
    ok(back['d'] == {'n': 42, 't': 'été', 'extra': {'a': 1}} and back['ls'] == 'ok' and back['proxy'] == 'proxy',
       f"données retrouvées après fermeture : {json.dumps(back, ensure_ascii=False)}")
    page.click('#vBack')
    page.wait_for_selector('#viewer', state='detached')

    # 4. téléchargement (Radar Soudure)
    print('Téléchargement', flush=True)
    radar = next(i for i in catalog if i['title'] == 'Radar Soudure')
    page.evaluate("id => window.__MA__.openItem(id)", radar['id'])
    page.wait_for_selector('#vbody iframe.frame')
    time.sleep(1.5)
    frame().evaluate("""() => { window.__dl = window.claude.use('downloads').then(d => d.save({filename: 'radar.csv', data: 'nom;ville\\nAcme;Mâcon'}))
        .then(r => 'ok:' + JSON.stringify(r), e => 'err:' + (e && e.code)); }""")
    page.wait_for_selector('.msheet', timeout=5000)
    time.sleep(0.4)
    shot('05-telechargement')
    ok('radar.csv' in page.inner_text('.msheet'), 'feuille « Fichier prêt » affichée')
    with page.expect_download(timeout=8000) as dl:
        page.click('.msheet .btn.primary')
    path = dl.value.path()
    content = open(path, encoding='utf-8').read() if path else ''
    ok(dl.value.suggested_filename == 'radar.csv' and 'Mâcon' in content, f'fichier reçu : {dl.value.suggested_filename} ({len(content)} car.)')
    time.sleep(0.3)
    ok(frame().evaluate('() => window.__dl') == 'ok:{"status":"saved"}', 'l\'artefact est informé que le fichier est enregistré')
    # copie dans le presse-papiers depuis l'artefact
    clip = frame().evaluate("() => navigator.clipboard.writeText('copie e2e').then(() => 'ok', e => 'err:' + (e && (e.code || e.name)))")
    ok(clip == 'ok', f'presse-papiers depuis un artefact : {clip}')
    page.click('#vBack')
    page.wait_for_selector('#viewer', state='detached')

    # 5. IA avec une clé (API Anthropic simulée)
    print('IA (API simulée)', flush=True)
    seen = {}

    def fake_api(route):
        req = route.request
        cors = {'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, OPTIONS'}
        if req.method == 'OPTIONS':
            route.fulfill(status=204, headers=cors)
            return
        body = json.loads(req.post_data or '{}')
        seen.update({'headers': {k: v for k, v in req.headers.items() if k.startswith(('x-api', 'anthropic'))}, 'model': body.get('model'),
                     'stream': body.get('stream'), 'n': seen.get('n', 0) + 1, 'system': body.get('system', '')[:60]})
        chunks = ['{"lieu": "le pont', ' du Carpathia", "ok": true}'] if 'JSON' in body.get('system', '') else ['Bonjour ', 'depuis ', 'Claude.']
        ev = [('message_start', {'type': 'message_start', 'message': {'id': 'msg_test', 'type': 'message', 'role': 'assistant', 'content': [], 'model': body.get('model')}}),
              ('content_block_start', {'type': 'content_block_start', 'index': 0, 'content_block': {'type': 'text', 'text': ''}})]
        ev += [('content_block_delta', {'type': 'content_block_delta', 'index': 0, 'delta': {'type': 'text_delta', 'text': c}}) for c in chunks]
        ev += [('content_block_stop', {'type': 'content_block_stop', 'index': 0}),
               ('message_delta', {'type': 'message_delta', 'delta': {'stop_reason': 'end_turn'}, 'usage': {'output_tokens': 9}}),
               ('message_stop', {'type': 'message_stop'})]
        sse = ''.join(f'event: {e}\ndata: {json.dumps(d)}\n\n' for e, d in ev)
        route.fulfill(status=200, headers={**cors, 'content-type': 'text/event-stream'}, body=sse)

    page.route('https://api.anthropic.com/**', fake_api)
    page.click('#openSettings')
    page.wait_for_selector('#settings #sKey')
    page.fill('#sKey', 'sk-ant-test-cle-factice')
    page.dispatch_event('#sKey', 'change')
    page.click('#sTest')
    page.wait_for_function("document.querySelector('#toast') && /marche/.test(document.querySelector('#toast').textContent)", timeout=8000)
    ok(True, 'bouton « Tester la clé » : ' + page.inner_text('#toast'))
    time.sleep(0.3)
    shot('06-reglages')
    page.click('#sBack')
    time.sleep(0.4)
    carp = next(i for i in catalog if i['title'] == 'Carpathia')
    page.evaluate("id => window.__MA__.openItem(id)", carp['id'])
    page.wait_for_selector('#vbody iframe.frame')
    time.sleep(1.5)
    res = frame().evaluate("""async () => {
        const s = await window.claude.use('sample');
        if (!s) return {err: 'sample null'};
        let deltas = 0;
        const t = await s('Dis bonjour', {onText: () => deltas++, modelTier: 'quick'});
        const j = await s.json('Réponds en JSON', {modelTier: 'complex', cache: false});
        const ac = new AbortController(); ac.abort();
        const c = await s('x', {signal: ac.signal}).then(() => 'pas annulé', e => e.code);
        const bad = await s([{role: 'assistant', content: 'x'}]).then(() => 'accepté', e => e.code);
        return {text: t.text, deltas, json: j, cancelled: c, bad};
    }""")
    ok(res.get('text') == 'Bonjour depuis Claude.' and res.get('deltas') == 3, f"texte en flux : {res.get('text')!r}, {res.get('deltas')} morceaux")
    ok(res.get('json') == {'lieu': 'le pont du Carpathia', 'ok': True}, f"sample.json : {res.get('json')}")
    ok(res.get('cancelled') == 'cancelled' and res.get('bad') == 'invalid_request', f"annulation et entrée invalide : {res.get('cancelled')}, {res.get('bad')}")
    h = seen.get('headers', {})
    ok(h.get('x-api-key') == 'sk-ant-test-cle-factice' and h.get('anthropic-dangerous-direct-browser-access') == 'true' and h.get('anthropic-version') == '2023-06-01',
       'en-têtes de l\'API corrects')
    ok(seen.get('stream') is True and seen.get('model') == 'claude-opus-5-5', f"modèle pour modelTier complex : {seen.get('model')}, flux {seen.get('stream')}")
    page.click('#vBack')
    page.wait_for_selector('#viewer', state='detached')
    # sans clé, l'IA est désactivée proprement
    page.evaluate("() => { window.__MA__.S.settings.apiKey = ''; }")
    page.evaluate("id => window.__MA__.openItem(id)", carp['id'])
    page.wait_for_selector('#vbody iframe.frame')
    time.sleep(1.0)
    ok(frame().evaluate("async () => (await window.claude.use('sample')) === null"), 'sans clé : use("sample") renvoie null (mode réduit)')
    page.click('#vBack')
    page.wait_for_selector('#viewer', state='detached')

    # 6. favoris, recherche, filtres
    print('Bibliothèque', flush=True)
    page.fill('#q', 'tarot')
    time.sleep(0.2)
    titles = page.locator('#grid .card h2').all_inner_texts()
    ok(any('tarot' in t.lower() for t in titles), f"recherche « tarot » : {titles}")
    page.fill('#q', 'Mâcon')  # mot présent seulement dans le contenu (index plein texte)
    time.sleep(0.2)
    page.fill('#q', '')
    page.click('.chip[data-f="doc"]')
    ok(page.locator('#grid .card').count() == sum(1 for i in catalog if i['kind'] == 'doc'), 'filtre Docs')
    page.click('.chip[data-f="all"]')
    page.locator('#grid .card .fav').nth(3).click()
    ok(page.evaluate('window.__MA__.S.favs.size') >= 2, 'favori ajouté')
    page.wait_for_function("window.__MA__.S.offline >= window.__MA__.S.offlineTotal && window.__MA__.S.offlineTotal > 0", timeout=60000)
    ok(True, 'tout est préchargé pour le hors-ligne : ' + page.inner_text('#offlineInfo'))

    # 7. mise à jour du coffre (nouvelle construction avec vignettes)
    if a.rebuild:
        print('Mise à jour du coffre', flush=True)
        out = subprocess.run(a.rebuild, shell=True, capture_output=True, text=True)
        print('   ', out.stdout.strip()[-300:], out.stderr.strip()[-500:])
        page.click('#openSettings')
        page.wait_for_selector('#settings #sUpdate')
        page.click('#sUpdate')
        page.wait_for_function("document.querySelector('#toast') && /mis à jour/.test(document.querySelector('#toast').textContent)", timeout=15000)
        ok(True, 'mise à jour détectée : ' + page.inner_text('#toast'))
        page.click('#sBack')
        time.sleep(0.5)
        page.evaluate("document.querySelector('#lib').scrollTop = 0")
        page.wait_for_function("document.querySelectorAll('#grid .thumb.has').length >= 6", timeout=20000)
        time.sleep(1.0)
        ok(True, f"vignettes affichées : {page.locator('#grid .thumb.has').count()} visibles")
        shot('03-bibliotheque-vignettes')
        page.wait_for_function("window.__MA__.S.offline >= window.__MA__.S.offlineTotal", timeout=60000)

    # 8. hors-ligne : relancer l'app sans réseau
    print('Hors-ligne', flush=True)
    page.wait_for_function("navigator.serviceWorker && navigator.serviceWorker.controller !== null", timeout=15000)
    ctx.set_offline(True)
    n = len(logs)
    page.reload()
    page.wait_for_selector('#grid .card', timeout=20000)
    ok(True, 'l\'app se lance sans réseau et reste déverrouillée')
    doc = next(i for i in catalog if i['title'].startswith('Mon carnet de tarot'))
    page.evaluate("id => window.__MA__.openItem(id)", doc['id'])
    page.wait_for_selector('#vbody .doc', timeout=10000)
    ok(len(page.inner_text('#vbody .doc')) > 1000, 'un doc s\'ouvre hors-ligne')
    shot('04-doc')
    page.click('#vBack')
    page.wait_for_selector('#viewer', state='detached')
    koi = next(i for i in catalog if i['title'].startswith('Ko'))
    page.evaluate("id => window.__MA__.openItem(id)", koi['id'])
    page.wait_for_selector('#vbody iframe.frame', timeout=10000)
    time.sleep(2)
    ok(frame() is not None and frame().evaluate("() => document.body.innerText.length + document.images.length") > 0, 'un jeu s\'ouvre hors-ligne')
    ok(not errors_since(n), 'aucune erreur hors-ligne ' + str(errors_since(n))[:300])
    page.click('#vBack')
    ctx.set_offline(False)

    # 9. thème sombre + verrouillage
    page.emulate_media(color_scheme='dark')
    time.sleep(0.3)
    shot('07-sombre')
    page.emulate_media(color_scheme='light')
    page.click('#openSettings')
    page.click('#sLock')
    page.click('.msheet .btn.danger')
    page.wait_for_selector('#pass', timeout=5000)
    ok(True, 'verrouillage : retour à l\'écran de la phrase secrète')
    browser.close()

print('\n' + ('TOUT EST BON' if not problems else f'{len(problems)} PROBLÈME(S) :\n  - ' + '\n  - '.join(problems)))
sys.exit(1 if problems else 0)
