[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/szh1113/rubiks-cube-solver-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/szh1113/rubiks-cube-solver-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

# Rubik's Cube Solver — Two-Phase

A from-scratch implementation of Kociemba's two-phase algorithm that solves
scrambled 3×3×3 cubes in the half-turn metric. It reads
`/input/<id>/cube.txt` (a 54-letter facelet string) and writes
`/output/<id>/solution.txt` (space-separated moves) for every instance in
the set. Single file, no dependencies, no network, no lookup data shipped:
every table is computed at startup.

## Algorithm

**Representation.** The cube is kept as corner/edge permutations and
orientations. The six face turns are not hard-coded: they are derived from
rotating the 3D coordinates of the 54 facelets (a clockwise turn is a −90°
rotation about the face normal), applied to a solved cube and read back as
cubies. The 18 moves are compositions of those six turns.

**Coordinates.** Phase 1 tracks corner twist (3⁷ = 2187), edge flip
(2¹¹ = 2048) and the UD-slice position (C(12,4) = 495). Phase 2 tracks the
corner permutation (8!), the UD-edge permutation (8!) and the slice-edge
permutation (4!). Move tables for every coordinate are built from the cubie
move tables, and exact pruning tables are built for
(twist, slice), (flip, slice), (corner perm, slice perm) and
(edge perm, slice perm) by breadth-first search.

**Search.** Phase 1 is iterative deepening over its depth; at every
solution it runs phase 2, itself iterative deepening from its lower bound
while the total can still beat the incumbent. Both searches are IDA* guided
by the pruning tables, with the usual move restrictions (no repeated face,
and only one order for commuting opposite faces), and a phase-1 solution
whose last move is already a phase-2 move is skipped as redundant. A final
pass merges adjacent same-face moves across the phase boundary.

**Determinism.** The only cut-off is a fixed node budget (30,000,000 search
nodes per cube). The program never reads the wall clock, so two runs on the
same input produce byte-identical output — verified on the practice set
(`grade-local` runs the entry twice and compares).

## Practice-set results

Scored with the kit's scorer on the practice set (10 cubes, par = scramble
length − 2). Total **667,388**; the house baseline (two-phase 1.0.0) scores
**585,405** on the same set.

| instance | scramble | par | moves | points |
|----------|----------|-----|-------|--------|
| i001 | 18 | 16 | 20 | 712,000 |
| i002 | 16 | 14 | 20 | 592,000 |
| i003 | 17 | 15 | 20 | 650,000 |
| i004 | 16 | 14 | 20 | 592,000 |
| i005 | 18 | 16 | 19 | 767,313 |
| i006 | 16 | 14 | 20 | 592,000 |
| i007 | 18 | 16 | 21 | 664,399 |
| i008 | 17 | 15 | 18 | 755,556 |
| i009 | 17 | 15 | 19 | 698,615 |
| i010 | 17 | 15 | 20 | 650,000 |

Average 19.7 moves. Runtime for the whole 10-cube set is about 18 s on
this machine including ~2 s of table building, well inside the 60 s wall
budget; all 10 instances answered.

## Run locally

```sh
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Node 22+ runs the file directly (erasable TypeScript syntax only).
