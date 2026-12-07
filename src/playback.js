/**
 * Playback: choosing a server and a delivery method for a title, and
 * reporting progress back so "Continue Watching" and resume work.
 *
 * Delivery is decided by Jellyfin itself: we send a device profile describing
 * what a browser can play, and Jellyfin answers with either
 *   - direct play  (the original file, served with HTTP range requests), or
 *   - an HLS URL   (remux or transcode on the Jellyfin server — the fallback).
 * Either way the URL we hand the browser points at OUR /proxy route.
 */
import { decodeUid } from './ids.js';
import { mergeUd, slimUd } from './catalogue.js';
import { HttpError } from './http-error.js';

const TEXT_SUB_CODECS = new Set(['srt', 'subrip', 'ass', 'ssa', 'vtt', 'webvtt', 'mov_text']);
const FINISHED = 0.9; // watched >= 90% counts as "played"

/** What the player reports about the device it runs on (it probes the browser's decoders). All optional. */
export const CAP_TOKENS = ['hevc', 'hevc10', 'av1', 'vp9', 'ac3', 'eac3', 'opus', 'flac', 'mkv', 'surround', 'native', 'dts', 'truehd'];

/** Parse "hevc,ac3,mkv" from the query string; unknown words are ignored. */
export function parseCaps(raw) {
  const set = new Set(String(raw || '').toLowerCase().split(',').filter((t) => CAP_TOKENS.includes(t)));
  return Object.fromEntries([...set].map((t) => [t, true]));
}

/**
 * Describe what THIS device can decode, so Jellyfin copies the original video/audio wherever it can and
 * re-encodes only what it must. The admin settings are the floor; what the device reports adds to them.
 * @param {object} pb  playback settings
 * @param {Record<string, boolean>} [caps]  from parseCaps
 */
export function deviceProfile(pb, caps = {}) {
  const bitrate = Math.round(pb.maxBitrateMbps * 1_000_000);
  const hevc = pb.allowHevc || caps.hevc;
  const videoCodecs = ['h264', ...(hevc ? ['hevc'] : []), ...(caps.av1 ? ['av1'] : []), ...(caps.vp9 ? ['vp9'] : [])];
  const h264Codecs = hevc ? 'h264,hevc' : 'h264';
  const audioDirect = [...new Set([...pb.directPlayAudio.split(','), ...(caps.ac3 ? ['ac3'] : []), ...(caps.eac3 ? ['eac3'] : []), ...(caps.opus ? ['opus'] : []), ...(caps.flac ? ['flac'] : [])])];
  if (caps.native) return nativeProfile(pb, caps, bitrate);
  const audioHls = ['aac', 'mp3', ...(caps.ac3 ? ['ac3'] : []), ...(caps.eac3 ? ['eac3'] : [])];
  return {
    Name: 'r_flix web',
    MaxStreamingBitrate: bitrate,
    MaxStaticBitrate: bitrate,
    MusicStreamingTranscodingBitrate: 192000,
    DirectPlayProfiles: [
      { Container: caps.mkv ? 'mp4,m4v,mkv' : 'mp4,m4v', Type: 'Video', VideoCodec: videoCodecs.join(','), AudioCodec: audioDirect.join(',') },
      { Container: 'webm', Type: 'Video', VideoCodec: 'vp8,vp9,av1', AudioCodec: 'vorbis,opus' },
    ],
    TranscodingProfiles: [
      {
        Container: 'ts',
        Type: 'Video',
        Protocol: 'hls',
        Context: 'Streaming',
        VideoCodec: h264Codecs,
        AudioCodec: audioHls.join(','),
        MaxAudioChannels: caps.surround ? '6' : '2', // keep 5.1 where the device can output it
        MinSegments: '1',
        BreakOnNonKeyFrames: true,
      },
    ],
    CodecProfiles: [
      {
        Type: 'Video',
        Codec: 'h264',
        Conditions: [
          { Condition: 'LessThanEqual', Property: 'VideoBitDepth', Value: '8', IsRequired: false },
          { Condition: 'LessThanEqual', Property: 'VideoLevel', Value: '52', IsRequired: false },
        ],
      },
    ],
    // Text subtitles are fetched separately as WebVTT, so never burn them in.
    SubtitleProfiles: ['vtt', 'srt', 'subrip', 'ass', 'ssa'].map((Format) => ({ Format, Method: 'External' })),
  };
}

