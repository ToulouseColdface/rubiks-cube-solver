// Rubik's Cube solver for make.fun — build the best Rubik's Cube solver, 29 Nov 2026.
// My own two-phase (Kociemba) implementation, written for this bounty.
// One program answers 10 scrambled cubes, as short as it can in the half-turn metric.
// Deterministic: fixed move order, fixed node budgets, no clock, no randomness, no network.
//
// v2: much larger fixed node budgets (phase 1 up to 50M nodes per cube, 50k phase-1
// solutions per depth, phase 2 up to 30M nodes) so the search uses most of the 60 s
// wall instead of ~4 s. Practice score 670078 (v1: 628966), avg 19.3 moves (v1: 20.3).
// Still two-phase: its ceiling is ~18-19 moves average; the top entries (~16.5) need
// a true optimal solver, which is a bigger project than this round.
//
// Cube model: corners URF UFL ULB UBR DFR DLF DBL DRB (0..7), edges
// UR UF UL UB DR DF DL DB FR FL BL BR (0..11). A facelet string is Kociemba order
// U R F D L B, 9 facelets a face, read row by row from outside the cube.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---- basic clockwise face turns: corner/edge permutation + orientation deltas ----
const CP = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];
// 18 moves: face order U R F D L B, each as quarter, half, counter-quarter.
const FACES = 'URFDLB';
export const MOVE_NAMES = [];
for (let f = 0; f < 6; f++) for (const s of ['', '2', "'"]) MOVE_NAMES.push(FACES[f] + s);
// moveCubie[m] = {cp, co, ep, eo} for move m (0..17), built by composing base turns.
function composeMove(a, b) {
  // apply a, then b. new arrays: pos i takes cubie from a.cp[b.cp[i]] etc.
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = a.cp[b.cp[i]]; co[i] = (a.co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = a.ep[b.ep[i]]; eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2; }
  return { cp, co, ep, eo };
}
export const MOVES = [];
for (let f = 0; f < 6; f++) {
  const base = { cp: CP[f], co: CO[f], ep: EP[f], eo: EO[f] };
  const half = composeMove(base, base);
  const inv = composeMove(half, base);
  MOVES.push(base, half, inv);
}
const MOVE_FACE = MOVES.map((_, m) => (m / 3) | 0);
// Phase-2 moves: U U2 U' D D2 D' R2 L2 F2 B2 (indices into MOVES).
const P2_MOVES = [0, 1, 2, 9, 10, 11, 13, 16, 7, 4];
// Facelet positions: face index in 'URFDLB', n is 1..9 row-major from outside.
const FIDX = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [FIDX('U', 9), FIDX('R', 1), FIDX('F', 3)],
  [FIDX('U', 7), FIDX('F', 1), FIDX('L', 3)],
  [FIDX('U', 1), FIDX('L', 1), FIDX('B', 3)],
  [FIDX('U', 3), FIDX('B', 1), FIDX('R', 3)],
  [FIDX('D', 3), FIDX('F', 9), FIDX('R', 7)],
  [FIDX('D', 1), FIDX('L', 9), FIDX('F', 7)],
  [FIDX('D', 7), FIDX('B', 9), FIDX('L', 7)],
  [FIDX('D', 9), FIDX('R', 9), FIDX('B', 7)],
];
const EDGE_FACELET = [
  [FIDX('U', 6), FIDX('R', 2)],
  [FIDX('U', 8), FIDX('F', 2)],
  [FIDX('U', 4), FIDX('L', 2)],
  [FIDX('U', 2), FIDX('B', 2)],
  [FIDX('D', 6), FIDX('R', 8)],
  [FIDX('D', 2), FIDX('F', 8)],
  [FIDX('D', 4), FIDX('L', 8)],
  [FIDX('D', 8), FIDX('B', 8)],
  [FIDX('F', 6), FIDX('R', 4)],
  [FIDX('F', 4), FIDX('L', 6)],
  [FIDX('B', 6), FIDX('L', 4)],
  [FIDX('B', 4), FIDX('R', 6)],
];
const CORNER_COLORS = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLORS = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
// Primary colour of each cubie: the U/D colour for U/D cubies, else the F/B colour.
function cornerPrimary(c) { return CORNER_COLORS[c][0] === 'U' || CORNER_COLORS[c][0] === 'D' ? CORNER_COLORS[c][0] : CORNER_COLORS[c][1]; }
function edgePrimary(c) { return EDGE_COLORS[c][0] === 'U' || EDGE_COLORS[c][0] === 'D' ? EDGE_COLORS[c][0] : EDGE_COLORS[c][0] === 'F' || EDGE_COLORS[c][0] === 'B' ? EDGE_COLORS[c][0] : EDGE_COLORS[c][1]; }

