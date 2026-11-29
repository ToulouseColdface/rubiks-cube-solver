# Rubik's Cube Solver — make.fun bounty entry

A deterministic two-phase (Kociemba-style) Rubik's Cube solver in a single
TypeScript file, written from scratch for the make.fun bounty
[Build the best Rubik's Cube solver, 29 November 2026](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129).

## How it works

- Cubie model (corners + edges) with facelet parsing in Kociemba order.
- Phase 1: IDA* search over twist / flip / slice coordinates into the
  subgroup G1 (all pieces oriented, slice edges in the slice), guided by
  BFS pruning tables built at startup.
- Phase 2: IDA* over corner-permutation / edge-permutation / slice-permutation
  coordinates, using only U, D and half turns, guided by a second pair of
  pruning tables.
- The search is fully deterministic: fixed move order and node-count budgets
  only — no clock, randomness or network — so two runs write identical bytes.
- One run solves all 10 cubes in a few seconds, well inside the 60 s limit.

## Practice results (kit practice set)

- Score **628,966 / 1,000,000** (`grade-local`, two executions, byte-identical)
- Solution lengths: 16, 21, 22, 21, 20, 20, 21, 19, 22, 21 (average 20.3)
- House baseline (two-phase 1.0.0) scores 564,967 on the same set.

## Run

```sh
node main.ts   # reads $MAKEFUN_INPUT_DIR/<id>/cube.txt, writes $MAKEFUN_OUTPUT_DIR/<id>/solution.txt
```

## License

MIT — see `LICENSE`.
