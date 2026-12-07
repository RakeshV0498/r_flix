import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { segmentsFromChapters, normaliseSegments } from '../src/jellyfin.js';
import { bootStack, T, findCard } from './helpers.js';

const ch = (name, s) => ({ Name: name, StartPositionTicks: s * 1e7 });

test('chapters named Intro/Opening/Credits become skip ranges up to the next chapter', () => {
  const got = segmentsFromChapters([ch('Chapter 1', 0), ch('Opening', 30), ch('Part A', 120), ch('Part B', 900), ch('Ending', 1300), ch('Preview', 1390)], 1400);
  assert.deepEqual(got, [{ type: 'intro', start: 30, end: 120 }, { type: 'outro', start: 1300, end: 1390 }]);
  assert.deepEqual(segmentsFromChapters([ch('Credits', 1300)], 1400), [{ type: 'outro', start: 1300, end: 1400 }]); // last chapter runs to the end
  assert.deepEqual(segmentsFromChapters([ch('Chapter 1', 0), ch('Chapter 2', 600)], 1400), []); // default names mean nothing
  assert.deepEqual(segmentsFromChapters([], 0), []);
});

test('segments are cleaned: known kinds only, whole seconds, in order', () => {
  assert.deepEqual(
    normaliseSegments([{ type: 'Outro', start: 100.2, end: 200.1 }, { type: 'Intro', start: 5.9, end: 15.2 }, { type: 'Unknown', start: 0, end: 9 }, { type: 'Recap', start: 9, end: 9 }]),
    [{ type: 'intro', start: 5, end: 16 }, { type: 'outro', start: 100, end: 201 }],
  );
});

let s, admin;
before(async () => {
  s = await bootStack({
    mockA: {
      noSegments: true, // Jellyfin answers /MediaSegments with nothing
      titles: [
        T('Movie', 'Has Chapters', 1, { chapters: [ch('Chapter 1', 0), ch('Intro', 8), ch('Chapter 2', 20)] }),
        T('Movie', 'Plain Film', 2),
      ],
    },
    mockB: { noSegments: 404, plugin: { start: 11, end: 41 }, titles: [T('Movie', 'Plugin Only', 3)] },
  });
  admin = s.admin;
});
after(() => s.close());

const play = async (title) => (await admin.get(`/api/play/${findCard((await admin.get('/api/home')).body.rows, title).id}`)).body;

test('no segments from Jellyfin: falls back to chapters', async () => {
  const p = await play('Has Chapters');
  assert.deepEqual(p.segments, [{ type: 'intro', start: 8, end: 20 }]);
  assert.equal(p.segmentsFrom, 'chapters');
});

test('older server without media segments: falls back to the Intro Skipper plugin', async () => {
  const p = await play('Plugin Only');
  assert.deepEqual(p.segments, [{ type: 'intro', start: 11, end: 41 }]);
  assert.equal(p.segmentsFrom, 'plugin');
});

test('nothing anywhere: no markers, and the player is told why (source "none")', async () => {
  const p = await play('Plain Film');
  assert.deepEqual(p.segments, []);
  assert.equal(p.segmentsFrom, 'none');
});
