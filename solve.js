// A faster drop-in for makefun-diff 1.0.0 (make.fun's own line diff, MIT, derived from jsdiff 9.0.0).
// run(input) returns exactly makefun-diff 1.0.0's patch of { old, new }, as one string. The rule, from the
// reference's header: lines are cut after every "\n" (the only separator; "\r" is part of its line), a last line
// with no "\n" is a line too, and two lines are equal only when they are the same code units, newline or its
// absence included. The edit script is the common prefix, then the common suffix of what is left, then Myers's
// greedy search between them: on each diagonal it keeps the path reaching furthest into the old text, and when a
// deletion and an insertion reach the same point it takes the deletion's (jsdiff takes the insertion's); it never
// moves past either text's end, prunes no edge diagonal, and follows every run of lines equal in both as far as
// it goes; the first path to reach both ends is the script. The patch is the makefun-diff/1 header line, then
// hunks with "@ os ol ns nl" and one line per line covered ("=" kept, "-" deleted, "+" inserted), each change
// run's deletions before its insertions, up to 3 kept lines before and after a run, two runs at most 6 kept lines
// apart sharing a hunk, a line with no trailing newline written with one and followed by "%".
//
// Speed: the reference keeps a path object (a linked list of components) per (d, k) of the search, so its cost is
// the search's ~D^2/2 steps plus an allocation per step. This module runs the same search but keeps, per depth d
// and diagonal k, only the furthest x reached (a V array), in one flat Int32Array, and recovers the script by
// walking the stored V arrays back with the same tie-break. The lines are interned to small integers first, so
// the search's only line comparison — the snake test — is an integer compare, not a string compare. That is the
// whole speed-up; the script it returns is the reference's, step for step.

/** The patch's first word. */
export const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
export const CONTEXT = 3;

/** The op of a kept, a deleted and an inserted line, as the patch writes them. */
const KEEP = '=';
const DELETE = '-';
const INSERT = '+';

/** A text's lines, each with its "\n" (the last one without, when the text does not end in one). */
export function tokenize(text) {
  const parts = text.split('\n');
  const lines = [];
  const last = parts.length - 1;
  for (let i = 0; i < last; i++) lines.push(`${parts[i]}\n`);
  if (parts[last] !== '') lines.push(parts[last]);
  return lines;
}

// ---------------------------------------------------------------- Myers's search (the reference's rule, V arrays)

/**
 * The runs of the edit script of a[a0..a1) into b[b0..b1): [{ kind, count }], in order (the header's rule).
 * a and b are Int32Arrays of interned line ids, n and m their ranges' lengths. The search stores one flat V
 * array, packed: depth d's diagonal k lives at d*d + k + d (depth d's range is [d*d, d*d + 2*d]). A stored value
 * is the x reached (old lines consumed) after the snake. The search reads only slots it wrote at the previous
 * depth, plus the two edge diagonals, which it treats as "no path" outright — so the array needs no fill and no
 * value from an earlier case can leak in (every run writes every slot it reads).
 */
