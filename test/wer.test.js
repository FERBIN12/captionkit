import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeText, wordErrors } from '../lib/wer.js';

test('normalizeText lowercases and strips punctuation, keeps apostrophes', () => {
  assert.equal(normalizeText("Hello, World!  It's Mr. Smith's’ well-known"), "hello world it's mr smith's well known");
  assert.equal(normalizeText("'quoted'"), 'quoted');
});

test('identical text has zero WER regardless of case and punctuation', () => {
  assert.equal(wordErrors('MISTER QUILTER IS THE APOSTLE', 'Mister Quilter is the apostle.').wer, 0);
});

test('counts substitutions, deletions, insertions', () => {
  const r = wordErrors('the cat sat on the mat', 'the bat sat on mat today');
  assert.equal(r.errors, 3);
  assert.equal(r.wer, 3 / 6);
  assert.deepEqual([wordErrors('a b c', 'a x c').substitutions, wordErrors('a b c', 'a c').deletions, wordErrors('a b', 'a b c').insertions], [1, 1, 1]);
});

test('numbers are not spelled out, so digits count as errors', () => {
  assert.equal(wordErrors('in nineteen twenty', 'in 1920').errors, 2);
});

test('empty reference and hypothesis edge cases', () => {
  assert.equal(wordErrors('', '').wer, 0);
  assert.equal(wordErrors('', 'hello').wer, 1);
  assert.equal(wordErrors('hello there', '').wer, 1);
});
