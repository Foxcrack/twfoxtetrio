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

install_node_hint() {
	echo "ES: [twfoxtetrio] No se encontro Node.js en este equipo."
	echo "ES: Node.js es necesario para ejecutar el instalador; no se requieren otras dependencias."
	echo ""
	echo "EN: [twfoxtetrio] Node.js not found on this device."
	echo "EN: Node.js is required to run the installer; no other dependencies are needed."
	if command -v pacman >/dev/null 2>&1; then
		echo "ES: Instala Node.js ejecutando: sudo pacman -S nodejs"
		echo "EN: Install Node.js by running: sudo pacman -S nodejs"
	elif command -v apt-get >/dev/null 2>&1; then
		echo "ES: Instala Node.js ejecutando: sudo apt-get update && sudo apt-get install -y nodejs"
		echo "EN: Install Node.js by running: sudo apt-get update && sudo apt-get install -y nodejs"
	elif command -v dnf >/dev/null 2>&1; then
		echo "ES: Instala Node.js ejecutando: sudo dnf install -y nodejs"
		echo "EN: Install Node.js by running: sudo dnf install -y nodejs"
	elif command -v zypper >/dev/null 2>&1; then
		echo "ES: Instala Node.js ejecutando: sudo zypper install -y nodejs"
		echo "EN: Install Node.js by running: sudo zypper install -y nodejs"
	else
		echo "ES: Descarga Node.js LTS desde: https://nodejs.org/"
		echo "EN: Download Node.js LTS from: https://nodejs.org/"
	fi
	echo "ES: Despues de instalarlo, vuelve a ejecutar install.sh."
	echo "EN: After installing it, run install.sh again."
}

NODE_BIN="$(find_node || true)"
if [ -z "$NODE_BIN" ]; then
	install_node_hint
	exit 1
fi

for arg in "$@"; do
	case "$arg" in
		-h|--help|-s|--status)
		exec "$NODE_BIN" scripts/install.js "$@"
		;;
	esac
done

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
		echo "    El instalador usara permisos elevados para realizar estas operaciones:"
		echo "    1. Leer app.asar y comprobar si twfoxtetrio ya esta instalado."
		echo "    2. Crear app.asar.bak con el archivo original, si aun no existe."
		echo "    3. Modificar preload.js y main.js dentro de app.asar para instalar el mod."
		echo "    4. Verificar la integridad SHA-256 y reemplazar app.asar de forma segura."
		echo "    No se instalaran programas ni se cambiaran otros archivos del sistema."
		echo ""
		echo "EN: TETR.IO Desktop is installed in a system-protected folder:"
		echo "    $TARGET_ASAR"
		echo "    The installer will use elevated permissions to do the following:"
		echo "    1. Read app.asar and check whether twfoxtetrio is already installed."
		echo "    2. Create app.asar.bak with the original file, if it does not exist."
		echo "    3. Modify preload.js and main.js inside app.asar to install the mod."
		echo "    4. Verify SHA-256 integrity and safely replace app.asar."
		echo "    No programs will be installed and no other system files will be changed."
		echo "========================================================================"
		echo ""
		if { [ -n "${DISPLAY:-}" ] || [ -n "${WAYLAND_DISPLAY:-}" ] || [ -n "${XAUTHORITY:-}" ]; } && command -v pkexec >/dev/null 2>&1; then
			echo "[twfoxtetrio] Solicitando permisos graficos (pkexec) / Requesting GUI elevation (pkexec)..."
			if pkexec "$NODE_BIN" "$SCRIPT_DIR/scripts/install.js" "$@"; then
				exit 0
			fi
			echo "[twfoxtetrio] pkexec fallo o fue cancelado; intentando sudo en terminal..."
			echo "[twfoxtetrio] pkexec failed or was cancelled; falling back to terminal sudo..."
		fi
		exec sudo "$NODE_BIN" "$SCRIPT_DIR/scripts/install.js" "$@"
	fi
fi

exec "$NODE_BIN" scripts/install.js "$@"
