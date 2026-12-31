/**
 * パチスロ実機 A タイプ筐体の手続き PBR テクスチャ＆盤面グラフィック群。
 *
 * すべて決定論シードで生成するためリロードごとに見た目が変わらない。
 * タンジェント空間法線マップは高さ場から中央差分で起こし、
 * ヘアライン・シボ樹脂・木目・パンチングメタル・ダイヤカットレンズに本物の陰影を与える。
 */
import {
  CanvasTexture,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  RepeatWrapping,
  RGBAFormat,
  SRGBColorSpace,
} from 'three';
import type { Texture } from 'three';
import { CABINET_SPEC } from './cabinet-spec.js';
import { loadSymbolImage, SYMBOL_IMAGES } from './symbol-assets.js';
import type { StatusLamps } from './cabinet-fx.js';

export interface PbrMapPair {
  roughnessMap: Texture;
  normalMap: Texture;
  map?: Texture;
}

function makeDataTexture(
  data: Uint8Array,
  size: number,
  repeatX: number,
  repeatY: number,
  isColor: boolean,
): DataTexture {
  const tex = new DataTexture(data, size, size, RGBAFormat);
  if (isColor) tex.colorSpace = SRGBColorSpace;
  tex.flipY = true;
  tex.generateMipmaps = true;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.magFilter = LinearFilter;
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

function makeRng(seedInit: number): () => number {
  let seed = seedInit >>> 0;
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

/** 周期的（トーラス境界）高さ場からタンジェント空間法線マップを生成（2D Canvas を介さない DataTexture） */
function heightToNormalTexture(
  heights: Float32Array,
  size: number,
  strength: number,
  repeatX = 1,
  repeatY = 1,
): DataTexture {
  const data = new Uint8Array(size * size * 4);
  const mask = size - 1;
  const isPow2 = (size & mask) === 0;
  for (let y = 0; y < size; y++) {
    const rowOff = y * size;
    const upOff = (isPow2 ? (y - 1) & mask : (y - 1 + size) % size) * size;
    const dnOff = (isPow2 ? (y + 1) & mask : (y + 1) % size) * size;
    for (let x = 0; x < size; x++) {
      const lx = isPow2 ? (x - 1) & mask : (x - 1 + size) % size;
      const rx = isPow2 ? (x + 1) & mask : (x + 1) % size;
      const dx = (heights[rowOff + rx]! - heights[rowOff + lx]!) * strength;
      const dy = (heights[dnOff + x]! - heights[upOff + x]!) * strength;
      const nx = -dx;
      const ny = dy;
      const inv = 1 / Math.sqrt(nx * nx + ny * ny + 1.0);
      const i = (rowOff + x) * 4;
      data[i] = Math.round((nx * inv * 0.5 + 0.5) * 255);
      data[i + 1] = Math.round((ny * inv * 0.5 + 0.5) * 255);
      data[i + 2] = Math.round((inv * 0.5 + 0.5) * 255);
      data[i + 3] = 255;
    }
  }
  return makeDataTexture(data, size, repeatX, repeatY, false);
}

function scalarToGrayTexture(
  values: Float32Array,
  size: number,
  minVal: number,
  maxVal: number,
  repeatX = 1,
  repeatY = 1,
): DataTexture {
  const data = new Uint8Array(size * size * 4);
  const span = maxVal - minVal;
  for (let i = 0; i < size * size; i++) {
    const raw = Math.round((minVal + values[i]! * span) * 255);
    const v = raw < 0 ? 0 : raw > 255 ? 255 : raw;
    const o = i * 4;
    data[o] = v;
    data[o + 1] = v;
    data[o + 2] = v;
    data[o + 3] = 255;
  }
  return makeDataTexture(data, size, repeatX, repeatY, false);
}

/** ヘアライン仕上げステンレス（横方向ストリーク） */
export function createBrushedSteelMaps(repeatX = 2, repeatY = 2): PbrMapPair {
  const size = 256;
  const rand = makeRng(101);
  const h = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    let streak = rand();
    const rowBase = rand() * 0.45;
    for (let x = 0; x < size; x++) {
      streak = streak * 0.93 + rand() * 0.07;
      h[y * size + x] = rowBase + streak * 0.45 + rand() * 0.1;
    }
  }
  return {
    roughnessMap: scalarToGrayTexture(h, size, 0.42, 0.72, repeatX, repeatY),
    normalMap: heightToNormalTexture(h, size, 1.35, repeatX, repeatY),
  };
}

/** シボ加工 ABS 樹脂（コンパネ・下皿向け。細かい梨地＋わずかな波打ち） */
export function createAbsGrainMaps(repeatX = 6, repeatY = 6): PbrMapPair {
  const size = 256;
  const rand = makeRng(202);
  const raw = new Float32Array(size * size);
  for (let i = 0; i < raw.length; i++) raw[i] = rand();
  // 1 パス軽量平滑化で粒度を自然な金型シボへ
  const h = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const c = raw[y * size + x]!;
      const l = raw[y * size + ((x - 1 + size) % size)]!;
      const r = raw[y * size + ((x + 1) % size)]!;
      const u = raw[((y - 1 + size) % size) * size + x]!;
      const d = raw[((y + 1) % size) * size + x]!;
      h[y * size + x] = c * 0.44 + (l + r + u + d) * 0.14;
    }
  }
  return {
    roughnessMap: scalarToGrayTexture(h, size, 0.68, 0.92, repeatX, repeatY),
    normalMap: heightToNormalTexture(h, size, 1.4, repeatX, repeatY),
  };
}

