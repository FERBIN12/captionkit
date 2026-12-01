// Word error rate with a simple, documented normalization:
// lowercase, hyphens and slashes become spaces, all punctuation except apostrophes removed,
// whitespace collapsed. Numbers are NOT spelled out, so "1984" vs "nineteen eighty four"
// counts as errors (on purpose: that is what a viewer of the captions would see).

export function normalizeText(s) {
  return String(s)
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[-\u2013\u2014/]/g, ' ')
    .replace(/[^a-z0-9'\s]/g, '')
    .replace(/(^|\s)'+|'+(?=\s|$)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokens(s) {
  const n = normalizeText(s);
  return n ? n.split(' ') : [];
}

// Returns { wer, substitutions, deletions, insertions, refWords, hypWords }.
export function wordErrors(reference, hypothesis) {
  const r = tokens(reference);
  const h = tokens(hypothesis);
  const n = r.length, m = h.length;
  // dp[i][j] = [cost, sub, del, ins] for r[0..i) vs h[0..j)
  let prev = Array.from({ length: m + 1 }, (_, j) => [j, 0, 0, j]);
  for (let i = 1; i <= n; i++) {
    const row = [[i, 0, i, 0]];
    for (let j = 1; j <= m; j++) {
      const same = r[i - 1] === h[j - 1];
      const diag = prev[j - 1];
      const up = prev[j];
      const left = row[j - 1];
      let best = [diag[0] + (same ? 0 : 1), diag[1] + (same ? 0 : 1), diag[2], diag[3]];
      if (up[0] + 1 < best[0]) best = [up[0] + 1, up[1], up[2] + 1, up[3]];
      if (left[0] + 1 < best[0]) best = [left[0] + 1, left[1], left[2], left[3] + 1];
      row.push(best);
    }
    prev = row;
  }
  const [cost, substitutions, deletions, insertions] = prev[m];
  return { wer: n ? cost / n : (m ? 1 : 0), errors: cost, substitutions, deletions, insertions, refWords: n, hypWords: m };
}
