#!/bin/sh
# Publie : sources sur main, site (contenu de docs/) sur gh-pages.
# GitHub Pages sert gh-pages (racine) ou main (/docs) : les deux contiennent le même site.
set -e
cd "$(dirname "$0")/.."
if git status --porcelain | grep -E '^(A|M|\?\?) +(data|src|test-out|secret)/' ; then
  echo "Refus : des contenus en clair seraient publiés." >&2; exit 1
fi
git -c push.negotiate=true push origin main
git -c push.negotiate=true push -f origin "$(git subtree split --prefix docs HEAD):refs/heads/gh-pages"
