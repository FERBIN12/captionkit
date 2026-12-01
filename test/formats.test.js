import test from 'node:test';
import assert from 'node:assert/strict';
import { formatTimestamp, parseTimestamp, parseVTT, parseSRT, parseCaptions, writeVTT, writeSRT } from '../lib/formats.js';

test('formatTimestamp pads and rounds', () => {
  assert.equal(formatTimestamp(0), '00:00:00.000');
  assert.equal(formatTimestamp(3661.5), '01:01:01.500');
  assert.equal(formatTimestamp(59.9996), '00:01:00.000');
  assert.equal(formatTimestamp(1.25, ','), '00:00:01,250');
});

test('formatTimestamp clamps bad input to zero', () => {
  assert.equal(formatTimestamp(-3), '00:00:00.000');
  assert.equal(formatTimestamp(NaN), '00:00:00.000');
});

test('parseTimestamp handles vtt, srt, short form, and rejects junk', () => {
  assert.equal(parseTimestamp('00:00:01.500'), 1.5);
  assert.equal(parseTimestamp('00:01:02,003'), 62.003);
  assert.equal(parseTimestamp('01:02.5'), 62.5);
  assert.equal(parseTimestamp('10:00:00.000'), 36000);
  assert.ok(Number.isNaN(parseTimestamp('1:2:3:4')));
  assert.ok(Number.isNaN(parseTimestamp('00:61:00.000')));
  assert.ok(Number.isNaN(parseTimestamp('abc')));
});

test('parseVTT reads cues, multi-line text, cue ids, settings, NOTE blocks', () => {
  const src = 'WEBVTT - lecture\n\nNOTE made by hand\n\nintro\n00:00:01.000 --> 00:00:03.000 align:start\nHello class,\nwelcome back.\n\n00:03.500 --> 00:05.000\nToday: vectors';
  const { cues, errors } = parseVTT(src);
  assert.deepEqual(errors, []);
  assert.equal(cues.length, 2);
  assert.deepEqual(cues[0], { start: 1, end: 3, text: 'Hello class,\nwelcome back.' });
  assert.equal(cues[1].start, 3.5);
});

test('parseVTT requires the WEBVTT header', () => {
  const { cues, errors } = parseVTT('00:00:01.000 --> 00:00:02.000\nhi');
  assert.equal(cues.length, 0);
  assert.match(errors[0], /WEBVTT/);
});

test('parseVTT handles CRLF and BOM', () => {
  const { cues } = parseVTT('﻿WEBVTT\r\n\r\n00:00:00.000 --> 00:00:01.000\r\nA\r\n');
  assert.deepEqual(cues, [{ start: 0, end: 1, text: 'A' }]);
});

test('parseSRT reads numbered cues and reports bad blocks', () => {
  const src = '1\n00:00:01,000 --> 00:00:02,500\nFirst\n\n2\n00:00:03,000 --> 00:0X:04,000\nBad\n\n3\njust text';
  const { cues, errors } = parseSRT(src);
  assert.equal(cues.length, 1);
  assert.deepEqual(cues[0], { start: 1, end: 2.5, text: 'First' });
  assert.equal(errors.length, 2);
});

test('parseCaptions detects format by content', () => {
  assert.equal(parseCaptions('WEBVTT\n\n00:00.000 --> 00:01.000\nx').format, 'vtt');
  assert.equal(parseCaptions('1\n00:00:00,000 --> 00:00:01,000\nx').format, 'srt');
});

test('writeVTT/parseVTT and writeSRT/parseSRT round-trip', () => {
  const cues = [
    { start: 0.5, end: 2.25, text: 'Line one\nline two' },
    { start: 3, end: 4.001, text: 'Second cue' },
  ];
  assert.deepEqual(parseVTT(writeVTT(cues)).cues, cues);
  assert.deepEqual(parseSRT(writeSRT(cues)).cues, cues);
  assert.match(writeSRT(cues), /^1\n00:00:00,500 --> 00:00:02,250\n/);
});

test('writers strip blank lines inside text and escape arrows in VTT', () => {
  const vtt = writeVTT([{ start: 0, end: 1, text: 'a\n\n b --> c ' }]);
  assert.equal(vtt, 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\na\nb -> c\n');
  assert.equal(parseVTT(vtt).cues.length, 1);
});

test('empty cue list writes a valid empty file', () => {
  assert.equal(writeVTT([]), 'WEBVTT\n\n');
  assert.equal(writeSRT([]), '');
  assert.deepEqual(parseVTT('WEBVTT\n').cues, []);
});
