import { segment, chunksToWords } from './lib/segmenter.js';
import { checkCues, cueChars, PRESETS, RULES } from './lib/quality.js';
import { parseCaptions, writeVTT, writeSRT, formatTimestamp, parseTimestamp } from './lib/formats.js';
import { decodeToMono16k } from './lib/audio.js';

const $ = (s) => document.querySelector(s);
const state = { words: null, cues: [], mediaName: 'captions', mediaUrl: null, trackUrl: null, busy: false, lastRun: null };
window.captionkit = state; // read by the headless checks in eval/

// ---------- presets ----------
const presetSel = $('#preset');
for (const [id, p] of Object.entries(PRESETS)) presetSel.add(new Option(p.label, id));
const preset = () => PRESETS[presetSel.value];
function showPresetHint() {
  const p = preset();
  $('#preset-hint').textContent = `Max ${p.maxLines} lines, ${p.maxCharsPerLine} characters per line, ${p.minDuration.toFixed(2)} to ${p.maxDuration} s on screen, ${p.maxCps} characters per second.`;
}
presetSel.addEventListener('change', () => { showPresetHint(); if (state.cues.length) renderAll(); });
showPresetHint();

// ---------- status ----------
function status(msg, kind = '') {
  const el = $('#status');
  el.textContent = msg;
  el.className = 'status ' + kind;
  state.status = msg;
}

// ---------- worker ----------
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
let waiter = null;
const files = {};
worker.onmessage = ({ data }) => {
  if (data.type === 'progress') {
    files[data.file] = data;
    const all = Object.values(files);
    const loaded = all.reduce((n, f) => n + f.loaded, 0);
    const total = all.reduce((n, f) => n + f.total, 0);
    const bar = $('#progress');
    bar.hidden = false; bar.value = loaded / total;
    status(`Downloading the speech model to this browser: ${(loaded / 1e6).toFixed(0)} of ${(total / 1e6).toFixed(0)} MB. This happens once.`, 'busy');
    return;
  }
  if (waiter) { const w = waiter; waiter = null; w(data); }
};
const ask = (msg) => new Promise((res) => { waiter = res; worker.postMessage(msg); });

// ---------- media in ----------
async function handleMedia(blob, name) {
  if (state.busy) return;
  state.busy = true;
  try {
    state.mediaName = name.replace(/\.[^.]+$/, '') || 'captions';
    if (state.mediaUrl) URL.revokeObjectURL(state.mediaUrl);
    state.mediaUrl = URL.createObjectURL(blob);
    $('#video').src = state.mediaUrl;
    status('Reading the audio track...', 'busy');
    const audio = await decodeToMono16k(await blob.arrayBuffer());
    const seconds = audio.length / 16000;
    status('Loading the speech model...', 'busy');
    const model = $('#model').value;
    const loaded = await ask({ type: 'load', model, device: 'wasm' });
    if (loaded.type === 'error') throw new Error(loaded.message);
    $('#progress').hidden = true;
    status(`Transcribing ${fmtDur(seconds)} of audio on this computer. Nothing is being uploaded.`, 'busy');
    const r = await ask({ type: 'run', id: name, audio });
    if (r.type === 'error') throw new Error(r.message);
    state.words = r.chunks
      .filter((c) => c.timestamp && Number.isFinite(c.timestamp[0]))
      .map((c) => ({ text: c.text, start: c.timestamp[0], end: c.timestamp[1] }));
    state.wordsApprox = false;
    state.lastRun = { model, seconds, ms: r.ms, wordLevel: r.wordLevel, text: r.text };
    state.cues = segment(state.words, { ...preset(), mediaDuration: seconds });
    renderAll();
    const speed = (seconds / (r.ms / 1000)).toFixed(1);
    status(`Done: ${state.cues.length} captions from ${fmtDur(seconds)} of audio in ${(r.ms / 1000).toFixed(1)} s (${speed}x real time). Review the flagged rows, then download.`, 'ok');
  } catch (err) {
    console.error(err);
    status(`Could not caption this file: ${err.message || err}. Try a different file, or an MP3/WAV export of its audio.`, 'err');
  } finally {
    state.busy = false;
  }
}
const fmtDur = (s) => (s < 90 ? `${s.toFixed(0)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`);

