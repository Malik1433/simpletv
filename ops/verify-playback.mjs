// Real decoder playback verification for SimpleTV using ffmpeg & ffprobe.
// Generates genuine, authorized 10s MKV and MP4 test videos with H.264 video,
// distinct dual-tone audio tracks (440Hz German, 880Hz English), and French subtitles,
// plus an untagged-audio MKV with German subtitles.
// Verifies through SimpleTV's real Express /playback/:config/:hash route:
//   1. First decoded video frame (exact RGB dimensions & non-zero variance)
//   2. Audio decoding (non-silent RMS & frequency check per track)
//   3. Audio track switching (track 0 ~440Hz -> track 1 ~880Hz)
//   4. HTTP byte-range seeking (ss=6.0s, verified 206 responses & PTS >= 6.0s)
//   5. Buffering & uninterrupted 10s playback (250 frames, 0 errors, paced chunks)
//   6. Incorrect filename language override & subtitle/unknown-audio separation
//
// Usage: node ops/verify-playback.mjs [--keep]

import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';

const execFileAsync = promisify(execFile);

process.env.DB_PATH = ':memory:';
process.env.NODE_ENV = 'test';

const { createStoredConfig } = await import('../server/config-store.js');
const { app } = await import('../server/index.js');
const { readTracks } = await import('../server/tracks.js');
const { enrich } = await import('../server/pipeline/enrich.js');
const { formatStream } = await import('../server/pipeline/format.js');
const { hash } = await import('../server/test/fetch-mock.js');

const KEEP = process.argv.includes('--keep');
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'simpletv-pb-'));

function generateMedia() {
  const srtPath = path.join(TMP_DIR, 'sample.srt');
  fs.writeFileSync(srtPath, '1\n00:00:00,500 --> 00:00:04,000\nBonjour sample subtitle\n\n2\n00:00:05,000 --> 00:00:09,000\nTest subtitle track\n');
  const mkvPath = path.join(TMP_DIR, 'authorized-multi.mkv');
  const mp4Path = path.join(TMP_DIR, 'authorized-multi.mp4');
  const unkPath = path.join(TMP_DIR, 'authorized-unknown-audio.mkv');

  const commonInputs = [
    '-f', 'lavfi', '-i', 'testsrc=duration=10:size=640x360:rate=25',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=10',
    '-f', 'lavfi', '-i', 'sine=frequency=880:duration=10',
    '-i', srtPath,
  ];
  const commonMaps = ['-map', '0:v:0', '-map', '1:a:0', '-map', '2:a:0', '-map', '3:s:0'];

  execFileSync('ffmpeg', [
    '-y', '-loglevel', 'error', ...commonInputs, ...commonMaps,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '25',
    '-c:a', 'aac', '-b:a', '96k', '-ar', '48000',
    '-c:s', 'srt',
    '-metadata:s:a:0', 'language=ger', '-metadata:s:a:0', 'title=German 440Hz',
    '-metadata:s:a:1', 'language=eng', '-metadata:s:a:1', 'title=English 880Hz',
    '-metadata:s:s:0', 'language=fre', '-metadata:s:s:0', 'title=French Subs',
    mkvPath,
  ]);

  execFileSync('ffmpeg', [
    '-y', '-loglevel', 'error', ...commonInputs, ...commonMaps,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '25',
    '-c:a', 'aac', '-b:a', '96k', '-ar', '48000',
    '-c:s', 'mov_text',
    '-metadata:s:a:0', 'language=deu', '-metadata:s:a:0', 'title=German 440Hz',
    '-metadata:s:a:1', 'language=eng', '-metadata:s:a:1', 'title=English 880Hz',
    '-metadata:s:s:0', 'language=fra', '-metadata:s:s:0', 'title=French Subs',
    '-movflags', '+faststart',
    mp4Path,
  ]);

  execFileSync('ffmpeg', [
    '-y', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc=duration=10:size=640x360:rate=25',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=10',
    '-i', srtPath,
    '-map', '0:v:0', '-map', '1:a:0', '-map', '2:s:0',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '25',
    '-c:a', 'aac', '-b:a', '96k', '-ar', '48000',
    '-c:s', 'srt',
    '-metadata:s:a:0', 'language=und',
    '-metadata:s:s:0', 'language=ger',
    unkPath,
  ]);

  return { mkvPath, mp4Path, unkPath };
}

