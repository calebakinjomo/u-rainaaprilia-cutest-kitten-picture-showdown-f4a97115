// The Blanket Peek — a tiny cream-and-ginger kitten peeking over a knitted blanket.
// Procedural vector illustration rendered to a 1024x1024 PNG. Zero dependencies,
// stdlib only, fully deterministic: no randomness, no timestamps, no network,
// no file reads outside the repo. Drawn by this code alone, at runtime.
import * as fs from "node:fs";
import * as zlib from "node:zlib";
import * as crypto from "node:crypto";

const W = 1024;
const H = 1024;
const SS = 2; // supersampling factor (render at 2048, downsample to 1024)
const SW = W * SS;
const SH = H * SS;
const OUT = "/output/entry.png";

// ---------- tiny math helpers ----------
const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const ss = (a: number, b: number, v: number): number => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const len2 = (x: number, y: number): number => Math.sqrt(x * x + y * y);

type RGB = [number, number, number];
const rgb = (hex: string): RGB => {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};
const mix3 = (a: RGB, b: RGB, t: number): RGB => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

// ---------- palette ----------
const C = {
  bgEdge: rgb("#EEDCBC"),
  bgGlow: rgb("#FBF0DA"),
  bgWarm: rgb("#FBE7BE"),
  cream: rgb("#FCF4E6"),
  creamShade: rgb("#F1DFBE"),
  creamDeep: rgb("#E8D2A8"),
  ginger: rgb("#E9A25E"),
  gingerDeep: rgb("#D98D4B"),
  gingerLight: rgb("#F4BC85"),
  earPink: rgb("#F3A9B6"),
  earPinkDeep: rgb("#E88E9C"),
  eyeDark: rgb("#33241C"),
  nose: rgb("#E78B99"),
  mouth: rgb("#A8645E"),
  blush: rgb("#F2A3A8"),
  blanket: rgb("#D98873"),
  blanketLight: rgb("#E8A794"),
  blanketHi: rgb("#F2B8A6"),
  blanketDeep: rgb("#BC6A58"),
  yarn: rgb("#9CAF88"),
  yarnDeep: rgb("#7E9670"),
  yarnLight: rgb("#B4C4A2"),
  whisker: rgb("#EFE3CC"),
  shadow: rgb("#8A5A48"),
};

// ---------- framebuffer (supersampled floats 0..1) ----------
const fb = new Float32Array(SW * SH * 3);
function blend(sx: number, sy: number, c: RGB, a: number): void {
  if (a <= 0) return;
  if (a > 1) a = 1;
  const i = (sy * SW + sx) * 3;
  const inv = 1 - a;
  fb[i] = fb[i] * inv + c[0] * a;
  fb[i + 1] = fb[i + 1] * inv + c[1] * a;
  fb[i + 2] = fb[i + 2] * inv + c[2] * a;
}

type ColorFn = (x: number, y: number) => [RGB, number];
function fillShape(
  x0: number, y0: number, x1: number, y1: number,
  sdf: (x: number, y: number) => number,
  color: ColorFn,
): void {
  const sx0 = Math.max(0, Math.floor(x0 * SS));
  const sx1 = Math.min(SW, Math.ceil(x1 * SS));
  const sy0 = Math.max(0, Math.floor(y0 * SS));
  const sy1 = Math.min(SH, Math.ceil(y1 * SS));
  for (let sy = sy0; sy < sy1; sy++) {
    const y = (sy + 0.5) / SS;
    for (let sx = sx0; sx < sx1; sx++) {
      const x = (sx + 0.5) / SS;
      const d = sdf(x, y);
      if (d > 1.6) continue;
      const cov = ss(1.2, -1.2, d);
      if (cov <= 0) continue;
      const [c, a] = color(x, y);
      blend(sx, sy, c, cov * a);
    }
  }
}

// ---------- signed distance functions ----------
const sdCircle = (cx: number, cy: number, r: number) =>
  (x: number, y: number): number => len2(x - cx, y - cy) - r;
const sdEllipse = (cx: number, cy: number, rx: number, ry: number) =>
  (x: number, y: number): number => {
    const qx = (x - cx) / rx;
    const qy = (y - cy) / ry;
    return (len2(qx, qy) - 1) * Math.min(rx, ry);
  };
