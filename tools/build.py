#!/usr/bin/env python3
"""Construit le site « Mes Artefacts » : app + coffre chiffré.

Chiffrement : chaque fichier du coffre est une boîte ECIES (P-256 + HKDF-SHA256 + AES-256-GCM)
adressée à la clé publique du coffre. La clé privée n'existe que chiffrée par la phrase secrète
(PBKDF2-SHA256), dans meta.json. Construire ou mettre à jour le coffre ne demande donc aucun secret.

Usage :
  python3 tools/build.py --data data --src src --app app --out docs [--thumbs data/thumbs]
  python3 tools/build.py ... --new-keys    # nouvelle clé + nouvelle phrase secrète

Mise à jour incrémentale : vault/sync.json (public) associe une empreinte de chaque artefact à sa
version et à ses fichiers chiffrés. Un artefact dont la version n'a pas changé est repris tel quel,
sans avoir besoin de son contenu en clair.
"""
import argparse, base64, gzip, hashlib, json, os, re, secrets, shutil, sys, unicodedata
from datetime import datetime, timezone
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

MAGIC = b'ART1'
INFO = b'artefacts-v1'
PRIV_AAD = b'artefacts-priv-v1'
ITER = 600_000

WORDS = """abeille abricot acier aigle aiguille album alouette amande ananas ancre anneau arbre ardoise argent atelier
avion avoine bagage baguette balcon baleine ballon bambou banane banjo barque bassin bateau beignet berger biscuit
blason bonbon bougie boussole bouton branche brebis brioche brique brume bureau cabane cacao cactus cadran cahier
caillou calcul camion canard canne canon carafe carnet carotte carton cascade castor cerise chaise chameau champ
chanson chapeau charbon chariot chaton chemin cheval chouette cidre cigale citron clairon clocher cobalt cocotier
colline compas coquille corail corbeau cordage cornet coton coussin couteau crabe crayon cristal croissant cuivre
cygne dauphin delta dentelle diamant domino dragon drapeau dune enclume encre falaise fanfare farine faucon fenouil
feuille ficelle figue flamme flocon fontaine forge fourmi fraise framboise frelon fromage fusain galet gaufre
gazelle gecko girafe givre glacier gland gomme gondole goyave grain grenade grenier griffon grotte guitare hamac
harpe hibou horizon hublot igloo indigo jardin jasmin jonquille kayak koala lagon lampe lanterne lapin laurier
lavande licorne lilas limace lion loutre lune lynx magnolia mangue manteau marmotte marteau melon menthe miel
mimosa miroir moineau montagne mouette mouton muguet muscade navire neige nuage oasis olive ombre orage orange
ortie oursin palmier panda panier papaye papillon parasol pastel patate perle phare piano pigeon piment pinceau
pirogue plume poivre pomme pont prairie puits quartz radeau raisin rameau renard requin rivage robot rocher rubis
ruche sable safran salade sapin saphir sardine satin saumon sauge savane sentier serpent silex sirop soleil sorbet
source souris tambour tamis tango tapis tigre tilleul tipi tomate tonnerre tortue toucan tourbillon tribu tulipe
turquoise vague vallon vanille velours vent verger violon voilier volcan wagon yaourt zinc cannelle colibri
""".split()


def b64(b): return base64.b64encode(b).decode()
def ub64(s): return base64.b64decode(s)


def norm_pass(p):
    p = unicodedata.normalize('NFD', p)
    p = ''.join(c for c in p if not unicodedata.combining(c)).lower()
    return re.sub(r'[^a-z0-9]+', '-', p).strip('-')


def new_passphrase():
    words = sorted(set(WORDS))
    assert len(words) >= 256, len(words)
    return '-'.join(secrets.choice(words) for _ in range(6)) + '-' + f'{secrets.randbelow(100):02d}'


def make_keys(passphrase):
    priv = ec.generate_private_key(ec.SECP256R1())
    pkcs8 = priv.private_bytes(serialization.Encoding.DER, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
    pub = priv.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    salt = secrets.token_bytes(16)
    kek = PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=salt, iterations=ITER).derive(norm_pass(passphrase).encode())
    iv = secrets.token_bytes(12)
    ct = AESGCM(kek).encrypt(iv, pkcs8, PRIV_AAD)
    return {'kdf': {'alg': 'PBKDF2-SHA256', 'iter': ITER, 'salt': b64(salt)}, 'priv': {'iv': b64(iv), 'ct': b64(ct)}, 'pub': b64(pub)}