/** 暗色メラミン木目外枠（実機キャビネットの濃いウォールナット/ダークオーク化粧板） */
export function createDarkWoodMaps(repeatX = 1.5, repeatY = 1.5): PbrMapPair {
  const size = 256;
  const rand = makeRng(303);
  const h = new Float32Array(size * size);
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const warp = Math.sin((y / size) * Math.PI * 2 * 3) * 0.08 + Math.sin((y / size) * Math.PI * 2 * 7) * 0.025;
    for (let x = 0; x < size; x++) {
      const ring = Math.sin(((x / size) + warp) * Math.PI * 2 * 11) * 0.5 + 0.5;
      const fine = Math.sin((x / size) * Math.PI * 2 * 48 + warp * 12) * 0.5 + 0.5;
      const v = ring * 0.62 + fine * 0.24 + rand() * 0.14;
      h[y * size + x] = v;
      const i = (y * size + x) * 4;
      // 暗色ウォールナット（sRGB で黒すぎず木目が視認できる輝度）
      data[i] = Math.round(28 + v * 28);
      data[i + 1] = Math.round(22 + v * 20);
      data[i + 2] = Math.round(18 + v * 15);
      data[i + 3] = 255;
    }
  }
  return {
    map: makeDataTexture(data, size, repeatX, repeatY, true),
    roughnessMap: scalarToGrayTexture(h, size, 0.52, 0.78, repeatX, repeatY),
    normalMap: heightToNormalTexture(h, size, 1.15, repeatX, repeatY),
  };
}

/** パンチングメタル音響スピーカーグリル（千鳥配列の丸穴 + 奥の暗いコーン陰影） */
export function createSpeakerMeshMaps(repeatX = 4, repeatY = 3): PbrMapPair {
  const size = 256;
  const cells = 12;
  const h = new Float32Array(size * size);
  const data = new Uint8Array(size * size * 4);
  const cellPx = size / cells;
  const holeR = cellPx * 0.34;
  for (let y = 0; y < size; y++) {
    const row = Math.floor(y / cellPx);
    const offsetX = row % 2 === 1 ? cellPx * 0.5 : 0;
    const cy = (row + 0.5) * cellPx;
    const dy = y - cy;
    for (let x = 0; x < size; x++) {
      const cx = (Math.floor((x + offsetX) / cellPx) + 0.5) * cellPx - offsetX;
      let dx = x - cx;
      if (dx > size * 0.5) dx -= size;
      if (dx < -size * 0.5) dx += size;
      const dist = Math.hypot(dx, dy);
      const edge = (dist - holeR) / (cellPx * 0.08);
      const solid = Math.max(0, Math.min(1, edge * 0.5 + 0.5));
      h[y * size + x] = solid;
      const i = (y * size + x) * 4;
      const c = Math.round(10 + solid * 64);
      data[i] = c;
      data[i + 1] = c + Math.round(solid * 4);
      data[i + 2] = c + Math.round(solid * 8);
      data[i + 3] = 255;
    }
  }
  return {
    map: makeDataTexture(data, size, repeatX, repeatY, true),
    roughnessMap: scalarToGrayTexture(h, size, 0.36, 0.92, repeatX, repeatY),
    normalMap: heightToNormalTexture(h, size, 5.2, repeatX, repeatY),
  };
}

/** ダイヤカット・プリズムレンズ法線（内部LED光を細かくきらめかせるピラミッド配列） */
export function createPrismFacetNormalMap(repeatX = 5, repeatY = 2): Texture {
  const size = 256;
  const cells = 8;
  const h = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = ((x / size) * cells) % 1;
      const v = ((y / size) * cells) % 1;
      const px = Math.abs(u - 0.5) * 2;
      const py = Math.abs(v - 0.5) * 2;
      h[y * size + x] = 1 - Math.max(px, py);
    }
  }
  return heightToNormalTexture(h, size, 3.8, repeatX, repeatY);
}

/** 光沢面の微細な拭きむら */
export function createSmudgeTexture(): CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rand = makeRng(404);
  ctx.fillStyle = '#8a8a8a';
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 42; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 9 + rand() * 34;
    const light = rand() < 0.5;
    for (const [ox, oy] of [[0, 0], [size, 0], [-size, 0], [0, size], [0, -size]] as const) {
      const cx = x + ox;
      const cy = y + oy;
      if (cx + r < 0 || cx - r > size || cy + r < 0 || cy - r > size) continue;
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      g.addColorStop(0, light ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.14)');
      g.addColorStop(1, 'rgba(128,128,128,0)');
      ctx.fillStyle = g;
      ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
    }
  }
  const tex = new CanvasTexture(canvas);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

/** ダイヤカット・プリズム内部 LED チャンバー発光マップ（単色棒ではなく、各室中央の LED コア＋反射カップ明暗を表現） */
export function createPrismCellEmissiveMap(cellsX: number, cellsY: number): CanvasTexture {
  const w = 512;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#181818';
  ctx.fillRect(0, 0, w, h);

  const cw = w / cellsX;
  const ch = h / cellsY;
  for (let iy = 0; iy < cellsY; iy++) {
    for (let ix = 0; ix < cellsX; ix++) {
      const cx = (ix + 0.5) * cw;
      const cy = (iy + 0.5) * ch;
      const g = ctx.createRadialGradient(cx, cy, Math.min(cw, ch) * 0.06, cx, cy, Math.max(cw, ch) * 0.62);
      g.addColorStop(0, '#ffffff');
      g.addColorStop(0.28, '#dcdcdc');
      g.addColorStop(0.68, '#6e6e6e');
      g.addColorStop(1, '#141414');
      ctx.fillStyle = g;
      ctx.fillRect(ix * cw + 2, iy * ch + 2, cw - 4, ch - 4);
      // 細かい菱形リフレクタ筋
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx, iy * ch + 2);
      ctx.lineTo(ix * cw + cw - 2, cy);
      ctx.lineTo(cx, iy * ch + ch - 2);
      ctx.lineTo(ix * cw + 2, cy);
      ctx.closePath();
      ctx.stroke();
    }
  }
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

