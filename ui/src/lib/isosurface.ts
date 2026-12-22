/**
 * Isosurfaces of a scalar field on a regular grid (orbitals, electron density), by marching
 * tetrahedra: every grid cube is split into the six tetrahedra of Kuhn's triangulation around its
 * main diagonal. The split is the same in every cube, so neighbouring cubes share their face
 * diagonals and the surface has no cracks; unlike marching cubes there are no ambiguous cases.
 *
 * Grid layout (as qc.volume sends it): value[(i * ny + j) * nz + k] is the field at
 * origin + (i, j, k) × spacing, lengths in Å.
 */

export interface Grid {
  values: Float32Array;
  counts: readonly [number, number, number];
  origin: readonly [number, number, number];
  spacing: number;
}

export interface SurfaceMesh {
  /** xyz per vertex, three vertices per triangle (not indexed), Å. */
  positions: Float32Array;
  /** Unit outward normal per vertex, from the field's gradient. */
  normals: Float32Array;
  triangles: number;
}

// Cube corners as (di, dj, dk), and the six tetrahedra around the 0–6 diagonal (one per order in
// which the three axes can be stepped from corner 0 to corner 6).
const CORNERS: readonly (readonly [number, number, number])[] = [
  [0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0],
  [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1],
];
const TETRAHEDRA: readonly (readonly [number, number, number, number])[] = [
  [0, 1, 2, 6], [0, 1, 5, 6], [0, 3, 2, 6], [0, 3, 7, 6], [0, 4, 5, 6], [0, 4, 7, 6],
];

/** Central-difference gradient of the field at every grid point (one-sided at the edges). */
function gradients(grid: Grid): Float32Array {
  const [nx, ny, nz] = grid.counts;
  const v = grid.values;
  const g = new Float32Array(nx * ny * nz * 3);
  const at = (i: number, j: number, k: number) => v[(i * ny + j) * nz + k]!;
  for (let i = 0; i < nx; i++) {
    const i0 = Math.max(0, i - 1);
    const i1 = Math.min(nx - 1, i + 1);
    for (let j = 0; j < ny; j++) {
      const j0 = Math.max(0, j - 1);
      const j1 = Math.min(ny - 1, j + 1);
      for (let k = 0; k < nz; k++) {
        const k0 = Math.max(0, k - 1);
        const k1 = Math.min(nz - 1, k + 1);
        const p = ((i * ny + j) * nz + k) * 3;
        g[p] = i1 > i0 ? (at(i1, j, k) - at(i0, j, k)) / (i1 - i0) : 0;
        g[p + 1] = j1 > j0 ? (at(i, j1, k) - at(i, j0, k)) / (j1 - j0) : 0;
        g[p + 2] = k1 > k0 ? (at(i, j, k1) - at(i, j, k0)) / (k1 - k0) : 0;
      }
    }
  }
  return g;
}

/**
 * The surface where `sign × field = level` (level > 0), enclosing the region where sign × field is
 * larger. Use sign = +1 for the positive lobes of an orbital (or the density) and sign = −1 for the
 * negative lobes. Normals point out of the enclosed region; triangles wind counter-clockwise seen
 * from outside. `maxTriangles` bounds the memory a pathological level can take.
 */
