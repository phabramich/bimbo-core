import * as T from 'three';
import { getStandaloneHost } from '../standaloneHost';

export const path = '/presentation/';

function isOfflineStandalone(): boolean {
  if (getStandaloneHost()) return true;
  return typeof location !== 'undefined' && location.protocol === 'file:';
}

function hash2(x: number, y: number, periodX: number, periodY: number, seed: number): number {
  const ix = ((x % periodX) + periodX) % periodX;
  const iy = ((y % periodY) + periodY) % periodY;
  let h = (ix * 374761393 + iy * 668265263 + seed * 1442695041) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function tileNoise(u: number, v: number, freqX: number, freqY: number, seed: number): number {
  const x = u * freqX;
  const y = v * freqY;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = hash2(x0, y0, freqX, freqY, seed);
  const b = hash2(x0 + 1, y0, freqX, freqY, seed);
  const c = hash2(x0, y0 + 1, freqX, freqY, seed);
  const d = hash2(x0 + 1, y0 + 1, freqX, freqY, seed);
  return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
}

function tileFbm(u: number, v: number, baseFreq: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let f = baseFreq;
  for (let i = 0; i < octaves; i++) {
    sum += tileNoise(u, v, f, f, seed + i * 31) * amp;
    norm += amp;
    amp *= 0.5;
    f *= 2;
  }
  return sum / norm;
}

// Procedural HDR equirectangular sky for standalone/offline mode (zero external files).
// Produces true HalfFloat HDR radiance so glass & metal reflections and sky lighting look natural.
export function proceduralSky(name: string): T.DataTexture {
  const sunset = name.includes('sunset') || name.includes('dusk');
  const width = 512;
  const height = 256;
  const hdr = new Uint16Array(width * height * 4);

  // Sun direction in Y-up equirectangular space aligned with scene.ts default angle (-57 deg).
  const sunAlt = sunset ? 0.34 : 0.94;
  const sunAz = Math.atan2(Math.cos((-57 * Math.PI) / 180), Math.sin((-57 * Math.PI) / 180));
  const sunX = Math.cos(sunAlt) * Math.cos(sunAz);
  const sunY = Math.sin(sunAlt);
  const sunZ = Math.cos(sunAlt) * Math.sin(sunAz);

  const zenith = sunset ? [0.06, 0.13, 0.38] : [0.11, 0.34, 0.86];
  const midSky = sunset ? [0.46, 0.28, 0.40] : [0.34, 0.60, 0.94];
  const horizon = sunset ? [1.18, 0.56, 0.24] : [0.84, 0.90, 0.96];
  const groundH = sunset ? [0.24, 0.17, 0.13] : [0.42, 0.44, 0.37];
  const groundN = sunset ? [0.07, 0.06, 0.06] : [0.15, 0.19, 0.13];
  const sunColor = sunset ? [11.5, 5.2, 1.6] : [10.0, 9.2, 7.6];
  const haloColor = sunset ? [1.35, 0.52, 0.16] : [0.75, 0.68, 0.52];
  const cloudBright = sunset ? [1.15, 0.62, 0.34] : [1.05, 1.06, 1.08];
  const cloudShadow = sunset ? [0.22, 0.17, 0.28] : [0.58, 0.66, 0.78];

  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height; // 0 = nadir (-Y), 1 = zenith (+Y)
    const lat = (v - 0.5) * Math.PI;
    const dy = Math.sin(lat);
    const cosLat = Math.cos(lat);

    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width;
      const lon = (u - 0.5) * Math.PI * 2;
      const dx = cosLat * Math.cos(lon);
      const dz = cosLat * Math.sin(lon);

      const dotSun = dx * sunX + dy * sunY + dz * sunZ;
      const sunAlign = Math.max(0, dotSun);

      let r: number;
      let g: number;
      let b: number;

      if (dy >= 0) {
        const t1 = clamp01(Math.pow(dy, 0.42));
        const t2 = clamp01(Math.pow(dy, 0.85));
        r = lerp(lerp(horizon[0]!, midSky[0]!, t1), zenith[0]!, t2);
        g = lerp(lerp(horizon[1]!, midSky[1]!, t1), zenith[1]!, t2);
        b = lerp(lerp(horizon[2]!, midSky[2]!, t1), zenith[2]!, t2);

        // Warm horizon band biased toward the sun azimuth.
        const horizonBand = Math.exp(-dy * (sunset ? 5.5 : 8.0));
        const warmBias = Math.pow(sunAlign, 2) * horizonBand * (sunset ? 0.55 : 0.16);
        r += haloColor[0]! * warmBias;
        g += haloColor[1]! * warmBias;
        b += haloColor[2]! * warmBias;

        // Soft volumetric cloud layer projected onto a curved sky dome.
        if (dy > 0.03) {
          const dome = 1 / (dy + 0.18);
          const cu = (((dx * dome * 0.14) % 1) + 1) % 1;
          const cv = (((dz * dome * 0.14) % 1) + 1) % 1;
          const n = tileFbm(cu, cv, 4, 4, sunset ? 73 : 19);
          const fade = clamp01((dy - 0.03) * 5) * clamp01(1 - Math.max(0, dy - 0.82) * 2.5);
          const density = clamp01((n - (sunset ? 0.52 : 0.56)) * 3.4) * fade * (sunset ? 0.62 : 0.52);
          if (density > 0.001) {
            const lit = clamp01(0.35 + 0.65 * Math.pow(sunAlign, 1.5));
            const cr = lerp(cloudShadow[0]!, cloudBright[0]!, lit);
            const cg = lerp(cloudShadow[1]!, cloudBright[1]!, lit);
            const cb = lerp(cloudShadow[2]!, cloudBright[2]!, lit);
            r = lerp(r, cr, density);
            g = lerp(g, cg, density);
            b = lerp(b, cb, density);
          }
        }

        // Mie scattering halo + crisp HDR solar disc.
        const halo = Math.pow(sunAlign, sunset ? 14 : 24) * (sunset ? 0.72 : 0.42);
        const corona = Math.pow(sunAlign, 180) * 2.2;
        const disc = dotSun > 0.9988 ? Math.pow((dotSun - 0.9988) / 0.0012, 0.7) : 0;
        r += haloColor[0]! * halo + sunColor[0]! * (corona * 0.18 + disc);
        g += haloColor[1]! * halo + sunColor[1]! * (corona * 0.18 + disc);
        b += haloColor[2]! * halo + sunColor[2]! * (corona * 0.18 + disc);
      } else {
        const tg = clamp01(Math.pow(-dy, 0.55));
        const blendH = Math.exp(dy * 14);
        r = lerp(lerp(groundH[0]!, groundN[0]!, tg), horizon[0]! * 0.7, blendH * 0.55);
        g = lerp(lerp(groundH[1]!, groundN[1]!, tg), horizon[1]! * 0.7, blendH * 0.55);
        b = lerp(lerp(groundH[2]!, groundN[2]!, tg), horizon[2]! * 0.7, blendH * 0.55);
      }

      const off = (y * width + x) * 4;
      hdr[off] = T.DataUtils.toHalfFloat(Math.max(0, r));
      hdr[off + 1] = T.DataUtils.toHalfFloat(Math.max(0, g));
      hdr[off + 2] = T.DataUtils.toHalfFloat(Math.max(0, b));
      hdr[off + 3] = 0x3c00;
    }
  }

  const sky = new T.DataTexture(hdr, width, height, T.RGBAFormat, T.HalfFloatType);
  sky.mapping = T.EquirectangularReflectionMapping;
  sky.colorSpace = T.LinearSRGBColorSpace;
  sky.minFilter = T.LinearFilter;
  sky.magFilter = T.LinearFilter;
  sky.generateMipmaps = false;
  sky.needsUpdate = true;
  return sky;
}

