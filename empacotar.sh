#!/usr/bin/env bash
# Gera o zip para enviar ao extensions.gnome.org, na pasta indicada (padrão: esta).
set -euo pipefail
UUID="painel-de-pools@normenio.github.io"
OUT="$(realpath "${1:-.}")"
cd "$(dirname "$0")"
gjs -m testes/testar.js
gnome-extensions pack --force --out-dir="$OUT" \
  --extra-source=net.js --extra-source=uniswap.js --extra-source=stats.js \
  --extra-source=i18n.js --extra-source=icons \
  --schema=schemas/org.gnome.shell.extensions.painel-de-pools.gschema.xml "$UUID"
echo "Pacote: $OUT/$UUID.shell-extension.zip"