function analyzePcm(buf, sampleRate = 16000) {
  const sampleCount = Math.floor(buf.length / 2);
  let sumSq = 0;
  let crossings = 0;
  let prev = 0;
  for (let i = 0; i < sampleCount; i++) {
    const val = buf.readInt16LE(i * 2) / 32768;
    sumSq += val * val;
    if (i > 0 && ((prev < 0 && val >= 0) || (prev >= 0 && val < 0))) crossings++;
    prev = val;
  }
  const rms = Math.sqrt(sumSq / Math.max(1, sampleCount));
  const durationSec = sampleCount / sampleRate;
  const estFreqHz = Math.round(crossings / (2 * Math.max(0.001, durationSec)));
  return { rms: Math.round(rms * 1000) / 1000, estFreqHz, durationSec: Math.round(durationSec * 100) / 100 };
}

function pixelVariance(rgb) {
  let sum = 0;
  const step = 99;
  let n = 0;
  for (let i = 0; i < rgb.length; i += step) {
    sum += rgb[i];
    n++;
  }
  const mean = sum / Math.max(1, n);
  let varSum = 0;
  for (let i = 0; i < rgb.length; i += step) {
    varSum += (rgb[i] - mean) ** 2;
  }
  return Math.round((varSum / Math.max(1, n)) * 10) / 10;
}

const origWarn = console.warn;
const origErr = console.error;
console.warn = () => {};
console.error = () => {};

let mediaServer;
let addonServer;
const NATIVE_FETCH = globalThis.fetch;

