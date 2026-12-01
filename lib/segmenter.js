// Caption segmenter: timed words in, guideline-shaped cues out. Pure JS, no DOM.
// Word: { text, start, end } in seconds. Cue: { start, end, text } with "\n" between lines.

import { PRESETS, WEAK_END_WORDS, cueChars } from './quality.js';

const SENTENCE_END = /[.?!]["')\]]*$/;
const CLAUSE_END = /[,;:]["')\]]*$/;

const bare = (w) => w.toLowerCase().replace(/[^a-z']/g, '');

// Cleans raw ASR words: trims, drops empties, repairs missing or reversed times,
// and keeps times monotonic so later math never sees NaN or negative durations.
export function normalizeWords(words, { maxWordSec = 1.5, mediaDuration = Infinity } = {}) {
  const out = [];
  let t = 0;
  for (const w of words || []) {
    const raw = String(w?.text ?? '');
    const text = raw.trim();
    if (!text) continue;
    // Whisper word tokens carry a leading space when they start a new word. A token with no
    // leading space that starts with a hyphen, apostrophe or punctuation ("-covered", "'s", ",")
    // continues the previous word, so glue it on instead of printing "sweat -covered".
    const prevW = out[out.length - 1];
    if (prevW && !/^\s/.test(raw) && /^[-'\u2019.,!?;:%)\]]/.test(text)) {
      prevW.text += text;
      if (Number.isFinite(w.end)) prevW.end = Math.min(Math.max(prevW.end, w.end), prevW.start + maxWordSec * 2);
      continue;
    }
    let start = Number.isFinite(w.start) ? w.start : t;
    let end = Number.isFinite(w.end) ? w.end : start;
    start = Math.round(Math.max(start, t) * 1000) / 1000;
    end = Math.round(Math.max(end, start) * 1000) / 1000;
    if (start >= mediaDuration) start = Math.max(t, mediaDuration - 0.05);
    // Whisper sometimes stretches the last word of a window to the end of the window (seen in
    // our eval: a 9 s clip whose last word "lasted" 9 s). No real word lasts longer than maxWordSec.
    end = Math.min(end, start + maxWordSec, Math.max(mediaDuration, start + 0.05));
    out.push({ text, start, end });
    t = start;
  }
  // A word whose end is unknown (end === start) borrows time up to the next word, max 0.6 s.
  for (let i = 0; i < out.length; i++) {
    if (out[i].end <= out[i].start) {
      const next = out[i + 1]?.start ?? out[i].start + 0.4;
      out[i].end = Math.min(Math.max(next, out[i].start + 0.05), out[i].start + 0.6);
    }
  }
  return out;
}

// Turns chunk-level timestamps ({ text, timestamp: [start, end] }) into approximate word
// timings by spreading each chunk's duration over its words in proportion to their length.
export function chunksToWords(chunks) {
  const words = [];
  for (const c of chunks || []) {
    const [s, e0] = c.timestamp || [];
    if (!Number.isFinite(s)) continue;
    const parts = String(c.text || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) continue;
    const e = Number.isFinite(e0) && e0 > s ? e0 : s + 0.35 * parts.length;
    const total = parts.reduce((n, p) => n + p.length + 1, 0);
    let t = s;
    for (const p of parts) {
      const d = ((e - s) * (p.length + 1)) / total;
      words.push({ text: p, start: t, end: t + d });
      t += d;
    }
  }
  return words;
}

// Splits a list of word strings into at most maxLines lines. Prefers one line when it fits,
// otherwise the most balanced two-line split that does not end line 1 on a weak word.
export function wrapLines(tokens, o = PRESETS.standard) {
  const join = (a) => a.join(' ');
  if (!tokens.length) return [];
  const one = join(tokens);
  if (one.length <= o.maxCharsPerLine || o.maxLines < 2) {
    return one.length <= o.maxCharsPerLine ? [one] : greedyWrap(tokens, o.maxCharsPerLine);
  }
  if (o.maxLines === 2) {
    let best = null;
    for (let i = 1; i < tokens.length; i++) {
      const a = join(tokens.slice(0, i));
      const b = join(tokens.slice(i));
      if (a.length > o.maxCharsPerLine || b.length > o.maxCharsPerLine) continue;
      let score = Math.abs(a.length - b.length);
      if (WEAK_END_WORDS.has(bare(tokens[i - 1]))) score += 20;
      if (SENTENCE_END.test(tokens[i - 1])) score -= 14;
      else if (CLAUSE_END.test(tokens[i - 1])) score -= 10;
      if (!best || score < best.score) best = { score, lines: [a, b] };
    }
    if (best) return best.lines;
  }
  return greedyWrap(tokens, o.maxCharsPerLine);
}

function greedyWrap(tokens, max) {
  const lines = [];
  let cur = '';
  for (const t of tokens) {
    if (cur && (cur + ' ' + t).length > max) { lines.push(cur); cur = t; }
    else cur = cur ? cur + ' ' + t : t;
  }
  if (cur) lines.push(cur);
  return lines;
}

function fits(words, o) {
  const lines = wrapLines(words.map((w) => w.text), o);
  return lines.length <= o.maxLines && lines.every((l) => l.length <= o.maxCharsPerLine);
}

// Score for ending a cue after words[k - 1] (the next cue starts at words[k]).
function breakScore(words, k) {
  const prev = words[k - 1].text;
  let s = 0;
  if (SENTENCE_END.test(prev)) s += 6;
  else if (CLAUSE_END.test(prev)) s += 4;
  if (WEAK_END_WORDS.has(bare(prev))) s -= 4;
  s += Math.min(3, ((words[k].start - words[k - 1].end) / 0.3) * 1);
  s += (k / words.length) * 2.5; // prefer fuller cues, all else equal
  return s;
}

export function segment(rawWords, opts = {}) {
  const o = { ...PRESETS.standard, pauseGap: 0.9, minSentenceChars: 12, leadIn: 0.25, maxWordSec: 1.5, mediaDuration: Infinity, ...opts };
  const words = normalizeWords(rawWords, o);
  const groups = [];
  let cur = [];

  const flushWithBacktrack = (incoming) => {
    // cur is full; look for the best break point in its last two thirds and carry the tail over.
    let bestK = cur.length;
    let best = breakScore([...cur, incoming], cur.length);
    for (let k = Math.max(1, Math.ceil(cur.length / 3)); k < cur.length; k++) {
      const s = breakScore(cur, k);
      const tail = [...cur.slice(k), incoming];
      if (s > best + 1 && fits(tail, o) && tail[tail.length - 1].end - tail[0].start <= o.maxDuration) {
        best = s; bestK = k;
      }
    }
    groups.push(cur.slice(0, bestK));
    cur = cur.slice(bestK);
  };

  for (const w of words) {
    if (cur.length) {
      const last = cur[cur.length - 1];
      const text = cur.map((x) => x.text).join(' ');
      if (w.start - last.end >= o.pauseGap || (SENTENCE_END.test(last.text) && text.length >= o.minSentenceChars)) {
        groups.push(cur); cur = [];
      } else if (!fits([...cur, w], o) || w.end - cur[0].start > o.maxDuration) {
        flushWithBacktrack(w);
      }
    }
    cur.push(w);
  }
  if (cur.length) groups.push(cur);

  // Timing: start at the first word, extend the end so the cue meets the minimum duration
  // and reading speed, without running into the next cue or past the maximum duration.
  const cues = groups.map((g) => ({
    start: g[0].start,
    end: g[g.length - 1].end,
    text: wrapLines(g.map((w) => w.text), o).join('\n'),
  }));
  const mediaEnd = Number.isFinite(o.mediaDuration) ? o.mediaDuration : Infinity;
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i];
    const prevEnd = cues[i - 1]?.end ?? 0;
    // Two words can share a start time; never let a cue start before the previous one ends,
    // and never let it collapse to zero length (that would be an invalid cue).
    c.start = Math.max(c.start, prevEnd + o.minGap);
    if (c.end < c.start + 0.1) c.end = c.start + 0.1;
    const next = Math.min(cues[i + 1]?.start ?? Infinity, mediaEnd);
    const need = Math.max(o.minDuration, cueChars(c.text) / o.maxCps);
    const limit = Math.min(next - o.minGap, c.start + o.maxDuration);
    if (c.end - c.start < need && limit > c.end) c.end = Math.min(c.start + need, limit);
    if (c.end - c.start < need) {
      // Still short: show it a little before the first word, inside the silent gap.
      c.start = Math.max(prevEnd + o.minGap, Math.min(c.start, Math.max(c.start - o.leadIn, c.end - need)));
    }
    // Round outward to whole milliseconds so rounding never shortens a cue below a limit.
    c.start = Math.max(Math.floor(c.start * 1000 + 1e-6) / 1000, prevEnd);
    c.end = Math.max(Math.ceil(c.end * 1000 - 1e-6) / 1000, c.start + 0.001);
  }
  return cues;
}

const round3 = (x) => Math.round(x * 1000) / 1000;

// Naive baselines used in the eval for comparison. They get the same word cleanup as segment().
// fixedWindowCues: everything spoken in each N-second window becomes one single-line cue.
export function fixedWindowCues(rawWords, windowSec = 5, wordOpts = {}) {
  const words = normalizeWords(rawWords, wordOpts);
  const cues = [];
  for (const w of words) {
    const slot = Math.floor(w.start / windowSec);
    const last = cues[cues.length - 1];
    if (last && last.slot === slot) { last.text += ' ' + w.text; last.end = w.end; }
    else cues.push({ slot, start: w.start, end: w.end, text: w.text });
  }
  return cues.map(({ start, end, text }) => ({ start: round3(start), end: round3(end), text }));
}

// fixedWordCues: every N words become one single-line cue, timed by the words.
export function fixedWordCues(rawWords, n = 10, wordOpts = {}) {
  const words = normalizeWords(rawWords, wordOpts);
  const cues = [];
  for (let i = 0; i < words.length; i += n) {
    const g = words.slice(i, i + n);
    cues.push({ start: round3(g[0].start), end: round3(g[g.length - 1].end), text: g.map((w) => w.text).join(' ') });
  }
  return cues;
}