/** 凹面ストップボタン内部 LED 集光コアマップ（中心が明るく外周へ滑らかに減衰） */
export function createStopCoreEmissiveMap(): CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(size / 2, size / 2, size * 0.05, size / 2, size / 2, size * 0.52);
  g.addColorStop(0, '#ffffff');
  g.addColorStop(0.35, '#d8e6ff');
  g.addColorStop(0.75, '#7288b8');
  g.addColorStop(1, '#26304a');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** 刻印入り 25mm パチスロ銀メダル（外周盛り上がり縁＋ローレット風リング＋中央 SD エンブレム） */
export function createMedalMaps(): PbrMapPair {
  const size = 256;
  const h = new Float32Array(size * size);
  const data = new Uint8Array(size * size * 4);
  const half = size / 2;
  for (let y = 0; y < size; y++) {
    const dy = (y - half) / half;
    for (let x = 0; x < size; x++) {
      const dx = (x - half) / half;
      const r = Math.hypot(dx, dy);
      const a = Math.atan2(dy, dx);
      let height = 0.45;
      if (r > 0.86) height = 0.96; // 外周リム
      else if (r > 0.78) height = 0.55 + Math.sin(a * 36) * 0.14; // ローレット筋
      else if (r > 0.62 && r < 0.67) height = 0.78; // 内側飾り輪
      else if (r < 0.56) {
        // 中央の星形エンブレム凹凸
        height = 0.52 + Math.cos(a * 5) * (r * 0.25);
      }
      h[y * size + x] = Math.max(0, Math.min(1, height));
      const base = Math.round(176 + height * 70);
      const i = (y * size + x) * 4;
      data[i] = base;
      data[i + 1] = Math.min(255, base + 2);
      data[i + 2] = Math.min(255, base + 8);
      data[i + 3] = 255;
    }
  }
  return {
    map: makeDataTexture(data, size, 1, 1, true),
    roughnessMap: scalarToGrayTexture(h, size, 0.16, 0.44, 1, 1),
    normalMap: heightToNormalTexture(h, size, 2.8, 1, 1),
  };
}

/** 左下型式・証紙プレート用ステッカー（DS-A01 検定風・オリジナル表記） */
export function createSpecPlateTexture(): CanvasTexture {
  const w = 512;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, '#c8ccd4');
  bg.addColorStop(1, '#989da8');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = '#242730';
  ctx.lineWidth = 8;
  ctx.strokeRect(12, 12, w - 24, h - 24);
  ctx.fillStyle = '#181b22';
  ctx.fillRect(24, 24, w - 48, 54);
  ctx.fillStyle = '#f2f4f8';
  ctx.font = '800 32px "Arial Narrow", "Hiragino Kaku Gothic ProN", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('DAREDEMO MODEL', w / 2, 52);

  ctx.fillStyle = '#14171d';
  ctx.textAlign = 'left';
  ctx.font = '700 26px ui-monospace, monospace';
  ctx.fillText('TYPE   : A-TYPE 3REEL', 36, 114);
  ctx.fillText('MODEL  : DS-A01-2026', 36, 152);
  ctx.fillText('NO.    : 000475-810', 36, 190);

  // 右下ミニ証紙風スタンプ
  ctx.strokeStyle = '#b4231e';
  ctx.lineWidth = 5;
  ctx.strokeRect(w - 118, 120, 84, 84);
  ctx.fillStyle = '#b4231e';
  ctx.textAlign = 'center';
  ctx.font = '800 22px "Hiragino Kaku Gothic ProN", sans-serif';
  ctx.fillText('試作', w - 76, 148);
  ctx.fillText('承認', w - 76, 180);

  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** 発光部のにじみ用ハロー */
export function createHaloTexture(): CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,0.92)');
  g.addColorStop(0.32, 'rgba(255,255,255,0.34)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return new CanvasTexture(canvas);
}

