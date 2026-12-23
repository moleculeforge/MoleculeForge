/** Points and directions in space, rotations, and the eigenvalues of small symmetric matrices. */

export type Vec3 = [number, number, number];

export const sub = (p: Vec3, q: Vec3): Vec3 => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
export const add = (p: Vec3, q: Vec3): Vec3 => [p[0] + q[0], p[1] + q[1], p[2] + q[2]];
export const scale = (p: Vec3, s: number): Vec3 => [p[0] * s, p[1] * s, p[2] * s];
export const dot = (p: Vec3, q: Vec3) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
export const cross = (p: Vec3, q: Vec3): Vec3 => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
export const norm = (p: Vec3) => Math.hypot(p[0], p[1], p[2]);
export const distance = (p: Vec3, q: Vec3) => norm(sub(p, q));
export const unit = (p: Vec3): Vec3 => {
  const n = norm(p);
  return n > 1e-9 ? scale(p, 1 / n) : [1, 0, 0];
};

/** The torsion angle about the bond from the second point to the third, in degrees. */
export function dihedral(p0: Vec3, p1: Vec3, p2: Vec3, p3: Vec3): number {
  const b0 = sub(p0, p1);
  const b1 = sub(p2, p1);
  const b2 = sub(p3, p2);
  const n = norm(b1) + 1e-12;
  const b1n: Vec3 = [b1[0] / n, b1[1] / n, b1[2] / n];
  const v = sub(b0, scale(b1n, dot(b0, b1n)));
  const w = sub(b2, scale(b1n, dot(b2, b1n)));
  return (Math.atan2(dot(cross(b1n, v), w), dot(v, w)) * 180) / Math.PI;
}

export function perpendicular(v: Vec3): Vec3 {
  const trial: Vec3 = Math.abs(v[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  return unit(cross(v, trial));
}

export function centroid(points: Vec3[]): Vec3 {
  const sum = points.reduce(add, [0, 0, 0] as Vec3);
  return scale(sum, 1 / Math.max(1, points.length));
}

/** Eigenvalues of a symmetric matrix and the eigenvector of each (Jacobi rotations), in no order. */
export function eigen(matrix: number[][]): { value: number; vector: number[] }[] {
  const a = matrix.map((row) => [...row]);
  const n = a.length;
  const v = a.map((_, i) => a.map((__, j) => Number(i === j)));
  for (let sweep = 0; sweep < 100; sweep++) {
    let off = 0;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) off += a[p]![q]! ** 2;
    if (off < 1e-30) break;
    for (let p = 0; p < n; p++)
      for (let q = p + 1; q < n; q++) {
        if (Math.abs(a[p]![q]!) < 1e-40) continue;
        const theta = (a[q]![q]! - a[p]![p]!) / (2 * a[p]![q]!);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (const row of a) [row[p], row[q]] = [c * row[p]! - s * row[q]!, s * row[p]! + c * row[q]!];
        for (let k = 0; k < n; k++) [a[p]![k], a[q]![k]] = [c * a[p]![k]! - s * a[q]![k]!, s * a[p]![k]! + c * a[q]![k]!];
        for (const row of v) [row[p], row[q]] = [c * row[p]! - s * row[q]!, s * row[p]! + c * row[q]!];
      }
  }
  return a.map((row, i) => ({ value: row[i]!, vector: v.map((r) => r[i]!) }));
}

/**
 * The rotation that brings the points `from` nearest to the points `to`, both around their centres (Horn's quaternion
 * method, so never a reflection), and the sum of the squared distances that remain.
 */
export function superpose(from: Vec3[], to: Vec3[]): { turn: (p: Vec3) => Vec3; left: number } {
  const [cf, ct] = [centroid(from), centroid(to)];
  const s = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  let size = 0;
  from.forEach((p, i) => {
    const [a, b] = [sub(p, cf), sub(to[i]!, ct)];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) s[r * 3 + c]! += a[r]! * b[c]!;
    size += dot(a, a) + dot(b, b);
  });
  const [xx, xy, xz, yx, yy, yz, zx, zy, zz] = s as [number, number, number, number, number, number, number, number, number];
  const best = eigen([
    [xx + yy + zz, yz - zy, zx - xz, xy - yx],
    [yz - zy, xx - yy - zz, xy + yx, zx + xz],
    [zx - xz, xy + yx, -xx + yy - zz, yz + zy],
    [xy - yx, zx + xz, yz + zy, -xx - yy + zz],
  ]).reduce((p, q) => (q.value > p.value ? q : p));
  const [w, x, y, z] = best.vector as [number, number, number, number];
  const axis: Vec3 = [x, y, z];
  const turn = (p: Vec3): Vec3 => {
    const v = scale(cross(axis, p), 2);
    return add(add(p, scale(v, w)), cross(axis, v));
  };
  return { turn, left: Math.max(0, size - 2 * best.value) };
}

/** The points turned and moved as one, so that the first of them lie as near those of `onto` as they can. */
export function laidOn(points: Vec3[], onto: Vec3[]): Vec3[] {
  const first = points.slice(0, onto.length);
  const [from, to] = [centroid(first), centroid(onto)];
  const { turn } = superpose(first, onto);
  return points.map((p) => add(turn(sub(p, from)), to));
}