// Babylon .env packs six RGBD WebP images per mip. Only the base level
// is needed. Three prefilters the radiance for its own roughness model.
export async function panorama(name: string, signal: AbortSignal): Promise<T.Texture> {
  if (isOfflineStandalone()) {
    signal.throwIfAborted();
    return proceduralSky(name);
  }
  try {
    const response = await fetch(path + name + '.env', { signal });
    if (!response.ok) throw Error('Sky image unavailable');
    const bytes = new Uint8Array(await response.arrayBuffer());
    const end = bytes.indexOf(0, 8);
    const header = JSON.parse(new TextDecoder().decode(bytes.subarray(8, end)));
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = header.width;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    const faces: T.DataTexture[] = [];
    const linear = Float32Array.from({ length: 256 }, (_, i) => (i / 255) ** 2.2);
    for (const { position, length } of header.specular.mipmaps.slice(0, 6)) {
      signal.throwIfAborted();
      const start = end + 1 + position;
      const face = await createImageBitmap(
        new Blob([bytes.subarray(start, start + length)], { type: header.imageType }),
      );
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.save();
      context.translate(0, canvas.height);
      context.scale(1, -1);
      context.drawImage(face, 0, 0);
      context.restore();
      face.close();
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      const hdr = new Uint16Array(pixels.length);
      for (let i = 0; i < pixels.length; i += 4) {
        const gain = 255 / Math.max(1, pixels[i + 3]!);
        for (let j = 0; j < 3; j++) hdr[i + j] = T.DataUtils.toHalfFloat(linear[pixels[i + j]!]! * gain);
        hdr[i + 3] = 0x3c00;
      }
      faces.push(new T.DataTexture(hdr, canvas.width, canvas.height, T.RGBAFormat, T.HalfFloatType));
    }
    const sky = new T.CubeTexture(faces);
    sky.type = T.HalfFloatType;
    sky.colorSpace = T.LinearSRGBColorSpace;
    sky.needsUpdate = true;
    return sky;
  } catch (err) {
    if (signal.aborted) throw err;
    return proceduralSky(name);
  }
}

