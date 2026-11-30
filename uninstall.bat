@echo off
setlocal
cd /d "%~dp0"
set "NODE_BIN="

for %%N in (node.exe) do set "NODE_BIN=%%~$PATH:N"
if not defined NODE_BIN if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_BIN=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_BIN if exist "%LocalAppData%\Programs\nodejs\node.exe" set "NODE_BIN=%LocalAppData%\Programs\nodejs\node.exe"

if not defined NODE_BIN (
  echo ES: [twfoxtetrio] No se encontro Node.js en este equipo.
  echo ES: Node.js LTS es necesario para desinstalar el mod; no se requieren otras dependencias.
  echo EN: [twfoxtetrio] Node.js was not found on this device.
  echo EN: Node.js LTS is required to uninstall the mod; no other dependencies are needed.
  echo ES: Descargalo desde https://nodejs.org/ y vuelve a ejecutar uninstall.bat.
  echo EN: Download it from https://nodejs.org/ and run uninstall.bat again.
  pause
  exit /b 1
)

set "TARGET_ASAR="
for /f "delims=" %%P in ('"%NODE_BIN%" scripts\install.js --locate %*') do set "TARGET_ASAR=%%P"
setlocal EnableDelayedExpansion
(
"%NODE_BIN%" scripts\install.js --uninstall %*
set "ERR=!ERRORLEVEL!"
if "!ERR!"=="5" (
  net session >nul 2>nul
  if errorlevel 1 (
    echo.
    echo ========================================================================
    echo [twfoxtetrio] Permisos de administrador ^(UAC^) requeridos / Admin ^(UAC^) required
    echo ========================================================================
    echo ES: TETR.IO Desktop esta en una carpeta protegida ^(ej. Program Files^).
    echo     Archivo que modificara el desinstalador: !TARGET_ASAR!
    echo     Con permisos elevados, el desinstalador:
    echo     1. Restaurara app.asar.bak, si existe; si no, quitara twfoxtetrio.
    echo     2. Verificara SHA-256 del archivo restaurado o modificado.
    echo     3. Eliminara app.asar.bak solo si logra restaurar el original desde esa copia.
    echo     No cambiara otros archivos del sistema.
    echo.
    echo EN: TETR.IO Desktop is in a protected folder ^(e.g. Program Files^).
    echo     File the uninstaller will modify: !TARGET_ASAR!
    echo     With elevated permissions, the uninstaller will:
    echo     1. Restore app.asar.bak if present; otherwise remove twfoxtetrio.
    echo     2. Verify SHA-256 integrity of the restored or modified file.
    echo     3. Remove app.asar.bak only if the original is successfully restored from it.
    echo     No other system files will be changed.
    echo ========================================================================
    echo.
    powershell -NoProfile -Command "$p = Start-Process -FilePath '%ComSpec%' -ArgumentList '/c \"\"%~f0\" %*\"' -Verb RunAs -Wait -PassThru; exit $p.ExitCode"
    exit /b !ERRORLEVEL!
  )
)
echo.
pause
exit /b !ERR!
)
