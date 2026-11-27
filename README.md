# Diff two texts faster — make.fun entry

A fast, dependency-free drop-in for makefun-diff 1.0.0 (make.fun's own line
diff, derived from jsdiff 9.0.0's Myers line diff), for the
`diff-speed-01-run-20261126` competition.

`run(input)` in `solve.js` returns exactly what makefun-diff 1.0.0's
`diffPatch` returns for `{ old, new }`: the `makefun-diff/1` patch, Myers's
greedy search with the deletion-preference tie-break, prefix/suffix
trimming, 3 lines of context, hunks sharing runs at most 6 kept lines apart,
and `%` lines for lines with no trailing newline. It is only faster: lines
are interned to integers once, the search keeps its diagonals in flat
`Int32Array` rounds with no per-step objects, and the script is rebuilt by
walking those rounds back from the end.

`main.ts` is the driver the harness runs: it reads `/input/cases.json`,
answers each case with `run`, and writes `/output/answers.json`, all
synchronously.

## Verify

Checked before submission: `solve.js` output is byte-for-byte identical
to the house baseline's `diffPatch` on all 4 practice cases and on 90+
adversarial cases (empty texts, no trailing newline, `\r` inside lines,
identical texts, single-line texts, moved blocks, repeated-line runs,
random small cases), and `node cli/makefun.mjs grade-local` on the kit
scores 4/4. Locally about 3.5x faster than the baseline over the practice
cases.
