import test from 'node:test';
import assert from 'node:assert/strict';
import { segment, wrapLines, normalizeWords, chunksToWords, fixedWindowCues, fixedWordCues } from '../lib/segmenter.js';
import { checkCues, PRESETS } from '../lib/quality.js';

// Builds evenly timed words: `rate` words per second, optional pauses after given indices.
function timed(text, { rate = 2.5, pauses = {} } = {}) {
  let t = 0;
  return text.split(' ').map((w, i) => {
    const word = { text: w, start: t, end: t + 0.8 / rate };
    t += 1 / rate + (pauses[i] || 0);
    return word;
  });
}

const LECTURE = 'Okay, so today we are going to talk about derivatives. A derivative tells you how fast something is changing at a single instant, and that idea shows up everywhere, from physics to economics. Let us start with a simple example: the position of a car on a straight road over time.';

test('segment output passes every error rule on normal-paced speech', () => {
  for (const preset of Object.values(PRESETS)) {
    const cues = segment(timed(LECTURE), preset);
    const r = checkCues(cues, preset);
    assert.equal(r.summary.complianceRate, 1, JSON.stringify(r.perCue.filter((c) => c.issues.length)));
  }
});

test('segment keeps every word, in order', () => {
  const cues = segment(timed(LECTURE));
  assert.equal(cues.map((c) => c.text.replace(/\n/g, ' ')).join(' '), LECTURE);
});

test('segment never produces more than 2 lines or long lines', () => {
  const cues = segment(timed(LECTURE), PRESETS.dcmp);
  for (const c of cues) {
    const lines = c.text.split('\n');
    assert.ok(lines.length <= 2);
    assert.ok(lines.every((l) => l.length <= 32), c.text);
  }
});

test('segment breaks at sentence ends', () => {
  const cues = segment(timed('This is the first sentence. This is the second one.'));
  assert.equal(cues.length, 2);
  assert.equal(cues[0].text, 'This is the first sentence.');
});

test('segment breaks at a long pause even mid-sentence', () => {
  const words = timed('so the answer is um forty two', { pauses: { 3: 1.5 } });
  const cues = segment(words);
  assert.equal(cues.length, 2);
  assert.equal(cues[0].text, 'so the answer is');
});

test('segment prefers a clause break over a mid-phrase break when a cue fills up', () => {
  const words = timed('When the function is continuous and smooth, the derivative exists at every point on the interval we chose');
  const cues = segment(words);
  assert.ok(cues[0].text.replace(/\n/g, ' ').endsWith('smooth,'), cues[0].text);
});

test('cues are non-overlapping and strictly ordered', () => {
  const cues = segment(timed(LECTURE, { rate: 4 }));
  for (let i = 1; i < cues.length; i++) assert.ok(cues[i].start >= cues[i - 1].end - 1e-9);
  for (const c of cues) assert.ok(c.end > c.start);
});

test('short isolated word gets at least the minimum duration', () => {
  const cues = segment([{ text: 'Yes.', start: 1, end: 1.2 }]);
  assert.ok(cues[0].end - cues[0].start >= 5 / 6 - 0.0015);
});

test('reading speed is fixed by extending into silence', () => {
  const words = [
    { text: 'Electroencephalography', start: 0, end: 0.4 },
    { text: 'measurements.', start: 0.4, end: 0.8 },
    { text: 'Next.', start: 5, end: 5.5 },
  ];
  const cues = segment(words);
  const r = checkCues(cues);
  assert.equal(r.perCue[0].issues.length, 0, JSON.stringify(r.perCue[0]));
});

test('very fast speech with no room is reported, not hidden', () => {
  const words = timed(LECTURE, { rate: 7 });
  const r = checkCues(segment(words));
  assert.ok(r.summary.byRule.readingSpeed > 0);
});

test('a single word longer than a line is kept, and flagged by quality', () => {
  const long = 'Pneumonoultramicroscopicsilicovolcanoconiosis-like';
  const cues = segment([{ text: long, start: 0, end: 2 }]);
  assert.equal(cues[0].text, long);
  assert.ok(checkCues(cues).perCue[0].issues.some((i) => i.rule === 'lineLength'));
});

test('empty and junk input', () => {
  assert.deepEqual(segment([]), []);
  assert.deepEqual(segment(null), []);
  assert.deepEqual(segment([{ text: '  ', start: 0, end: 1 }]), []);
});

