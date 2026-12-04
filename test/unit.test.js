import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeUid, decodeUid } from '../src/ids.js';
import { mergeLibraries, mergeUd, slim } from '../src/catalogue.js';
import { loadBootstrap, readLegacy, ConfigError } from '../src/config.js';
import { encrypt, decrypt } from '../src/crypto.js';
import { hashPassword, verifyPassword, LoginLimiter } from '../src/auth.js';
import { openDb } from '../src/db.js';
import { Settings } from '../src/settings.js';
import { DEFAULTS } from '../src/settings.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rewritePlaylist } from '../src/proxy.js';
import { deviceProfile, parseCaps } from '../src/playback.js';

const item = (s, id, over = {}) => ({ s, id, type: 'Movie', name: 'X', year: 2000, providers: {}, ...over });

test('uid round-trips and rejects junk', () => {
  const v = [{ s: 0, id: 'a'.repeat(32) }, { s: 1, id: 'B'.repeat(32) }];
  const uid = encodeUid(v);
  assert.deepEqual(decodeUid(uid), [{ s: 0, id: 'a'.repeat(32) }, { s: 1, id: 'b'.repeat(32) }]);
  for (const bad of ['', 'x', '0abc', `0${'g'.repeat(32)}`, null, `0${'a'.repeat(32)}-`]) assert.equal(decodeUid(bad), null, String(bad));
});

test('same TMDB id on two servers merges into one title, in server priority order', () => {
  const groups = mergeLibraries([
    { s: 0, items: [item(0, '1'.repeat(32), { name: 'Heat', providers: { tmdb: '949' } })] },
    { s: 1, items: [item(1, '2'.repeat(32), { name: 'Heat (1995)', providers: { tmdb: '949' } })] },
  ]);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].variants.map((v) => v.s), [0, 1]);
});

test('matches on IMDb when one copy lacks TMDB (transitive via any shared id)', () => {
  const groups = mergeLibraries([
    { s: 0, items: [item(0, '1'.repeat(32), { providers: { tmdb: '5', imdb: 'tt1' } })] },
    { s: 1, items: [item(1, '2'.repeat(32), { providers: { imdb: 'tt1' } })] },
  ]);
  assert.equal(groups.length, 1);
});

test('a movie and a series with the same TMDB number are NOT duplicates', () => {
  const groups = mergeLibraries([
    { s: 0, items: [item(0, '1'.repeat(32), { providers: { tmdb: '603' } })] },
    { s: 1, items: [item(1, '2'.repeat(32), { type: 'Series', providers: { tmdb: '603' } })] },
  ]);
  assert.equal(groups.length, 2);
});

test('title+year fallback only applies when there are no provider ids, and can be disabled', () => {
  const libs = [
    { s: 0, items: [item(0, '1'.repeat(32), { name: 'Amélie', year: 2001 })] },
    { s: 1, items: [item(1, '2'.repeat(32), { name: 'Amelie!', year: 2001 })] },
  ];
  assert.equal(mergeLibraries(libs).length, 1);
  assert.equal(mergeLibraries(libs, { fallbackToTitleYear: false }).length, 2);
  // different TMDB ids beat a matching title
  const libs2 = [
    { s: 0, items: [item(0, '1'.repeat(32), { providers: { tmdb: '1' } })] },
    { s: 1, items: [item(1, '2'.repeat(32), { providers: { tmdb: '2' } })] },
  ];
  assert.equal(mergeLibraries(libs2).length, 2);
});

test('two copies on the SAME server are not collapsed', () => {
  const groups = mergeLibraries([
    { s: 0, items: [item(0, '1'.repeat(32), { providers: { tmdb: '7' } }), item(0, '3'.repeat(32), { providers: { tmdb: '7' } })] },
  ]);
  assert.equal(groups.length, 2);
});

test('watch state: the most recently played copy wins', () => {
  const old = { played: false, pos: 5e9, last: 1000, unplayed: null };
  const fresh = { played: true, pos: 0, last: 2000, unplayed: null };
  assert.equal(mergeUd([old, fresh]).played, true);
  assert.equal(mergeUd([old, null]).pos, 5e9);
  assert.equal(mergeUd([]).played, false);
});