/**
 * The Android TV app plays with ExoPlayer, which handles far more than a browser: almost any container, and every
 * codec the TV's hardware (or HDMI receiver) reports. Ask Jellyfin for the original file whenever possible.
 */
function nativeProfile(pb, caps, bitrate) {
  const video = ['h264', ...(caps.hevc ? ['hevc'] : []), ...(caps.av1 ? ['av1'] : []), ...(caps.vp9 ? ['vp9'] : [])];
  const audio = ['aac', 'mp3', 'ac3', 'eac3', 'opus', 'flac', 'vorbis', 'alac', 'pcm_s16le', 'pcm_s24le',
    ...(caps.dts ? ['dts'] : []), ...(caps.truehd ? ['truehd'] : [])];
  return {
    Name: 'r_flix android tv',
    MaxStreamingBitrate: bitrate,
    MaxStaticBitrate: bitrate,
    MusicStreamingTranscodingBitrate: 320000,
    DirectPlayProfiles: [
      { Container: 'mkv,mp4,m4v,mov,webm,ts,avi', Type: 'Video', VideoCodec: video.join(','), AudioCodec: [...new Set([...audio, ...pb.directPlayAudio.split(',')])].join(',') },
    ],
    TranscodingProfiles: [
      {
        Container: 'ts', Type: 'Video', Protocol: 'hls', Context: 'Streaming',
        VideoCodec: caps.hevc ? 'h264,hevc' : 'h264',
        AudioCodec: caps.eac3 ? 'eac3,ac3,aac' : caps.ac3 ? 'ac3,aac' : 'aac,mp3',
        MaxAudioChannels: caps.surround ? '6' : '2',
        MinSegments: '1', BreakOnNonKeyFrames: true,
      },
    ],
    CodecProfiles: caps.hevc10 ? [] : [
      { Type: 'Video', Codec: 'h264', Conditions: [{ Condition: 'LessThanEqual', Property: 'VideoBitDepth', Value: '8', IsRequired: false }] },
    ],
    // ExoPlayer shows embedded subtitles in a direct-played file itself; for conversions, text comes as separate WebVTT.
    SubtitleProfiles: [
      ...['vtt', 'srt', 'subrip', 'ass', 'ssa'].map((Format) => ({ Format, Method: 'External' })),
    ],
  };
}

export class Playback {
  /**
   * @param {import('./servers.js').ServerRegistry} registry
   * @param {import('./catalogue.js').Catalogue} catalogue
   * @param {import('./settings.js').Settings} settings  live: playback options apply immediately
   */
  constructor(registry, catalogue, settings) {
    this.reg = registry;
    this.catalogue = catalogue;
    this.now = new Map(); // key -> what a viewer is watching right now
    this.settings = settings;
    this.profile = deviceProfile(settings.values.playback);
    this.profiles = new Map(); // caps key -> profile
    settings.on('change', () => {
      this.profile = deviceProfile(settings.values.playback);
      this.profiles.clear();
    });
  }

  get cfg() {
    return this.settings.values;
  }

  /** Jellyfin user to act as for this r_flix user on `slot` (undefined = the server's default user). */
  jf(user, slot) {
    return this.catalogue.jfUser(user, slot);
  }