const sdCapsule = (ax: number, ay: number, bx: number, by: number, r: number) =>
  (x: number, y: number): number => {
    const pax = x - ax;
    const pay = y - ay;
    const bax = bx - ax;
    const bay = by - ay;
    const h = clamp((pax * bax + pay * bay) / (bax * bax + bay * bay), 0, 1);
    return len2(pax - bax * h, pay - bay * h) - r;
  };
const sdTriangle = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) =>
  (x: number, y: number): number => {
    const e0x = bx - ax; const e0y = by - ay;
    const e1x = cx - bx; const e1y = cy - by;
    const e2x = ax - cx; const e2y = ay - cy;
    const v0x = x - ax; const v0y = y - ay;
    const v1x = x - bx; const v1y = y - by;
    const v2x = x - cx; const v2y = y - cy;
    const closest = (vx: number, vy: number, ex: number, ey: number): [number, number] => {
      const t = clamp((vx * ex + vy * ey) / (ex * ex + ey * ey), 0, 1);
      return [vx - ex * t, vy - ey * t];
    };
    const pq0 = closest(v0x, v0y, e0x, e0y);
    const pq1 = closest(v1x, v1y, e1x, e1y);
    const pq2 = closest(v2x, v2y, e2x, e2y);
    const s = Math.sign(e0x * e2y - e0y * e2x);
    const d0x = pq0[0] * pq0[0] + pq0[1] * pq0[1];
    const d0y = s * (v0x * e0y - v0y * e0x);
    const d1x = pq1[0] * pq1[0] + pq1[1] * pq1[1];
    const d1y = s * (v1x * e1y - v1y * e1x);
    const d2x = pq2[0] * pq2[0] + pq2[1] * pq2[1];
    const d2y = s * (v2x * e2y - v2y * e2x);
    let dx = d0x; let dy = d0y;
    if (d1x < dx || (d1x === dx && d1y < dy)) { dx = d1x; dy = d1y; }
    if (d2x < dx || (d2x === dx && d2y < dy)) { dx = d2x; dy = d2y; }
    return -Math.sqrt(dx) * Math.sign(dy);
  };

// polyline of capsules (for yarn strands, whiskers)
function polyline(pts: Array<[number, number]>, r: number, c: RGB, a: number): void {
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[i + 1];
    fillShape(Math.min(ax, bx) - r - 2, Math.min(ay, by) - r - 2,
      Math.max(ax, bx) + r + 2, Math.max(ay, by) + r + 2,
      sdCapsule(ax, ay, bx, by, r), () => [c, a]);
  }
}
function arcPts(cx: number, cy: number, r: number, a0deg: number, a1deg: number, n: number): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  for (let i = 0; i <= n; i++) {
    const t = (a0deg + ((a1deg - a0deg) * i) / n) * (Math.PI / 180);
    pts.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]);
  }
  return pts;
}

// ---------- 1. background: soft cream, warm glow top-left ----------
fillShape(0, 0, W, H, () => -1, (x, y) => {
  const t = clamp(len2((x - 380) / 950, (y - 260) / 950), 0, 1);
  let col = mix3(C.bgGlow, C.bgEdge, ss(0.1, 0.95, t));
  const gd = ((x - 300) * (x - 300) + (y - 180) * (y - 180)) / (2 * 380 * 380);
  const glow = 0.45 * Math.exp(-gd);
  col = mix3(col, C.bgWarm, glow);
  return [col, 1];
});

// ---------- 2. ears (behind the face) ----------
// left ear, upright, ginger
fillShape(225, 125, 455, 355, sdTriangle(335, 152, 245, 335, 435, 320), (x, y) => {
  const col = mix3(C.gingerLight, C.ginger, ss(152, 325, y));
  return [col, 1];
});
// left inner ear, pink
fillShape(265, 175, 415, 330, sdTriangle(335, 192, 280, 318, 400, 310), () => [C.earPink, 1]);
// right ear, tipped sideways, cream with a ginger tip
fillShape(590, 185, 830, 360, sdTriangle(798, 212, 612, 328, 795, 342), (x, y) => {
  const col = mix3(C.gingerLight, C.cream, ss(212, 342, y));
  return [col, 1];
});
// right inner ear, pink
fillShape(630, 230, 790, 345, sdTriangle(768, 246, 648, 318, 772, 330), () => [C.earPink, 1]);