def load_pub(keys):
    return ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), ub64(keys['pub']))


def seal(plain: bytes, pub) -> bytes:
    eph = ec.generate_private_key(ec.SECP256R1())
    eph_raw = eph.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    shared = eph.exchange(ec.ECDH(), pub)
    key = HKDF(algorithm=hashes.SHA256(), length=32, salt=eph_raw, info=INFO).derive(shared)
    iv = secrets.token_bytes(12)
    ct = AESGCM(key).encrypt(iv, gzip.compress(plain, 9, mtime=0), INFO)
    return MAGIC + eph_raw + iv + ct


def open_box(blob: bytes, pkcs8: bytes) -> bytes:
    """Utilisé par les tests : déchiffre avec la clé privée."""
    priv = serialization.load_der_private_key(pkcs8, None)
    assert blob[:4] == MAGIC
    eph_raw, iv, ct = blob[4:69], blob[69:81], blob[81:]
    eph = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), eph_raw)
    key = HKDF(algorithm=hashes.SHA256(), length=32, salt=eph_raw, info=INFO).derive(priv.exchange(ec.ECDH(), eph))
    return gzip.decompress(AESGCM(key).decrypt(iv, ct, INFO))


def unlock(keys, passphrase) -> bytes:
    kek = PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=ub64(keys['kdf']['salt']), iterations=keys['kdf']['iter']).derive(norm_pass(passphrase).encode())
    return AESGCM(kek).decrypt(ub64(keys['priv']['iv']), ub64(keys['priv']['ct']), PRIV_AAD)


MIME = {'.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml',
        '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.json': 'application/json', '.csv': 'text/csv', '.woff2': 'font/woff2'}


def inline_assets(html: str, folder: str) -> str:
    """Remplace les fichiers voisins (images, sons…) référencés par la page par des URL data:.
    Les sous-dossiers comptent aussi (ex. faces/koi.jpg) ; les chemins les plus longs passent
    en premier, pour qu'un nom court ne remplace pas la fin d'un chemin plus long."""
    rels = [os.path.relpath(os.path.join(root, name), folder).replace(os.sep, '/')
            for root, _dirs, names in os.walk(folder) for name in names]
    for rel in sorted(rels, key=lambda r: (-len(r), r)):
        ext = os.path.splitext(rel)[1].lower()
        if rel == 'index.html' or ext not in MIME:
            continue
        data = open(os.path.join(folder, rel), 'rb').read()
        uri = f'data:{MIME[ext]};base64,{b64(data)}'
        html = re.sub(r'(?:\./)?' + re.escape(rel), lambda m: uri, html)
    return html


def design_page(folder: str, title: str) -> str:
    src = open(os.path.join(folder, 'Main.dc.html'), encoding='utf-8').read()
    props = {}
    m = re.search(r"data-props='([^']*)'", src)
    if m:
        for k, v in json.loads(m.group(1)).items():
            if isinstance(v, dict) and 'default' in v:
                props[k] = v['default']
    body = re.search(r'<x-dc>(.*)</x-dc>', src, re.S).group(1)
    helmet = ''
    hm = re.search(r'<helmet>(.*?)</helmet>', body, re.S)
    if hm:
        helmet = hm.group(1)
        body = body.replace(hm.group(0), '')
    for k, v in props.items():
        body = body.replace('{{' + k + '}}', str(v))
        helmet = helmet.replace('{{' + k + '}}', str(v))
    w = json.loads(m.group(1)).get('$preview', {}).get('width', 600) if m else 600
    return f'''<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>{helmet}
<style>html,body{{margin:0;background:#dfe3dc}}#wrap{{overflow:hidden}}#board{{width:{w}px;transform-origin:0 0}}</style></head>
<body><div id="wrap"><div id="board">{body.strip()}</div></div>
<script>function fit(){{var b=document.getElementById('board'),w=document.getElementById('wrap'),s=Math.min(1,window.innerWidth/{w});
b.style.transform='scale('+s+')';w.style.height=Math.ceil(b.offsetHeight*s)+'px';}}addEventListener('resize',fit);fit();
if(document.fonts)document.fonts.ready.then(fit);</script></body></html>'''


