import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { bootStack, findCard, waitFor } from './helpers.js';

let s, admin, a, b, base;
before(async () => {
  s = await bootStack();
  ({ admin, a, b, base } = s);
});
after(() => s.close());

const home = async (c = admin) => (await c.get('/api/home')).body;

test('merges both servers into one catalogue, duplicates shown once', async () => {
  const body = await home();
  const all = body.rows.find((r) => r.id === 'recent').items;
  assert.deepEqual(all.map((i) => i.title).sort(), ['Only On A', 'Only On B', 'Shared Film', 'Shared Show', 'Transcoded']);
  assert.deepEqual(findCard(body.rows, 'Shared Film').servers, ['Server A', 'Server B']);
});

test('API-key server and username/password server both work (incl. legacy resume route)', async () => {
  const st = (await admin.get('/api/status')).body.servers;
  assert.ok(st.every((x) => x.online && !x.authError));
  const cont = (await home()).rows.find((r) => r.id === 'continue');
  assert.equal(Math.round(cont.items[0].progress), 33); // 20s of 60s, from server A (shared default user)
});

test('status never leaks server addresses', async () => {
  const text = JSON.stringify((await admin.get('/api/status')).body);
  assert.ok(!/127\.0\.0\.1|:\d{4,5}/.test(text));
});

test('details, episodes (merged across servers) and search', async () => {
  const show = findCard((await home()).rows, 'Shared Show');
  const d = (await admin.get(`/api/items/${show.id}`)).body;
  assert.equal(d.cast[0].name, 'Ada Example');
  const eps = (await admin.get(`/api/items/${show.id}/episodes`)).body.seasons;
  assert.equal(eps.length, 2);
  assert.equal(eps[0].episodes.length, 4); // same S/E on both servers = one episode
  assert.equal((await admin.get('/api/search?q=only on')).body.items.length, 2);
  assert.equal((await admin.get('/api/items/not-a-uid')).status, 400);
});

