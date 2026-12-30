const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ffinflow-downloader-'));
let saves = 0;
class FakeStore {
  constructor({ defaults }) { this.data = structuredClone(defaults); }
  get(key, fallback) { return this.data[key] ?? fallback; }
  set(key, value) { saves++; Object.assign(this.data, typeof key === 'string' ? { [key]: value } : key); }
}
const load = Module._load;
Module._load = (name, ...rest) => {
  if (name === 'electron') return { app: { getPath: () => dir }, shell: { beep() {} }, Notification: { isSupported: () => false } };
  if (name === 'electron-store') return FakeStore;
  return load(name, ...rest);
};
const { buildFormatArguments } = require('../out/downloader/format');
const { DownloaderStore } = require('../out/downloader/store');
const { DownloadEngine, recoverFinalOutputPath } = require('../out/downloader/engine');
const { parsePostProcessing } = require('../out/downloader/progress');
Module._load = load;

const options = { kind: 'video', quality: '1080', videoContainer: 'mp4', audioContainer: 'mp3', audioQuality: 'best', outputDirectory: dir };
const ffmpegDir = path.resolve('ffmpeg-binaries');
const ffmpegPath = path.join(ffmpegDir, 'ffmpeg.exe');
const ytDlpPath = path.resolve('ytdlp-binaries/yt-dlp.exe');

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('MP4 downloads are remuxed; only the H.264 choice re-encodes', () => {
  const mp4 = buildFormatArguments(options);
  assert.equal(mp4[mp4.indexOf('--remux-video') + 1], 'mp4');
  assert.ok(!mp4.includes('--recode-video') && !mp4.join(' ').includes('libx264'));
  const h264 = buildFormatArguments({ ...options, videoContainer: 'mp4-h264' });
  assert.equal(h264[h264.indexOf('--recode-video') + 1], 'mp4');
  assert.ok(h264.join(' ').includes('libx264') && !h264.includes('--remux-video'));
  assert.ok(!buildFormatArguments({ ...options, videoContainer: 'auto' }).some(a => /recode|remux|merge/.test(a)));
});

test('settings keep a pause of 0, drop unknown or mistyped values, and stay within limits', () => {
  const store = new DownloaderStore();
  assert.equal(store.updateSettings({ playlistPacing: 0 }).playlistPacing, 0);
  const settings = store.updateSettings({ maxConcurrent: 99, retryLimit: 'many', surprise: true, outputDirectory: '' });
  assert.equal(settings.maxConcurrent, 4);
  assert.equal(settings.retryLimit, 3);
  assert.ok(!('surprise' in settings));
  assert.ok(settings.outputDirectory);
});

test('progress stays in memory; state changes and flush reach the disk', () => {
  const store = new DownloaderStore();
  store.createJob({ id: 'a', sourceUrl: 'x', title: 'x', state: 'downloading', options });
  store.flush();
  const before = saves;
  for (let percent = 0; percent < 100; percent++) store.updateJob('a', { progress: { percent, phase: 'Downloading' } });
  assert.equal(saves, before);
  store.updateJob('a', { state: 'completed' });
  assert.equal(saves, before + 1);
  assert.equal(store.getJob('a').progress.percent, 99);
});

test('a lost output path is only recovered through the media id', () => {
  const file = path.join(dir, 'Clip [abcdef12345].mp4');
  fs.writeFileSync(file, 'x');
  fs.writeFileSync(path.join(dir, 'Someone else.mp4'), 'x');
  assert.equal(recoverFinalOutputPath('Z:\\gone [abcdef12345].mp4', dir, 'https://example.com/v', 0), file);
  assert.equal(recoverFinalOutputPath(undefined, dir, 'https://example.com/v', 0), undefined);
  assert.equal(recoverFinalOutputPath('Z:\\gone [abcdef12345].mp4', path.join(dir, 'missing'), 'https://example.com/v', 0), undefined);
});

test('post-processing steps are named', () => {
  assert.equal(parsePostProcessing('__FFINFLOW_STEP__|started|Merger'), 'Joining video and audio');
  assert.equal(parsePostProcessing('__FFINFLOW_STEP__|finished|Merger'), undefined);
});

test('yt-dlp downloads: remux keeps the codec, H.264 re-encodes, cancel stops', { skip: !fs.existsSync(ytDlpPath) || process.platform !== 'win32' }, async t => {
  const media = path.join(dir, 'vp9.mkv');
  execFileSync(ffmpegPath, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=10', '-f', 'lavfi', '-i', 'sine', '-t', '1', '-c:v', 'libvpx-vp9', '-c:a', 'libopus', media], { windowsHide: true });
  const bytes = fs.readFileSync(media);
  const server = http.createServer((request, response) => {
    if (!request.url.startsWith('/slow')) { response.writeHead(200, { 'Content-Type': 'video/x-matroska', 'Content-Length': bytes.length }); response.end(request.method === 'HEAD' ? undefined : bytes); return; }
    response.writeHead(200, { 'Content-Type': 'video/x-matroska', 'Content-Length': 50_000_000 });
    response.write(bytes); // and never finishes
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;

  const store = new DownloaderStore();
  const waiters = new Map();
  const phases = [];
  const engine = new DownloadEngine(store, { ytDlpPath, ffmpegDir, ffprobePath: path.join(ffmpegDir, 'ffprobe.exe') }, job => {
    phases.push(job.progress.phase);
    waiters.get(job.id)?.(job);
  });
  const until = (id, states) => new Promise(resolve => {
    const check = job => { if (states.includes(job.state)) { waiters.delete(id); resolve(job); } };
    waiters.set(id, check);
    check(store.getJob(id));
  });
  const start = (name, videoContainer) => engine.enqueue({ analysis: { url: `${base}/${name}.mkv`, id: name, title: name, isPlaylist: false, entries: [], formats: [] }, selectedEntryIds: [], options: { ...options, quality: 'best', videoContainer } })[0].id;
  const codec = file => execFileSync(path.join(ffmpegDir, 'ffprobe.exe'), ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', file], { encoding: 'utf8', windowsHide: true }).trim();

  const copied = await until(start('copied', 'mp4'), ['completed', 'blocked']);
  assert.equal(copied.errorMessage, undefined);
  assert.match(copied.outputPath, /\.mp4$/);
  assert.equal(codec(copied.outputPath), 'vp9');
  const encoded = await until(start('encoded', 'mp4-h264'), ['completed', 'blocked']);
  assert.equal(encoded.errorMessage, undefined);
  assert.equal(codec(encoded.outputPath), 'h264');
  assert.ok(phases.includes('Changing container') && phases.includes('Re-encoding video'));
  assert.equal(store.getJob(encoded.id).attempts, 1);

  const slow = start('slow', 'mp4');
  await until(slow, ['downloading']);
  await new Promise(resolve => setTimeout(resolve, 3000));
  await engine.cancel(slow);
  assert.equal((await until(slow, ['cancelled', 'blocked', 'completed'])).state, 'cancelled');
  assert.equal(engine.hasActiveJobs(), false);
  store.flush();
});
