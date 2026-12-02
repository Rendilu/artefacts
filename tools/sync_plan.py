#!/usr/bin/env python3
"""Prépare une mise à jour du coffre à partir de la liste des artefacts de claude.ai.

Entrée : la réponse brute de list_artifacts (claude-artifacts), enregistrée en JSON
({"artifacts": [...]} ou une liste ; plusieurs fichiers si la liste est paginée).
Sortie : data/catalog-src.json (catalogue complet) et data/a-exporter.json (ce qui a changé).

  python3 tools/sync_plan.py data/liste.json --owner-uid u_xxx --owner-name Arziel [--caps data/caps.json]

Un artefact dont la version n'a pas bougé depuis la dernière construction est repris tel quel
(rien à exporter) ; seuls les nouveaux ou modifiés doivent être exportés dans src/ et data/.
"""
import argparse, json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from build import item_key, catalog_fp, PIPELINE

KINDS = {'Docs': 'doc', 'Sheets': 'sheet', 'Design': 'design'}
WHAT = {
    'page': 'list_files + read_file (paths=[…]) → src/<id>/index.html (+ images à côté) ; read_declaration → caps ; '
            'si « db » dans caps : db_list/db_get des chemins utilisés par la page → data/db/<id>.json',
    'design': 'list_files + read_file → src/<id>/Main.dc.html',
    'doc': 'Claude Docs : export en Markdown → data/docs/<id>.md',
    'sheet': 'Claude Docs : lecture des cellules (moteur workbook) → data/sheet-<id8>.json (format dans CLAUDE.md)',
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('lists', nargs='+')
    ap.add_argument('--site', default='docs')
    ap.add_argument('--data', default='data')
    ap.add_argument('--owner-uid', default=None)
    ap.add_argument('--owner-name', default=None)
    ap.add_argument('--caps', default=None, help='JSON {id: [capacités]} pour les pages nouvelles ou modifiées')
    a = ap.parse_args()

    arts = []
    for path in a.lists:
        j = json.load(open(path, encoding='utf-8'))
        arts += j.get('artifacts', []) if isinstance(j, dict) else j
    sync_path = os.path.join(a.site, 'vault', 'sync.json')
    sj = json.load(open(sync_path)) if os.path.exists(sync_path) else {}
    prev = sj.get('items', {})
    caps_over = json.load(open(a.caps)) if a.caps and os.path.exists(a.caps) else {}
    old_cat_path = os.path.join(a.data, 'catalog-src.json')
    old = json.load(open(old_cat_path, encoding='utf-8')) if os.path.exists(old_cat_path) else {}
    owner = dict(old.get('owner') or {})
    if a.owner_uid:
        owner['uid'] = a.owner_uid
    if a.owner_name:
        owner['name'] = a.owner_name
    if not owner.get('uid'):
        sys.exit('Il faut --owner-uid (db_whoami) et --owner-name.')

    items, todo, skipped, seen = [], [], [], set()
    for x in arts:
        sid = x.get('slug') or x.get('id')
        if not sid or sid in seen or x.get('soft_deleted') or x.get('rel', 'mine') != 'mine':
            continue
        seen.add(sid)
        if x.get('made_from_type'):
            kind = KINDS.get(x.get('type_title'))
        else:
            kind = 'page' if 'web page' in str(x.get('kind', 'web page')) else None
        if not kind:
            skipped.append(f"{x.get('title')} ({x.get('type_title') or x.get('kind')})")
            continue
        it = {'id': sid, 'kind': kind, 'title': x.get('title') or 'Sans titre', 'url': x.get('url'),
              'updatedAt': x.get('updated_at') or x.get('updatedAt'), 'version': x.get('version')}
        desc = x.get('description')
        if kind == 'page' and desc and desc.strip() != it['title'].strip():
            it['desc'] = desc
        if x.get('pinned'):
            it['pinned'] = True
        p = prev.get(item_key(sid))
        unchanged = bool(p) and p.get('v') == it['version'] and p.get('p') == PIPELINE
        if sid in caps_over:
            it['caps'] = caps_over[sid]
        elif p and 'caps' in p:
            it['caps'] = p['caps']
        else:
            it['caps'] = []
        items.append(it)
        if not unchanged:
            todo.append({'id': sid, 'kind': kind, 'title': it['title'], 'version': it['version'],
                         'raison': 'nouveau' if not p else 'modifié', 'à faire': WHAT[kind]})

    cat = {'owner': owner, 'items': items}
    os.makedirs(a.data, exist_ok=True)
    json.dump(cat, open(old_cat_path, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    json.dump(todo, open(os.path.join(a.data, 'a-exporter.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    gone = len(prev) - sum(1 for it in items if item_key(it['id']) in prev)
    print(f'{len(items)} artefacts ; {len(items) - len(todo)} inchangés ; {len(todo)} à exporter ; {gone} supprimés depuis la dernière fois')
    for t in todo:
        print(f"  - [{t['raison']}] {t['kind']:6} {t['id']}  {t['title']}")
    if skipped:
        print('Types non pris en charge (ignorés) :', '; '.join(skipped))
    if not todo and not gone and sj.get('fp') == catalog_fp(cat):
        print('RIEN À FAIRE : le coffre publié est déjà à jour.')
    else:
        print('À PUBLIER : exporter ce qui est listé (s\'il y en a), puis construire et publier.')


if __name__ == '__main__':
    main()
