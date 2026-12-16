'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const logic = require('../src/features/offline-logic');

test('isCacheableTetrioAsset and isCacheableTetrioApi classify TETR.IO URLs safely', () => {
  assert.equal(logic.isCacheableTetrioAsset('https://tetr.io/'), true);
  assert.equal(logic.isCacheableTetrioAsset('https://tetr.io/bootstrap.js?hv=123'), true);
  assert.equal(logic.isCacheableTetrioAsset('https://tetr.io/js/tetrio.js?hv=123'), true);
  assert.equal(logic.isCacheableTetrioAsset('https://tetr.io/css/tetrio.css?hv=123'), true);
  assert.equal(logic.isCacheableTetrioAsset('https://tetr.io/res/favicon.ico'), true);
  assert.equal(logic.isCacheableTetrioAsset('https://tetr.io/sfx/tetrio.ogg.rsd'), true);
  assert.equal(logic.isCacheableTetrioAsset('https://tetr.io/about/homebanner.html'), true);
  assert.equal(logic.isCacheableTetrioAsset('https://tetr.io/about/patchnotes/notes.json'), true);
  assert.equal(logic.isCacheableTetrioAsset('https://tetr.io/api/server/environment'), false);
  assert.equal(logic.isCacheableTetrioAsset('https://tetr.io/ribbon/1'), false);
  assert.equal(logic.isCacheableTetrioAsset('https://ch.tetr.io/js/tetrio.js'), false);
  assert.equal(logic.isCacheableTetrioAsset('https://raw.githubusercontent.com/Foxcrack/twfoxtetrio/main/package.json'), false);

  assert.equal(logic.isCacheableTetrioApi('https://tetr.io/api/server/environment'), 'environment');
  assert.equal(logic.isCacheableTetrioApi('https://tetr.io/api/users/me'), 'user_me');
  assert.equal(logic.isCacheableTetrioApi('https://tetr.io/api/records/me'), 'records_me');
  assert.equal(logic.isCacheableTetrioApi('https://tetr.io/api/rooms/join'), null);
});

test('sanitizeCachedUserMe strips sensitive auth fields without mutating original', () => {
  const original = {
    success: true,
    token: 'secret-jwt',
    user: {
      _id: 'abc',
      username: 'TWFOXCRACK',
      role: 'user',
      email: 'fox@example.com',
      totp: { enabled: true },
      session: 'abc',
      connections: { discord: { id: '123' } },
      xp: 9999,
      records: { '40l': { record: { endcontext: { finalTime: 25000 } } } }
    }
  };
  const sanitized = logic.sanitizeCachedUserMe(original);
  assert.equal(sanitized.token, undefined);
  assert.equal(sanitized.user.email, undefined);
  assert.equal(sanitized.user.totp, undefined);
  assert.equal(sanitized.user.session, undefined);
  assert.equal(sanitized.user.connections, undefined);
  assert.equal(sanitized.user.username, 'TWFOXCRACK');
  assert.equal(sanitized.user.xp, 9999);
  assert.equal(original.user.email, 'fox@example.com');
});

test('buildOfflineApiResponse serves cached Solo/Config endpoints and blocks online endpoints', () => {
  const cachedApi = {
    environment: { success: true, signature: { version: 1, client: { build: { id: 'b123' } } } },
    user_me: { success: true, user: { _id: 'u1', username: 'FOX', role: 'user', email: 'secret@x.y' } },
    records_me: { success: true, records: { blitz: {} } }
  };

  const envRes = logic.buildOfflineApiResponse('GET', '/api/server/environment', cachedApi);
  assert.equal(envRes.status, 200);
  assert.equal(envRes.body.signature.client.build.id, 'b123');

  const meRes = logic.buildOfflineApiResponse('GET', '/api/users/me', cachedApi);
  assert.equal(meRes.body.user.username, 'FOX');
  assert.equal(meRes.body.user.email, undefined);

  const anonMe = logic.buildOfflineApiResponse('GET', '/api/users/me', {});
  assert.equal(anonMe.body.user.username, 'OFFLINE-FOX');
  assert.equal(anonMe.body.user.role, 'anon');

  const joinRes = logic.buildOfflineApiResponse('POST', '/api/users/anonymousJoin', {});
  assert.equal(joinRes.body.success, true);

  const anchorRes = logic.buildOfflineApiResponse('POST', '/api/games/anchor', {});
  assert.equal(anchorRes.body.success, true);

  const submitRes = logic.buildOfflineApiResponse('POST', '/api/games/submit', {});
  assert.equal(submitRes.body.success, false);

  const ribbonRes = logic.buildOfflineApiResponse('GET', '/api/server/ribbon', {});
  assert.equal(ribbonRes.body.success, false);
});