def page_text(html: str) -> str:
    t = re.sub(r'<(script|style)[^>]*>.*?</\1>', ' ', html, flags=re.S | re.I)
    t = re.sub(r'<[^>]+>', ' ', t)
    return re.sub(r'\s+', ' ', t)[:4000]


def make_payload(it, data_dir='data', src_dir='src'):
    """Contenu en clair d'un artefact, tel que l'app le reçoit après déchiffrement."""
    iid, kind = it['id'], it['kind']
    folder = os.path.join(src_dir, iid)
    if kind == 'page':
        html = inline_assets(open(os.path.join(folder, 'index.html'), encoding='utf-8').read(), folder)
        payload = {'kind': 'page', 'html': html, 'text': page_text(html)}
        dbf = os.path.join(data_dir, 'db', iid + '.json')
        if os.path.exists(dbf):
            seed = json.load(open(dbf, encoding='utf-8'))
            metas = seed.get('meta', {})
            payload['db'] = {path: {'data': d, 'version': metas.get(path, {}).get('version', 1), 'updatedAt': metas.get(path, {}).get('updatedAt')}
                             for path, d in seed['docs'].items()}
        return payload
    if kind == 'design':
        html = design_page(folder, it['title'])
        return {'kind': 'page', 'html': html, 'text': page_text(html)}
    if kind == 'doc':
        return {'kind': 'doc', 'md': open(os.path.join(data_dir, 'docs', iid + '.md'), encoding='utf-8').read()}
    if kind == 'sheet':
        return {'kind': 'sheet', 'sheet': json.load(open(os.path.join(data_dir, f'sheet-{iid[:8]}.json'), encoding='utf-8'))}
    raise SystemExit('type inconnu : ' + kind)


PIPELINE = 1  # à augmenter quand la transformation des contenus change : force un nouveau chiffrement


def catalog_fp(cat_src):
    """Empreinte du catalogue en clair (titres, versions…) : permet de savoir s'il y a du nouveau sans rien révéler."""
    raw = json.dumps({'owner': cat_src.get('owner'), 'items': cat_src.get('items')}, sort_keys=True, ensure_ascii=False)
    return hashlib.sha256(raw.encode()).hexdigest()[:24]


