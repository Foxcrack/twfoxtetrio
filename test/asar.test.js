'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  computeIntegrity,
  parseAsar,
  readAsarFile,
  writePatchedAsar,
  verifyAsar
} = require('../scripts/asar');
const {
  buildModSnippet,
  hasModSnippet,
  stripModSnippet,
  injectModIntoPreload
} = require('../scripts/build');
const {
  parseArgs,
  resolveAsarCandidate,
  getTetrioAsarCandidates,
  findTetrioAsar,
  parseLinuxRunningProcesses
} = require('../scripts/install');

function createSyntheticAsar(targetPath) {
  const preloadBuf = Buffer.from('window.IS_ELECTRON = true;\nwindow.CLIENT_VERSION = 10;\n', 'utf8');
  const mainBuf = Buffer.from('console.log("main");\n', 'utf8');
  const assetBuf = Buffer.from([1, 2, 3, 4, 5, 6, 7]);

  const header = {
    files: {
      'main.js': {
        size: mainBuf.length,
        offset: '0',
        integrity: computeIntegrity(mainBuf),
        executable: true
      },
      'preload.js': {
        size: preloadBuf.length,
        offset: String(mainBuf.length),
        integrity: computeIntegrity(preloadBuf)
      },
      assets: {
        files: {
          'blob.bin': {
            size: assetBuf.length,
            offset: String(mainBuf.length + preloadBuf.length),
            integrity: computeIntegrity(assetBuf)
          }
        }
      },
      node_modules: {
        files: {
          'native.node': {
            size: 123,
            unpacked: true,
            integrity: computeIntegrity(Buffer.alloc(123, 9))
          }
        }
      }
    }
  };

  const jsonBuf = Buffer.from(JSON.stringify(header), 'utf8');
  const alignedLen = Math.ceil(jsonBuf.length / 4) * 4;
  const pickle = Buffer.alloc(16);
  pickle.writeUInt32LE(4, 0);
  pickle.writeUInt32LE(alignedLen + 8, 4);
  pickle.writeUInt32LE(alignedLen + 4, 8);
  pickle.writeUInt32LE(jsonBuf.length, 12);

  const fd = fs.openSync(targetPath, 'w');
  try {
    fs.writeSync(fd, pickle);
    fs.writeSync(fd, jsonBuf);
    if (alignedLen > jsonBuf.length) {
      fs.writeSync(fd, Buffer.alloc(alignedLen - jsonBuf.length, 0));
    }
    fs.writeSync(fd, mainBuf);
    fs.writeSync(fd, preloadBuf);
    fs.writeSync(fd, assetBuf);
  } finally {
    fs.closeSync(fd);
  }
}

