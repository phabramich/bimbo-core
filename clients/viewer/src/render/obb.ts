import * as THREE from 'three';

export interface OrientedBox {
  center: THREE.Vector3;
  /** Orthonormal right-handed local axes (columns of rotation matrix). */
  axisX: THREE.Vector3;
  axisY: THREE.Vector3;
  axisZ: THREE.Vector3;
  /** Full extents (width, depth, height) along axisX, axisY, axisZ. */
  size: THREE.Vector3;
}

interface Pt2 {
  x: number;
  y: number;
}

const EPS = 1e-6;

function cross2(o: Pt2, a: Pt2, b: Pt2): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

/** Andrew's monotone chain 2D convex hull (CCW). */
function convexHull2D(points: Pt2[]): Pt2[] {
  const n = points.length;
  if (n <= 1) return points.slice();
  const sorted = points
    .slice()
    .sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));

  // Deduplicate nearly identical XY points to keep hull clean and fast.
  const unique: Pt2[] = [sorted[0]!];
  for (let i = 1; i < n; i++) {
    const prev = unique[unique.length - 1]!;
    const cur = sorted[i]!;
    if (Math.abs(cur.x - prev.x) > 1e-5 || Math.abs(cur.y - prev.y) > 1e-5) {
      unique.push(cur);
    }
  }
  if (unique.length <= 2) return unique;

  const lower: Pt2[] = [];
  for (const p of unique) {
    while (lower.length >= 2 && cross2(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Pt2[] = [];
  for (let i = unique.length - 1; i >= 0; i--) {
    const p = unique[i]!;
    while (upper.length >= 2 && cross2(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

function projectBoxOnBasis(
  points: Float32Array,
  ax: THREE.Vector3,
  ay: THREE.Vector3,
  az: THREE.Vector3,
): OrientedBox {
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;

  for (let i = 0; i < points.length; i += 3) {
    const px = points[i]!;
    const py = points[i + 1]!;
    const pz = points[i + 2]!;
    const ux = px * ax.x + py * ax.y + pz * ax.z;
    const uy = px * ay.x + py * ay.y + pz * ay.z;
    const uz = px * az.x + py * az.y + pz * az.z;
    if (ux < minX) minX = ux;
    if (ux > maxX) maxX = ux;
    if (uy < minY) minY = uy;
    if (uy > maxY) maxY = uy;
    if (uz < minZ) minZ = uz;
    if (uz > maxZ) maxZ = uz;
  }

  const cx = 0.5 * (minX + maxX);
  const cy = 0.5 * (minY + maxY);
  const cz = 0.5 * (minZ + maxZ);
  const center = new THREE.Vector3()
    .addScaledVector(ax, cx)
    .addScaledVector(ay, cy)
    .addScaledVector(az, cz);

  return {
    center,
    axisX: ax.clone(),
    axisY: ay.clone(),
    axisZ: az.clone(),
    size: new THREE.Vector3(
      Math.max(0, maxX - minX),
      Math.max(0, maxY - minY),
      Math.max(0, maxZ - minZ),
    ),
  };
}

/** Minimum-area 2D OBB in XY (rotating calipers over the convex hull) + exact Z extent. */
function computeZUpObb(points: Float32Array): OrientedBox {
  const count = Math.floor(points.length / 3);
  const pts2: Pt2[] = new Array(count);
  let minZ = Infinity;
  let maxZ = -Infinity;
  let minWorldX = Infinity, maxWorldX = -Infinity;
  let minWorldY = Infinity, maxWorldY = -Infinity;

  for (let i = 0, p = 0; i < count; i++, p += 3) {
    const x = points[p]!;
    const y = points[p + 1]!;
    const z = points[p + 2]!;
    pts2[i] = { x, y };
    if (x < minWorldX) minWorldX = x;
    if (x > maxWorldX) maxWorldX = x;
    if (y < minWorldY) minWorldY = y;
    if (y > maxWorldY) maxWorldY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }

  const hull = convexHull2D(pts2);
  let bestAngle = 0;
  const worldArea = Math.max(EPS, (maxWorldX - minWorldX) * (maxWorldY - minWorldY));
  let bestArea = worldArea;

  if (hull.length >= 2) {
    const evalAngle = (angle: number) => {
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      let uMin = Infinity, uMax = -Infinity;
      let vMin = Infinity, vMax = -Infinity;
      for (const h of hull) {
        const u = h.x * c + h.y * s;
        const v = -h.x * s + h.y * c;
        if (u < uMin) uMin = u;
        if (u > uMax) uMax = u;
        if (v < vMin) vMin = v;
        if (v > vMax) vMax = v;
      }
      const area = (uMax - uMin) * (vMax - vMin);
      // Tie-break in favor of world-aligned 0° when within 0.15% to avoid noisy micro-rotations.
      if (area < bestArea * 0.9985) {
        bestArea = area;
        bestAngle = angle;
      }
    };

    const edgeCount = hull.length === 2 ? 1 : hull.length;
    for (let i = 0; i < edgeCount; i++) {
      const a = hull[i]!;
      const b = hull[(i + 1) % hull.length]!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      if (dx * dx + dy * dy <= 1e-10) continue;
      evalAngle(Math.atan2(dy, dx));
    }
  }

  const c = Math.cos(bestAngle);
  const s = Math.sin(bestAngle);
  const ax = new THREE.Vector3(c, s, 0);
  const ay = new THREE.Vector3(-s, c, 0);
  const az = new THREE.Vector3(0, 0, 1);

  // Project hull + Z for exact center and size
  let uMin = Infinity, uMax = -Infinity;
  let vMin = Infinity, vMax = -Infinity;
  for (const h of hull) {
    const u = h.x * c + h.y * s;
    const v = -h.x * s + h.y * c;
    if (u < uMin) uMin = u;
    if (u > uMax) uMax = u;
    if (v < vMin) vMin = v;
    if (v > vMax) vMax = v;
  }
  const cu = 0.5 * (uMin + uMax);
  const cv = 0.5 * (vMin + vMax);
  const cz = 0.5 * (minZ + maxZ);
  const center = new THREE.Vector3(cu * c - cv * s, cu * s + cv * c, cz);

  return {
    center,
    axisX: ax,
    axisY: ay,
    axisZ: az,
    size: new THREE.Vector3(
      Math.max(0, uMax - uMin),
      Math.max(0, vMax - vMin),
      Math.max(0, maxZ - minZ),
    ),
  };
}

/** 3x3 symmetric Jacobi eigen-decomposition returning orthonormal right-handed eigenvectors. */
function pcaBasis3D(points: Float32Array): [THREE.Vector3, THREE.Vector3, THREE.Vector3] | null {
  const count = Math.floor(points.length / 3);
  if (count < 4) return null;

  let mx = 0, my = 0, mz = 0;
  for (let i = 0; i < points.length; i += 3) {
    mx += points[i]!;
    my += points[i + 1]!;
    mz += points[i + 2]!;
  }
  mx /= count;
  my /= count;
  mz /= count;

  let cxx = 0, cxy = 0, cxz = 0, cyy = 0, cyz = 0, czz = 0;
  for (let i = 0; i < points.length; i += 3) {
    const dx = points[i]! - mx;
    const dy = points[i + 1]! - my;
    const dz = points[i + 2]! - mz;
    cxx += dx * dx;
    cxy += dx * dy;
    cxz += dx * dz;
    cyy += dy * dy;
    cyz += dy * dz;
    czz += dz * dz;
  }

  // Symmetric 3x3 matrix a and eigenvector columns v
  const a = [
    [cxx, cxy, cxz],
    [cxy, cyy, cyz],
    [cxz, cyz, czz],
  ];
  const v = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];

  for (let iter = 0; iter < 18; iter++) {
    let p = 0, q = 1;
    let maxOff = Math.abs(a[0]![1]!);
    if (Math.abs(a[0]![2]!) > maxOff) {
      maxOff = Math.abs(a[0]![2]!);
      p = 0;
      q = 2;
    }
    if (Math.abs(a[1]![2]!) > maxOff) {
      maxOff = Math.abs(a[1]![2]!);
      p = 1;
      q = 2;
    }
    if (maxOff <= 1e-12) break;

    const app = a[p]![p]!;
    const aqq = a[q]![q]!;
    const apq = a[p]![q]!;
    const tau = (aqq - app) / (2 * apq);
    const t = tau >= 0 ? 1 / (tau + Math.sqrt(1 + tau * tau)) : -1 / (-tau + Math.sqrt(1 + tau * tau));
    const c = 1 / Math.sqrt(1 + t * t);
    const s = t * c;

    a[p]![p] = app - t * apq;
    a[q]![q] = aqq + t * apq;
    a[p]![q] = 0;
    a[q]![p] = 0;

    for (let r = 0; r < 3; r++) {
      if (r === p || r === q) continue;
      const arp = a[r]![p]!;
      const arq = a[r]![q]!;
      a[r]![p] = c * arp - s * arq;
      a[p]![r] = a[r]![p]!;
      a[r]![q] = s * arp + c * arq;
      a[q]![r] = a[r]![q]!;
    }
    for (let r = 0; r < 3; r++) {
      const vrp = v[r]![p]!;
      const vrq = v[r]![q]!;
      v[r]![p] = c * vrp - s * vrq;
      v[r]![q] = s * vrp + c * vrq;
    }
  }

  const ax = new THREE.Vector3(v[0]![0]!, v[1]![0]!, v[2]![0]!).normalize();
  const ay = new THREE.Vector3(v[0]![1]!, v[1]![1]!, v[2]![1]!).normalize();
  const az = new THREE.Vector3().crossVectors(ax, ay);
  if (az.lengthSq() <= 1e-10) return null;
  az.normalize();
  ay.crossVectors(az, ax).normalize();
  return [ax, ay, az];
}

function obbVolume(obb: OrientedBox): number {
  return Math.max(EPS, obb.size.x) * Math.max(EPS, obb.size.y) * Math.max(EPS, obb.size.z);
}

/**
 * Compute a tight Oriented Bounding Box (OBB) for an arbitrary 3D vertex cloud.
 * Uses exact Z-up rotating calipers by default (ideal for architectural/site/BIM objects),
 * and upgrades to a tilted 3D PCA OBB when it achieves a meaningfully tighter fit
 * (e.g. sloped beams, braces, rafters, or inclined MEP runs).
 */
export function computeOrientedBox(points: Float32Array): OrientedBox | null {
  if (points.length < 3) return null;
  const zUp = computeZUpObb(points);
  const pca = pcaBasis3D(points);
  if (pca) {
    const [ax, ay, az] = pca;
    const tilted = projectBoxOnBasis(points, ax, ay, az);
    // Only tilt off Z-up when genuinely sloped (volume reduction > 18%).
    if (obbVolume(tilted) < obbVolume(zUp) * 0.82) {
      return tilted;
    }
  }
  return zUp;
}

/**
 * Extract an exact OrientedBox from a local AABB + affine 4x4 matrix (rotation * scale + translation).
 * Returns null if the matrix has non-orthogonal shear or degenerate scale.
 */
export function orientedBoxFromLocalBoxAndMatrix(
  localBox: THREE.Box3,
  matrix: THREE.Matrix4,
): OrientedBox | null {
  if (localBox.isEmpty()) return null;
  const ex = new THREE.Vector3();
  const ey = new THREE.Vector3();
  const ez = new THREE.Vector3();
  matrix.extractBasis(ex, ey, ez);

  const sx = ex.length();
  const sy = ey.length();
  const sz = ez.length();
  if (sx <= EPS || sy <= EPS || sz <= EPS) return null;

  ex.divideScalar(sx);
  ey.divideScalar(sy);
  ez.divideScalar(sz);

  // Reject sheared transforms so caller can fall back to vertex-based OBB.
  if (
    Math.abs(ex.dot(ey)) > 1e-3 ||
    Math.abs(ex.dot(ez)) > 1e-3 ||
    Math.abs(ey.dot(ez)) > 1e-3
  ) {
    return null;
  }

  // Ensure right-handed orthonormal frame even for mirrored instances.
  const cross = new THREE.Vector3().crossVectors(ex, ey);
  if (cross.dot(ez) < 0) ez.negate();

  const localCenter = localBox.getCenter(new THREE.Vector3());
  const localSize = localBox.getSize(new THREE.Vector3());
  const center = localCenter.applyMatrix4(matrix);

  return {
    center,
    axisX: ex,
    axisY: ey,
    axisZ: ez,
    size: new THREE.Vector3(localSize.x * sx, localSize.y * sy, localSize.z * sz),
  };
}

/** Build a crisp wireframe LineSegments helper representing the OrientedBox in world space. */
export function createOrientedBoxHelper(obb: OrientedBox, color: THREE.ColorRepresentation): THREE.LineSegments {
  const maxDim = Math.max(obb.size.x, obb.size.y, obb.size.z, 0.1);
  // Tiny outward offset prevents z-fighting on planar faces while hugging the object tightly.
  const pad = Math.min(0.03, Math.max(0.004, maxDim * 0.002));
  const boxGeo = new THREE.BoxGeometry(
    Math.max(0.01, obb.size.x + pad * 2),
    Math.max(0.01, obb.size.y + pad * 2),
    Math.max(0.01, obb.size.z + pad * 2),
  );
  const edges = new THREE.EdgesGeometry(boxGeo);
  boxGeo.dispose();

  const mat = new THREE.LineBasicMaterial({
    color,
    toneMapped: false,
  });
  const lines = new THREE.LineSegments(edges, mat);
  lines.matrixAutoUpdate = false;
  const mat4 = new THREE.Matrix4().makeBasis(obb.axisX, obb.axisY, obb.axisZ);
  mat4.setPosition(obb.center);
  lines.matrix.copy(mat4);
  lines.matrixWorldNeedsUpdate = true;
  lines.userData.obb = obb;
  return lines;
}
