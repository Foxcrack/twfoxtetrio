@echo off
setlocal
cd /d "%~dp0"
set "NODE_BIN="

for %%N in (node.exe) do set "NODE_BIN=%%~$PATH:N"
if not defined NODE_BIN if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_BIN=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_BIN if exist "%LocalAppData%\Programs\nodejs\node.exe" set "NODE_BIN=%LocalAppData%\Programs\nodejs\node.exe"
if defined NODE_BIN goto :run_install

echo [twfoxtetrio] No se encontro Node.js en este equipo.
echo Node.js LTS es necesario para ejecutar el instalador.
where winget >nul 2>nul
if errorlevel 1 goto :manual_node

echo.
set /p "INSTALL_NODE=Quieres instalar Node.js LTS automaticamente con winget ahora? (S/N): "
if /I not "%INSTALL_NODE%"=="S" if /I not "%INSTALL_NODE%"=="Y" goto :manual_node

echo [twfoxtetrio] Instalando Node.js LTS...
winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_BIN=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_BIN if exist "%LocalAppData%\Programs\nodejs\node.exe" set "NODE_BIN=%LocalAppData%\Programs\nodejs\node.exe"
if defined NODE_BIN goto :run_install

:manual_node
echo.
echo Descarga e instala Node.js LTS desde: https://nodejs.org/
echo Luego cierra TETR.IO Desktop y vuelve a ejecutar install.bat.
pause
exit /b 1

:run_install
set "TARGET_ASAR="
for /f "delims=" %%P in ('"%NODE_BIN%" scripts\install.js --locate %*') do set "TARGET_ASAR=%%P"
setlocal EnableDelayedExpansion
(
"%NODE_BIN%" scripts\install.js %*
set "ERR=!ERRORLEVEL!"
if "!ERR!"=="5" (
  net session >nul 2>nul
  if errorlevel 1 (
    echo.
    echo ========================================================================
    echo [twfoxtetrio] Permisos de administrador ^(UAC^) requeridos / Admin ^(UAC^) required
    echo ========================================================================
    echo ES: TETR.IO Desktop esta en una carpeta protegida ^(ej. Program Files^).
    echo     Archivo que modificara el instalador: !TARGET_ASAR!
    echo     Con permisos elevados, el instalador:
    echo     1. Leera app.asar y comprobara si twfoxtetrio ya esta instalado.
    echo     2. Creara app.asar.bak con el original, si aun no existe.
    echo     3. Modificara preload.js y main.js dentro de app.asar para instalar el mod.
    echo     4. Verificara SHA-256 y reemplazara app.asar de forma segura.
    echo     No instalara programas ni cambiara otros archivos del sistema.
    echo.
    echo EN: TETR.IO Desktop is in a protected folder ^(e.g. Program Files^).
    echo     File the installer will modify: !TARGET_ASAR!
    echo     With elevated permissions, the installer will:
    echo     1. Read app.asar and check whether twfoxtetrio is already installed.
    echo     2. Create app.asar.bak with the original file, if missing.
    echo     3. Modify preload.js and main.js inside app.asar to install the mod.
    echo     4. Verify SHA-256 integrity and safely replace app.asar.
    echo     No programs will be installed and no other system files changed.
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
