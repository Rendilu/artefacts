# Mes Artefacts : consignes pour Claude

Ce dépôt publie sur GitHub Pages (dossier `docs/`) une app iPhone qui affiche les artefacts claude.ai
de son propriétaire. Tout le contenu y est **chiffré** : le dépôt est public, il ne contient que l'app
et des fichiers illisibles sans la phrase secrète.

## Règles absolues

- Ne jamais commiter `data/`, `src/`, `test-out/`, des captures d'écran ni la phrase secrète
  (ils sont dans `.gitignore`). Lancer `git status` avant chaque commit et vérifier qu'aucun fichier
  en clair n'est ajouté : seuls `app/`, `tools/`, `docs/` et les fichiers de la racine sont publics.
- La phrase secrète n'est pas dans le dépôt et **n'est pas nécessaire** pour mettre à jour : chaque
  fichier est chiffré pour la clé publique du coffre (`docs/vault/meta.json`).
- Ne jamais lancer `build.py --new-keys` sans demande explicite : cela change la phrase secrète
  (elle s'affiche une seule fois, à transmettre à l'utilisateur) et oblige à tout re-saisir sur l'iPhone.

## Mettre à jour le coffre (« mets à jour mon app d'artefacts »)

Seuls les artefacts nouveaux ou modifiés sont à exporter ; les autres sont repris tels quels grâce à
`docs/vault/sync.json` (empreintes et versions, rien de lisible).