export function isosurface(grid: Grid, level: number, sign: 1 | -1 = 1, maxTriangles = 2_000_000): SurfaceMesh {
  if (!(level > 0)) throw new Error("the isovalue must be positive");
  const [nx, ny, nz] = grid.counts;
  if (grid.values.length !== nx * ny * nz) throw new Error("grid values do not match its size");
  const { values, origin, spacing } = grid;
  const grad = gradients(grid);
  const pos: number[] = [];
  const nrm: number[] = [];
  let triangles = 0;

  const index = new Int32Array(8);
  const field = new Float64Array(8);
  const inside = new Uint8Array(8);
  // One edge crossing: position and outward normal (−sign × gradient) pushed to the output.
  const vx = new Float64Array(4 * 3);
  const vn = new Float64Array(4 * 3);
  const cross = (slot: number, a: number, b: number) => {
    const fa = field[a]!;
    const fb = field[b]!;
    const t = fa === fb ? 0.5 : (level - fa) / (fb - fa);
    const ca = CORNERS[a]!;
    const cb = CORNERS[b]!;
    const ia = index[a]! * 3;
    const ib = index[b]! * 3;
    for (let d = 0; d < 3; d++) {
      vx[slot * 3 + d] = ca[d]! + t * (cb[d]! - ca[d]!);
      vn[slot * 3 + d] = -sign * (grad[ia + d]! + t * (grad[ib + d]! - grad[ia + d]!));
    }
  };
  let ci = 0;
  let cj = 0;
  let ck = 0;
  const emit = (s0: number, s1: number, s2: number) => {
    // Orient the triangle so that its face normal agrees with the field's outward direction.
    const ax = vx[s1 * 3]! - vx[s0 * 3]!;
    const ay = vx[s1 * 3 + 1]! - vx[s0 * 3 + 1]!;
    const az = vx[s1 * 3 + 2]! - vx[s0 * 3 + 2]!;
    const bx = vx[s2 * 3]! - vx[s0 * 3]!;
    const by = vx[s2 * 3 + 1]! - vx[s0 * 3 + 1]!;
    const bz = vx[s2 * 3 + 2]! - vx[s0 * 3 + 2]!;
    const fx = ay * bz - az * by;
    const fy = az * bx - ax * bz;
    const fz = ax * by - ay * bx;
    const ox = vn[s0 * 3]! + vn[s1 * 3]! + vn[s2 * 3]!;
    const oy = vn[s0 * 3 + 1]! + vn[s1 * 3 + 1]! + vn[s2 * 3 + 1]!;
    const oz = vn[s0 * 3 + 2]! + vn[s1 * 3 + 2]! + vn[s2 * 3 + 2]!;
    const order = fx * ox + fy * oy + fz * oz >= 0 ? [s0, s1, s2] : [s0, s2, s1];
    for (const s of order) {
      pos.push(origin[0] + (ci + vx[s * 3]!) * spacing, origin[1] + (cj + vx[s * 3 + 1]!) * spacing, origin[2] + (ck + vx[s * 3 + 2]!) * spacing);
      const x = vn[s * 3]!;
      const y = vn[s * 3 + 1]!;
      const z = vn[s * 3 + 2]!;
      const len = Math.hypot(x, y, z) || 1;
      nrm.push(x / len, y / len, z / len);
    }
    triangles++;
  };

  for (ci = 0; ci < nx - 1; ci++) {
    for (cj = 0; cj < ny - 1; cj++) {
      for (ck = 0; ck < nz - 1; ck++) {
        let any = 0;
        for (let c = 0; c < 8; c++) {
          const [di, dj, dk] = CORNERS[c]!;
          const id = ((ci + di) * ny + (cj + dj)) * nz + (ck + dk);
          index[c] = id;
          field[c] = sign * values[id]!;
          inside[c] = field[c]! > level ? 1 : 0;
          any += inside[c]!;
        }
        if (any === 0 || any === 8) continue;
        for (const tet of TETRAHEDRA) {
          const ins: number[] = [];
          const out: number[] = [];
          for (const c of tet) (inside[c] ? ins : out).push(c);
          if (ins.length === 0 || ins.length === 4) continue;
          if (ins.length === 1 || ins.length === 3) {
            const [apex, others] = ins.length === 1 ? [ins[0]!, out] : [out[0]!, ins];
            cross(0, apex, others[0]!);
            cross(1, apex, others[1]!);
            cross(2, apex, others[2]!);
            emit(0, 1, 2);
          } else {
            const [a, b] = ins as [number, number];
            const [c, d] = out as [number, number];
            cross(0, a, c);
            cross(1, a, d);
            cross(2, b, d);
            cross(3, b, c);
            emit(0, 1, 2);
            emit(0, 2, 3);
          }
          if (triangles >= maxTriangles) {
            return { positions: new Float32Array(pos), normals: new Float32Array(nrm), triangles };
          }
        }
      }
    }
  }
  return { positions: new Float32Array(pos), normals: new Float32Array(nrm), triangles };
}

