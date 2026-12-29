'use strict';

let fs;
try {
  fs = require('original-fs');
} catch (_) {
  fs = require('fs');
}
const os = require('os');
const path = require('path');
const cp = require('child_process');
const {
  readAsarFile,
  writePatchedAsar,
  verifyAsar
} = require('./asar');
const {
  buildModSnippet,
  hasModSnippet,
  stripModSnippet,
  injectModIntoPreload
} = require('./build');

function parseArgs(argv) {
  const opts = {
    action: 'install',
    customPath: null
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--uninstall' || arg === '-u') {
      opts.action = 'uninstall';
    } else if (arg === '--status' || arg === '-s') {
      opts.action = 'status';
    } else if (arg === '--locate') {
      opts.action = 'locate';
    } else if (arg === '--help' || arg === '-h') {
      opts.action = 'help';
    } else if (arg === '--skip-running-check') {
      opts.skipRunningCheck = true;
    } else if ((arg === '--path' || arg === '-p') && i + 1 < argv.length) {
      opts.customPath = argv[++i];
    } else if (arg.startsWith('--path=')) {
      opts.customPath = arg.slice('--path='.length);
    } else if (!arg.startsWith('-') && !opts.customPath) {
      opts.customPath = arg;
    }
  }
  return opts;
}

function resolveAsarCandidate(candidate, fsImpl, pathImpl) {
  if (!candidate) return null;
  const f = fsImpl || fs;
  const p = pathImpl || path;
  const resolved = p.resolve(candidate);
  if (/\.appimage$/i.test(resolved)) {
    throw new Error(
      'AppImage archives are read-only SquashFS images. Extract it first with "' +
      p.basename(resolved) +
      ' --appimage-extract" and pass the extracted squashfs-root folder using --path.'
    );
  }
  if (!f.existsSync(resolved)) return null;

  const stat = f.statSync(resolved);
  if (stat.isFile()) {
    if (resolved.toLowerCase().endsWith('.asar')) {
      return resolved;
    }
    const targets = [resolved];
    try {
      if (typeof f.realpathSync === 'function') {
        const real = f.realpathSync(resolved);
        if (real && !targets.includes(real)) targets.push(real);
      }
    } catch (_) {}
    for (const target of targets) {
      const dir = p.dirname(target);
      const binChecks = [
        p.join(dir, 'resources', 'app.asar'),
        p.join(dir, 'app.asar'),
        p.join(dir, '..', 'lib', 'tetrio-desktop', 'resources', 'app.asar'),
        p.join(dir, '..', 'share', 'tetrio-desktop', 'resources', 'app.asar')
      ];
      for (const hit of binChecks) {
        if (f.existsSync(hit)) return hit;
      }
    }
    return null;
  }

  if (stat.isDirectory()) {
    const subpaths = [
      ['app.asar'],
      ['resources', 'app.asar'],
      ['Contents', 'Resources', 'app.asar'],
      ['opt', 'TETR.IO', 'resources', 'app.asar'],
      ['usr', 'lib', 'tetrio-desktop', 'resources', 'app.asar'],
      ['usr', 'share', 'tetrio-desktop', 'resources', 'app.asar'],
      ['files', 'tetrio', 'resources', 'app.asar'],
      ['files', 'resources', 'app.asar']
    ];
    for (const parts of subpaths) {
      const target = p.join(resolved, ...parts);
      if (f.existsSync(target)) return target;
    }
  }
  return null;
}

function getLinuxBinaryAsarCandidates(env, fsImpl, pathImpl) {
  const f = fsImpl || fs;
  const p = pathImpl || path;
  const e = env || {};
  const pathDirs = String(e.PATH || '')
    .split(p.delimiter || ':')
    .filter(Boolean);
  for (const fallbackDir of ['/usr/bin', '/usr/local/bin']) {
    if (!pathDirs.includes(fallbackDir)) pathDirs.push(fallbackDir);
  }

  const candidates = [];
  const binNames = ['tetrio-desktop', 'tetrio', 'TETR.IO'];
  for (const dir of pathDirs) {
    for (const binName of binNames) {
      const binPath = p.join(dir, binName);
      if (!f.existsSync(binPath)) continue;
      candidates.push(binPath);
      try {
        const stat = f.statSync(binPath);
        if (stat.isFile() && stat.size > 0 && stat.size <= 4096) {
          const buf = f.readFileSync(binPath);
          const isElf = buf.length >= 4 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46;
          if (!isElf) {
            const text = buf.toString('utf8');
            const matches = text.match(/\/[^\s"'`;]+?(?:tetrio-desktop|TETR\.IO|app\.asar)/g) || [];
            for (const m of matches) {
              candidates.push(m);
            }
          }
        }
      } catch (_) {}
    }
  }
  return candidates;
}

function getTetrioAsarCandidates(opts) {
  const o = opts || {};
  const platform = o.platform || process.platform;
  const env = o.env || process.env;
  const homeDir = o.homeDir || (typeof os.homedir === 'function' ? os.homedir() : env.HOME || '');
  const f = o.fs || fs;
  const p = o.pathImpl || path;
  const candidates = [];

  if (env && env.TETRIO_PATH) {
    candidates.push(env.TETRIO_PATH);
  }

  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || p.join(env.USERPROFILE || homeDir || '', 'AppData', 'Local');
    candidates.push(p.join(localAppData, 'Programs', 'tetrio-desktop', 'resources', 'app.asar'));
    candidates.push(p.join(env.PROGRAMFILES || 'C:\\Program Files', 'TETR.IO', 'resources', 'app.asar'));
  } else if (platform === 'darwin') {
    candidates.push('/Applications/TETR.IO.app/Contents/Resources/app.asar');
    if (homeDir) {
      candidates.push(p.join(homeDir, 'Applications', 'TETR.IO.app', 'Contents', 'Resources', 'app.asar'));
    }
  } else {
    const xdgData = env.XDG_DATA_HOME || (homeDir ? p.join(homeDir, '.local', 'share') : '');
    candidates.push('/opt/TETR.IO/resources/app.asar');
    candidates.push('/opt/tetrio-desktop/resources/app.asar');
    candidates.push('/usr/lib/tetrio-desktop/resources/app.asar');
    candidates.push('/usr/lib64/tetrio-desktop/resources/app.asar');
    candidates.push('/usr/share/tetrio-desktop/resources/app.asar');
    candidates.push('/var/lib/flatpak/app/io.tetr.TETR.IO/current/active/files/tetrio/resources/app.asar');
    candidates.push('/var/lib/flatpak/app/io.tetr.TETR.IO/current/active/files/resources/app.asar');
    candidates.push('/snap/tetrio-desktop/current/resources/app.asar');
    if (xdgData) {
      candidates.push(p.join(xdgData, 'tetrio-desktop', 'resources', 'app.asar'));
      candidates.push(p.join(xdgData, 'TETR.IO', 'resources', 'app.asar'));
      candidates.push(p.join(xdgData, 'flatpak', 'app', 'io.tetr.TETR.IO', 'current', 'active', 'files', 'tetrio', 'resources', 'app.asar'));
      candidates.push(p.join(xdgData, 'flatpak', 'app', 'io.tetr.TETR.IO', 'current', 'active', 'files', 'resources', 'app.asar'));
    }
    if (homeDir) {
      candidates.push(p.join(homeDir, 'Applications', 'TETR.IO', 'resources', 'app.asar'));
      candidates.push(p.join(homeDir, 'Applications', 'tetrio-desktop', 'resources', 'app.asar'));
      candidates.push(p.join(homeDir, '.local', 'opt', 'TETR.IO', 'resources', 'app.asar'));
      candidates.push(p.join(homeDir, 'TETR.IO', 'resources', 'app.asar'));
      candidates.push(p.join(homeDir, 'tetrio-desktop', 'resources', 'app.asar'));
    }
    for (const binCandidate of getLinuxBinaryAsarCandidates(env, f, p)) {
      candidates.push(binCandidate);
    }
  }

  return Array.from(new Set(candidates.filter(Boolean)));
}

function findTetrioAsar(customPath, opts) {
  const o = opts || {};
  const f = o.fs || fs;
  const p = o.pathImpl || path;
  const platform = o.platform || process.platform;

  if (customPath) {
    const found = resolveAsarCandidate(customPath, f, p);
    if (!found) {
      throw new Error('Could not find app.asar at: ' + customPath);
    }
    return found;
  }

  const candidates = getTetrioAsarCandidates(o);
  for (const candidate of candidates) {
    const found = resolveAsarCandidate(candidate, f, p);
    if (found) return found;
  }

  if (platform === 'linux') {
    throw new Error(
      'Could not locate TETR.IO Desktop app.asar automatically on Linux. Pass --path "/path/to/tetrio-desktop" (or run: bash install.sh --path "/path/to/tetrio-desktop").'
    );
  }

  throw new Error(
    'Could not locate TETR.IO Desktop app.asar automatically. Pass --path "C:\\Path\\To\\tetrio-desktop".'
  );
}

function parseLinuxRunningProcesses(psOutput, selfPid) {
  const lines = String(psOutput || '').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^(\d+)\s+(\S+)\s*(.*)$/);
    if (!match) continue;
    const pid = Number(match[1]);
    if (selfPid && pid === selfPid) continue;
    const comm = match[2].toLowerCase();
    const args = (match[3] || '').toLowerCase();
    if (
      args.includes('install.js') ||
      args.includes('install.sh') ||
      args.includes('uninstall.sh')
    ) {
      continue;
    }
    if (
      comm === 'tetrio-desktop' ||
      comm === 'tetr.io' ||
      /(?:^|\/)(?:tetrio-desktop|tetr\.io)(?:\s|$)/.test(args) ||
      args.includes('/opt/tetr.io/') ||
      args.includes('/lib/tetrio-desktop/')
    ) {
      return true;
    }
  }
  return false;
}

function isTetrioRunning() {
  if (process.platform === 'win32') {
    try {
      const out = cp.execSync('tasklist /FI "IMAGENAME eq TETR.IO.exe" /NH', {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      });
      return out.toLowerCase().includes('tetr.io.exe');
    } catch (_) {
      return false;
    }
  }
  if (process.platform === 'linux' || process.platform === 'darwin') {
    try {
      const out = cp.execSync('ps -eo pid=,comm=,args=', {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      });
      return parseLinuxRunningProcesses(out, process.pid);
    } catch (_) {
      return false;
    }
  }
  return false;
}

function preserveReadableMode(targetPath, origMode) {
  if (process.platform === 'win32') return;
  try {
    const mode = typeof origMode === 'number' ? ((origMode & 0o777) | 0o644) : 0o644;
    fs.chmodSync(targetPath, mode);
  } catch (_) {}
}

function rethrowFriendlyFsError(err, asarPath, action) {
  if (err && (err.code === 'EACCES' || err.code === 'EPERM')) {
    if (process.platform === 'win32') {
      const winErr = new Error(
        'Permission denied modifying ' + asarPath + '. Administrator (UAC) permissions are required.'
      );
      winErr.exitCode = 5;
      throw winErr;
    }
    throw new Error(
      'Permission denied modifying ' + asarPath + '. Run with sudo: sudo bash ' +
      (action === 'uninstall' ? 'uninstall.sh' : 'install.sh') +
      ' (or: sudo "' + process.execPath + '" scripts/install.js' + (action === 'uninstall' ? ' --uninstall' : '') + ')'
    );
  }
  if (err && err.code === 'EROFS') {
    throw new Error(
      'Target filesystem is read-only for ' + asarPath + ' (e.g. Snap/AppImage SquashFS). Extract the package to a writable folder and pass --path.'
    );
  }
  throw err;
}

function replaceFileSafe(srcPath, destPath) {
  try {
    fs.renameSync(srcPath, destPath);
  } catch (err) {
    if (err && (err.code === 'EPERM' || err.code === 'EBUSY')) {
      fs.copyFileSync(srcPath, destPath);
      fs.unlinkSync(srcPath);
    } else {
      throw err;
    }
  }
}