// Parse a 54-letter facelet string into cubie arrays. Throws on a bad string.
export function parseFacelets(s) {
  if (s.length !== 54) throw new Error('facelet string is not 54 long');
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  for (let pos = 0; pos < 8; pos++) {
    const fl = CORNER_FACELET[pos].map((i) => s[i]).join('');
    let cubie = -1;
    for (let c = 0; c < 8; c++) {
      const cols = CORNER_COLORS[c];
      if ([...cols].every((ch) => fl.includes(ch))) { cubie = c; break; }
    }
    if (cubie < 0) throw new Error('bad corner at ' + pos);
    cp[pos] = cubie;
    const prim = cornerPrimary(cubie);
    const at = fl.indexOf(prim);
    // Orientation is the index of the U/D colour among the three facelets.
    co[pos] = at;
  }
  for (let pos = 0; pos < 12; pos++) {
    const fl = EDGE_FACELET[pos].map((i) => s[i]).join('');
    let cubie = -1;
    for (let c = 0; c < 12; c++) {
      const cols = EDGE_COLORS[c];
      if ([...cols].every((ch) => fl.includes(ch))) { cubie = c; break; }
    }
    if (cubie < 0) throw new Error('bad edge at ' + pos);
    ep[pos] = cubie;
    const prim = edgePrimary(cubie);
    eo[pos] = fl[0] === prim ? 0 : 1;
  }
  return { cp, co, ep, eo };
}
// Cubie state back to a facelet string (for testing only).
export function toFacelets(st) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let pos = 0; pos < 8; pos++) {
    const cols = CORNER_COLORS[st.cp[pos]];
    const fl = CORNER_FACELET[pos];
    // Colour n sits on facelet (n + co) % 3, so facelet j holds cols[(j - co + 3) % 3].
    for (let j = 0; j < 3; j++) out[fl[j]] = cols[(j - st.co[pos] + 3) % 3];
  }
  for (let pos = 0; pos < 12; pos++) {
    const cols = EDGE_COLORS[st.ep[pos]];
    const fl = EDGE_FACELET[pos];
    out[fl[0]] = st.eo[pos] === 0 ? cols[0] : cols[1];
    out[fl[1]] = st.eo[pos] === 0 ? cols[1] : cols[0];
  }
  return out.join('');
}
export function applyMove(st, m) {
  const mv = MOVES[m];
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = st.cp[mv.cp[i]]; co[i] = (st.co[mv.cp[i]] + mv.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = st.ep[mv.ep[i]]; eo[i] = (st.eo[mv.ep[i]] + mv.eo[i]) % 2; }
  return { cp, co, ep, eo };
}
export function isSolved(st) {
  for (let i = 0; i < 8; i++) if (st.cp[i] !== i || st.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (st.ep[i] !== i || st.eo[i] !== 0) return false;
  return true;
}
function cloneState(st) { return { cp: st.cp.slice(), co: st.co.slice(), ep: st.ep.slice(), eo: st.eo.slice() }; }
export const SOLVED = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };

// ---- coordinates ----
// twist: corner orientations of corners 0..6 in base 3 (corner 7 is determined).
// flip: edge orientations of edges 0..10 in base 2. slice: which 4 of the 12 edge
// positions hold the middle-slice edges (FR FL BL BR), as a combination index.
// cornerPerm / edgePerm: Lehmer code of the permutation. slicePerm: Lehmer code of
// the middle-slice edges' order among the slice positions.
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const C4 = [
  [1, 0, 0, 0, 0], [1, 1, 0, 0, 0], [1, 2, 1, 0, 0], [1, 3, 3, 1, 0],
  [1, 4, 6, 4, 1], [1, 5, 10, 10, 5], [1, 6, 15, 20, 15], [1, 7, 21, 35, 35],
  [1, 8, 28, 56, 70], [1, 9, 36, 84, 126], [1, 10, 45, 120, 210], [1, 11, 55, 165, 330],
  [1, 12, 66, 220, 495],
];
function combIndex(pos) {
  // pos: sorted array of 4 distinct positions in 0..11.
  return C4[pos[0]][1] + C4[pos[1]][2] + C4[pos[2]][3] + C4[pos[3]][4];
}
function combDecode(idx) {
  const pos = [0, 0, 0, 0];
  let rem = idx;
  let p = 11;
  for (let k = 4; k >= 1; k--) {
    while (C4[p][k] > rem) p--;
    pos[k - 1] = p;
    rem -= C4[p][k];
    p--;
  }
  return pos;
}
function twistEncode(co) {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}
function twistDecode(t, co) {
  let s = 0;
  for (let i = 0; i < 7; i++) { co[i] = t % 3; s += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (s % 3)) % 3;
}
function flipEncode(eo) {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + eo[i];
  return f;
}
function flipDecode(f, eo) {
  let s = 0;
  for (let i = 0; i < 11; i++) { eo[i] = f % 2; s += eo[i]; f = (f / 2) | 0; }
  eo[11] = s % 2;
}
function sliceEncode(ep) {
  // The slice coordinate: 0 when the four slice edges sit in the slice
  // (positions 8..11), i.e. the cube is in G1 as far as edges go. The raw
  // combination index is 494 there, so the coordinate is 494 minus it.
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return 494 - combIndex(pos);
}
function lehmerEncode(p, n) {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
function lehmerDecode(idx, n, out) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0;
    out[i] = avail[q];
    avail.splice(q, 1);
    idx -= q * f;
  }
}
// ---- coordinate move tables (built once at startup) ----
const TWIST_MOVE = new Int32Array(2187 * 18);
const FLIP_MOVE = new Int32Array(2048 * 18);
const SLICE_MOVE = new Int32Array(495 * 18);
const CP_MOVE = new Int32Array(40320 * 10); // phase-2 moves only
const EP_MOVE = new Int32Array(40320 * 10);
const SP_MOVE = new Int32Array(24 * 10);
function buildMoveTables() {
  const co = new Array(8); const co2 = new Array(8);
  for (let t = 0; t < 2187; t++) {
    twistDecode(t, co);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      for (let i = 0; i < 8; i++) co2[i] = (co[mv.cp[i]] + mv.co[i]) % 3;
      TWIST_MOVE[t * 18 + m] = twistEncode(co2);
    }
  }
  const eo = new Array(12); const eo2 = new Array(12);
  for (let f = 0; f < 2048; f++) {
    flipDecode(f, eo);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      for (let i = 0; i < 12; i++) eo2[i] = (eo[mv.ep[i]] + mv.eo[i]) % 2;
      FLIP_MOVE[f * 18 + m] = flipEncode(eo2);
    }
  }
  for (let s = 0; s < 495; s++) {
    const pos = combDecode(494 - s);
    let mask = 0;
    for (const p of pos) mask |= 1 << p;
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      let nmask = 0;
      for (let i = 0; i < 12; i++) if (mask & (1 << mv.ep[i])) nmask |= 1 << i;
      const npos = [];
      for (let i = 0; i < 12; i++) if (nmask & (1 << i)) npos.push(i);
      SLICE_MOVE[s * 18 + m] = 494 - combIndex(npos);
    }
  }
  const p8 = new Array(8); const p82 = new Array(8);
  for (let c = 0; c < 40320; c++) {
    lehmerDecode(c, 8, p8);
    for (let k = 0; k < 10; k++) {
      const mv = MOVES[P2_MOVES[k]];
      for (let i = 0; i < 8; i++) p82[i] = p8[mv.cp[i]];
      CP_MOVE[c * 10 + k] = lehmerEncode(p82, 8);
    }
  }
  for (let e = 0; e < 40320; e++) {
    lehmerDecode(e, 8, p8);
    for (let k = 0; k < 10; k++) {
      const mv = MOVES[P2_MOVES[k]];
      for (let i = 0; i < 8; i++) p82[i] = p8[mv.ep[i]];
      EP_MOVE[e * 10 + k] = lehmerEncode(p82, 8);
    }
  }
  const p4 = new Array(4); const p42 = new Array(4);
  for (let s = 0; s < 24; s++) {
    lehmerDecode(s, 4, p4);
    for (let k = 0; k < 10; k++) {
      const mv = MOVES[P2_MOVES[k]];
      for (let i = 0; i < 4; i++) p42[i] = p4[mv.ep[8 + i] - 8];
      SP_MOVE[s * 10 + k] = lehmerEncode(p42, 4);
    }
  }
}
// ---- pruning tables: BFS depths from solved, Int8Array, -1 = unreached ----
// States are pairs (a, b) indexed a * sizeB + b; each state's (a, b) is decoded
// once, then all moves expand from the two component move tables.
function bfsPrune(sizeA, sizeB, nMoves, moveA, moveB) {
  const size = sizeA * sizeB;
  const depth = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  depth[0] = 0;
  queue[0] = 0;
  let head = 0; let tail = 1;
  while (head < tail) {
    const s = queue[head++];
    const a = (s / sizeB) | 0;
    const b = s % sizeB;
    const d = depth[s] + 1;
    const aBase = a * nMoves;
    const bBase = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ns = moveA[aBase + m] * sizeB + moveB[bBase + m];
      if (depth[ns] < 0) { depth[ns] = d; queue[tail++] = ns; }
    }
  }
  return depth;
}
let P1_FS; // flip*495 + slice
let P1_TS; // twist*495 + slice
let P2_CS; // cornerPerm*24 + slicePerm
let P2_ES; // edgePerm*24 + slicePerm
function buildPruningTables() {
  P1_FS = bfsPrune(2048, 495, 18, FLIP_MOVE, SLICE_MOVE);
  P1_TS = bfsPrune(2187, 495, 18, TWIST_MOVE, SLICE_MOVE);
  P2_CS = bfsPrune(40320, 24, 10, CP_MOVE, SP_MOVE);
  P2_ES = bfsPrune(40320, 24, 10, EP_MOVE, SP_MOVE);
}