test('slim() keeps only what we need and normalises ids', () => {
  const s = slim({ Id: 'AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA', Type: 'Movie', Name: 'N', ProviderIds: { Tmdb: 12, IMDB: 'tt9' }, ImageTags: { Primary: 'x' }, BackdropImageTags: [] }, 1);
  assert.equal(s.id, 'a'.repeat(32));
  assert.deepEqual(s.providers, { tmdb: '12', imdb: 'tt9' });
  assert.equal(s.hasPoster, true);
  assert.equal(s.hasBackdrop, false);
});

test('bootstrap config: only port, data dir and proxy trust come from the environment', () => {
  const b = loadBootstrap({ PORT: '9000', RFLIX_DATA: 'mydata', RFLIX_TRUST_PROXY: '1' }, '/srv');
  assert.deepEqual(b, { port: 9000, dataDir: '/srv/mydata', trustProxy: true });
  assert.equal(loadBootstrap({}, '/srv').dataDir, '/srv/data');
  assert.throws(() => loadBootstrap({ PORT: 'abc' }), ConfigError);
});

test('legacy config (file + env) is read for one-time import; nothing configured is not an error', () => {
  assert.deepEqual(readLegacy({ RFLIX_CONFIG: '/nonexistent.json' }), { servers: [], settings: {} });
  const l = readLegacy({
    RFLIX_CONFIG: '/nonexistent.json',
    JELLYFIN_1_URL: 'http://10.0.0.5:8096/', JELLYFIN_1_API_KEY: 'k',
    JELLYFIN_2_URL: 'http://10.0.0.6:8096', JELLYFIN_2_USERNAME: 'u', JELLYFIN_2_PASSWORD: 'p', JELLYFIN_2_NAME: 'NAS',
    RFLIX_CACHE_TTL: '600',
  });
  assert.deepEqual(l.servers.map((s) => [s.name, s.authType]), [['Server 1', 'apikey'], ['NAS', 'login']]);
  assert.equal(l.settings.cacheTtlSeconds, 600);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rflix-legacy-'));
  fs.writeFileSync(path.join(dir, 'bad.json'), '{ nope');
  assert.throws(() => readLegacy({ RFLIX_CONFIG: path.join(dir, 'bad.json') }), ConfigError);
  fs.rmSync(dir, { recursive: true });
});

test('secrets: AES-GCM round-trips, uses a fresh IV, and detects tampering or the wrong key', () => {
  const key = crypto.randomBytes(32);
  const blob = encrypt(key, 'my-api-key');
  assert.notEqual(blob, encrypt(key, 'my-api-key'));
  assert.ok(!blob.includes('my-api-key'));
  assert.equal(decrypt(key, blob), 'my-api-key');
  assert.throws(() => decrypt(crypto.randomBytes(32), blob));
  const parts = blob.split('.');
  parts[3] = Buffer.from('tampered').toString('base64url');
  assert.throws(() => decrypt(key, parts.join('.')));
});

test('passwords: scrypt hashes are salted and verify correctly', async () => {
  const h1 = await hashPassword('correct horse');
  const h2 = await hashPassword('correct horse');
  assert.notEqual(h1, h2);
  assert.ok(h1.startsWith('scrypt$') && !h1.includes('correct horse'));
  assert.equal(await verifyPassword('correct horse', h1), true);
  assert.equal(await verifyPassword('wrong', h1), false);
  assert.equal(await verifyPassword('x', 'garbage'), false);
});

test('login limiter locks a key after repeated failures and clears on success', () => {
  const l = new LoginLimiter({ maxFails: 3 });
  for (let i = 0; i < 2; i++) l.fail('1.2.3.4', 'Bob');
  assert.equal(l.wait('1.2.3.4', 'bob'), 0);
  l.fail('1.2.3.4', 'bob');
  assert.ok(l.wait('1.2.3.4', 'BOB') > 0); // case-insensitive
  assert.equal(l.wait('1.2.3.4', 'alice'), 0);
  assert.equal(l.wait('9.9.9.9', 'bob'), 0);
  l.success('1.2.3.4', 'bob');
  assert.equal(l.wait('1.2.3.4', 'bob'), 0);
  clearInterval(l.timer);
});

test('settings: validated, all-or-nothing, persisted, and one live object', () => {
  const db = openDb(':memory:');
  const s = new Settings(db);
  const live = s.values;
  let changed;
  s.on('change', (k) => { changed = k; });
  s.update({ playback: { maxBitrateMbps: 9 }, cacheTtlSeconds: 60 });
  assert.equal(live.playback.maxBitrateMbps, 9); // the same object everyone holds
  assert.deepEqual(changed.sort(), ['cacheTtlSeconds', 'playback.maxBitrateMbps']);
  assert.throws(() => s.update({ cacheTtlSeconds: 120, playback: { maxBitrateMbps: 9999 } }), /between/);
  assert.equal(live.cacheTtlSeconds, 60); // the valid half was not applied
  assert.equal(new Settings(db).values.playback.maxBitrateMbps, 9); // reloaded from the database
});

