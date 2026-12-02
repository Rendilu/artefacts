# Mes Artefacts

Une app pour iPhone qui rassemble mes artefacts Claude (pages, jeux, docs, tableau, design) et les
fait fonctionner directement dedans, même hors-ligne : sauvegardes des jeux, téléchargements, et IA
si une clé API est renseignée.

## Installer

1. Ouvrir l'adresse GitHub Pages de ce dépôt dans **Safari** (une seule fois).
2. Partager → **Sur l'écran d'accueil**.
3. Ouvrir l'app depuis son icône et taper la phrase secrète (une seule fois sur cet iPhone).

## Sécurité

- Le dépôt est public mais le contenu est chiffré dans le navigateur de l'iPhone :
  ECIES P-256 + HKDF-SHA256 + AES-256-GCM, clé privée protégée par la phrase secrète
  (PBKDF2-SHA256, 600 000 itérations).
- Les mises à jour n'ont besoin que de la clé publique : la phrase secrète n'est écrite nulle part ici.
- Chaque artefact tourne dans un cadre isolé (`sandbox` sans `allow-same-origin`) et ne parle à l'app
  que par messages.

## Structure

- `app/` : l'application (HTML, CSS, JS, service worker, icônes).
- `tools/` : construction du coffre chiffré, vignettes, plan de mise à jour, tests.
- `docs/` : ce qui est publié (app + `vault/` chiffré).

Mise à jour du contenu : voir `CLAUDE.md`.