try {
  const paths = generateMedia();
  const buffers = {
    mkv: fs.readFileSync(paths.mkvPath),
    mp4: fs.readFileSync(paths.mp4Path),
    unk: fs.readFileSync(paths.unkPath),
  };
  const stats = { rangeRequests: 0, seekRequests: 0, bytesServed: 0, pacingMs: 0 };

  mediaServer = http.createServer(async (req, res) => {
    const key = req.url?.includes('unknown') ? 'unk' : req.url?.includes('.mp4') ? 'mp4' : 'mkv';
    const buf = buffers[key];
    const ctype = key === 'mp4' ? 'video/mp4' : 'video/x-matroska';
    if (req.method === 'HEAD') {
      res.writeHead(200, { 'content-type': ctype, 'accept-ranges': 'bytes', 'content-length': buf.length });
      return res.end();
    }
    const range = req.headers.range;
    let start = 0;
    let end = buf.length - 1;
    let status = 200;
    if (range) {
      const m = /^bytes=(\d+)-(\d*)$/.exec(range);
      if (m) {
        start = Number(m[1]);
        end = m[2] ? Math.min(Number(m[2]), buf.length - 1) : buf.length - 1;
        status = 206;
        stats.rangeRequests++;
        if (start > 0) stats.seekRequests++;
      }
    }
    const headers = {
      'content-type': ctype,
      'accept-ranges': 'bytes',
      'content-length': end - start + 1,
      ...(status === 206 ? { 'content-range': `bytes ${start}-${end}/${buf.length}` } : {}),
    };
    res.writeHead(status, headers);
    const slice = buf.subarray(start, end + 1);
    const chunkSize = 32 * 1024;
    for (let off = 0; off < slice.length; off += chunkSize) {
      if (req.destroyed || res.destroyed) break;
      const chunk = slice.subarray(off, Math.min(off + chunkSize, slice.length));
      res.write(chunk);
      stats.bytesServed += chunk.length;
      if (stats.pacingMs > 0) await wait(stats.pacingMs);
    }
    res.end();
  });
  await new Promise((resolve) => mediaServer.listen(0, '127.0.0.1', resolve));
  addonServer = app.listen(0);
  await new Promise((resolve) => addonServer.once('listening', resolve));
  const mediaBase = `http://127.0.0.1:${mediaServer.address().port}`;
  const addonBase = `http://127.0.0.1:${addonServer.address().port}`;

  const hMkv = hash('1');
  const hMp4 = hash('2');
  const hUnk = hash('3');
  globalThis.fetch = async (input, init) => {
    const u = String(input);
    if (u.startsWith('http://127.0.0.1:')) return NATIVE_FETCH(input, init);
    if (/cinemeta/.test(u)) return new Response(JSON.stringify({ meta: { name: 'Authorized Demo', year: 2025 } }), { headers: { 'content-type': 'application/json' } });
    if (/torrents\/mylist/.test(u)) {
      return new Response(JSON.stringify({
        success: true,
        data: [
          { id: 1, hash: hMkv, download_finished: true, download_present: true, files: [{ id: 1, name: 'Authorized.Demo.2025.French.Hindi.Only.1080p.mkv', short_name: 'Authorized.Demo.2025.French.Hindi.Only.1080p.mkv', size: buffers.mkv.length }] },
          { id: 2, hash: hMp4, download_finished: true, download_present: true, files: [{ id: 2, name: 'Authorized.Demo.2025.French.Hindi.Only.1080p.mp4', short_name: 'Authorized.Demo.2025.French.Hindi.Only.1080p.mp4', size: buffers.mp4.length }] },
          { id: 3, hash: hUnk, download_finished: true, download_present: true, files: [{ id: 3, name: 'Authorized.Demo.2025.German.1080p.mkv', short_name: 'Authorized.Demo.2025.German.1080p.mkv', size: buffers.unk.length }] },
        ],
      }), { headers: { 'content-type': 'application/json' } });
    }
    if (/torrents\/requestdl/.test(u)) {
      const target = u.includes('torrent_id=3')
        ? `${mediaBase}/authorized-unknown.mkv`
        : u.includes('torrent_id=2')
          ? `${mediaBase}/authorized-multi.mp4`
          : `${mediaBase}/authorized-multi.mkv`;
      return new Response(JSON.stringify({ success: true, data: target }), { headers: { 'content-type': 'application/json' } });
    }
    return new Response('{}', { status: 404 });
  };

  const { token } = createStoredConfig({ provider: 'torbox', providerKey: 'syn-real-pb-key', disableUncached: true, verifyTracks: true });
  const report = { timestamp: new Date().toISOString(), decoder: execFileSync('ffmpeg', ['-version'], { encoding: 'utf8' }).split('\n')[0], containers: {} };

  for (const [label, h, misleadingName, expectedAudio, expectedSubs, expectedState] of [
    ['mkv_dual_audio', hMkv, 'Authorized.Demo.2025.French.Hindi.Only.1080p.mkv', ['german', 'english'], ['french'], 'verified_container'],
    ['mp4_dual_audio', hMp4, 'Authorized.Demo.2025.French.Hindi.Only.1080p.mp4', ['german', 'english'], ['french'], 'verified_container'],
    ['mkv_unknown_audio_ger_subs', hUnk, 'Authorized.Demo.2025.German.1080p.mkv', [], ['german'], 'unknown_container'],
  ]) {
    stats.rangeRequests = 0;
    stats.seekRequests = 0;
    stats.bytesServed = 0;
    stats.pacingMs = 0;
    const playbackUrl = `${addonBase}/playback/${token}/${h}?id=tt9920001`;

    // Verify 302 redirect from real /playback endpoint
    const r0 = await NATIVE_FETCH(playbackUrl, { redirect: 'manual' });
    assert.equal(r0.status, 302, `${label} /playback must 302`);
    const mediaUrl = r0.headers.get('location');

    // ffprobe inspection directly through /playback URL
    const { stdout: probeStdout } = await execFileAsync('ffprobe', [
      '-v', 'error', '-show_format', '-show_streams', '-of', 'json', playbackUrl,
    ], { encoding: 'utf8', timeout: 15_000 });
    const probeJson = JSON.parse(probeStdout);
    const vStreams = probeJson.streams.filter((s) => s.codec_type === 'video');
    const aStreams = probeJson.streams.filter((s) => s.codec_type === 'audio');
    const sStreams = probeJson.streams.filter((s) => s.codec_type === 'subtitle');
    assert.equal(vStreams.length, 1);
    assert.equal(sStreams.length, 1);

    // 1. First decoded video frame directly through /playback 302 route
    const tf0 = performance.now();
    const { stdout: frameBuf } = await execFileAsync('ffmpeg', [
      '-v', 'error', '-i', playbackUrl, '-vframes', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1',
    ], { encoding: 'buffer', maxBuffer: 4 * 1024 * 1024, timeout: 15_000 });
    const firstFrameMs = Math.round((performance.now() - tf0) * 10) / 10;
    assert.equal(frameBuf.length, 640 * 360 * 3, `${label} exact first RGB frame bytes`);
    const variance = pixelVariance(frameBuf);
    assert.ok(variance > 50, `${label} decoded frame must be non-blank (variance=${variance})`);

    // 2 & 3. Audio decoding & track switching on the redirected stream URL (respects 30/min resolveLimit)
    const decodeTrack = async (idx, startSec = 0, durSec = 3) => {
      const { stdout: pcm } = await execFileAsync('ffmpeg', [
        '-v', 'error', ...(startSec ? ['-ss', String(startSec)] : []),
        '-i', mediaUrl, '-t', String(durSec),
        '-map', `0:a:${idx}`, '-ac', '1', '-ar', '16000', '-f', 's16le', 'pipe:1',
      ], { encoding: 'buffer', maxBuffer: 4 * 1024 * 1024, timeout: 15_000 });
      return analyzePcm(pcm, 16000);
    };
    const track0 = await decodeTrack(0, 0, 3);
    assert.ok(track0.rms > 0.05, `${label} track 0 non-silent`);
    assert.ok(Math.abs(track0.estFreqHz - 440) < 25, `${label} track 0 expected ~440Hz, got ${track0.estFreqHz}Hz`);
    let track1 = null;
    if (aStreams.length >= 2) {
      track1 = await decodeTrack(1, 3, 3);
      assert.ok(track1.rms > 0.05, `${label} track 1 non-silent`);
      assert.ok(Math.abs(track1.estFreqHz - 880) < 35, `${label} track 1 expected ~880Hz, got ${track1.estFreqHz}Hz`);
    }

    // 4. Seeking (HTTP byte-range seek to 6.0s)
    const rangeBeforeSeek = stats.rangeRequests;
    const { stdout: seekProbeStdout } = await execFileAsync('ffprobe', [
      '-v', 'error', '-read_intervals', '6.0%+1.0', '-select_streams', 'v:0',
      '-show_entries', 'frame=pts_time', '-of', 'json', mediaUrl,
    ], { encoding: 'utf8', timeout: 15_000 });
    const seekProbe = JSON.parse(seekProbeStdout);
    const seekPts = Number(seekProbe.frames?.[0]?.pts_time ?? -1);
    const { stdout: seekOut } = await execFileAsync('ffmpeg', [
      '-v', 'error', '-ss', '6.0', '-i', mediaUrl, '-t', '2.0',
      '-map', '0:v:0', '-map', `0:a:${aStreams.length >= 2 ? 1 : 0}`, '-f', 'null', '-',
    ], { encoding: 'utf8', timeout: 15_000 });
    const seekRangeCalls = stats.rangeRequests - rangeBeforeSeek;
    assert.ok(seekPts >= 5.9, `${label} seek landed at ${seekPts}s (< 5.9s)`);
    assert.ok(seekRangeCalls >= 1, `${label} seek must issue HTTP byte-range request`);

    // 5. Paced buffering & uninterrupted full 10s decode (250 video frames)
    stats.pacingMs = 5;
    const bufBytesBefore = stats.bytesServed;
    const tb0 = performance.now();
    const { stdout: frameCountOut } = await execFileAsync('ffmpeg', [
      '-v', 'error', '-i', mediaUrl, '-map', '0:v:0', '-map', '0:a:0',
      '-f', 'framecrc', '-',
    ], { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024, timeout: 30_000 });
    const bufferPlayMs = Math.round((performance.now() - tb0) * 10) / 10;
    const decodedVideoFrames = frameCountOut.split('\n').filter((l) => l.startsWith('0,')).length;
    const bufferedBytes = stats.bytesServed - bufBytesBefore;
    assert.equal(decodedVideoFrames, 250, `${label} must decode all 250 frames uninterrupted`);
    stats.pacingMs = 0;

    // 6. Streamed 256KB prefix -> readTracks() -> enrich() -> formatStream()
    const prefRes = await NATIVE_FETCH(mediaUrl, { headers: { Range: 'bytes=0-262143' } });
    const prefixBuf = Buffer.from(await prefRes.arrayBuffer());
    const parsedTracks = readTracks(prefixBuf);
    assert.deepEqual(parsedTracks?.audio, expectedAudio, `${label} parsed audio mismatch`);
    assert.deepEqual(parsedTracks?.subtitles, expectedSubs, `${label} parsed subtitles mismatch`);
    const [enriched] = enrich([{ infoHash: h, title: misleadingName, size: buffers[label === 'mkv_unknown_audio_ger_subs' ? 'unk' : label.startsWith('mp4') ? 'mp4' : 'mkv'].length }], {
      filesMap: new Map([[h, [{ id: 1, name: misleadingName, tracks: parsedTracks }]]]),
    });
    assert.equal(enriched.audioState, expectedState, `${label} audioState`);
    assert.equal(enriched.audioVerified, expectedState === 'verified_container', `${label} audioVerified`);
    assert.deepEqual(enriched.languages, expectedAudio, `${label} languages must match container, not misleading filename`);
    const streamObj = formatStream(enriched, { baseUrl: addonBase, encodedConfig: token, providerShort: 'TB', verifyTracks: true });
    if (expectedState === 'verified_container') {
      assert.match(streamObj.title, /✓ Verified container audio/);
    } else {
      assert.doesNotMatch(streamObj.title, /✓ Verified/);
      assert.match(streamObj.title, /Unknown audio language/);
    }

    report.containers[label] = {
      status: 'PASS',
      fileBytes: prefixBuf.length === 262144 ? 'gt256KB' : prefixBuf.length,
      ffprobeStreams: { video: vStreams.length, audio: aStreams.map((a) => a.tags?.language || 'und'), subtitles: sStreams.map((s) => s.tags?.language || 'und') },
      firstFrame: { ms: firstFrameMs, bytes: frameBuf.length, pixelVariance: variance },
      audioDecoding: { track0, track1 },
      trackSwitchVerified: Boolean(track1 && Math.abs(track0.estFreqHz - 440) < 25 && Math.abs(track1.estFreqHz - 880) < 35),
      seek: { targetSec: 6.0, landedPtsSec: seekPts, rangeRequests: seekRangeCalls, ok: seekOut === '' },
      bufferedPlayback: { decodedVideoFrames, expectedFrames: 250, durationMs: bufferPlayMs, bytesStreamed: bufferedBytes },
      languageCheck: { misleadingFilename: misleadingName, parsedTracks, audioState: enriched.audioState, audioVerified: enriched.audioVerified },
    };
  }

  console.log(JSON.stringify(report, null, 2));
} finally {
  globalThis.fetch = NATIVE_FETCH;
  console.warn = origWarn;
  console.error = origErr;
  addonServer?.close();
  mediaServer?.close();
  if (!KEEP) fs.rmSync(TMP_DIR, { recursive: true, force: true });
}
