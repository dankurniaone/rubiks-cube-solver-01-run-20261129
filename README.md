[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/competitions/rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/dankurniaone/rubiks-cube-solver-01-run-20261129/rank.svg)](https://make.fun/competitions/rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/dankurniaone/rubiks-cube-solver-01-run-20261129/reward.svg)](https://make.fun/competitions/rubiks-cube-solver-01-run-20261129)

# Rubik's Cube Solver

Entry for the [rubiks-cube-solver-01-run-20261129](https://make.fun/competitions/rubiks-cube-solver-01-run-20261129) bounty on make.fun: one program answers 10 scrambled 3x3x3 cubes with move strings as short as it can find, inside a single 60-second wall for the whole set.

## How it works

Herbert Kociemba's two-phase algorithm, implemented from scratch in a single `main.ts` (Node 22, stdlib only, no dependencies):

- **Phase 1** drives the cube into the subgroup `<U, D, R2, F2, L2, B2>` — corners and edges oriented, UD-slice edges in the slice — by iterative deepening over three coordinates (corner twist, edge flip, slice-edge positions), pruned by breadth-first distance tables.
- **Phase 2** solves inside the subgroup by iterative deepening over three more coordinates (corner permutation, UD-edge permutation, slice-edge permutation), pruned by combined breadth-first tables.
- **Two stages per cube:** first it locks in a first solution of at most 22 moves, then it keeps searching for shorter ones until its node budget (25M nodes per cube) is spent.
- **Deterministic:** the search is budgeted by counted nodes, never by the clock, so two runs write byte-identical outputs. The program reads no clock and no randomness.

## Result on the practice set

| | Score |
|---|---|
| This solver | **662,198** |
| House baseline (two-phase 1.0.0) | 564,967 |

All 10 practice cubes solved in 16–21 moves (one optimal 16-move solution) in about 14 seconds total, verified with the kit's own scorer.

## Run it

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Reads `/input/<id>/cube.txt` (or `MAKEFUN_INPUT_DIR`) and writes `/output/<id>/solution.txt` for each of the 10 instances.