function makeCanvasTexture(
  size: number,
  paint: (data: Uint8ClampedArray, height: Float32Array, size: number) => void,
  withNormal: false,
): T.CanvasTexture;
function makeCanvasTexture(
  size: number,
  paint: (data: Uint8ClampedArray, height: Float32Array, size: number) => void,
  withNormal: true,
  normalStrength?: number,
): { map: T.CanvasTexture; normalMap: T.CanvasTexture };
function makeCanvasTexture(
  size: number,
  paint: (data: Uint8ClampedArray, height: Float32Array, size: number) => void,
  withNormal: boolean,
  normalStrength = 2.0,
) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const height = new Float32Array(size * size);
  paint(img.data, height, size);
  ctx.putImageData(img, 0, 0);

  const map = new T.CanvasTexture(canvas);
  map.colorSpace = T.SRGBColorSpace;
  map.wrapS = map.wrapT = T.RepeatWrapping;
  map.anisotropy = 4;
  map.needsUpdate = true;
  if (!withNormal) return map;

  const nCanvas = document.createElement('canvas');
  nCanvas.width = nCanvas.height = size;
  const nCtx = nCanvas.getContext('2d')!;
  const nImg = nCtx.createImageData(size, size);
  const nd = nImg.data;
  const at = (x: number, y: number) => height[((y + size) % size) * size + ((x + size) % size)]!;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * normalStrength;
      const dy = (at(x, y + 1) - at(x, y - 1)) * normalStrength;
      const inv = 1 / Math.hypot(dx, dy, 1);
      const off = (y * size + x) * 4;
      nd[off] = Math.round((-dx * inv * 0.5 + 0.5) * 255);
      nd[off + 1] = Math.round((-dy * inv * 0.5 + 0.5) * 255);
      nd[off + 2] = Math.round((inv * 0.5 + 0.5) * 255);
      nd[off + 3] = 255;
    }
  }
  nCtx.putImageData(nImg, 0, 0);
  const normalMap = new T.CanvasTexture(nCanvas);
  normalMap.wrapS = normalMap.wrapT = T.RepeatWrapping;
  normalMap.anisotropy = 4;
  normalMap.needsUpdate = true;
  return { map, normalMap };
}

