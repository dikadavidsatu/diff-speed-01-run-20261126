// SPDX-License-Identifier: MIT
//
// A fast, dependency-free drop-in for makefun-diff 1.0.0 (make.fun's own line
// diff, derived from jsdiff 9.0.0's Myers line diff). run(input) returns
// exactly what makefun-diff 1.0.0's diffPatch returns for { old, new }: the
// same patch format (makefun-diff/1), the same Myers greedy search with the
// deletion-preference tie-break, the same prefix/suffix trimming, hunk rules
// and no-newline "%" lines. It is only faster:
//
//   - lines are cut and interned to small integers once, so every comparison
//     in the search is an integer comparison, and equal lines share one id;
//   - the search keeps its diagonals in flat Int32Array rounds, one integer
//     per diagonal, with no per-step objects and no per-round fill (the
//     stored value is x + 1, so the zero-filled slot already means
//     "unreachable");
//   - the edit script is rebuilt by walking those rounds back from the end,
//     mirroring the forward step choice exactly, instead of threading a
//     linked list of path components through the search.
//
// Positions below are counts of lines consumed (x old, y new, diagonal
// k = x - y). The reference counts its oldPos as the last line consumed, an
// index one less than the count; the guards and the tie-break are translated
// to counts, not re-decided: a deletion is allowed while the deletion path
// still has an old line to consume, an insertion while the insertion path
// still has a new line to consume, and the deletion wins when both reach
// the same point.

const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** Cut a text into lines and intern each line to an integer id shared with the other text. */
function tokenize(text, map, uniq) {
  const ids = [];
  let start = 0;
  for (;;) {
    const nl = text.indexOf('\n', start);
    if (nl === -1) {
      if (start < text.length) {
        const line = text.slice(start);
        let id = map.get(line);
        if (id === undefined) {
          id = uniq.length;
          map.set(line, id);
          uniq.push(line);
        }
        ids.push(id);
      }
      break;
    }
    const line = text.slice(start, nl + 1);
    let id = map.get(line);
    if (id === undefined) {
      id = uniq.length;
      map.set(line, id);
      uniq.push(line);
    }
    ids.push(id);
    start = nl + 1;
  }
  return Int32Array.from(ids);
}

/**
 * The edit script's runs for a[ao .. ao+n) into b[bo .. bo+m), [{ kind, count }],
 * by the header's rule: Myers's greedy search from the first lines, keeping on
 * each diagonal the path reaching furthest into the old text, the deletion when
 * a deletion and an insertion reach the same point, no move past either text's
 * end, no edge-diagonal pruning, every run of equal lines followed as far as
 * it goes, the first path to reach both ends.
 */
function editRuns(a, b, ao, bo, n, m) {
  if (n === 0 && m === 0) return [];
  // Zero-copy views of the middle slices, so the search indexes them directly.
  a = a.subarray(ao, ao + n);
  b = b.subarray(bo, bo + m);
  ao = 0;
  bo = 0;
  // trace[d] is round d's diagonals, padded with a zero slot at each end:
  // entry j + 1 holds diagonal k = -d + 2j's x + 1 (x old lines consumed after
  // the snake), 0 when that diagonal is unreachable, so a diagonal outside
  // the round's range reads as unreachable with no bounds check.
  const trace = [];
  let prev = new Int32Array(3);
  let x = 0;
  let y = 0;
  while (x < n && y < m && a[ao + x] === b[bo + y]) {
    x++;
    y++;
  }
  prev[1] = x + 1;
  trace.push(prev);
  let D = -1;
  let kEnd = 0;
  if (x >= n && y >= m) D = 0;
  const kEndAll = n - m; // only this diagonal can reach both ends
  for (let d = 1; d <= n + m && D < 0; d++) {
    const cur = new Int32Array(2 * d + 3);
    for (let j = 0; j <= d; j++) {
      const vd = prev[j]; // diagonal k - 1, stored x + 1
      const vi = prev[j + 1]; // diagonal k + 1, stored x + 1
      const canRemove = vd !== 0 && vd <= n; // the deletion path has an old line left
      const canAdd = vi !== 0 && vi + d - 2 * j < m + 2; // the insertion path has a new line left
      if (!canRemove && !canAdd) continue;
      const byDeletion = canRemove ? vd : -2; // x the deletion reaches
      const byInsertion = canAdd ? vi - 1 : -2; // x the insertion reaches
      const k = -d + 2 * j;
      let xx = byDeletion >= byInsertion ? vd : vi - 1;
      let yy = xx - k;
      while (xx < n && yy < m && a[ao + xx] === b[bo + yy]) {
        xx++;
        yy++;
      }
      cur[j + 1] = xx + 1;
      if (k === kEndAll && xx >= n) {
        D = d;
        kEnd = k;
        break;
      }
    }
    trace.push(cur);
    prev = cur;
  }
  if (D < 0) throw new Error('makefun-diff: the search ended without reaching both ends');

  // Walk the rounds back from (n, m): at each round the snake is the stretch
  // from where the edit step landed to the round's endpoint, and the step
  // itself is re-decided from the previous round exactly as the search did.
  const ops = []; // [kind, count], latest first
  let k = kEnd;
  x = n;
  y = m;
  for (let d = D; d >= 1; d--) {
    const before = trace[d - 1];
    const iDel = (k + d) / 2;
    const iIns = (k + d) / 2 + 1;
    const vd = before[iDel];
    const vi = before[iIns];
    const canRemove = vd !== 0 && vd <= n;
    const canAdd = vi !== 0 && vi - k < m + 2;
    const byDeletion = canRemove ? vd : -2;
    const byInsertion = canAdd ? vi - 1 : -2;
    if (byDeletion >= byInsertion) {
      const x0 = vd; // where the deletion step landed
      if (x - x0 > 0) ops.push([KEEP, x - x0]);
      ops.push([DELETE, 1]);
      x = vd - 1;
      k = k - 1;
      y = x - k;
    } else {
      const x0 = vi - 1; // where the insertion step landed
      if (x - x0 > 0) ops.push([KEEP, x - x0]);
      ops.push([INSERT, 1]);
      x = vi - 1;
      k = k + 1;
      y = x - k;
    }
  }
  if (x > 0) ops.push([KEEP, x]);

  // The ops are latest first; turn them round and merge runs of one kind.
  const runs = [];
  for (let i = ops.length - 1; i >= 0; i--) {
    const op = ops[i];
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === op[0]) last.count += op[1];
    else runs.push({ kind: op[0], count: op[1] });
  }
  return runs;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.charCodeAt(line.length - 1) === 10 ? op + line : op + line + '\n%\n';
}

/** make.fun's own patch of input.old into input.new, as makefun-diff 1.0.0 returns it. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const map = new Map();
  const uniq = [];
  const a = tokenize(input.old, map, uniq);
  const b = tokenize(input.new, map, uniq);
  const n = a.length;
  const m = b.length;
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...editRuns(a, b, prefix, prefix, n - prefix - suffix, m - prefix - suffix));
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
      for (; at < c.o; at++) out.push(written('=', uniq[a[at]]));
      for (let i = 0; i < c.dels; i++) out.push(written('-', uniq[a[c.o + i]]));
      for (let i = 0; i < c.ins; i++) out.push(written('+', uniq[b[c.p + i]]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', uniq[a[at]]));
  }
  return out.join('');
}