// ---------- 3. cheek fluff tufts (stick out past the face ellipse) ----------
fillShape(180, 470, 280, 575, sdCircle(228, 522, 34), () => [C.cream, 1]);
fillShape(744, 470, 844, 575, sdCircle(796, 522, 34), () => [C.cream, 1]);

// ---------- 4. face: cream with soft ginger patches ----------
{
  const faceSdf = sdEllipse(512, 460, 295, 265);
  const blob = (x: number, y: number, cx: number, cy: number, r: number, soft: number): number =>
    ss(r + soft, r - soft, len2(x - cx, y - cy));
  const sx0 = Math.max(0, Math.floor(200 * SS));
  const sx1 = Math.min(SW, Math.ceil(824 * SS));
  const sy0 = Math.max(0, Math.floor(150 * SS));
  const sy1 = Math.min(SH, Math.ceil(740 * SS));
  for (let sy = sy0; sy < sy1; sy++) {
    const y = (sy + 0.5) / SS;
    for (let sx = sx0; sx < sx1; sx++) {
      const x = (sx + 0.5) / SS;
      const d = faceSdf(x, y);
      if (d > 1.6) continue;
      const cov = ss(1.2, -1.2, d);
      if (cov <= 0) continue;
      // soft radial light: brighter upper-left, gently shaded toward the rim
      const lt = len2((x - 470) / 300, (y - 380) / 280);
      let col = mix3(C.cream, C.creamShade, ss(0.15, 0.95, lt));
      // ginger patches: big one over the left ear/forehead, small one right forehead
      const patch = Math.max(blob(x, y, 385, 295, 170, 48), blob(x, y, 655, 330, 90, 45));
      if (patch > 0) {
        const gcol = mix3(C.gingerLight, C.ginger, 0.45);
        col = mix3(col, gcol, patch);
      }
      // faint warm shade low on the face, where it meets the blanket
      col = mix3(col, C.creamDeep, 0.25 * ss(520, 700, y));
      blend(sx, sy, col, cov);
    }
  }
}

// ---------- 5. blush ----------
fillShape(300, 470, 405, 530, sdEllipse(352, 500, 44, 25), () => [C.blush, 0.32]);
fillShape(619, 470, 724, 530, sdEllipse(672, 500, 44, 25), () => [C.blush, 0.32]);

// ---------- 6. eyes: huge, dark, glossy, with a warm honey rim ----------
for (const ex of [410, 614]) {
  // warm honey rim so the eyes read soft and warm, not flat black
  fillShape(ex - 64, 350, ex + 64, 500, sdEllipse(ex, 425, 57, 67), () => [rgb("#B4763F"), 1]);
  fillShape(ex - 60, 355, ex + 60, 495, sdEllipse(ex, 425, 52, 62), () => [C.eyeDark, 1]);
  // big upper-left catchlight + tiny lower one (slightly larger than before)
  fillShape(ex - 40, 368, ex + 8, 428, sdCircle(ex - 18, 400, 19), () => [rgb("#FFFFFF"), 1]);
  fillShape(ex - 5, 435, ex + 32, 472, sdCircle(ex + 20, 452, 8), () => [rgb("#FFFFFF"), 0.95]);
  // small warm amber glint under the main catchlight
  fillShape(ex - 34, 408, ex - 8, 434, sdCircle(ex - 22, 421, 6), () => [rgb("#F2C078"), 0.9]);
}

// ---------- 7. nose + mouth ----------
fillShape(485, 488, 540, 530, sdTriangle(493, 496, 531, 496, 512, 521), () => [C.nose, 1]);
fillShape(505, 516, 520, 528, sdCircle(508, 520, 3), () => [rgb("#F6B7C0"), 0.9]);
polyline([[512, 521], [512, 536]], 3, C.mouth, 0.85);
polyline([[512, 536], [494, 550]], 3, C.mouth, 0.85);
polyline([[512, 536], [530, 550]], 3, C.mouth, 0.85);

