// Rubik's Cube solver — Kociemba two-phase, written from scratch.
//
// One program answers all 10 instances of a set in a single run:
//   node main.ts            (reads /input/<id>/cube.txt, writes
//                            /output/<id>/solution.txt)
// MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR override the directories.
//
// Method: phase 1 drives the cube into the subgroup G1 (corners and edges
// oriented, UD-slice edges inside the slice) with any of the 18 face moves;
// phase 2 finishes it from inside G1, where only U/D quarter turns and
// R/L/F/B half turns are allowed. Both phases are IDA* over compact
// coordinates, guided by exact pruning tables built here by BFS.
//
// No lookup data is shipped: the six face turns come from rotating the 3D
// coordinates of the 54 facelets, the cubie move tables follow from turning
// a solved cube, and every coordinate move table and pruning table is
// computed from those at startup.
//
// Determinism: the search stops only on a fixed node budget, never on the
// wall clock (this program never reads the clock), so two runs on the same
// input produce byte-identical output.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ faces
// Faces in Kociemba order, matching the input facelet string.
const FACES = 'URFDLB';
const moveName = (m: number): string =>
  FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// Corner slots URF UFL ULB UBR DFR DLF DBL DRB (0..7) and edge slots
// UR UF UL UB DR DF DL DB FR FL BL BR (0..11). Each entry lists the
// facelet indices of that cubie's home position. Facelet index =
// face * 9 + row * 3 + col, read as the face is seen from outside
// (U up, F at the bottom of U's picture / top of D's).
const CORNER_FACELETS: number[][] = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const CORNER_COLOURS = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_FACELETS: number[][] = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const EDGE_COLOURS = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// ------------------------------------------------------------------ 3D geometry
// Axes: x east (towards R), y up (towards U), z south (towards F).
// A facelet is fixed by its 3D position and its outward normal,
// components in {-1, 0, 1}.
function faceletPosition(f: number, r: number, c: number): number[] {
  switch (f) {
    case 0: return [c - 1, 1, r - 1];     // U: row 0 is the north (B) edge
    case 1: return [1, 1 - r, 1 - c];     // R
    case 2: return [c - 1, 1 - r, 1];     // F
    case 3: return [c - 1, -1, 1 - r];    // D: row 0 is the south (F) edge
    case 4: return [-1, 1 - r, c - 1];    // L
    default: return [1 - c, 1 - r, -1];   // B
  }
}
const FACE_NORMALS: number[][] = [
  [0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1],
];
const cross3 = (a: number[], b: number[]): number[] => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot3 = (a: number[], b: number[]): number =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
// Rotate v by -90 deg about unit axis n: clockwise as seen from outside
// the face whose outward normal is n. Exact integers:
//   v' = -(n x v) + n (n . v).
const rotCW = (n: number[], v: number[]): number[] => {
  const c = cross3(n, v);
  const d = dot3(n, v);
  return [-c[0] + n[0] * d, -c[1] + n[1] * d, -c[2] + n[2] * d];
};
// The inverse rotation (+90 deg): v' = (n x v) + n (n . v).
const rotCCW = (n: number[], v: number[]): number[] => {
  const c = cross3(n, v);
  const d = dot3(n, v);
  return [c[0] + n[0] * d, c[1] + n[1] * d, c[2] + n[2] * d];
};
const vecKey = (v: number[]): string => v[0] + ',' + v[1] + ',' + v[2];

// faceletPerms[f][j] = the facelet whose sticker moves into position j when
// face f turns clockwise once. Facelets off the layer stay where they are.
function buildFaceletPerms(): number[][] {
  const pos: number[][] = [];
  const nor: number[][] = [];
  for (let f = 0; f < 6; f++)
    for (let r = 0; r < 3; r++)
      for (let c = 0; c < 3; c++) {
        pos.push(faceletPosition(f, r, c));
        nor.push(FACE_NORMALS[f]);
      }
  const at = new Map<string, number>();
  for (let i = 0; i < 54; i++) at.set(vecKey(pos[i]) + '|' + vecKey(nor[i]), i);
  const perms: number[][] = [];
  for (let f = 0; f < 6; f++) {
    const n = FACE_NORMALS[f];
    const perm = new Array<number>(54);
    for (let j = 0; j < 54; j++) {
      if (dot3(pos[j], n) !== 1) { perm[j] = j; continue; }
      // The sticker arriving at j comes from the facelet the -90 deg
      // rotation sends to j, i.e. from rotCCW(n, j).
      const src = at.get(vecKey(rotCCW(n, pos[j])) + '|' + vecKey(rotCCW(n, nor[j])))!;
      perm[j] = src;
    }
    perms.push(perm);
  }
  return perms;
}