$('#media-file').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) handleMedia(f, f.name); });
$('#sample-btn').addEventListener('click', async () => {
  const res = await fetch('samples/librispeech-1272-141231.mp3');
  handleMedia(await res.blob(), 'captionkit-sample.mp3');
});
const drop = $('#drop');
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => {
  e.preventDefault(); drop.classList.remove('over');
  const f = e.dataTransfer.files[0];
  if (!f) return;
  if (/\.(vtt|srt)$/i.test(f.name)) handleCaptionFile(f); else handleMedia(f, f.name);
});

// ---------- existing captions in (no AI involved) ----------
async function handleCaptionFile(file) {
  const { cues, errors, format } = parseCaptions(await file.text());
  if (!cues.length) { status(`No captions found in ${file.name}. ${errors.join('; ')}`, 'err'); return; }
  state.cues = cues;
  // Imported captions have no word timings; estimate them inside each cue so "Reflow" can
  // rebuild the cues to the guideline. Text is kept exactly; only breaks and timing change.
  state.words = chunksToWords(cues.map((c) => ({ text: c.text.replace(/\n/g, ' '), timestamp: [c.start, c.end] })));
  state.wordsApprox = true;
  state.lastRun = null;
  if (!state.mediaUrl) state.mediaName = file.name.replace(/\.[^.]+$/, '');
  renderAll();
  const skipped = errors.length ? ` ${errors.length} block(s) could not be read: ${errors.slice(0, 2).join('; ')}.` : '';
  status(`Checked ${cues.length} captions from ${file.name} (${format.toUpperCase()}).${skipped} Attach the matching video below the preview to watch them.`, errors.length ? 'err' : 'ok');
}
$('#preview-file').addEventListener('change', (e) => {
  const f = e.target.files[0];
  if (!f) return;
  if (state.mediaUrl) URL.revokeObjectURL(state.mediaUrl);
  state.mediaUrl = URL.createObjectURL(f);
  $('#video').src = state.mediaUrl;
  refreshTrack();
  status(`Previewing ${f.name} with the current captions. Nothing was transcribed.`, 'ok');
});
$('#caption-file').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) handleCaptionFile(f); e.target.value = ''; });

// ---------- rendering ----------
let report = null;
function renderAll() {
  $('#work').hidden = false;
  $('#resegment').disabled = !state.words;
  $('#resegment').textContent = state.wordsApprox ? 'Reflow to guideline (estimated timing)' : 'Re-segment with guideline';
  const tbody = $('#cue-table tbody');
  tbody.textContent = '';
  state.cues.forEach((cue, i) => tbody.append(row(cue, i)));
  refreshChecks();
  refreshTrack();
}

function row(cue, i) {
  const tr = document.createElement('tr');
  tr.dataset.i = i;
  tr.innerHTML = `<td class="num">${i + 1}</td>
    <td><input class="time" data-k="start" aria-label="Cue ${i + 1} start time" spellcheck="false"><button type="button" class="seek">Play from here</button></td>
    <td><input class="time" data-k="end" aria-label="Cue ${i + 1} end time" spellcheck="false"></td>
    <td><textarea rows="2" aria-label="Cue ${i + 1} text"></textarea></td>
    <td class="cps"></td>
    <td><ul class="issues" aria-label="Cue ${i + 1} problems"></ul></td>`;
  const [s, e] = tr.querySelectorAll('input.time');
  s.value = formatTimestamp(cue.start);
  e.value = formatTimestamp(cue.end);
  tr.querySelector('textarea').value = cue.text;
  return tr;
}

const tbody = $('#cue-table tbody');
tbody.addEventListener('input', (ev) => {
  const tr = ev.target.closest('tr');
  const cue = state.cues[tr.dataset.i];
  if (ev.target.matches('textarea')) cue.text = ev.target.value;
  else if (ev.target.matches('input.time')) {
    const t = parseTimestamp(ev.target.value);
    const ok = Number.isFinite(t);
    ev.target.setAttribute('aria-invalid', String(!ok));
    if (!ok) return;
    cue[ev.target.dataset.k] = t;
  }
  refreshChecks();
  scheduleTrack();
});
tbody.addEventListener('click', (ev) => {
  if (!ev.target.matches('.seek')) return;
  const cue = state.cues[ev.target.closest('tr').dataset.i];
  const v = $('#video');
  if (!v.src) { status('Add the matching video or audio file to preview captions.', ''); return; }
  v.currentTime = cue.start + 0.01;
  v.play().catch(() => {});
});

