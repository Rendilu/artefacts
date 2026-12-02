#!/usr/bin/env python3
"""Fabrique les vignettes (480×360, JPEG) des artefacts dont le contenu en clair est présent.

Pas besoin de la phrase secrète : l'app est ouverte verrouillée et affiche directement un aperçu
du contenu en clair (window.__MA__.preview), exactement comme sur l'iPhone.

  python3 tools/thumbs.py [--ids id1,id2] [--data data] [--src src] [--site docs] [--out data/thumbs]
"""
import argparse, functools, http.server, io, json, os, sys, threading, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build
from PIL import Image
from playwright.sync_api import sync_playwright

ap = argparse.ArgumentParser()
ap.add_argument('--ids', default='', help='identifiants séparés par des virgules (défaut : tous ceux dont le contenu est présent)')
ap.add_argument('--data', default='data')
ap.add_argument('--src', default='src')
ap.add_argument('--site', default='docs')
ap.add_argument('--out', default='data/thumbs')
ap.add_argument('--port', type=int, default=8799)
a = ap.parse_args()
os.makedirs(a.out, exist_ok=True)
cat = json.load(open(os.path.join(a.data, 'catalog-src.json'), encoding='utf-8'))
wanted = set(x for x in a.ids.split(',') if x)

jobs = []
for it in cat['items']:
    if wanted and it['id'] not in wanted:
        continue
    try:
        jobs.append((it, build.make_payload(it, a.data, a.src)))
    except (FileNotFoundError, SystemExit) as e:
        if wanted:
            print('contenu absent pour', it['id'], it['title'], '→', e)
print(len(jobs), 'vignette(s) à faire')

class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


handler = functools.partial(Quiet, directory=a.site)
srv = http.server.ThreadingHTTPServer(('127.0.0.1', a.port), handler)
threading.Thread(target=srv.serve_forever, daemon=True).start()

with sync_playwright() as p:
    chrome = '/usr/bin/google-chrome'
    browser = p.chromium.launch(executable_path=chrome if os.path.exists(chrome) else None, headless=True, args=['--no-sandbox'])
    ctx = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True,
                              locale='fr-FR', color_scheme='light', service_workers='block')
    page = ctx.new_page()
    page.goto(f'http://127.0.0.1:{a.port}/')
    page.wait_for_selector('#pass, #grid', timeout=20000)
    for it, payload in jobs:
        page.evaluate("([it, p, o]) => window.__MA__.preview(it, p, o)", [it, payload, cat['owner']])
        if payload['kind'] == 'page':
            page.wait_for_selector('#vbody iframe.frame', timeout=15000)
            time.sleep(2.8)
        else:
            page.wait_for_selector('#vbody .doc, #vbody .sheet', timeout=10000)
            time.sleep(0.4)
        box = page.locator('#vbody').bounding_box()
        png = page.screenshot(clip={'x': 0, 'y': box['y'], 'width': 390, 'height': 292.5})
        im = Image.open(io.BytesIO(png)).convert('RGB').resize((480, 360), Image.LANCZOS)
        im.save(os.path.join(a.out, it['id'] + '.jpg'), quality=72, optimize=True, progressive=True)
        print('  ✓', it['title'][:60])
        page.click('#vBack')
        page.wait_for_selector('#viewer', state='detached', timeout=5000)
    browser.close()
srv.shutdown()
