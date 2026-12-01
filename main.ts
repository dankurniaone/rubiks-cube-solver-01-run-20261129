// Rubik's Cube solver for make.fun competition rubiks-cube-solver-01-run-20261129.
//
// One program answers 10 scrambled 3x3x3 cubes (Kociemba facelet strings) with
// move strings as short as it can find in the half-turn metric, inside one 60s
// wall for the whole set. Method: Herbert Kociemba's two-phase algorithm, my
// own implementation from the algorithm's description: phase 1 drives the cube
// into the subgroup <U, D, R2, F2, L2, B2> (edges and corners oriented, the
// UD-slice edges in the slice), phase 2 solves inside that subgroup. Both
// phases are iterative-deepening searches over coordinate move tables, pruned
// by breadth-first distance tables built at start-up. The search is budgeted
// by counted nodes, never by the clock, so two runs write identical bytes.
//
// Measured on the kit's practice set (round 2, 2 Dec 2026): score 666,433
// against the house baseline's 564,967, solutions of 16, 20, 19, 21, 19, 20,
// 20, 19, 20, 20 moves, about 36s of CPU for the set. The round-1 entry
// scored 662,198 with a 25M-node improvement budget; raising it to 40M
// bought one move on i003 and nothing else, and 55M measured 47s of CPU,
// too close to the 60s wall to risk.
//
// Node 22, stdlib only. Run: node main.ts (MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR
// stand in for /input and /output outside the grading container).

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
//
// Faces U, R, F, D, L, B in that order. Corners URF, UFL, ULB, UBR, DFR, DLF,
// DBL, DRB numbered 0..7; edges UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR
// numbered 0..11. A cube is four arrays: cp / co (corners), ep / eo (edges).
// A move number is face * 3 + power: 0 a clockwise quarter turn, 1 a half
// turn, 2 a counter-clockwise quarter turn, as seen looking at the face.

const FACES = 'URFDLB';

// The six face turns. newCubie[to] = oldCubie[perm[to]], and the orientation
// change adds delta[to]. (The quarter-turn cycles of each face, worked out
// from the cube's geometry: a clockwise U sends UBR -> URF, UB -> UR, and so
// on; R and F also twist corners and flip edges as listed.)
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// A fresh solved cube, as plain arrays so the search can copy them cheaply.
function freshCube(): { cp: number[]; co: number[]; ep: number[]; eo: number[] } {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}

// Applies one quarter turn of face f to the cube, in place.
function turnFace(c: { cp: number[]; co: number[]; ep: number[]; eo: number[] }, f: number): void {
  const m = BASIC[f];
  const cp = c.cp, co = c.co, ep = c.ep, eo = c.eo;
  const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
  for (let to = 0; to < 8; to++) {
    const from = m.cp[to];
    ncp[to] = cp[from];
    nco[to] = (co[from] + m.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = m.ep[to];
    nep[to] = ep[from];
    neo[to] = (eo[from] + m.eo[to]) % 2;
  }
  c.cp = ncp; c.co = nco; c.ep = nep; c.eo = neo;
}

// Applies move number m (face * 3 + power) to the cube, in place.
function applyMove(c: { cp: number[]; co: number[]; ep: number[]; eo: number[] }, m: number): void {
  const f = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) turnFace(c, f);
}

function isSolved(c: { cp: number[]; co: number[]; ep: number[]; eo: number[] }): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// ---------------------------------------------------------------- facelets
//
// The 54-letter string: faces U, R, F, D, L, B, nine facelets each, read row
// by row as the face is seen from outside, U up for R, F, L and B, F at the
// bottom of U and at the top of D. Each letter names the face whose centre
// colour the facelet has; the solved cube is U*9 R*9 F*9 D*9 L*9 B*9.