test('ASAR round-trip patching preserves files, flags, unpacked metadata, and SHA-256 integrity', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'twfox-asar-'));
  try {
    const origAsar = path.join(tmpDir, 'app.asar');
    const patchedAsar = path.join(tmpDir, 'app.patched.asar');
    const restoredAsar = path.join(tmpDir, 'app.restored.asar');

    createSyntheticAsar(origAsar);
    assert.equal(verifyAsar(origAsar).ok, true);

    const origPreload = readAsarFile(origAsar, 'preload.js').toString('utf8');
    const modSnippet = buildModSnippet();
    const patchedPreload = injectModIntoPreload(origPreload, modSnippet);
    assert.equal(hasModSnippet(patchedPreload), true);

    writePatchedAsar(origAsar, { 'preload.js': Buffer.from(patchedPreload, 'utf8') }, patchedAsar);
    const verified = verifyAsar(patchedAsar);
    assert.equal(verified.ok, true);
    assert.equal(verified.fileCount, 3);

    assert.equal(readAsarFile(patchedAsar, 'preload.js').toString('utf8'), patchedPreload);
    assert.equal(readAsarFile(patchedAsar, 'main.js').toString('utf8'), 'console.log("main");\n');
    assert.deepEqual(readAsarFile(patchedAsar, 'assets/blob.bin'), Buffer.from([1, 2, 3, 4, 5, 6, 7]));

    const parsed = parseAsar(patchedAsar);
    assert.equal(parsed.header.files['main.js'].executable, true);
    assert.equal(parsed.header.files.node_modules.files['native.node'].unpacked, true);
    assert.equal(parsed.header.files.node_modules.files['native.node'].offset, undefined);

    const strippedPreload = stripModSnippet(readAsarFile(patchedAsar, 'preload.js').toString('utf8'));
    assert.equal(hasModSnippet(strippedPreload), false);
    assert.equal(strippedPreload, origPreload);

    writePatchedAsar(patchedAsar, { 'preload.js': Buffer.from(strippedPreload, 'utf8') }, restoredAsar);
    assert.equal(verifyAsar(restoredAsar).ok, true);
    assert.equal(readAsarFile(restoredAsar, 'preload.js').toString('utf8'), origPreload);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('install.js parseArgs supports flags and positional paths (drag-and-drop)', () => {
  assert.deepEqual(
    parseArgs(['C:\\Users\\HP\\AppData\\Local\\Programs\\tetrio-desktop']),
    { action: 'install', customPath: 'C:\\Users\\HP\\AppData\\Local\\Programs\\tetrio-desktop' }
  );
  assert.deepEqual(
    parseArgs(['--uninstall', '--path', 'D:\\Games\\TETRIO']),
    { action: 'uninstall', customPath: 'D:\\Games\\TETRIO' }
  );
  assert.deepEqual(
    parseArgs(['--skip-running-check', '--path', 'D:\\Games\\TETRIO']),
    { action: 'install', customPath: 'D:\\Games\\TETRIO', skipRunningCheck: true }
  );
});

test('injectModIntoMain adds allowlisted fetch, custom assets, and self-updater launcher IPC cleanly', () => {
  const { injectModIntoMain, stripMainMod } = require('../scripts/install');
  const origMain = "const { app, ipcMain } = require('electron');\nipcMain.handle('get-systeminfo', () => ({}));\n";
  const patchedMain = injectModIntoMain(origMain);
  assert.ok(patchedMain.includes('twfoxtetrio-fetch'));
  assert.ok(patchedMain.includes('twfoxtetrio-assets-open-folder'));
  assert.ok(patchedMain.includes('twfoxtetrio-self-update-launch'));
  assert.equal(patchedMain.includes('twfoxtetrio-get-update-info'), false);
  assert.equal(patchedMain.includes('twfoxtetrio-self-update-apply'), false);
  assert.ok(patchedMain.includes("u.hostname === 'you.have.fail'"));
  assert.ok(patchedMain.includes('/Foxcrack/twfoxtetrio/'));

  // Idempotent on re-injection and clean strip back to original content
  assert.equal(injectModIntoMain(patchedMain), patchedMain);
  assert.equal(stripMainMod(patchedMain), origMain);
});

test('registerTwfoxMainIpc registers twfoxtetrio-fetch with domain allowlist and omits self-update IPC handlers', async () => {
  const { PassThrough } = require('node:stream');
  const { registerTwfoxMainIpc } = require('../scripts/install');

  const handlers = new Map();
  const mockIpcMain = {
    handle(ch, fn) {
      handlers.set(ch, fn);
    }
  };
  const remoteRoutes = {
    'https://raw.githubusercontent.com/Foxcrack/twfoxtetrio/main/package.json': '{"name":"twfoxtetrio","version":"9.9.9"}'
  };
  const mockHttps = {
    get(url, _opts, cb) {
      const res = new PassThrough();
      res.statusCode = Object.prototype.hasOwnProperty.call(remoteRoutes, url) ? 200 : 404;
      res.headers = { 'content-type': 'text/plain' };
      queueMicrotask(() => {
        cb(res);
        res.end(Buffer.from(remoteRoutes[url] || 'not found', 'utf8'));
      });
      return { on() {}, setTimeout() {} };
    }
  };

  registerTwfoxMainIpc({
    ipcMain: mockIpcMain,
    app: { getPath: () => os.tmpdir() },
    https: mockHttps,
    fs,
    path
  });

  assert.equal(handlers.has('twfoxtetrio-fetch'), true);
  assert.equal(handlers.has('twfoxtetrio-self-update-launch'), true);
  assert.equal(handlers.has('twfoxtetrio-get-update-info'), false);
  assert.equal(handlers.has('twfoxtetrio-self-update-apply'), false);

  await assert.rejects(
    () => handlers.get('twfoxtetrio-fetch')(null, 'https://evil.example/data.json'),
    /Disallowed domain/
  );

  const fetched = await handlers.get('twfoxtetrio-fetch')(
    null,
    'https://raw.githubusercontent.com/Foxcrack/twfoxtetrio/main/package.json'
  );
  assert.equal(fetched.ok, true);
  assert.ok(Buffer.from(fetched.base64, 'base64').toString('utf8').includes('9.9.9'));
});

test('registerTwfoxMainIpc twfoxtetrio-self-update-launch generates valid WinForms updater script, spawns detached via cmd start, handshakes before quitting, and refuses quit if updater fails to start', async () => {
  const cp = require('node:child_process');
  const { registerTwfoxMainIpc } = require('../scripts/install');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'twfox-selfupd-'));
  try {
    const fakeAsar = path.join(tmpDir, 'app.asar');
    const fakeExe = path.join(tmpDir, 'TETR.IO.exe');
    const workDir = path.join(tmpDir, 'updater-work');
    fs.writeFileSync(fakeAsar, 'asar');
    fs.writeFileSync(fakeExe, 'exe');

    // Negative handshake test: updater fails to create startedFlagPath -> returns ok:false and never quits TETR.IO
    const failHandlers = new Map();
    let failQuitCalled = false;
    registerTwfoxMainIpc({
      ipcMain: { handle: (ch, fn) => failHandlers.set(ch, fn) },
      app: { getPath: () => tmpDir },
      https: {},
      fs,
      path,
      cp: {
        spawn() {
          return { unref() {} };
        }
      },
      asarPath: fakeAsar,
      exePath: fakeExe,
      tetrioPid: 4242,
      updaterWorkDir: workDir,
      handshakeTimeoutMs: 180,
      processRef: { platform: 'win32', pid: 4242, resourcesPath: tmpDir, execPath: fakeExe, env: process.env },
      quitApp() { failQuitCalled = true; }
    });
    const failRes = await failHandlers.get('twfoxtetrio-self-update-launch')(null, { locale: 'es', targetVersion: '0.6.26' });
    assert.equal(failRes.ok, false);
    assert.match(failRes.error, /failed to start/i);
    await new Promise((r) => setTimeout(r, 220));
    assert.equal(failQuitCalled, false, 'TETR.IO must stay open when updater fails startup handshake');

    // Success handshake test
    const handlers = new Map();
    const spawnedCalls = [];
    let unrefCalled = false;
    let quitCalled = false;

    registerTwfoxMainIpc({
      ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
      app: { getPath: () => tmpDir },
      https: {},
      fs,
      path,
      cp: {
        spawn(cmd, args, opts) {
          spawnedCalls.push({ cmd, args, opts });
          fs.writeFileSync(path.join(workDir, 'updater-started.flag'), '1234', 'utf8');
          return { unref() { unrefCalled = true; } };
        }
      },
      asarPath: fakeAsar,
      exePath: fakeExe,
      tetrioPid: 4242,
      updaterWorkDir: workDir,
      processRef: { platform: 'win32', pid: 4242, resourcesPath: tmpDir, execPath: fakeExe, env: process.env },
      quitApp() { quitCalled = true; }
    });

    const launchRes = await handlers.get('twfoxtetrio-self-update-launch')(null, {
      locale: 'es',
      targetVersion: '0.6.26'
    });
    assert.equal(launchRes.ok, true);
    assert.equal(spawnedCalls.length, 1);
    assert.match(spawnedCalls[0].cmd, /cmd\.exe$/i);
    assert.equal(spawnedCalls[0].args.includes('start'), true);
    assert.equal(spawnedCalls[0].args.some((a) => /powershell\.exe$/i.test(String(a))), true);
    assert.equal(spawnedCalls[0].opts.detached, true);
    assert.equal(spawnedCalls[0].opts.windowsHide, true);
    assert.equal(unrefCalled, true);

    assert.equal(fs.existsSync(launchRes.launcherPath), true, 'FOXMOD-Updater.cmd must be written');
    assert.equal(fs.existsSync(path.join(tmpDir, 'FOXMOD-Updater.cmd')), true, 'Sidecar FOXMOD-Updater.cmd next to exe');

    const cfgWritten = JSON.parse(fs.readFileSync(launchRes.configPath, 'utf8'));
    assert.equal(cfgWritten.asarPath, fakeAsar);
    assert.equal(cfgWritten.exePath, fakeExe);
    assert.equal(cfgWritten.tetrioPid, 4242);
    assert.equal(cfgWritten.locale, 'es');
    assert.equal(cfgWritten.targetVersion, '0.6.26');
    assert.equal(cfgWritten.startedFlagPath, path.join(workDir, 'updater-started.flag'));

    const ps1Raw = fs.readFileSync(launchRes.scriptPath);
    // Must start with UTF-8 BOM so PowerShell 5.1 preserves Spanish accents
    assert.equal(ps1Raw[0], 0xef);
    assert.equal(ps1Raw[1], 0xbb);
    assert.equal(ps1Raw[2], 0xbf);
    const ps1Text = ps1Raw.toString('utf8');
    assert.equal(ps1Text.includes('System.Windows.Forms'), true);
    assert.equal(ps1Text.includes("Text = 'OK'"), true);
    assert.equal(ps1Text.includes('Abrir TETR.IO'), true);
    assert.equal(ps1Text.includes('ELECTRON_RUN_AS_NODE'), true);
    assert.equal(ps1Text.includes('Set-Step 5 (if'), false, 'Must not pass raw (if...) directly to Set-Step in PS 5.1');
    assert.equal(/Add-Type\s+-TypeDefinition/i.test(ps1Text), false, 'Must not compile inline C#');

    if (process.platform === 'win32') {
      const checkCmd = `$e=$null; $t=$null; $null=[System.Management.Automation.Language.Parser]::ParseFile('${launchRes.scriptPath.replace(/'/g, "''")}', [ref]$t, [ref]$e); if($e.Count -gt 0){ $e | ForEach-Object { Write-Error $_.Message }; exit 1 }`;
      cp.execFileSync('powershell.exe', ['-NoProfile', '-Command', checkCmd], { encoding: 'utf8' });

      // Dry-run execution in real PowerShell 5.1 checking WinForms construction, startedFlagPath, and zero Tr/Set-Step cmdlet errors
      const dryPs1Path = path.join(workDir, 'twfox-updater-dry.ps1');
      const dryFlagPath = path.join(workDir, 'dry-started.flag');
      const dryCfgPath = path.join(workDir, 'dry-config.json');
      fs.writeFileSync(
        dryCfgPath,
        JSON.stringify({ ...cfgWritten, rawBase: 'https://127.0.0.1:1/Foxcrack/twfoxtetrio/main/', startedFlagPath: dryFlagPath }, null, 2),
        'utf8'
      );
      const dryPs1Text = ps1Text.replace(
        '$null = $form.ShowDialog()',
        'Write-Output ("FORM_READY:" + $form.Text + "|" + $okBtn.Text + "|" + $openBtn.Text); Start-Sleep -Milliseconds 350; Write-Output ("ERR:" + $sync.Error); try { $timer.Stop(); $ps.Stop(); $ps.Dispose(); $rs.Close() } catch {}'
      );
      fs.writeFileSync(dryPs1Path, dryPs1Text, 'utf8');
      const dryOut = cp.spawnSync(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-STA', '-File', dryPs1Path, '-ConfigPath', dryCfgPath],
        { encoding: 'utf8', timeout: 10000 }
      );
      assert.equal(dryOut.status, 0, dryOut.stderr);
      assert.ok(dryOut.stdout.includes('FORM_READY:Actualizador FOXMOD|OK|Abrir TETR.IO'), dryOut.stdout);
      assert.equal(dryOut.stdout.includes("término 'if'"), false, 'Must not hit PS 5.1 if-argument cmdlet error');
      assert.equal(dryOut.stdout.includes("term 'if'"), false, 'Must not hit PS 5.1 if-argument cmdlet error');
      assert.equal(fs.existsSync(dryFlagPath), true, 'PS1 dry-run must write startedFlagPath before ShowDialog');
    }

    await new Promise((r) => setTimeout(r, 250));
    assert.equal(quitCalled, true, 'App should quit cleanly after updater confirms startup');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('registerTwfoxMainIpc manages custom assets folder creation, openPath, save, scan, and safe deletion', async () => {
  const crypto = require('node:crypto');
  const { registerTwfoxMainIpc } = require('../scripts/install');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'twfox-assetsdir-'));
  const assetsDir = path.join(tmpDir, 'foxmod-assets');
  try {
    const handlers = new Map();
    const openedPaths = [];
    registerTwfoxMainIpc({
      ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
      app: { getPath: () => tmpDir },
      shell: {
        async openPath(target) {
          openedPaths.push(target);
          return '';
        }
      },
      https: {},
      fs,
      path,
      crypto,
      cp: null,
      assetsDir,
      processRef: { platform: 'win32', pid: process.pid, env: {}, resourcesPath: tmpDir, execPath: 'tetrio.exe' }
    });

    const openRes = await handlers.get('twfoxtetrio-assets-open-folder')(null, {});
    assert.equal(openRes.ok, true);
    assert.equal(openRes.path, assetsDir);
    assert.deepEqual(openedPaths, [assetsDir]);
    assert.equal(fs.existsSync(path.join(assetsDir, 'skins')), true);
    assert.equal(fs.existsSync(path.join(assetsDir, 'boards')), true);
    assert.equal(fs.existsSync(path.join(assetsDir, 'sfx')), true);
    assert.equal(fs.existsSync(path.join(assetsDir, 'backgrounds')), true);
    assert.equal(fs.existsSync(path.join(assetsDir, 'README.txt')), true);

    // Reject path traversal & disallowed subfolder
    const badSave = await handlers.get('twfoxtetrio-assets-save-file')(null, {
      subfolder: '../evil',
      fileName: 'x.png',
      base64: Buffer.from('abc').toString('base64')
    });
    assert.equal(badSave.ok, false);

    // Save single file + drop custom SFX directory directly on disk
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const saveRes = await handlers.get('twfoxtetrio-assets-save-file')(null, {
      subfolder: 'skins',
      fileName: 'MySkin.png',
      base64: pngBytes.toString('base64')
    });
    assert.equal(saveRes.ok, true);
    assert.equal(saveRes.relPath, 'skins/MySkin.png');

    const sfxPackDir = path.join(assetsDir, 'sfx', 'CustomClicks');
    fs.mkdirSync(sfxPackDir, { recursive: true });
    fs.writeFileSync(path.join(sfxPackDir, 'move.ogg'), Buffer.from('OggS-fake-audio'));

    const scanRes = await handlers.get('twfoxtetrio-assets-scan-folder')();
    assert.equal(scanRes.ok, true);
    assert.equal(scanRes.items.length, 2);
    assert.ok(scanRes.items.some((x) => x.kind === 'file' && x.relPath === 'skins/MySkin.png'));
    assert.ok(scanRes.items.some((x) => x.kind === 'dir' && x.relPath === 'sfx/CustomClicks' && x.files[0].fileName === 'move.ogg'));

    // Cannot delete subfolder root itself, only items inside it
    const badDel = await handlers.get('twfoxtetrio-assets-delete-file')(null, { relPath: 'skins' });
    assert.equal(badDel.ok, false);
    const delRes = await handlers.get('twfoxtetrio-assets-delete-file')(null, { relPath: 'skins/MySkin.png' });
    assert.equal(delRes.ok, true);
    assert.equal(fs.existsSync(path.join(assetsDir, 'skins', 'MySkin.png')), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Linux installer resolves distro, wrapper script, Flatpak, extracted AppImage, and process detection paths', () => {
  const mkFs = (entries) => {
    const map = new Map(Object.entries(entries));
    return {
      existsSync: (target) => map.has(target),
      statSync: (target) => {
        const entry = map.get(target);
        if (!entry) throw new Error('ENOENT: ' + target);
        return {
          isFile: () => entry.type === 'file',
          isDirectory: () => entry.type === 'dir',
          size: entry.content ? Buffer.byteLength(entry.content) : 0
        };
      },
      realpathSync: (target) => (map.get(target) && map.get(target).real) || target,
      readFileSync: (target) => Buffer.from((map.get(target) && map.get(target).content) || '')
    };
  };

  // Wrapper script in /usr/bin pointing to /opt/TETR.IO/tetrio-desktop
  const fakeLinuxFs = mkFs({
    '/usr/bin/tetrio-desktop': { type: 'file', content: '#!/bin/sh\nexec /opt/TETR.IO/tetrio-desktop "$@"\n' },
    '/opt/TETR.IO/tetrio-desktop': { type: 'file', content: '\x7fELF...' },
    '/opt/TETR.IO/resources/app.asar': { type: 'file', content: 'asar' }
  });
  const candidates = getTetrioAsarCandidates({
    platform: 'linux',
    env: { PATH: '/usr/bin' },
    homeDir: '/home/fox',
    fs: fakeLinuxFs,
    pathImpl: path.posix
  });
  assert.ok(candidates.includes('/opt/TETR.IO/resources/app.asar'));
  assert.equal(
    findTetrioAsar(null, { platform: 'linux', env: { PATH: '/usr/bin' }, homeDir: '/home/fox', fs: fakeLinuxFs, pathImpl: path.posix }),
    '/opt/TETR.IO/resources/app.asar'
  );

  // Extracted AppImage squashfs-root directory
  const squashFs = mkFs({
    '/tmp/squashfs-root': { type: 'dir' },
    '/tmp/squashfs-root/usr/lib/tetrio-desktop/resources/app.asar': { type: 'file', content: 'asar' }
  });
  assert.equal(
    resolveAsarCandidate('/tmp/squashfs-root', squashFs, path.posix),
    '/tmp/squashfs-root/usr/lib/tetrio-desktop/resources/app.asar'
  );

  // Raw .AppImage throws actionable extract guidance
  assert.throws(
    () => resolveAsarCandidate('/home/fox/TETR.IO.AppImage', squashFs, path.posix),
    /--appimage-extract/
  );

  // Process detection catches running TETR.IO Desktop on Linux but ignores our own installer script
  const selfPid = 9001;
  assert.equal(
    parseLinuxRunningProcesses('9001 node /repo/scripts/install.js\n1234 tetrio-desktop /opt/TETR.IO/tetrio-desktop\n', selfPid),
    true
  );
  assert.equal(
    parseLinuxRunningProcesses('9001 bash install.sh\n4321 gnome-shell /usr/bin/gnome-shell\n', selfPid),
    false
  );
});

test('registerTwfoxMainIpc offline protocol caches TETR.IO assets online and serves Solo & Config offline', async () => {
  const { PassThrough } = require('node:stream');
  const { registerTwfoxMainIpc, injectModIntoMain } = require('../scripts/install');

  const snippet = injectModIntoMain('app.on("ready", () => {});');
  assert.doesNotThrow(() => new Function('app', snippet));
  assert.ok(snippet.includes('twfoxtetrio-check-wifi'));
  assert.ok(snippet.includes('twfoxtetrio-offline-status'));

  const tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'twfox-offline-'));
  try {
    const handlers = new Map();
    let protocolHandler = null;
    let onlineNet = true;
    let wifiProbeOnline = false;
    const loadedUrls = [];
    const sentEvents = [];

    const mockDeps = {
      ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
      app: {
        getPath: () => tmpCache,
        isReady: () => true
      },
      session: {
        defaultSession: {
          protocol: {
            handle(scheme, fn) {
              assert.equal(scheme, 'https');
              protocolHandler = fn;
            }
          }
        }
      },
      net: {
        async fetch(req) {
          const url = typeof req === 'string' ? req : req.url;
          if (!onlineNet) {
            throw new Error('net::ERR_INTERNET_DISCONNECTED');
          }
          if (url === 'https://tetr.io/') {
            return new Response('<html><title>TETR.IO</title></html>', {
              status: 200,
              headers: { 'content-type': 'text/html; charset=utf-8' }
            });
          }
          if (url === 'https://tetr.io/api/server/environment') {
            return new Response(
              JSON.stringify({ success: true, signature: { version: 1, client: { build: { id: 'build-42' } } } }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url === 'https://tetr.io/api/users/me') {
            return new Response(
              JSON.stringify({
                success: true,
                token: 'top-secret',
                user: { _id: 'u1', username: 'TWFOXCRACK', email: 'private@test.com', role: 'user' }
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url === 'https://other.example/ping') {
            return new Response('pong', { status: 200, headers: { 'content-type': 'text/plain' } });
          }
          return new Response('', { status: 404 });
        }
      },
      BrowserWindow: {
        getAllWindows: () => [
          {
            webContents: {
              send: (ch, payload) => sentEvents.push({ ch, payload })
            },
            loadURL: (u) => loadedUrls.push(u)
          }
        ],
        fromWebContents: () => null
      },
      https: {
        get(url, _opts, cb) {
          const res = new PassThrough();
          queueMicrotask(() => {
            if (!wifiProbeOnline) {
              reqObj.emitError(new Error('ENOTFOUND'));
              return;
            }
            res.statusCode = 200;
            res.headers = { 'content-type': 'application/json' };
            cb(res);
            res.end('{"success":true}');
          });
          const errCbs = [];
          const reqObj = {
            on(ev, fn) {
              if (ev === 'error') errCbs.push(fn);
            },
            emitError(err) {
              errCbs.forEach((fn) => fn(err));
            },
            setTimeout() {},
            destroy() {}
          };
          return reqObj;
        }
      },
      crypto: require('node:crypto'),
      fs,
      path,
      offlineCacheDir: tmpCache,
      offlineConfirmDelayMs: 5,
      manifestDebounceMs: 5
    };

    registerTwfoxMainIpc(mockDeps);
    assert.ok(protocolHandler, 'https protocol handler must register when app is ready');

    // Non-tetr.io traffic passes through untouched
    const extRes = await protocolHandler(new Request('https://other.example/ping'));
    assert.equal(await extRes.text(), 'pong');

    // Online requests warm the disk cache asynchronously
    const homeRes = await protocolHandler(new Request('https://tetr.io/'));
    assert.equal(homeRes.status, 200);
    await homeRes.text();

    const envRes = await protocolHandler(new Request('https://tetr.io/api/server/environment'));
    await envRes.text();
    const meRes = await protocolHandler(new Request('https://tetr.io/api/users/me'));
    await meRes.text();
    await new Promise((r) => setTimeout(r, 25));

    const preStatus = await handlers.get('twfoxtetrio-offline-status')();
    assert.equal(preStatus.hasCache, true);
    assert.equal(preStatus.offlineMode, false);

    // Drop network -> serves cached assets + sanitized /api/users/me + Solo mocks
    onlineNet = false;
    const offHome = await protocolHandler(new Request('https://tetr.io/'));
    assert.equal(offHome.status, 200);
    assert.ok((await offHome.text()).includes('TETR.IO'));

    const offStatus = await handlers.get('twfoxtetrio-offline-status')();
    assert.equal(offStatus.offlineMode, true);
    assert.equal(offStatus.bootedOffline, true);

    const offMe = await protocolHandler(new Request('https://tetr.io/api/users/me'));
    const offMeJson = await offMe.json();
    assert.equal(offMeJson.user.username, 'TWFOXCRACK');
    assert.equal(offMeJson.user.email, undefined);
    assert.equal(offMeJson.token, undefined);

    const offAnchor = await protocolHandler(new Request('https://tetr.io/api/games/anchor', { method: 'POST' }));
    assert.equal((await offAnchor.json()).success, true);

    const offRibbon = await protocolHandler(new Request('https://tetr.io/api/server/ribbon'));
    assert.equal((await offRibbon.json()).success, false);

    // Check WiFi while down -> false; fail reconnect-online
    const wifiDown = await handlers.get('twfoxtetrio-check-wifi')();
    assert.equal(wifiDown.online, false);
    const failedReconnect = await handlers.get('twfoxtetrio-reconnect-online')(null, {});
    assert.equal(failedReconnect.ok, false);

    // Restore WiFi -> probe succeeds -> reconnect-online resets mode & loads https://tetr.io/
    wifiProbeOnline = true;
    const wifiUp = await handlers.get('twfoxtetrio-check-wifi')();
    assert.equal(wifiUp.online, true);
    const okReconnect = await handlers.get('twfoxtetrio-reconnect-online')(null, {});
    assert.equal(okReconnect.ok, true);
    assert.equal(okReconnect.offlineMode, false);
    assert.equal(loadedUrls.includes('https://tetr.io/'), true);
    assert.ok(sentEvents.some((e) => e.ch === 'twfoxtetrio-offline-changed'));
  } finally {
    fs.rmSync(tmpCache, { recursive: true, force: true });
  }
});

test('registerTwfoxMainIpc caches binary application/vnd.osk.theorypack API and boots offline from cached / + tetrio.js alone', async () => {
  const { PassThrough } = require('node:stream');
  const { registerTwfoxMainIpc } = require('../scripts/install');
  const { encodeMsgpack } = require('../src/features/offline-logic');

  // Case A: binary theorypack API responses cached online and served byte-for-byte offline
  const tmpBin = fs.mkdtempSync(path.join(os.tmpdir(), 'twfox-tpbin-'));
  try {
    const handlers = new Map();
    let protocolHandler = null;
    let onlineNet = true;
    const rawEnvBytes = Buffer.from([0x82, 0xa7, ...Buffer.from('success'), 0xc3, 0xa2, ...Buffer.from('vx'), 0xa0]);

    registerTwfoxMainIpc({
      ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
      app: { getPath: () => tmpBin, isReady: () => true },
      session: { defaultSession: { protocol: { handle: (_s, fn) => { protocolHandler = fn; } } } },
      net: {
        async fetch(req) {
          if (!onlineNet) throw new Error('ERR_INTERNET_DISCONNECTED');
          const url = typeof req === 'string' ? req : req.url;
          if (url === 'https://tetr.io/') {
            return new Response('<html><script src="/js/tetrio.js?hv=abc.def.20261202T165821"></script></html>', {
              status: 200,
              headers: { 'content-type': 'text/html' }
            });
          }
          if (url.startsWith('https://tetr.io/js/tetrio.js')) {
            return new Response('/* client */', { status: 200, headers: { 'content-type': 'application/javascript' } });
          }
          if (url === 'https://tetr.io/api/server/environment') {
            return new Response(rawEnvBytes, { status: 200, headers: { 'content-type': 'application/vnd.osk.theorypack' } });
          }
          return new Response('', { status: 404 });
        }
      },
      https: {
        get(_u, _o, cb) {
          const errCbs = [];
          const reqObj = {
            on(ev, fn) { if (ev === 'error') errCbs.push(fn); },
            setTimeout() {},
            destroy() {}
          };
          queueMicrotask(() => errCbs.forEach((fn) => fn(new Error('ENOTFOUND'))));
          void cb;
          return reqObj;
        }
      },
      crypto: require('node:crypto'),
      fs,
      path,
      offlineCacheDir: tmpBin,
      offlineConfirmDelayMs: 5,
      manifestDebounceMs: 5,
      wifiProbeTimeoutMs: 50
    });

    await (await protocolHandler(new Request('https://tetr.io/'))).text();
    await (await protocolHandler(new Request('https://tetr.io/js/tetrio.js?hv=abc.def.20261202T165821'))).text();
    await (await protocolHandler(new Request('https://tetr.io/api/server/environment', {
      headers: { Accept: 'application/vnd.osk.theorypack' }
    }))).arrayBuffer();
    await new Promise((r) => setTimeout(r, 30));

    onlineNet = false;
    const offEnv = await protocolHandler(new Request('https://tetr.io/api/server/environment', {
      headers: { Accept: 'application/vnd.osk.theorypack' }
    }));
    assert.equal(offEnv.headers.get('content-type'), 'application/vnd.osk.theorypack');
    assert.deepEqual(Buffer.from(await offEnv.arrayBuffer()), rawEnvBytes);
  } finally {
    fs.rmSync(tmpBin, { recursive: true, force: true });
  }

  // Case B: existing asset-only cache (/ + /js/tetrio.js?hv=..., api empty) still boots offline & encodes theorypack fallback with matching build ID
  const tmpAssetsOnly = fs.mkdtempSync(path.join(os.tmpdir(), 'twfox-tpfallback-'));
  try {
    const handlers = new Map();
    let protocolHandler = null;
    let onlineNet = true;

    registerTwfoxMainIpc({
      ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
      app: { getPath: () => tmpAssetsOnly, isReady: () => true },
      session: { defaultSession: { protocol: { handle: (_s, fn) => { protocolHandler = fn; } } } },
      net: {
        async fetch(req) {
          if (!onlineNet) throw new Error('ERR_INTERNET_DISCONNECTED');
          const url = typeof req === 'string' ? req : req.url;
          if (url === 'https://tetr.io/') {
            return new Response('<html>TETR.IO</html>', { status: 200, headers: { 'content-type': 'text/html' } });
          }
          if (url.startsWith('https://tetr.io/js/tetrio.js')) {
            return new Response('/* client */', { status: 200, headers: { 'content-type': 'application/javascript' } });
          }
          return new Response('', { status: 404 });
        }
      },
      https: {
        get(_u, _o, cb) {
          const errCbs = [];
          const reqObj = {
            on(ev, fn) { if (ev === 'error') errCbs.push(fn); },
            setTimeout() {},
            destroy() {}
          };
          queueMicrotask(() => errCbs.forEach((fn) => fn(new Error('ENOTFOUND'))));
          void cb;
          return reqObj;
        }
      },
      crypto: require('node:crypto'),
      fs,
      path,
      offlineCacheDir: tmpAssetsOnly,
      offlineConfirmDelayMs: 5,
      manifestDebounceMs: 5,
      wifiProbeTimeoutMs: 50
    });

    await (await protocolHandler(new Request('https://tetr.io/'))).text();
    await (await protocolHandler(new Request('https://tetr.io/js/tetrio.js?hv=f3e71a9a1.b554ad12d2f1.20261202T165821'))).text();
    await new Promise((r) => setTimeout(r, 30));

    const st = await handlers.get('twfoxtetrio-offline-status')();
    assert.equal(st.hasCache, true, 'Caching / and /js/tetrio.js must satisfy offline boot check');

    onlineNet = false;
    const offEnv = await protocolHandler(new Request('https://tetr.io/api/server/environment', {
      headers: { Accept: 'application/vnd.osk.theorypack' }
    }));
    assert.equal(offEnv.status, 200);
    assert.equal(offEnv.headers.get('content-type'), 'application/vnd.osk.theorypack');
    const envBuf = Buffer.from(await offEnv.arrayBuffer());
    assert.ok(envBuf.toString('utf8').includes('20261202T165821'), 'Must inject matching client build.id');
    assert.ok(envBuf.toString('utf8').includes('AAAAAAAAAAAAAAAAAAAAAA=='), 'Must inject valid 16-byte vx base64');

    const offMe = await protocolHandler(new Request('https://tetr.io/api/users/me', {
      headers: { Accept: 'application/vnd.osk.theorypack' }
    }));
    assert.equal(offMe.headers.get('content-type'), 'application/vnd.osk.theorypack');
    const meBuf = Buffer.from(await offMe.arrayBuffer());
    assert.ok(meBuf.toString('utf8').includes('OFFLINE-FOX'));
    assert.ok(encodeMsgpack({ ok: true }).length > 0);

    // Uncached /about/homebanner.html & /about/patchnotes/notes.json return non-empty 200 so homebanner loader finishes offline
    const offBanner = await protocolHandler(new Request('https://tetr.io/about/homebanner.html'));
    assert.equal(offBanner.status, 200);
    assert.ok((await offBanner.text()).length > 0);
    const offNotes = await protocolHandler(new Request('https://tetr.io/about/patchnotes/notes.json'));
    assert.equal(offNotes.status, 200);
    assert.equal(await offNotes.text(), '{}');

    // Offline POST /api/games/submit with Accept: theorypack returns msgpackr record with "Score not saved (no WiFi)"
    const offSubmit = await protocolHandler(new Request('https://tetr.io/api/games/submit', {
      method: 'POST',
      headers: { Accept: 'application/vnd.osk.theorypack' }
    }));
    assert.equal(offSubmit.headers.get('content-type'), 'application/vnd.osk.theorypack');
    const subBuf = Buffer.from(await offSubmit.arrayBuffer());
    assert.equal(subBuf[0], 0xd4);
    assert.equal(subBuf[1], 0x72);
    assert.equal(subBuf[2], 0x40);
    assert.ok(subBuf.toString('utf8').includes('Score not saved (no WiFi)'));
  } finally {
    fs.rmSync(tmpAssetsOnly, { recursive: true, force: true });
  }
});

test('registerTwfoxMainIpc reconnect-online flushes connections, avoids ERR_ABORTED offline loop, and reloads ignoring cache', async () => {
  const { PassThrough } = require('node:stream');
  const { registerTwfoxMainIpc } = require('../scripts/install');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'twfox-reconn-'));
  try {
    const handlers = new Map();
    let protocolHandler = null;
    let closeAllCalls = 0;
    let reloadCalls = 0;
    let fetchCount = 0;
    let shouldAbort = true;
    let failOnceThenOk = false;

    registerTwfoxMainIpc({
      ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
      app: { getPath: () => tmpDir, isReady: () => true },
      session: {
        defaultSession: {
          async closeAllConnections() {
            closeAllCalls += 1;
          },
          protocol: {
            handle: (_s, fn) => {
              protocolHandler = fn;
            }
          }
        }
      },
      net: {
        async fetch() {
          fetchCount += 1;
          if (shouldAbort) {
            const err = new Error('net::ERR_ABORTED');
            err.name = 'AbortError';
            throw err;
          }
          if (failOnceThenOk && fetchCount === 2) {
            throw new Error('transient socket reset');
          }
          return new Response('<html>live</html>', { status: 200, headers: { 'content-type': 'text/html' } });
        }
      },
      BrowserWindow: {
        getAllWindows: () => [
          {
            webContents: {
              getURL: () => 'https://tetr.io/',
              reloadIgnoringCache: () => {
                reloadCalls += 1;
              }
            }
          }
        ],
        fromWebContents: () => null
      },
      https: {
        get(_u, _o, cb) {
          const res = new PassThrough();
          res.statusCode = 200;
          queueMicrotask(() => {
            cb(res);
            res.end();
          });
          return { on() {}, setTimeout() {} };
        }
      },
      crypto: require('node:crypto'),
      fs,
      path,
      offlineCacheDir: tmpDir,
      offlineConfirmDelayMs: 5,
      manifestDebounceMs: 5
    });

    // Warm minimal cache so hasOfflineBootCache() would normally trigger on real offline errors
    const homeOk = await (async () => {
      shouldAbort = false;
      const r = await protocolHandler(new Request('https://tetr.io/'));
      await r.text();
      await protocolHandler(new Request('https://tetr.io/js/tetrio.js?hv=1.2.3'));
      await new Promise((res) => setTimeout(res, 25));
      return true;
    })();
    assert.equal(homeOk, true);

    // AbortError / ERR_ABORTED must never flip offlineMode = true
    shouldAbort = true;
    await assert.rejects(() => protocolHandler(new Request('https://tetr.io/')), /ERR_ABORTED/);
    assert.equal((await handlers.get('twfoxtetrio-offline-status')()).offlineMode, false);

    // reconnect-online flushes connections, sets grace window, and calls reloadIgnoringCache on tetr.io
    shouldAbort = false;
    fetchCount = 0;
    failOnceThenOk = true;
    const reconn = await handlers.get('twfoxtetrio-reconnect-online')(null, {});
    assert.equal(reconn.ok, true);
    assert.equal(closeAllCalls, 1);
    assert.equal(reloadCalls, 1);

    // Transient failure during grace window retries and stays online instead of looping into offline mode
    fetchCount = 1;
    const retried = await protocolHandler(new Request('https://tetr.io/'));
    assert.equal(retried.status, 200);
    assert.equal((await handlers.get('twfoxtetrio-offline-status')()).offlineMode, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('registerTwfoxMainIpc deduplicates asset clones, ignores stale env buildId, and avoids flipping offline on single subresource hiccup', async () => {
  const { PassThrough } = require('node:stream');
  const { registerTwfoxMainIpc } = require('../scripts/install');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'twfox-freeze-fix-'));
  try {
    const handlers = new Map();
    let protocolHandler = null;
    let cloneCalls = 0;
    let failSubresource = false;
    let onlineNet = true;
    let probeOnline = true;
    const staleEnvBin = Buffer.from([0xd4, 0x72, 0x40, 0x91, 0xa7, ...Buffer.from('success'), 0xc3]);

    const mkTrackedResponse = (body, ct) => {
      const r = new Response(body, { status: 200, headers: { 'content-type': ct } });
      const origClone = r.clone.bind(r);
      r.clone = () => {
        cloneCalls += 1;
        return origClone();
      };
      return r;
    };

    registerTwfoxMainIpc({
      ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
      app: { getPath: () => tmpDir, isReady: () => true },
      session: { defaultSession: { protocol: { handle: (_s, fn) => { protocolHandler = fn; } } } },
      net: {
        async fetch(req) {
          const url = typeof req === 'string' ? req : req.url;
          if (!onlineNet) throw new Error('ERR_INTERNET_DISCONNECTED');
          if (failSubresource && url.includes('/res/icon/flaky.png')) {
            throw new Error('transient reset');
          }
          if (url === 'https://tetr.io/') {
            return mkTrackedResponse('<html>TETR.IO</html>', 'text/html');
          }
          if (url.includes('/js/tetrio.js?hv=old.cy.20261228T000000')) {
            return mkTrackedResponse('/* old */', 'application/javascript');
          }
          if (url.includes('/js/tetrio.js?hv=new.cy.20261229T052018')) {
            return mkTrackedResponse('/* new */', 'application/javascript');
          }
          if (url === 'https://tetr.io/api/server/environment') {
            return mkTrackedResponse(staleEnvBin, 'application/vnd.osk.theorypack');
          }
          if (url.includes('/res/icon/cached.png')) {
            return mkTrackedResponse('PNGDATA', 'image/png');
          }
          return new Response('', { status: 404 });
        }
      },
      https: {
        get(_u, _o, cb) {
          const errCbs = [];
          const reqObj = {
            on(ev, fn) { if (ev === 'error') errCbs.push(fn); },
            setTimeout() {},
            destroy() {}
          };
          queueMicrotask(() => {
            if (!probeOnline) {
              errCbs.forEach((fn) => fn(new Error('ENOTFOUND')));
              return;
            }
            const res = new PassThrough();
            res.statusCode = 200;
            cb(res);
            res.end();
          });
          return reqObj;
        }
      },
      crypto: require('node:crypto'),
      fs,
      path,
      offlineCacheDir: tmpDir,
      offlineConfirmDelayMs: 5,
      manifestDebounceMs: 5
    });

    // Warm root + old tetrio.js + old environment.bin + cached.png
    await (await protocolHandler(new Request('https://tetr.io/'))).text();
    await (await protocolHandler(new Request('https://tetr.io/js/tetrio.js?hv=old.cy.20261228T000000'))).text();
    await new Promise((r) => setTimeout(r, 25));
    await (await protocolHandler(new Request('https://tetr.io/api/server/environment', {
      headers: { Accept: 'application/vnd.osk.theorypack' }
    }))).arrayBuffer();
    await (await protocolHandler(new Request('https://tetr.io/res/icon/cached.png'))).text();
    await new Promise((r) => setTimeout(r, 35));

    // Repeat request for already-cached static asset must NOT call res.clone() again
    const clonesBefore = cloneCalls;
    await (await protocolHandler(new Request('https://tetr.io/res/icon/cached.png'))).text();
    assert.equal(cloneCalls, clonesBefore, 'Already-cached asset must skip res.clone()');

    // Single flaky subresource failure must NOT flip offlineMode when live probe confirms online
    failSubresource = true;
    await assert.rejects(() => protocolHandler(new Request('https://tetr.io/res/icon/flaky.png')), /transient reset/);
    assert.equal((await handlers.get('twfoxtetrio-offline-status')()).offlineMode, false);

    // Update tetrio.js to newer buildId without refreshing environment.bin -> offline env must NOT serve stale build
    await (await protocolHandler(new Request('https://tetr.io/js/tetrio.js?hv=new.cy.20261229T052018'))).text();
    await new Promise((r) => setTimeout(r, 35));

    onlineNet = false;
    probeOnline = false;
    const offEnv = await protocolHandler(new Request('https://tetr.io/api/server/environment', {
      headers: { Accept: 'application/vnd.osk.theorypack' }
    }));
    const envBuf = Buffer.from(await offEnv.arrayBuffer());
    assert.ok(envBuf.toString('utf8').includes('20261229T052018'), 'Must bypass stale environment.bin and match new buildId');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
