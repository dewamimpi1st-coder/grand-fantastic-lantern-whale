// The Lantern Whale of the Cloud Sea
// A deterministic, dependency-free renderer: a colossal sky-whale with a
// lantern-lit belly swims over a sea of clouds between floating islands,
// under a ringed planet and aurora ribbons. No people anywhere.
// Writes /output/entry.png (1024x1024) when run by the grader; when run
// locally with an argument, writes the PNG to that path instead.

import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

const OUT = 1024;
const SS = 2;                 // supersampling factor for antialiasing
const W = OUT * SS;
const H = OUT * SS;

// ---------- deterministic RNG (mulberry32) ----------
let seed = 0x9e3779b9;
function rnd(): number {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
function rr(a: number, b: number): number { return a + rnd() * (b - a); }

// ---------- colour helpers ----------
type RGB = [number, number, number];
function hex(h: number): RGB {
  return [((h >> 16) & 255) / 255, ((h >> 8) & 255) / 255, (h & 255) / 255];
}
function mix(a: RGB, b: RGB, t: number): RGB {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
function shade(c: RGB, f: number): RGB { return [c[0] * f, c[1] * f, c[2] * f]; }
function clamp01(v: number): number { return v < 0 ? 0 : v > 1 ? 1 : v; }
function smooth(a: number, b: number, x: number): number {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}

// ---------- value noise / fbm ----------
const PERM = new Uint8Array(512);
{
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    const t = p[i]; p[i] = p[j]; p[j] = t;
  }
  for (let i = 0; i < 512; i++) PERM[i] = p[i & 255];
}
function lattice(ix: number, iy: number): number {
  return PERM[(PERM[ix & 255] + iy) & 255] / 255;
}
function vnoise(x: number, y: number): number {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  const a = lattice(ix, iy), b = lattice(ix + 1, iy);
  const c = lattice(ix, iy + 1), d = lattice(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}
function fbm(x: number, y: number, oct: number): number {
  let s = 0, amp = 0.5, f = 1, norm = 0;
  for (let i = 0; i < oct; i++) {
    s += amp * vnoise(x * f, y * f);
    norm += amp; amp *= 0.5; f *= 2.03;
  }
  return s / norm;
}

// ---------- frame buffer ----------
const buf = new Float32Array(W * H * 3);
function px(x: number, y: number, c: RGB, a: number): void {
  if (x < 0 || y < 0 || x >= W || y >= H || a <= 0) return;
  const i = (y * W + x) * 3;
  const ia = 1 - a;
  buf[i] = buf[i] * ia + c[0] * a;
  buf[i + 1] = buf[i + 1] * ia + c[1] * a;
  buf[i + 2] = buf[i + 2] * ia + c[2] * a;
}
function addPx(x: number, y: number, c: RGB, a: number): void {
  if (x < 0 || y < 0 || x >= W || y >= H || a <= 0) return;
  const i = (y * W + x) * 3;
  buf[i] += c[0] * a; buf[i + 1] += c[1] * a; buf[i + 2] += c[2] * a;
}

// Soft radial glow (additive).
function glow(cx: number, cy: number, rad: number, c: RGB, strength: number): void {
  const x0 = Math.max(0, Math.floor(cx - rad)), x1 = Math.min(W - 1, Math.ceil(cx + rad));
  const y0 = Math.max(0, Math.floor(cy - rad)), y1 = Math.min(H - 1, Math.ceil(cy + rad));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = (x - cx) / rad, dy = (y - cy) / rad;
      const d2 = dx * dx + dy * dy;
      if (d2 >= 1) continue;
      const fall = Math.pow(1 - d2, 2.2);
      addPx(x, y, c, fall * strength);
    }
  }
}

// Filled soft disc.
function disc(cx: number, cy: number, rad: number, c: RGB, a: number): void {
  const x0 = Math.max(0, Math.floor(cx - rad - 2)), x1 = Math.min(W - 1, Math.ceil(cx + rad + 2));
  const y0 = Math.max(0, Math.floor(cy - rad - 2)), y1 = Math.min(H - 1, Math.ceil(cy + rad + 2));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const d = Math.hypot(x - cx, y - cy);
      const cov = clamp01(rad - d + 0.5);
      if (cov > 0) px(x, y, c, a * cov);
    }
  }
}

// Thick soft line segment (round caps).
function stroke(xa: number, ya: number, xb: number, yb: number, width: number, c: RGB, a: number): void {
  const rad = width / 2;
  const x0 = Math.max(0, Math.floor(Math.min(xa, xb) - rad - 2));
  const x1 = Math.min(W - 1, Math.ceil(Math.max(xa, xb) + rad + 2));
  const y0 = Math.max(0, Math.floor(Math.min(ya, yb) - rad - 2));
  const y1 = Math.min(H - 1, Math.ceil(Math.max(ya, yb) + rad + 2));
  const dx = xb - xa, dy = yb - ya;
  const len2 = dx * dx + dy * dy || 1;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      let t = ((x - xa) * dx + (y - ya) * dy) / len2;
      t = clamp01(t);
      const d = Math.hypot(x - (xa + dx * t), y - (ya + dy * t));
      const cov = clamp01(rad - d + 0.5);
      if (cov > 0) px(x, y, c, a * cov);
    }
  }
}

