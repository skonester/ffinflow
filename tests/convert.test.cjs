const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createConvertPlan, buildConvertArgs, normalizeConvertOptions, usesStreamCopy, describeConvertPlan, DEFAULT_CONVERT_OPTIONS } = require('../out/media/convert-plan');
const { ConvertService, ConversionCancelledError, parseProgressBlock } = require('../out/media/convert-service');

const v = (codec, index = 0, pix_fmt = 'yuv420p') => ({ index, codec_type: 'video', codec_name: codec, pix_fmt, width: 1920, height: 1080 });
const a = (codec, index = 1, extra = {}) => ({ index, codec_type: 'audio', codec_name: codec, channels: 2, ...extra });
const s = (codec, index) => ({ index, codec_type: 'subtitle', codec_name: codec });
const after = (args, flag) => args[args.indexOf(flag) + 1];

// --- Planning policy ---

test('defaults keep the previous encoder settings for incompatible sources', () => {
  const plan = createConvertPlan('mp4', { streams: [v('mpeg4'), a('mp3')] });
  assert.equal(plan.video[0].codec, 'libx264');
  assert.equal(plan.audio[0].codec, 'aac');
  const args = buildConvertArgs('in.avi', 'out.part', plan);
  assert.equal(after(args, '-preset:v:0'), 'medium');
  assert.equal(after(args, '-crf:v:0'), '23');
  assert.equal(after(args, '-pix_fmt:v:0'), 'yuv420p');
  assert.equal(after(args, '-filter:v:0'), 'pad=ceil(iw/2)*2:ceil(ih/2)*2');
  assert.ok(!args.includes('-b:a:0'), 'audio bitrate left to the encoder default');
  assert.equal(after(args, '-f'), 'mp4');
  assert.ok(args.includes('+faststart'));
});

for (const [name, streams, options, videoCodec, audioCodec] of [
  ['H.264/AAC is copied into MP4', [v('h264'), a('aac')], {}, 'copy', 'copy'],
  ['10-bit H.264 is re-encoded so MP4 stays portable', [v('h264', 0, 'yuv420p10le'), a('aac')], {}, 'libx264', 'copy'],
  ['HEVC is re-encoded because MP4 promises H.264', [v('hevc'), a('aac')], {}, 'libx264', 'copy'],
  ['fast copy can be turned off', [v('h264'), a('aac')], { streamCopy: false }, 'libx264', 'aac'],
  ['resizing disables video copy only', [v('h264'), a('aac')], { resolution: '720' }, 'libx264', 'copy'],
  ['"smaller file" disables video copy', [v('h264'), a('aac')], { quality: 'small' }, 'libx264', 'copy'],
  ['"high quality" still copies (lossless beats high)', [v('h264'), a('aac')], { quality: 'high' }, 'copy', 'copy'],
  ['audio adjustments disable audio copy', [v('h264'), a('aac')], { volumeDb: 3 }, 'copy', 'aac'],
]) {
  test(name, () => {
    const plan = createConvertPlan('mp4', { streams }, options);
    assert.equal(plan.video[0].codec, videoCodec);
    assert.equal(plan.audio[0].codec, audioCodec);
  });
}

test('every audio track is kept for video formats', () => {
  const plan = createConvertPlan('mp4', { streams: [v('h264'), a('aac', 1), a('ac3', 2), a('eac3', 3)] });
  assert.deepEqual(plan.audio.map(x => x.codec), ['copy', 'aac', 'aac']);
  const args = buildConvertArgs('in.mkv', 'out.part', plan);
  assert.deepEqual(args.flatMap((arg, i) => arg === '-map' ? [args[i + 1]] : []), ['0:0', '0:1', '0:2', '0:3']);
});

test('cover art is not treated as a video track', () => {
  const plan = createConvertPlan('mp4', { streams: [a('mp3', 0), { ...v('mjpeg', 1), disposition: { attached_pic: 1 } }] });
  assert.equal(plan.video.length, 0);
  assert.equal(plan.audio.length, 1);
});

