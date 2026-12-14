/**
 * Site plan geometry. Site metres: x east, y south (screen down), so plan north is up.
 * A greenhouse's stored site_x_m/site_y_m is its local origin corner; local x runs along its length, local y across
 * its width, rotated by site_rotation_deg about the origin (same convention as the irrigation and dashboard maps).
 */
export type Pt = [number, number];
export type Pose = { x: number; y: number; rot: number };

export function toSite(p: Pose, lx: number, ly: number): Pt {
  const a = (p.rot * Math.PI) / 180; const c = Math.cos(a), s = Math.sin(a);
  return [p.x + lx * c - ly * s, p.y + lx * s + ly * c];
}
export function cornersOf(p: Pose, L: number, W: number): Pt[] { return [toSite(p, 0, 0), toSite(p, L, 0), toSite(p, L, W), toSite(p, 0, W)]; }
export function centerOf(p: Pose, L: number, W: number): Pt { return toSite(p, L / 2, W / 2); }
/** Pose with the given rotation that keeps the footprint's centre at c. */
export function rotateAbout(c: Pt, rot: number, L: number, W: number): Pose {
  const a = (rot * Math.PI) / 180; const co = Math.cos(a), s = Math.sin(a);
  return { x: round2(c[0] - (L / 2) * co + (W / 2) * s), y: round2(c[1] - (L / 2) * s - (W / 2) * co), rot: normRot(rot) };
}
export function normRot(v: number) { let a = v % 360; if (a < 0) a += 360; return Math.round(a * 10) / 10; }
export function round2(v: number) { return Math.round(v * 100) / 100; }

/** Separating-axis overlap test of two convex polygons (touching edges do not count). */
export function overlaps(p: Pt[], q: Pt[]) {
  const polys = [p, q];
  for (let k = 0; k < 2; k++) {
    const P = polys[k];
    for (let i = 0; i < P.length; i++) {
      const a = P[i], b = P[(i + 1) % P.length]; const nx = -(b[1] - a[1]), ny = b[0] - a[0]; const len = Math.hypot(nx, ny) || 1;
      const proj = (Q: Pt[]) => { const v = Q.map((pt) => (pt[0] * nx + pt[1] * ny) / len); return [Math.min.apply(null, v), Math.max.apply(null, v)]; };
      const A = proj(p), B = proj(q);
      if (A[1] <= B[0] + 0.05 || B[1] <= A[0] + 0.05) return false;
    }
  }
  return true;
}

/** A "nice" scale-bar length (1, 2, 5 × 10^n m) close to the target length. */
export function niceLength(target: number) {
  const e = Math.pow(10, Math.floor(Math.log10(Math.max(target, 0.001))));
  const m = target / e;
  return (m >= 5 ? 5 : m >= 2 ? 2 : 1) * e;
}