// Polygon fill with a per-pixel shader (scanline, even-odd).
type Pt = [number, number];
function polyFill(pts: Pt[], shader: (x: number, y: number) => [RGB, number]): void {
  let minY = Infinity, maxY = -Infinity;
  for (const p of pts) { if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1]; }
  const y0 = Math.max(0, Math.floor(minY)), y1 = Math.min(H - 1, Math.ceil(maxY));
  const n = pts.length;
  for (let y = y0; y <= y1; y++) {
    const yc = y + 0.5;
    const xs: number[] = [];
    for (let i = 0; i < n; i++) {
      const [xa, ya] = pts[i];
      const [xb, yb] = pts[(i + 1) % n];
      if ((ya <= yc && yb > yc) || (yb <= yc && ya > yc)) {
        xs.push(xa + ((yc - ya) / (yb - ya)) * (xb - xa));
      }
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const xa = Math.max(0, Math.floor(xs[k])), xb = Math.min(W - 1, Math.ceil(xs[k + 1]));
      for (let x = xa; x <= xb; x++) {
        const [c, a] = shader(x, y);
        if (a > 0) px(x, y, c, a);
      }
    }
  }
}

// Cubic bezier sampling into a polyline.
function bez(p0: Pt, p1: Pt, p2: Pt, p3: Pt, steps: number): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, u = 1 - t;
    out.push([
      u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
      u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
    ]);
  }
  return out;
}
function strokePath(pts: Pt[], width: number, c: RGB, a: number): void {
  for (let i = 0; i + 1 < pts.length; i++) {
    stroke(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], width, c, a);
  }
}

// ---------- scene (design coordinates are in the 1024x1024 output space) ----------
const S = (v: number): number => v * SS;
function P(x: number, y: number): Pt { return [S(x), S(y)]; }

function ellipseSoft(cx: number, cy: number, rx: number, ry: number, c: RGB, a: number): void {
  const x0 = Math.max(0, Math.floor(S(cx - rx))), x1 = Math.min(W - 1, Math.ceil(S(cx + rx)));
  const y0 = Math.max(0, Math.floor(S(cy - ry))), y1 = Math.min(H - 1, Math.ceil(S(cy + ry)));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = (x / SS - cx) / rx, dy = (y / SS - cy) / ry;
      const d2 = dx * dx + dy * dy;
      if (d2 >= 1) continue;
      const fall = Math.pow(1 - d2, 1.6);
      px(x, y, c, a * fall);
    }
  }
}

function paintSky(): void {
  const top = hex(0x0a0f2e), mid = hex(0x1c2c63), low = hex(0x2f6f8f), hor = hex(0x7fb2b5);
  const nebA = hex(0x3b2a6e), nebB = hex(0x14586e);
  for (let y = 0; y < H; y++) {
    const v = y / H;
    let base: RGB;
    if (v < 0.42) base = mix(top, mid, smooth(0, 0.42, v));
    else if (v < 0.72) base = mix(mid, low, smooth(0.42, 0.72, v));
    else base = mix(low, hor, smooth(0.72, 1, v));
    for (let x = 0; x < W; x++) {
      const u = x / W;
      const neb = fbm(u * 3.1 + 7, v * 3.1 + 2, 4);
      let c = mix(base, nebA, smooth(0.55, 0.85, neb) * 0.35 * (1 - v));
      c = mix(c, nebB, smooth(0.6, 0.9, fbm(u * 2.3 + 21, v * 2.3 + 9, 3)) * 0.25 * (1 - v * 0.7));
      // warm breath of light low on the left horizon
      const warm = Math.exp(-Math.pow((u - 0.18) / 0.34, 2)) * smooth(0.55, 0.95, v) * 0.20;
      c = mix(c, hex(0xf2a65a), warm);
      const i = (y * W + x) * 3;
      buf[i] = c[0]; buf[i + 1] = c[1]; buf[i + 2] = c[2];
    }
  }
}

function paintStars(): void {
  for (let i = 0; i < 900; i++) {
    const x = rr(0, 1024), y = Math.pow(rnd(), 1.35) * 760;
    const b = rr(0.25, 1) * (1 - y / 1100);
    const tint = rnd() < 0.18 ? hex(0xffd9a0) : rnd() < 0.3 ? hex(0xaee6ff) : hex(0xffffff);
    disc(S(x), S(y), S(rr(0.5, 1.5)), tint, b * 0.9);
    if (rnd() < 0.045) { // sparkle cross on the brightest few
      const r = rr(4, 9);
      stroke(S(x - r), S(y), S(x + r), S(y), S(0.9), tint, b * 0.55);
      stroke(S(x), S(y - r), S(x), S(y + r), S(0.9), tint, b * 0.55);
      glow(S(x), S(y), S(r * 2.4), tint, b * 0.10);
    }
  }
}

function paintAurora(): void {
  const green = hex(0x3dffb0), teal = hex(0x2fd4e8), violet = hex(0x8a6bff);
  for (let band = 0; band < 2; band++) {
    const yBase = band === 0 ? 118 : 196;
    const amp = band === 0 ? 52 : 38;
    const thick = band === 0 ? 120 : 84;
    const phase = band * 2.1;
    for (let x = 0; x < W; x++) {
      const u = x / W;
      const centre = yBase + Math.sin(u * 5.2 + phase) * amp + Math.sin(u * 11.7 + phase * 2) * 14;
      const ray = 0.55 + 0.45 * fbm(u * 26 + band * 13, band * 4.7, 3);
      const fadeEnds = smooth(0, 0.16, u) * (1 - smooth(0.86, 1, u) * 0.55);
      for (let dy = -thick; dy < thick; dy += 1) {
        const y = Math.round(S(centre + dy));
        if (y < 0 || y >= H) continue;
        const t = dy / thick;                       // -1 top .. 1 bottom
        const prof = Math.exp(-Math.pow((t + 0.25) / 0.52, 2));
        if (prof < 0.012) continue;
        const col = t < -0.1 ? mix(violet, green, smooth(-1, -0.1, t))
                             : mix(green, teal, smooth(-0.1, 0.9, t));
        addPx(x, y, col, prof * ray * fadeEnds * (band === 0 ? 0.42 : 0.28));
      }
    }
  }
}