1. `list_artifacts` (connecteur claude-artifacts, `limit` 500) : enregistrer la réponse JSON brute dans
   `data/liste.json` (si la réponse a été enregistrée dans un fichier par l'outil, la copier).
2. `db_whoami` : identifiant (`u_…`) et nom de l'utilisateur.
3. `python3 tools/sync_plan.py data/liste.json --owner-uid <uid> --owner-name <nom>`
   → écrit `data/catalog-src.json` et `data/a-exporter.json` (la liste à exporter).
   S'il affiche « RIEN À FAIRE », s'arrêter là : rien à construire ni à publier.
4. Exporter chaque artefact de `data/a-exporter.json` :
   - **page** : `list_files`, puis `read_file` avec `paths` (tous les fichiers) ; copier `index.html`
     dans `src/<slug>/index.html` et les autres fichiers (images…) à côté, sous le même chemin
     (sous-dossiers compris, ex. `src/<slug>/faces/koi.jpg` : `build.py` les intègre aussi).
     `read_declaration` → noter ses capacités dans `data/caps.json`, au format
     `{"<slug>": ["db", "sample", "downloads", "user"]}` (noms courts).
     Si la page utilise une base (`db`) : repérer dans son code les chemins utilisés
     (`db.doc('…')`, `db.collection('…')`, souvent `data/users/<uid>/<nom>`), les lire avec `db_list` /
     `db_get`, et écrire `data/db/<slug>.json` :
     `{"uid": "<uid>", "docs": {"<chemin complet>": {…données…}}, "meta": {"<chemin complet>": {"version": 3, "updatedAt": "…"}}}`.
   - **design** : `list_files` + `read_file` → `src/<slug>/Main.dc.html`.
   - **doc** : connecteur Claude Docs, export en Markdown → `data/docs/<slug>.md`
     (décoder `bytes_b64` avec Python ; vérifier que le texte est complet).
   - **sheet** : connecteur Claude Docs, lecture des cellules → `data/sheet-<8 premiers caractères du slug>.json` :
     `{"title": "…", "tabs": [{"name": "Onglet", "kind": "table", "intro": ["titre", "phrase…"], "header": ["Col A", …], "rows": [["…", …], …]}]}`.
     Un onglet de synthèse peut aussi être
     `{"name", "kind": "summary", "title", "subtitle", "tables": [{"title", "header", "rows"}], "advice_title", "advice": ["markdown"], "sources_title", "sources": ["markdown"]}`.
     Une colonne dont l'en-tête contient « ⭐ » devient des favoris ; « Visa ? », « Sécurité »,
     « Région » ont un affichage dédié ; tout le reste s'affiche en fiches.
5. Relancer `sync_plan.py` avec `--caps data/caps.json` pour enregistrer les capacités.
6. `python3 tools/thumbs.py --ids <slugs exportés, séparés par des virgules>` : vignettes (sans phrase secrète).
   S'il échoue (navigateur absent…), continuer sans : l'app affiche alors une icône à la place.
7. `python3 tools/build.py --thumbs data/thumbs` : met `docs/` à jour.
8. `git add -A docs && git commit -m "Coffre : …"` (le dépôt est public : des nombres dans le message,
   jamais de titres) puis `tools/publish.sh` (pousse `main` et la branche
   `gh-pages` servie par GitHub Pages). L'app de l'iPhone le voit seule (au lancement, ou Réglages →
   Chercher une mise à jour).

Types pas encore affichés : Slides, Whiteboard, Tasks, Motion, Data (ignorés par `sync_plan.py`).

### Sans le connecteur claude-artifacts (cas des tâches planifiées)

Les tâches planifiées n'ont ni `list_artifacts` ni `db_whoami` : mêmes étapes, avec l'outil Artifact,
ArtifactData et Claude Docs à la place.

- **Étape 1** : `Artifact` `action: "list"`, `limit: 200` (`page_token` s'il y en a plus) donne le titre,
  le lien court `claude.ai/artifact/<id>`, le type, la date « updated » et l'épinglage. Puis, pour chaque
  artefact, `Artifact` `action: "read"` avec `paths` d'un petit fichier : `["index.html"]` (page),
  `["artifact-type/thumbnail/thumbnail.json"]` (Docs, Sheets), `["project/canvas.json"]` (Design).
  Le résultat dit « Files saved under …/artifact-files/<UUID> » et « from version <version> ».
  **Le slug est cet UUID**, jamais l'identifiant court du lien : sinon tout repart comme nouveau et l'app
  perd les sauvegardes rangées sous l'ancien identifiant. Écrire `data/liste.json` dans l'ordre de la liste :
  `{"artifacts": [{"slug": "<UUID>", "title": "…", "url": "https://claude.ai/artifact/<id court>", "rel": "mine", "version": "<version>", "kind": "web page", "updated_at": "2026-11-02T18:07:45Z"}, …]}`.
  Page : `updated_at` = instant de la version (le nombre avant le tiret, en secondes Unix). Docs, Sheets,
  Design : `"kind"` et `"type_title"` = ce type, `"made_from_type": true`, `updated_at` = date « updated »
  (`AAAA-MM-JJ`). Ajouter `"pinned": true` si épinglé ; pas de description.
- **Étape 2** : `ArtifactData` `action: "list"`, collection `data/users/me`, sur une page qui déclare `db`
  et `user` : le résultat donne l'identifiant (« resolved to your user id … u_… »). Nom : Arziel.
- **Étape 4** :
  - page : `Artifact` `action: "list"`, `scope: "files"` donne les fichiers et la déclaration (ses
    capacités vont dans `data/caps.json`) ; `read` avec `paths` (tous les fichiers), puis copier depuis le
    dossier indiqué. Base : `ArtifactData` `get` (collection `data/users/me`), sans `out_dir`, affiche les
    données, `version` et `updatedAt`.
  - doc : Claude Docs `read` (`ref` projet = slug) pour l'onglet, puis `export` en `markdown` : le fichier
    est enregistré à part (chemin dans le résultat), le copier dans `data/docs/<slug>.md`.
  - design : `read` avec `paths: ["project/Main.dc.html"]` → `src/<slug>/Main.dc.html`.

La version d'un Docs change dès qu'on l'ouvre : un doc ouvert depuis la dernière mise à jour repart à
l'export, c'est normal.

## Modifier l'app

- Code dans `app/` (`app.js` : bibliothèque, lecteur, pont avec les artefacts ; `runtime.js` : injecté dans
  chaque artefact, recrée `window.claude.use('db' | 'user' | 'downloads' | 'sample')` ; `sw.js` : hors-ligne).
- `python3 tools/build.py` recopie l'app dans `docs/` avec un nouveau numéro de version.
- Essai rapide sans phrase secrète : `python3 tools/thumbs.py --out /tmp/essai` (ouvre chaque contenu présent).
- Test complet (phrase secrète nécessaire, dans `ARTEFACTS_PASS`) : servir `docs/` en local puis
  `python3 tools/e2e.py --url http://127.0.0.1:8765/`.
