#!/usr/bin/env bash
# Instala (ou atualiza) a extensão Painel de Pools no usuário atual.
set -euo pipefail
UUID="painel-de-pools@normenio.github.io"
OLD="painel-de-pools@local"   # identificador usado antes da preparação para publicar
SRC="$(cd "$(dirname "$0")" && pwd)/$UUID"
BASE="$HOME/.local/share/gnome-shell/extensions"
DEST="$BASE/$UUID"

# Remove a versão com o identificador antigo (as configurações são mantidas).
if [ -d "$BASE/$OLD" ]; then
  gnome-extensions disable "$OLD" 2>/dev/null || true
  rm -rf "$BASE/$OLD"
  echo "Removida a versão antiga ($OLD)."
fi

mkdir -p "$DEST"
cp -r "$SRC"/. "$DEST"/
glib-compile-schemas "$DEST/schemas"

echo "Instalada em $DEST"
if gnome-extensions enable "$UUID" 2>/dev/null; then
  echo "Ativada. Se não aparecer na barra, saia da sessão e entre de novo (Wayland)."
else
  # Extensão nova ainda desconhecida pelo GNOME: entra na lista de ativadas
  # e liga ao recarregar a sessão.
  LIST=$(gsettings get org.gnome.shell enabled-extensions)
  case "$LIST" in
    *"'$UUID'"*) ;;
    "@as []"|"[]") gsettings set org.gnome.shell enabled-extensions "['$UUID']" ;;
    *) gsettings set org.gnome.shell enabled-extensions "${LIST%]}, '$UUID']" ;;
  esac
  echo "Marcada para ativar. Saia da sessão e entre de novo (Wayland)."
fi