function refreshChecks() {
  report = checkCues(state.cues, preset());
  state.report = report;
  const rows = tbody.querySelectorAll('tr');
  const only = $('#only-issues').checked;
  report.perCue.forEach(({ issues }, i) => {
    const tr = rows[i];
    if (!tr) return;
    const cue = state.cues[i];
    const dur = cue.end - cue.start;
    tr.querySelector('.cps').textContent = dur > 0 ? (cueChars(cue.text) / dur).toFixed(1) : 'n/a';
    const ul = tr.querySelector('.issues');
    ul.textContent = '';
    if (!issues.length) ul.append(li('okay', 'Meets every rule'));
    for (const is of issues) ul.append(li(is.severity, RULES.find((r) => r.id === is.rule).label, is.message));
    const hasErr = issues.some((x) => x.severity === 'error');
    tr.classList.toggle('has-err', hasErr);
    tr.hidden = only && !issues.length;
  });
  const s = report.summary;
  $('#score-num').textContent = `${Math.round(s.complianceRate * 100)}%`;
  $('#score-sub').textContent = `of ${s.total} cues meet every rule (${s.compliant} pass)`;
  const list = $('#rule-list');
  list.textContent = '';
  for (const r of RULES) {
    const n = s.byRule[r.id];
    const item = document.createElement('li');
    item.className = n ? (r.severity === 'error' ? 'bad' : 'warn') : '';
    item.innerHTML = `<span></span><span class="n"></span>`;
    item.firstChild.textContent = r.label + (r.severity === 'warning' ? ' (advice)' : '');
    item.lastChild.textContent = n ? `${n} cue${n > 1 ? 's' : ''}` : 'none';
    list.append(item);
  }
}
function li(cls, label, msg) {
  const el = document.createElement('li');
  el.className = cls;
  const b = document.createElement('b');
  b.textContent = label;
  el.append(b);
  if (msg) el.append(`: ${msg}`);
  return el;
}
$('#only-issues').addEventListener('change', refreshChecks);

let trackTimer = null;
function scheduleTrack() { clearTimeout(trackTimer); trackTimer = setTimeout(refreshTrack, 400); }
function refreshTrack() {
  const v = $('#video');
  v.querySelectorAll('track').forEach((t) => t.remove());
  if (state.trackUrl) URL.revokeObjectURL(state.trackUrl);
  state.trackUrl = URL.createObjectURL(new Blob([writeVTT(state.cues)], { type: 'text/vtt' }));
  const track = document.createElement('track');
  Object.assign(track, { kind: 'captions', srclang: 'en', label: 'English (CaptionKit)', src: state.trackUrl, default: true });
  v.append(track);
  track.track.mode = 'showing';
  // Lift preview captions above the player's control bar (the exported files carry no position).
  track.addEventListener('load', () => {
    for (const c of track.track.cues) { c.snapToLines = false; c.line = 78; }
  });
  track.addEventListener('cuechange', highlightActive);
}
function highlightActive() {
  const t = $('#video').currentTime;
  tbody.querySelectorAll('tr').forEach((tr) => {
    const c = state.cues[tr.dataset.i];
    tr.classList.toggle('active', t >= c.start && t < c.end);
  });
}
$('#video').addEventListener('timeupdate', highlightActive);

$('#resegment').addEventListener('click', () => {
  if (!state.words) return;
  state.cues = segment(state.words, { ...preset(), mediaDuration: state.lastRun?.seconds });
  renderAll();
  status(`Rebuilt ${state.cues.length} captions from the ${state.wordsApprox ? 'imported text (word timing estimated within each original cue)' : 'transcript'} using "${preset().label}". Your text edits were replaced.`, 'ok');
});

// ---------- export ----------
function download(text, ext, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = `${state.mediaName}.${ext}`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
$('#export-vtt').addEventListener('click', () => download(writeVTT(state.cues), 'vtt', 'text/vtt'));
$('#export-srt').addEventListener('click', () => download(writeSRT(state.cues), 'srt', 'application/x-subrip'));