function paintPlanet(): void {
  const cx = 772, cy = 208, rad = 118;
  glow(S(cx), S(cy), S(rad * 2.5), hex(0xe8a0b4), 0.20);
  glow(S(cx), S(cy), S(rad * 1.45), hex(0xffd9c0), 0.16);
  const tilt = -0.30; // ring tilt, radians
  const ringRx = 222, ringRy = 54;
  const ringPoint = (ang: number, scale: number): Pt => {
    const ex = Math.cos(ang) * ringRx * scale, ey = Math.sin(ang) * ringRy * scale;
    return P(cx + ex * Math.cos(tilt) - ey * Math.sin(tilt),
             cy + ex * Math.sin(tilt) + ey * Math.cos(tilt));
  };
  const drawRing = (front: boolean): void => {
    for (let i = 0; i < 260; i++) {
      const a0 = (i / 260) * Math.PI * 2, a1 = ((i + 1) / 260) * Math.PI * 2;
      const mid = (a0 + a1) / 2;
      const isFront = Math.sin(mid) > 0;
      if (isFront !== front) continue;
      for (const [scale, wid, col, al] of [
        [1.0, 13, hex(0xf3cf9f), 0.50],
        [0.93, 7, hex(0xe8a8b8), 0.55],
        [1.08, 5, hex(0xbfe3f2), 0.40],
        [0.86, 4, hex(0xd9b8e8), 0.45],
      ] as [number, number, RGB, number][]) {
        const p0 = ringPoint(a0, scale), p1 = ringPoint(a1, scale);
        stroke(p0[0], p0[1], p1[0], p1[1], S(wid), col, al);
      }
    }
  };
  drawRing(false);
  // sphere with bands and a soft terminator (light from upper left)
  const x0 = Math.max(0, Math.floor(S(cx - rad))), x1 = Math.min(W - 1, Math.ceil(S(cx + rad)));
  const y0 = Math.max(0, Math.floor(S(cy - rad))), y1 = Math.min(H - 1, Math.ceil(S(cy + rad)));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = (x / SS - cx) / rad, dy = (y / SS - cy) / rad;
      const d2 = dx * dx + dy * dy;
      if (d2 > 1) continue;
      const nz = Math.sqrt(1 - d2);
      const lambert = clamp01((-0.55 * dx - 0.45 * dy + 0.72 * nz) * 0.85 + 0.28);
      const band = 0.5 + 0.5 * Math.sin(dy * 9.5 + fbm(dx * 2.4 + 4, dy * 2.4, 3) * 3.2);
      let c = mix(hex(0xc97b8a), hex(0xf2c9a4), band);
      c = mix(c, hex(0xf7e3c8), smooth(0.72, 0.95, band) * 0.6);
      c = mix(hex(0x2a2a5e), c, 0.18 + 0.82 * lambert);
      // bright limb on the lit side
      const limb = smooth(0.86, 1, Math.sqrt(d2)) * clamp01(-dx * 0.8 - dy * 0.5 + 0.4);
      c = mix(c, hex(0xfff0d8), limb * 0.55);
      px(x, y, c, clamp01((1 - Math.sqrt(d2)) * rad * SS + 0.5));
    }
  }
  drawRing(true);
  // two small moons
  disc(S(566), S(120), S(15), hex(0xdfe9f5), 0.95);
  disc(S(560), S(114), S(13), hex(0x2c3a6e), 0.55);
  glow(S(566), S(120), S(42), hex(0xbfe0ff), 0.12);
  disc(S(952), S(352), S(9), hex(0xf2d8c8), 0.9);
  glow(S(952), S(352), S(28), hex(0xffd9b8), 0.10);
}

