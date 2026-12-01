import test from 'node:test';
import assert from 'node:assert/strict';
import { checkCues, cueChars, PRESETS } from '../lib/quality.js';

const rules = (r, i = 0) => r.perCue[i].issues.map((x) => x.rule).sort();

test('a clean cue has no issues', () => {
  const r = checkCues([{ start: 0, end: 2, text: 'Hello everyone,\nwelcome to class.' }]);
  assert.deepEqual(rules(r), []);
  assert.equal(r.summary.complianceRate, 1);
});

test('cueChars ignores line breaks and tags', () => {
  assert.equal(cueChars('ab\ncd'), 5);
  assert.equal(cueChars('<i>hi</i>  there'), 8);
});

test('flags too many lines and long lines', () => {
  const r = checkCues([{ start: 0, end: 6, text: 'one\ntwo\nthree' }, { start: 6, end: 9, text: 'x'.repeat(43) }]);
  assert.deepEqual(rules(r, 0), ['lines']);
  assert.ok(rules(r, 1).includes('lineLength'));
});

test('line length limit follows the preset', () => {
  const cue = [{ start: 0, end: 3, text: 'x'.repeat(35) }];
  assert.deepEqual(rules(checkCues(cue, PRESETS.standard)), []);
  assert.deepEqual(rules(checkCues(cue, PRESETS.dcmp)), ['lineLength']);
});

test('flags durations outside 5/6 s .. 7 s, exact limits pass', () => {
  const r = checkCues([
    { start: 0, end: 0.5, text: 'Hi' },
    { start: 1, end: 9, text: 'slow' },
    { start: 10, end: 10 + 5 / 6, text: 'ok' },
    { start: 11, end: 18, text: 'ok' },
  ]);
  assert.deepEqual(rules(r, 0), ['minDuration']);
  assert.deepEqual(rules(r, 1), ['maxDuration']);
  assert.deepEqual(rules(r, 2), []);
  assert.deepEqual(rules(r, 3), []);
});

test('flags reading speed over the cps cap, exactly 20 cps passes', () => {
  const r = checkCues([{ start: 0, end: 1, text: 'x'.repeat(21) }, { start: 2, end: 3, text: 'y'.repeat(20) }]);
  assert.deepEqual(rules(r, 0), ['readingSpeed']);
  assert.deepEqual(rules(r, 1), []);
  assert.deepEqual(rules(checkCues([{ start: 2, end: 3, text: 'y'.repeat(18) }], PRESETS.kids)), ['readingSpeed']);
});

test('flags overlap, reversed timing, and empty text', () => {
  const r = checkCues([
    { start: 0, end: 2, text: 'first' },
    { start: 1.5, end: 3, text: 'second' },
    { start: 5, end: 4, text: 'backwards' },
    { start: 6, end: 7, text: '  ' },
  ]);
  assert.deepEqual(rules(r, 1), ['overlap']);
  assert.ok(rules(r, 2).includes('timing'));
  assert.ok(rules(r, 3).includes('empty'));
});

test('weak line break is a warning and does not break compliance', () => {
  const r = checkCues([{ start: 0, end: 3, text: 'We will look at the\nderivative today' }]);
  assert.deepEqual(rules(r), ['weakBreak']);
  assert.equal(r.perCue[0].issues[0].severity, 'warning');
  assert.equal(r.summary.compliant, 1);
});

test('summary counts each rule once per cue', () => {
  const r = checkCues([{ start: 0, end: 1, text: 'a'.repeat(50) + '\n' + 'b'.repeat(50) }]);
  assert.equal(r.summary.byRule.lineLength, 1);
  assert.equal(r.summary.compliant, 0);
  assert.equal(r.summary.complianceRate, 0);
});

test('empty cue list is trivially compliant', () => {
  const r = checkCues([]);
  assert.equal(r.summary.total, 0);
  assert.equal(r.summary.complianceRate, 1);
});