function proceduralTextures() {
  const clampByte = (v: number) => Math.max(0, Math.min(255, Math.round(v)));

  const grass = makeCanvasTexture(
    256,
    (data, _h, size) => {
      for (let y = 0; y < size; y++) {
        const v = y / size;
        for (let x = 0; x < size; x++) {
          const u = x / size;
          const macro = tileFbm(u, v, 4, 3, 11);
          const fine = tileNoise(u, v, 48, 48, 29);
          const blade = tileNoise(u, v, 96, 32, 53);
          const mix = macro * 0.55 + fine * 0.25 + blade * 0.2;
          const off = (y * size + x) * 4;
          data[off] = clampByte(78 + mix * 54);
          data[off + 1] = clampByte(106 + mix * 64);
          data[off + 2] = clampByte(56 + mix * 38);
          data[off + 3] = 255;
        }
      }
    },
    false,
  );

  // Paving / concrete tiles (brightness ~0.65 so model.ts * 1.55 hits natural stone/concrete).
  const paving = makeCanvasTexture(
    256,
    (data, height, size) => {
      const cells = 4;
      for (let y = 0; y < size; y++) {
        const v = y / size;
        const cy = Math.floor(v * cells);
        const ly = v * cells - cy;
        for (let x = 0; x < size; x++) {
          const u = x / size;
          const cx = Math.floor(u * cells);
          const lx = u * cells - cx;
          const edge = Math.min(lx, 1 - lx, ly, 1 - ly);
          const seam = edge < 0.035 ? edge / 0.035 : 1;
          const tileTone = (hash2(cx, cy, cells, cells, 101) - 0.5) * 18;
          const grain = (tileFbm(u, v, 12, 3, 131) - 0.5) * 26;
          const h = seam * (0.78 + grain * 0.006);
          height[y * size + x] = h;
          const lum = (162 + tileTone + grain) * (0.68 + 0.32 * seam);
          const off = (y * size + x) * 4;
          data[off] = clampByte(lum + 3);
          data[off + 1] = clampByte(lum + 1);
          data[off + 2] = clampByte(lum - 4);
          data[off + 3] = 255;
        }
      }
    },
    true,
    2.2,
  );

  // Brick masonry (brightness ~0.43 so model.ts * 2.45 hits rich warm brick without clipping).
  const brick = makeCanvasTexture(
    256,
    (data, height, size) => {
      const rows = 8;
      const cols = 4;
      for (let y = 0; y < size; y++) {
        const v = y / size;
        const ry = Math.floor(v * rows);
        const ly = v * rows - ry;
        const shift = (ry & 1) * 0.5;
        for (let x = 0; x < size; x++) {
          const u = x / size;
          const ux = (u * cols + shift) % cols;
          const rx = Math.floor(ux);
          const lx = ux - rx;
          const mortarY = ly < 0.12 || ly > 0.92;
          const mortarX = lx < 0.05 || lx > 0.96;
          const isMortar = mortarX || mortarY;
          const grain = (tileFbm(u, v, 16, 3, 211) - 0.5) * 22;
          const tone = hash2(rx, ry, cols, rows, 223);
          const off = (y * size + x) * 4;
          if (isMortar) {
            height[y * size + x] = 0.25 + grain * 0.004;
            const m = 114 + grain * 0.5;
            data[off] = clampByte(m + 4);
            data[off + 1] = clampByte(m + 1);
            data[off + 2] = clampByte(m - 5);
          } else {
            const bevel = Math.min((ly - 0.12) / 0.08, (0.92 - ly) / 0.08, (lx - 0.05) / 0.05, (0.96 - lx) / 0.05, 1);
            height[y * size + x] = 0.55 + 0.4 * bevel + grain * 0.006;
            data[off] = clampByte(118 + tone * 34 + grain * 0.7);
            data[off + 1] = clampByte(78 + tone * 24 + grain * 0.5);
            data[off + 2] = clampByte(62 + tone * 18 + grain * 0.4);
          }
          data[off + 3] = 255;
        }
      }
    },
    true,
    2.6,
  );

  // Exterior stone/panel cladding (brightness ~0.66 for Limestone & Graphite finishes).
  const cladding = makeCanvasTexture(
    256,
    (data, height, size) => {
      const courses = 6;
      const cols = 3;
      for (let y = 0; y < size; y++) {
        const v = y / size;
        const ry = Math.floor(v * courses);
        const ly = v * courses - ry;
        const shift = (ry & 1) * 0.333;
        for (let x = 0; x < size; x++) {
          const u = x / size;
          const ux = (u * cols + shift) % cols;
          const rx = Math.floor(ux);
          const lx = ux - rx;
          const seam = Math.min(ly / 0.06, (1 - ly) / 0.06, lx / 0.03, (1 - lx) / 0.03, 1);
          const tone = (hash2(rx, ry, cols, courses, 307) - 0.5) * 16;
          const streak = (tileNoise(u, v, 8, 32, 317) - 0.5) * 14;
          const fine = (tileNoise(u, v, 32, 32, 331) - 0.5) * 10;
          height[y * size + x] = 0.3 + 0.65 * seam + fine * 0.004;
          const lum = (168 + tone + streak + fine) * (0.76 + 0.24 * seam);
          const off = (y * size + x) * 4;
          data[off] = clampByte(lum + 2);
          data[off + 1] = clampByte(lum + 1);
          data[off + 2] = clampByte(lum - 2);
          data[off + 3] = 255;
        }
      }
    },
    true,
    1.8,
  );

  return { grass, paving, brick, cladding };
}

