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
    '/api/records/me': 'records_me'
  };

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
      pathname.startsWith('/fonts/')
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
        bannedstatus: 'ok',
        warnings: [],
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

  function buildOfflineApiResponse(method, pathname, cachedApi) {
    const upperMethod = String(method || 'GET').toUpperCase();
    const cleanPath = normalizePathname(pathname);
    const cache = cachedApi && typeof cachedApi === 'object' ? cachedApi : {};

    if (upperMethod === 'GET' && cleanPath === '/api/server/environment') {
      if (cache.environment && typeof cache.environment === 'object') {
        return { status: 200, body: deepCloneJson(cache.environment) };
      }
      return {
        status: 200,
        body: {
          success: true,
          signature: {
            version: 1,
            client: { build: { id: 'offline-local' } }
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
    sanitizeCachedUserMe,
    createSyntheticOfflineUser,
    buildOfflineApiResponse,
    isElementBlockedOffline,
    buildOfflineBarState
  };
});
