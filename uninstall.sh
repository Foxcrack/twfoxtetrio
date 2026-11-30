#!/usr/bin/env bash
set -euo pipefail

SCRIPT_PATH="${BASH_SOURCE[0]}"
if command -v readlink >/dev/null 2>&1; then
  RESOLVED="$(readlink -f "$SCRIPT_PATH" 2>/dev/null || true)"
  if [ -n "$RESOLVED" ]; then
    SCRIPT_PATH="$RESOLVED"
  fi
fi
cd "$(dirname "$SCRIPT_PATH")"
SCRIPT_DIR="$(pwd)"

find_node() {
  if command -v node >/dev/null 2>&1; then
    command -v node
    return 0
  fi
  for candidate in /usr/local/bin/node /usr/bin/node "$HOME/.nvm/current/bin/node" "$HOME/.local/share/fnm/aliases/default/bin/node" "$HOME/.volta/bin/node"; do
    if [ -x "$candidate" ]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}

NODE_BIN="$(find_node || true)"
if [ -z "$NODE_BIN" ]; then
	echo "ES: [twfoxtetrio] No se encontro Node.js en este equipo."
	echo "ES: Instala Node.js LTS desde https://nodejs.org/ y vuelve a ejecutar uninstall.sh."
	echo "EN: [twfoxtetrio] Node.js was not found on this device."
	echo "EN: Install Node.js LTS from https://nodejs.org/ and run uninstall.sh again."
  exit 1
fi

TARGET_ASAR="$("$NODE_BIN" scripts/install.js --locate "$@")" || exit $?
TARGET_DIR="$(dirname "$TARGET_ASAR")"

if [ ! -w "$TARGET_DIR" ] || { [ -e "$TARGET_ASAR" ] && [ ! -w "$TARGET_ASAR" ]; }; then
  if [ "$(id -u)" -ne 0 ]; then
    echo ""
    echo "========================================================================"
    echo "[twfoxtetrio] Permisos de administrador requeridos / Admin permissions required"
    echo "========================================================================"
    echo "ES: TETR.IO Desktop esta instalado en una carpeta protegida del sistema:"
    echo "    $TARGET_ASAR"
    echo "    El desinstalador usara permisos elevados para realizar estas operaciones:"
    echo "    1. Restaurar el original desde app.asar.bak, si existe; si no, quitar el mod."
    echo "    2. Verificar la integridad SHA-256 del app.asar restaurado o modificado."
    echo "    3. Eliminar app.asar.bak solo si se restaura correctamente el original desde esa copia."
    echo "    No se cambiaran otros archivos del sistema."
    echo ""
    echo "EN: TETR.IO Desktop is installed in a system-protected folder:"
    echo "    $TARGET_ASAR"
    echo "    The uninstaller will use elevated permissions to do the following:"
    echo "    1. Restore the original from app.asar.bak if present; otherwise remove the mod."
    echo "    2. Verify SHA-256 integrity of the restored or modified app.asar."
    echo "    3. Remove app.asar.bak only if the original is successfully restored from it."
    echo "    No other system files will be changed."
    echo "========================================================================"
    echo ""
    if { [ -n "${DISPLAY:-}" ] || [ -n "${WAYLAND_DISPLAY:-}" ] || [ -n "${XAUTHORITY:-}" ]; } && command -v pkexec >/dev/null 2>&1; then
      echo "[twfoxtetrio] Solicitando permisos graficos (pkexec) / Requesting GUI elevation (pkexec)..."
      if pkexec "$NODE_BIN" "$SCRIPT_DIR/scripts/install.js" --uninstall "$@"; then
        exit 0
      fi
      echo "[twfoxtetrio] pkexec fallo o fue cancelado; intentando sudo en terminal..."
      echo "[twfoxtetrio] pkexec failed or was cancelled; falling back to terminal sudo..."
    fi
    exec sudo "$NODE_BIN" "$SCRIPT_DIR/scripts/install.js" --uninstall "$@"
  fi
fi

exec "$NODE_BIN" scripts/install.js --uninstall "$@"