def item_key(iid):
    """Identifiant public d'un artefact dans sync.json (empreinte : ne révèle rien)."""
    return hashlib.sha256(('artefacts:' + iid).encode()).hexdigest()[:20]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--data', default='data')
    ap.add_argument('--src', default='src')
    ap.add_argument('--app', default='app')
    ap.add_argument('--out', default='docs')
    ap.add_argument('--thumbs', default=None)
    ap.add_argument('--new-keys', action='store_true', help='nouvelle clé + nouvelle phrase secrète (tout est rechiffré)')
    ap.add_argument('--force', action='store_true', help='rechiffrer tous les contenus même inchangés')
    ap.add_argument('--secret-out', default='/home/claude/secret/PHRASE-SECRETE.txt')
    a = ap.parse_args()

    out, vault = a.out, os.path.join(a.out, 'vault')
    os.makedirs(vault, exist_ok=True)
    meta_path, sync_path = os.path.join(vault, 'meta.json'), os.path.join(vault, 'sync.json')

    # Clés : on garde celles du coffre publié (meta.json ne contient que la clé publique
    # et la clé privée chiffrée par la phrase secrète). Nouvelle clé seulement si demandé.
    passphrase, keys = None, None
    if not a.new_keys and os.path.exists(meta_path):
        m = json.load(open(meta_path))
        keys = {'kdf': m['kdf'], 'priv': m['priv'], 'pub': m['pub']}
    if keys is None:
        passphrase = new_passphrase()
        keys = make_keys(passphrase)
        os.makedirs(os.path.dirname(a.secret_out), exist_ok=True)
        with open(a.secret_out, 'w') as f:
            f.write(passphrase + '\n')
        os.chmod(a.secret_out, 0o600)
        print('Nouvelle clé : phrase secrète écrite dans', a.secret_out)
    pub = load_pub(keys)

    prev = {}
    if os.path.exists(sync_path):
        sj = json.load(open(sync_path))
        if sj.get('pub') == keys['pub']:
            prev = sj.get('items', {})

    cat_src = json.load(open(os.path.join(a.data, 'catalog-src.json'), encoding='utf-8'))
    used = set()

    def write_box(raw: bytes) -> str:
        name = secrets.token_hex(10) + '.bin'
        open(os.path.join(vault, name), 'wb').write(seal(raw, pub))
        used.add(name)
        return 'vault/' + name

    def still_there(rel):
        return rel and os.path.exists(os.path.join(out, rel))

    items, sync_items = [], {}
    n_new = n_reused = n_thumbs = 0
    for it in cat_src['items']:
        iid, kind = it['id'], it['kind']
        k = item_key(iid)
        p = prev.get(k)
        reuse = bool(p) and not a.force and p.get('v') == it['version'] and p.get('p') == PIPELINE and still_there(p.get('file'))
        entry = {f: it[f] for f in ('id', 'kind', 'title', 'url', 'updatedAt', 'version', 'caps') if f in it}
        if it.get('desc'):
            entry['desc'] = it['desc']
        if it.get('pinned'):
            entry['pinned'] = True
        if reuse:
            entry['file'], entry['size'] = p['file'], p['size']
            used.add(p['file'].split('/')[-1])
            n_reused += 1
        else:
            payload = make_payload(it, a.data, a.src)
            raw = json.dumps(payload, ensure_ascii=False, separators=(',', ':')).encode()
            entry['file'], entry['size'] = write_box(raw), len(raw)
            n_new += 1
        # vignette : nouvelle si fournie pour un contenu nouveau/modifié (ou s'il n'en avait pas)
        tp = os.path.join(a.thumbs, iid + '.jpg') if a.thumbs else None
        if reuse and still_there(p.get('thumb')) and not a.force:
            entry['thumb'] = p['thumb']
            used.add(p['thumb'].split('/')[-1])
        elif tp and os.path.exists(tp):
            entry['thumb'] = write_box(open(tp, 'rb').read())
            n_thumbs += 1
        items.append(entry)
        sync_items[k] = {'v': it['version'], 'p': PIPELINE, 'file': entry['file'], 'size': entry['size'], 'kind': kind, 'caps': it.get('caps', [])}
        if entry.get('thumb'):
            sync_items[k]['thumb'] = entry['thumb']

    build = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    catalog = {'build': build, 'owner': cat_src['owner'], 'items': items}
    cat_file = write_box(json.dumps(catalog, ensure_ascii=False, separators=(',', ':')).encode())
    meta = {'v': 1, 'build': build, 'kdf': keys['kdf'], 'priv': keys['priv'], 'pub': keys['pub'], 'catalog': cat_file, 'count': len(items)}
    json.dump(meta, open(meta_path, 'w'), separators=(',', ':'))
    json.dump({'pub': keys['pub'], 'build': build, 'fp': catalog_fp(cat_src), 'items': sync_items}, open(sync_path, 'w'), separators=(',', ':'), sort_keys=True)
    removed = 0
    for f in os.listdir(vault):
        if f.endswith('.bin') and f not in used:
            os.remove(os.path.join(vault, f))
            removed += 1

    # application
    app_files = ['index.html', 'app.js', 'app.css', 'runtime.js', 'sw.js', 'manifest.webmanifest']
    h = hashlib.sha256()
    for f in app_files:
        h.update(open(os.path.join(a.app, f), 'rb').read())
    version = '1.0.' + h.hexdigest()[:8]
    for f in app_files:
        s = open(os.path.join(a.app, f), encoding='utf-8').read().replace('__APP_VERSION__', version)
        open(os.path.join(out, f), 'w', encoding='utf-8').write(s)
    if os.path.isdir(os.path.join(a.app, 'icons')):
        shutil.copytree(os.path.join(a.app, 'icons'), os.path.join(out, 'icons'), dirs_exist_ok=True)
    open(os.path.join(out, '.nojekyll'), 'w').write('')
    open(os.path.join(out, 'robots.txt'), 'w').write('User-agent: *\nDisallow: /\n')
    size = sum(os.path.getsize(os.path.join(vault, f)) for f in os.listdir(vault))
    print(f'OK : {len(items)} artefacts ({n_new} chiffrés, {n_reused} repris, {n_thumbs} vignettes, {removed} anciens fichiers supprimés) ; '
          f'coffre {size // 1024} Ko ; app {version} ; build {build}')
    if passphrase:
        print('PHRASE:', passphrase)


if __name__ == '__main__':
    main()