function paintIsland(cx: number, cy: number, w: number, haze: number, detail: boolean): void {
  const depth = w * rr(0.95, 1.25);
  const rockTop = mix(hex(0x4a4f78), hex(0x5f7fb0), haze);
  const rockLow = mix(hex(0x232847), hex(0x4a6396), haze);
  const grass = mix(hex(0x2f9e7e), hex(0x6fa8b8), haze);
  const grassLit = mix(hex(0x63d6a4), hex(0x9fc8c8), haze);
  // jagged rock cone: wide shoulders tapering to a broken point
  const pts: Pt[] = [];
  const steps = 11;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;                       // 0 left rim .. 1 right rim
    const x = cx - w / 2 + w * t;
    const taper = Math.sin(Math.PI * clamp01(t)) ** 0.38;
    pts.push(P(x, cy + depth * (1 - taper) * 0.42 + rr(-5, 5) * (detail ? 1 : 0.4)));
  }
  pts.push(P(cx + w * 0.34, cy + depth * 0.52));
  pts.push(P(cx + w * 0.16, cy + depth * 0.78));
  pts.push(P(cx + rr(-10, 10), cy + depth));
  pts.push(P(cx - w * 0.18, cy + depth * 0.74));
  pts.push(P(cx - w * 0.36, cy + depth * 0.48));
  polyFill(pts, (x, y) => {
    const u = x / SS, v = y / SS;
    const t = clamp01((v - cy) / depth);
    let c = mix(rockTop, rockLow, smooth(0, 0.85, t));
    const strata = 0.5 + 0.5 * Math.sin(v * 0.30 + fbm(u * 0.02, v * 0.02, 3) * 7);
    c = shade(c, 0.93 + strata * 0.13);
    const lit = clamp01(1 - Math.abs(u - (cx - w * 0.20)) / (w * 0.5));
    c = mix(c, shade(rockTop, 1.4), lit * 0.4 * (1 - t));
    const edgeShade = smooth(0.30, 0.5, Math.abs(u - cx) / w);
    c = shade(c, 1 - edgeShade * 0.35);
    return [c, 1];
  });
  // grassy cap hugging the rim, with an overhanging lip
  const cap: Pt[] = [];
  for (let i = 0; i <= 24; i++) {
    const t = i / 24, ang = Math.PI * t;
    cap.push(P(cx - Math.cos(ang) * w * 0.515, cy - Math.sin(ang) * w * 0.115 + 5));
  }
  cap.push(P(cx + w * 0.49, cy + w * 0.10), P(cx + w * 0.30, cy + w * 0.055),
           P(cx - w * 0.30, cy + w * 0.055), P(cx - w * 0.49, cy + w * 0.10));
  polyFill(cap, (x, y) => {
    const u = x / SS, v = y / SS;
    const n = fbm(u * 0.045 + cx, v * 0.045, 3);
    let c = mix(grass, grassLit, smooth(0.35, 0.8, n));
    c = mix(c, hex(0xb8f2c8), smooth(0.78, 0.95, n) * 0.5 * (1 - haze));
    return [c, 1];
  });
  if (!detail) return;
  // trees with glowing canopies
  const trees = Math.max(2, Math.round(w / 55));
  for (let i = 0; i < trees; i++) {
    const tx = cx + rr(-0.38, 0.38) * w;
    const ty = cy - w * 0.10 * Math.cos((tx - cx) / (w * 0.52) * Math.PI / 2) + 2;
    const th = rr(26, 46) * (w / 220 + 0.45);
    stroke(S(tx), S(ty), S(tx + rr(-4, 4)), S(ty - th), S(4.5), hex(0x2c2440), 0.95);
    const blobs = 5;
    for (let b = 0; b < blobs; b++) {
      const bx = tx + rr(-th * 0.42, th * 0.42), by = ty - th + rr(-th * 0.3, th * 0.22);
      const br = rr(th * 0.30, th * 0.48);
      disc(S(bx), S(by), S(br), mix(hex(0x14584e), hex(0x2f9e7e), rnd()), 0.94);
      disc(S(bx - br * 0.3), S(by - br * 0.35), S(br * 0.55), hex(0x4fc492), 0.45);
    }
    for (let g = 0; g < 14; g++) {           // firefly fruit in the canopy
      const gx = tx + rr(-th * 0.55, th * 0.55), gy = ty - th + rr(-th * 0.45, th * 0.35);
      disc(S(gx), S(gy), S(rr(1.2, 2.4)), hex(0xffd98a), 0.95);
      glow(S(gx), S(gy), S(9), hex(0xffbe5a), 0.10);
    }
  }
  // waterfall off one edge, dissolving into mist
  const wx = cx + (rnd() < 0.5 ? -1 : 1) * w * rr(0.30, 0.42);
  for (let sLine = 0; sLine < 7; sLine++) {
    const ox = wx + rr(-7, 7);
    const len = depth * rr(0.55, 0.95);
    const path = bez(P(ox, cy + 4), P(ox + rr(-3, 3), cy + len * 0.4),
                     P(ox + rr(-6, 6), cy + len * 0.75), P(ox + rr(-9, 9), cy + len), 18);
    for (let i = 0; i + 1 < path.length; i++) {
      const fade = 1 - i / path.length;
      stroke(path[i][0], path[i][1], path[i + 1][0], path[i + 1][1],
             S(2.6), hex(0xcfeeff), 0.34 * fade + 0.05);
    }
  }
  ellipseSoft(wx, cy + depth * 0.92, w * 0.22, 16, hex(0xd8ecf8), 0.20);
  // hanging vines with tiny lanterns
  for (let i = 0; i < 5; i++) {
    const vx = cx + rr(-0.45, 0.45) * w;
    const vl = rr(30, 80);
    const path = bez(P(vx, cy + 6), P(vx + rr(-8, 8), cy + vl * 0.5),
                     P(vx + rr(-10, 10), cy + vl * 0.8), P(vx + rr(-12, 12), cy + vl), 14);
    strokePath(path, S(1.8), hex(0x2f8a6e), 0.8);
    const tip = path[path.length - 1];
    disc(tip[0], tip[1], S(3), hex(0xffc46b), 0.95);
    glow(tip[0], tip[1], S(16), hex(0xffa63d), 0.16);
  }
}