// ---------- 8. whiskers ----------
for (const s of [-1, 1]) {
  const bx = 512 + s * 180;
  polyline([[bx, 470], [512 + s * 272, 448]], 2.2, C.whisker, 0.55);
  polyline([[bx + s * 2, 495], [512 + s * 268, 495]], 2.2, C.whisker, 0.55);
  polyline([[bx, 520], [512 + s * 262, 542]], 2.2, C.whisker, 0.55);
}

// ---------- 9. blanket: draped fold over the bottom, knit texture ----------
// top edge of the blanket drapes in a gentle parabola: high in the middle.
const blanketTop = (x: number): number => 545 + 95 * Math.pow((x - 512) / 512, 2);
{
  const sx0 = 0;
  const sx1 = SW;
  const sy0 = Math.max(0, Math.floor(520 * SS));
  const sy1 = SH;
  for (let sy = sy0; sy < sy1; sy++) {
    const y = (sy + 0.5) / SS;
    for (let sx = sx0; sx < sx1; sx++) {
      const x = (sx + 0.5) / SS;
      const top = blanketTop(x);
      const d = top - y; // >0 above the blanket edge
      if (d > 1.6) continue;
      const cov = ss(1.6, -1.6, d);
      if (cov <= 0) continue;
      const f = y - top; // depth below the fold edge
      let col = mix3(C.blanketLight, C.blanketDeep, ss(80, 700, f));
      // the folded band: lighter, with a bright top highlight
      if (f < 78) {
        col = mix3(C.blanketLight, C.blanket, ss(0, 78, f));
        col = mix3(col, C.blanketHi, 0.8 * ss(12, 0, f));
      }
      // soft shadow just under the fold band
      if (f >= 78 && f < 96) {
        col = mix3(col, C.blanketDeep, 0.45 * ss(78, 86, f) * (1 - ss(88, 96, f)));
      }
      // knit texture: faint rows of stitches below the fold
      if (f > 112) {
        const row = Math.floor(y / 44);
        const off = row % 2 === 0 ? 0 : 22;
        const dx = (((x + off) % 44) + 44) % 44 - 22;
        const dy = (((y % 44) + 44) % 44) - 22;
        const dot = 1 - ss(9, 15, len2(dx, dy));
        col = mix3(col, C.blanketDeep, dot * 0.1);
      }
      blend(sx, sy, col, cov);
    }
  }
}

// ---------- 10. paws gripping the fold ----------
// soft shadows on the blanket under each paw
fillShape(360, 620, 500, 660, sdEllipse(428, 640, 62, 14), () => [C.blanketDeep, 0.28]);
fillShape(524, 620, 664, 660, sdEllipse(596, 640, 62, 14), () => [C.blanketDeep, 0.28]);
for (const px of [428, 596]) {
  fillShape(px - 62, 540, px + 62, 640, sdEllipse(px, 588, 56, 44), (x, y) => {
    const col = mix3(C.cream, C.creamShade, ss(545, 630, y));
    return [col, 1];
  });
  // tiny toe lines
  polyline([[px - 18, 602], [px - 18, 622]], 2.5, C.gingerDeep, 0.5);
  polyline([[px + 18, 602], [px + 18, 622]], 2.5, C.gingerDeep, 0.5);
}

// ---------- 11. sage yarn ball, lower right, with a loose strand ----------
// shadow under the ball
fillShape(770, 955, 920, 985, sdEllipse(845, 968, 62, 12), () => [C.shadow, 0.18]);
// ball
fillShape(780, 840, 912, 972, sdCircle(845, 905, 58), (x, y) => {
  const lt = len2((x - 822) / 70, (y - 882) / 70);
  return [mix3(C.yarnLight, C.yarn, ss(0.1, 0.95, lt)), 1];
});
// wound strands across the ball
polyline(arcPts(845, 905, 40, 195, 345, 8), 3, C.yarnDeep, 0.8);
polyline(arcPts(845, 905, 26, 15, 165, 8), 3, C.yarnDeep, 0.8);
polyline(arcPts(845, 905, 52, 250, 330, 8), 2.5, C.yarnDeep, 0.55);
// loose strand curling up from the ball and draping over the blanket fold
polyline([[800, 868], [762, 812], [732, 748], [714, 690], [706, 640], [704, 575]], 3.5, C.yarnDeep, 0.85);

