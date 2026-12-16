(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.TWFOX_OFFLINE_LOGIC = api;
    root.__TWFOX_INTERNAL__ = root.__TWFOX_INTERNAL__ || {};
    root.__TWFOX_INTERNAL__.offlineLogic = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window, function () {
  'use strict';

  const LOCKED_SELECTORS = [
    '#play_multi',
    '#play_returntoroom',
    '#sig_channel',
    '#social',
    '#social_button',
    '#notif_button',
    '#twfoxtetrio-card-multi'
  ];

  const LOCKED_IDS = new Set(
    LOCKED_SELECTORS.map((sel) => (sel.startsWith('#') ? sel.slice(1) : sel))
  );

  const SAFE_IDS = new Set([
    'play_solo',
    'sig_config',
    'sig_about',
    'solo_menu',
    'config_menu',
    'twfoxtetrio-card-practice',
    'twfoxtetrio-card-config',
    'twfoxtetrio-card-credits',
    'twfoxtetrio-offline-bar'
  ]);

  const CACHEABLE_API_MAP = {
    '/api/server/environment': 'environment',
    '/api/users/me': 'user_me',
    '/api/records/me': 'records_me',
    '/api/achievements/me': 'achievements_me'
  };

  function extractBuildIdFromTetrioPath(urlOrPath) {
    const match = /[?&]hv=[^.&#]*\.[^.&#]*\.([^&#]+)/.exec(String(urlOrPath || ''));
    return match ? decodeURIComponent(match[1]) : '';
  }

  function encodeMsgpack(value) {
    const out = [];
    let nextRecId = 0;
    const textEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

    function pushUint16(n) {
      out.push((n >>> 8) & 0xff, n & 0xff);
    }

    function pushUint32(n) {
      out.push((n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
    }

    function utf8Bytes(str) {
      if (textEncoder) {
        return textEncoder.encode(str);
      }
      if (typeof Buffer === 'function') {
        return Buffer.from(str, 'utf8');
      }
      const esc = unescape(encodeURIComponent(str));
      const arr = new Uint8Array(esc.length);
      for (let i = 0; i < esc.length; i++) arr[i] = esc.charCodeAt(i);
      return arr;
    }

    function writeStr(str) {
      const bytes = utf8Bytes(str);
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
            if (val <= 0x7f) {
              out.push(val);
            } else if (val <= 0xff) {
              out.push(0xcc, val);
            } else if (val <= 0xffff) {
              out.push(0xcd);
              pushUint16(val);
            } else {
              out.push(0xce);
              pushUint32(val);
            }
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
        const ab = new ArrayBuffer(8);
        new DataView(ab).setFloat64(0, Number.isFinite(val) ? val : 0, false);
        out.push(0xcb);
        const fbytes = new Uint8Array(ab);
        for (let i = 0; i < 8; i++) out.push(fbytes[i]);
        return;
      }
      if (t === 'string') {
        writeStr(val);
        return;
      }
      if (Array.isArray(val)) {
        const len = val.length;
        if (len <= 15) {
          out.push(0x90 | len);
        } else if (len <= 0xffff) {
          out.push(0xdc);
          pushUint16(len);
        } else {
          out.push(0xdd);
          pushUint32(len);
        }
        for (let i = 0; i < len; i++) {
          writeVal(val[i] === undefined ? null : val[i]);
        }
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
        if (len <= 15) {
          out.push(0x90 | len);
        } else if (len <= 0xffff) {
          out.push(0xdc);
          pushUint16(len);
        } else {
          out.push(0xdd);
          pushUint32(len);
        }
        for (let i = 0; i < len; i++) {
          writeStr(keys[i]);
        }
        for (let i = 0; i < len; i++) {
          writeVal(val[keys[i]]);
        }
        return;
      }
      out.push(0xc0);
    }

    writeVal(value);
    return new Uint8Array(out);
  }

  function normalizePathname(urlOrPath) {
    const raw = String(urlOrPath || '').trim();
    if (!raw) return '/';
    try {
      const parsed = raw.includes('://') ? new URL(raw) : new URL(raw, 'https://tetr.io');
      return parsed.pathname || '/';
    } catch (_) {
      const noHash = raw.split('#')[0];
      const noQuery = noHash.split('?')[0];
      if (!noQuery) return '/';
      return noQuery.startsWith('/') ? noQuery : '/' + noQuery;
    }
  }

  function isTetrioHost(urlStr) {
    const raw = String(urlStr || '').trim();
    if (!raw) return false;
    try {
      const parsed = new URL(raw);
      return parsed.protocol === 'https:' && parsed.hostname === 'tetr.io';
    } catch (_) {
      return raw.startsWith('/');
    }
  }

  function isCacheableTetrioAsset(urlStr) {
    if (!isTetrioHost(urlStr)) return false;
    const pathname = normalizePathname(urlStr);
    if (pathname.startsWith('/api/') || pathname.startsWith('/ribbon')) {
      return false;
    }
    if (
      pathname === '/' ||
      pathname === '/index.html' ||
      pathname === '/bootstrap.js' ||
      pathname === '/favicon.ico'
    ) {
      return true;
    }
    return (
      pathname.startsWith('/js/') ||
      pathname.startsWith('/css/') ||
      pathname.startsWith('/res/') ||
      pathname.startsWith('/sfx/') ||
      pathname.startsWith('/fonts/') ||
      pathname.startsWith('/about/')
    );
  }

  function isCacheableTetrioApi(urlStr) {
    if (!isTetrioHost(urlStr)) return null;
    const pathname = normalizePathname(urlStr);
    return Object.prototype.hasOwnProperty.call(CACHEABLE_API_MAP, pathname)
      ? CACHEABLE_API_MAP[pathname]
      : null;
  }

  function deepCloneJson(obj) {
    if (obj === null || typeof obj !== 'object') return obj;
    try {
      return JSON.parse(JSON.stringify(obj));
    } catch (_) {
      return null;
    }
  }

  function sanitizeCachedUserMe(payload) {
    const copy = deepCloneJson(payload);
    if (!copy || typeof copy !== 'object') return copy;
    const sensitive = ['email', 'totp', 'token', 'session', 'password', 'connections'];
    for (const k of sensitive) {
      if (Object.prototype.hasOwnProperty.call(copy, k)) {
        delete copy[k];
      }
    }
    if (copy.user && typeof copy.user === 'object') {
      for (const k of sensitive) {
        if (Object.prototype.hasOwnProperty.call(copy.user, k)) {
          delete copy.user[k];
        }
      }
    }
    return copy;
  }

  function createSyntheticOfflineUser() {
    return {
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
    };
  }

  function buildOfflineApiResponse(method, pathname, cachedApi, opts) {
    const upperMethod = String(method || 'GET').toUpperCase();
    const cleanPath = normalizePathname(pathname);
    const cache = cachedApi && typeof cachedApi === 'object' ? cachedApi : {};
    const options = opts && typeof opts === 'object' ? opts : {};

    if (upperMethod === 'GET' && cleanPath === '/api/server/environment') {
      if (cache.environment && typeof cache.environment === 'object') {
        return { status: 200, body: deepCloneJson(cache.environment) };
      }
      return {
        status: 200,
        body: {
          success: true,
          vx: 'AAAAAAAAAAAAAAAAAAAAAA==',
          stats: { players: 0, gamesplayed: 0, gametime: 0 },
          signature: {
            version: 1,
            client: { build: { id: options.buildId || 'offline-local' } }
          }
        }
      };
    }

    if (upperMethod === 'GET' && cleanPath === '/api/users/me') {
      if (cache.user_me && typeof cache.user_me === 'object' && cache.user_me.user) {
        return { status: 200, body: sanitizeCachedUserMe(cache.user_me) };
      }
      return { status: 200, body: createSyntheticOfflineUser() };
    }

    if (upperMethod === 'POST' && cleanPath === '/api/users/anonymousJoin') {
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

    if (upperMethod === 'GET' && cleanPath === '/api/records/me') {
      if (cache.records_me && typeof cache.records_me === 'object') {
        return { status: 200, body: deepCloneJson(cache.records_me) };
      }
      return { status: 200, body: { success: true, records: {} } };
    }

    if (
      (upperMethod === 'POST' &&
        (cleanPath === '/api/games/anchor' ||
          cleanPath === '/api/games/zen' ||
          cleanPath === '/api/users/setPreferences')) ||
      (upperMethod === 'GET' && cleanPath === '/api/achievements/me')
    ) {
      return { status: 200, body: { success: true } };
    }

    if (upperMethod === 'POST' && cleanPath === '/api/games/submit') {
      return {
        status: 200,
        body: {
          success: false,
          error: { msg: 'Score not saved (no WiFi)' }
        }
      };
    }

    return {
      status: 200,
      body: {
        success: false,
        error: { msg: 'Offline mode — local Solo & Config only' }
      }
    };
  }

  function isElementBlockedOffline(el) {
    let cur = el;
    let depth = 0;
    while (cur && depth < 16) {
      const id = cur.id ? String(cur.id) : '';
      if (id && SAFE_IDS.has(id)) {
        return false;
      }
      if (id && LOCKED_IDS.has(id)) {
        return true;
      }
      cur = cur.parentNode || cur.parentElement || null;
      depth += 1;
    }
    return false;
  }

  function buildOfflineBarState(opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const offline = Boolean(o.offline);
    const wifiRestored = Boolean(o.wifiRestored);
    const checking = Boolean(o.checking);
    const checkFailed = Boolean(o.checkFailed);
    const dismissed = Boolean(o.dismissed);

    if (!offline && !wifiRestored) {
      return {
        visible: false,
        mode: 'hidden',
        tone: 'neutral',
        labelKey: '',
        buttonKey: '',
        secondaryButtonKey: ''
      };
    }

    if (wifiRestored && dismissed) {
      return {
        visible: false,
        mode: 'hidden',
        tone: 'neutral',
        labelKey: '',
        buttonKey: '',
        secondaryButtonKey: ''
      };
    }

    if (wifiRestored) {
      return {
        visible: true,
        mode: 'restored',
        tone: 'ok',
        labelKey: 'WIFI CONNECTION RESTORED',
        buttonKey: o.bootedOffline ? 'RECONNECT ONLINE' : 'DISMISS',
        secondaryButtonKey: o.bootedOffline ? 'DISMISS' : ''
      };
    }

    return {
      visible: true,
      mode: 'offline',
      tone: 'warn',
      labelKey: checkFailed ? 'NO WIFI SIGNAL' : 'OFFLINE MODE · SOLO & CONFIG',
      buttonKey: checking ? 'CHECKING WIFI...' : 'CHECK WIFI CONNECTION',
      secondaryButtonKey: ''
    };
  }

  return {
    LOCKED_SELECTORS,
    LOCKED_IDS,
    SAFE_IDS,
    normalizePathname,
    isTetrioHost,
    isCacheableTetrioAsset,
    isCacheableTetrioApi,
    extractBuildIdFromTetrioPath,
    encodeMsgpack,
    sanitizeCachedUserMe,
    createSyntheticOfflineUser,
    buildOfflineApiResponse,
    isElementBlockedOffline,
    buildOfflineBarState
  };
});