function paintWhale(): void {
  // Outline built from beziers: blunt rounded head at left, broad
  // horizontal tail fluke (two swept lobes) at right.
  const top = bez(P(292, 470), P(368, 392), P(552, 356), P(692, 388), 40);
  const stalk = bez(P(692, 388), P(748, 384), P(788, 376), P(822, 362), 16);
  const flukeIn = bez(P(822, 362), P(856, 330), P(884, 312), P(908, 306), 14);
  const flukeNotch = bez(P(908, 306), P(884, 352), P(866, 384), P(856, 404), 14);
  const flukeOut = bez(P(856, 404), P(878, 438), P(896, 462), P(910, 486), 14);
  const under = bez(P(910, 486), P(852, 472), P(788, 460), P(736, 460), 16);
  const belly = bez(P(736, 460), P(648, 590), P(440, 628), P(330, 556), 40);
  const throat = bez(P(330, 556), P(292, 540), P(274, 506), P(292, 470), 14);
  const body = [...top, ...stalk, ...flukeIn, ...flukeNotch, ...flukeOut, ...under, ...belly, ...throat];

  // soft halo behind the whole creature
  glow(S(540), S(478), S(360), hex(0x4a7fd4), 0.10);

  const backCol = hex(0x2c4f8f), sideCol = hex(0x4a74b8), bellyCol = hex(0xd7e2f2);
  polyFill(body, (x, y) => {
    const u = x / SS, v = y / SS;
    // vertical form: dark back, lit flank, pale belly
    const bellyLine = 560 - Math.sin(clamp01((u - 300) / 460) * Math.PI) * 26;
    let c = mix(backCol, sideCol, smooth(392, 500, v));
    c = mix(c, bellyCol, smooth(bellyLine - 46, bellyLine + 30, v));
    // mottled skin
    const m = fbm(u * 0.016 + 31, v * 0.016, 4);
    c = shade(c, 0.90 + m * 0.22);
    const speck = smooth(0.72, 0.9, fbm(u * 0.05 + 3, v * 0.05, 3));
    c = mix(c, hex(0x9fc8f2), speck * 0.28 * (1 - smooth(bellyLine - 30, bellyLine + 20, v)));
    // warm underlight thrown up from the cloud sea
    c = mix(c, hex(0xf2b27a), smooth(bellyLine + 6, bellyLine + 66, v) * 0.20);
    // cool light wrapping from the planet side
    c = mix(c, hex(0xa8d8f8), smooth(560, 820, u) * 0.14);
    return [c, 1];
  });

  // throat pleats
  for (let i = 0; i < 6; i++) {
    const t = i / 5;
    const path = bez(P(330 + t * 150, 548 - t * 6), P(390 + t * 150, 596 - t * 22),
                     P(470 + t * 130, 600 - t * 34), P(545 + t * 105, 566 - t * 44), 22);
    strokePath(path, S(2.2), hex(0x8fa8c8), 0.35);
  }

  // flowing ribbon fins along the back, swept toward the tail
  for (const [fx, fy, fh, sweep] of [[446, 392, 62, 58], [538, 376, 76, 66], [628, 380, 58, 52]] as const) {
    const fin = [
      ...bez(P(fx - 40, fy + 10), P(fx - 18, fy - fh * 0.62), P(fx + sweep * 0.5, fy - fh), P(fx + sweep, fy - fh * 0.86), 16),
      ...bez(P(fx + sweep, fy - fh * 0.86), P(fx + sweep * 0.55, fy - fh * 0.42), P(fx + 30, fy - 2), P(fx + 42, fy + 12), 14),
    ];
    polyFill(fin, (x, y) => {
      const v = y / SS;
      const c = mix(hex(0x7fe8e0), hex(0x3a7fd4), smooth(fy - fh, fy + 12, v));
      return [c, 0.40];
    });
    strokePath(fin.slice(0, 17), S(2.6), hex(0xbdf6ee), 0.7);
    // fine rays inside the ribbon
    for (let rI = 0; rI < 4; rI++) {
      const t = rI / 3;
      strokePath(bez(P(fx - 26 + t * 46, fy + 6), P(fx + sweep * t * 0.6, fy - fh * 0.5),
                     P(fx + sweep * (0.4 + t * 0.55), fy - fh * 0.8), P(fx + sweep * (0.55 + t * 0.42), fy - fh * 0.88), 12),
                 S(1.6), hex(0xd8fff8), 0.35);
    }
  }

  // pectoral fin sweeping down and back
  const fin = [
    ...bez(P(468, 566), P(512, 640), P(566, 688), P(636, 706), 22),
    ...bez(P(636, 706), P(584, 640), P(552, 590), P(548, 552), 18),
    ...bez(P(548, 552), P(516, 548), P(488, 554), P(468, 566), 10),
  ];
  polyFill(fin, (x, y) => {
    const v = y / SS;
    let c = mix(hex(0x3a63a8), hex(0x274a86), smooth(552, 706, v));
    c = mix(c, hex(0x9fe8ff), smooth(660, 706, v) * 0.35);
    return [c, 0.96];
  });
  strokePath(fin.slice(0, 23), S(2.6), hex(0x9fe8ff), 0.5);

  // rim light along the back and fluke
  strokePath(top, S(3.4), hex(0xaeeaff), 0.75);
  strokePath(stalk, S(3), hex(0xaeeaff), 0.65);
  strokePath(flukeIn, S(2.8), hex(0xaeeaff), 0.6);
  strokePath(flukeOut, S(2.6), hex(0x8fd4f2), 0.45);

  // lantern spots: two arcs of glowing amber lights along the flank
  const lantern = (x: number, y: number, r: number): void => {
    glow(S(x), S(y), S(r * 5.2), hex(0xffa63d), 0.30);
    disc(S(x), S(y), S(r), hex(0xffd98a), 0.98);
    disc(S(x), S(y), S(r * 0.45), hex(0xfff6da), 1);
  };
  for (let i = 0; i < 15; i++) {
    const t = i / 14;
    const x = 356 + t * 372;
    const y = 556 - Math.sin(t * Math.PI) * 30 + Math.sin(t * 9) * 3;
    lantern(x, y, 4.6 - Math.abs(t - 0.45) * 3.4);
  }
  for (let i = 0; i < 11; i++) {
    const t = i / 10;
    const x = 398 + t * 300;
    const y = 516 - Math.sin(t * Math.PI) * 24;
    lantern(x, y, 2.9 - Math.abs(t - 0.5) * 1.6);
  }
  lantern(836, 352, 3.2); lantern(852, 442, 2.8); lantern(332, 528, 3.4);

  // eye and gentle mouth line
  disc(S(386), S(492), S(9), hex(0x10182e), 1);
  disc(S(383), S(488), S(3.2), hex(0xffffff), 0.95);
  glow(S(386), S(492), S(20), hex(0x9fe8ff), 0.10);
  strokePath(bez(P(290, 522), P(344, 544), P(408, 548), P(462, 536), 22), S(3), hex(0x1c2c52), 0.65);
  // brow ridge highlight
  strokePath(bez(P(362, 470), P(386, 462), P(412, 464), P(432, 476), 14), S(3), hex(0x9fc8f2), 0.5);

  // blowhole spout of drifting sparkles
  for (let i = 0; i < 46; i++) {
    const t = rnd();
    const x = 368 + (t - 0.5) * 190 * t + rr(-8, 8);
    const y = 398 - Math.sin(t * Math.PI * 0.62) * 128 + rr(-7, 7);
    const r = rr(1, 3.2) * (1 - t * 0.4);
    disc(S(x), S(y), S(r), hex(0xcdf2ff), rr(0.4, 0.95));
    if (rnd() < 0.3) glow(S(x), S(y), S(r * 6), hex(0x7fd4ff), 0.14);
  }
}