  /**
   * Work out how to play `uid` right now.
   * @param {string} uid
   * @param {import('./catalogue.js').UserCtx} user  whose watch state decides the resume position
   * @param {{exclude?:Set<number>, start?:number, forceTranscode?:boolean}} opts
   *   exclude: server slots to skip (the player passes the one that just failed)
   *   quality: viewer's bitrate ceiling in Mbit/s (never above the admin's maximum; omitted = the admin's maximum)
   *   audio: Jellyfin stream index of the audio track the viewer picked (needs a remux/transcode unless it is the default)
   */
  async prepare(uid, user, { exclude = new Set(), start, forceTranscode = false, audio, quality, caps = {} } = {}) {
    const variants = decodeUid(uid);
    if (!variants) throw new HttpError(400, 'Bad item id');
    const usable = variants.filter((v) => this.reg.get(v.s) && !exclude.has(v.s) && this.reg.get(v.s).online !== false);
    if (!usable.length) {
      // Say WHY: the copies' servers may be offline, or the player already tried them and failed.
      const offline = variants.filter((v) => this.reg.get(v.s)?.online === false).map((v) => this.reg.get(v.s).name);
      const skipped = variants.filter((v) => exclude.has(v.s)).length;
      console.warn(`[play] no usable server: ${variants.length} copy(ies), offline=[${offline.join(', ')}], already-tried=${skipped}`);
      throw new HttpError(503, offline.length ? `${[...new Set(offline)].join(' and ')} ${offline.length > 1 ? 'are' : 'is'} offline right now` : 'This title could not be played from any server that has it');
    }

    // Metadata + this user's watch state from every reachable copy (for the resume position).
    const fetched = await Promise.allSettled(usable.map((v) => this.reg.get(v.s).item(v.id, this.jf(user, v.s))));
    const items = fetched.filter((r) => r.status === 'fulfilled' && r.value).map((r) => r.value);
    const meta = items[0];
    const ud = mergeUd(items.map((it) => slimUd(it.UserData)));

    const force = forceTranscode || this.cfg.playback.forceTranscode;
    const wantAudio = Number.isInteger(audio) && audio >= 0 ? audio : undefined;
    // The viewer can ask for LESS than the admin allows (slow connection), never more.
    const capsKey = Object.keys(caps).sort().join(',');
    if (!this.profiles.has(capsKey)) this.profiles.set(capsKey, capsKey ? deviceProfile(this.cfg.playback, caps) : this.profile);
    const base = this.profiles.get(capsKey);
    const cap = base.MaxStreamingBitrate;
    const bitrate = Number.isFinite(quality) && quality > 0 ? Math.min(cap, Math.max(500_000, Math.round(quality * 1_000_000))) : cap;
    const profile = bitrate === cap ? base : { ...base, MaxStreamingBitrate: bitrate, MaxStaticBitrate: bitrate };
    let lastErr;
    for (const v of usable) {
      const srv = this.reg.get(v.s);
      try {
        const info = await srv.playbackInfo(
          v.id,
          {
            DeviceProfile: profile,
            MaxStreamingBitrate: bitrate,
            AutoOpenLiveStream: false,
            // A browser plays only the file's default audio track, so another track needs Jellyfin to remux (HLS).
            EnableDirectPlay: !force && wantAudio === undefined,
            EnableDirectStream: !force,
            EnableTranscoding: true,
            ...(wantAudio !== undefined ? { AudioStreamIndex: wantAudio } : {}),
          },
          this.jf(user, v.s),
        );
        const ms = info?.MediaSources?.[0];
        if (!ms || info.ErrorCode) throw new Error(info?.ErrorCode || 'no playable media source');
        return await this._describe({ v, srv, info, ms, meta, ud, start, force, user, wantAudio, bitrate, caps });
      } catch (err) {
        lastErr = err; // try the next copy on another server
      }
    }
    console.warn(`[play] could not start playback: ${lastErr?.message}`); // detail (may include addresses) stays in the log
    throw new HttpError(502, `Could not start playback: ${lastErr?.publicMessage || (lastErr?.status ? `the server answered ${lastErr.status}` : 'unknown error')}`);
  }

