/* Plattform: Geräte-Sitzungen (Bearer + Refresh-Rotation), Wiederverwendungserkennung, Geräteliste/Widerruf, MFA, Bearer==Cookie, CSRF, Versionierung. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { platformSuite, PW } from './helpers/platform-stack.mjs';
import { sha256 } from '../core/security.mjs';
import { deprecationHeaders, compareVersions, parseClientHeader, requestIdOf } from '../core/api-meta.mjs';

const P = await platformSuite(); const { skip } = P;
test.after(() => P.done());

test('Geräte-Login: Tokens mit Präfix, nur Hash in der Datenbank, kein Cookie, Geräteangaben bereinigt', { skip }, async () => {
  const S = await P.stack(); const u = await S.user('dev1@example.test');
  const { r, body } = await S.deviceLogin('dev1@example.test', { totp: S.code(u.secret) }, { name: '<b>Mein</b> iPhone', platform: 'ios', appVersion: '2.1.0', deviceId: 'abcdefgh-12345678' });
  assert.equal(r.status, 200); assert.equal(r.headers.get('set-cookie'), null); assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.ok(body.accessToken.startsWith('tvo_at_') && body.refreshToken.startsWith('tvo_rt_')); assert.equal(body.tokenType, 'Bearer');
  const row = (await P.owner('SELECT * FROM sessions WHERE id = $1', [body.deviceId])).rows[0];
  assert.equal(row.kind, 'device'); assert.equal(row.token_hash, sha256(body.accessToken)); assert.equal(row.refresh_hash, sha256(body.refreshToken));
  assert.ok(!JSON.stringify(row).includes(body.accessToken) && !JSON.stringify(row).includes(body.refreshToken), 'Klartext-Token nicht gespeichert');
  assert.ok(!row.device_name.includes('<'), 'Anzeigename bereinigt'); assert.equal(row.platform, 'ios'); assert.equal(row.app_version, '2.1.0');
  assert.ok(row.device_hash && !row.device_hash.includes('abcdefgh'), 'Gerätekennung nur gehasht');
  assert.ok(new Date(body.expiresAt) - Date.now() <= 15 * 60e3 + 5000, 'Zugriffs-Token kurzlebig');
  assert.ok(new Date(body.refreshExpiresAt) - Date.now() > 29 * 86400e3, 'Refresh ca. 30 Tage');
  // Zugriffs-Token als Refresh bzw. Refresh als Zugriff funktioniert nicht
  const c2 = S.client(); c2.setBearer(body.refreshToken); assert.equal((await c2.get('/me')).status, 401);
  assert.equal((await S.client().post('/auth/token/refresh', { refreshToken: body.accessToken })).status, 401);
});

test('MFA-Pflicht beim Geräte-Login wie im Web; falsche Zugangsdaten → 401; Sperre wie Login', { skip }, async () => {
  const S = await P.stack(); const u = await S.user('dev2@example.test');
  let r = await S.deviceLogin('dev2@example.test'); assert.equal(r.r.status, 401); assert.equal(r.body.error, 'mfa_erforderlich');
  r = await S.deviceLogin('dev2@example.test', { totp: '000000' }); assert.equal(r.r.status, 401); assert.equal(r.body.error, 'anmeldung_fehlgeschlagen');
  r = await S.deviceLogin('dev2@example.test', { totp: S.code(u.secret, 1) }); assert.equal(r.r.status, 200);
  // Konto ohne eingerichtete MFA, aber Pflichtrolle (Inhaber) → eingeschränkte Sitzung: nur /me und MFA-Einrichtung
  const v = await S.user('dev2b@example.test', { mfa: false });
  const d = await S.deviceLogin('dev2b@example.test'); assert.equal(d.r.status, 200); assert.equal(d.body.mfaRestricted, true);
  assert.equal((await d.c.get('/assistants')).status, 403); assert.equal((await d.c.get('/assistants')).body.error, 'mfa_einrichtung_erforderlich');
  const setup = await d.c.post('/me/mfa/setup'); assert.equal(setup.status, 200);
  assert.equal((await d.c.post('/me/mfa/enable', { code: S.code(setup.body.secret) })).status, 200);
  assert.equal((await d.c.get('/assistants')).status, 200, 'nach MFA-Einrichtung frei');
  assert.ok(v.userId);
  // Sperre: 5 Fehlversuche
  const w = await S.user('dev2c@example.test', { mfa: false }); void w;
  for (let i = 0; i < 5; i++) await S.client().post('/auth/device/login', { email: 'dev2c@example.test', password: 'falsch-falsch-1' });
  assert.equal((await S.deviceLogin('dev2c@example.test')).r.status, 401, 'auch mit richtigem Passwort gesperrt');
});

test('Refresh-Rotation: neues Paar, altes Zugriffs-Token ungültig, Reuse-Erkennung widerruft die Sitzung + Audit + Hinweis-Mail', { skip }, async () => {
  const S = await P.stack(); const u = await S.user('dev3@example.test');
  const { body: b0, c } = await S.deviceLogin('dev3@example.test', { totp: S.code(u.secret) });
  const r1 = await S.client().post('/auth/token/refresh', { refreshToken: b0.refreshToken }); assert.equal(r1.status, 200);
  assert.notEqual(r1.body.refreshToken, b0.refreshToken); assert.notEqual(r1.body.accessToken, b0.accessToken); assert.equal(r1.body.deviceId, b0.deviceId);
  assert.equal((await c.get('/me')).status, 401, 'altes Zugriffs-Token mit der Rotation ungültig');
  const c1 = S.client(); c1.setBearer(r1.body.accessToken); assert.equal((await c1.get('/me')).status, 200);
  const r2 = await S.client().post('/auth/token/refresh', { refreshToken: r1.body.refreshToken }); assert.equal(r2.status, 200);
  // Wiederverwendung eines älteren Tokens (auch zwei Rotationen zurück)
  const bad = await S.client().post('/auth/token/refresh', { refreshToken: b0.refreshToken }); assert.equal(bad.status, 401); assert.equal(bad.body.error, 'refresh_ungueltig');
  const c2 = S.client(); c2.setBearer(r2.body.accessToken); assert.equal((await c2.get('/me')).status, 401, 'gesamte Sitzung widerrufen');
  assert.equal((await S.client().post('/auth/token/refresh', { refreshToken: r2.body.refreshToken })).status, 401, 'auch das aktuelle Refresh-Token ist tot');
  assert.ok((await P.owner("SELECT 1 FROM audit_log WHERE action = 'sitzung.token_wiederverwendung' AND tenant_id = $1", [u.tenantId])).rowCount >= 1);
  assert.ok((await S.acc.notify.outbox({ to: 'dev3@example.test' })).some((m) => m.template === 'device_session_revoked'));
  // Unbekanntes/abgelaufenes Token
  assert.equal((await S.client().post('/auth/token/refresh', { refreshToken: 'tvo_rt_' + 'x'.repeat(40) })).status, 401);
  assert.equal((await S.client().post('/auth/token/refresh', {})).status, 401);
  // abgelaufene Sitzung
  const d = await S.deviceLogin('dev3@example.test', { totp: S.code(u.secret, -1) }); assert.equal(d.r.status, 200, 'anderer Code im Fenster');
  await P.owner("UPDATE sessions SET expires_at = now() - interval '1 minute' WHERE id = $1", [d.body.deviceId]);
  assert.equal((await S.client().post('/auth/token/refresh', { refreshToken: d.body.refreshToken })).status, 401);
  // Zugriffs-Token abgelaufen, Refresh gültig
  const e = await S.deviceLogin('dev3@example.test', { totp: S.code(u.secret, 1) }); assert.equal(e.r.status, 200);
  await P.owner("UPDATE sessions SET access_expires_at = now() - interval '1 second' WHERE id = $1", [e.body.deviceId]);
  assert.equal((await e.c.get('/me')).status, 401); assert.equal((await S.client().post('/auth/token/refresh', { refreshToken: e.body.refreshToken })).status, 200);
});

test('Logout, Geräteliste (ohne IP-Hash), Widerruf, „alle anderen“, IDOR auf fremde Geräte', { skip }, async () => {
  const S = await P.stack(); const u = await S.user('dev4@example.test'); const v = await S.user('dev4b@example.test');
  const a = await S.deviceLogin('dev4@example.test', { totp: S.code(u.secret) }, { name: 'Gerät A', platform: 'android', appVersion: '1.0.0' });
  const b = await S.deviceLogin('dev4@example.test', { totp: S.code(u.secret, 1) }, { name: 'Gerät B', platform: 'ios', appVersion: '1.2.0' });
  const list = await a.c.get('/auth/devices'); assert.equal(list.status, 200);
  const names = list.body.devices.map((d) => d.name); assert.ok(names.includes('Gerät A') && names.includes('Gerät B'));
  assert.ok(list.body.devices.some((d) => d.kind === 'web' && d.platform === 'web'), 'Web-Sitzung gelistet');
  assert.equal(list.body.devices.filter((d) => d.current).length, 1); assert.equal(list.body.devices.find((d) => d.current).id, a.body.deviceId);
  assert.ok(!/ip|hash|token/i.test(JSON.stringify(list.body)), 'keine IP-/Hash-/Token-Felder');
  // IDOR: fremdes Gerät
  const x = await v.c.del(`/auth/devices/${a.body.deviceId}`); assert.equal(x.status, 404);
  assert.equal((await a.c.get('/me')).status, 200, 'fremder Widerruf ohne Wirkung');
  assert.equal((await v.c.get('/auth/devices')).body.devices.some((d) => d.id === a.body.deviceId), false);
  // A meldet B ab
  assert.equal((await a.c.del(`/auth/devices/${b.body.deviceId}`)).status, 200); assert.equal((await b.c.get('/me')).status, 401);
  assert.equal((await S.client().post('/auth/token/refresh', { refreshToken: b.body.refreshToken })).status, 401, 'Refresh eines abgemeldeten Geräts ungültig');
  // Alle anderen abmelden (inkl. Web-Sitzung des Nutzers)
  const rv = await a.c.post('/auth/devices/revoke-others'); assert.equal(rv.status, 200); assert.ok(rv.body.revoked >= 1);
  assert.equal((await u.c.get('/me')).status, 401, 'Web-Sitzung beendet'); assert.equal((await a.c.get('/me')).status, 200, 'aktuelles Gerät bleibt');
  // Logout des aktuellen Geräts
  assert.equal((await a.c.post('/auth/device/logout')).status, 200); assert.equal((await a.c.get('/me')).status, 401);
  assert.equal((await S.client().post('/auth/token/refresh', { refreshToken: a.body.refreshToken })).status, 401);
});

test('Passwortänderung und -Reset widerrufen Geräte-Sitzungen', { skip }, async () => {
  const S = await P.stack(); const u = await S.user('dev5@example.test');
  const a = await S.deviceLogin('dev5@example.test', { totp: S.code(u.secret) });
  const NEW = 'Neues-Passwort-2027!';
  assert.equal((await u.c.post('/me/password', { currentPassword: PW, newPassword: NEW })).status, 200);
  assert.equal((await a.c.get('/me')).status, 401); assert.equal((await S.client().post('/auth/token/refresh', { refreshToken: a.body.refreshToken })).status, 401);
  // Reset
  const b = await (async () => { const c = S.client(); const r = await c.post('/auth/device/login', { email: 'dev5@example.test', password: NEW, totp: S.code(u.secret, 1), device: { platform: 'ios' } }); c.setBearer(r.body.accessToken); return { c, body: r.body }; })();
  assert.equal((await b.c.get('/me')).status, 200);
  await S.client().post('/auth/forgot-password', { email: 'dev5@example.test' });
  const token = await (async () => { const m = (await S.acc.notify.outbox({ to: 'dev5@example.test', reveal: true })).find((x) => x.template === 'password_reset'); return /token=([^\s&]+)/.exec(m.body_text)[1]; })();
  assert.equal((await S.client().post('/auth/reset-password', { token, password: 'Dritter-Wert-2028!' })).status, 200);
  assert.equal((await b.c.get('/me')).status, 401); assert.equal((await S.client().post('/auth/token/refresh', { refreshToken: b.body.refreshToken })).status, 401);
});

test('Bearer == Cookie: gleiche Routen, gleiche Rechte; CSRF nur für Cookie', { skip }, async () => {
  const S = await P.stack(); const u = await S.user('dev6@example.test'); await P.ready(u);
  const d = await S.deviceLogin('dev6@example.test', { totp: S.code(u.secret) });
  for (const path of ['/me', '/assistants', `/assistants/${u.a}`, `/assistants/${u.a}/readiness`, '/billing/usage', '/audit', '/team/members', '/sync/changes']) {
    const a = await u.c.get(path), b = await d.c.get(path);
    assert.equal(b.status, a.status, `${path}: Cookie ${a.status} vs Bearer ${b.status}`);
  }
  // Bearer ohne Origin funktioniert auch für schreibende Aufrufe; Cookie ohne passende Origin nicht
  const dr = (await d.c.get(`/assistants/${u.a}/draft`)); assert.equal(dr.status, 200);
  const put = await d.c.put(`/assistants/${u.a}/draft`, { model: dr.body.draft.model }, { 'if-match': `"${dr.body.draft.rev}"` }); assert.equal(put.status, 200);
  const noOrigin = await u.c.put(`/assistants/${u.a}/draft`, { model: dr.body.draft.model }, { 'if-match': `"${put.body.draft.rev}"`, origin: 'http://boese.test' }); assert.equal(noOrigin.status, 403); assert.equal(noOrigin.body.error, 'origin');
  const noOriginAtAll = await u.c.post(`/assistants/${u.a}/pause`, {}, { origin: '' }); assert.equal(noOriginAtAll.status, 403, 'Cookie ohne Origin abgelehnt');
  // Rollen gelten identisch: viewer per Bearer darf nicht schreiben
  const viewer = await S.user('dev6v@example.test'); await P.owner("UPDATE memberships SET role = 'viewer' WHERE user_id = $1", [viewer.userId]);
  await P.owner('INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [u.tenantId, viewer.userId, 'viewer']);
  const vd = await S.deviceLogin('dev6v@example.test', { totp: S.code(viewer.secret) });
  const wr = await vd.c.post('/assistants', { name: 'x' }, { 'x-tenant-id': u.tenantId }); assert.equal(wr.status, 403); assert.equal(wr.body.error, 'rolle');
});

test('Versionierung: X-Telvo-API-Version, X-Request-Id (übernommen/erzeugt), Fehlerformat mit requestId, /meta, Mindest-Client-Version, Deprecation', { skip }, async () => {
  const S = await P.stack({ TELVO_MIN_CLIENT_VERSION_IOS: '2.0.0', TELVO_MIN_CLIENT_VERSION_ANDROID: '1.10.0' });
  const m = await S.client().get('/meta'); assert.equal(m.status, 200);
  assert.equal(m.headers.get('x-telvo-api-version'), '1'); assert.equal(m.body.apiVersion, '1'); assert.deepEqual(m.body.minClientVersion, { ios: '2.0.0', android: '1.10.0' });
  assert.ok(Math.abs(Date.parse(m.body.serverTime) - Date.now()) < 5000); assert.ok(m.body.capabilities.includes('sync_changes'));
  assert.ok(m.body.features.some((f) => f.id === 'push' && f.level === 'aus'), 'Push ehrlich „aus“'); assert.ok(!JSON.stringify(m.body).includes('missing'));
  const rid = await S.client().get('/plans', { 'x-request-id': 'meine-anfrage-0001' }); assert.equal(rid.headers.get('x-request-id'), 'meine-anfrage-0001');
  const gen = await S.client().get('/plans'); assert.match(gen.headers.get('x-request-id'), /^[0-9a-f-]{36}$/);
  const e = await S.client().get('/me', { 'x-request-id': 'fehler-anfrage-01' }); assert.equal(e.status, 401); assert.equal(e.body.requestId, 'fehler-anfrage-01'); assert.equal(e.headers.get('x-request-id'), 'fehler-anfrage-01');
  const bad = await S.client().get('/plans', { 'x-request-id': 'a b<>' }); assert.notEqual(bad.headers.get('x-request-id'), 'a b<>');
  // Mindestversion
  const old = await S.client().get('/plans', { 'x-telvo-client': 'ios/1.9.9' }); assert.equal(old.status, 426); assert.equal(old.body.error, 'client_veraltet'); assert.equal(old.body.details.minVersion, '2.0.0');
  assert.equal((await S.client().get('/plans', { 'x-telvo-client': 'ios/2.0.0' })).status, 200);
  assert.equal((await S.client().get('/plans', { 'x-telvo-client': 'android/1.9.0' })).status, 426, '1.9 < 1.10 numerisch');
  assert.equal((await S.client().get('/plans', { 'x-telvo-client': 'android/1.10.1' })).status, 200);
  assert.equal((await S.client().get('/meta', { 'x-telvo-client': 'ios/0.1.0' })).status, 200, '/meta bleibt erreichbar');
  const lo = await S.client().post('/auth/device/login', { email: 'x@y.de', password: 'abcdefghij', device: { platform: 'ios', appVersion: '1.0.0' } }); assert.equal(lo.status, 426);
  // Deprecation-Mechanismus
  const S2 = await P.stack({ __deprecations: [{ method: 'GET', path: '/plans', deprecatedAt: '2026-01-01T00:00:00Z', sunset: '2027-07-01T00:00:00Z', link: 'https://docs.telvo.example/migration' }] });
  const dp = await S2.client().get('/plans'); assert.equal(dp.headers.get('deprecation'), `@${Date.parse('2026-01-01T00:00:00Z') / 1000}`); assert.equal(dp.headers.get('sunset'), 'Thu, 01 Jul 2027 00:00:00 GMT'); assert.match(dp.headers.get('link'), /rel="deprecation"/);
  assert.equal((await S2.client().get('/meta')).headers.get('deprecation'), null);
  assert.deepEqual(deprecationHeaders({ deprecatedAt: 'kaputt' }), {}); assert.ok(compareVersions('1.10', '1.9') > 0); assert.equal(compareVersions('x', '1'), null);
  assert.deepEqual(parseClientHeader('android/1.2.3 (Pixel)'), { platform: 'android', version: '1.2.3' }); assert.equal(parseClientHeader('toaster/1'), null);
  assert.equal(requestIdOf({ headers: { 'x-request-id': 'gueltige-id-123' } }), 'gueltige-id-123');
});
