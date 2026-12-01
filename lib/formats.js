// WebVTT and SRT parse + write. Pure functions, no DOM, so they run in Node tests too.
// A cue is { start: seconds, end: seconds, text: string } where text may contain "\n".

export function formatTimestamp(sec, sep = '.') {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  let ms = Math.round(sec * 1000);
  const h = Math.floor(ms / 3600000); ms -= h * 3600000;
  const m = Math.floor(ms / 60000); ms -= m * 60000;
  const s = Math.floor(ms / 1000); ms -= s * 1000;
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(h)}:${p(m)}:${p(s)}${sep}${p(ms, 3)}`;
}

// Accepts "hh:mm:ss.mmm", "mm:ss.mmm", and SRT style "hh:mm:ss,mmm". Returns NaN if invalid.
export function parseTimestamp(str) {
  const t = String(str).trim().replace(',', '.');
  const m = t.match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:\.(\d{1,3}))?$/);
  if (!m) return NaN;
  const [, h = '0', mm, ss, frac = '0'] = m;
  if (Number(mm) > 59 || Number(ss) > 59) return NaN;
  return Number(h) * 3600 + Number(mm) * 60 + Number(ss) + Number(frac.padEnd(3, '0')) / 1000;
}

const ARROW = /^\s*(\S+)\s+-->\s+(\S+)/;

function splitBlocks(text) {
  return String(text)
    .replace(/^﻿/, '')
    .replace(/\r\n?/g, '\n')
    .split(/\n[ \t]*\n+/)
    .map((b) => b.replace(/^\n+|\n+$/g, ''))
    .filter((b) => b.trim() !== '');
}

// Shared block parser: finds the timing line in each block, everything after it is cue text.
// Returns { cues, errors } so a bad block is reported instead of silently dropped.
function parseBlocks(blocks, kind) {
  const cues = [];
  const errors = [];
  blocks.forEach((block, i) => {
    const lines = block.split('\n');
    const idx = lines.findIndex((l) => l.includes('-->'));
    if (idx === -1) {
      // WebVTT allows NOTE / STYLE / REGION blocks; they are not cues.
      if (kind === 'vtt' && /^(NOTE|STYLE|REGION)\b/.test(lines[0])) return;
      errors.push(`Block ${i + 1}: no "-->" timing line`);
      return;
    }
    const m = lines[idx].match(ARROW);
    const start = m ? parseTimestamp(m[1]) : NaN;
    const end = m ? parseTimestamp(m[2]) : NaN;
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      errors.push(`Block ${i + 1}: bad timestamp "${lines[idx].trim()}"`);
      return;
    }
    const text = lines.slice(idx + 1).join('\n');
    cues.push({ start, end, text });
  });
  return { cues, errors };
}

export function parseVTT(text) {
  const blocks = splitBlocks(text);
  if (!blocks.length || !/^WEBVTT(\s|$)/.test(blocks[0])) {
    return { cues: [], errors: ['Missing "WEBVTT" header on the first line'] };
  }
  // The header block may itself contain no cue; drop it unless it holds a timing line.
  const head = blocks[0].split('\n');
  const rest = blocks.slice(1);
  if (head.some((l) => l.includes('-->'))) rest.unshift(head.slice(head.findIndex((l) => l.includes('-->'))).join('\n'));
  return parseBlocks(rest, 'vtt');
}

export function parseSRT(text) {
  return parseBlocks(splitBlocks(text), 'srt');
}

// Detects the format from content (WEBVTT header) rather than trusting the file name.
export function parseCaptions(text) {
  const t = String(text).replace(/^﻿/, '').trimStart();
  return /^WEBVTT/.test(t) ? { format: 'vtt', ...parseVTT(t) } : { format: 'srt', ...parseSRT(t) };
}

function cleanText(text) {
  // A blank line inside cue text would end the cue early in both formats.
  return String(text).replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
}

export function writeVTT(cues) {
  const body = cues
    .map((c) => `${formatTimestamp(c.start)} --> ${formatTimestamp(c.end)}\n${cleanText(c.text).replace(/-->/g, '->')}`)
    .join('\n\n');
  return `WEBVTT\n\n${body}${cues.length ? '\n' : ''}`;
}

export function writeSRT(cues) {
  return cues
    .map((c, i) => `${i + 1}\n${formatTimestamp(c.start, ',')} --> ${formatTimestamp(c.end, ',')}\n${cleanText(c.text)}\n`)
    .join('\n');
}