test('direct play and HLS fallback URLs point at the proxy and carry no credentials', async () => {
  const rows = (await home()).rows;
  const direct = (await admin.get(`/api/play/${findCard(rows, 'Only On A').id}`)).body;
  assert.equal(direct.mode, 'direct');
  const hls = (await admin.get(`/api/play/${findCard(rows, 'Transcoded').id}`)).body;
  assert.equal(hls.mode, 'hls');
  for (const p of [direct, hls]) {
    assert.match(p.url, /^\/proxy\/\d\//);
    assert.ok(!/api_key|key-a/i.test(p.url), p.url);
  }
  if (a.hasMedia) {
    assert.equal((await admin.get(direct.url, { headers: { Range: 'bytes=0-9' } })).status, 206);
    assert.match((await admin.get(hls.url)).body, /^#EXTM3U/);
  }
});

test('audio tracks are listed, and picking one switches to a remux with that track', async () => {
  const rows = (await home()).rows;
  const id = findCard(rows, 'Only On A').id;
  const p = (await admin.get(`/api/play/${id}`)).body;
  assert.deepEqual(p.audioTracks.map((t) => [t.index, t.lang, t.default]), [[1, 'eng', true], [3, 'jpn', false]]);
  assert.equal(p.audioIndex, 1);
  assert.equal(p.mode, 'direct');
  const jp = (await admin.get(`/api/play/${id}?audio=3`)).body;
  assert.equal(jp.mode, 'hls');
  assert.equal(jp.audioIndex, 3);
  assert.match(jp.url, /AudioStreamIndex=3/);
  assert.ok(!/api_key/i.test(jp.url));
  assert.equal((await admin.get(`/api/play/${id}?audio=abc`)).body.mode, 'direct'); // junk is ignored
});

test('My List: add, list, home row, details flag, remove, per person', async () => {
  const rows = (await home()).rows;
  const film = findCard(rows, 'Only On A');
  assert.deepEqual((await admin.get('/api/mylist')).body.items, []);
  assert.equal((await admin.put(`/api/mylist/${film.id}`)).status, 200);
  assert.equal((await admin.put(`/api/mylist/${film.id}`)).status, 200); // idempotent
  assert.equal((await admin.put('/api/mylist/nonsense')).status, 400);
  assert.deepEqual((await admin.get('/api/mylist')).body.items.map((i) => i.title), ['Only On A']);
  assert.deepEqual((await admin.get('/api/mylist/ids')).body.ids, [film.id]);
  const h2 = (await admin.get('/api/home')).body.rows;
  assert.equal(h2.find((r) => r.id === 'mylist').items[0].title, 'Only On A');
  assert.equal((await admin.get(`/api/items/${film.id}`)).body.inList, true);
  assert.equal((await admin.del(`/api/mylist/${film.id}`)).status, 200);
  assert.deepEqual((await admin.get('/api/mylist')).body.items, []);
  assert.equal((await admin.get(`/api/items/${film.id}`)).body.inList, false);
  assert.ok(!(await admin.get('/api/home')).body.rows.some((r) => r.id === 'mylist'));
});

test('playback reports the source, intro segments, and honours a lower viewer quality (never a higher one)', async () => {
  const id = findCard((await home()).rows, 'Only On A').id;
  const p = (await admin.get(`/api/play/${id}`)).body;
  assert.deepEqual([p.source.width, p.source.height, p.source.videoCodec, p.source.range], [1920, 1080, 'h264', 'SDR']);
  assert.deepEqual(p.segments, [{ type: 'intro', start: 5, end: 15 }]);
  const cap = p.maxMbps;
  assert.equal((await admin.get(`/api/play/${id}?quality=4`)).body.maxMbps, 4);
  assert.equal((await admin.get(`/api/play/${id}?quality=9999`)).body.maxMbps, cap); // clamped to the admin's maximum
});

test('"More like this" lists same-type titles that share a genre, not the title itself', async () => {
  const film = findCard((await home()).rows, 'Only On A');
  const { items } = (await admin.get(`/api/items/${film.id}/similar`)).body;
  assert.ok(items.length > 0);
  assert.ok(items.every((i) => i.type === 'Movie' && i.id !== film.id));
  assert.equal((await admin.get('/api/items/bad/similar')).status, 400);
});

test('home carousel: newest titles, drawn from both servers, each with artwork', async () => {
  const { carousel } = await home();
  assert.ok(carousel.length >= 2 && carousel.length <= 6);
  assert.ok(carousel.every((c) => c.backdrop && c.overview));
  assert.equal(new Set(carousel.map((c) => c.id)).size, carousel.length);
  const servers = new Set(carousel.flatMap((c) => c.servers));
  assert.ok(servers.size >= 2, `expected both servers, got ${[...servers]}`);
});

test('browse splits the library by category and language, series language from their episodes', async () => {
  const anime = (await admin.get('/api/browse?category=anime')).body;
  assert.deepEqual(anime.items.map((i) => i.title), ['Transcoded']); // Animation + Japanese audio
  const movies = (await admin.get('/api/browse?category=movies')).body;
  assert.ok(movies.items.every((i) => i.category === 'movies'));
  assert.ok(!movies.items.some((i) => i.title === 'Transcoded'));
  assert.deepEqual(movies.languages.find((l) => l.name === 'Malayalam'), { name: 'Malayalam', count: 1 });
  const mal = (await admin.get('/api/browse?category=movies&lang=Malayalam')).body;
  assert.deepEqual(mal.items.map((i) => i.title), ['Only On A']);
  // a series has no audio info itself: its language is read from its first episode, in the background
  await waitFor(async () => (await admin.get('/api/browse?category=shows')).body.languages.some((l) => l.name === 'Tamil'));
  assert.equal((await admin.get('/api/browse?category=shows&lang=Tamil')).body.items[0].language, 'Tamil');
  const rows = (await home()).rows;
  assert.ok(['movies', 'shows'].every((id) => rows.some((r) => r.id === id)));
});

test('a transcode keeps 5.1 audio and a generous audio bitrate when the device reports surround', async () => {
  const id = findCard((await home()).rows, 'Transcoded').id;
  const stereo = (await admin.get(`/api/play/${id}`)).body.url;
  assert.match(stereo, /MaxAudioChannels=2/);
  const surround = (await admin.get(`/api/play/${id}?caps=hevc10,surround`)).body.url;
  assert.match(surround, /MaxAudioChannels=6/);
  assert.match(surround, /AudioBitrate=640000/);
  assert.ok(!/MaxVideoBitDepth=8/.test(surround)); // a Main10 device gets 10-bit video untouched
  assert.match(stereo, /MaxVideoBitDepth=8/);
});

test('resume merges across servers; progress is written to every reachable copy', async () => {
  const film = findCard((await home()).rows, 'Shared Film');
  const p = (await admin.get(`/api/play/${film.id}`)).body;
  assert.equal(p.startSeconds, 20); // watched on A only, resumes anywhere
  const rep = { uid: film.id, positionSeconds: 45, durationSeconds: 60, playSessionId: p.playSessionId, serverIndex: p.serverIndex, mediaSourceId: p.mediaSourceId, playMethod: 'DirectPlay' };
  assert.equal((await admin.post('/api/progress', { ...rep, event: 'progress' })).status, 204);
  const idA = a.byName('Shared Film').Id;
  const idB = b.byName('Shared Film').Id;
  assert.equal(a.ud(a.userId, idA).PlaybackPositionTicks, 45e7);
  assert.equal(b.ud(b.userId, idB).PlaybackPositionTicks, 45e7); // synced to the other server too
  assert.equal((await admin.post('/api/progress', { ...rep, event: 'stop', positionSeconds: 58 })).status, 204);
  assert.equal(a.ud(a.userId, idA).Played, true); // >= 90% => watched
  assert.equal(a.reports.at(-1).kind, 'stopped');
  assert.equal((await admin.post('/api/progress', { uid: film.id, event: 'nope', positionSeconds: 1, serverIndex: 0 })).status, 400);
});

test('proxy only serves allow-listed media paths and ignores client-supplied credentials', async () => {
  const id = a.byName('Only On A').Id;
  for (const p of ['/proxy/0/System/Info', '/proxy/0/Users', `/proxy/0/Videos/${id}/%2e%2e/Users`, `/proxy/0/Items/${id}/Images/Primary`]) {
    assert.equal((await admin.get(p)).status, 403, p);
  }
  assert.equal((await admin.get(`/proxy/7/Videos/${id}/stream`)).status, 404);
  if (a.hasMedia) {
    await admin.get(`/proxy/0/Videos/${id}/stream?api_key=EVIL`, { headers: { Range: 'bytes=0-1' } });
    assert.notEqual(a.app.locals.lastAuthQuery, 'EVIL');
  }
});

test('images are proxied', async () => {
  const film = findCard((await home()).rows, 'Only On B');
  const r = await admin.get(`/api/img/${film.id}/Primary?w=200`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /image/);
  assert.equal((await admin.get(`/api/img/${film.id}/Logo`)).status, 404);
});

test('server B outage: status flips, catalogue keeps working, playback fails over', async () => {
  const rows = (await home()).rows;
  const shared = findCard(rows, 'Shared Film');
  const onlyB = findCard(rows, 'Only On B');

  b.setDown(true);
  await waitFor(async () => (await admin.get('/api/status')).body.servers[1].online === false);

  const after = await home();
  assert.equal(after.rows.find((r) => r.id === 'recent').items.length, 5); // nothing vanished
  assert.equal(findCard(after.rows, 'Only On B').available, false); // but flagged
  assert.equal(findCard(after.rows, 'Shared Film').available, true);
  assert.equal((await admin.get(`/api/play/${shared.id}`)).body.serverIndex, 0); // served from A
  assert.equal((await admin.get(`/api/play/${onlyB.id}`)).status, 503);

  b.setDown(false);
  await waitFor(async () => (await admin.get('/api/status')).body.servers[1].online === true);
  assert.equal(findCard((await home()).rows, 'Only On B').available, true);
});

test('player-requested failover: excluding a server plays from the other copy', async () => {
  const shared = findCard((await home()).rows, 'Shared Film');
  const p = (await admin.get(`/api/play/${shared.id}?exclude=0&start=33`)).body;
  assert.equal(p.serverIndex, 1);
  assert.equal(p.startSeconds, 33);
  assert.equal((await admin.get(`/api/play/${shared.id}?exclude=0,1`)).status, 503);
});

test('both servers down: API reports it cleanly instead of crashing', async () => {
  a.setDown(true);
  b.setDown(true);
  await waitFor(async () => (await admin.get('/api/status')).body.servers.every((x) => !x.online));
  const r = await admin.get('/api/home');
  assert.equal(r.status, 200);
  assert.ok(r.body.rows.length > 0); // cached catalogue still served
  a.setDown(false);
  b.setDown(false);
  await waitFor(async () => (await admin.get('/api/status')).body.servers.every((x) => x.online));
});