function editRuns(a, a0, n, b, b0, m) {
  // Room for every depth up to D: (D + 1)^2 slots. The cases here run D under 4,000; 2^25 slots cover D to
  // 5,785, and the array grows (copying what it holds) if a case ever needs more. The growth is inline, not in a
  // closure, so V stays a plain local and the hot loop below reads it straight from a register.
  let V = new Int32Array(1 << 25);

  // Depth 0: the snake from the first lines.
  let x = 0;
  let y = 0;
  while (x < n && y < m && a[a0 + x] === b[b0 + y]) {
    x++;
    y++;
  }
  V[0] = x;
  let D = 0;
  let kWin = 0;
  if (x === n && y === m) {
    // Both ends already reached: the script is the snake alone.
    const runs = [];
    if (x > 0) runs.push({ kind: KEEP, count: x });
    return runs;
  }

  for (let d = 1; ; d++) {
    const need = (d + 1) * (d + 1);
    if (need > V.length) {
      let nc = V.length;
      while (nc < need) nc *= 2;
      const NV = new Int32Array(nc);
      NV.set(V);
      V = NV;
    }
    const pb = (d - 1) * (d - 1);
    const cb = d * d;
    const dj = 2 * d;
    let won = false;
    for (let j = 0; j <= dj; j += 2) {
      const k = j - d;
      // The two (d - 1)-paths: the deletion's past diagonal k - 1, the insertion's past k + 1. The edge
      // diagonals hold no path, so a read past them is a sentinel that can never be a candidate: n for the
      // deletion (no old line past the old text's end) and a huge number for the insertion (no new line past
      // the new text's end). The furthest x is the larger of the two candidates — the tie-break (the deletion
      // when both reach one point) cannot change x, only which path the walk back follows, and the walk back
      // re-applies it from the stored V arrays.
      const v1 = j === 0 ? n : V[pb + j - 2];
      const v2 = j === dj ? 1e9 : V[pb + j];
      const xv1 = v1 < n ? v1 + 1 : -1;
      const xv2 = v2 - 1 - k < m ? v2 : -1;
      x = xv1 > xv2 ? xv1 : xv2;
      if (x < 0) {
        V[cb + j] = -1;
        continue;
      }
      y = x - k;
      while (x < n && y < m && a[a0 + x] === b[b0 + y]) {
        x++;
        y++;
      }
      V[cb + j] = x;
      if (x === n && y === m) {
        D = d;
        kWin = k;
        won = true;
        break;
      }
    }
    if (won) break;
  }

  // Walk the stored V arrays back from (D, kWin) to depth 0, re-applying the same tie-break at every step, so
  // the script recovered is the search's own. Segments are collected end-first into flat arrays (at most
  // 2*D + 1 of them: a snake and an edit per depth, plus the first snake), then reversed and merged.
  const segKind = new Int8Array(2 * D + 2);
  const segCount = new Int32Array(2 * D + 2);
  let segN = 0;
  let k = kWin;
  x = n;
  for (let d = D; d > 0; d--) {
    const pb = (d - 1) * (d - 1);
    const j = k + d;
    const dj = 2 * d;
    const v1 = j === 0 ? -1 : V[pb + j - 2];
    const v2 = j === dj ? -1 : V[pb + j];
    const canRem = v1 >= 0 && v1 < n;
    const canAdd = v2 >= 0 && v2 - 1 - k < m;
    const byDel = canRem ? v1 : -2;
    const byIns = canAdd ? v2 - 1 : -2;
    let xs;
    let isDel;
    if (byDel >= byIns) {
      xs = v1 + 1;
      isDel = true;
    } else {
      xs = v2;
      isDel = false;
    }
    const snake = x - xs;
    if (snake > 0) {
      segKind[segN] = 0;
      segCount[segN] = snake;
      segN++;
    }
    segKind[segN] = isDel ? 1 : 2;
    segCount[segN] = 1;
    segN++;
    if (isDel) {
      x = v1;
      k = k - 1;
    } else {
      x = v2;
      k = k + 1;
    }
  }
  if (x > 0) {
    segKind[segN] = 0;
    segCount[segN] = x;
    segN++;
  }
  const runs = [];
  for (let i = segN - 1; i >= 0; i--) {
    const kind = segKind[i] === 0 ? KEEP : segKind[i] === 1 ? DELETE : INSERT;
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === kind) last.count += segCount[i];
    else runs.push({ kind, count: segCount[i] });
  }
  return runs;
}

// ---------------------------------------------------------------- the patch

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? `${op}${line}` : `${op}${line}\n%\n`;
}

/** make.fun's own patch of input.old into input.new (the header). */
export function diffPatch(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const a = tokenize(input.old);
  const b = tokenize(input.new);
  const n = a.length;
  const m = b.length;
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  // Intern the middle section's lines to small integers, so the search compares integers, not strings. The
  // interning is per case: nothing is carried from one case to the next.
  const midN = n - suffix - prefix;
  const midM = m - suffix - prefix;
  const ids = new Map();
  let nextId = 1;
  const A = new Int32Array(midN);
  for (let i = 0; i < midN; i++) {
    const line = a[prefix + i];
    let id = ids.get(line);
    if (id === undefined) {
      id = nextId++;
      ids.set(line, id);
    }
    A[i] = id;
  }
  const B = new Int32Array(midM);
  for (let i = 0; i < midM; i++) {
    const line = b[prefix + i];
    let id = ids.get(line);
    if (id === undefined) {
      id = nextId++;
      ids.set(line, id);
    }
    B[i] = id;
  }
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...editRuns(A, 0, midN, B, 0, midM));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written(KEEP, a[at]));
      for (let i = 0; i < c.dels; i++) out.push(written(DELETE, a[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written(INSERT, b[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written(KEEP, a[at]));
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  return diffPatch(input);
}