// A small distant calf following the same sky-road, hazed by distance.
function paintCalf(cx: number, cy: number, s: number): void {
  const q = (x: number, y: number): Pt => P(cx + x * s, cy + y * s);
  const body = [
    ...bez(q(-120, 6), q(-84, -34), q(30, -44), q(96, -22), 26),
    ...bez(q(96, -22), q(126, -34), q(146, -44), q(160, -52), 10),
    ...bez(q(160, -52), q(148, -24), q(140, -8), q(136, 2), 10),
    ...bez(q(136, 2), q(148, 20), q(156, 34), q(162, 46), 10),
    ...bez(q(162, 46), q(110, 30), q(70, 26), q(44, 28), 12),
    ...bez(q(44, 28), q(-16, 66), q(-86, 62), q(-112, 30), 26),
    ...bez(q(-112, 30), q(-126, 20), q(-126, 12), q(-120, 6), 8),
  ];
  polyFill(body, (x, y) => {
    const v = (y / SS - cy) / s;
    const c = mix(hex(0x35579c), hex(0x8fa8cc), smooth(-6, 44, v));
    return [mix(c, hex(0x2c4478), 0.35), 0.92];
  });
  strokePath(body.slice(0, 27), S(2), hex(0xaeeaff), 0.55);
  for (let i = 0; i < 8; i++) {
    const t = i / 7;
    const lx = cx + (-84 + t * 168) * s;
    const ly = cy + (34 - Math.sin(t * Math.PI) * 10) * s;
    disc(S(lx), S(ly), S(2.2 * s + 0.6), hex(0xffd98a), 0.95);
    glow(S(lx), S(ly), S(13 * s), hex(0xffa63d), 0.16);
  }
  disc(S(cx - 82 * s), S(cy + 4 * s), S(3.4 * s), hex(0x10182e), 1);
}

function paintJelly(cx: number, cy: number, r: number, hue: RGB, alpha: number): void {
  glow(S(cx), S(cy), S(r * 3.1), hue, 0.16 * alpha);
  const dome: Pt[] = [];
  for (let i = 0; i <= 26; i++) {
    const ang = Math.PI * (i / 26);
    dome.push(P(cx - Math.cos(ang) * r, cy - Math.sin(ang) * r * 0.82));
  }
  dome.push(P(cx + r * 0.7, cy + r * 0.16), P(cx, cy + r * 0.05), P(cx - r * 0.7, cy + r * 0.16));
  polyFill(dome, (x, y) => {
    const v = y / SS;
    const c = mix(shade(hue, 1.5), hue, smooth(cy - r * 0.82, cy + r * 0.16, v));
    return [c, 0.55 * alpha];
  });
  disc(S(cx), S(cy - r * 0.28), S(r * 0.34), hex(0xffffff), 0.35 * alpha);
  for (let i = 0; i < 6; i++) {
    const tx = cx + (i / 5 - 0.5) * r * 1.5;
    const len = r * rr(1.5, 2.3);
    const path = bez(P(tx, cy + r * 0.12), P(tx + rr(-r, r) * 0.4, cy + len * 0.4),
                     P(tx + rr(-r, r) * 0.5, cy + len * 0.75), P(tx + rr(-r, r) * 0.45, cy + len), 16);
    for (let k = 0; k + 1 < path.length; k++) {
      const fade = 1 - k / path.length;
      stroke(path[k][0], path[k][1], path[k + 1][0], path[k + 1][1],
             S(2), hue, 0.5 * alpha * fade);
    }
  }
}