  async _describe({ v, srv, info, ms, meta, ud, start, force, user, wantAudio, bitrate, caps = {} }) {
    const playSessionId = info.PlaySessionId;
    let url, mode, playMethod;
    if (ms.SupportsDirectPlay && !force) {
      const q = new URLSearchParams({ Static: 'true', MediaSourceId: ms.Id, PlaySessionId: playSessionId, DeviceId: srv.deviceId });
      if (ms.ETag) q.set('Tag', ms.ETag);
      url = `/proxy/${v.s}/Videos/${v.id}/stream?${q}`;
      mode = 'direct';
      playMethod = 'DirectPlay';
    } else if (ms.TranscodingUrl) {
      // Jellyfin embeds its access token in this URL; strip it — the proxy adds auth itself.
      const u = new URL(ms.TranscodingUrl, 'http://x');
      for (const k of [...u.searchParams.keys()]) if (/^(api_key|apikey|x-emby-token)$/i.test(k)) u.searchParams.delete(k);
      // Ask for 8-bit output. Anime and many releases are 10-bit; a transcode that keeps 10-bit H.264 ("High 10")
      // is delivered fine but phones and most browsers cannot decode it (hls.js "mediaError"). Jellyfin copies this
      // parameter into every playlist/segment URL, so it applies to the whole transcode. Skipped when HEVC is
      // allowed, since devices that decode HEVC usually handle 10-bit too.
      if (!this.cfg.playback.allowHevc && !caps.hevc10) u.searchParams.set('MaxVideoBitDepth', '8');
      // Audio: keep 5.1 and give the encoder room, instead of Jellyfin's small default stereo bitrate.
      const ch = caps.surround ? 6 : 2;
      u.searchParams.set('MaxAudioChannels', String(ch));
      u.searchParams.set('TranscodingMaxAudioChannels', String(ch));
      u.searchParams.set('AudioBitrate', String(ch > 2 ? 640000 : 320000));
      if (wantAudio !== undefined) u.searchParams.set('AudioStreamIndex', String(wantAudio));
      const basePath = new URL(srv.base).pathname.replace(/\/$/, '');
      const p = basePath && u.pathname.startsWith(basePath) ? u.pathname.slice(basePath.length) : u.pathname;
      url = `/proxy/${v.s}${p}${u.search}`;
      mode = /\.m3u8$/i.test(u.pathname) ? 'hls' : 'direct';
      playMethod = 'Transcode';
    } else {
      throw new Error('server offered neither direct play nor a transcode');
    }

    // One line per play: how this file is being delivered and, if Jellyfin chose to transcode, why.
    // It is the first thing to look at when a video will not play (docker compose logs r_flix).
    const vs = (ms.MediaStreams || []).find((x) => x.Type === 'Video');
    const au = (ms.MediaStreams || []).find((x) => x.Type === 'Audio' && x.IsDefault) || (ms.MediaStreams || []).find((x) => x.Type === 'Audio');
    const reasons = /[?&]TranscodeReasons=([^&]*)/i.exec(ms.TranscodingUrl || '')?.[1];
    // What Jellyfin was told to PRODUCE (target codecs, profile, level, bit depth, segment type). The token
    // in the URL is never logged: only a fixed list of harmless parameter names.
    let target = '';
    try {
      const q = new URL(ms.TranscodingUrl || '', 'http://x').searchParams;
      target = [...q.entries()]
        .filter(([k]) => /^(VideoCodec|AudioCodec|SegmentContainer|VideoBitrate|MaxFramerate|TranscodingMaxAudioChannels)$|profile|level|bitdepth/i.test(k))
        .map(([k, v]) => `${k}=${v}`)
        .join(' ');
    } catch {
      /* no transcode URL (direct play) */
    }
    console.log(
      `[play] ${srv.name}: ${playMethod} via ${mode} container=${ms.Container} video=${vs?.Codec ?? '?'}${vs?.Profile ? ` ${vs.Profile}` : ''}${vs?.BitDepth ? ` ${vs.BitDepth}bit` : ''}` +
        ` audio=${au?.Codec ?? '?'}${au?.Channels ? ` ${au.Channels}ch` : ''}${reasons ? ` transcode-reasons=${decodeURIComponent(reasons)}` : ''}${target ? ` target[${target}]` : ''}`,
    );

    const runtimeTicks = ms.RunTimeTicks || meta?.RunTimeTicks || 0;
    const durationSeconds = runtimeTicks / 1e7;
    let startSeconds = Number.isFinite(start) ? start : !ud.played && ud.pos > 0 ? ud.pos / 1e7 : 0;
    if (startSeconds < 10 || (durationSeconds && startSeconds > durationSeconds * 0.95)) startSeconds = 0;

    const subtitles = (ms.MediaStreams || [])
      .filter((s) => s.Type === 'Subtitle' && (s.IsTextSubtitleStream || TEXT_SUB_CODECS.has((s.Codec || '').toLowerCase())))
      .map((s) => ({
        label: s.DisplayTitle || s.Language || `Track ${s.Index}`,
        lang: (s.Language || '').slice(0, 3),
        default: !!s.IsDefault,
        url: `/proxy/${v.s}/Videos/${v.id}/${ms.Id}/Subtitles/${s.Index}/0/Stream.vtt`,
      }));

    const audioStreams = (ms.MediaStreams || []).filter((s) => s.Type === 'Audio');
    const defaultAudio = (audioStreams.find((s) => s.Index === ms.DefaultAudioStreamIndex) || audioStreams.find((s) => s.IsDefault) || audioStreams[0])?.Index;
    const audioTracks = audioStreams.map((s) => ({
      index: s.Index,
      label: s.DisplayTitle || [s.Language, s.Codec?.toUpperCase(), s.Channels ? `${s.Channels}ch` : ''].filter(Boolean).join(' ') || `Track ${s.Index}`,
      lang: (s.Language || '').slice(0, 3),
      default: s.Index === defaultAudio,
    }));

    // What the file is, and what the viewer is getting: shown in the player so "why does this look soft?" has an answer.
    const vstream = (ms.MediaStreams || []).find((x) => x.Type === 'Video');
    const astream = audioStreams.find((s) => s.Index === (wantAudio ?? defaultAudio)) || audioStreams[0];
    const source = {
      container: ms.Container || null,
      width: vstream?.Width || null,
      height: vstream?.Height || null,
      videoCodec: vstream?.Codec || null,
      bitDepth: vstream?.BitDepth || null,
      range: vstream?.VideoRangeType || vstream?.VideoRange || null, // SDR, HDR10, DOVI, HLG ...
      videoBitrateMbps: vstream?.BitRate ? Math.round(vstream.BitRate / 1e5) / 10 : ms.Bitrate ? Math.round(ms.Bitrate / 1e5) / 10 : null,
      audioCodec: astream?.Codec || null,
      channels: astream?.Channels || null,
    };
    const found = await srv.segmentsFor(v.id, this.jf(user, v.s));
    const segments = found.segments;
    console.log(`[play] skip markers for ${srv.name}: ${segments.length ? `${segments.map((x) => `${x.type} ${x.start}-${x.end}s`).join(', ')} (from ${found.source})` : `none (${found.note})`}`);

    const isEp = meta?.Type === 'Episode';
    const out = {
      source,
      segments,
      segmentsFrom: found.source, // segments | chapters | plugin | none
      transcodeReasons: reasons ? decodeURIComponent(reasons).split(',').filter(Boolean) : [],
      maxMbps: Math.round(bitrate / 1e5) / 10,
      url,
      mode,
      playMethod,
      serverIndex: v.s,
      serverName: srv.name,
      mediaSourceId: ms.Id,
      playSessionId,
      durationSeconds,
      startSeconds: Math.floor(startSeconds),
      title: isEp ? meta.SeriesName || meta.Name : meta?.Name || '',
      subtitle: isEp ? `S${meta.ParentIndexNumber ?? '?'}:E${meta.IndexNumber ?? '?'} · ${meta.Name}` : null,
      subtitles,
      audioTracks,
      audioIndex: wantAudio !== undefined ? wantAudio : defaultAudio ?? null,
      next: null,
      prev: null,
      seriesId: null,
    };
    if (isEp) Object.assign(out, await this._episodeContext(v.s, meta, user));
    return out;
  }