/** Trilinear interpolation of a grid at points (xyz triples, Å); points outside take the nearest edge. */
export function sample(grid: Grid, points: Float32Array): Float32Array {
  const [nx, ny, nz] = grid.counts;
  const out = new Float32Array(points.length / 3);
  const v = grid.values;
  const clamp = (x: number, n: number) => Math.min(Math.max(x, 0), n - 1.000001);
  for (let p = 0; p < out.length; p++) {
    const x = clamp((points[p * 3]! - grid.origin[0]) / grid.spacing, nx);
    const y = clamp((points[p * 3 + 1]! - grid.origin[1]) / grid.spacing, ny);
    const z = clamp((points[p * 3 + 2]! - grid.origin[2]) / grid.spacing, nz);
    const i = Math.max(0, Math.floor(x));
    const j = Math.max(0, Math.floor(y));
    const k = Math.max(0, Math.floor(z));
    const i1 = Math.min(i + 1, nx - 1);
    const j1 = Math.min(j + 1, ny - 1);
    const k1 = Math.min(k + 1, nz - 1);
    const fx = x - i;
    const fy = y - j;
    const fz = z - k;
    const at = (a: number, b: number, c: number) => v[(a * ny + b) * nz + c]!;
    const c00 = at(i, j, k) * (1 - fx) + at(i1, j, k) * fx;
    const c10 = at(i, j1, k) * (1 - fx) + at(i1, j1, k) * fx;
    const c01 = at(i, j, k1) * (1 - fx) + at(i1, j, k1) * fx;
    const c11 = at(i, j1, k1) * (1 - fx) + at(i1, j1, k1) * fx;
    out[p] = (c00 * (1 - fy) + c10 * fy) * (1 - fz) + (c01 * (1 - fy) + c11 * fy) * fz;
  }
  return out;
}

/** A display (sRGB) colour value as the linear one three.js takes for a vertex. */
const linear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/**
 * Colours for a mapped surface (electrostatic potential on the density), GaussView's convention:
 * red for the most negative value, through green, to blue for the most positive. They are mixed as the
 * scale beside the view mixes them, in display colours, and given as linear-sRGB triples.
 */
export function potentialColors(values: Float32Array, min: number, max: number): Float32Array {
  const out = new Float32Array(values.length * 3);
  const span = max - min || 1;
  for (let i = 0; i < values.length; i++) {
    const t = Math.min(1, Math.max(0, (values[i]! - min) / span));
    // red (0) → yellow (0.25) → green (0.5) → cyan (0.75) → blue (1)
    const r = t < 0.25 ? 1 : t < 0.5 ? 1 - (t - 0.25) * 4 : 0;
    const g = t < 0.25 ? t * 4 : t < 0.75 ? 1 : 1 - (t - 0.75) * 4;
    const b = t < 0.5 ? 0 : t < 0.75 ? (t - 0.5) * 4 : 1;
    out[i * 3] = linear(r);
    out[i * 3 + 1] = linear(g);
    out[i * 3 + 2] = linear(b);
  }
  return out;
}

/** Area (Å²) and, for a closed surface, enclosed volume (Å³) by the divergence theorem. */
export function measure(mesh: SurfaceMesh): { area: number; volume: number } {
  const p = mesh.positions;
  let area = 0;
  let volume = 0;
  for (let t = 0; t < mesh.triangles; t++) {
    const o = t * 9;
    const ax = p[o + 3]! - p[o]!;
    const ay = p[o + 4]! - p[o + 1]!;
    const az = p[o + 5]! - p[o + 2]!;
    const bx = p[o + 6]! - p[o]!;
    const by = p[o + 7]! - p[o + 1]!;
    const bz = p[o + 8]! - p[o + 2]!;
    const cx = ay * bz - az * by;
    const cy = az * bx - ax * bz;
    const cz = ax * by - ay * bx;
    area += 0.5 * Math.hypot(cx, cy, cz);
    volume += (p[o]! * cx + p[o + 1]! * cy + p[o + 2]! * cz) / 6;
  }
  return { area, volume };
}
