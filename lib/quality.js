// Caption Quality checks. Each rule returns issues per cue so the UI can flag the exact row.
//
// Presets (numbers and where they come from, see README "Guideline sources"):
// - "standard": Netflix Timed Text Style Guide, English: 42 characters per line, max 2 lines,
//   min duration 5/6 s (20 frames), max 7 s, adult reading speed 20 characters per second.
// - "dcmp": same timing limits, but 32 characters per line, the DCMP Captioning Key line length.
// - "kids": Netflix children's programming reading speed (17 cps), 32 characters per line.

export const PRESETS = {
  standard: { label: 'Standard (42 chars/line, 20 cps)', maxLines: 2, maxCharsPerLine: 42, minDuration: 5 / 6, maxDuration: 7, maxCps: 20, minGap: 0 },
  dcmp: { label: 'DCMP line length (32 chars/line, 20 cps)', maxLines: 2, maxCharsPerLine: 32, minDuration: 5 / 6, maxDuration: 7, maxCps: 20, minGap: 0 },
  kids: { label: 'Younger learners (32 chars/line, 17 cps)', maxLines: 2, maxCharsPerLine: 32, minDuration: 5 / 6, maxDuration: 7, maxCps: 17, minGap: 0 },
};

// Words that should not end a line or cue when avoidable: articles, prepositions,
// conjunctions, auxiliaries. Ending on one of these splits a phrase across lines.
export const WEAK_END_WORDS = new Set(
  ('a an the of to in on at by for with from into onto about as and or but nor so if than that ' +
    'is are was were be been am my your his her its our their this these those which who whom whose ' +
    'not very can could will would should may might must do does did has have had i we you they he she it\'s')
    .split(/\s+/)
);

// Characters per second counts visible characters, ignoring the line break.
export function cueChars(text) {
  return String(text).replace(/\n/g, ' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().length;
}

function lastWord(line) {
  const w = line.trim().split(/\s+/).pop() || '';
  return w.toLowerCase().replace(/[^a-z']/g, '');
}

// Timestamps in caption files have millisecond precision, so duration limits get 1.5 ms slack.
const EPS = 0.0015;

export const RULES = [
  { id: 'empty', label: 'Empty cue', severity: 'error' },
  { id: 'timing', label: 'End before start', severity: 'error' },
  { id: 'overlap', label: 'Overlaps previous cue', severity: 'error' },
  { id: 'lines', label: 'Too many lines', severity: 'error' },
  { id: 'lineLength', label: 'Line too long', severity: 'error' },
  { id: 'minDuration', label: 'On screen too briefly', severity: 'error' },
  { id: 'maxDuration', label: 'On screen too long', severity: 'error' },
  { id: 'readingSpeed', label: 'Reading speed too fast', severity: 'error' },
  { id: 'weakBreak', label: 'Line breaks mid-phrase', severity: 'warning' },
];

// Returns { perCue: [{ index, issues: [{rule, severity, message}] }], summary }.
// "Compliant" means a cue has zero issues of severity "error"; warnings are advisory.
export function checkCues(cues, opts = PRESETS.standard) {
  const o = { ...PRESETS.standard, ...opts };
  const perCue = cues.map((cue, index) => {
    const issues = [];
    const add = (rule, message) => issues.push({ rule, severity: RULES.find((r) => r.id === rule).severity, message });
    const text = String(cue.text ?? '');
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
    const dur = cue.end - cue.start;
    const chars = cueChars(text);

    if (!lines.length) add('empty', 'Cue has no text');
    if (!(dur > 0)) add('timing', `Ends ${(-dur).toFixed(2)} s before it starts`);
    if (index > 0 && cue.start < cues[index - 1].end - 1e-6) {
      add('overlap', `Starts ${(cues[index - 1].end - cue.start).toFixed(2)} s before cue ${index} ends`);
    }
    if (lines.length > o.maxLines) add('lines', `${lines.length} lines (max ${o.maxLines})`);
    lines.forEach((l, li) => {
      if (l.length > o.maxCharsPerLine) add('lineLength', `Line ${li + 1} has ${l.length} chars (max ${o.maxCharsPerLine})`);
    });
    if (dur > 0 && dur < o.minDuration - EPS) add('minDuration', `${dur.toFixed(2)} s (min ${o.minDuration.toFixed(2)} s)`);
    if (dur > o.maxDuration + EPS) add('maxDuration', `${dur.toFixed(2)} s (max ${o.maxDuration} s)`);
    if (dur > 0 && chars / dur > o.maxCps + 1e-6) add('readingSpeed', `${(chars / dur).toFixed(1)} chars/s (max ${o.maxCps})`);
    if (lines.length > 1 && WEAK_END_WORDS.has(lastWord(lines[0]))) {
      add('weakBreak', `Line 1 ends on "${lastWord(lines[0])}"`);
    }
    return { index, issues };
  });
  return { perCue, summary: summarize(perCue, cues.length) };
}

export function summarize(perCue, total) {
  const byRule = Object.fromEntries(RULES.map((r) => [r.id, 0]));
  let compliant = 0;
  for (const c of perCue) {
    const seen = new Set();
    for (const i of c.issues) if (!seen.has(i.rule)) { seen.add(i.rule); byRule[i.rule]++; }
    if (!c.issues.some((i) => i.severity === 'error')) compliant++;
  }
  return { total, compliant, complianceRate: total ? compliant / total : 1, byRule };
}