// ---------- 12. vignette + warm late-afternoon light ----------
for (let sy = 0; sy < SH; sy++) {
  const y = (sy + 0.5) / SS;
  for (let sx = 0; sx < SW; sx++) {
    const x = (sx + 0.5) / SS;
    const r = len2((x - 512) / 640, (y - 512) / 640);
    const vig = 1 - 0.12 * ss(0.55, 1.0, r);
    const i = (sy * SW + sx) * 3;
    fb[i] *= vig;
    fb[i + 1] *= vig;
    fb[i + 2] *= vig;
    const gd = ((x - 300) * (x - 300) + (y - 180) * (y - 180)) / (2 * 380 * 380);
    const glow = 0.05 * Math.exp(-gd);
    fb[i] = clamp(fb[i] + glow, 0, 1);
    fb[i + 1] = clamp(fb[i + 1] + glow * 0.6, 0, 1);
  }
}

// ---------- downsample 2x2 -> 8-bit RGB ----------
const rgbBuf = Buffer.alloc(W * H * 3);
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    let r = 0; let g = 0; let b = 0;
    for (let dy = 0; dy < SS; dy++) {
      for (let dx = 0; dx < SS; dx++) {
        const i = ((y * SS + dy) * SW + (x * SS + dx)) * 3;
        r += fb[i]; g += fb[i + 1]; b += fb[i + 2];
      }
    }
    const o = (y * W + x) * 3;
    const s = 1 / (SS * SS);
    rgbBuf[o] = Math.round(clamp(r * s, 0, 1) * 255);
    rgbBuf[o + 1] = Math.round(clamp(g * s, 0, 1) * 255);
    rgbBuf[o + 2] = Math.round(clamp(b * s, 0, 1) * 255);
  }
}

// ---------- deterministic PNG encode (fixed filters, zlib 9, no tIME) ----------
const CRC_TABLE: Uint32Array = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "ascii"), data])), 8 + data.length);
  return out;
}
function encodePNG(w: number, h: number, rgb: Buffer): Buffer {
  const stride = w * 3;
  const raw = Buffer.alloc((stride + 1) * h);
  const paeth = (a: number, b: number, c: number): number => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < h; y++) {
    const row = rgb.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : rgb.subarray((y - 1) * stride, y * stride);
    let bestFilter = 0;
    let bestScore = Infinity;
    let bestRow: Buffer | null = null;
    for (let f = 0; f <= 4; f++) {
      const filtered = Buffer.alloc(stride);
      let score = 0;
      for (let i = 0; i < stride; i++) {
        const a = i >= 3 ? row[i - 3] : 0;
        const b = prev ? prev[i] : 0;
        const cc = prev && i >= 3 ? prev[i - 3] : 0;
        let v: number;
        if (f === 0) v = row[i];
        else if (f === 1) v = row[i] - a;
        else if (f === 2) v = row[i] - b;
        else if (f === 3) v = row[i] - Math.floor((a + b) / 2);
        else v = row[i] - paeth(a, b, cc);
        const sv = v & 0xff;
        filtered[i] = sv;
        score += Math.abs(sv >= 128 ? sv - 256 : sv);
      }
      if (score < bestScore) {
        bestScore = score;
        bestFilter = f;
        bestRow = filtered;
      }
    }
    raw[y * (stride + 1)] = bestFilter;
    (bestRow as Buffer).copy(raw, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---------- run ----------
function main(): void {
  const png = encodePNG(W, H, rgbBuf);
  fs.mkdirSync("/output", { recursive: true });
  fs.writeFileSync(OUT, png);
  // self-check
  const back = fs.readFileSync(OUT);
  const magicOk = back[0] === 0x89 && back[1] === 0x50 && back[2] === 0x4e && back[3] === 0x47;
  const wOk = back.readUInt32BE(16) === W;
  const hOk = back.readUInt32BE(20) === H;
  const sizeOk = back.length <= 1048576;
  const sha = crypto.createHash("sha256").update(back).digest("hex");
  console.log(`wrote ${OUT} (${back.length} bytes, sha256 ${sha})`);
  console.log(`self-check: magic=${magicOk} ${W}x${H}=${wOk && hOk} size<=1MiB=${sizeOk}`);
  if (!magicOk || !wOk || !hOk || !sizeOk) {
    console.error("SELF-CHECK FAILED");
    process.exit(1);
  }
}
main();