test('subtitles are kept where the container supports them', () => {
  const streams = [v('h264'), a('aac'), s('subrip', 2), s('hdmv_pgs_subtitle', 3), s('mov_text', 4)];
  assert.deepEqual(createConvertPlan('mp4', { streams }).subtitles.map(x => [x.stream.index, x.codec]), [[2, 'mov_text'], [4, 'copy']]);
  assert.deepEqual(createConvertPlan('mkv', { streams }).subtitles.map(x => [x.stream.index, x.codec]), [[2, 'copy'], [3, 'copy'], [4, 'srt']]);
  assert.equal(createConvertPlan('mp3', { streams }).subtitles.length, 0);
  assert.ok(buildConvertArgs('in', 'out', createConvertPlan('mkv', { streams })).includes('0:t?'), 'MKV keeps font attachments');
});

test('remove audio drops every audio track', () => {
  const plan = createConvertPlan('mp4', { streams: [v('h264'), a('aac'), a('ac3', 2)] }, { removeAudio: true });
  assert.equal(plan.audio.length, 0);
  assert.throws(() => createConvertPlan('mp4', { streams: [a('aac', 0)] }, { removeAudio: true }), /nothing left/);
});

test('audio formats use the default track and copy when the codec already matches', () => {
  const plan = createConvertPlan('m4a', { streams: [v('h264'), a('ac3', 1), a('aac', 2, { disposition: { default: 1 } })] });
  assert.equal(plan.audio.length, 1);
  assert.equal(plan.audio[0].stream.index, 2);
  assert.equal(plan.audio[0].codec, 'copy');
  assert.equal(plan.video.length, 0);
  assert.throws(() => createConvertPlan('mp3', { streams: [v('h264')] }), /no audio track/);
});

test('audio settings map to FFmpeg flags; lossless formats ignore bitrate, Opus ignores sample rate', () => {
  const opts = { audioBitrate: '192k', channels: 'mono', sampleRate: '44100', volumeDb: -3 };
  const mp3 = buildConvertArgs('in', 'out', createConvertPlan('mp3', { streams: [a('flac', 0)] }, opts));
  assert.equal(after(mp3, '-b:a:0'), '192k');
  assert.equal(after(mp3, '-ac:a:0'), '1');
  assert.equal(after(mp3, '-ar:a:0'), '44100');
  assert.equal(after(mp3, '-filter:a:0'), 'volume=-3dB');
  const wav = buildConvertArgs('in', 'out', createConvertPlan('wav', { streams: [a('flac', 0)] }, opts));
  assert.ok(!wav.includes('-b:a:0'));
  const av1 = buildConvertArgs('in', 'out', createConvertPlan('mkv-av1', { streams: [v('h264'), a('aac')] }, opts));
  assert.ok(!av1.includes('-ar:a:0'));
  assert.equal(after(av1, '-filter:a:0'), 'volume=-3dB,aformat=channel_layouts=mono|stereo|3.0|quad|5.0|5.1|6.1|7.1', 'Opus gets a layout it accepts');
  assert.equal(after(av1, '-c:v:0'), 'libsvtav1');
});

test('IPC options are validated and fall back to defaults', () => {
  assert.deepEqual(normalizeConvertOptions(undefined), { ...DEFAULT_CONVERT_OPTIONS });
  const junk = normalizeConvertOptions({ resolution: '4k; rm -rf', quality: 7, volumeDb: 999, streamCopy: 'yes', removeAudio: 1 });
  assert.equal(junk.resolution, 'original');
  assert.equal(junk.quality, 'standard');
  assert.equal(junk.volumeDb, 20);
  assert.equal(junk.streamCopy, false);
  assert.equal(junk.removeAudio, false);
});

test('progress blocks report percent, speed and a time estimate', () => {
  const fields = new Map([['out_time_us', '30000000'], ['fps', '48.5'], ['speed', '2.5x'], ['total_size', '1048576']]);
  const p = parseProgressBlock(fields, 120, 12);
  assert.equal(p.percent, 25);
  assert.equal(p.speed, 2.5);
  assert.equal(p.fps, 48.5);
  assert.equal(p.sizeBytes, 1048576);
  assert.equal(p.etaSeconds, 36);
  assert.equal(parseProgressBlock(new Map([['out_time_us', '5000000']]), 0, 1).percent, undefined);
});