test('playlist rewriting hides server addresses and tokens', () => {
  const out = rewritePlaylist(
    '#EXTM3U\n#EXT-X-MAP:URI="/videos/a/init.mp4?api_key=SECRET&x=1"\nhttp://192.168.1.10:8096/videos/a/hls1/main/0.ts?api_key=SECRET\nhls1/main/1.ts?x=2\n',
    1, 'http://192.168.1.10:8096',
  );
  assert.ok(!out.includes('192.168'));
  assert.ok(!out.includes('SECRET'));
  assert.ok(out.includes('URI="/proxy/1/videos/a/init.mp4?x=1"'));
  assert.ok(out.includes('/proxy/1/videos/a/hls1/main/0.ts'));
  assert.ok(out.includes('\nhls1/main/1.ts?x=2')); // relative lines untouched
});

test('device profile honours config', () => {
  const p = deviceProfile({ maxBitrateMbps: 8, allowHevc: true, directPlayAudio: 'aac' });
  assert.equal(p.MaxStreamingBitrate, 8_000_000);
  assert.match(p.DirectPlayProfiles[0].VideoCodec, /hevc/);
});

test('proxy allow-list: media for one item in any Jellyfin naming, nothing else', async () => {
  const { isAllowedMediaPath } = await import('../src/proxy.js');
  const id = 'a'.repeat(32);
  const dashed = '0a1b2c3d-4e5f-6789-abcd-ef0123456789';
  const ok = [
    `/Videos/${id}/stream`, `/Videos/${id}/stream.mp4`, `/videos/${id}/stream.mkv`,
    `/videos/${id}/master.m3u8`, `/videos/${id}/main.m3u8`, `/Videos/${id}/live.m3u8`,
    `/videos/${dashed}/master.m3u8`, `/Videos/${dashed}/hls1/main/0.ts`, // dashed ids
    `/videos/${id}/hls1/main/-1.mp4`, `/videos/${id}/hls1/main/12.m4s`, // fMP4 init + segments
    `/Videos/${id}/hls/abc123/stream.m3u8`, `/Videos/${id}/hls/abc123/0.aac`, `/Videos/${id}/hls1/audio-eng/3.ts`,
    `/Videos/${id}/${id}/Subtitles/2/0/Stream.vtt`,
  ];
  const bad = [
    '/Users', '/System/Info', '/Items/' + id + '/Images/Primary', `/Items/${id}/PlaybackInfo`,
    `/Videos/${id}/AdditionalParts`, `/Videos/${id}`, `/Videos/${id}/`, `/Videos/${id}/Trickplay/320/0.jpg`,
    `/Videos/${id}/../../Users/x.m3u8`, `/Videos/${id}/%2e%2e/x.m3u8`, `/Videos/${id}//master.m3u8`, `/Videos/${id}\\master.m3u8`,
    `/Videos/not-an-id/master.m3u8`, `/Videos/${id}/a/b/c/d/e.m3u8`, // too deep
    `/Sessions/Playing`, `/Videos/ActiveEncodings`,
  ];
  for (const p of ok) assert.ok(isAllowedMediaPath(p), `should allow ${p}`);
  for (const p of bad) assert.ok(!isAllowedMediaPath(p), `should block ${p}`);
});

test('regression: the transcode URL Jellyfin 12.4.0 really hands out (dashed item id) is allowed', async () => {
  // Captured from a real server: ".../videos/00f04658-d11b-e242-8450-ae23f5c57e81/master.m3u8" (HEVC 10-bit mkv -> HLS).
  // The proxy used to reject it ("Path not allowed") because it only accepted ids without dashes.
  const { isAllowedMediaPath } = await import('../src/proxy.js');
  const id = '00f04658-d11b-e242-8450-ae23f5c57e81';
  for (const p of [`/videos/${id}/master.m3u8`, `/videos/${id}/main.m3u8`, `/videos/${id}/hls1/main/0.ts`]) assert.ok(isAllowedMediaPath(p), p);
});

import { languageOf, categoryOf } from '../src/classify.js';