export function textures(manager: T.LoadingManager) {
  if (isOfflineStandalone()) {
    return proceduralTextures();
  }
  const loader = new T.TextureLoader(manager);
  const load = (name: string, normal = false) => {
    const map = loader.load(path + name + (normal ? '-n' : '') + '.jpg');
    if (!normal) map.colorSpace = T.SRGBColorSpace;
    map.wrapS = map.wrapT = T.RepeatWrapping;
    map.anisotropy = 4;
    return map;
  };
  const pair = (name: string) => ({ map: load(name), normalMap: load(name, true) });
  const grass = load('grass_ground');
  return {
    grass,
    paving: pair('concrete_pavement_02'),
    brick: pair('brick_wall_11'),
    cladding: pair('exterior_wall_cladding_03'),
  };
}

export type Maps = ReturnType<typeof textures>;
export function release(root: T.Object3D, disposeMaps = false) {
  const materials = new Set<T.Material>();
  root.traverse(obj => {
    if (obj instanceof T.Mesh || obj instanceof T.Line || obj instanceof T.Sprite) {
      if (!(obj instanceof T.Sprite)) obj.geometry.dispose();
      if (obj instanceof T.InstancedMesh) obj.dispose();
      for (const m of Array.isArray(obj.material) ? obj.material : [obj.material]) materials.add(m);
    }
    if (obj instanceof T.DirectionalLight) obj.shadow.dispose();
  });
  for (const m of materials) {
    if (disposeMaps) for (const v of Object.values(m)) if (v instanceof T.Texture) v.dispose();
    m.dispose();
  }
  root.clear();
}