const fIdx = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fIdx('U', 9), fIdx('R', 1), fIdx('F', 3)], [fIdx('U', 7), fIdx('F', 1), fIdx('L', 3)],
  [fIdx('U', 1), fIdx('L', 1), fIdx('B', 3)], [fIdx('U', 3), fIdx('B', 1), fIdx('R', 3)],
  [fIdx('D', 3), fIdx('F', 9), fIdx('R', 7)], [fIdx('D', 1), fIdx('L', 9), fIdx('F', 7)],
  [fIdx('D', 7), fIdx('B', 9), fIdx('L', 7)], [fIdx('D', 9), fIdx('R', 9), fIdx('B', 7)],
];
const EDGE_FACELET = [
  [fIdx('U', 6), fIdx('R', 2)], [fIdx('U', 8), fIdx('F', 2)], [fIdx('U', 4), fIdx('L', 2)], [fIdx('U', 2), fIdx('B', 2)],
  [fIdx('D', 6), fIdx('R', 8)], [fIdx('D', 2), fIdx('F', 8)], [fIdx('D', 4), fIdx('L', 8)], [fIdx('D', 8), fIdx('B', 8)],
  [fIdx('F', 6), fIdx('R', 4)], [fIdx('F', 4), fIdx('L', 6)], [fIdx('B', 6), fIdx('L', 4)], [fIdx('B', 4), fIdx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The cube a facelet string names, or null when it names none a cube can be in.
function cubeFromFacelets(s: string): { cp: number[]; co: number[]; ep: number[]; eo: number[] } | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = freshCube();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

// The facelet string of a cube (used only to double-check a solution locally).
function cubeToFacelets(c: { cp: number[]; co: number[]; ep: number[]; eo: number[] }): string {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

// ---------------------------------------------------------------- coordinates
//
// Phase 1 tracks three coordinates, each closed under every move:
//   twist  corner orientation as a base-3 number over the first 7 corners (3^7)
//   flip   edge orientation as a base-2 number over the first 11 edges (2^11)
//   slice  which 4 of the 12 edge positions hold the UD-slice edges FR, FL,
//          BL, BR, ranked as a 4-subset of 12 (C(12,4) = 495)
// Phase 1 ends when twist = flip = 0 and the slice edges sit in the slice.
// Phase 2 tracks three more, closed under the ten phase-2 moves:
//   cornPerm    the permutation of all 8 corners (8! = 40320)
//   udEdgePerm  the permutation of the 8 non-slice edges among their places (8!)
//   slicePerm   the permutation of the 4 slice edges among the slice (4! = 24)
// A move table maps (coordinate, move) -> coordinate after the move; a
// pruning table maps a coordinate (or a pair) to its breadth-first distance
// to the goal, which lower-bounds the true distance and so prunes the search.

type Cube = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

function cnk(n: number, k: number): number {
  if (n < k || k < 0) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) { s *= i; s /= j; }
  return s;
}

// Factorial number system (Lehmer code) of a permutation of 0..n-1.
function permIndex(perm: number[], n: number): number {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (perm[j] < perm[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}

function permFromIndex(idx: number, n: number): number[] {
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const perm: number[] = [];
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const c = (idx / f) | 0;
    idx -= c * f;
    perm.push(avail.splice(c, 1)[0]);
  }
  return perm;
}

function twistOf(c: Cube): number {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + c.co[i];
  return v;
}

function setTwist(c: Cube, t: number): void {
  let s = 0;
  for (let i = 6; i >= 0; i--) { const o = t % 3; t = (t / 3) | 0; c.co[i] = o; s += o; }
  c.co[7] = (3 - (s % 3)) % 3;
}

function flipOf(c: Cube): number {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i];
  return v;
}

function setFlip(c: Cube, f: number): void {
  let s = 0;
  for (let i = 10; i >= 0; i--) { const o = f % 2; f = (f / 2) | 0; c.eo[i] = o; s += o; }
  c.eo[11] = (2 - (s % 2)) % 2;
}

// Colex rank of the set of positions holding the slice edges (8..11).
function sliceOf(c: Cube): number {
  let idx = 0, k = 0;
  for (let pos = 0; pos < 12; pos++) {
    if (c.ep[pos] >= 8) { idx += cnk(pos, k + 1); k++; }
  }
  return idx;
}

function setSlice(c: Cube, s: number): void {
  const pos: number[] = [0, 0, 0, 0];
  let rem = s;
  for (let k = 3; k >= 0; k--) {
    let p = k;
    while (cnk(p + 1, k + 1) <= rem) p++;
    pos[k] = p;
    rem -= cnk(p, k + 1);
  }
  const isSlice = new Array(12).fill(false);
  for (const p of pos) isSlice[p] = true;
  let sliceEdge = 8, other = 0;
  for (let i = 0; i < 12; i++) c.ep[i] = isSlice[i] ? sliceEdge++ : other++;
}

function cornPermOf(c: Cube): number { return permIndex(c.cp, 8); }
function udEdgePermOf(c: Cube): number { return permIndex(c.ep.slice(0, 8), 8); }
function slicePermOf(c: Cube): number {
  return permIndex([c.ep[8] - 8, c.ep[9] - 8, c.ep[10] - 8, c.ep[11] - 8], 4);
}

// ---------------------------------------------------------------- tables

const N_TWIST = 2187;   // 3^7
const N_FLIP = 2048;    // 2^11
const N_SLICE = 495;    // C(12,4)
const N_CORN = 40320;   // 8!
const N_UDEDGE = 40320; // 8!
const N_SPERM = 24;     // 4!

// Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];

const T: {
  twist: Int32Array; flip: Int32Array; slice: Int32Array;
  corn: Int32Array; udEdge: Int32Array; sPerm: Int32Array;
  pruneTS: Uint8Array; pruneFS: Uint8Array; pruneCS: Uint8Array; pruneES: Uint8Array;
} = {} as never;

// Builds one move table: for every value of a coordinate, the value after
// each of the 18 moves, by applying the moves to a representative cube.
function buildMoveTable(size: number, set: (c: Cube, v: number) => void, get: (c: Cube) => number): Int32Array {
  const table = new Int32Array(size * 18);
  const cube = freshCube();
  for (let i = 0; i < size; i++) {
    set(cube, i);
    for (let face = 0; face < 6; face++) {
      for (let k = 0; k < 3; k++) {
        turnFace(cube, face);
        table[i * 18 + face * 3 + k] = get(cube);
      }
      turnFace(cube, face); // fourth turn restores the representative
    }
  }
  return table;
}

// Builds one phase-2 move table (10 moves only).
function buildMoveTable2(size: number, set: (c: Cube, v: number) => void, get: (c: Cube) => number): Int32Array {
  const table = new Int32Array(size * 10);
  for (let i = 0; i < size; i++) {
    for (let k = 0; k < 10; k++) {
      const probe = freshCube();
      set(probe, i);
      applyMove(probe, MOVES2[k]);
      table[i * 10 + k] = get(probe);
    }
  }
  return table;
}

// Breadth-first distances from `start` over a coordinate pair, following
// `next`. Unreachable states keep 255; every state the search can reach is
// covered.
function buildPrune(size: number, start: number, next: (state: number, move: number) => number, moves: number[]): Uint8Array {
  const table = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  table[start] = 0;
  queue[0] = start;
  let head = 0, tail = 1;
  while (head < tail) {
    const s = queue[head++];
    const d = table[s];
    for (let k = 0; k < moves.length; k++) {
      const ns = next(s, moves[k]);
      if (table[ns] === 255) {
        table[ns] = d + 1;
        queue[tail++] = ns;
      }
    }
  }
  return table;
}

const ALL_MOVES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];

function initTables(): void {
  const setCorn = (c: Cube, v: number): void => { c.cp = permFromIndex(v, 8); };
  const setUd = (c: Cube, v: number): void => {
    const p = permFromIndex(v, 8);
    for (let i = 0; i < 8; i++) c.ep[i] = p[i];
  };
  const setSPerm = (c: Cube, v: number): void => {
    const p = permFromIndex(v, 4);
    for (let i = 0; i < 4; i++) c.ep[8 + i] = p[i] + 8;
  };
  T.twist = buildMoveTable(N_TWIST, setTwist, twistOf);
  T.flip = buildMoveTable(N_FLIP, setFlip, flipOf);
  T.slice = buildMoveTable(N_SLICE, setSlice, sliceOf);
  T.corn = buildMoveTable2(N_CORN, setCorn, cornPermOf);
  T.udEdge = buildMoveTable2(N_UDEDGE, setUd, udEdgePermOf);
  T.sPerm = buildMoveTable2(N_SPERM, setSPerm, slicePermOf);
  // Phase 1: (twist, slice) and (flip, slice) distances under all 18 moves.
  // The solved slice value is N_SLICE - 1: the slice edges sit at positions
  // 8, 9, 10, 11, whose colex rank is C(8,1)+C(9,2)+C(10,3)+C(11,4) = 494,
  // so the breadth-first search roots there, not at index 0.
  const solvedSlice = N_SLICE - 1;
  T.pruneTS = buildPrune(N_TWIST * N_SLICE, solvedSlice, (s, m) => {
    const tw = (s / N_SLICE) | 0, sl = s % N_SLICE;
    return T.twist[tw * 18 + m] * N_SLICE + T.slice[sl * 18 + m];
  }, ALL_MOVES);
  T.pruneFS = buildPrune(N_FLIP * N_SLICE, solvedSlice, (s, m) => {
    const fl = (s / N_SLICE) | 0, sl = s % N_SLICE;
    return T.flip[fl * 18 + m] * N_SLICE + T.slice[sl * 18 + m];
  }, ALL_MOVES);
  // Phase 2: (corner perm, slice perm) and (UD-edge perm, slice perm)
  // distances under the ten phase-2 moves (k indexes MOVES2). Here the
  // solved state is index 0: every permutation at its identity.
  T.pruneCS = buildPrune(N_CORN * N_SPERM, 0, (s, k) => {
    const cp = (s / N_SPERM) | 0, sp = s % N_SPERM;
    return T.corn[cp * 10 + k] * N_SPERM + T.sPerm[sp * 10 + k];
  }, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  T.pruneES = buildPrune(N_UDEDGE * N_SPERM, 0, (s, k) => {
    const ue = (s / N_SPERM) | 0, sp = s % N_SPERM;
    return T.udEdge[ue * 10 + k] * N_SPERM + T.sPerm[sp * 10 + k];
  }, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
}

// ---------------------------------------------------------------- search
//
// Iterative deepening over phase 1 (all 18 moves, no face twice running,
// opposite faces only in the order U D, R L, F B so U D and D U are not both
// tried), and for every phase-1 path that reaches the subgroup, iterative
// deepening over phase 2 (the ten subgroup moves). A solution is kept only
// when it is shorter than the best so far, so the search keeps improving
// until its node budget is spent. Nodes are counted, never the clock.

const faceOf = (m: number): number => (m / 3) | 0;

const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

// Moves allowed after a move of face `last` (6 means "no previous move":
// then every face is allowed, including D, which last - 3 would exclude).
function allowedNext(last: number, moves: number[]): Int8Array {
  const out: number[] = [];
  for (const m of moves) {
    const f = faceOf(m);
    if (last === 6 || (f !== last && f !== last - 3)) out.push(m);
  }
  return Int8Array.from(out);
}
const NEXT1: Int8Array[] = [];
for (let last = 0; last <= 6; last++) NEXT1.push(allowedNext(last, ALL_MOVES));
// NEXT2K holds, per last face, the positions k into MOVES2 that may follow.
const NEXT2K: Int8Array[] = [];
for (let last = 0; last <= 6; last++) {
  const ks: number[] = [];
  for (let k = 0; k < 10; k++) {
    const f = faceOf(MOVES2[k]);
    if (last === 6 || (f !== last && f !== last - 3)) ks.push(k);
  }
  NEXT2K.push(Int8Array.from(ks));
}

// Nodes for the first-solution pass (a first solution costs well under this
// on every practice cube; the cap only guards against a pathological cube),
// and nodes per cube for the improvement pass. The improvement pass spends
// its whole budget on every cube, so this number sets the wall time: 40M
// nodes measures about 34s of CPU for the set on the build machine, inside
// the 60s wall with room to spare. 55M measured 47s, too close to the wall
// to risk on the grader's unknown core speed.
const STAGE1_CAP = 30_000_000;
const STAGE2_BUDGET = 40_000_000;

function solveCube(orig: Cube): number[] | null {
  const twist0 = twistOf(orig);
  const flip0 = flipOf(orig);
  const slice0 = sliceOf(orig);
  const path = new Int8Array(64);
  let best: number[] | null = null;
  let bestLen = 0;
  let spent = 0;
  let stop = false;
  let firstOnly = true;
  let nodeCap = STAGE1_CAP;

  const dist1 = (tw: number, fl: number, sl: number): number =>
    Math.max(T.pruneTS[tw * N_SLICE + sl], T.pruneFS[fl * N_SLICE + sl]);
  const dist2 = (cp: number, ue: number, sp: number): number =>
    Math.max(T.pruneCS[cp * N_SPERM + sp], T.pruneES[ue * N_SPERM + sp]);

  function phase2(depth: number, togo: number, corn: number, ud: number, sp: number, last: number): boolean {
    if (++spent > nodeCap) { stop = true; return false; }
    if (togo === 0) return dist2(corn, ud, sp) === 0;
    if (dist2(corn, ud, sp) > togo) return false;
    const next = NEXT2K[last];
    for (let k = 0; k < next.length; k++) {
      const ki = next[k];
      const m = MOVES2[ki];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, T.corn[corn * 10 + ki], T.udEdge[ud * 10 + ki], T.sPerm[sp * 10 + ki], faceOf(m))) return true;
      if (stop) return false;
    }
    return false;
  }

  // Runs phase 2 from the state the first d1 entries of `path` reach.
  function startPhase2(d1: number): void {
    const c: Cube = { cp: orig.cp.slice(), co: orig.co.slice(), ep: orig.ep.slice(), eo: orig.eo.slice() };
    for (let i = 0; i < d1; i++) applyMove(c, path[i]);
    const corn = cornPermOf(c);
    const ud = udEdgePermOf(c);
    const sp = slicePermOf(c);
    const last = d1 === 0 ? 6 : faceOf(path[d1 - 1]);
    const d2min = dist2(corn, ud, sp);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, corn, ud, sp, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (firstOnly) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth: number, togo: number, tw: number, fl: number, sl: number, last: number): void {
    if (++spent > nodeCap) { stop = true; return; }
    if (togo === 0) {
      // A phase-1 path ending in a subgroup move is redundant: its prefix
      // already reaches the subgroup (subgroup moves keep it there), and the
      // shorter path was tried at a smaller depth.
      if (dist1(tw, fl, sl) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(tw, fl, sl) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1, T.twist[tw * 18 + m], T.flip[fl * 18 + m], T.slice[sl * 18 + m], faceOf(m));
      if (stop) return;
    }
  }

  // One pass: the shortest solution of at most maxLength moves it finds
  // within its node cap; with firstOnly it stops at the first one.
  function pass(maxLength: number, cap: number, first: boolean): number[] | null {
    best = null;
    bestLen = maxLength + 1;
    spent = 0;
    stop = false;
    firstOnly = first;
    nodeCap = cap;
    for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, twist0, flip0, slice0, 6);
    return best;
  }

  // Stage 1: lock in a first solution of at most 22 moves. The fallbacks
  // only exist so a cube no 22-move two-phase solution covers still gets
  // answered; a 30-move solution always exists (phase 1 <= 12, phase 2 <= 18).
  let found = pass(22, STAGE1_CAP, true);
  if (found === null) found = pass(24, STAGE1_CAP, true);
  if (found === null) found = pass(26, STAGE1_CAP, true);
  if (found === null) found = pass(30, STAGE1_CAP, true);
  if (found === null) return null;
  // Stage 2: keep improving while the per-cube budget lasts.
  const improved = pass(found.length - 1, STAGE2_BUDGET, false);
  return improved ?? found;
}

// ---------------------------------------------------------------- driver

const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

initTables();
for (const id of readdirSync(INPUT).sort()) {
  const facelets = readFileSync(join(INPUT, id, 'cube.txt'), 'utf8').trim();
  const cube = cubeFromFacelets(facelets);
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const moves = solveCube(cube);
  mkdirSync(join(OUTPUT, id), { recursive: true });
  writeFileSync(join(OUTPUT, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
}