test('language: tag or folder beats audio, audio beats script, script beats country', () => {
  assert.equal(languageOf({ tags: ['Malayalam'], audioLangs: ['eng'] }), 'Malayalam');
  assert.equal(languageOf({ tags: ['lang:ta'] }), 'Tamil');
  assert.equal(languageOf({ path: '/media/Hindi Movies/Film (2020)/film.mkv', audioLangs: ['eng'] }), 'Hindi');
  assert.equal(languageOf({ audioLangs: ['mal', 'eng'] }), 'Malayalam');
  assert.equal(languageOf({ audioLangs: ['und'], origTitle: 'കരുപ്പ്' }), 'Malayalam');
  assert.equal(languageOf({ origTitle: '鬼滅の刃' }), 'Japanese'); // kana makes it Japanese
  assert.equal(languageOf({ origTitle: '你好世界' }), 'Chinese');
  assert.equal(languageOf({ origTitle: 'きめつのやいば' }), 'Japanese');
  assert.equal(languageOf({ countries: ['South Korea'] }), 'Korean');
  assert.equal(languageOf({ countries: ['India'] }), 'Other');
  assert.equal(languageOf({}), 'Other');
  assert.equal(languageOf({ path: '/media/Tamilnadu stuff/x.mkv' }), 'Other'); // "Tamil" inside another word is not a match
});

test('category: anime and cartoons are split out of movies and shows', () => {
  assert.equal(categoryOf({ type: 'Movie', genres: ['Drama'] }), 'movies');
  assert.equal(categoryOf({ type: 'Series', genres: ['Drama'] }), 'shows');
  assert.equal(categoryOf({ type: 'Series', genres: ['Animation'], audioLangs: ['jpn'] }), 'anime');
  assert.equal(categoryOf({ type: 'Series', genres: ['Animation', 'Family'], audioLangs: ['eng'] }), 'cartoons');
  assert.equal(categoryOf({ type: 'Movie', genres: ['Anime'] }), 'anime');
  assert.equal(categoryOf({ type: 'Movie', genres: [], tags: ['cartoon'] }), 'cartoons');
  assert.equal(categoryOf({ type: 'Movie', genres: [], path: '/media/Anime/Film/f.mkv' }), 'anime');
});


test('device profile: a basic device is conservative, a capable one gets MKV, HEVC, AC-3 and 5.1', () => {
  const basic = deviceProfile(DEFAULTS.playback);
  assert.equal(basic.DirectPlayProfiles[0].Container, 'mp4,m4v');
  assert.equal(basic.DirectPlayProfiles[0].VideoCodec, 'h264');
  assert.equal(basic.TranscodingProfiles[0].MaxAudioChannels, '2');
  const caps = parseCaps('hevc,ac3,eac3,mkv,surround,bogus');
  assert.deepEqual(Object.keys(caps).sort(), ['ac3', 'eac3', 'hevc', 'mkv', 'surround']);
  const rich = deviceProfile(DEFAULTS.playback, caps);
  const d = rich.DirectPlayProfiles[0];
  assert.equal(d.Container, 'mp4,m4v,mkv');
  assert.ok(d.VideoCodec.split(',').includes('hevc'));
  assert.ok(['ac3', 'eac3', 'aac'].every((c) => d.AudioCodec.split(',').includes(c)));
  assert.equal(rich.TranscodingProfiles[0].MaxAudioChannels, '6');
  assert.ok(rich.TranscodingProfiles[0].AudioCodec.includes('ac3'));
});

test('device profile: the Android TV app (native player) direct-plays wide containers, DTS and TrueHD when the TV reports them', () => {
  const caps = parseCaps('native,hevc,hevc10,dts,truehd,ac3,eac3,surround');
  assert.ok(caps.native && caps.dts && caps.truehd);
  const p = deviceProfile(DEFAULTS.playback, caps);
  const d = p.DirectPlayProfiles[0];
  assert.ok(['mkv', 'mp4', 'ts', 'avi'].every((c) => d.Container.split(',').includes(c)));
  assert.ok(['dts', 'truehd', 'eac3', 'hevc'].every((c) => (d.AudioCodec + ',' + d.VideoCodec).split(',').includes(c)));
  assert.equal(p.TranscodingProfiles[0].MaxAudioChannels, '6');
  // without dts/truehd support those are not promised
  const lean = deviceProfile(DEFAULTS.playback, parseCaps('native')).DirectPlayProfiles[0];
  assert.ok(!lean.AudioCodec.split(',').includes('dts'));
});