// --- Real FFmpeg ---

const ffmpegPath = process.env.FFINFLOW_FFMPEG || path.resolve('ffmpeg-binaries/ffmpeg.exe');
const ffprobePath = process.env.FFINFLOW_FFPROBE || path.resolve('ffmpeg-binaries/ffprobe.exe');
const run = (file, args) => promisify(execFile)(file, args, { windowsHide: true, maxBuffer: 16 * 1024 * 1024 }).then(r => r.stdout);
const probe = async file => JSON.parse(await run(ffprobePath, ['-v', 'error', '-show_streams', '-of', 'json', file])).streams;
const videoHash = file => run(ffmpegPath, ['-v', 'error', '-i', file, '-map', '0:v:0', '-c:v', 'copy', '-f', 'hash', '-hash', 'sha256', '-']);

async function withTempDir(t, fn) {
  try { await fs.access(ffmpegPath); await fs.access(ffprobePath); } catch { t.skip('bundled FFmpeg not available'); return; }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ffinflow-convert-'));
  try { await fn(dir); } finally { await fs.rm(dir, { recursive: true, force: true }); }
}
const leftovers = async dir => (await fs.readdir(dir)).filter(name => name.endsWith('.part'));
const service = () => new ConvertService({ ffmpegPath, ffprobePath });

test('MKV with H.264/AAC + extra AC3 track and subtitles converts to MP4 by copying video', async t => withTempDir(t, async dir => {
  const source = path.join(dir, 'source.mkv');
  const srt = path.join(dir, 'subs.srt');
  await fs.writeFile(srt, '1\n00:00:00,000 --> 00:00:00,900\nHello\n');
  await run(ffmpegPath, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=96x64:rate=10', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-i', srt, '-t', '1',
    '-map', '0:v', '-map', '1:a', '-map', '1:a', '-map', '2:s', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '2', '-c:a:0', 'aac', '-c:a:1', 'ac3', '-c:s', 'srt', source]);
  const output = path.join(dir, 'out.mp4');
  const events = [];
  const result = await service().convert(source, output, 'mp4', {}, p => events.push(p));
  assert.equal(result.streamCopied, true);
  assert.equal(result.fellBack, false);
  const streams = await probe(output);
  assert.deepEqual(streams.map(x => x.codec_name), ['h264', 'aac', 'aac', 'mov_text']);
  assert.equal(await videoHash(output), await videoHash(source), 'video was copied, not re-encoded');
  assert.ok(events.length > 0, 'progress was reported');
  assert.deepEqual(await leftovers(dir), []);
}));