  /** For an episode: the parent series uid and the following episode (for "Next episode"). */
  async _episodeContext(s, ep, user) {
    try {
      const series = ep.SeriesId && this.catalogue.byServerId.get(`${s}:${ep.SeriesId.replace(/-/g, '')}`);
      if (!series) return {};
      const { flat, byKey } = await this.catalogue.episodesOf(series, user);
      const cur = byKey.get(`${ep.ParentIndexNumber ?? 0}:${ep.IndexNumber}`);
      const at = cur ? flat.indexOf(cur) : -1;
      const next = cur && flat[at + 1];
      const prev = at > 0 && flat[at - 1];
      const brief = (e) => ({ id: e.uid, title: `S${e.season}:E${e.number} · ${e.variants[0].item.name}` });
      return {
        seriesId: series.uid,
        next: next ? brief(next) : null,
        prev: prev ? brief(prev) : null,
      };
    } catch {
      return {};
    }
  }

  /**
   * Handle a progress report from the player.
   * The session report goes to the server being streamed from (keeps its
   * dashboard and transcode lifecycle right); the resume position is written to
   * EVERY reachable copy — as THIS user's Jellyfin account on each server — so each person's
   * watch state stays separate and in sync across servers.
   * @param {import('./catalogue.js').UserCtx} user
   */
  async report(user, { uid, event, positionSeconds, durationSeconds = 0, playSessionId, serverIndex, mediaSourceId, playMethod, paused = false, title = '', subtitle = '' }) {
    const variants = decodeUid(uid);
    const playing = variants?.find((v) => v.s === serverIndex);
    const srv = this.reg.get(serverIndex);
    if (!playing || !srv) throw new HttpError(400, 'Bad playback report');
    const ticks = Math.round(positionSeconds * 1e7);

    // Who is watching what right now (Admin > Watching). A "stop" removes the entry; a stream the admin asked to
    // end is told so in the answer to its next progress report.
    const key = `${user.id}:${playSessionId || uid}`;
    let stopRequested = false;
    if (event === 'stop') this.now.delete(key);
    else {
      const prev = this.now.get(key);
      stopRequested = !!prev?.stopRequested;
      this.now.set(key, {
        key, userId: user.id, userName: user.displayName || user.username, uid,
        title: String(title || '').slice(0, 120), subtitle: String(subtitle || '').slice(0, 120),
        serverIndex, serverName: srv.name, playMethod: playMethod || 'DirectPlay', paused: !!paused,
        positionSeconds, durationSeconds, since: prev?.since ?? Date.now(), seen: Date.now(), stopRequested, playSessionId,
      });
      while (this.now.size > 200) this.now.delete(this.now.keys().next().value);
    }

    try {
      // Skipped when Jellyfin would attribute the session to a different account than the
      // viewer (see JellyfinServer.sessionMatches); the explicit user-data write below is canonical.
      const jf = this.jf(user, serverIndex) || (await srv.userId());
      if (await srv.sessionMatches(jf)) {
        await srv.reportPlayback(event === 'start' ? '' : event === 'stop' ? 'Stopped' : 'Progress', {
          ItemId: playing.id,
          MediaSourceId: mediaSourceId,
          PlaySessionId: playSessionId,
          PositionTicks: ticks,
          IsPaused: !!paused,
          CanSeek: true,
          PlayMethod: playMethod || 'DirectPlay',
        });
      }
    } catch {
      /* a failed session report must not break playback */
    }

    if (event !== 'start' && positionSeconds >= 10) {
      const finished = event === 'stop' && durationSeconds > 0 && positionSeconds / durationSeconds >= FINISHED;
      const data = finished
        ? { Played: true, PlaybackPositionTicks: 0, LastPlayedDate: new Date().toISOString() }
        : { PlaybackPositionTicks: ticks, LastPlayedDate: new Date().toISOString() };
      await Promise.allSettled(
        variants.filter((v) => this.reg.get(v.s)?.online === true || this.reg.get(v.s)?.online === null).map((v) => this.reg.get(v.s).writeUserData(v.id, data, this.jf(user, v.s))),
      );
    }

    if (stopRequested) srv.stopTranscode(playSessionId).catch(() => {});
    if (event === 'stop') {
      this.catalogue.epCache.clear(); // episode progress bars are stale now
      this.catalogue.rev++;
      if (playMethod === 'Transcode') srv.stopTranscode(playSessionId).catch(() => {});
    }
    return { stop: stopRequested };
  }

