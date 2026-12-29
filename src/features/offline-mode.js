(function (root) {
  'use strict';

  const internals = (root.__TWFOX_INTERNAL__ = root.__TWFOX_INTERNAL__ || {});
  const logic = internals.offlineLogic || root.TWFOX_OFFLINE_LOGIC;
  if (!logic) return;

  const STYLE_ID = 'twfoxtetrio-offline-style';
  const BAR_ID = 'twfoxtetrio-offline-bar';
  const TOAST_ID = 'twfoxtetrio-offline-toast';
  const ERROR_BOX_ID = 'twfoxtetrio-error-offline-box';
  const CONFIG_STORAGE_KEY = 'twfoxtetrio_config_v1';

  const state = {
    offline: false,
    bootedOffline: false,
    checking: false,
    wifiRestored: false,
    checkFailed: false,
    dismissed: false,
    hasCache: false,
    lastCheckedAt: 0
  };

  const OFFLINE_CONFIRM_DELAY_MS =
    typeof root.__TWFOX_OFFLINE_CONFIRM_DELAY_MS__ === 'number' && root.__TWFOX_OFFLINE_CONFIRM_DELAY_MS__ >= 0
      ? root.__TWFOX_OFFLINE_CONFIRM_DELAY_MS__
      : 6000;

  const listeners = new Set();
  let initialized = false;
  let toastTimer = null;
  let pollTimer = null;
  let pendingOfflineTimer = null;
  let runtimeUnsub = null;
  let captureClickHandler = null;
  let onOnlineHandler = null;
  let onOfflineHandler = null;
  let onIpcChangedHandler = null;

  function clearPendingOfflineTimer() {
    if (pendingOfflineTimer && typeof root.clearTimeout === 'function') {
      root.clearTimeout(pendingOfflineTimer);
    }
    pendingOfflineTimer = null;
  }

  function getI18nLogic() {
    const bag = root.__TWFOX_INTERNAL__ || internals;
    return (bag && bag.i18nLogic) || root.TWFOX_I18N_LOGIC || null;
  }

  function getLocale() {
    try {
      const api = root.__TWFOX_TETRIO__;
      if (api && typeof api.getConfig === 'function') {
        const cfg = api.getConfig();
        const raw = cfg && cfg.language && cfg.language.locale;
        const i18n = getI18nLogic();
        if (i18n && typeof i18n.normalizeLocale === 'function') {
          return i18n.normalizeLocale(raw);
        }
        return raw === 'es' ? 'es' : 'en';
      }
      if (root.localStorage) {
        const rawJson = root.localStorage.getItem(CONFIG_STORAGE_KEY);
        if (rawJson) {
          const parsed = JSON.parse(rawJson);
          const raw = parsed && parsed.language && parsed.language.locale;
          const i18n = getI18nLogic();
          if (i18n && typeof i18n.normalizeLocale === 'function') {
            return i18n.normalizeLocale(raw);
          }
          return raw === 'es' ? 'es' : 'en';
        }
      }
    } catch (_) {}
    return 'en';
  }

  function tr(enText) {
    const i18n = getI18nLogic();
    return i18n && typeof i18n.translateText === 'function'
      ? i18n.translateText(enText, getLocale())
      : enText;
  }

  function getState() {
    return Object.assign({}, state);
  }

  function isOffline() {
    return Boolean(state.offline);
  }

  function isBootedOffline() {
    return Boolean(state.bootedOffline);
  }

  function emit() {
    const snap = getState();
    for (const fn of listeners) {
      try {
        fn(snap);
      } catch (_) {}
    }
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') return function () {};
    listeners.add(fn);
    try {
      fn(getState());
    } catch (_) {}
    return function () {
      listeners.delete(fn);
    };
  }

  function ensureStyle() {
    const doc = root.document;
    if (!doc || !doc.head) return;
    if (doc.getElementById(STYLE_ID)) return;
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = [
      '#' + BAR_ID + ' {',
      '  position: fixed;',
      '  top: 8px;',
      '  left: 50%;',
      '  transform: translateX(-50%);',
      '  z-index: 999999;',
      '  display: inline-flex;',
      '  align-items: center;',
      '  gap: 10px;',
      '  padding: 6px 12px;',
      '  border-radius: 6px;',
      '  background: rgba(24, 18, 12, 0.94);',
      '  border: 2px solid #ff942e;',
      '  color: #ffe8cf;',
      '  font-family: HUN, Consolas, sans-serif;',
      '  font-size: 13px;',
      '  letter-spacing: 0.04em;',
      '  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.55);',
      '  pointer-events: auto;',
      '}',
      '#' + BAR_ID + '.is-restored {',
      '  background: rgba(12, 32, 22, 0.95);',
      '  border-color: #36e07d;',
      '  color: #d7ffe8;',
      '}',
      '#' + BAR_ID + '.hidden { display: none !important; }',
      '.twfox-offline-dot {',
      '  width: 9px;',
      '  height: 9px;',
      '  border-radius: 50%;',
      '  background: #ff942e;',
      '  flex-shrink: 0;',
      '}',
      '#' + BAR_ID + '.is-restored .twfox-offline-dot {',
      '  background: #36e07d;',
      '}',
      '.twfox-offline-btn {',
      '  padding: 4px 10px;',
      '  border-radius: 4px;',
      '  border: 1px solid #ff942e;',
      '  background: #4e2b10;',
      '  color: #fff2e0;',
      '  font-family: inherit;',
      '  font-size: 12px;',
      '  font-weight: 700;',
      '  cursor: pointer;',
      '}',
      '.twfox-offline-btn:hover { background: #6b3b16; }',
      '.twfox-offline-btn:disabled { opacity: 0.6; cursor: default; }',
      'body.ingame.idlemouse #' + BAR_ID + ',',
      'body.ingame.idlemouse #' + BAR_ID + ' * {',
      '  cursor: none !important;',
      '  pointer-events: none !important;',
      '}',
      '#' + BAR_ID + '.is-restored .twfox-offline-btn {',
      '  border-color: #36e07d;',
      '  background: #175c34;',
      '  color: #e9fff1;',
      '}',
      '#' + BAR_ID + '.is-restored .twfox-offline-btn:hover { background: #1e7a45; }',
      '.twfox-offline-btn.is-secondary {',
      '  background: transparent;',
      '  border-color: rgba(255,255,255,0.3);',
      '  color: #d5e6dc;',
      '}',
      '.twfox-offline-btn.hidden { display: none !important; }',
      'body.twfox-offline-mode #twfoxtetrio-top-hud {',
      '  top: 52px !important;',
      '}',
      '#twfoxtetrio-offline-solo-warn {',
      '  width: 100%;',
      '  box-sizing: border-box;',
      '  margin: 0 0 10px;',
      '  padding: 9px 14px;',
      '  border-radius: 5px;',
      '  background: rgba(42, 24, 10, 0.9);',
      '  border: 1.5px solid #ff942e;',
      '  color: #ffdcb5;',
      '  font-family: HUN, Consolas, sans-serif;',
      '  font-size: 13px;',
      '  font-weight: 700;',
      '  letter-spacing: 0.03em;',
      '  text-align: center;',
      '}',
      '#twfoxtetrio-offline-solo-warn.hidden { display: none !important; }',
      '#' + TOAST_ID + ' {',
      '  position: fixed;',
      '  top: 52px;',
      '  left: 50%;',
      '  transform: translateX(-50%);',
      '  z-index: 999999;',
      '  padding: 7px 14px;',
      '  border-radius: 5px;',
      '  background: rgba(34, 15, 15, 0.95);',
      '  border: 1px solid #ff5f5f;',
      '  color: #ffd7d7;',
      '  font-family: HUN, Consolas, sans-serif;',
      '  font-size: 13px;',
      '  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.5);',
      '  pointer-events: none;',
      '}',
      'body.twfox-offline-mode #play_multi,',
      'body.twfox-offline-mode #play_returntoroom,',
      'body.twfox-offline-mode #sig_channel,',
      'body.twfox-offline-mode #social,',
      'body.twfox-offline-mode #social_button,',
      'body.twfox-offline-mode #notif_button,',
      'body.twfox-offline-mode #twfoxtetrio-card-multi {',
      '  opacity: 0.42 !important;',
      '  filter: grayscale(75%) !important;',
      '  cursor: default !important;',
      '  position: relative;',
      '}',
      'body.twfox-offline-mode #play_multi::after,',
      'body.twfox-offline-mode #play_returntoroom::after,',
      'body.twfox-offline-mode #sig_channel::after,',
      'body.twfox-offline-mode #twfoxtetrio-card-multi::after {',
      '  content: attr(data-twfox-offline-badge);',
      '  position: absolute;',
      '  top: 10px;',
      '  right: 12px;',
      '  padding: 3px 8px;',
      '  border-radius: 4px;',
      '  background: rgba(20, 12, 8, 0.92);',
      '  border: 1px solid #ff942e;',
      '  color: #ffd4a3;',
      '  font-size: 11px;',
      '  font-weight: 700;',
      '  letter-spacing: 0.08em;',
      '  pointer-events: none;',
      '}',
      '#' + ERROR_BOX_ID + ' {',
      '  margin: 18px auto 0;',
      '  max-width: 520px;',
      '  padding: 14px 18px;',
      '  border-radius: 6px;',
      '  background: rgba(24, 18, 12, 0.92);',
      '  border: 2px solid #ff8c2e;',
      '  color: #ffe8cf;',
      '  font-family: HUN, Consolas, sans-serif;',
      '  text-align: center;',
      '  z-index: 999999;',
      '  position: relative;',
      '}',
      '#' + ERROR_BOX_ID + ' p { margin: 0 0 10px; font-size: 14px; }',
      '#' + ERROR_BOX_ID + ' .twfox-err-actions { display: flex; gap: 10px; justify-content: center; flex-wrap: wrap; }'
    ].join('\n');
    doc.head.appendChild(style);
  }

  function showBlockedToast(customMessage) {
    const doc = root.document;
    if (!doc || !doc.body) return;
    ensureStyle();
    let el = doc.getElementById(TOAST_ID);
    if (!el) {
      el = doc.createElement('div');
      el.id = TOAST_ID;
      el.setAttribute('data-twfox-no-i18n', '1');
      doc.body.appendChild(el);
    }
    el.textContent = customMessage || tr('Offline mode: Solo & Config only');
    el.classList.remove('hidden');
    if (toastTimer && typeof root.clearTimeout === 'function') {
      root.clearTimeout(toastTimer);
    }
    if (typeof root.setTimeout === 'function') {
      toastTimer = root.setTimeout(function () {
        toastTimer = null;
        if (el && el.parentNode) el.parentNode.removeChild(el);
      }, 2800);
      if (toastTimer && typeof toastTimer.unref === 'function') toastTimer.unref();
    }
  }

  function syncLockedBadges() {
    const doc = root.document;
    if (!doc) return;
    const badgeText = tr('NO WIFI');
    for (const sel of logic.LOCKED_SELECTORS) {
      const id = sel.startsWith('#') ? sel.slice(1) : sel;
      const el = doc.getElementById(id);
      if (el && typeof el.setAttribute === 'function') {
        el.setAttribute('data-twfox-offline-badge', badgeText);
      }
    }
  }

  function ensureBarElement() {
    const doc = root.document;
    if (!doc || !doc.body) return null;
    ensureStyle();
    let bar = doc.getElementById(BAR_ID);
    if (bar) return bar;

    bar = doc.createElement('div');
    bar.id = BAR_ID;
    bar.className = 'hidden';
    bar.setAttribute('data-twfox-no-i18n', '1');

    const dot = doc.createElement('span');
    dot.className = 'twfox-offline-dot';

    const label = doc.createElement('span');
    label.id = 'twfoxtetrio-offline-label';

    const primaryBtn = doc.createElement('button');
    primaryBtn.id = 'twfoxtetrio-offline-btn';
    primaryBtn.type = 'button';
    primaryBtn.className = 'twfox-offline-btn';

    const secondaryBtn = doc.createElement('button');
    secondaryBtn.id = 'twfoxtetrio-offline-dismiss-btn';
    secondaryBtn.type = 'button';
    secondaryBtn.className = 'twfox-offline-btn is-secondary hidden';

    primaryBtn.addEventListener('click', function () {
      if (state.wifiRestored) {
        if (state.bootedOffline) {
          reconnectOnline();
        } else {
          dismissRestoredBanner();
        }
      } else {
        checkWifi();
      }
    });

    secondaryBtn.addEventListener('click', function () {
      dismissRestoredBanner();
    });

    bar.appendChild(dot);
    bar.appendChild(label);
    bar.appendChild(primaryBtn);
    bar.appendChild(secondaryBtn);
    doc.body.appendChild(bar);
    return bar;
  }

  function syncSoloWarningBanner() {
    const doc = root.document;
    if (!doc) return;
    const soloMenu = doc.getElementById('solo_menu');
    let warn = doc.getElementById('twfoxtetrio-offline-solo-warn');
    if (!state.offline) {
      if (warn && warn.classList) warn.classList.add('hidden');
      return;
    }
    if (!soloMenu) return;
    if (!warn) {
      warn = doc.createElement('div');
      warn.id = 'twfoxtetrio-offline-solo-warn';
      warn.setAttribute('data-twfox-no-i18n', '1');
      if (soloMenu.firstChild && typeof soloMenu.insertBefore === 'function') {
        soloMenu.insertBefore(warn, soloMenu.firstChild);
      } else {
        soloMenu.appendChild(warn);
      }
    }
    warn.textContent = tr('OFFLINE MODE: Progress, scores & Zen level are locked and will not be saved until WiFi returns.');
    if (warn.classList) warn.classList.remove('hidden');
  }

  function renderUi() {
    const doc = root.document;
    if (!doc || !doc.body) return;

    ensureStyle();
    if (doc.body.classList && typeof doc.body.classList.toggle === 'function') {
      doc.body.classList.toggle('twfox-offline-mode', Boolean(state.offline));
    }
    syncLockedBadges();
    syncSoloWarningBanner();

    const viewState = logic.buildOfflineBarState(state);
    const bar = ensureBarElement();
    if (!bar) return;

    const labelEl = doc.getElementById('twfoxtetrio-offline-label');
    const primaryBtn = doc.getElementById('twfoxtetrio-offline-btn');
    const secondaryBtn = doc.getElementById('twfoxtetrio-offline-dismiss-btn');

    if (!viewState.visible) {
      bar.classList.add('hidden');
      bar.classList.remove('is-restored');
      return;
    }

    bar.classList.remove('hidden');
    bar.classList.toggle('is-restored', viewState.tone === 'ok');

    if (labelEl) labelEl.textContent = tr(viewState.labelKey);
    if (primaryBtn) {
      primaryBtn.textContent = tr(viewState.buttonKey);
      primaryBtn.disabled = Boolean(state.checking);
    }
    if (secondaryBtn) {
      if (viewState.secondaryButtonKey) {
        secondaryBtn.textContent = tr(viewState.secondaryButtonKey);
        secondaryBtn.classList.remove('hidden');
      } else {
        secondaryBtn.classList.add('hidden');
      }
    }
  }

  function dismissRestoredBanner() {
    state.dismissed = true;
    state.wifiRestored = false;
    renderUi();
    emit();
  }

  async function probeViaFetchFallback() {
    if (typeof root.fetch !== 'function') {
      return { online: root.navigator ? root.navigator.onLine !== false : false };
    }
    try {
      const resp = await root.fetch('https://tetr.io/api/server/environment', {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store'
      });
      return { online: Boolean(resp && resp.status >= 200 && resp.status < 500) };
    } catch (_) {
      return { online: false };
    }
  }

  async function probeWifiRaw() {
    let isOnline = false;
    if (root.IPC && typeof root.IPC.invoke === 'function') {
      const res = await root.IPC.invoke('twfoxtetrio-check-wifi');
      isOnline = Boolean(res && res.online);
      if (res && typeof res.hasCache === 'boolean') state.hasCache = res.hasCache;
    } else {
      const res = await probeViaFetchFallback();
      isOnline = Boolean(res && res.online);
    }
    return isOnline;
  }

  async function checkWifi(opts) {
    const silent = Boolean(opts && opts.silent);
    if (state.checking) return { online: false, busy: true };
    if (!silent) {
      state.checking = true;
      state.checkFailed = false;
      renderUi();
      emit();
    }

    let isOnline = false;
    try {
      isOnline = await probeWifiRaw();
    } catch (_) {
      isOnline = false;
    }

    state.checking = false;
    state.lastCheckedAt = Date.now();
    if (isOnline) {
      clearPendingOfflineTimer();
      state.wifiRestored = true;
      state.checkFailed = false;
      state.dismissed = false;
      if (!state.bootedOffline) {
        state.offline = false;
      }
      renderUi();
      emit();
    } else if (!silent) {
      state.wifiRestored = false;
      state.checkFailed = true;
      renderUi();
      emit();
    }

    return { online: isOnline, state: getState() };
  }

  async function reconnectOnline() {
    if (root.IPC && typeof root.IPC.invoke === 'function') {
      try {
        const res = await root.IPC.invoke('twfoxtetrio-reconnect-online', { force: false });
        if (res && res.ok) {
          state.offline = false;
          state.bootedOffline = false;
          state.wifiRestored = false;
          renderUi();
          emit();
          return res;
        }
        state.wifiRestored = false;
        state.checkFailed = true;
        renderUi();
        emit();
        return res || { ok: false, online: false };
      } catch (_) {}
    }

    state.offline = false;
    state.wifiRestored = false;
    renderUi();
    emit();
    if (root.location && typeof root.location.reload === 'function') {
      root.location.reload();
    }
    return { ok: true, online: true };
  }

  async function syncStatusFromMain() {
    let browserOffline = false;
    try {
      if (root.navigator && root.navigator.onLine === false) {
        browserOffline = true;
      }
    } catch (_) {}

    if (root.IPC && typeof root.IPC.invoke === 'function') {
      try {
        const res = await root.IPC.invoke('twfoxtetrio-offline-status');
        if (res && typeof res === 'object') {
          state.hasCache = Boolean(res.hasCache);
          state.bootedOffline = Boolean(res.bootedOffline);
          const nextOffline = Boolean(res.offlineMode);
          if (nextOffline && !state.offline) {
            state.wifiRestored = false;
            state.dismissed = false;
          }
          state.offline = nextOffline;
          renderUi();
          emit();
          if (!nextOffline && browserOffline) {
            probeWifiRaw()
              .then((online) => {
                if (!online && !state.offline) {
                  state.offline = true;
                  state.wifiRestored = false;
                  state.dismissed = false;
                  renderUi();
                  emit();
                }
              })
              .catch(() => {});
          }
          return getState();
        }
      } catch (_) {}
    }

    state.offline = browserOffline;
    renderUi();
    emit();
    return getState();
  }

  async function initErrorPageHelper() {
    const doc = root.document;
    if (!doc || !doc.body) return;
    ensureStyle();

    let status = { hasCache: false };
    if (root.IPC && typeof root.IPC.invoke === 'function') {
      try {
        status = (await root.IPC.invoke('twfoxtetrio-offline-status')) || { hasCache: false };
      } catch (_) {}
    }

    let box = doc.getElementById(ERROR_BOX_ID);
    if (!box) {
      box = doc.createElement('div');
      box.id = ERROR_BOX_ID;
      box.setAttribute('data-twfox-no-i18n', '1');
      doc.body.appendChild(box);
    }

    box.innerHTML = '';
    const msg = doc.createElement('p');
    msg.id = 'twfoxtetrio-error-offline-msg';
    msg.textContent = status.hasCache
      ? tr('No internet connection. Play local Solo & Config offline or check WiFi.')
      : tr('Open TETR.IO once with internet to enable offline mode.');

    const actions = doc.createElement('div');
    actions.className = 'twfox-err-actions';

    if (status.hasCache) {
      const playBtn = doc.createElement('button');
      playBtn.id = 'twfoxtetrio-error-play-offline-btn';
      playBtn.type = 'button';
      playBtn.className = 'twfox-offline-btn';
      playBtn.textContent = tr('PLAY OFFLINE (SOLO & CONFIG)');
      playBtn.addEventListener('click', function () {
        if (root.IPC && typeof root.IPC.invoke === 'function') {
          root.IPC.invoke('twfoxtetrio-enter-offline');
        }
      });
      actions.appendChild(playBtn);
    }

    const checkBtn = doc.createElement('button');
    checkBtn.id = 'twfoxtetrio-error-check-wifi-btn';
    checkBtn.type = 'button';
    checkBtn.className = 'twfox-offline-btn is-secondary';
    checkBtn.textContent = tr('CHECK WIFI CONNECTION');
    checkBtn.addEventListener('click', async function () {
      checkBtn.disabled = true;
      checkBtn.textContent = tr('CHECKING WIFI...');
      let isOnline = false;
      if (root.IPC && typeof root.IPC.invoke === 'function') {
        try {
          const probe = await root.IPC.invoke('twfoxtetrio-check-wifi');
          isOnline = Boolean(probe && probe.online);
          if (isOnline) {
            await root.IPC.invoke('twfoxtetrio-reconnect-online', { force: true });
            return;
          }
        } catch (_) {}
      }
      checkBtn.disabled = false;
      checkBtn.textContent = tr('CHECK WIFI CONNECTION');
      if (!isOnline) {
        msg.textContent = tr('NO WIFI SIGNAL');
      }
    });
    actions.appendChild(checkBtn);

    box.appendChild(msg);
    box.appendChild(actions);

    const retryBtn = doc.getElementById('retry');
    if (retryBtn && !retryBtn.__twfoxRetryBound && typeof retryBtn.addEventListener === 'function') {
      retryBtn.__twfoxRetryBound = true;
      retryBtn.addEventListener(
        'click',
        function () {
          if (root.IPC && typeof root.IPC.invoke === 'function') {
            try {
              root.IPC.invoke('twfoxtetrio-reconnect-online', { force: true, noNavigate: true });
            } catch (_) {}
          }
        },
        true
      );
    }
  }

  function installEventListeners() {
    const doc = root.document;
    if (doc && !captureClickHandler) {
      captureClickHandler = function (ev) {
        if (!state.offline) return;
        const target = ev && ev.target;
        if (!target || !logic.isElementBlockedOffline(target)) return;
        if (typeof ev.preventDefault === 'function') ev.preventDefault();
        if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation();
        if (typeof ev.stopPropagation === 'function') ev.stopPropagation();
        showBlockedToast(tr('Offline mode: Solo & Config only'));
      };
      doc.addEventListener('click', captureClickHandler, true);
    }

    if (typeof root.addEventListener === 'function') {
      if (!onOfflineHandler) {
        onOfflineHandler = function () {
          if (state.offline || pendingOfflineTimer) return;
          if (typeof root.setTimeout !== 'function') {
            state.offline = true;
            state.wifiRestored = false;
            state.dismissed = false;
            state.checkFailed = false;
            renderUi();
            emit();
            return;
          }
          pendingOfflineTimer = root.setTimeout(function () {
            pendingOfflineTimer = null;
            if (state.offline) return;
            probeWifiRaw()
              .then(function (isOnline) {
                if (isOnline || state.offline) return;
                state.offline = true;
                state.wifiRestored = false;
                state.dismissed = false;
                state.checkFailed = false;
                renderUi();
                emit();
              })
              .catch(function () {
                if (state.offline) return;
                state.offline = true;
                state.wifiRestored = false;
                state.dismissed = false;
                state.checkFailed = false;
                renderUi();
                emit();
              });
          }, OFFLINE_CONFIRM_DELAY_MS);
          if (pendingOfflineTimer && typeof pendingOfflineTimer.unref === 'function') {
            pendingOfflineTimer.unref();
          }
        };
        root.addEventListener('offline', onOfflineHandler);
      }
      if (!onOnlineHandler) {
        onOnlineHandler = function () {
          clearPendingOfflineTimer();
          if (state.offline || state.bootedOffline) {
            checkWifi({ silent: true });
          }
        };
        root.addEventListener('online', onOnlineHandler);
      }
    }

    if (root.IPC && typeof root.IPC.on === 'function' && !onIpcChangedHandler) {
      onIpcChangedHandler = function (_ev, payload) {
        if (!payload || typeof payload !== 'object') return;
        state.hasCache = Boolean(payload.hasCache);
        state.bootedOffline = Boolean(payload.bootedOffline);
        state.offline = Boolean(payload.offlineMode);
        if (!state.offline && !state.bootedOffline) {
          state.wifiRestored = false;
        }
        renderUi();
        emit();
      };
      root.IPC.on('twfoxtetrio-offline-changed', onIpcChangedHandler);
    }

    if (root.__TWFOX_TETRIO__ && typeof root.__TWFOX_TETRIO__.subscribe === 'function' && !runtimeUnsub) {
      runtimeUnsub = root.__TWFOX_TETRIO__.subscribe(function () {
        if (state.offline || state.wifiRestored) {
          renderUi();
        }
      });
    }

    if (!pollTimer && typeof root.setInterval === 'function' && !root.__TWFOX_DISABLE_OFFLINE_POLL__) {
      pollTimer = root.setInterval(function () {
        if (state.offline && !state.wifiRestored && !state.checking) {
          checkWifi({ silent: true });
        }
      }, 20000);
      if (pollTimer && typeof pollTimer.unref === 'function') pollTimer.unref();
    }
  }

  function initFeature() {
    if (initialized) return;
    initialized = true;

    const loc = root.location;
    if (loc && loc.protocol === 'file:') {
      if (root.document && root.document.readyState === 'loading' && typeof root.document.addEventListener === 'function') {
        root.document.addEventListener('DOMContentLoaded', () => {
          initErrorPageHelper();
        });
      } else {
        initErrorPageHelper();
      }
      return;
    }

    installEventListeners();
    syncStatusFromMain();
  }

  function destroy() {
    initialized = false;
    clearPendingOfflineTimer();
    if (pollTimer && typeof root.clearInterval === 'function') {
      root.clearInterval(pollTimer);
      pollTimer = null;
    }
    if (toastTimer && typeof root.clearTimeout === 'function') {
      root.clearTimeout(toastTimer);
      toastTimer = null;
    }
    if (runtimeUnsub) {
      runtimeUnsub();
      runtimeUnsub = null;
    }
    if (root.document && typeof root.document.removeEventListener === 'function' && captureClickHandler) {
      root.document.removeEventListener('click', captureClickHandler, true);
      captureClickHandler = null;
    }
    if (typeof root.removeEventListener === 'function') {
      if (onOfflineHandler) root.removeEventListener('offline', onOfflineHandler);
      if (onOnlineHandler) root.removeEventListener('online', onOnlineHandler);
    }
    if (root.IPC && typeof root.IPC.removeListener === 'function' && onIpcChangedHandler) {
      root.IPC.removeListener('twfoxtetrio-offline-changed', onIpcChangedHandler);
    }
    onOfflineHandler = null;
    onOnlineHandler = null;
    onIpcChangedHandler = null;
    listeners.clear();
  }

  const publicApi = {
    getState,
    isOffline,
    isBootedOffline,
    syncStatusFromMain,
    checkWifi,
    reconnectOnline,
    dismissRestoredBanner,
    subscribe,
    renderUi,
    showBlockedToast,
    destroy
  };

  root.__TWFOX_OFFLINE__ = publicApi;
  internals.offlineMode = publicApi;

  const runtimeApi = root.__TWFOX_TETRIO__;
  if (runtimeApi && typeof runtimeApi.registerFeature === 'function') {
    runtimeApi.registerFeature('offline-mode', initFeature);
  } else {
    initFeature();
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
