// Re-scores saved eval runs in Node from the raw Whisper output (chunks) and prints the
// README tables. Also cross-checks that Node and the browser computed the same numbers.
// Usage: node eval/summarize.mjs docs/runs/whisper-*.json
import { readFileSync } from 'node:fs';
import { segment, fixedWindowCues, fixedWordCues } from '../lib/segmenter.js';
import { checkCues, PRESETS } from '../lib/quality.js';
import { wordErrors } from '../lib/wer.js';

const pct = (x) => (x * 100).toFixed(1) + '%';
const toWords = (chunks) => chunks.map((c) => ({ text: c.text, start: c.timestamp[0], end: c.timestamp[1] }));
const methods = {
  'Fixed 5 s windows, 1 line': (w, p, d) => fixedWindowCues(w, 5, { mediaDuration: d }),
  'Fixed 10 words, 1 line': (w, p, d) => fixedWordCues(w, 10, { mediaDuration: d }),
  CaptionKit: (w, p, d) => segment(w, { ...p, mediaDuration: d }),
};
const files = process.argv.slice(2);
const rows = [];
let mismatches = 0;
for (const f of files) {
  const run = JSON.parse(readFileSync(f, 'utf8'));
  const clips = run.clips.filter((c) => !c.error);
  let errs = 0, refw = 0;
  for (const c of clips) {
    const w = wordErrors(c.reference, c.hypothesis);
    errs += w.errors; refw += w.refWords;
    if (w.errors !== c.wer.errors) mismatches++;
  }
  const s = run.summary;
  console.log(`\n### ${s.model}\n`);
  console.log(`clips ${clips.length}, audio ${s.audio_sec.toFixed(1)} s, corpus WER ${pct(errs / refw)} (${errs}/${refw}), ASR time ${s.asr_sec.toFixed(1)} s, RTF ${s.rtf.toFixed(3)} (${(1 / s.rtf).toFixed(1)}x real time)`);
  if (run.longform) {
    const lf = run.longform;
    console.log(`longform: ${lf.clips} clips joined, ${lf.audio_sec.toFixed(1)} s, WER ${pct(lf.wer.wer)} (S${lf.wer.substitutions} D${lf.wer.deletions} I${lf.wer.insertions}), RTF ${lf.rtf.toFixed(3)}`);
  }
  for (const [pid, preset] of Object.entries(PRESETS)) {
    const line = [pid];
    for (const [mname, fn] of Object.entries(methods)) {
      let tot = 0, ok = 0;
      for (const c of clips) {
        const r = checkCues(fn(toWords(c.chunks), preset, c.audio_sec), preset).summary;
        tot += r.total; ok += r.compliant;
      }
      let lfs = '';
      if (run.longform?.chunks) {
        const r = checkCues(fn(toWords(run.longform.chunks), preset, run.longform.audio_sec), preset).summary;
        lfs = ` | long ${r.compliant}/${r.total} ${pct(r.complianceRate)}`;
      }
      line.push(`${mname}: ${ok}/${tot} ${pct(ok / tot)}${lfs}`);
      const b = c0(run, pid, mname);
      if (b && (b.cues !== tot || b.compliant !== ok)) mismatches++;
    }
    console.log(line.join('  ||  '));
  }
  rows.push(s);
}
function c0(run, pid, mname) {
  const key = { 'Fixed 5 s windows, 1 line': 'fixed5s', 'Fixed 10 words, 1 line': 'fixed10words', CaptionKit: 'captionkit' }[mname];
  return run.summary.compliance?.[pid]?.[key];
}
console.log(`\nNode vs browser mismatches: ${mismatches}`);
