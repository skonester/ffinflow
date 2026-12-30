const { test } = require('node:test');
const assert = require('node:assert/strict');
const { describeMediaInfo, formatSize } = require('../out/media/media-info');

const row = (report, section, label) => report.sections.find(s => s.title === section)?.rows.find(r => r[0] === label)?.[1];

test('describes codec, color, HDR and encoder, and does not believe a bitrate above the whole file', () => {
  const report = describeMediaInfo([
    { '@type': 'General', Format: 'Matroska', FileSize: '2873204391', Duration: 8278.484, OverallBitRate: 2776551 },
    { '@type': 'Video', Format: 'HEVC', Format_Profile: 'Main 10', Format_Level: '4', Width: 1920, Height: 1040, DisplayAspectRatio: 1.85, ScanType: 'Progressive', FrameRate: 23.976, BitDepth: 10, ColorSpace: 'YUV', ChromaSubsampling: '4:2:0', BitRate: 8203135, HDR_Format: 'SMPTE ST 2086', HDR_Format_Compatibility: 'HDR10', MaxCLL: '1000 cd/m2', colour_primaries: 'BT.2020', transfer_characteristics: 'PQ', matrix_coefficients: 'BT.2020 non-constant', Encoded_Library_Name: 'x265', Encoded_Library_Version: '3.5', Encoded_Library_Settings: 'crf=22.0' },
    { '@type': 'Audio', Format: 'E-AC-3', Channels: 6, ChannelLayout: 'L R C LFE Ls Rs', SamplingRate: 48000, BitRate: 384000, Language: 'en', Default: 'Yes' },
    { '@type': 'Text', Format: 'UTF-8', Language: 'fr', Forced: 'Yes' },
    { '@type': 'Menu', extra: { _00_10_00_000: 'en:Two', _00_00_00_000: 'en:' } },
  ]);
  assert.equal(row(report, 'Video', 'Codec'), 'HEVC  |  Main 10 @ L4');
  assert.equal(row(report, 'Video', 'Bitrate'), 'about 2.39 Mbps');
  assert.match(row(report, 'Video', 'HDR'), /ST 2086.*HDR10/);
  assert.match(row(report, 'Video', 'Mastering'), /MaxCLL 1000/);
  assert.equal(row(report, 'Video', 'Encoder'), 'x265 3.5');
  assert.equal(report.sections.find(s => s.title === 'Video').settings, 'crf=22.0');
  assert.equal(row(report, 'Audio', 'Channels'), '6 (5.1)  |  L R C LFE Ls Rs');
  assert.equal(row(report, 'Subtitles', '1'), 'French  |  UTF-8  |  forced');
  assert.deepEqual(report.chapters, [{ seconds: 0, title: 'Chapter 1' }, { seconds: 600, title: 'Two' }]);
});

test('missing fields give no rows, and the recording place is never shown', () => {
  const report = describeMediaInfo([{ '@type': 'General', Recorded_Location: '12.3N 45.6W', Encoded_Hardware_Name: 'Phone' }]);
  assert.deepEqual(report, { sections: [{ title: 'File', rows: [['Recorded', 'Phone']] }], chapters: [] });
  assert.equal(formatSize('2873204391'), '2.68 GB');
});