test('normalizeWords repairs missing and reversed timestamps', () => {
  const w = normalizeWords([
    { text: ' a', start: 1, end: null },
    { text: 'b', start: 0.5, end: 0.2 },
    { text: 'c', start: 3, end: 3.5 },
  ]);
  assert.equal(w.length, 3);
  for (const x of w) assert.ok(Number.isFinite(x.start) && x.end > x.start);
  assert.ok(w[1].start >= w[0].start);
  assert.equal(w[0].text, 'a');
});

test('wrapLines keeps one line when it fits, balances two lines otherwise', () => {
  assert.deepEqual(wrapLines(['Hello', 'class.']), ['Hello class.']);
  const lines = wrapLines('A derivative tells you how fast something is changing'.split(' '));
  assert.equal(lines.length, 2);
  assert.ok(Math.abs(lines[0].length - lines[1].length) <= 12);
});

test('wrapLines avoids ending line one on a weak word', () => {
  const lines = wrapLines('We will now look at the second example on the board'.split(' '), PRESETS.dcmp);
  assert.ok(!/ (the|at|on|a)$/.test(lines[0]), lines[0]);
});

test('chunksToWords spreads chunk time over words', () => {
  const w = chunksToWords([{ text: ' Hello there class', timestamp: [2, 5] }, { text: 'x', timestamp: [null, null] }]);
  assert.equal(w.length, 3);
  assert.equal(w[0].start, 2);
  assert.ok(Math.abs(w[2].end - 5) < 1e-9);
});

test('chunksToWords handles a missing end time', () => {
  const w = chunksToWords([{ text: 'one two', timestamp: [10, null] }]);
  assert.ok(w[1].end > 10);
});

test('baselines: fixed windows and fixed word counts', () => {
  const words = timed(LECTURE);
  const win = fixedWindowCues(words, 5);
  assert.ok(win.every((c) => !c.text.includes('\n')));
  assert.equal(win.map((c) => c.text).join(' '), LECTURE);
  const fw = fixedWordCues(words, 10);
  assert.equal(fw[0].text.split(' ').length, 10);
  assert.ok(checkCues(win).summary.complianceRate < checkCues(segment(words)).summary.complianceRate);
});

test('a stretched last word is capped, so the cue does not run past the speech', () => {
  const words = [{ text: 'Finish', start: 8, end: 8.4 }, { text: 'factor.', start: 8.84, end: 17.88 }];
  const cues = segment(words, { mediaDuration: 9.24 });
  assert.ok(cues.at(-1).end <= 9.24 + 1e-9, JSON.stringify(cues));
  assert.deepEqual(checkCues(cues).perCue[0].issues.filter((i) => i.rule === 'maxDuration'), []);
});

test('words that share a start time never produce a zero-length cue', () => {
  const words = [
    { text: 'one', start: 1, end: 1.3 }, { text: 'two.', start: 1.3, end: 1.3 },
    { text: 'Three', start: 1.3, end: 1.3 }, { text: 'four.', start: 1.3, end: 1.6 },
  ];
  const cues = segment(words, { minSentenceChars: 1 });
  for (const c of cues) assert.ok(c.end > c.start, JSON.stringify(cues));
  assert.equal(checkCues(cues).summary.byRule.timing, 0);
  assert.equal(checkCues(cues).summary.byRule.overlap, 0);
});

test('cues are clamped to the media duration', () => {
  const cues = segment([{ text: 'Bye.', start: 4.9, end: 6 }], { mediaDuration: 5 });
  assert.ok(cues[0].end <= 5 + 1e-9 && cues[0].start < cues[0].end, JSON.stringify(cues));
});

test('continuation tokens are glued to the previous word', () => {
  const words = [
    { text: ' sweat', start: 0, end: 0.3 }, { text: '-covered', start: 0.3, end: 0.7 },
    { text: ' Brion', start: 0.7, end: 1 }, { text: "'s", start: 1, end: 1.1 }, { text: ' body.', start: 1.1, end: 1.5 },
  ];
  assert.equal(segment(words)[0].text, "sweat-covered Brion's body.");
  // a hyphen token WITH a leading space is a separate word (a spoken dash), left alone
  assert.equal(normalizeWords([{ text: ' a', start: 0, end: 1 }, { text: ' -', start: 1, end: 2 }]).length, 2);
});
