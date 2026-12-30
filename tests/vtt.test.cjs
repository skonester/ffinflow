const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normalizeVtt, shiftVtt } = require('../out/media/vtt');

const original = 'WEBVTT\n\n1\n00:01.000 --> 00:02.500 align:start line:90%\nHello --> there\n\n01:00:00.000 --> 01:00:01.000\nBye\n';

test('a delay moves every cue and keeps its settings and text', () => {
  const shifted = shiftVtt(original, 1.5);
  assert.match(shifted, /00:00:02\.500 --> 00:00:04\.000 align:start line:90%\nHello --> there/);
  assert.match(shifted, /01:00:01\.500 --> 01:00:02\.500/);
});

test('changing the delay back and forth from the original does not drift, and cues never go negative', () => {
  assert.equal(shiftVtt(original, 0), original);
  assert.match(shiftVtt(original, -5), /00:00:00\.000 --> 00:00:00\.000 align:start/);
  assert.match(shiftVtt(original, 0.1), /00:00:01\.100 --> 00:00:02\.600/);
});

test('files are given the header and line ends browsers need', () => {
  assert.equal(normalizeVtt('\uFEFFWEBVTT\r\n\r\nx'), 'WEBVTT\n\nx');
  assert.equal(normalizeVtt('00:01.000 --> 00:02.000\nx'), 'WEBVTT\n\n00:01.000 --> 00:02.000\nx');
});