test('10-bit 4:4:4 odd-sized video becomes 8-bit 4:2:0 H.264 with even dimensions', async t => withTempDir(t, async dir => {
  const source = path.join(dir, 'source.mkv');
  await run(ffmpegPath, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=95x63:rate=10', '-t', '0.5', '-c:v', 'ffv1', '-pix_fmt', 'yuv444p10le', source]);
  const output = path.join(dir, 'out.mp4');
  await service().convert(source, output, 'mp4', {});
  const [video] = await probe(output);
  assert.equal(video.codec_name, 'h264');
  assert.equal(video.pix_fmt, 'yuv420p');
  assert.deepEqual([video.width, video.height], [96, 64]);
}));

test('resolution caps the short side for landscape and portrait without upscaling', async t => withTempDir(t, async dir => {
  for (const [size, expected] of [['1280x720', [854, 480]], ['720x1280', [480, 854]], ['320x180', [320, 180]]]) {
    const source = path.join(dir, `src-${size}.mp4`);
    await run(ffmpegPath, ['-v', 'error', '-f', 'lavfi', '-i', `testsrc=size=${size}:rate=5`, '-t', '0.2', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-threads', '2', source]);
    const output = path.join(dir, `out-${size}.mp4`);
    await service().convert(source, output, 'mp4', { resolution: '480', speed: 'fast' });
    const [video] = await probe(output);
    assert.deepEqual([video.width, video.height], expected, size);
  }
}));

test('audio conversion applies mono, sample rate and keeps one track', async t => withTempDir(t, async dir => {
  const source = path.join(dir, 'source.flac');
  await run(ffmpegPath, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-ac', '2', '-t', '0.5', source]);
  const output = path.join(dir, 'out.mp3');
  await service().convert(source, output, 'mp3', { channels: 'mono', sampleRate: '44100', audioBitrate: '128k' });
  const streams = await probe(output);
  assert.equal(streams.length, 1);
  assert.equal(streams[0].codec_name, 'mp3');
  assert.equal(streams[0].channels, 1);
  assert.equal(streams[0].sample_rate, '44100');
}));

test('stopping removes the partial file and leaves an existing output untouched', async t => withTempDir(t, async dir => {
  const source = path.join(dir, 'source.mp4');
  await run(ffmpegPath, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=1280x720:rate=30', '-t', '60', '-c:v', 'mpeg4', '-q:v', '5', '-threads', '2', source]);
  const output = path.join(dir, 'existing.mp4');
  await fs.writeFile(output, 'keep me');
  const converter = service();
  let cancelled = false;
  const job = converter.convert(source, output, 'mp4', { quality: 'high', speed: 'slow' }, () => {
    if (!cancelled) { cancelled = true; converter.cancel(); }
  });
  await assert.rejects(job, ConversionCancelledError);
  assert.equal(await fs.readFile(output, 'utf8'), 'keep me');
  assert.deepEqual(await leftovers(dir), []);
  assert.equal(converter.busy, false, 'a new conversion can start');
}));

test('converting a file onto itself is refused', async t => withTempDir(t, async dir => {
  const source = path.join(dir, 'Source.mp3');
  await run(ffmpegPath, ['-v', 'error', '-f', 'lavfi', '-i', 'sine', '-t', '0.2', source]);
  await assert.rejects(service().convert(source, path.join(dir, process.platform === 'win32' ? 'SOURCE.MP3' : 'Source.mp3'), 'mp3', {}), /destroy the original/);
}));

test('a failed conversion leaves nothing behind', async t => withTempDir(t, async dir => {
  const source = path.join(dir, 'broken.mp4');
  await fs.writeFile(source, 'not really a video');
  await assert.rejects(service().convert(source, path.join(dir, 'out.mp4'), 'mp4', {}));
  assert.deepEqual((await fs.readdir(dir)).sort(), ['broken.mp4']);
}));

test('usesStreamCopy reflects the plan', () => {
  assert.equal(usesStreamCopy(createConvertPlan('mp4', { streams: [v('h264'), a('aac')] })), true);
  assert.equal(usesStreamCopy(createConvertPlan('mp4', { streams: [v('mpeg4'), a('mp3')] })), false);
});

// --- "Keep original codecs" formats and the dialog summary ---

test('keep-original MP4 copies modern codecs the standard MP4 format would re-encode', () => {
  const streams = [v('hevc', 0, 'yuv420p10le'), a('opus', 1), a('vorbis', 2)];
  assert.deepEqual(createConvertPlan('mp4', { streams }).video.map(t => [t.codec, t.reason]), [['libx264', 'codec']]);
  const plan = createConvertPlan('mp4-copy', { streams });
  assert.deepEqual(plan.video.map(t => t.codec), ['copy']);
  assert.deepEqual(plan.audio.map(t => [t.codec, t.reason]), [['copy', undefined], ['aac', 'codec']], 'Vorbis cannot go in MP4');
  const args = buildConvertArgs('in.mkv', 'out.part', plan);
  assert.equal(after(args, '-tag:v:0'), 'hvc1', 'copied HEVC is tagged for Apple/Windows players');
});

test('keep-original MKV copies anything and ignores the Fast copy checkbox', () => {
  const plan = createConvertPlan('mkv-copy', { streams: [v('vc1'), a('dts'), a('truehd', 2)] }, { streamCopy: false });
  assert.equal(usesStreamCopy(plan), true);
  assert.ok([...plan.video, ...plan.audio].every(t => t.codec === 'copy'));
  assert.ok(!buildConvertArgs('in', 'out', plan).includes('-tag:v:0'));
});

test('keep-original formats still re-encode what the user asks to change', () => {
  const plan = createConvertPlan('mkv-copy', { streams: [v('hevc'), a('eac3')] }, { resolution: '720', volumeDb: 3 });
  assert.deepEqual([plan.video[0].reason, plan.audio[0].reason], ['resolution', 'audio-settings']);
});

test('the fallback plan re-encodes everything, even for keep-original formats', () => {
  const plan = createConvertPlan('mkv-copy', { streams: [v('hevc'), a('eac3')] }, {}, { forceEncode: true });
  assert.deepEqual([plan.video[0].codec, plan.audio[0].codec], ['libx264', 'aac']);
  assert.equal(usesStreamCopy(plan), false);
});

test('summary explains what is copied, what is re-encoded, and why', () => {
  const hevc = describeConvertPlan(createConvertPlan('mp4', { streams: [v('hevc'), a('aac')] }));
  assert.equal(hevc.speed, 'partial');
  assert.deepEqual(hevc.tracks[0], { kind: 'Video', from: 'HEVC (H.265)', copied: false, to: 'H.264', reason: 'this format always produces H.264' });
  assert.deepEqual(hevc.tracks[1], { kind: 'Audio', from: 'AAC', copied: true });
  assert.match(hevc.hint, /keep original codecs/);

  const remux = describeConvertPlan(createConvertPlan('mp4-copy', { streams: [v('hevc'), a('aac')] }));
  assert.equal(remux.speed, 'copy');
  assert.equal(remux.hint, undefined);

  const off = describeConvertPlan(createConvertPlan('mp4', { streams: [v('h264'), a('aac')] }, { streamCopy: false }));
  assert.equal(off.speed, 'encode');
  assert.equal(off.tracks[0].reason, 'Fast copy is turned off');
  assert.equal(off.hint, undefined, 'no format hint when the user turned copy off');

  assert.match(describeConvertPlan(createConvertPlan('mp4', { streams: [v('h264', 0, 'yuv420p10le')] })).tracks[0].reason, /10-bit/);
  assert.equal(describeConvertPlan(createConvertPlan('mp4-copy', { streams: [v('h264'), a('vorbis')] })).tracks[1].reason, "Vorbis can't be stored in MP4");
});

test('VP9/Opus WebM and 10-bit HEVC are copied by "MP4 – keep original codecs"', async t => withTempDir(t, async dir => {
  const webm = path.join(dir, 'clip.webm');
  await run(ffmpegPath, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=10', '-f', 'lavfi', '-i', 'sine=sample_rate=48000', '-t', '0.5',
    '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-c:a', 'libopus', webm]);
  const hevc = path.join(dir, 'clip.mkv');
  await run(ffmpegPath, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=10', '-t', '0.5', '-c:v', 'libx265', '-pix_fmt', 'yuv420p10le',
    '-x265-params', 'pools=1:frame-threads=1:log-level=error', hevc]);
  const converter = service();
  assert.equal((await converter.preview(webm, 'mp4-copy', {})).speed, 'copy');
  assert.equal((await converter.preview(webm, 'mp4', {})).speed, 'encode');
  for (const [source, codec] of [[webm, 'vp9'], [hevc, 'hevc']]) {
    const output = path.join(dir, path.basename(source) + '.mp4');
    const result = await converter.convert(source, output, 'mp4-copy', {});
    assert.equal(result.fellBack, false);
    const [video] = await probe(output);
    assert.equal(video.codec_name, codec);
    assert.equal(await videoHash(output), await videoHash(source), codec + ' copied bit-for-bit');
    if (codec === 'hevc') assert.equal(video.codec_tag_string, 'hvc1');
  }
}));
