const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { SubtitleService } = require('../out/media/subtitle-service');
const { ThumbnailService } = require('../out/media/thumbnail-service');
const { MediaProbeService } = require('../out/media/probe-service');
const { ConvertService, parseProgressBlock } = require('../out/media/convert-service');
const { nextEpisode } = require('../out/media/release-name');

const ffmpegPath = process.env.FFINFLOW_FFMPEG || path.resolve('ffmpeg-binaries/ffmpeg.exe');
const ffprobePath = process.env.FFINFLOW_FFPROBE || path.resolve('ffmpeg-binaries/ffprobe.exe');

test('subtitles, thumbnails and conversion work on a real file', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ffinflow-media-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const srt = path.join(dir, 'a.srt');
  await fs.writeFile(srt, '1\n00:00:00,100 --> 00:00:00,900\nCafé\n');
  const chapters = path.join(dir, 'chapters.txt');
  await fs.writeFile(chapters, ';FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=500\ntitle=One\n');
  const movie = path.join(dir, 'movie.mkv');
  execFileSync(ffmpegPath, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=10', '-f', 'lavfi', '-i', 'sine', '-i', srt, '-i', chapters, '-map', '0', '-map', '1', '-map', '2', '-map_chapters', '3', '-t', '1', '-c:v', 'libx264', '-threads', '2', '-c:a', 'aac', '-c:s', 'srt', movie], { windowsHide: true });

  const subtitles = new SubtitleService(ffmpegPath);
  assert.match(await subtitles.extract(movie, 2), /^WEBVTT[\s\S]*00:00\.100 --> 00:00\.900\nCafé/);
  await assert.rejects(subtitles.extract(movie, '2;x'), /Invalid subtitle track/);
  const ass = path.join(dir, 'latin.ass');
  await fs.writeFile(ass, Buffer.from('[Script Info]\nScriptType: v4.00+\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,Café\n', 'latin1'));
  assert.match(await subtitles.convertFile(ass), /Café/);

  const thumbnails = new ThumbnailService(ffmpegPath);
  assert.match(await thumbnails.capture(movie, 0), /^data:image\/jpeg;base64,\/9j\//);
  assert.equal(await thumbnails.capture(movie, NaN), null);
  assert.equal(await thumbnails.capture(srt, 0), null);

  const probes = new MediaProbeService(ffprobePath);
  const service = new ConvertService({ ffmpegPath, ffprobePath, probes });
  const output = path.join(dir, 'out.mp4');
  const result = await service.convert(movie, output, 'mp4', {});
  assert.equal(result.streamCopied, true);
  assert.deepEqual(result.warnings, []);
  assert.ok((await probes.probe(output)).streams.some(s => s.codec_type === 'video'));
});

test('progress survives the N/A values FFmpeg writes before the first timestamp', () => {
  const early = parseProgressBlock(new Map([['out_time_us', 'N/A'], ['out_time_ms', 'N/A'], ['out_time', 'N/A'], ['speed', 'N/A']]), 100, 1);
  assert.equal(early.percent, 0);
  assert.equal(early.processedSeconds, 0);
  assert.equal(parseProgressBlock(new Map([['out_time_us', 'N/A'], ['out_time', '00:00:50.00']]), 100, 1).percent, 50);
});

test('the next episode is found by number, across seasons, and never among prepared copies', () => {
  const files = ['Show.S01E10.mkv', 'Show.S01E02_FIXED.mp4', 'Show.S01E02.1080p.mkv', 'Other.S01E02.mkv', 'Show.S02E01.mkv', 'Show.S01E01.mkv'];
  assert.equal(nextEpisode('/tv/Show.S01E01.mkv', files), 'Show.S01E02.1080p.mkv');
  assert.equal(nextEpisode('/tv/Show.S01E10.mkv', files), 'Show.S02E01.mkv');
  assert.equal(nextEpisode('/tv/Show.S02E01.mkv', files), null);
  assert.equal(nextEpisode('/tv/Some Movie (2020).mkv', files), null);
});