function paintCloudSea(): void {
  // layered billows: far band paler, near band deeper, moonlit crests
  const bands: [number, number, RGB, RGB, number][] = [
    [700, 44, hex(0x7ea6cf), hex(0xc9e0f4), 0.55],
    [756, 56, hex(0x5d84b8), hex(0xaecdea), 0.75],
    [828, 70, hex(0x43699f), hex(0x8db2da), 0.9],
    [918, 90, hex(0x2f4f83), hex(0x6d92c0), 1.0],
    [1006, 104, hex(0x223c68), hex(0x54749f), 1.0],
  ];
  for (const [topY, puff, shadow, lit, alpha] of bands) {
    for (let i = 0; i < 46; i++) {
      const cx = rr(-60, 1084);
      const cy = topY + rr(-puff * 0.35, puff * 0.75);
      const rx = rr(puff * 1.5, puff * 3.1), ry = rx * rr(0.30, 0.42);
      ellipseSoft(cx, cy + ry * 0.35, rx, ry, shadow, alpha * 0.85);
      ellipseSoft(cx, cy, rx * 0.92, ry * 0.9, lit, alpha * 0.75);
      ellipseSoft(cx - rx * 0.18, cy - ry * 0.42, rx * 0.55, ry * 0.55,
                  mix(lit, hex(0xffffff), 0.45), alpha * 0.55);
    }
  }
  // deep base fading in under the lowest billows, no hard edge
  for (let y = Math.floor(S(790)); y < H; y++) {
    const t = clamp01((y / SS - 790) / 234);
    const c = mix(hex(0x3c5c92), hex(0x1e3460), t);
    for (let x = 0; x < W; x++) {
      const n = fbm(x / SS * 0.012 + 8, y / SS * 0.012, 3);
      px(x, y, shade(c, 0.9 + n * 0.2), t * t * 0.92);
    }
  }
  // moonlight path glittering under the planet
  for (let i = 0; i < 240; i++) {
    const y = rr(716, 1006);
    const spread = 26 + (y - 716) * 0.30;
    const x = 772 + (rnd() + rnd() - 1) * spread;
    const wdt = rr(3, 16) * (0.5 + (y - 716) / 420);
    stroke(S(x - wdt), S(y), S(x + wdt), S(y), S(1.7), hex(0xffe2b8), rr(0.10, 0.5));
  }
  // whale's soft shadow resting on the clouds
  ellipseSoft(540, 764, 300, 40, hex(0x1c2c52), 0.30);
  ellipseSoft(540, 758, 230, 30, hex(0x141f42), 0.26);
}

function paintForeground(): void {
  const cliff = (pts: Pt[], rim: Pt[]): void => {
    polyFill(pts, (x, y) => {
      const u = x / SS, v = y / SS;
      const n = fbm(u * 0.03 + 17, v * 0.03, 4);
      let c = mix(hex(0x1a2145), hex(0x0d1230), smooth(830, 1024, v));
      c = shade(c, 0.85 + n * 0.4);
      return [c, 1];
    });
    strokePath(rim, S(3.2), hex(0x6fa8d8), 0.55);
  };
  cliff(
    [P(-10, 1024), P(-10, 918), P(64, 884), P(150, 868), P(232, 896), P(300, 952), P(330, 1024)],
    bez(P(-10, 918), P(64, 884), P(150, 868), P(232, 896), 24));
  cliff(
    [P(1034, 1024), P(1034, 896), P(962, 862), P(876, 866), P(796, 906), P(736, 962), P(712, 1024)],
    bez(P(1034, 896), P(962, 862), P(876, 866), P(796, 906), 24));
  // glowing mushrooms and grass on both ledges
  const ledge = (x0: number, x1: number, yAt: (x: number) => number): void => {
    for (let i = 0; i < 9; i++) {
      const mx = rr(x0, x1), my = yAt(mx);
      const mh = rr(14, 34), capR = mh * rr(0.5, 0.72);
      stroke(S(mx), S(my), S(mx + rr(-3, 3)), S(my - mh), S(4.4), hex(0xd8e4f2), 0.9);
      const capPts: Pt[] = [];
      for (let k = 0; k <= 18; k++) {
        const ang = Math.PI * (k / 18);
        capPts.push(P(mx - Math.cos(ang) * capR, my - mh - Math.sin(ang) * capR * 0.62));
      }
      polyFill(capPts, () => [mix(hex(0x2fd4c8), hex(0x7fe8e0), rnd() * 0.4), 0.95]);
      glow(S(mx), S(my - mh), S(capR * 2.6), hex(0x2fd4c8), 0.20);
      for (let d = 0; d < 4; d++) {
        disc(S(mx + rr(-capR, capR) * 0.7), S(my - mh - rr(0, capR * 0.4)), S(1.8), hex(0xeafffb), 0.9);
      }
    }
    for (let i = 0; i < 90; i++) {
      const gx = rr(x0, x1), gy = yAt(gx) + rr(0, 14);
      const gh = rr(12, 34), lean = rr(-9, 9);
      strokePath(bez(P(gx, gy), P(gx + lean * 0.3, gy - gh * 0.6),
                     P(gx + lean * 0.8, gy - gh * 0.9), P(gx + lean, gy - gh), 8),
                 S(2), mix(hex(0x1f6e5e), hex(0x3fae8a), rnd()), 0.9);
    }
  };
  ledge(6, 268, (x) => 918 - Math.sin(clamp01(x / 300) * Math.PI) * 44 + x * 0.02);
  ledge(756, 1018, (x) => 906 - Math.sin(clamp01((1024 - x) / 300) * Math.PI) * 38);
  // drifting fireflies in the foreground air
  for (let i = 0; i < 70; i++) {
    const x = rr(20, 1004), y = rr(600, 980);
    disc(S(x), S(y), S(rr(1, 2.2)), hex(0xffe2a0), rr(0.35, 0.95));
    if (rnd() < 0.4) glow(S(x), S(y), S(11), hex(0xffbe5a), 0.10);
  }
}