function cleanupFile(filePath) {
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch (_) {}
}

function printHelp() {
  console.log([
    'twfoxtetrio installer (Windows / Linux / macOS)',
    '',
    'Usage:',
    '  node scripts/install.js [--path <tetrio-dir-or-asar>]',
    '  node scripts/install.js --uninstall [--path <tetrio-dir-or-asar>]',
    '  node scripts/install.js --status [--path <tetrio-dir-or-asar>]',
    '  node scripts/install.js --locate [--path <tetrio-dir-or-asar>]'
  ].join('\n'));
}

const MAIN_MOD_START_MARKER = '// === TWFOXTETRIO MAIN MOD START ===';
const MAIN_MOD_END_MARKER = '// === TWFOXTETRIO MAIN MOD END ===';

function registerTwfoxMainIpc(deps) {
  const d = deps || {};
  const ipcMain = d.ipcMain;
  const app = d.app;
  const shell = d.shell;
  const session = d.session;
  const net = d.net;
  const BrowserWindow = d.BrowserWindow;
  const https = d.https;
  const fs = d.fs;
  const path = d.path;
  const cp = d.cp;
  const cryptoMod = d.crypto || null;
  const ResponseCtor = d.Response || (typeof Response !== 'undefined' ? Response : null);
  const processRef = d.processRef || process;
  if (!ipcMain || !https || !fs || !path) return;

  const SELF_UPDATE_RAW_BASE = 'https://raw.githubusercontent.com/Foxcrack/twfoxtetrio/main/';
  const OFFLINE_CACHE_MAX_ASSET_BYTES = 24 * 1024 * 1024;
  const OFFLINE_CACHE_MAX_BGM_BYTES = 4 * 1024 * 1024;
  const MAX_CONCURRENT_CACHE_WRITES = 4;
  const OFFLINE_CONFIRM_DELAY_MS =
    d.offlineConfirmDelayMs !== undefined && Number(d.offlineConfirmDelayMs) >= 0
      ? Number(d.offlineConfirmDelayMs)
      : 1500;
  const MANIFEST_DEBOUNCE_MS =
    d.manifestDebounceMs !== undefined && Number(d.manifestDebounceMs) >= 0
      ? Number(d.manifestDebounceMs)
      : 600;
  let activeCacheWrites = 0;
  let manifestSaveTimer = null;
  const offlineState = {
    offlineMode: false,
    bootedOffline: false,
    handlerRegistered: false,
    manifestLoaded: false,
    reconnectGraceUntil: 0,
    manifest: { assets: {}, byPath: {}, api: {}, apiFiles: {}, updatedAt: 0 }
  };

  function writeFileAsync(targetPath, data) {
    if (fs.promises && typeof fs.promises.writeFile === 'function') {
      return fs.promises.writeFile(targetPath, data).catch(() => {});
    }
    try {
      fs.writeFileSync(targetPath, data);
    } catch (_) {}
    return Promise.resolve();
  }

  function unlinkFileAsync(targetPath) {
    if (fs.promises && typeof fs.promises.unlink === 'function') {
      return fs.promises.unlink(targetPath).catch(() => {});
    }
    try {
      if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath);
    } catch (_) {}
    return Promise.resolve();
  }

  function isAbortLikeError(err) {
    if (!err) return false;
    const name = err.name ? String(err.name) : '';
    const msg = err.message ? String(err.message) : String(err);
    return name === 'AbortError' || /ERR_ABORTED|aborted|canceled|cancelled/i.test(msg);
  }

  function resolveOfflineCacheRoot() {
    if (d.offlineCacheDir) return String(d.offlineCacheDir);
    if (app && typeof app.getPath === 'function') {
      try {
        return path.join(app.getPath('userData'), 'foxmod-offline-cache');
      } catch (_) {}
    }
    return '';
  }

  function hashOfflineKey(rawKey) {
    const str = String(rawKey || '/');
    if (cryptoMod && typeof cryptoMod.createHash === 'function') {
      return cryptoMod.createHash('sha256').update(str).digest('hex').slice(0, 32);
    }
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return 'k_' + h.toString(16) + '_' + str.length;
  }

  function ensureOfflineDirs() {
    const rootDir = resolveOfflineCacheRoot();
    if (!rootDir) return '';
    fs.mkdirSync(path.join(rootDir, 'assets'), { recursive: true });
    fs.mkdirSync(path.join(rootDir, 'api'), { recursive: true });
    return rootDir;
  }

  function loadOfflineManifest() {
    if (offlineState.manifestLoaded) return offlineState.manifest;
    offlineState.manifestLoaded = true;
    const rootDir = resolveOfflineCacheRoot();
    if (!rootDir) return offlineState.manifest;
    const manifestPath = path.join(rootDir, 'manifest.json');
    try {
      if (fs.existsSync(manifestPath)) {
        const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          offlineState.manifest = {
            assets: parsed.assets && typeof parsed.assets === 'object' ? parsed.assets : {},
            byPath: parsed.byPath && typeof parsed.byPath === 'object' ? parsed.byPath : {},
            api: parsed.api && typeof parsed.api === 'object' ? parsed.api : {},
            apiFiles: parsed.apiFiles && typeof parsed.apiFiles === 'object' ? parsed.apiFiles : {},
            updatedAt: Number(parsed.updatedAt) || 0
          };
        }
      }
    } catch (_) {}
    return offlineState.manifest;
  }

  function saveOfflineManifest() {
    const rootDir = ensureOfflineDirs();
    if (!rootDir) return;
    try {
      offlineState.manifest.updatedAt = Date.now();
      const manifestPath = path.join(rootDir, 'manifest.json');
      const raw = JSON.stringify(offlineState.manifest);
      if (fs.promises && typeof fs.promises.writeFile === 'function') {
        fs.promises.writeFile(manifestPath, raw, 'utf8').catch(() => {});
      } else {
        fs.writeFileSync(manifestPath, raw, 'utf8');
      }
    } catch (_) {}
  }

  function scheduleSaveOfflineManifest() {
    if (MANIFEST_DEBOUNCE_MS === 0) {
      saveOfflineManifest();
      return;
    }
    if (manifestSaveTimer) return;
    manifestSaveTimer = setTimeout(() => {
      manifestSaveTimer = null;
      saveOfflineManifest();
    }, MANIFEST_DEBOUNCE_MS);
    if (manifestSaveTimer && typeof manifestSaveTimer.unref === 'function') {
      manifestSaveTimer.unref();
    }
  }

  if (app && typeof app.on === 'function') {
    app.on('before-quit', () => {
      if (manifestSaveTimer) {
        clearTimeout(manifestSaveTimer);
        manifestSaveTimer = null;
        try {
          const rootDir = ensureOfflineDirs();
          if (rootDir) {
            offlineState.manifest.updatedAt = Date.now();
            fs.writeFileSync(path.join(rootDir, 'manifest.json'), JSON.stringify(offlineState.manifest), 'utf8');
          }
        } catch (_) {}
      }
    });
  }

  function isCacheableTetrioAssetPath(pathname) {
    const p = String(pathname || '/');
    if (p.startsWith('/api/') || p.startsWith('/ribbon')) return false;
    if (p === '/' || p === '/index.html' || p === '/bootstrap.js' || p === '/favicon.ico') return true;
    return (
      p.startsWith('/js/') ||
      p.startsWith('/css/') ||
      p.startsWith('/res/') ||
      p.startsWith('/sfx/') ||
      p.startsWith('/fonts/') ||
      p.startsWith('/about/')
    );
  }

  function getCacheableApiSlot(pathname) {
    if (pathname === '/api/server/environment') return 'environment';
    if (pathname === '/api/users/me') return 'user_me';
    if (pathname === '/api/records/me') return 'records_me';
    if (pathname === '/api/achievements/me') return 'achievements_me';
    return null;
  }

  function extractBuildIdFromManifest(m) {
    try {
      const rawUrl = m && m.byPath && m.byPath['/js/tetrio.js'];
      const match = /[?&]hv=[^.&#]*\.[^.&#]*\.([^&#]+)/.exec(String(rawUrl || ''));
      return match ? decodeURIComponent(match[1]) : 'offline-local';
    } catch (_) {
      return 'offline-local';
    }
  }

  function encodeMsgpack(value) {
    const out = [];
    let nextRecId = 0;

    function pushUint16(n) {
      out.push((n >>> 8) & 0xff, n & 0xff);
    }

    function pushUint32(n) {
      out.push((n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
    }

    function writeStr(str) {
      const bytes = Buffer.from(String(str), 'utf8');
      const len = bytes.length;
      if (len <= 31) {
        out.push(0xa0 | len);
      } else if (len <= 0xff) {
        out.push(0xd9, len);
      } else if (len <= 0xffff) {
        out.push(0xda);
        pushUint16(len);
      } else {
        out.push(0xdb);
        pushUint32(len);
      }
      for (let i = 0; i < len; i++) out.push(bytes[i]);
    }

    function writeVal(val) {
      if (val === null || val === undefined) {
        out.push(0xc0);
        return;
      }
      const t = typeof val;
      if (t === 'boolean') {
        out.push(val ? 0xc3 : 0xc2);
        return;
      }
      if (t === 'number') {
        if (Number.isInteger(val) && val >= -2147483648 && val <= 0xffffffff) {
          if (val >= 0) {
            if (val <= 0x7f) out.push(val);
            else if (val <= 0xff) out.push(0xcc, val);
            else if (val <= 0xffff) { out.push(0xcd); pushUint16(val); }
            else { out.push(0xce); pushUint32(val); }
          } else if (val >= -32) {
            out.push(val & 0xff);
          } else if (val >= -128) {
            out.push(0xd0, val & 0xff);
          } else if (val >= -32768) {
            out.push(0xd1);
            pushUint16(val & 0xffff);
          } else {
            out.push(0xd2);
            pushUint32(val >>> 0);
          }
          return;
        }
        const fbuf = Buffer.allocUnsafe(8);
        fbuf.writeDoubleBE(Number.isFinite(val) ? val : 0, 0);
        out.push(0xcb);
        for (let i = 0; i < 8; i++) out.push(fbuf[i]);
        return;
      }
      if (t === 'string') {
        writeStr(val);
        return;
      }
      if (Array.isArray(val)) {
        const len = val.length;
        if (len <= 15) out.push(0x90 | len);
        else if (len <= 0xffff) { out.push(0xdc); pushUint16(len); }
        else { out.push(0xdd); pushUint32(len); }
        for (let i = 0; i < len; i++) writeVal(val[i] === undefined ? null : val[i]);
        return;
      }
      if (t === 'object') {
        const keys = Object.keys(val).filter((k) => {
          const v = val[k];
          return v !== undefined && typeof v !== 'function' && typeof v !== 'symbol';
        });
        const len = keys.length;
        const recId = nextRecId++ & 0x3f;
        out.push(0xd4, 0x72, 0x40 | recId);
        if (len <= 15) out.push(0x90 | len);
        else if (len <= 0xffff) { out.push(0xdc); pushUint16(len); }
        else { out.push(0xdd); pushUint32(len); }
        for (let i = 0; i < len; i++) writeStr(keys[i]);
        for (let i = 0; i < len; i++) writeVal(val[keys[i]]);
        return;
      }
      out.push(0xc0);
    }

    writeVal(value);
    return Buffer.from(out);
  }

  function sanitizeUserMePayload(payload) {
    if (!payload || typeof payload !== 'object') return payload;
    let copy;
    try {
      copy = JSON.parse(JSON.stringify(payload));
    } catch (_) {
      return null;
    }
    const sensitive = ['email', 'totp', 'token', 'session', 'password', 'connections'];
    for (const k of sensitive) {
      if (Object.prototype.hasOwnProperty.call(copy, k)) delete copy[k];
    }
    if (copy.user && typeof copy.user === 'object') {
      for (const k of sensitive) {
        if (Object.prototype.hasOwnProperty.call(copy.user, k)) delete copy.user[k];
      }
    }
    return copy;
  }

  function buildOfflineApiPayload(method, pathname) {
    const m = loadOfflineManifest();
    const upper = String(method || 'GET').toUpperCase();
    const cleanPath = String(pathname || '/');
    const apiCache = m.api || {};

    if (upper === 'GET' && cleanPath === '/api/server/environment') {
      if (apiCache.environment && typeof apiCache.environment === 'object') {
        return { status: 200, body: apiCache.environment };
      }
      return {
        status: 200,
        body: {
          success: true,
          vx: 'AAAAAAAAAAAAAAAAAAAAAA==',
          stats: { players: 0, gamesplayed: 0, gametime: 0 },
          signature: {
            version: 1,
            client: { build: { id: extractBuildIdFromManifest(m) } }
          }
        }
      };
    }
    if (upper === 'GET' && cleanPath === '/api/users/me') {
      if (apiCache.user_me && typeof apiCache.user_me === 'object' && apiCache.user_me.user) {
        return { status: 200, body: sanitizeUserMePayload(apiCache.user_me) };
      }
      return {
        status: 200,
        body: {
          success: true,
          user: {
            _id: '000000000000000000000000',
            username: 'OFFLINE-FOX',
            role: 'anon',
            xp: 0,
            country: null,
            privacy_showcounty: false,
            bannedstatus: 'ok',
            warnings: [],
            badges: [],
            ar: 0,
            ar_counts: {},
            thanked: false,
            league: {
              gamesplayed: 0,
              gameswon: 0,
              tr: -1,
              glicko: 1500,
              rd: 500,
              rank: 'z',
              bestrank: 'z',
              standing: -1
            },
            records: {},
            zen: { level: 1, score: 0 },
            zenith: {}
          }
        }
      };
    }
    if (upper === 'POST' && cleanPath === '/api/users/anonymousJoin') {
      return {
        status: 200,
        body: {
          success: true,
          token: 'offline-local',
          userid: '000000000000000000000000',
          newname: true
        }
      };
    }
    if (upper === 'GET' && cleanPath === '/api/records/me') {
      if (apiCache.records_me && typeof apiCache.records_me === 'object') {
        return { status: 200, body: apiCache.records_me };
      }
      return { status: 200, body: { success: true, records: {} } };
    }
    if (
      (upper === 'POST' &&
        (cleanPath === '/api/games/anchor' ||
          cleanPath === '/api/games/zen' ||
          cleanPath === '/api/users/setPreferences')) ||
      (upper === 'GET' && cleanPath === '/api/achievements/me')
    ) {
      return { status: 200, body: { success: true } };
    }
    if (upper === 'POST' && cleanPath === '/api/games/submit') {
      return {
        status: 200,
        body: { success: false, error: { msg: 'Score not saved (no WiFi)' } }
      };
    }
    return {
      status: 200,
      body: { success: false, error: { msg: 'Offline mode — local Solo & Config only' } }
    };
  }

  function findCachedAssetEntry(urlObj) {
    const m = loadOfflineManifest();
    const pathname = urlObj.pathname || '/';
    const exactKey = pathname + (urlObj.search || '');
    const entry =
      (m.assets && m.assets[exactKey]) ||
      (m.byPath && m.byPath[pathname] && m.assets && m.assets[m.byPath[pathname]]) ||
      (pathname === '/' ? (m.assets && m.assets['/index.html']) || (m.byPath && m.byPath['/index.html'] && m.assets[m.byPath['/index.html']]) : null) ||
      null;
    if (!entry || !entry.file) return null;
    const rootDir = resolveOfflineCacheRoot();
    if (!rootDir) return null;
    const filePath = path.join(rootDir, 'assets', path.basename(entry.file));
    if (!fs.existsSync(filePath)) return null;
    return { entry, filePath };
  }

  function hasOfflineBootCache() {
    try {
      const m = loadOfflineManifest();
      const hasRoot = Boolean(findCachedAssetEntry(new URL('https://tetr.io/')));
      const hasClientJs = Boolean(findCachedAssetEntry(new URL('https://tetr.io/js/tetrio.js')));
      const hasEnv = Boolean((m.api && m.api.environment) || (m.apiFiles && m.apiFiles.environment));
      return hasRoot && (hasClientJs || hasEnv);
    } catch (_) {
      return false;
    }
  }

  function isAssetAlreadyCached(urlObj) {
    try {
      const m = loadOfflineManifest();
      const pathname = urlObj.pathname || '/';
      const exactKey = pathname + (urlObj.search || '');
      const entry = m.assets && m.assets[exactKey];
      if (!entry || !entry.file) return false;
      const rootDir = resolveOfflineCacheRoot();
      if (!rootDir) return false;
      return fs.existsSync(path.join(rootDir, 'assets', path.basename(entry.file)));
    } catch (_) {
      return false;
    }
  }

  function cacheAssetBuffer(urlObj, contentType, buf) {
    if (!buf || buf.length === 0 || buf.length > OFFLINE_CACHE_MAX_ASSET_BYTES) return Promise.resolve();
    const rootDir = ensureOfflineDirs();
    if (!rootDir) return Promise.resolve();
    const pathname = urlObj.pathname || '/';
    const exactKey = pathname + (urlObj.search || '');
    const fileName = hashOfflineKey(exactKey) + '.bin';
    const targetFile = path.join(rootDir, 'assets', fileName);
    return writeFileAsync(targetFile, buf).then(() => {
      try {
        const m = loadOfflineManifest();
        const prevKey = m.byPath && m.byPath[pathname];
        if (prevKey && prevKey !== exactKey && m.assets && m.assets[prevKey]) {
          const oldFile = m.assets[prevKey].file;
          delete m.assets[prevKey];
          if (oldFile && oldFile !== fileName) {
            unlinkFileAsync(path.join(rootDir, 'assets', path.basename(oldFile)));
          }
        }
        m.assets[exactKey] = {
          file: fileName,
          contentType: String(contentType || 'application/octet-stream'),
          pathname,
          size: buf.length,
          updatedAt: Date.now()
        };
        m.byPath[pathname] = exactKey;
        scheduleSaveOfflineManifest();
      } catch (_) {}
    });
  }

  function cacheApiPayload(slot, contentType, rawBuf) {
    if (!slot || !rawBuf || rawBuf.length === 0) return Promise.resolve();
    const ct = String(contentType || '').toLowerCase();
    const m = loadOfflineManifest();
    if (ct.includes('json')) {
      try {
        let parsed = JSON.parse(rawBuf.toString('utf8'));
        if (slot === 'user_me') {
          parsed = sanitizeUserMePayload(parsed);
        }
        if (!parsed || typeof parsed !== 'object') return Promise.resolve();
        m.api[slot] = parsed;
        scheduleSaveOfflineManifest();
      } catch (_) {}
      return Promise.resolve();
    }
    const rootDir = ensureOfflineDirs();
    if (!rootDir) return Promise.resolve();
    const fileName = String(slot).replace(/[^a-z0-9_-]/gi, '_') + '.bin';
    return writeFileAsync(path.join(rootDir, 'api', fileName), rawBuf).then(() => {
      try {
        const curBuildId = slot === 'environment' ? extractBuildIdFromManifest(m) : '';
        const meta = {
          file: fileName,
          contentType: String(contentType || 'application/vnd.osk.theorypack'),
          size: rawBuf.length,
          updatedAt: Date.now()
        };
        if (curBuildId && curBuildId !== 'offline-local') meta.buildId = curBuildId;
        m.apiFiles[slot] = meta;
        scheduleSaveOfflineManifest();
      } catch (_) {}
    });
  }

  function findCachedApiBinary(slot) {
    if (!slot) return null;
    const m = loadOfflineManifest();
    const entry = m.apiFiles && m.apiFiles[slot];
    if (!entry || !entry.file) return null;
    const rootDir = resolveOfflineCacheRoot();
    if (!rootDir) return null;
    const filePath = path.join(rootDir, 'api', path.basename(entry.file));
    if (!fs.existsSync(filePath)) return null;
    return { entry, filePath };
  }

  function notifyWindowsOfflineChanged() {
    if (!BrowserWindow || typeof BrowserWindow.getAllWindows !== 'function') return;
    const payload = getOfflineStatusSnapshot();
    try {
      for (const win of BrowserWindow.getAllWindows()) {
        if (win && win.webContents && typeof win.webContents.send === 'function') {
          win.webContents.send('twfoxtetrio-offline-changed', payload);
        }
      }
    } catch (_) {}
  }

  function getOfflineStatusSnapshot() {
    const m = loadOfflineManifest();
    return {
      ok: true,
      offlineMode: offlineState.offlineMode,
      bootedOffline: offlineState.bootedOffline,
      hasCache: hasOfflineBootCache(),
      cachedFiles: Object.keys(m.assets || {}).length,
      cachedAt: Number(m.updatedAt) || 0
    };
  }

  function serveOfflineProtocolResponse(method, urlObj, request) {
    const pathname = urlObj.pathname || '/';
    if (pathname.startsWith('/api/')) {
      let acceptHeader = '';
      try {
        if (request && request.headers && typeof request.headers.get === 'function') {
          acceptHeader = String(request.headers.get('accept') || '').toLowerCase();
        }
      } catch (_) {}
      const wantsTheorypack = acceptHeader.includes('application/vnd.osk.theorypack');
      const slot = String(method || 'GET').toUpperCase() === 'GET' ? getCacheableApiSlot(pathname) : null;
      if (slot) {
        const binHit = findCachedApiBinary(slot);
        const curBuildId = slot === 'environment' ? extractBuildIdFromManifest(loadOfflineManifest()) : '';
        const buildMismatch =
          slot === 'environment' &&
          binHit &&
          binHit.entry.buildId &&
          curBuildId &&
          binHit.entry.buildId !== curBuildId;
        if (
          binHit &&
          !buildMismatch &&
          (wantsTheorypack || !String(binHit.entry.contentType || '').toLowerCase().includes('theorypack'))
        ) {
          try {
            const rawBuf = fs.readFileSync(binHit.filePath);
            return new ResponseCtor(rawBuf, {
              status: 200,
              headers: {
                'content-type': binHit.entry.contentType || 'application/vnd.osk.theorypack',
                'cache-control': 'no-store'
              }
            });
          } catch (_) {}
        }
      }
      const apiRes = buildOfflineApiPayload(method, pathname);
      if (wantsTheorypack) {
        return new ResponseCtor(encodeMsgpack(apiRes.body), {
          status: apiRes.status,
          headers: {
            'content-type': 'application/vnd.osk.theorypack',
            'cache-control': 'no-store'
          }
        });
      }
      return new ResponseCtor(JSON.stringify(apiRes.body), {
        status: apiRes.status,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store'
        }
      });
    }
    if (pathname.startsWith('/ribbon')) {
      return new ResponseCtor('Offline mode', {
        status: 503,
        headers: { 'content-type': 'text/plain; charset=utf-8' }
      });
    }
    const found = findCachedAssetEntry(urlObj);
    if (found) {
      try {
        const buf = fs.readFileSync(found.filePath);
        return new ResponseCtor(buf, {
          status: 200,
          headers: {
            'content-type': found.entry.contentType || 'application/octet-stream',
            'cache-control': 'no-store'
          }
        });
      } catch (_) {}
    }
    if (pathname === '/about/homebanner.html') {
      return new ResponseCtor('<!-- offline -->', {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store'
        }
      });
    }
    if (pathname === '/about/patchnotes/notes.json') {
      return new ResponseCtor('{}', {
        status: 200,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store'
        }
      });
    }
    return new ResponseCtor('', {
      status: 404,
      headers: { 'content-type': 'text/plain; charset=utf-8' }
    });
  }

  async function handleTetrioHttpsRequest(request) {
    const netFetch = (net && typeof net.fetch === 'function') ? net.fetch.bind(net) : null;
    let urlObj;
    try {
      urlObj = new URL(String((request && request.url) || ''));
    } catch (_) {
      return netFetch ? netFetch(request, { bypassCustomProtocolHandlers: true }) : new ResponseCtor('', { status: 400 });
    }

    if (urlObj.hostname !== 'tetr.io') {
      return netFetch ? netFetch(request, { bypassCustomProtocolHandlers: true }) : new ResponseCtor('', { status: 502 });
    }

    const method = String((request && request.method) || 'GET').toUpperCase();
    const pathname = urlObj.pathname || '/';

    if (offlineState.offlineMode) {
      return serveOfflineProtocolResponse(method, urlObj, request);
    }

    try {
      const res = await netFetch(request, { bypassCustomProtocolHandlers: true });
      if (res && res.ok && method === 'GET' && typeof res.clone === 'function') {
        const hasRange =
          request && request.headers && typeof request.headers.get === 'function' && Boolean(request.headers.get('range'));
        const contentType =
          res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-type') : '';
        const apiSlot = getCacheableApiSlot(pathname);
        if (apiSlot && activeCacheWrites < MAX_CONCURRENT_CACHE_WRITES) {
          activeCacheWrites += 1;
          const clonedApi = res.clone();
          Promise.resolve(clonedApi.arrayBuffer())
            .then((ab) => cacheApiPayload(apiSlot, contentType || 'application/vnd.osk.theorypack', Buffer.from(ab)))
            .catch(() => {})
            .finally(() => {
              activeCacheWrites = Math.max(0, activeCacheWrites - 1);
            });
        } else if (!hasRange && isCacheableTetrioAssetPath(pathname)) {
          const isRootDoc = pathname === '/' || pathname === '/index.html';
          const contentLenRaw =
            res.headers && typeof res.headers.get === 'function' ? Number(res.headers.get('content-length') || 0) : 0;
          const tooLargeBgm = pathname.startsWith('/res/bgm/') && contentLenRaw > OFFLINE_CACHE_MAX_BGM_BYTES;
          const alreadyCached = !isRootDoc && isAssetAlreadyCached(urlObj);
          if (!tooLargeBgm && !alreadyCached && activeCacheWrites < MAX_CONCURRENT_CACHE_WRITES) {
            activeCacheWrites += 1;
            const clonedAsset = res.clone();
            Promise.resolve(clonedAsset.arrayBuffer())
              .then((ab) => {
                const buf = Buffer.from(ab);
                if (pathname.startsWith('/res/bgm/') && buf.length > OFFLINE_CACHE_MAX_BGM_BYTES) return;
                return cacheAssetBuffer(urlObj, contentType || 'application/octet-stream', buf);
              })
              .catch(() => {})
              .finally(() => {
                activeCacheWrites = Math.max(0, activeCacheWrites - 1);
              });
          }
        }
      }
      return res;
    } catch (err) {
      if (isAbortLikeError(err)) {
        throw err;
      }
      const isRootNav = pathname === '/' || pathname === '/index.html';
      if (Date.now() < offlineState.reconnectGraceUntil && netFetch) {
        await new Promise((r) => setTimeout(r, 250));
        try {
          return await netFetch(request, { bypassCustomProtocolHandlers: true });
        } catch (retryErr) {
          if (isAbortLikeError(retryErr) || !isRootNav) {
            throw retryErr;
          }
        }
      }
      if (!hasOfflineBootCache()) {
        throw err;
      }
      if (netFetch && OFFLINE_CONFIRM_DELAY_MS > 0) {
        await new Promise((r) => setTimeout(r, OFFLINE_CONFIRM_DELAY_MS));
        try {
          return await netFetch(request, { bypassCustomProtocolHandlers: true });
        } catch (confirmErr) {
          if (isAbortLikeError(confirmErr)) {
            throw confirmErr;
          }
        }
      }
      if (!isRootNav) {
        const probe = await probeLiveWifi();
        if (probe && probe.online) {
          throw err;
        }
      }
      const prevMode = offlineState.offlineMode;
      offlineState.offlineMode = true;
      if (method === 'GET' && isRootNav) {
        offlineState.bootedOffline = true;
      }
      if (!prevMode) {
        notifyWindowsOfflineChanged();
      }
      return serveOfflineProtocolResponse(method, urlObj, request);
    }
  }

  d.handleTetrioHttpsRequest = handleTetrioHttpsRequest;

  function registerOfflineProtocol() {
    if (offlineState.handlerRegistered) return;
    if (!session || !session.defaultSession || !session.defaultSession.protocol || typeof session.defaultSession.protocol.handle !== 'function') {
      return;
    }
    if (!net || typeof net.fetch !== 'function' || !ResponseCtor) return;
    offlineState.handlerRegistered = true;
    session.defaultSession.protocol.handle('https', handleTetrioHttpsRequest);
  }

  if (app && typeof app.isReady === 'function' && app.isReady()) {
    registerOfflineProtocol();
  } else if (app && typeof app.whenReady === 'function') {
    Promise.resolve(app.whenReady())
      .then(() => registerOfflineProtocol())
      .catch(() => {});
  } else if (session && net) {
    registerOfflineProtocol();
  }

  function probeLiveWifi() {
    const probeTimeoutMs =
      d.wifiProbeTimeoutMs !== undefined && Number(d.wifiProbeTimeoutMs) > 0
        ? Number(d.wifiProbeTimeoutMs)
        : 4500;
    return new Promise((resolve) => {
      let settled = false;
      let timer = null;
      function finish(result) {
        if (settled) return;
        settled = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        resolve(result);
      }
      timer = setTimeout(() => finish({ online: false, status: 0 }), probeTimeoutMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
      try {
        const req = https.get(
          'https://tetr.io/api/server/environment',
          {
            headers: {
              Accept: 'application/json',
              'User-Agent': 'twfoxtetrio-desktop',
              'Cache-Control': 'no-cache'
            }
          },
          (res) => {
            const status = Number(res && res.statusCode) || 0;
            if (res && typeof res.resume === 'function') res.resume();
            finish({ online: status >= 200 && status < 500, status });
          }
        );
        if (req && typeof req.on === 'function') {
          req.on('error', () => finish({ online: false, status: 0 }));
        }
        if (req && typeof req.setTimeout === 'function') {
          req.setTimeout(probeTimeoutMs, () => {
            try { req.destroy(); } catch (_) {}
            finish({ online: false, status: 0 });
          });
        }
      } catch (_) {
        finish({ online: false, status: 0 });
      }
    });
  }

  ipcMain.handle('twfoxtetrio-offline-status', () => getOfflineStatusSnapshot());

  ipcMain.handle('twfoxtetrio-check-wifi', async () => {
    const probe = await probeLiveWifi();
    return Object.assign({}, getOfflineStatusSnapshot(), { online: probe.online, status: probe.status });
  });

  ipcMain.handle('twfoxtetrio-reconnect-online', async (ev, opts) => {
    const o = opts && typeof opts === 'object' ? opts : {};
    if (!o.force) {
      const probe = await probeLiveWifi();
      if (!probe.online) {
        return Object.assign({}, getOfflineStatusSnapshot(), {
          ok: false,
          online: false,
          error: 'No WiFi connection'
        });
      }
    }
    offlineState.offlineMode = false;
    offlineState.bootedOffline = false;
    offlineState.reconnectGraceUntil = Date.now() + 8000;
    if (session && session.defaultSession && typeof session.defaultSession.closeAllConnections === 'function') {
      try {
        await session.defaultSession.closeAllConnections();
      } catch (_) {}
    }
    notifyWindowsOfflineChanged();
    if (!o.noNavigate) {
      const targetWin =
        d.targetWindow ||
        (ev && ev.sender && BrowserWindow && typeof BrowserWindow.fromWebContents === 'function'
          ? BrowserWindow.fromWebContents(ev.sender)
          : null) ||
        (BrowserWindow && typeof BrowserWindow.getAllWindows === 'function' ? BrowserWindow.getAllWindows()[0] : null);
      if (targetWin) {
        try {
          const curUrl =
            targetWin.webContents && typeof targetWin.webContents.getURL === 'function'
              ? String(targetWin.webContents.getURL() || '')
              : '';
          if (
            curUrl.startsWith('https://tetr.io') &&
            targetWin.webContents &&
            typeof targetWin.webContents.reloadIgnoringCache === 'function'
          ) {
            targetWin.webContents.reloadIgnoringCache();
          } else if (typeof targetWin.loadURL === 'function') {
            targetWin.loadURL('https://tetr.io/');
          }
        } catch (_) {}
      }
    }
    return Object.assign({}, getOfflineStatusSnapshot(), { ok: true, online: true });
  });

  ipcMain.handle('twfoxtetrio-enter-offline', async (ev) => {
    if (!hasOfflineBootCache()) {
      return Object.assign({}, getOfflineStatusSnapshot(), {
        ok: false,
        error: 'Offline cache is empty — open TETR.IO once with internet first'
      });
    }
    offlineState.offlineMode = true;
    offlineState.bootedOffline = true;
    notifyWindowsOfflineChanged();
    const targetWin =
      d.targetWindow ||
      (ev && ev.sender && BrowserWindow && typeof BrowserWindow.fromWebContents === 'function'
        ? BrowserWindow.fromWebContents(ev.sender)
        : null) ||
      (BrowserWindow && typeof BrowserWindow.getAllWindows === 'function' ? BrowserWindow.getAllWindows()[0] : null);
    if (targetWin && typeof targetWin.loadURL === 'function') {
      try {
        targetWin.loadURL('https://tetr.io/');
      } catch (_) {}
    }
    return Object.assign({}, getOfflineStatusSnapshot(), { ok: true });
  });

  function buildWindowsUpdaterPs1() {
    return [
      'param([string]$ConfigPath)',
      "$ErrorActionPreference = 'Stop'",
      'try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}',
      '$cfg = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json',
      "$isEs = ($cfg.locale -eq 'es')",
      "$targetVer = if ($cfg.targetVersion) { ' v' + [string]$cfg.targetVersion } else { '' }",
      "$logPath = if ($cfg.logPath) { [string]$cfg.logPath } else { Join-Path ([string]$cfg.workDir) 'updater.log' }",
      '',
      'function Tr([string]$es, [string]$en) {',
      '  if ($isEs) { return $es }',
      '  return $en',
      '}',
      'function Write-Log([string]$line) {',
      '  try {',
      '    $ts = [DateTime]::Now.ToString("yyyy-MM-dd HH:mm:ss.fff")',
      '    [System.IO.File]::AppendAllText($logPath, "[$ts] $line`r`n", (New-Object System.Text.UTF8Encoding($false)))',
      '  } catch {}',
      '}',
      'Write-Log "Updater starting (PID=$PID, config=$ConfigPath)"',
      '',
      'Add-Type -AssemblyName System.Windows.Forms',
      'Add-Type -AssemblyName System.Drawing',
      '[System.Windows.Forms.Application]::EnableVisualStyles()',
      '',
      '$form = New-Object System.Windows.Forms.Form',
      "$form.Text = Tr 'Actualizador FOXMOD' 'FOXMOD Updater'",
      '$form.Size = New-Object System.Drawing.Size(468, 242)',
      "$form.StartPosition = 'CenterScreen'",
      "$form.FormBorderStyle = 'FixedDialog'",
      '$form.MaximizeBox = $false',
      '$form.MinimizeBox = $true',
      '$form.TopMost = $true',
      '$form.BackColor = [System.Drawing.Color]::FromArgb(22, 17, 27)',
      '$form.ForeColor = [System.Drawing.Color]::FromArgb(244, 238, 250)',
      '',
      '$titleLabel = New-Object System.Windows.Forms.Label',
      '$titleLabel.Location = New-Object System.Drawing.Point(22, 18)',
      '$titleLabel.Size = New-Object System.Drawing.Size(350, 28)',
      "$titleLabel.Font = New-Object System.Drawing.Font('Segoe UI', 12.5, [System.Drawing.FontStyle]::Bold)",
      '$titleLabel.ForeColor = [System.Drawing.Color]::FromArgb(255, 123, 28)',
      '$titleLabel.Text = Tr "ACTUALIZADOR FOXMOD$targetVer" "FOXMOD UPDATER$targetVer"',
      '$form.Controls.Add($titleLabel)',
      '',
      '$pctLabel = New-Object System.Windows.Forms.Label',
      '$pctLabel.Location = New-Object System.Drawing.Point(362, 18)',
      '$pctLabel.Size = New-Object System.Drawing.Size(76, 28)',
      "$pctLabel.Font = New-Object System.Drawing.Font('Consolas', 12, [System.Drawing.FontStyle]::Bold)",
      "$pctLabel.TextAlign = 'MiddleRight'",
      '$pctLabel.ForeColor = [System.Drawing.Color]::FromArgb(255, 227, 200)',
      "$pctLabel.Text = '0%'",
      '$form.Controls.Add($pctLabel)',
      '',
      '$statusLabel = New-Object System.Windows.Forms.Label',
      '$statusLabel.Location = New-Object System.Drawing.Point(22, 54)',
      '$statusLabel.Size = New-Object System.Drawing.Size(416, 40)',
      "$statusLabel.Font = New-Object System.Drawing.Font('Segoe UI', 9.5)",
      '$statusLabel.ForeColor = [System.Drawing.Color]::FromArgb(214, 200, 224)',
      "$statusLabel.Text = Tr 'Cerrando TETR.IO Desktop...' 'Closing TETR.IO Desktop...'",
      '$form.Controls.Add($statusLabel)',
      '',
      '$trackPanel = New-Object System.Windows.Forms.Panel',
      '$trackPanel.Location = New-Object System.Drawing.Point(22, 102)',
      '$trackPanel.Size = New-Object System.Drawing.Size(416, 24)',
      '$trackPanel.BackColor = [System.Drawing.Color]::FromArgb(42, 32, 48)',
      "$trackPanel.BorderStyle = 'FixedSingle'",
      '$form.Controls.Add($trackPanel)',
      '',
      '$fillPanel = New-Object System.Windows.Forms.Panel',
      '$fillPanel.Location = New-Object System.Drawing.Point(0, 0)',
      '$fillPanel.Size = New-Object System.Drawing.Size(0, 22)',
      '$fillPanel.BackColor = [System.Drawing.Color]::FromArgb(255, 123, 28)',
      '$trackPanel.Controls.Add($fillPanel)',
      '',
      '$okBtn = New-Object System.Windows.Forms.Button',
      '$okBtn.Location = New-Object System.Drawing.Point(214, 150)',
      '$okBtn.Size = New-Object System.Drawing.Size(96, 36)',
      "$okBtn.Font = New-Object System.Drawing.Font('Segoe UI', 9.5, [System.Drawing.FontStyle]::Bold)",
      "$okBtn.FlatStyle = 'Flat'",
      '$okBtn.FlatAppearance.BorderColor = [System.Drawing.Color]::FromArgb(90, 74, 108)',
      '$okBtn.BackColor = [System.Drawing.Color]::FromArgb(44, 34, 54)',
      '$okBtn.ForeColor = [System.Drawing.Color]::FromArgb(232, 224, 240)',
      "$okBtn.Text = 'OK'",
      '$okBtn.Visible = $false',
      '$okBtn.Enabled = $false',
      '$form.Controls.Add($okBtn)',
      '',
      '$openBtn = New-Object System.Windows.Forms.Button',
      '$openBtn.Location = New-Object System.Drawing.Point(318, 150)',
      '$openBtn.Size = New-Object System.Drawing.Size(120, 36)',
      "$openBtn.Font = New-Object System.Drawing.Font('Segoe UI', 9.5, [System.Drawing.FontStyle]::Bold)",
      "$openBtn.FlatStyle = 'Flat'",
      '$openBtn.FlatAppearance.BorderSize = 0',
      '$openBtn.BackColor = [System.Drawing.Color]::FromArgb(255, 123, 28)',
      '$openBtn.ForeColor = [System.Drawing.Color]::FromArgb(26, 14, 8)',
      "$openBtn.Text = Tr 'Abrir TETR.IO' 'Open TETR.IO'",
      '$openBtn.Visible = $false',
      '$openBtn.Enabled = $false',
      '$form.Controls.Add($openBtn)',
      '',
      '$sync = [hashtable]::Synchronized(@{',
      '  Percent = 2',
      '  Status = $statusLabel.Text',
      '  Done = $false',
      '  Success = $false',
      "  Error = ''",
      "  InstalledVersion = ''",
      '})',
      '',
      '$workerScript = {',
      '  param($cfg, $sync)',
      "  $ErrorActionPreference = 'Stop'",
      "  $isEs = ($cfg.locale -eq 'es')",
      "  $logPath = if ($cfg.logPath) { [string]$cfg.logPath } else { Join-Path ([string]$cfg.workDir) 'updater.log' }",
      '  function Tr([string]$es, [string]$en) {',
      '    if ($isEs) { return $es }',
      '    return $en',
      '  }',
      '  function Write-WorkerLog([string]$line) {',
      '    try {',
      '      $ts = [DateTime]::Now.ToString("yyyy-MM-dd HH:mm:ss.fff")',
      '      [System.IO.File]::AppendAllText($logPath, "[$ts] $line`r`n", (New-Object System.Text.UTF8Encoding($false)))',
      '    } catch {}',
      '  }',
      '  function Set-Step([int]$pct, [string]$msg) {',
      '    $sync.Percent = [Math]::Max(0, [Math]::Min(100, $pct))',
      '    $sync.Status = $msg',
      '    Write-WorkerLog "[$pct%] $msg"',
      '  }',
      '  try {',
      '    try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}',
      "    Set-Step 5 (Tr 'Cerrando TETR.IO Desktop...' 'Closing TETR.IO Desktop...')",
      '    Start-Sleep -Milliseconds 400',
      '    $waitLoops = 0',
      '    while ($waitLoops -lt 40) {',
      "      $procs = @(Get-Process -Name 'TETR.IO' -ErrorAction SilentlyContinue)",
      '      if ($procs.Count -eq 0 -and $cfg.tetrioPid -gt 0) {',
      '        $byPid = Get-Process -Id ([int]$cfg.tetrioPid) -ErrorAction SilentlyContinue',
      '        if ($byPid) { $procs = @($byPid) }',
      '      }',
      '      if ($procs.Count -eq 0) { break }',
      '      if ($waitLoops -eq 0) {',
      '        foreach ($p in $procs) { try { $null = $p.CloseMainWindow() } catch {} }',
      '      }',
      '      if ($waitLoops -ge 12) {',
      '        foreach ($p in $procs) { try { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } catch {} }',
      '      }',
      '      Start-Sleep -Milliseconds 250',
      '      $waitLoops += 1',
      '      $waitPct = 5 + [Math]::Min(9, [Math]::Floor($waitLoops / 3))',
      "      Set-Step $waitPct (Tr 'Esperando cierre de TETR.IO...' 'Waiting for TETR.IO exit...')",
      '    }',
      '    Start-Sleep -Milliseconds 350',
      '',
      '    $rawBase = [string]$cfg.rawBase',
      "    if (-not $rawBase.StartsWith('https://raw.githubusercontent.com/Foxcrack/twfoxtetrio/')) {",
      "      throw 'Disallowed update source URL'",
      '    }',
      "    $stageDir = Join-Path ([string]$cfg.workDir) 'stage'",
      '    if (Test-Path -LiteralPath $stageDir) { Remove-Item -LiteralPath $stageDir -Recurse -Force -ErrorAction SilentlyContinue }',
      '    New-Item -ItemType Directory -Path $stageDir -Force | Out-Null',
      '',
      '    $wc = New-Object System.Net.WebClient',
      '    $wc.Encoding = [System.Text.Encoding]::UTF8',
      "    $wc.Headers.Add('User-Agent', 'twfoxtetrio-updater')",
      '    $cacheBust = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()',
      '',
      '    function Fetch-ToFile([string]$relPath) {',
      "      $safeRel = $relPath.TrimStart('/')",
      "      if ($safeRel.Contains('..')) { throw ('Unsafe path: ' + $safeRel) }",
      '      $url = $rawBase + $safeRel + "?t=" + $cacheBust',
      "      $dest = Join-Path $stageDir ($safeRel -replace '/', '\\')",
      '      $parent = Split-Path -Parent $dest',
      '      if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }',
      '      $content = $wc.DownloadString($url)',
      '      [System.IO.File]::WriteAllText($dest, $content, (New-Object System.Text.UTF8Encoding($false)))',
      '      return $content',
      '    }',
      '',
      "    Set-Step 16 (Tr 'Descargando manifiesto de FOXMOD...' 'Downloading FOXMOD manifest...')",
      "    $pkgJson = (Fetch-ToFile 'package.json') | ConvertFrom-Json",
      "    $remoteVer = ([string]$pkgJson.version).Trim() -replace '^v', ''",
      "    if (-not $remoteVer) { $remoteVer = [string]$cfg.targetVersion }",
      "    $buildJs = Fetch-ToFile 'scripts/build.js'",
      "    $null = Fetch-ToFile 'scripts/asar.js'",
      "    $null = Fetch-ToFile 'scripts/install.js'",
      '    Set-Step 22 (Tr "Preparando archivos v$remoteVer..." "Preparing v$remoteVer files...")',
      '',
      "    $listMatch = [regex]::Match($buildJs, 'const\\s+SOURCE_FILES\\s*=\\s*(\\[[\\s\\S]*?\\])\\s*;')",
      "    if (-not $listMatch.Success) { throw 'Could not parse SOURCE_FILES from build.js' }",
      '    $srcFiles = New-Object System.Collections.Generic.List[string]',
      "    foreach ($m in [regex]::Matches($listMatch.Groups[1].Value, '(src/[a-zA-Z0-9_/-]+\\.js)')) {",
      '      $rel = $m.Groups[1].Value',
      "      if ($rel -match '^src/[a-zA-Z0-9_/-]+\\.js$' -and -not $rel.Contains('..')) {",
      '        $srcFiles.Add($rel)',
      '      }',
      '    }',
      "    if ($srcFiles.Count -eq 0) { throw 'No source files found in SOURCE_FILES' }",
      '',
      '    $total = $srcFiles.Count',
      '    for ($i = 0; $i -lt $total; $i++) {',
      '      $rel = $srcFiles[$i]',
      '      $pct = 22 + [Math]::Floor((56 * ($i + 1)) / $total)',
      '      $shortName = Split-Path -Leaf $rel',
      '      Set-Step $pct (Tr "Descargando ($($i + 1)/$total): $shortName" "Downloading ($($i + 1)/$total): $shortName")',
      '      $null = Fetch-ToFile $rel',
      '    }',
      '',
      "    Set-Step 82 (Tr 'Parcheando app.asar de TETR.IO...' 'Patching TETR.IO app.asar...')",
      '    $nodeBin = $null',
      "    $cmdNode = Get-Command 'node.exe' -ErrorAction SilentlyContinue",
      '    if ($cmdNode -and $cmdNode.Source) { $nodeBin = $cmdNode.Source }',
      '    if (-not $nodeBin) {',
      "      foreach ($cand in @((Join-Path $env:ProgramFiles 'nodejs\\node.exe'), (Join-Path $env:LOCALAPPDATA 'Programs\\nodejs\\node.exe'))) {",
      '        if ($cand -and (Test-Path -LiteralPath $cand)) { $nodeBin = $cand; break }',
      '      }',
      '    }',
      '',
      "    $installScript = Join-Path $stageDir 'scripts\\install.js'",
      '    $asarTarget = [string]$cfg.asarPath',
      '    $exeTarget = [string]$cfg.exePath',
      '    $psi = New-Object System.Diagnostics.ProcessStartInfo',
      '    if ($nodeBin) {',
      '      $psi.FileName = $nodeBin',
      '      $psi.Arguments = "`"$installScript`" --path `"$asarTarget`""',
      '    } else {',
      "      if (-not $exeTarget -or -not (Test-Path -LiteralPath $exeTarget)) { throw 'Neither Node.js nor TETR.IO.exe found to run installer' }",
      '      $psi.FileName = $exeTarget',
      '      $psi.Arguments = "`"$installScript`" --skip-running-check --path `"$asarTarget`""',
      "      $psi.EnvironmentVariables['ELECTRON_RUN_AS_NODE'] = '1'",
      '    }',
      '    $psi.WorkingDirectory = $stageDir',
      '    $psi.UseShellExecute = $false',
      '    $psi.CreateNoWindow = $true',
      '    $psi.RedirectStandardOutput = $true',
      '    $psi.RedirectStandardError = $true',
      '    $proc = [System.Diagnostics.Process]::Start($psi)',
      '    $stdOut = $proc.StandardOutput.ReadToEnd()',
      '    $stdErr = $proc.StandardError.ReadToEnd()',
      '    $proc.WaitForExit()',
      '    $exitCode = $proc.ExitCode',
      '',
      '    if ($exitCode -eq 5) {',
      "      Set-Step 88 (Tr 'Solicitando permisos de administrador...' 'Requesting administrator permissions...')",
      '      if ($nodeBin) {',
      '        $uacProc = Start-Process -FilePath $nodeBin -ArgumentList @($installScript, "--path", $asarTarget) -WorkingDirectory $stageDir -Verb RunAs -Wait -PassThru',
      '        $exitCode = $uacProc.ExitCode',
      '      } else {',
      '        $psEscExe = $exeTarget -replace "\'", "\'\'"',
      '        $psEscScript = $installScript -replace "\'", "\'\'"',
      '        $psEscAsar = $asarTarget -replace "\'", "\'\'"',
      '        $uacCmd = "`$env:ELECTRON_RUN_AS_NODE=\'1\'; & \'$psEscExe\' \'$psEscScript\' --skip-running-check --path \'$psEscAsar\'"',
      "        $uacProc = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile', '-WindowStyle', 'Hidden', '-Command', $uacCmd) -Verb RunAs -Wait -PassThru",
      '        $exitCode = $uacProc.ExitCode',
      '      }',
      '    }',
      '',
      '    if ($exitCode -ne 0) {',
      '      $detail = ($stdErr + " " + $stdOut).Trim()',
      '      if ($detail.Length -gt 220) { $detail = $detail.Substring($detail.Length - 220) }',
      '      if (-not $detail) { $detail = "Installer exited with code $exitCode" }',
      '      throw $detail',
      '    }',
      '',
      "    Set-Step 96 (Tr 'Limpiando archivos temporales...' 'Cleaning up temporary files...')",
      '    try { Remove-Item -LiteralPath $stageDir -Recurse -Force -ErrorAction SilentlyContinue } catch {}',
      '    $sync.InstalledVersion = $remoteVer',
      '    $sync.Success = $true',
      '    Set-Step 100 (Tr "¡FOXMOD v$remoteVer instalado correctamente!" "FOXMOD v$remoteVer installed successfully!")',
      '  } catch {',
      '    $sync.Success = $false',
      '    $sync.Error = [string]$_.Exception.Message',
      '    $sync.Status = (Tr "Error al actualizar: " "Update error: ") + $sync.Error',
      '    Write-WorkerLog ("ERROR: " + $sync.Error)',
      '  } finally {',
      '    $sync.Done = $true',
      '  }',
      '}',
      '',
      '$rs = [runspacefactory]::CreateRunspace()',
      '$rs.Open()',
      '$ps = [powershell]::Create()',
      '$ps.Runspace = $rs',
      '$null = $ps.AddScript($workerScript).AddArgument($cfg).AddArgument($sync)',
      '$asyncHandle = $ps.BeginInvoke()',
      '',
      '$script:droppedTopMost = $false',
      '$timer = New-Object System.Windows.Forms.Timer',
      '$timer.Interval = 80',
      '$timer.Add_Tick({',
      '  if (-not $script:droppedTopMost -and $form.Visible) {',
      '    $script:droppedTopMost = $true',
      '    $form.TopMost = $false',
      '  }',
      '  $pct = [int]$sync.Percent',
      '  $pctLabel.Text = "$pct%"',
      '  $statusLabel.Text = [string]$sync.Status',
      '  $maxW = [Math]::Max(1, $trackPanel.ClientSize.Width)',
      '  $fillPanel.Width = [Math]::Max(0, [Math]::Min($maxW, [Math]::Floor(($maxW * $pct) / 100)))',
      '  if ($sync.Done) {',
      '    $timer.Stop()',
      '    try { $null = $ps.EndInvoke($asyncHandle) } catch {}',
      '    try { $ps.Dispose(); $rs.Close(); $rs.Dispose() } catch {}',
      '    if ($sync.Success) {',
      '      $fillPanel.BackColor = [System.Drawing.Color]::FromArgb(46, 213, 115)',
      '      $statusLabel.ForeColor = [System.Drawing.Color]::FromArgb(170, 250, 200)',
      '    } else {',
      '      $fillPanel.BackColor = [System.Drawing.Color]::FromArgb(255, 71, 87)',
      '      $statusLabel.ForeColor = [System.Drawing.Color]::FromArgb(255, 185, 192)',
      '    }',
      '    $okBtn.Visible = $true',
      '    $okBtn.Enabled = $true',
      '    if ($cfg.exePath -and (Test-Path -LiteralPath ([string]$cfg.exePath))) {',
      '      $openBtn.Visible = $true',
      '      $openBtn.Enabled = $true',
      '      $form.AcceptButton = $openBtn',
      '    } else {',
      '      $form.AcceptButton = $okBtn',
      '    }',
      '  }',
      '})',
      '',
      '$form.Add_Shown({',
      '  try {',
      '    $form.Activate()',
      '    $form.BringToFront()',
      '  } catch {}',
      '})',
      '$okBtn.Add_Click({ $form.Close() })',
      '$openBtn.Add_Click({',
      '  try {',
      '    if ($cfg.exePath -and (Test-Path -LiteralPath ([string]$cfg.exePath))) {',
      '      Start-Process -FilePath ([string]$cfg.exePath)',
      '    }',
      '  } catch {}',
      '  $form.Close()',
      '})',
      '$form.Add_FormClosing({',
      '  try { $timer.Stop(); $timer.Dispose() } catch {}',
      '})',
      '$timer.Start()',
      'if ($cfg.startedFlagPath) {',
      '  try {',
      '    [System.IO.File]::WriteAllText([string]$cfg.startedFlagPath, [string]$PID, (New-Object System.Text.UTF8Encoding($false)))',
      '    Write-Log "Wrote startedFlagPath: $($cfg.startedFlagPath)"',
      '  } catch {}',
      '}',
      '$null = $form.ShowDialog()'
    ].join('\r\n');
  }

  function buildUnixUpdaterSh() {
    return [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      'CFG_PATH="${1:-}"',
      'if [ -z "$CFG_PATH" ] || [ ! -f "$CFG_PATH" ]; then exit 1; fi',
      'NODE_BIN="$(command -v node || true)"',
      'if [ -n "$NODE_BIN" ]; then',
      '  ASAR_PATH="$("$NODE_BIN" -e "console.log(JSON.parse(require(\'fs\').readFileSync(process.argv[1],\'utf8\')).asarPath||\"\")" "$CFG_PATH")"',
      '  EXE_PATH="$("$NODE_BIN" -e "console.log(JSON.parse(require(\'fs\').readFileSync(process.argv[1],\'utf8\')).exePath||\"\")" "$CFG_PATH")"',
      '  WORK_DIR="$("$NODE_BIN" -e "console.log(JSON.parse(require(\'fs\').readFileSync(process.argv[1],\'utf8\')).workDir||\"\")" "$CFG_PATH")"',
      '  PID_NUM="$("$NODE_BIN" -e "console.log(JSON.parse(require(\'fs\').readFileSync(process.argv[1],\'utf8\')).tetrioPid||0)" "$CFG_PATH")"',
      '  RAW_BASE="$("$NODE_BIN" -e "console.log(JSON.parse(require(\'fs\').readFileSync(process.argv[1],\'utf8\')).rawBase||\"\")" "$CFG_PATH")"',
      '  LOCALE="$("$NODE_BIN" -e "console.log(JSON.parse(require(\'fs\').readFileSync(process.argv[1],\'utf8\')).locale||\"en\")" "$CFG_PATH")"',
      'else',
      '  exit 1',
      'fi',
      'for _ in $(seq 1 40); do',
      '  if [ "${PID_NUM:-0}" -le 0 ] || ! kill -0 "$PID_NUM" 2>/dev/null; then break; fi',
      '  sleep 0.25',
      'done',
      'STAGE_DIR="$WORK_DIR/stage"',
      'rm -rf "$STAGE_DIR" && mkdir -p "$STAGE_DIR/scripts"',
      'curl -fsSL "${RAW_BASE}package.json" -o "$STAGE_DIR/package.json"',
      'curl -fsSL "${RAW_BASE}scripts/build.js" -o "$STAGE_DIR/scripts/build.js"',
      'curl -fsSL "${RAW_BASE}scripts/asar.js" -o "$STAGE_DIR/scripts/asar.js"',
      'curl -fsSL "${RAW_BASE}scripts/install.js" -o "$STAGE_DIR/scripts/install.js"',
      'FILES="$("$NODE_BIN" -e "const s=require(\'fs\').readFileSync(process.argv[1],\'utf8\'); const m=s.match(/const\\s+SOURCE_FILES\\s*=\\s*(\\[[\\s\\S]*?\\])\\s*;/); const arr=m?m[1].match(/src\\/[a-zA-Z0-9_\\/-]+\\.js/g)||[]:[]; console.log(arr.join(\'\\n\'));" "$STAGE_DIR/scripts/build.js")"',
      'for rel in $FILES; do',
      '  mkdir -p "$STAGE_DIR/$(dirname "$rel")"',
      '  curl -fsSL "${RAW_BASE}${rel}" -o "$STAGE_DIR/$rel"',
      'done',
      '"$NODE_BIN" "$STAGE_DIR/scripts/install.js" --path "$ASAR_PATH"',
      'rm -rf "$STAGE_DIR"',
      'if command -v zenity >/dev/null 2>&1; then',
      '  if [ "$LOCALE" = "es" ]; then',
      '    if zenity --question --title="Actualizador FOXMOD" --text="Actualización instalada correctamente." --ok-label="Abrir TETR.IO" --cancel-label="OK" 2>/dev/null; then',
      '      nohup "$EXE_PATH" >/dev/null 2>&1 &',
      '    fi',
      '  else',
      '    if zenity --question --title="FOXMOD Updater" --text="FOXMOD updated successfully!" --ok-label="Open TETR.IO" --cancel-label="OK" 2>/dev/null; then',
      '      nohup "$EXE_PATH" >/dev/null 2>&1 &',
      '    fi',
      '  fi',
      'fi'
    ].join('\n') + '\n';
  }

  ipcMain.handle('twfoxtetrio-self-update-launch', async (_ev, opts) => {
    try {
      const o = opts && typeof opts === 'object' ? opts : {};
      const asarPath = d.asarPath || (processRef && processRef.resourcesPath ? path.join(processRef.resourcesPath, 'app.asar') : '');
      const exePath = d.exePath || (processRef && processRef.execPath ? processRef.execPath : '');
      const tetrioPid = Number((d.tetrioPid !== undefined ? d.tetrioPid : (processRef && processRef.pid)) || 0);
      const platform = (processRef && processRef.platform) || process.platform;
      const locale = o.locale === 'es' ? 'es' : 'en';
      const rawTargetVer = String(o.targetVersion || '').trim().replace(/^v/i, '');
      const targetVersion = /^\d+\.\d+\.\d+$/.test(rawTargetVer) ? rawTargetVer : '';
      const workDir = d.updaterWorkDir || (app && typeof app.getPath === 'function' ? path.join(app.getPath('temp'), 'twfoxtetrio-updater') : '');

      if (!asarPath || !fs.existsSync(asarPath)) {
        return { ok: false, error: 'Could not locate TETR.IO app.asar' };
      }
      if (!workDir) {
        return { ok: false, error: 'Could not resolve temporary updater directory' };
      }
      if (!cp || typeof cp.spawn !== 'function') {
        return { ok: false, error: 'Process launcher unavailable' };
      }

      fs.mkdirSync(workDir, { recursive: true });
      const cfgPath = path.join(workDir, 'twfox-updater-config.json');
      const startedFlagPath = path.join(workDir, 'updater-started.flag');
      const logPath = path.join(workDir, 'updater.log');
      try { if (fs.existsSync(startedFlagPath)) fs.unlinkSync(startedFlagPath); } catch (_) {}

      const cfgObj = {
        asarPath,
        exePath,
        tetrioPid,
        locale,
        targetVersion,
        workDir,
        startedFlagPath,
        logPath,
        rawBase: SELF_UPDATE_RAW_BASE
      };
      fs.writeFileSync(cfgPath, JSON.stringify(cfgObj, null, 2), 'utf8');

      let scriptPath = '';
      let launcherPath = '';
      if (platform === 'win32') {
        scriptPath = path.join(workDir, 'twfox-updater.ps1');
        const ps1Content = '\uFEFF' + buildWindowsUpdaterPs1();
        fs.writeFileSync(scriptPath, ps1Content, 'utf8');

        const sysRoot = (processRef && processRef.env && processRef.env.SystemRoot) || 'C:\\Windows';
        const psExe = path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
        const cmdExe = (processRef && processRef.env && processRef.env.ComSpec) || 'cmd.exe';

        launcherPath = path.join(workDir, 'FOXMOD-Updater.cmd');
        const cmdBody = [
          '@echo off',
          '"' + psExe + '" -NoProfile -ExecutionPolicy Bypass -STA -WindowStyle Hidden -File "' + scriptPath + '" -ConfigPath "' + cfgPath + '"'
        ].join('\r\n') + '\r\n';
        fs.writeFileSync(launcherPath, cmdBody, 'utf8');
        if (exePath) {
          try {
            const sidecarCmd = path.join(path.dirname(exePath), 'FOXMOD-Updater.cmd');
            fs.writeFileSync(sidecarCmd, cmdBody, 'utf8');
          } catch (_) {}
        }

        const child = cp.spawn(
          cmdExe,
          ['/d', '/c', 'start', '""', '/min', psExe, '-NoProfile', '-ExecutionPolicy', 'Bypass', '-STA', '-WindowStyle', 'Hidden', '-File', scriptPath, '-ConfigPath', cfgPath],
          { detached: true, stdio: 'ignore', windowsHide: true }
        );
        if (child && typeof child.unref === 'function') child.unref();

        if (!d.skipHandshake) {
          const timeoutMs = Number(d.handshakeTimeoutMs) > 0 ? Number(d.handshakeTimeoutMs) : 4500;
          const startedAt = Date.now();
          let started = fs.existsSync(startedFlagPath);
          while (!started && (Date.now() - startedAt) < timeoutMs) {
            await new Promise((r) => setTimeout(r, 80));
            started = fs.existsSync(startedFlagPath);
          }
          if (!started) {
            return {
              ok: false,
              error: 'FOXMOD Updater failed to start. TETR.IO was kept open.',
              workDir,
              scriptPath,
              launcherPath,
              configPath: cfgPath,
              startedFlagPath,
              logPath
            };
          }
        }
      } else {
        scriptPath = path.join(workDir, 'twfox-updater.sh');
        fs.writeFileSync(scriptPath, buildUnixUpdaterSh(), 'utf8');
        try { fs.chmodSync(scriptPath, 0o755); } catch (_) {}
        const child = cp.spawn('bash', [scriptPath, cfgPath], { detached: true, stdio: 'ignore' });
        if (child && typeof child.unref === 'function') child.unref();
      }

      if (!d.skipQuit) {
        const quitFn = d.quitApp || (app && typeof app.quit === 'function' ? () => app.quit() : null);
        const exitFn = d.exitApp || (app && typeof app.exit === 'function' ? () => app.exit(0) : null);
        const qTimer = setTimeout(() => {
          try { if (quitFn) quitFn(); } catch (_) {}
          if (exitFn) {
            const fTimer = setTimeout(() => {
              try { exitFn(); } catch (_) {}
            }, 1200);
            if (fTimer && typeof fTimer.unref === 'function') fTimer.unref();
          }
        }, 180);
        if (qTimer && typeof qTimer.unref === 'function') qTimer.unref();
      }

      return { ok: true, workDir, scriptPath, launcherPath, configPath: cfgPath, startedFlagPath, logPath };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  function isAllowedUrl(rawUrl) {
    try {
      const u = new URL(String(rawUrl || ''));
      if (u.protocol !== 'https:') return false;
      if (u.hostname === 'you.have.fail') return true;
      if (u.hostname === 'raw.githubusercontent.com' && u.pathname.startsWith('/Foxcrack/twfoxtetrio/')) {
        return true;
      }
      if (u.hostname === 'api.github.com' && u.pathname.startsWith('/repos/Foxcrack/twfoxtetrio/')) {
        return true;
      }
      return false;
    } catch (_) {
      return false;
    }
  }

  function fetchAllowedHttps(targetUrl, depth) {
    return new Promise((resolve, reject) => {
      try {
        const parsed = new URL(String(targetUrl || ''));
        if (!isAllowedUrl(parsed.toString())) {
          reject(new Error('Disallowed domain for twfoxtetrio-fetch'));
          return;
        }
        if ((depth || 0) > 5) {
          reject(new Error('Too many redirects'));
          return;
        }
        const req = https.get(
          parsed.toString(),
          { headers: { 'User-Agent': 'twfoxtetrio-desktop', 'Cache-Control': 'no-cache' } },
          (res) => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
              res.resume();
              const nextUrl = new URL(res.headers.location, parsed).toString();
              if (!isAllowedUrl(nextUrl)) {
                reject(new Error('Disallowed redirect domain'));
                return;
              }
              fetchAllowedHttps(nextUrl, (depth || 0) + 1).then(resolve, reject);
              return;
            }
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
              resolve({
                ok: res.statusCode >= 200 && res.statusCode < 300,
                status: res.statusCode || 0,
                contentType: String(res.headers['content-type'] || 'application/octet-stream'),
                buffer: Buffer.concat(chunks)
              });
            });
          }
        );
        req.on('error', reject);
        req.setTimeout(30000, () => {
          req.destroy(new Error('Request timeout'));
        });
      } catch (err) {
        reject(err);
      }
    });
  }

  ipcMain.handle('twfoxtetrio-fetch', (_ev, targetUrl) =>
    fetchAllowedHttps(targetUrl, 0).then((r) => ({
      ok: r.ok,
      status: r.status,
      contentType: r.contentType,
      base64: r.buffer.toString('base64')
    }))
  );

  const ASSET_SUBFOLDERS = ['skins', 'boards', 'sfx', 'backgrounds'];
  const ASSET_MAX_BYTES = 40 * 1024 * 1024;
  const ASSET_ALLOWED_EXT = /\.(tpse|zip|png|jpe?g|gif|webp|svg|mp4|webm|mov|m4v|ogg|wav|mp3|flac|m4a|rsd)$/i;

  function resolveAssetsRoot() {
    if (d.assetsDir) return String(d.assetsDir);
    if (app && typeof app.getPath === 'function') {
      try {
        return path.join(app.getPath('userData'), 'foxmod-assets');
      } catch (_) {}
    }
    return '';
  }

  function isSafeSubpath(rootDir, targetPath) {
    if (!rootDir || !targetPath) return false;
    const rel = path.relative(path.resolve(rootDir), path.resolve(targetPath));
    return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
  }

  function sanitizeAssetName(rawName) {
    const base = path.basename(String(rawName || '')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
    if (!base || base === '.' || base === '..') return '';
    return base;
  }

  function ensureAssetsDirs() {
    const rootDir = resolveAssetsRoot();
    if (!rootDir) return '';
    fs.mkdirSync(rootDir, { recursive: true });
    for (const sub of ASSET_SUBFOLDERS) {
      fs.mkdirSync(path.join(rootDir, sub), { recursive: true });
    }
    const readmePath = path.join(rootDir, 'README.txt');
    if (!fs.existsSync(readmePath)) {
      const readmeText = [
        'FOXMOD (twfoxtetrio) Custom Assets Folder / Carpeta de Assets Personalizados',
        '========================================================================',
        '',
        'Put your custom files in each subfolder, then click "RESCAN FOLDER" (or reopen TETR.IO):',
        'Pon tus archivos personalizados en cada subcarpeta y pulsa "ESCANEAR CARPETA":',
        '',
        '- skins/        -> .tpse, .zip, .png, .gif, .svg (block skins & ghost skins)',
        '- boards/       -> .tpse, .zip, .png, .gif, .svg (board, queue, grid)',
        '- sfx/          -> .tpse, .zip, .rsd, .ogg/.wav/.mp3 (or a subfolder with move.ogg, rotate.ogg, etc.)',
        '- backgrounds/  -> .png, .jpg, .gif, .webp, .mp4, .webm (menu & gameplay backgrounds)',
        ''
      ].join('\r\n');
      try {
        fs.writeFileSync(readmePath, readmeText, 'utf8');
      } catch (_) {}
    }
    return rootDir;
  }

  ipcMain.handle('twfoxtetrio-assets-open-folder', async (_ev, opts) => {
    try {
      const rootDir = ensureAssetsDirs();
      if (!rootDir) {
        return { ok: false, error: 'Could not resolve userData directory' };
      }
      const sub = opts && typeof opts.subfolder === 'string' && ASSET_SUBFOLDERS.includes(opts.subfolder)
        ? opts.subfolder
        : '';
      const targetDir = sub ? path.join(rootDir, sub) : rootDir;
      const openFn = d.openPath || (shell && typeof shell.openPath === 'function' ? (p) => shell.openPath(p) : null);
      if (!openFn) {
        return { ok: false, path: targetDir, rootPath: rootDir, error: 'shell.openPath unavailable' };
      }
      const openErr = await openFn(targetDir);
      if (openErr) {
        return { ok: false, path: targetDir, rootPath: rootDir, error: String(openErr) };
      }
      return { ok: true, path: targetDir, rootPath: rootDir };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  ipcMain.handle('twfoxtetrio-assets-save-file', async (_ev, opts) => {
    try {
      const rootDir = ensureAssetsDirs();
      if (!rootDir) return { ok: false, error: 'Assets folder unavailable' };
      const sub = opts && typeof opts.subfolder === 'string' ? opts.subfolder : '';
      if (!ASSET_SUBFOLDERS.includes(sub)) {
        return { ok: false, error: 'Invalid asset subfolder' };
      }
      const safeName = sanitizeAssetName(opts && opts.fileName);
      if (!safeName || !ASSET_ALLOWED_EXT.test(safeName)) {
        return { ok: false, error: 'Invalid or unsupported filename' };
      }
      const buf = Buffer.from(String((opts && opts.base64) || ''), 'base64');
      if (buf.length === 0 || buf.length > ASSET_MAX_BYTES) {
        return { ok: false, error: 'File size out of bounds' };
      }
      const subDir = path.join(rootDir, sub);
      const targetPath = path.join(subDir, safeName);
      if (!isSafeSubpath(subDir, targetPath)) {
        return { ok: false, error: 'Path escapes assets directory' };
      }
      fs.writeFileSync(targetPath, buf);
      const st = fs.statSync(targetPath);
      return {
        ok: true,
        relPath: sub + '/' + safeName,
        fullPath: targetPath,
        rootPath: rootDir,
        mtimeMs: Math.round(st.mtimeMs || Date.now())
      };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  ipcMain.handle('twfoxtetrio-assets-delete-file', async (_ev, opts) => {
    try {
      const rootDir = ensureAssetsDirs();
      if (!rootDir) return { ok: false, error: 'Assets folder unavailable' };
      const rawRel = String((opts && opts.relPath) || '').replace(/\\/g, '/').replace(/^\/+/, '');
      const parts = rawRel.split('/').filter(Boolean);
      if (parts.length < 2 || !ASSET_SUBFOLDERS.includes(parts[0])) {
        return { ok: false, error: 'Invalid asset relative path' };
      }
      const subDir = path.join(rootDir, parts[0]);
      const target = path.join(subDir, ...parts.slice(1));
      if (!isSafeSubpath(subDir, target)) {
        return { ok: false, error: 'Unsafe path' };
      }
      if (fs.existsSync(target)) {
        const st = fs.statSync(target);
        if (st.isDirectory()) {
          fs.rmSync(target, { recursive: true, force: true });
        } else {
          fs.unlinkSync(target);
        }
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  ipcMain.handle('twfoxtetrio-assets-scan-folder', async () => {
    try {
      const rootDir = ensureAssetsDirs();
      if (!rootDir) return { ok: false, error: 'Assets folder unavailable', items: [] };
      const items = [];
      for (const sub of ASSET_SUBFOLDERS) {
        const subDir = path.join(rootDir, sub);
        if (!fs.existsSync(subDir)) continue;
        const dirents = fs.readdirSync(subDir);
        for (const entryName of dirents) {
          if (items.length >= 64) break;
          if (!entryName || entryName.startsWith('.') || /^readme\.txt$/i.test(entryName)) continue;
          const full = path.join(subDir, entryName);
          if (!isSafeSubpath(subDir, full)) continue;
          let st;
          try {
            st = fs.statSync(full);
          } catch (_) {
            continue;
          }
          if (st.isFile()) {
            if (!ASSET_ALLOWED_EXT.test(entryName) || st.size <= 0 || st.size > ASSET_MAX_BYTES) continue;
            const buf = fs.readFileSync(full);
            items.push({
              kind: 'file',
              subfolder: sub,
              relPath: sub + '/' + entryName,
              fileName: entryName,
              mtimeMs: Math.round(st.mtimeMs || 0),
              size: buf.length,
              base64: buf.toString('base64')
            });
          } else if (st.isDirectory()) {
            let subFiles;
            try {
              subFiles = fs.readdirSync(full);
            } catch (_) {
              continue;
            }
            const packed = [];
            let totalSize = 0;
            let maxMtime = Math.round(st.mtimeMs || 0);
            for (const fn of subFiles) {
              if (packed.length >= 120) break;
              if (!fn || fn.startsWith('.') || !ASSET_ALLOWED_EXT.test(fn)) continue;
              const fFull = path.join(full, fn);
              if (!isSafeSubpath(full, fFull)) continue;
              let fst;
              try {
                fst = fs.statSync(fFull);
              } catch (_) {
                continue;
              }
              if (!fst.isFile() || fst.size <= 0 || totalSize + fst.size > ASSET_MAX_BYTES) continue;
              totalSize += fst.size;
              maxMtime = Math.max(maxMtime, Math.round(fst.mtimeMs || 0));
              packed.push({
                fileName: fn,
                base64: fs.readFileSync(fFull).toString('base64')
              });
            }
            if (packed.length > 0) {
              items.push({
                kind: 'dir',
                subfolder: sub,
                relPath: sub + '/' + entryName,
                dirName: entryName,
                mtimeMs: maxMtime,
                size: totalSize,
                files: packed
              });
            }
          }
        }
      }
      return { ok: true, rootPath: rootDir, items };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err), items: [] };
    }
  });
}

function buildMainSnippet() {
  return [
    MAIN_MOD_START_MARKER,
    '(function(){',
    '  try {',
    '    if (global.__TWFOX_MAIN_IPC_READY__) return;',
    '    global.__TWFOX_MAIN_IPC_READY__ = true;',
    "    const { ipcMain, app, shell, session, net, BrowserWindow } = require('electron');",
    '    let origFs;',
    "    try { origFs = require('original-fs'); } catch (_) { origFs = require('fs'); }",
    '    ' + registerTwfoxMainIpc.toString(),
    '    registerTwfoxMainIpc({',
    '      ipcMain,',
    '      app,',
    '      shell,',
    '      session,',
    '      net,',
    '      BrowserWindow,',
    "      https: require('https'),",
    "      crypto: require('crypto'),",
    '      fs: origFs,',
    "      path: require('path'),",
    "      cp: require('child_process'),",
    '      processRef: process',
    '    });',
    '  } catch (_) {}',
    '})();',
    MAIN_MOD_END_MARKER
  ].join('\n');
}

function stripMainMod(content) {
  const startIdx = content.indexOf(MAIN_MOD_START_MARKER);
  const endIdx = content.lastIndexOf(MAIN_MOD_END_MARKER);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) return content;
  const before = content.slice(0, startIdx).replace(/\n+$/, '');
  const after = content.slice(endIdx + MAIN_MOD_END_MARKER.length).replace(/^\n+/, '');
  return before + (after ? '\n' + after : '\n');
}

function injectModIntoMain(baseMain) {
  const cleaned = stripMainMod(baseMain);
  return cleaned.replace(/\s*$/, '') + '\n\n' + buildMainSnippet() + '\n';
}

function installMod(asarPath, options) {
  const opts = options && typeof options === 'object' ? options : {};
  if (!opts.skipRunningCheck && isTetrioRunning()) {
    throw new Error('TETR.IO Desktop is currently running. Please close TETR.IO Desktop before installing the mod.');
  }

  const backupPath = asarPath + '.bak';
  const tempPath = asarPath + '.tmp';
  const origMode = fs.statSync(asarPath).mode;

  try {
    const currentPreload = readAsarFile(asarPath, 'preload.js').toString('utf8');
    const alreadyPatched = hasModSnippet(currentPreload);

    let sourceAsar = asarPath;
    if (!alreadyPatched) {
      fs.copyFileSync(asarPath, backupPath);
      preserveReadableMode(backupPath, origMode);
      console.log('[twfoxtetrio] Backup created: ' + backupPath);
    } else if (fs.existsSync(backupPath)) {
      const bakPreload = readAsarFile(backupPath, 'preload.js').toString('utf8');
      if (!hasModSnippet(bakPreload)) {
        sourceAsar = backupPath;
      }
    }

    const basePreload = readAsarFile(sourceAsar, 'preload.js').toString('utf8');
    const modSnippet = buildModSnippet();
    const nextPreload = injectModIntoPreload(basePreload, modSnippet);
    const replacements = {
      'preload.js': Buffer.from(nextPreload, 'utf8')
    };
    try {
      const baseMain = readAsarFile(sourceAsar, 'main.js').toString('utf8');
      if (baseMain) {
        replacements['main.js'] = Buffer.from(injectModIntoMain(baseMain), 'utf8');
      }
    } catch (_) {}

    writePatchedAsar(
      sourceAsar,
      replacements,
      tempPath
    );

    const check = verifyAsar(tempPath);
    if (!check.ok) {
      throw new Error('Verification of patched app.asar failed');
    }

    replaceFileSafe(tempPath, asarPath);
    preserveReadableMode(asarPath, origMode);
    cleanupFile(asarPath + '.update');
    cleanupFile(asarPath + '.update.tmp');
    const finalCheck = verifyAsar(asarPath);
    console.log('[twfoxtetrio] Mod installed cleanly into: ' + asarPath);
    console.log('[twfoxtetrio] Verified ' + finalCheck.fileCount + ' files (' + finalCheck.totalPackedBytes + ' packed bytes).');
    console.log('[twfoxtetrio] Launch TETR.IO Desktop and play BLITZ or 40 LINES to see the live HUD tracker!');
  } catch (err) {
    rethrowFriendlyFsError(err, asarPath, 'install');
  } finally {
    cleanupFile(tempPath);
  }
}

function uninstallMod(asarPath) {
  if (isTetrioRunning()) {
    throw new Error('TETR.IO Desktop is currently running. Please close TETR.IO Desktop before uninstalling the mod.');
  }

  const backupPath = asarPath + '.bak';
  const tempPath = asarPath + '.tmp';
  const origMode = fs.statSync(asarPath).mode;

  try {
    if (fs.existsSync(backupPath)) {
      const bakPreload = readAsarFile(backupPath, 'preload.js').toString('utf8');
      if (!hasModSnippet(bakPreload)) {
        verifyAsar(backupPath);
        fs.copyFileSync(backupPath, tempPath);
        replaceFileSafe(tempPath, asarPath);
        preserveReadableMode(asarPath, origMode);
        verifyAsar(asarPath);
        fs.unlinkSync(backupPath);
        console.log('[twfoxtetrio] Restored original vanilla app.asar from backup.');
        return;
      }
    }

    const currentPreload = readAsarFile(asarPath, 'preload.js').toString('utf8');
    if (!hasModSnippet(currentPreload)) {
      console.log('[twfoxtetrio] Mod is not installed in: ' + asarPath);
      return;
    }

    const cleanPreload = stripModSnippet(currentPreload);
    writePatchedAsar(
      asarPath,
      { 'preload.js': Buffer.from(cleanPreload, 'utf8') },
      tempPath
    );
    verifyAsar(tempPath);
    replaceFileSafe(tempPath, asarPath);
    preserveReadableMode(asarPath, origMode);
    cleanupFile(asarPath + '.update');
    cleanupFile(asarPath + '.update.tmp');
    verifyAsar(asarPath);
    console.log('[twfoxtetrio] Mod removed cleanly from: ' + asarPath);
  } catch (err) {
    rethrowFriendlyFsError(err, asarPath, 'uninstall');
  } finally {
    cleanupFile(tempPath);
  }
}

function showStatus(asarPath) {
  const backupPath = asarPath + '.bak';
  const currentPreload = readAsarFile(asarPath, 'preload.js').toString('utf8');
  const installed = hasModSnippet(currentPreload);
  const check = verifyAsar(asarPath);
  console.log('app.asar   :', asarPath);
  console.log('installed  :', installed ? 'YES' : 'NO');
  console.log('backup     :', fs.existsSync(backupPath) ? backupPath : 'none');
  console.log('integrity  :', check.ok ? 'OK (' + check.fileCount + ' files)' : 'FAILED');
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.action === 'help') {
    printHelp();
    return;
  }

  const asarPath = findTetrioAsar(opts.customPath);
  if (opts.action === 'locate') {
    console.log(asarPath);
    return;
  }
  if (opts.action === 'status') {
    showStatus(asarPath);
  } else if (opts.action === 'uninstall') {
    uninstallMod(asarPath);
  } else {
    installMod(asarPath, { skipRunningCheck: Boolean(opts.skipRunningCheck) });
  }
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error('[twfoxtetrio] Error:', err && err.message ? err.message : err);
    process.exitCode = (err && typeof err.exitCode === 'number') ? err.exitCode : 1;
  }
}

module.exports = {
  parseArgs,
  resolveAsarCandidate,
  getTetrioAsarCandidates,
  findTetrioAsar,
  parseLinuxRunningProcesses,
  installMod,
  uninstallMod,
  showStatus,
  injectModIntoMain,
  stripMainMod,
  registerTwfoxMainIpc
};