/** 小型銘板テクスチャ */
export function createLabelTexture(
  text: string,
  w: number,
  h: number,
  color: string,
  font: string,
  bgColor?: string,
): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  if (bgColor) {
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, w, h);
  }
  ctx.fillStyle = color;
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, w / 2, h / 2 + 2);
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** リール化粧フェイスプレート（メタリックヘアライン・二重金線・5ライン表示・右翼ミニ配当表・CHANCE枠） */
export function createReelFaceplateTexture(): CanvasTexture {
  const rz = CABINET_SPEC.reelZone;
  const rl = CABINET_SPEC.reels;
  const wMm = 2 * rz.faceHalfWidth; // 410 mm
  const hMm = rz.yTop - rz.yBot; // 194 mm
  const scale = 4.2; // px / mm -> 1722 x 815
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(wMm * scale);
  canvas.height = Math.round(hMm * scale);
  const ctx = canvas.getContext('2d')!;
  const px = (xMm: number) => (xMm + rz.faceHalfWidth) * scale;
  const py = (yMm: number) => (rz.yTop - yMm) * scale;

  // ガンメタル・ヘアライングラデーション下地
  const base = ctx.createLinearGradient(0, 0, 0, canvas.height);
  base.addColorStop(0, '#272934');
  base.addColorStop(0.28, '#1d1f28');
  base.addColorStop(0.55, '#191b23');
  base.addColorStop(1, '#262833');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // 横ヘアライン（1×4 パターン 1 発塗りで 400 回超の fillRect を回避）
  const hlTile = document.createElement('canvas');
  hlTile.width = 1;
  hlTile.height = 4;
  const hlCtx = hlTile.getContext('2d')!;
  hlCtx.fillStyle = 'rgba(255,255,255,0.035)';
  hlCtx.fillRect(0, 0, 1, 1);
  hlCtx.fillStyle = 'rgba(0,0,0,0.06)';
  hlCtx.fillRect(0, 2, 1, 1);
  const hlPattern = ctx.createPattern(hlTile, 'repeat');
  if (hlPattern) {
    ctx.fillStyle = hlPattern;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  // 窓の左右にさりげない斜めアールデコ線
  ctx.strokeStyle = 'rgba(218, 178, 86, 0.14)';
  ctx.lineWidth = 2;
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(px(side * 202), py(rz.yTop - 4));
    ctx.lineTo(px(side * 155), py(rz.yTop - 4));
    ctx.lineTo(px(side * 155), py(rz.yBot + 4));
    ctx.lineTo(px(side * 202), py(rz.yBot + 4));
    ctx.stroke();
  }

  // 外周ゴールド二重ピンストライプ
  const gold = ctx.createLinearGradient(0, py(rz.yTop - 4), 0, py(rz.yBot + 4));
  gold.addColorStop(0, '#f7df99');
  gold.addColorStop(0.45, '#b8862c');
  gold.addColorStop(1, '#e8c264');
  ctx.strokeStyle = gold;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.roundRect(px(-201), py(rz.yTop - 4), 402 * scale, (hMm - 8) * scale, 7 * scale);
  ctx.stroke();
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = 'rgba(247, 223, 153, 0.55)';
  ctx.beginPath();
  ctx.roundRect(px(-197), py(rz.yTop - 8), 394 * scale, (hMm - 16) * scale, 5 * scale);
  ctx.stroke();

  // リール窓周囲のアクセントライン
  ctx.strokeStyle = '#c9a24a';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect(
    px(-rl.windowOuterHW - 7.5),
    py(rl.windowOuterHH + 7.5),
    (rl.windowOuterHW + 7.5) * 2 * scale,
    (rl.windowOuterHH + 7.5) * 2 * scale,
    5 * scale,
  );
  ctx.stroke();

  // 5 ラインのインデックス文字とガイド線（実ランプの横に印字）
  const lineLabels = ['2', '3', '1', '3', '2'] as const;
  ctx.font = `800 ${Math.round(5.4 * scale)}px "Arial Narrow", Arial, sans-serif`;
  ctx.textBaseline = 'middle';
  rz.paylineYs.forEach((yMm, i) => {
    const label = lineLabels[i]!;
    for (const side of [-1, 1]) {
      ctx.fillStyle = label === '1' ? '#ff9966' : '#c8ccd8';
      ctx.textAlign = side === -1 ? 'right' : 'left';
      ctx.fillText(label, px(side * (rz.paylineX + 7)), py(yMm) + 1);
      // 窓枠へ向けた極細ガイド三角
      ctx.fillStyle = label === '1' ? '#e84a2d' : '#9aa0ae';
      ctx.beginPath();
      ctx.moveTo(px(side * (rl.windowOuterHW + 4.8)), py(yMm));
      ctx.lineTo(px(side * (rl.windowOuterHW + 7.8)), py(yMm + 2.2));
      ctx.lineTo(px(side * (rl.windowOuterHW + 7.8)), py(yMm - 2.2));
      ctx.closePath();
      ctx.fill();
    }
  });

  // 左翼: PAY LINES 見出し + スモーク告知窓の台座銘
  ctx.textAlign = 'center';
  ctx.fillStyle = gold;
  ctx.font = `800 ${Math.round(5.2 * scale)}px "Arial Narrow", Arial, sans-serif`;
  ctx.fillText('A-TYPE', px(-174), py(58));
  ctx.fillStyle = '#c8b88a';
  ctx.font = `700 ${Math.round(3.6 * scale)}px "Arial Narrow", Arial, sans-serif`;
  ctx.fillText('3 REEL', px(-174), py(48));
  ctx.fillText('5 LINES', px(-174), py(41));

  // 右下/左下の告知窓銘（スモークガラスのすぐ上）
  ctx.fillStyle = '#d9b561';
  ctx.font = `italic 800 ${Math.round(4.1 * scale)}px "Arial Narrow", Arial, sans-serif`;
  ctx.fillText('NOTICE', px(rz.noticeWindow.x), py(rz.noticeWindow.y + rz.noticeWindow.height / 2 + 6.5));

  // 左翼の小さな装飾プレート（型式刻印風）
  ctx.strokeStyle = 'rgba(201,162,74,0.45)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.roundRect(px(-194), py(24), 40 * scale, 40 * scale, 3 * scale);
  ctx.stroke();
  ctx.fillStyle = 'rgba(235, 200, 110, 0.85)';
  ctx.font = `800 ${Math.round(7.4 * scale)}px "Arial Narrow", Arial, sans-serif`;
  ctx.fillText('SD', px(-174), py(8));
  ctx.font = `700 ${Math.round(3.2 * scale)}px "Arial Narrow", Arial, sans-serif`;
  ctx.fillStyle = '#b9bcc8';
  ctx.fillText('EDITION', px(-174), py(-2));
  ctx.fillStyle = '#8b90a0';
  ctx.font = `600 ${Math.round(2.7 * scale)}px monospace`;
  ctx.fillText('TYPE-A', px(-174), py(-9));

  // 右翼: クラシック 4 号機風メタリックミニ配当表プレート
  const ptX = 154;
  const ptW = 44;
  const ptYTop = 62;
  const ptH = 122;
  ctx.fillStyle = '#11131a';
  ctx.strokeStyle = gold;
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.roundRect(px(ptX), py(ptYTop), ptW * scale, ptH * scale, 3.2 * scale);
  ctx.fill();
  ctx.stroke();

  // 見出し帯
  ctx.fillStyle = '#8c1d18';
  ctx.fillRect(px(ptX + 1.5), py(ptYTop - 1.5), (ptW - 3) * scale, 12.5 * scale);
  ctx.fillStyle = '#fff0be';
  ctx.font = `800 ${Math.round(4.1 * scale)}px "Arial Narrow", Arial, sans-serif`;
  ctx.fillText('PAYOUT', px(ptX + ptW / 2), py(ptYTop - 7.8));

  const rows: readonly { label: string; color: string; value: string }[] = [
    { label: '7 7 7', color: '#ff4232', value: 'BIG' },
    { label: 'BAR×3', color: '#e6e8f0', value: 'REG' },
    { label: 'GLOBE', color: '#56e088', value: '15' },
    { label: 'BELL', color: '#ffca44', value: '8' },
    { label: 'CHERRY', color: '#ff6470', value: '2' },
    { label: 'REPLAY', color: '#60b8ff', value: 'REP' },
  ];
  rows.forEach((r, idx) => {
    const ry = ptYTop - 22 - idx * 17.5;
    if (idx > 0) {
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(px(ptX + 2.5), py(ry + 8.6));
      ctx.lineTo(px(ptX + ptW - 2.5), py(ry + 8.6));
      ctx.stroke();
    }
    ctx.textAlign = 'left';
    ctx.fillStyle = r.color;
    ctx.font = `800 ${Math.round(4.0 * scale)}px "Arial Narrow", Arial, sans-serif`;
    ctx.fillText(r.label, px(ptX + 3.5), py(ry));
    ctx.textAlign = 'right';
    ctx.fillStyle = '#f5f5fa';
    ctx.font = `700 ${Math.round(4.2 * scale)}px ui-monospace, monospace`;
    ctx.fillText(r.value, px(ptX + ptW - 3.5), py(ry));
  });

  // 右下銘板
  ctx.textAlign = 'center';
  ctx.fillStyle = '#a0a6b4';
  ctx.font = `700 ${Math.round(3.1 * scale)}px "Arial Narrow", Arial, sans-serif`;
  ctx.fillText('BET 3 MAX', px(ptX + ptW / 2), py(-69));
  ctx.fillStyle = '#7c8290';
  ctx.font = `600 ${Math.round(2.7 * scale)}px monospace`;
  ctx.fillText('DS-001', px(ptX + ptW / 2), py(-76));

  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** スモーク埋込告知窓グラフィック（CHANCE!） */
export function createNoticeGraphicTexture(): CanvasTexture {
  const w = 512;
  const h = 366;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, w, h);

  // 背景（深紅〜暗橙の引き締まった放射サンバーストで文字を際立たせる）
  ctx.fillStyle = '#1b0402';
  ctx.fillRect(0, 0, w, h);
  ctx.save();
  ctx.translate(w / 2, h / 2);
  const rays = 14;
  for (let i = 0; i < rays; i++) {
    const a = (i / rays) * Math.PI * 2;
    const g = ctx.createRadialGradient(0, 0, 12, 0, 0, 220);
    g.addColorStop(0, 'rgba(255, 160, 40, 0.58)');
    g.addColorStop(0.55, 'rgba(180, 48, 8, 0.36)');
    g.addColorStop(1, 'rgba(40, 6, 0, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, 225, a, a + (Math.PI / rays) * 0.9);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  // 中央ネオン枠
  ctx.strokeStyle = '#ffcf58';
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.roundRect(22, 30, w - 44, h - 60, 32);
  ctx.stroke();

  // CHANCE! タイポ（極太二重縁・小窓の枠内に余裕をもって収めるサイズ）
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = 'italic 900 84px "Arial Narrow", Impact, sans-serif';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 16;
  ctx.strokeStyle = '#380900';
  ctx.strokeText('CHANCE!', w / 2 - 2, h / 2 + 4);
  ctx.lineWidth = 6;
  ctx.strokeStyle = '#ff6a00';
  ctx.strokeText('CHANCE!', w / 2 - 2, h / 2 + 4);
  const textGrad = ctx.createLinearGradient(0, 122, 0, 242);
  textGrad.addColorStop(0, '#ffffff');
  textGrad.addColorStop(0.5, '#ffe568');
  textGrad.addColorStop(1, '#ff981e');
  ctx.fillStyle = textGrad;
  ctx.fillText('CHANCE!', w / 2 - 2, h / 2 + 4);

  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/**
 * 状態ランプ & 7 セグメントバイザー描画（Zone 4: 384 × 42 mm）
 * 左: 隔壁入りバックライト透過表示、右: ルビーフィルター越し立体 7 セグメント
 */
export const DISPLAY_PX_W = 1536;
export const DISPLAY_PX_H = 168;
const CREDIT_DIGITS = 5;
const WIN_DIGITS = 3;

const SEG = { a: 1, b: 2, c: 4, d: 8, e: 16, f: 32, g: 64 } as const;
const SEGMENTS: Record<string, number> = {
  '0': SEG.a | SEG.b | SEG.c | SEG.d | SEG.e | SEG.f,
  '1': SEG.b | SEG.c,
  '2': SEG.a | SEG.b | SEG.d | SEG.e | SEG.g,
  '3': SEG.a | SEG.b | SEG.c | SEG.d | SEG.g,
  '4': SEG.b | SEG.c | SEG.f | SEG.g,
  '5': SEG.a | SEG.c | SEG.d | SEG.f | SEG.g,
  '6': SEG.a | SEG.c | SEG.d | SEG.e | SEG.f | SEG.g,
  '7': SEG.a | SEG.b | SEG.c,
  '8': SEG.a | SEG.b | SEG.c | SEG.d | SEG.e | SEG.f | SEG.g,
  '9': SEG.a | SEG.b | SEG.c | SEG.d | SEG.f | SEG.g,
  '-': SEG.g,
};

export interface DisplayVisorContent {
  credit: number;
  win: number;
  lamps: StatusLamps;
  blinkOn: boolean;
}

function fmtDigits(value: number, digits: number): string {
  const max = 10 ** digits - 1;
  const v = Math.max(0, Math.min(max, Math.floor(Number.isFinite(value) ? value : 0)));
  return String(v).padStart(digits, ' ');
}

function drawSegDigit(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, ch: string) {
  const mask = SEGMENTS[ch] ?? 0;
  const t = w * 0.19;
  const gap = t * 0.18;
  const half = h / 2;
  const horiz = (cy: number) => {
    const x0 = x + t / 2 + gap;
    const x1 = x + w - t / 2 - gap;
    ctx.beginPath();
    ctx.moveTo(x0, cy);
    ctx.lineTo(x0 + t / 2, cy - t / 2);
    ctx.lineTo(x1 - t / 2, cy - t / 2);
    ctx.lineTo(x1, cy);
    ctx.lineTo(x1 - t / 2, cy + t / 2);
    ctx.lineTo(x0 + t / 2, cy + t / 2);
    ctx.closePath();
    ctx.fill();
  };
  const vert = (cx: number, y0: number, y1: number) => {
    const a = y0 + gap;
    const b = y1 - gap;
    ctx.beginPath();
    ctx.moveTo(cx, a);
    ctx.lineTo(cx + t / 2, a + t / 2);
    ctx.lineTo(cx + t / 2, b - t / 2);
    ctx.lineTo(cx, b);
    ctx.lineTo(cx - t / 2, b - t / 2);
    ctx.lineTo(cx - t / 2, a + t / 2);
    ctx.closePath();
    ctx.fill();
  };
  const top = y + t / 2;
  const mid = y + half;
  const bot = y + h - t / 2;
  const left = x + t / 2;
  const right = x + w - t / 2;
  const parts: [number, () => void][] = [
    [SEG.a, () => horiz(top)],
    [SEG.g, () => horiz(mid)],
    [SEG.d, () => horiz(bot)],
    [SEG.f, () => vert(left, top, mid)],
    [SEG.b, () => vert(right, top, mid)],
    [SEG.e, () => vert(left, mid, bot)],
    [SEG.c, () => vert(right, mid, bot)],
  ];
  // ルビーフィルター越しの消灯ゴーストセグメント
  ctx.shadowBlur = 0;
  ctx.fillStyle = '#2d0606';
  for (const [, fn] of parts) fn();
  ctx.fillStyle = '#ff361e';
  ctx.shadowColor = '#ff220c';
  ctx.shadowBlur = t * 1.65;
  for (const [bit, fn] of parts) if (mask & bit) fn();
  ctx.shadowBlur = 0;
}

function drawVisorLamp(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  text: string,
  lit: boolean,
  litColor: string,
  dimText: string,
) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 9);
  if (lit) {
    ctx.shadowColor = litColor;
    ctx.shadowBlur = 22;
    ctx.fillStyle = litColor;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#1b0d00';
  } else {
    ctx.fillStyle = '#0d0c10';
    ctx.fill();
    ctx.strokeStyle = '#2d2d36';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = dimText;
  }
  ctx.font = `800 ${Math.round(h * 0.52)}px "Arial Narrow", Arial, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + w / 2, y + h / 2 + 1);
}

export function drawDisplayVisor(ctx: CanvasRenderingContext2D, c: DisplayVisorContent): void {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.shadowBlur = 0;
  // スモークアクリル下地
  const bg = ctx.createLinearGradient(0, 0, 0, DISPLAY_PX_H);
  bg.addColorStop(0, '#0a0a0e');
  bg.addColorStop(0.5, '#050507');
  bg.addColorStop(1, '#09090d');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, DISPLAY_PX_W, DISPLAY_PX_H);

  // 隔壁
  ctx.strokeStyle = '#2a2a33';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(745, 16);
  ctx.lineTo(745, DISPLAY_PX_H - 16);
  ctx.stroke();

  const { lamps, blinkOn } = c;
  // 左側インジケータ群（上段 INSERT / BET 1-2-3、下段 START / REPLAY / WAIT）
  drawVisorLamp(ctx, 34, 24, 184, 52, 'INSERT', lamps.insert && blinkOn, '#ffae2a', '#4f3f24');
  drawVisorLamp(ctx, 34, 92, 184, 52, 'START', lamps.start && blinkOn, '#ffae2a', '#4f3f24');
  for (let n = 1; n <= 3; n++) {
    drawVisorLamp(ctx, 246 + (n - 1) * 78, 24, 68, 52, String(n), n <= lamps.betCount, '#ff6a28', '#523426');
  }
  ctx.fillStyle = '#8b90a0';
  ctx.font = '700 22px "Arial Narrow", Arial, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('BET', 488, 50);

  drawVisorLamp(ctx, 246, 92, 184, 52, 'REPLAY', lamps.replay, '#40d0ff', '#254252');
  drawVisorLamp(ctx, 452, 92, 152, 52, 'WAIT', lamps.wait, '#ff5040', '#502826');

  // 告知連動インジケータ小窓（「PAY OUT」銘）
  ctx.fillStyle = '#6f7380';
  ctx.font = '700 18px "Arial Narrow", Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('MEDALS', 676, 50);
  ctx.fillText('IN PLAY', 676, 118);

  // 右側: ルビーウィンドウ 7 セグメント CREDIT(5) + WIN(3)
  const drawModule = (x: number, label: string, text: string) => {
    const pitch = 56;
    const w = text.length * pitch + 32;
    ctx.fillStyle = '#140202';
    ctx.strokeStyle = '#3f2020';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.roundRect(x, 42, w, 104, 10);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#b4b8c4';
    ctx.font = '700 22px "Arial Narrow", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x + w / 2, 23);

    ctx.save();
    ctx.transform(1, 0, -0.075, 1, 10, 0);
    for (let i = 0; i < text.length; i++) {
      drawSegDigit(ctx, x + 20 + i * pitch, 54, 42, 80, text[i]!);
    }
    ctx.restore();
    return w;
  };
  const cw = drawModule(790, 'CREDIT', fmtDigits(c.credit, CREDIT_DIGITS));
  drawModule(790 + cw + 56, 'WIN', fmtDigits(c.win, WIN_DIGITS));

  // 微細なスモークガラスの斜め反射ハイライト
  const sheen = ctx.createLinearGradient(0, 0, 0, DISPLAY_PX_H);
  sheen.addColorStop(0, 'rgba(255,255,255,0.09)');
  sheen.addColorStop(0.28, 'rgba(255,255,255,0.01)');
  sheen.addColorStop(1, 'rgba(255,255,255,0.0)');
  ctx.fillStyle = sheen;
  ctx.fillRect(0, 0, DISPLAY_PX_W, DISPLAY_PX_H);
}

/**
 * オリジナル高解像度バックライト下パネル（Zone 6: 348 × 100 mm -> 1536 × 442 px）
 * panel.png（「負けるな！サルドラちゃん」）と調和する深紺・紅・金の花火＆配当表帯。
 * リール実図柄 PNG（SYMBOL_IMAGES）を非同期ロードして合成し、完了時に onUpdate を呼ぶ。
 */
export function createLowerPanelTexture(onUpdate: () => void): CanvasTexture {
  // オリジナル高解像度バックライト下パネル（Zone 6: 348 × 94 mm -> 1536 × 415 px）
  const w = 1536;
  const h = 415;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 8;

  const stripY = 248;
  const stripH = 140;
  const gold = ctx.createLinearGradient(0, 0, 0, h);
  gold.addColorStop(0, '#ffe8a3');
  gold.addColorStop(0.48, '#c48d2a');
  gold.addColorStop(1, '#f4ca62');

  // 静的ベース（背景・花火・枠・中央ロゴ・型式印字）を初回 1 回だけ描く
  const baseCanvas = document.createElement('canvas');
  baseCanvas.width = w;
  baseCanvas.height = h;
  const bctx = baseCanvas.getContext('2d')!;
  {
    // 1. 深紺→濃紅グラデーション夜空ベース
    const bg = bctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#09102e');
    bg.addColorStop(0.55, '#121540');
    bg.addColorStop(1, '#2a0b1e');
    bctx.fillStyle = bg;
    bctx.fillRect(0, 0, w, h);

    // 放射集中線（控えめ）
    bctx.save();
    bctx.translate(w / 2, h * 0.48);
    for (let i = 0; i < 36; i++) {
      const a = (i / 36) * Math.PI * 2;
      bctx.fillStyle = i % 2 === 0 ? 'rgba(255, 195, 70, 0.055)' : 'rgba(90, 140, 255, 0.03)';
      bctx.beginPath();
      bctx.moveTo(0, 0);
      bctx.arc(0, 0, 850, a, a + Math.PI / 36);
      bctx.closePath();
      bctx.fill();
    }
    bctx.restore();

    // 左右の花火アクセント
    const drawFirework = (cx: number, cy: number, radius: number, colorA: string, colorB: string) => {
      for (let i = 0; i < 24; i++) {
        const a = (i / 24) * Math.PI * 2;
        const g = bctx.createLinearGradient(cx, cy, cx + Math.cos(a) * radius, cy + Math.sin(a) * radius);
        g.addColorStop(0, colorA);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        bctx.strokeStyle = g;
        bctx.lineWidth = i % 2 === 0 ? 4 : 2;
        bctx.beginPath();
        bctx.moveTo(cx + Math.cos(a) * 14, cy + Math.sin(a) * 14);
        bctx.lineTo(cx + Math.cos(a) * radius, cy + Math.sin(a) * radius);
        bctx.stroke();
      }
      const core = bctx.createRadialGradient(cx, cy, 2, cx, cy, 38);
      core.addColorStop(0, '#fffce6');
      core.addColorStop(0.5, colorB);
      core.addColorStop(1, 'rgba(0,0,0,0)');
      bctx.fillStyle = core;
      bctx.beginPath();
      bctx.arc(cx, cy, 38, 0, Math.PI * 2);
      bctx.fill();
    };
    drawFirework(165, 138, 128, 'rgba(255, 130, 40, 0.9)', 'rgba(255, 90, 20, 0.45)');
    drawFirework(1371, 138, 128, 'rgba(255, 220, 70, 0.9)', 'rgba(255, 120, 30, 0.45)');
    drawFirework(340, 82, 58, 'rgba(80, 200, 255, 0.75)', 'rgba(50, 140, 255, 0.3)');
    drawFirework(1196, 82, 58, 'rgba(255, 110, 190, 0.75)', 'rgba(255, 80, 160, 0.3)');

    // 2. 外周アールデコ金・紅二重枠
    bctx.strokeStyle = gold;
    bctx.lineWidth = 10;
    bctx.beginPath();
    bctx.roundRect(14, 14, w - 28, h - 28, 22);
    bctx.stroke();
    bctx.strokeStyle = '#c82a20';
    bctx.lineWidth = 4;
    bctx.beginPath();
    bctx.roundRect(26, 26, w - 52, h - 52, 16);
    bctx.stroke();

    // 3. 中央ロゴ（13.0° 着席視点でコンパネ顎の遮蔽を避け、安全帯 y=148..395px に収める）
    bctx.textAlign = 'center';
    bctx.textBaseline = 'middle';
    bctx.font = 'italic 900 19px "Hiragino Kaku Gothic ProN", "Yu Gothic", Arial, sans-serif';
    bctx.fillStyle = '#ffe59c';
    bctx.fillText('— CLASSIC A-TYPE MACHINE —', w / 2, 160);

    bctx.font = '900 60px "Hiragino Kaku Gothic ProN", "Yu Gothic UI", "Meiryo", sans-serif';
    bctx.lineJoin = 'round';
    bctx.lineWidth = 13;
    bctx.strokeStyle = '#1b0704';
    bctx.strokeText('負けるな！サルドラちゃん', w / 2, 206);
    bctx.lineWidth = 6;
    bctx.strokeStyle = '#c61f16';
    bctx.strokeText('負けるな！サルドラちゃん', w / 2, 206);
    const logoGrad = bctx.createLinearGradient(0, 176, 0, 236);
    logoGrad.addColorStop(0, '#fffce0');
    logoGrad.addColorStop(0.48, '#ffd248');
    logoGrad.addColorStop(1, '#ff7e18');
    bctx.fillStyle = logoGrad;
    bctx.fillText('負けるな！サルドラちゃん', w / 2, 206);

    // 型式認証ラベル風小印字
    bctx.textAlign = 'right';
    bctx.fillStyle = 'rgba(220, 210, 185, 0.65)';
    bctx.font = '600 14px monospace';
    bctx.fillText('DAREDEMO ORIGINAL · MODEL DS-A01', w - 42, h - 28);
  }

  const entries: readonly { key: string; label: string; sub: string; color: string }[] = [
    { key: 'seven_red', label: 'BIG', sub: '約220枚', color: '#ff4b3a' },
    { key: 'bar', label: 'REG', sub: '約96枚', color: '#f2f4f8' },
    { key: 'melon', label: '15枚', sub: 'スイカ', color: '#58e28c' },
    { key: 'bell', label: '8枚', sub: 'ベル', color: '#ffd04a' },
    { key: 'cherry', label: '2枚', sub: 'チェリー', color: '#ff6d82' },
    { key: 'replay', label: 'REPLAY', sub: '再遊技', color: '#58c2ff' },
  ];

  const loadedImages = new Map<string, HTMLImageElement>();

  const drawStrip = () => {
    ctx.drawImage(baseCanvas, 0, 0);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(5, 7, 16, 0.9)';
    ctx.strokeStyle = gold;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(54, stripY, w - 108, stripH, 16);
    ctx.fill();
    ctx.stroke();

    const colW = (w - 132) / entries.length;
    entries.forEach((e, idx) => {
      const cx = 66 + colW * (idx + 0.5);
      if (idx > 0) {
        ctx.strokeStyle = 'rgba(255, 224, 140, 0.22)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(66 + colW * idx, stripY + 18);
        ctx.lineTo(66 + colW * idx, stripY + stripH - 18);
        ctx.stroke();
      }
      const img = loadedImages.get(e.key);
      if (img) {
        const boxW = 112;
        const boxH = 66;
        const scale = Math.min(boxW / img.width, boxH / img.height);
        const dw = img.width * scale;
        const dh = img.height * scale;
        ctx.drawImage(img, cx - dw / 2, stripY + 10 + (boxH - dh) / 2, dw, dh);
      } else {
        ctx.fillStyle = e.color;
        ctx.font = '800 32px Arial, sans-serif';
        ctx.fillText(e.label, cx, stripY + 46);
      }
      ctx.fillStyle = e.color;
      ctx.font = '900 28px "Arial Narrow", "Hiragino Kaku Gothic ProN", sans-serif';
      ctx.fillText(e.label, cx, stripY + 99);
      ctx.fillStyle = '#c4c9d8';
      ctx.font = '600 17px "Hiragino Kaku Gothic ProN", sans-serif';
      ctx.fillText(e.sub, cx, stripY + 123);
    });

    tex.needsUpdate = true;
    onUpdate();
  };

  drawStrip();

  const keys = entries.map((e) => e.key).filter((key) => Boolean(SYMBOL_IMAGES[key]));
  if (keys.length > 0) {
    void Promise.all(keys.map((key) => loadSymbolImage(key).then((img) => [key, img] as const))).then((results) => {
      let anyLoaded = false;
      for (const [key, img] of results) {
        if (img) {
          loadedImages.set(key, img);
          anyLoaded = true;
        }
      }
      if (anyLoaded) drawStrip();
    });
  }

  return tex;
}