function paintMistBand(cy: number, thick: number, alpha: number): void {
  for (let y = Math.max(0, Math.floor(S(cy - thick))); y < Math.min(H, S(cy + thick)); y++) {
    const t = (y / SS - cy) / thick;
    const prof = Math.exp(-t * t * 2.4);
    for (let x = 0; x < W; x++) {
      const n = 0.6 + 0.4 * fbm(x / SS * 0.008 + cy, y / SS * 0.02, 3);
      px(x, y, hex(0xcfe2f2), alpha * prof * n);
    }
  }
}

function vignette(): void {
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const dx = x / W - 0.5, dy = y / H - 0.46;
      const d = Math.sqrt(dx * dx + dy * dy) * 1.42;
      const f = 1 - smooth(0.62, 1.05, d) * 0.42;
      const i = (y * W + x) * 3;
      buf[i] *= f; buf[i + 1] *= f; buf[i + 2] *= f;
    }
  }
}

// ---------- PNG encoding ----------
const CRC_TABLE = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c;
}
function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
function encodePng(): Uint8Array {
  // box-downscale SS x SS, gentle S-curve for richer colour, quantize
  const raw = new Uint8Array(OUT * OUT * 3);
  for (let y = 0; y < OUT; y++) {
    for (let x = 0; x < OUT; x++) {
      let r = 0, g = 0, b = 0;
      for (let dy = 0; dy < SS; dy++) {
        for (let dx = 0; dx < SS; dx++) {
          const i = ((y * SS + dy) * W + x * SS + dx) * 3;
          r += buf[i]; g += buf[i + 1]; b += buf[i + 2];
        }
      }
      const n = SS * SS;
      const curve = (v: number): number => {
        v = clamp01(v / n);
        return clamp01(v * v * (3 - 2 * v) * 0.22 + v * 0.78);
      };
      const o = (y * OUT + x) * 3;
      raw[o] = Math.round(curve(r) * 255);
      raw[o + 1] = Math.round(curve(g) * 255);
      raw[o + 2] = Math.round(curve(b) * 255);
    }
  }
  // per-row filter choice (Sub / Up / Paeth), scored by sum of |signed byte|
  const stride = OUT * 3;
  const filtered = new Uint8Array(OUT * (stride + 1));
  const paeth = (a: number, b: number, c: number): number => {
    const p = a + b - c;
    const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < OUT; y++) {
    let bestType = 1, bestScore = Infinity;
    let bestRow: Uint8Array | null = null;
    for (const type of [1, 2, 4]) {
      const row = new Uint8Array(stride);
      let score = 0;
      for (let x = 0; x < stride; x++) {
        const cur = raw[y * stride + x];
        const left = x >= 3 ? raw[y * stride + x - 3] : 0;
        const up = y > 0 ? raw[(y - 1) * stride + x] : 0;
        const upLeft = y > 0 && x >= 3 ? raw[(y - 1) * stride + x - 3] : 0;
        const pred = type === 1 ? left : type === 2 ? up : paeth(left, up, upLeft);
        const v = (cur - pred) & 255;
        row[x] = v;
        score += v < 128 ? v : 256 - v;
      }
      if (score < bestScore) { bestScore = score; bestType = type; bestRow = row; }
    }
    filtered[y * (stride + 1)] = bestType;
    filtered.set(bestRow as Uint8Array, y * (stride + 1) + 1);
  }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, OUT); dv.setUint32(4, OUT);
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit truecolour
  const idat = deflateSync(filtered, { level: 9 });
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", new Uint8Array(idat)),
    chunk("IEND", new Uint8Array(0)),
  ];
  const total = parts.reduce((s, p) => s + p.length, 0);
  const png = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { png.set(p, off); off += p.length; }
  return png;
}

// ---------- compose ----------
paintSky();
paintStars();
paintAurora();
paintPlanet();
// far islands, hazed into the sky
paintIsland(168, 338, 150, 0.55, false);
paintIsland(902, 470, 120, 0.6, false);
paintIsland(452, 252, 84, 0.7, false);
paintMistBand(560, 60, 0.10);
paintCalf(196, 196, 0.52);
paintWhale();
// near islands framing the whale
paintIsland(138, 648, 236, 0.08, true);
paintIsland(906, 618, 252, 0.05, true);
paintJelly(196, 470, 30, hex(0xff9ecb), 0.9);
paintJelly(852, 512, 24, hex(0x7fe8e0), 0.85);
paintJelly(700, 646, 17, hex(0xb89eff), 0.8);
paintJelly(312, 668, 14, hex(0xffc46b), 0.75);
paintCloudSea();
paintMistBand(742, 44, 0.12);
paintForeground();
vignette();

const outPath = process.argv[2] ?? "/output/entry.png";
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, encodePng());