  /** Streams reported in the last minute (a player reports every ~15 s), oldest first. */
  watching() {
    const cutoff = Date.now() - 60_000;
    for (const [k, v] of this.now) if (v.seen < cutoff) this.now.delete(k);
    return [...this.now.values()].sort((a, b) => a.since - b.since);
  }

  /** Ask a stream to end: its player is told on its next report. */
  requestStop(key) {
    const e = this.now.get(key);
    if (!e) return false;
    e.stopRequested = true;
    return true;
  }

  /**
   * Mark titles watched/unwatched for this person on every reachable server that has them.
   * @param {string[]} uids  movies, series or episodes (a series cascades to its episodes on Jellyfin)
   * @returns {Promise<{done:number}>} how many of the titles were written on at least one server
   */
  async setWatched(user, uids, watched) {
    const jobs = [];
    for (const uid of uids) {
      const variants = (decodeUid(uid) || []).filter((v) => this.reg.get(v.s) && this.reg.get(v.s).online !== false);
      if (!variants.length) throw new HttpError(409, 'The server holding this title is offline right now');
      jobs.push({ variants });
    }
    let done = 0;
    const wrote = []; // [slot, id] pairs written for the shared default user
    // A few at a time: a whole season is dozens of requests and the Pi (and the servers) are small.
    for (let i = 0; i < jobs.length; i += 4) {
      const results = await Promise.all(
        jobs.slice(i, i + 4).map(async ({ variants }) => {
          const r = await Promise.allSettled(
            variants.map(async (v) => {
              await this.reg.get(v.s).setPlayed(v.id, watched, this.jf(user, v.s));
              if (!this.jf(user, v.s)) wrote.push(v);
            }),
          );
          return r.some((x) => x.status === 'fulfilled');
        }),
      );
      done += results.filter(Boolean).length;
    }
    if (!done) throw new HttpError(502, 'Could not update the watch status. Is the server reachable?');
    // People without their own Jellyfin account see the library cache's (default user's) state: update it now.
    for (const v of wrote) {
      const item = this.catalogue.byServerId.get(`${v.s}:${v.id}`)?.variants.find((x) => x.s === v.s && x.id === v.id)?.item;
      if (item) item.ud = { ...item.ud, played: watched, pos: 0, last: Date.now(), ...(watched ? {} : { unplayed: null }) };
    }
    this.catalogue.epCache.clear(); // episode ticks are stale now
    this.catalogue.rev++;
    this.catalogue.recommender.cache.clear(); // so is the recommendation history
    this.catalogue.recommender.trendCache.clear();
    return { done };
  }
}