test('isElementBlockedOffline blocks multiplayer and allows solo/config/practice/offline bar', () => {
  const mkNode = (id, parent) => ({ id, parentNode: parent || null });
  const multi = mkNode('play_multi');
  const multiChild = mkNode('', multi);
  const channel = mkNode('sig_channel');
  const foxMulti = mkNode('twfoxtetrio-card-multi');
  const solo = mkNode('play_solo');
  const soloChild = mkNode('', solo);
  const config = mkNode('sig_config');
  const foxPractice = mkNode('twfoxtetrio-card-practice');
  const foxConfig = mkNode('twfoxtetrio-card-config');
  const offlineBar = mkNode('twfoxtetrio-offline-bar');

  assert.equal(logic.isElementBlockedOffline(multi), true);
  assert.equal(logic.isElementBlockedOffline(multiChild), true);
  assert.equal(logic.isElementBlockedOffline(channel), true);
  assert.equal(logic.isElementBlockedOffline(foxMulti), true);

  assert.equal(logic.isElementBlockedOffline(solo), false);
  assert.equal(logic.isElementBlockedOffline(soloChild), false);
  assert.equal(logic.isElementBlockedOffline(config), false);
  assert.equal(logic.isElementBlockedOffline(foxPractice), false);
  assert.equal(logic.isElementBlockedOffline(foxConfig), false);
  assert.equal(logic.isElementBlockedOffline(offlineBar), false);
});

test('buildOfflineBarState handles offline, checking, failed, and wifi restored states', () => {
  assert.equal(logic.buildOfflineBarState({ offline: false, wifiRestored: false }).visible, false);

  const off = logic.buildOfflineBarState({ offline: true });
  assert.equal(off.visible, true);
  assert.equal(off.tone, 'warn');
  assert.equal(off.buttonKey, 'CHECK WIFI CONNECTION');

  const chk = logic.buildOfflineBarState({ offline: true, checking: true });
  assert.equal(chk.buttonKey, 'CHECKING WIFI...');

  const fail = logic.buildOfflineBarState({ offline: true, checkFailed: true });
  assert.equal(fail.labelKey, 'NO WIFI SIGNAL');

  const restoredBoot = logic.buildOfflineBarState({ offline: true, bootedOffline: true, wifiRestored: true });
  assert.equal(restoredBoot.tone, 'ok');
  assert.equal(restoredBoot.buttonKey, 'RECONNECT ONLINE');
  assert.equal(restoredBoot.secondaryButtonKey, 'DISMISS');

  const restoredSoft = logic.buildOfflineBarState({ offline: false, bootedOffline: false, wifiRestored: true });
  assert.equal(restoredSoft.buttonKey, 'DISMISS');
  assert.equal(restoredSoft.secondaryButtonKey, '');
});

test('extractBuildIdFromTetrioPath and encodeMsgpack build valid binary theorypack payloads', () => {
  assert.equal(
    logic.extractBuildIdFromTetrioPath('/js/tetrio.js?hv=f3e71a9a1.b554ad12d2f1.20261202T165821'),
    '20261202T165821'
  );
  assert.equal(logic.extractBuildIdFromTetrioPath('/js/tetrio.js'), '');

  const envFallback = logic.buildOfflineApiResponse('GET', '/api/server/environment', {}, { buildId: '20261202T165821' });
  assert.equal(envFallback.body.vx, 'AAAAAAAAAAAAAAAAAAAAAA==');
  assert.equal(envFallback.body.stats.players, 0);
  assert.equal(envFallback.body.signature.client.build.id, '20261202T165821');

  const packedOk = logic.encodeMsgpack({ success: true });
  assert.ok(packedOk instanceof Uint8Array);
  // msgpackr record ext (0xd4 0x72 0x40) so Unpackr({ bundleStrings: true }) decodes plain objects (not Map)
  assert.equal(packedOk[0], 0xd4);
  assert.equal(packedOk[1], 0x72);
  assert.equal(packedOk[2], 0x40);
  assert.equal(packedOk[packedOk.length - 1], 0xc3);

  const subRes = logic.buildOfflineApiResponse('POST', '/api/games/submit', {});
  assert.equal(subRes.body.success, false);
  assert.equal(subRes.body.error.msg, 'Score not saved (no WiFi)');

  const packedSub = logic.encodeMsgpack(subRes.body);
  assert.equal(packedSub[0], 0xd4);
  assert.equal(packedSub[1], 0x72);
  assert.ok(Buffer.from(packedSub).toString('utf8').includes('Score not saved (no WiFi)'));

  const packedUser = logic.encodeMsgpack(logic.createSyntheticOfflineUser());
  assert.ok(packedUser.length > 50);
  assert.ok(Buffer.from(packedUser).toString('utf8').includes('OFFLINE-FOX'));
});
