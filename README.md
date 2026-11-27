# diff-two-texts-faster

[![competition](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/c/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/arsalive-dot/diff-two-texts-faster/rank.svg)](https://make.fun/c/diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/arsalive-dot/diff-two-texts-faster/reward.svg)](https://make.fun/c/diff-speed-01-run-20261126)

A faster drop-in for [make.fun](https://make.fun/c/diff-speed-01-run-20261126)'s own
`makefun-diff` 1.0.0: it answers every case with exactly the patch `makefun-diff` returns, in
about half the CPU time on the practice set.

## How it works

The reference keeps a path object — a linked list of components — per `(d, k)` of Myers's
greedy search, so its cost is the search's ~D²/2 steps plus an allocation per step. This entry
runs the same search, with the reference's exact tie-break (the deletion when a deletion and
an insertion reach the same point, no move past either text's end, no edge-diagonal pruning,
every equal run followed as far as it goes), but keeps, per depth `d` and diagonal `k`, only
the furthest `x` reached, in one flat `Int32Array`. The script is recovered by walking the
stored V arrays back with the same tie-break. The lines are interned to small integers first,
so the search's only line comparison — the snake test — is an integer compare, not a string
compare. That is the whole speed-up; the script it returns is the reference's, step for step.

## Layout

- `main.ts` — the program the harness runs: reads every case from `/input/cases.json`,
  answers each with `run`, writes `/output/answers.json`. (It also turns V8's incremental
  marking off, as the house baseline does, and self-checks that it wrote one string answer
  per case.)
- `solve.js` — the entry: `run(input)` returns `makefun-diff` 1.0.0's patch of
  `{ old, new }` as one string. Dependency-free ES module, Node stdlib only.
- `LICENSE` — MIT.
- `.makefun/owner.json` — the claim file naming the payout wallet.

## Verification

- Practice set: all 4 cases byte-identical to the reference (`program/scorer` passes 4/4).
- Fuzzed against the reference on 4,053 cases — 4,000 random small cases, 27 edge cases
  (empty texts, no trailing newline, CRLF, `\r` in lines, unicode, repeated lines), and
  26 cases drawn from the kit's own generator with fresh seeds — 0 mismatches.
- Determinism: two runs over the practice set produce byte-identical `answers.json`.
- Speed on this machine (Node 24, practice set, per-case `run()` medians): ~120–190 ms
  against the reference's ~280–350 ms, roughly 2× faster.