// ---- search ----
// Node budgets are counts, never the clock, so two runs write identical bytes.
const P1_DEPTH_CAP = 50000000;
const P1_TOTAL_CAP = 50000000;
const P2_TOTAL_CAP = 30000000;
const P2_PER_STATE_CAP = 500000;
const P1_SOLUTIONS_PER_DEPTH = 50000;

function h1(twist, flip, slice) {
  const a = P1_FS[flip * 495 + slice];
  const b = P1_TS[twist * 495 + slice];
  return a > b ? a : b;
}
function h2(cp, ep, sp) {
  const a = P2_CS[cp * 24 + sp];
  const b = P2_ES[ep * 24 + sp];
  return a > b ? a : b;
}
function opposite(a, b) {
  return (a === 0 && b === 3) || (a === 3 && b === 0) || (a === 1 && b === 4) || (a === 4 && b === 1) || (a === 2 && b === 5) || (a === 5 && b === 2);
}
// Phase-1 DFS. Calls onSolution(seq) for each G1 state reached within maxDepth.
// Returns the number of solutions found; stops early when nodeCap is spent.
function phase1Search(twist, flip, slice, maxDepth, nodeCap, onSolution, moveOrder, solCap) {
  let nodes = 0;
  let found = 0;
  let stopped = false;
  const seq = [];
  function dfs(tw, fl, sl, depth, prevFace) {
    if (stopped) return;
    if (++nodes > nodeCap) { stopped = true; return; }
    if (tw === 0 && fl === 0 && sl === 0) {
      found++;
      onSolution(seq.slice());
      return;
    }
    if (depth >= maxDepth) return;
    const h = h1(tw, fl, sl);
    if (depth + h > maxDepth) return;
    for (let mi = 0; mi < 18; mi++) {
      const m = moveOrder ? moveOrder[mi] : mi;
      const face = MOVE_FACE[m];
      if (face === prevFace) continue;
      if (prevFace >= 0 && opposite(face, prevFace) && face < prevFace) continue;
      seq.push(m);
      dfs(TWIST_MOVE[tw * 18 + m], FLIP_MOVE[fl * 18 + m], SLICE_MOVE[sl * 18 + m], depth + 1, face);
      seq.pop();
      if (stopped || found >= (solCap ?? P1_SOLUTIONS_PER_DEPTH)) return;
    }
  }
  dfs(twist, flip, slice, 0, -1);
  return { found, stopped, nodes };
}
// Phase-2 IDA*: shortest solution from a G1 state, up to maxDepth. Null when none.
function phase2Solve(cp, ep, sp, maxDepth, nodeCap) {
  let nodes = 0;
  let stopped = false;
  const seq = [];
  function dfs(c, e, s, depth, prevFace, limit) {
    if (stopped) return false;
    if (++nodes > nodeCap) { stopped = true; return false; }
    if (c === 0 && e === 0 && s === 0) return true;
    if (depth >= limit) return false;
    if (depth + h2(c, e, s) > limit) return false;
    for (let k = 0; k < 10; k++) {
      const m = P2_MOVES[k];
      const face = MOVE_FACE[m];
      if (face === prevFace) continue;
      if (prevFace >= 0 && opposite(face, prevFace) && face < prevFace) continue;
      seq.push(m);
      if (dfs(CP_MOVE[c * 10 + k], EP_MOVE[e * 10 + k], SP_MOVE[s * 10 + k], depth + 1, face, limit)) return true;
      seq.pop();
      if (stopped) return false;
    }
    return false;
  }
  const h = h2(cp, ep, sp);
  for (let limit = h; limit <= maxDepth; limit++) {
    seq.length = 0;
    if (dfs(cp, ep, sp, 0, -1, limit)) return { moves: seq.slice(), nodes, stopped: false };
    if (stopped) return { moves: null, nodes, stopped: true };
  }
  return { moves: null, nodes, stopped: false };
}
function solveCube(st) {
  const twist0 = twistEncode(st.co);
  const flip0 = flipEncode(st.eo);
  const slice0 = sliceEncode(st.ep);
  let best = null;
  let p1Used = 0;
  let p2Used = 0;
  const tried = new Set();
  const startH = h1(twist0, flip0, slice0);
  // Interleaved search: for each phase-1 depth, enumerate phase-1 solutions
  // (bounded per depth) and immediately run phase 2 on each, keeping only
  // improvements. Deeper phase-1 depths are only tried while they can still
  // beat the best total (phase 2 needs at least ~6 moves).
  function tryDepth(d1) {
    const res = phase1Search(twist0, flip0, slice0, d1, Math.min(P1_DEPTH_CAP, P1_TOTAL_CAP - p1Used), (seq1) => {
      const key = seq1.join(',');
      if (tried.has(key)) return;
      tried.add(key);
      if (best !== null && seq1.length >= best.length) return;
      if (p2Used >= P2_TOTAL_CAP) return;
      let cur = cloneState(st);
      for (const m of seq1) cur = applyMove(cur, m);
      const cp = lehmerEncode(cur.cp, 8);
      const ep = lehmerEncode(cur.ep.slice(0, 8), 8);
      const sp = lehmerEncode(cur.ep.slice(8).map((v) => v - 8), 4);
      const maxD2 = best === null ? 14 : best.length - seq1.length - 1;
      if (maxD2 < h2(cp, ep, sp)) return;
      const r = phase2Solve(cp, ep, sp, maxD2, Math.min(P2_TOTAL_CAP - p2Used, P2_PER_STATE_CAP));
      p2Used += r.nodes;
      if (r.moves) {
        const total = seq1.concat(r.moves);
        if (best === null || total.length < best.length) {
          best = total;
          if (process.env.MAKEFUN_DEBUG) console.error('  improve d1=' + seq1.length + ' d2=' + r.moves.length + ' total=' + total.length + ' p2nodes=' + r.nodes);
        }
      }
    });
    p1Used += res.nodes;
    if (process.env.MAKEFUN_DEBUG) console.error('  depth d1=' + d1 + ' found=' + res.found + ' stopped=' + res.stopped + ' p1nodes=' + res.nodes + ' best=' + (best === null ? '-' : best.length));
  }
  for (let extra = 0; extra <= 10 && p1Used < P1_TOTAL_CAP; extra++) {
    const d1 = startH + extra;
    if (best !== null && d1 + 6 >= best.length) break;
    tryDepth(d1);
    if (best !== null && best.length <= 16) break;
  }
  if (best === null) {
    // Insurance: any solution at all, using whatever budget is left.
    for (let extra = 5; extra <= 7 && best === null; extra++) {
      const d1 = startH + extra;
      const res = phase1Search(twist0, flip0, slice0, d1, P1_TOTAL_CAP, (seq1) => {
        let cur = cloneState(st);
        for (const m of seq1) cur = applyMove(cur, m);
        const cp = lehmerEncode(cur.cp, 8);
        const ep = lehmerEncode(cur.ep.slice(0, 8), 8);
        const sp = lehmerEncode(cur.ep.slice(8).map((v) => v - 8), 4);
        const r = phase2Solve(cp, ep, sp, 16, Math.min(P2_TOTAL_CAP, P2_PER_STATE_CAP));
        if (r.moves) { const total = seq1.concat(r.moves); if (best === null || total.length < best.length) best = total; }
      });
      p1Used += res.nodes;
      if (res.found === 0 && res.stopped) break;
    }
  }
  if (process.env.MAKEFUN_DEBUG) console.error('  final best=' + (best === null ? '-' : best.length) + ' p1nodes=' + p1Used + ' p2nodes=' + p2Used);
  return best;
}

// ---- main ----
buildMoveTables();
buildPruningTables();
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const text = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const st = parseFacelets(text);
  const sol = solveCube(st);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), sol === null ? '\n' : sol.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
  console.error(id + ': ' + (sol === null ? 'no solution' : sol.length + ' moves'));
}