// ------------------------------------------------------------------ cubies
interface CubieState { cp: number[]; co: number[]; ep: number[]; eo: number[]; }
const solvedState = (): CubieState => ({
  cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
  ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
});
const SOLVED_FACELETS = 'UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB';

// Parse a 54-letter facelet string into cubies. A corner's twist is the
// slot (0..2) holding its U/D-coloured sticker; an edge is flipped when its
// two stickers appear in the opposite order to its home colours.
function parseCube(s: string): CubieState | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedState();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_FACELETS[i];
    let ori = 0;
    while (ori < 3 && s[fl[ori]] !== 'U' && s[fl[ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[fl[(ori + 1) % 3]];
    const col2 = s[fl[(ori + 2) % 3]];
    const j = CORNER_COLOURS.findIndex(
      (cc) => cc[0] === s[fl[ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELETS[i][0]];
    const b = s[EDGE_FACELETS[i][1]];
    let j = EDGE_COLOURS.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOURS.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

// Apply one basic face turn (given as a cubie move) to a cubie state.
// Convention: the cubie now at position i came from position m.cp[i], and
// its orientation gains m.co[i].
function applyTurn(c: CubieState, m: CubieState): CubieState {
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let i = 0; i < 8; i++) {
    cp[i] = c.cp[m.cp[i]];
    co[i] = (c.co[m.cp[i]] + m.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = c.ep[m.ep[i]];
    eo[i] = (c.eo[m.ep[i]] + m.eo[i]) % 2;
  }
  return { cp, co, ep, eo };
}

// The six basic face turns as cubie moves, derived from the 3D facelet
// permutations by turning a solved cube once and reading it back.
function buildBasicTurns(): CubieState[] {
  const perms = buildFaceletPerms();
  const out: CubieState[] = [];
  for (let f = 0; f < 6; f++) {
    const turned = new Array<string>(54);
    for (let j = 0; j < 54; j++) turned[j] = SOLVED_FACELETS[perms[f][j]];
    const c = parseCube(turned.join(''));
    if (c === null) throw new Error('internal: face turn produced no cube');
    out.push(c);
  }
  return out;
}

// The 18 moves (face * 3 + power; power 0 quarter, 1 half, 2 counter-quarter)
// as cubie tables, by composing the basic turns.
const BASIC_TURNS = buildBasicTurns();
const MOVE_CP: number[][] = [];
const MOVE_CO: number[][] = [];
const MOVE_EP: number[][] = [];
const MOVE_EO: number[][] = [];
for (let f = 0; f < 6; f++) {
  for (let p = 0; p < 3; p++) {
    let c = solvedState();
    for (let k = 0; k <= p; k++) c = applyTurn(c, BASIC_TURNS[f]);
    MOVE_CP.push(c.cp); MOVE_CO.push(c.co); MOVE_EP.push(c.ep); MOVE_EO.push(c.eo);
  }
}

// ------------------------------------------------------------------ coordinates
const FACTORIAL = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const CHOOSE: number[][] = [];
for (let n = 0; n <= 12; n++) {
  CHOOSE.push([]);
  for (let k = 0; k <= 4; k++) {
    let s = 1;
    if (k > n) s = 0;
    else {
      const kk = Math.min(k, n - k);
      for (let i = 0; i < kk; i++) s = (s * (n - i)) / (i + 1);
    }
    CHOOSE[n][k] = s;
  }
}

// Corner twist: base-3 digits co[0..6]; co[7] is forced by the sum.
const twistToIndex = (co: number[]): number => {
  let idx = 0;
  for (let i = 6; i >= 0; i--) idx = idx * 3 + co[i];
  return idx;
};
const twistFromIndex = (idx: number): number[] => {
  const co = new Array<number>(8).fill(0);
  let sum = 0;
  for (let i = 0; i < 7; i++) { co[i] = idx % 3; idx = (idx / 3) | 0; sum += co[i]; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
};
// Edge flip: bits eo[0..10]; eo[11] is forced by parity.
const flipToIndex = (eo: number[]): number => {
  let idx = 0;
  for (let i = 10; i >= 0; i--) idx = idx * 2 + eo[i];
  return idx;
};
const flipFromIndex = (idx: number): number[] => {
  const eo = new Array<number>(12).fill(0);
  let sum = 0;
  for (let i = 0; i < 11; i++) { eo[i] = idx % 2; idx = (idx / 2) | 0; sum += eo[i]; }
  eo[11] = sum % 2;
  return eo;
};
// UD-slice position: which 4 of the 12 edge slots hold the slice edges
// (FR FL BL BR, values 8..11). Index = 494 - (colex rank of the four slot
// positions), so the solved state — slice edges in slots 8..11 — is 0.
const sliceToIndex = (ep: number[]): number => {
  let idx = 0;
  let k = 0;
  for (let i = 0; i < 12; i++) {
    if (ep[i] >= 8) { idx += CHOOSE[i][k + 1]; k++; }
  }
  return 494 - idx;
};
const sliceFromIndex = (idx: number): number[] => {
  const ep = new Array<number>(12).fill(-1);
  const slots: number[] = [];
  let rest = 494 - idx;
  for (let k = 3; k >= 0; k--) {
    let p = 11;
    while (CHOOSE[p][k + 1] > rest) p--;
    slots.push(p);
    rest -= CHOOSE[p][k + 1];
  }
  slots.sort((a, b) => a - b);
  let u = 0;
  for (let i = 0; i < 12; i++) {
    if (slots.includes(i)) ep[i] = 8 + slots.indexOf(i);
    else ep[i] = u++;
  }
  return ep;
};
// Permutation index (Lehmer code) of distinct values 0..n-1.
const permToIndex = (a: number[]): number => {
  let idx = 0;
  for (let i = 0; i < a.length; i++) {
    let smaller = 0;
    for (let j = i + 1; j < a.length; j++) if (a[j] < a[i]) smaller++;
    idx += smaller * FACTORIAL[a.length - 1 - i];
  }
  return idx;
};
const permFromIndex = (idx: number, n: number): number[] => {
  const pool = Array.from({ length: n }, (_, i) => i);
  const out: number[] = [];
  for (let i = n; i >= 1; i--) {
    const f = FACTORIAL[i - 1];
    const q = (idx / f) | 0;
    idx -= q * f;
    out.push(pool.splice(q, 1)[0]);
  }
  return out;
};

// ------------------------------------------------------------------ move tables
// Phase 1 (18 moves): twist / flip / slice coordinates.
const TWIST_COUNT = 2187, FLIP_COUNT = 2048, SLICE_COUNT = 495;
const twistMove = new Int16Array(TWIST_COUNT * 18);
const flipMove = new Int16Array(FLIP_COUNT * 18);
const sliceMove = new Int16Array(SLICE_COUNT * 18);
for (let idx = 0; idx < TWIST_COUNT; idx++) {
  const co = twistFromIndex(idx);
  for (let m = 0; m < 18; m++) {
    const nc = new Array<number>(8);
    for (let i = 0; i < 8; i++) nc[i] = (co[MOVE_CP[m][i]] + MOVE_CO[m][i]) % 3;
    twistMove[idx * 18 + m] = twistToIndex(nc);
  }
}
for (let idx = 0; idx < FLIP_COUNT; idx++) {
  const eo = flipFromIndex(idx);
  for (let m = 0; m < 18; m++) {
    const ne = new Array<number>(12);
    for (let i = 0; i < 12; i++) ne[i] = (eo[MOVE_EP[m][i]] + MOVE_EO[m][i]) % 2;
    flipMove[idx * 18 + m] = flipToIndex(ne);
  }
}
for (let idx = 0; idx < SLICE_COUNT; idx++) {
  const ep = sliceFromIndex(idx);
  for (let m = 0; m < 18; m++) {
    const ne = new Array<number>(12);
    for (let i = 0; i < 12; i++) ne[i] = ep[MOVE_EP[m][i]];
    sliceMove[idx * 18 + m] = sliceToIndex(ne);
  }
}

// Phase 2 (10 moves: U U2 U' D D2 D' R2 L2 F2 B2) over corner permutation,
// UD-edge permutation and slice-edge permutation.
const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const CP_COUNT = 40320, EP_COUNT = 40320, SLICE4_COUNT = 24;
const cpMove2 = new Int32Array(CP_COUNT * 10);
const epMove2 = new Int32Array(EP_COUNT * 10);
const sliceMove2 = new Int16Array(SLICE4_COUNT * 10);
for (let idx = 0; idx < CP_COUNT; idx++) {
  const cp = permFromIndex(idx, 8);
  for (let k = 0; k < 10; k++) {
    const m = PHASE2_MOVES[k];
    const nc = new Array<number>(8);
    for (let i = 0; i < 8; i++) nc[i] = cp[MOVE_CP[m][i]];
    cpMove2[idx * 10 + k] = permToIndex(nc);
  }
}
for (let idx = 0; idx < EP_COUNT; idx++) {
  const ep = permFromIndex(idx, 8).concat([8, 9, 10, 11]);
  for (let k = 0; k < 10; k++) {
    const m = PHASE2_MOVES[k];
    const ne = new Array<number>(12);
    for (let i = 0; i < 12; i++) ne[i] = ep[MOVE_EP[m][i]];
    epMove2[idx * 10 + k] = permToIndex(ne.slice(0, 8));
  }
}
for (let idx = 0; idx < SLICE4_COUNT; idx++) {
  const ep = [0, 1, 2, 3, 4, 5, 6, 7].concat(permFromIndex(idx, 4).map((v) => v + 8));
  for (let k = 0; k < 10; k++) {
    const m = PHASE2_MOVES[k];
    const ne = new Array<number>(12);
    for (let i = 0; i < 12; i++) ne[i] = ep[MOVE_EP[m][i]];
    sliceMove2[idx * 10 + k] = permToIndex(ne.slice(8, 12).map((v) => v - 8));
  }
}

// ------------------------------------------------------------------ pruning tables
// Breadth-first search over a combined coordinate; dist[state] is the exact
// minimum number of moves to the solved coordinate. 255 = unvisited.
function bfsPrune(
  nStates: number, nMoves: number,
  next: (state: number, move: number) => number,
): Uint8Array {
  const dist = new Uint8Array(nStates).fill(255);
  const queue = new Int32Array(nStates);
  let head = 0, tail = 0;
  dist[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++];
    const d = dist[s] + 1;
    for (let m = 0; m < nMoves; m++) {
      const ns = next(s, m);
      if (dist[ns] === 255) {
        dist[ns] = d;
        queue[tail++] = ns;
      }
    }
  }
  return dist;
}
const twistSlicePrune = bfsPrune(TWIST_COUNT * SLICE_COUNT, 18, (s, m) => {
  const tw = (s / SLICE_COUNT) | 0, sl = s % SLICE_COUNT;
  return twistMove[tw * 18 + m] * SLICE_COUNT + sliceMove[sl * 18 + m];
});
const flipSlicePrune = bfsPrune(FLIP_COUNT * SLICE_COUNT, 18, (s, m) => {
  const fl = (s / SLICE_COUNT) | 0, sl = s % SLICE_COUNT;
  return flipMove[fl * 18 + m] * SLICE_COUNT + sliceMove[sl * 18 + m];
});
const cpSlicePrune = bfsPrune(CP_COUNT * SLICE4_COUNT, 10, (s, k) => {
  const cp = (s / SLICE4_COUNT) | 0, sl = s % SLICE4_COUNT;
  return cpMove2[cp * 10 + k] * SLICE4_COUNT + sliceMove2[sl * 10 + k];
});
const epSlicePrune = bfsPrune(EP_COUNT * SLICE4_COUNT, 10, (s, k) => {
  const ep = (s / SLICE4_COUNT) | 0, sl = s % SLICE4_COUNT;
  return epMove2[ep * 10 + k] * SLICE4_COUNT + sliceMove2[sl * 10 + k];
});

// ------------------------------------------------------------------ search
// One node-counted two-phase loop, per cube:
//
//   for d1 = 0, 1, 2, ... while d1 < bestLen:
//       phase-1 DFS to exactly d1 moves; at every solution, run phase 2
//   phase 2: iterative deepening from its lower bound, while d1 + d2 <
//       bestLen; its DFS accepts only at exactly d2 moves, so the first
//       success is the endpoint's shortest completion.
//
// The only cut-off is a fixed node budget (a plain counter and a stop flag,
// never the clock), so two runs on the same input are byte-identical.
//
// Move restrictions, precomputed per previous face (6 = no previous move):
// the same face never repeats, and for an opposite pair (U,D) (R,L) (F,B)
// only the "second face first" order is tried, since opposite-face moves
// commute. A phase-1 solution whose last move is itself a phase-2 move is
// skipped: its prefix is a shorter phase-1 solution and the move is tried
// again as the first phase-2 move there.
const PHASE2_FACES = PHASE2_MOVES.map((m) => (m / 3) | 0);
const IS_PHASE2_MOVE = new Uint8Array(18);
for (const m of PHASE2_MOVES) IS_PHASE2_MOVE[m] = 1;
const ALLOWED1: number[][] = [];
const ALLOWED2: number[][] = [];
for (let last = 0; last <= 6; last++) {
  const a1: number[] = [];
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (last < 6 && (f === last || (last < 3 && f === last + 3))) continue;
    a1.push(m);
  }
  ALLOWED1.push(a1);
  const a2: number[] = [];
  for (let k = 0; k < 10; k++) {
    const f = PHASE2_FACES[k];
    if (last < 6 && (f === last || (last < 3 && f === last + 3))) continue;
    a2.push(k);
  }
  ALLOWED2.push(a2);
}

// Merge adjacent moves on the same face (the phase-1/phase-2 boundary can
// put two on one face) and drop cancelling pairs. Powers are quarter turns:
// quarter = 1, half = 2, counter-quarter = 3, so the sum is taken mod 4.
function simplifyMoves(moves: number[]): number[] {
  const powerOf = (m: number): number => (m % 3) + 1; // 1, 2, 3
  const moveOf = (face: number, p: number): number => face * 3 + (p - 1);
  let out: number[] = moves.slice();
  let changed = true;
  while (changed) {
    changed = false;
    const next: number[] = [];
    for (const m of out) {
      const last = next[next.length - 1];
      if (last !== undefined && ((last / 3) | 0) === ((m / 3) | 0)) {
        const sum = (powerOf(last) + powerOf(m)) % 4;
        next.pop();
        if (sum !== 0) next.push(moveOf((m / 3) | 0, sum));
        changed = true;
      } else {
        next.push(m);
      }
    }
    out = next;
  }
  return out;
}

// ------------------------------------------------------------------ per-cube solve
// Node budget per cube. The whole set has 60 s of wall for 10 cubes; the
// budget below is set from measured node throughput so the run stays well
// inside it on a 1-CPU container.
const NODES_PER_CUBE = 30_000_000;

function solveCube(cube: CubieState): number[] {
  let spent = 0;
  let stopped = false;
  let best: number[] | null = null;
  let bestLen = 23; // one past the 22-move ceiling of the house baseline
  const path = new Int8Array(64);

  const twist0 = twistToIndex(cube.co);
  const flip0 = flipToIndex(cube.eo);
  const slice0 = sliceToIndex(cube.ep);

  const lowerBound1 = (fl: number, tw: number, sl: number): number =>
    Math.max(flipSlicePrune[fl * SLICE_COUNT + sl], twistSlicePrune[tw * SLICE_COUNT + sl]);
  const lowerBound2 = (cp: number, ep: number, sl: number): number =>
    Math.max(cpSlicePrune[cp * SLICE4_COUNT + sl], epSlicePrune[ep * SLICE4_COUNT + sl]);

  // Phase-2 coordinates of the state reached by path[0..d1): apply the
  // phase-1 moves to the cube's corner/edge permutations in scratch arrays.
  const cpWork = new Array<number>(8);
  const epWork = new Array<number>(12);
  const cpTmp = new Array<number>(8);
  const epTmp = new Array<number>(12);
  const endpointCoords = (d1: number): [number, number, number] => {
    for (let i = 0; i < 8; i++) cpWork[i] = cube.cp[i];
    for (let i = 0; i < 12; i++) epWork[i] = cube.ep[i];
    for (let j = 0; j < d1; j++) {
      const m = path[j];
      for (let i = 0; i < 8; i++) cpTmp[i] = cpWork[MOVE_CP[m][i]];
      for (let i = 0; i < 12; i++) epTmp[i] = epWork[MOVE_EP[m][i]];
      for (let i = 0; i < 8; i++) cpWork[i] = cpTmp[i];
      for (let i = 0; i < 12; i++) epWork[i] = epTmp[i];
    }
    return [
      permToIndex(cpWork),
      permToIndex(epWork.slice(0, 8)),
      permToIndex(epWork.slice(8, 12).map((v) => v - 8)),
    ];
  };

  // Phase 2: depth-first search for a completion of exactly `togo` moves.
  // Returns true as soon as one is found; path[depth..] holds its moves.
  function phase2(
    depth: number, togo: number,
    cp: number, ep: number, sl: number, lastFace: number,
  ): boolean {
    if (++spent > NODES_PER_CUBE) { stopped = true; return false; }
    if (togo === 0) return cp === 0 && ep === 0 && sl === 0;
    if (lowerBound2(cp, ep, sl) > togo) return false;
    const allowed = ALLOWED2[lastFace];
    for (let k = 0; k < allowed.length; k++) {
      const idx = allowed[k];
      path[depth] = PHASE2_MOVES[idx];
      if (phase2(
        depth + 1, togo - 1,
        cpMove2[cp * 10 + idx], epMove2[ep * 10 + idx],
        sliceMove2[sl * 10 + idx], PHASE2_FACES[idx])) return true;
      if (stopped) return false;
    }
    return false;
  }

  // Complete one phase-1 solution of length d1: iterative deepening over
  // the phase-2 length from its lower bound, while the total can still
  // beat the incumbent. The first success is that endpoint's shortest
  // completion, so it is recorded and the search moves on.
  function runPhase2(d1: number): void {
    const [cp, ep, sl] = endpointCoords(d1);
    const lastFace = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    for (let d2 = lowerBound2(cp, ep, sl); d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, cp, ep, sl, lastFace)) {
        const sol = simplifyMoves(Array.from(path.subarray(0, d1 + d2)));
        best = sol;
        bestLen = sol.length;
        return;
      }
      if (stopped) return;
    }
  }

  // Phase 1: depth-first search for solutions of exactly `togo` moves.
  function phase1(
    depth: number, togo: number,
    fl: number, tw: number, sl: number, lastFace: number,
  ): void {
    if (++spent > NODES_PER_CUBE) { stopped = true; return; }
    if (togo === 0) {
      if (lowerBound1(fl, tw, sl) === 0) {
        const last = depth === 0 ? -1 : path[depth - 1];
        if (last === -1 || !IS_PHASE2_MOVE[last]) runPhase2(depth);
      }
      return;
    }
    if (lowerBound1(fl, tw, sl) > togo) return;
    const allowed = ALLOWED1[lastFace];
    for (let k = 0; k < allowed.length; k++) {
      const m = allowed[k];
      path[depth] = m;
      phase1(
        depth + 1, togo - 1,
        flipMove[fl * 18 + m], twistMove[tw * 18 + m],
        sliceMove[sl * 18 + m], (m / 3) | 0);
      if (stopped) return;
    }
  }

  // Iterative deepening over the phase-1 depth. As the incumbent improves,
  // the loop bound shrinks; the node budget is the real stop.
  for (let d1 = 0; d1 < bestLen && !stopped; d1++) {
    phase1(0, d1, flip0, twist0, slice0, 6);
  }
  if (best === null) {
    // Should not happen: a first solution is normally found within a few
    // hundred thousand nodes. Retry once with a fresh budget and a wider
    // ceiling, so the cube is still answered.
    spent = 0;
    stopped = false;
    bestLen = 27;
    for (let d1 = 0; d1 < bestLen && !stopped; d1++) {
      phase1(0, d1, flip0, twist0, slice0, 6);
    }
  }
  if (best === null) throw new Error('no solution found');
  return best;
}

// ------------------------------------------------------------------ driver
const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

for (const id of readdirSync(INPUT_DIR).sort()) {
  const cube = parseCube(readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim());
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const moves = solveCube(cube);
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
