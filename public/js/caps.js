/**
 * What can THIS device decode? Asked of the browser once, then sent with every playback request so the
 * server only re-encodes what the device really cannot play (and keeps the original video and sound otherwise).
 * Tokens match the server's CAP_TOKENS. An unreliable "yes" is safe: the player retries as a conversion if
 * a stream fails to play.
 */
let cached = null;

export function detectCaps() {
  if (cached) return cached;
  const v = document.createElement('video');
  const a = document.createElement('audio');
  const can = (el, type) => { try { return el.canPlayType(type) !== ''; } catch { return false; } };
  const mse = (type) => { try { return !!window.MediaSource?.isTypeSupported?.(type); } catch { return false; } };
  const supported = (el, type) => can(el, type) || mse(type);

  const caps = [];
  const hevc = supported(v, 'video/mp4; codecs="hvc1.1.6.L93.B0"');
  if (hevc) {
    caps.push('hevc');
    if (supported(v, 'video/mp4; codecs="hvc1.2.4.L153.B0"')) caps.push('hevc10'); // Main 10: 10-bit video as it is
  }
  if (supported(v, 'video/mp4; codecs="av01.0.08M.08"')) caps.push('av1');
  if (supported(v, 'video/webm; codecs="vp09.00.40.08"')) caps.push('vp9');
  if (supported(a, 'audio/mp4; codecs="ac-3"')) caps.push('ac3');
  if (supported(a, 'audio/mp4; codecs="ec-3"')) caps.push('eac3');
  if (supported(a, 'audio/webm; codecs="opus"')) caps.push('opus');
  if (supported(a, 'audio/flac')) caps.push('flac');
  if (can(v, 'video/x-matroska; codecs="avc1.640028, mp4a.40.2"')) caps.push('mkv');
  try {
    // How many speakers the output has (a TV on HDMI 5.1 reports 6; stereo reports 2).
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.destination.maxChannelCount >= 6) caps.push('surround');
    ctx.close();
  } catch { /* no Web Audio */ }
  cached = caps;
  return caps;
}
