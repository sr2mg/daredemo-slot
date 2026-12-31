/**
 * リール 1 本のドラム（three.js）。筐体シーン（cabinet-gl.ts）が 3 本並べて描く。
 *
 * 動きの状態をここには持たない:
 * - 親（App の ReelColumn）がモーターモデル（reel-motor.ts）の軌道を毎フレーム標本化し、
 *   コマ位置を setKoma() で渡す。このモジュールは「そのコマ位置の見た目」を描くだけ。
 * - 停止音や精算のタイミングは App 側の arrivalAt 計算に依存し、描画は関与しない。
 *
 * 見た目のモデル:
 * - リール帯は正 n 角柱（n = コマ数）。各面が 1 コマで、図柄アトラス（印刷層）を貼る。
 *   1 コマの高さを 1 単位とする（筐体シーン全体の長さの単位もこれに合わせる）。
 * - バックライトは実機どおりリール基体に固定された上・中・下段の 3 灯。円筒の内側に点光源として
 *   置き（帯と一緒には回らない）、帯の裏面に届く光量をフラグメントごとに距離とコサインで計算し、
 *   反射凹部の仕切りで段の外へ漏れないよう窓関数を掛ける。半透明の帯はその光を
 *   「紙の拡散透過 + 透光性カラーインクの色付き透過」として前面へ通す。
 * - 明るさの主役は透過光。前面からの室内光は庇の奥なので弱く、灯の正面が白飛びするほど明るく、
 *   段の外と帯の端へ向かって落ちる。値は線形の光量（1 を超える）で出し、白飛びとにじみは
 *   筐体シーンの後段（ブルームとトーンマッピング）に任せる。
 * - 段ごとの光量は setLamps() で外から変えられる（入賞ライン強調などの演出口）。
 */
import {
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  ClampToEdgeWrapping,
  LinearFilter,
  LinearMipmapLinearFilter,
  Color,
  Group,
  Mesh,
  ShaderMaterial,
  SRGBColorSpace,
  Vector3,
} from 'three';
import { loadSymbolImage, SYMBOL_IMAGES } from './symbol-assets.js';

/** 画面に見える段数（上・中・下） */
export const VISIBLE_ROWS = 3;
/** 3 灯の深さ: 帯の内面からどれだけ奥に光源を置くか [コマ] */
export const LAMP_DEPTH = 1.2;
/** 点光源の減衰の基準距離 [コマ]（強度 ∝ 1 / (1 + (d / range)^2)） */
export const LAMP_RANGE = 1.0;
/** 段ごとの光量（上・中・下）。1 が通常点灯 */
export type LampLevels = readonly [number, number, number];
export const LAMPS_ALL_ON: LampLevels = [1, 1, 1];

/**
 * 図柄ごとの透光性（CSS 版の --symbol-transmission を移植）。
 * 白色拡散インクの紙は別途弱く透け、ここは色付きインク部分が自分の色で透ける割合。
 */
export const SYMBOL_TRANSMISSION: Record<string, number> = {
  seven_red: 0.24,
  bar: 0.24,
  bell: 0.18,
  cherry: 0.16,
  melon: 0.15,
  replay: 0.12,
  blank: 0,
};
const DEFAULT_TRANSMISSION = 0.12;

export function symbolTransmission(symbol: string): number {
  return SYMBOL_TRANSMISSION[symbol] ?? DEFAULT_TRANSMISSION;
}

// ---------------------------------------------------------------------------
// 純関数: 円筒の幾何

/** 1 面の角度 [rad] */
export function faceStep(frames: number): number {
  return (2 * Math.PI) / frames;
}

/** 正 n 角柱の外接半径（辺長 = 1 コマ） */
export function drumRadius(frames: number): number {
  return 1 / (2 * Math.sin(Math.PI / frames));
}

/** 正 n 角柱の内接半径（面の中心までの距離。CSS 版の translateZ と同じ量） */
export function drumApothem(frames: number): number {
  return 1 / (2 * Math.tan(Math.PI / frames));
}

/**
 * 面 i の中心角。i が大きい面ほど円筒の上側（+y）に置く。
 * 実機準拠の下流れ: コマ番号が進むと大きい番号の面が上から正面へ降りてくる。
 */
export function faceAngle(face: number, frames: number): number {
  return face * faceStep(frames);
}

/**
 * コマ位置 p のときの円筒の X 軸回転 [rad]。
 * コアの stopPosition は下段なので、正面（中段）には p + 1 の面を合わせる。
 * 回転 φ で面の角度は α - φ になるため、φ = α(p+1)。
 */
export function drumRotation(koma: number, frames: number): number {
  return faceAngle(koma + 1, frames);
}

/** 回転後の面 i の角度（-π..π に正規化。0 が正面、正が上） */
export function faceAngleAfterRotation(face: number, koma: number, frames: number): number {
  const a = faceAngle(face, frames) - drumRotation(koma, frames);
  const twoPi = 2 * Math.PI;
  return ((((a + Math.PI) % twoPi) + twoPi) % twoPi) - Math.PI;
}

// ---------------------------------------------------------------------------
// 純関数: 図柄アトラスの配置

/** アトラスの 1 セル寸法（元素材 640x400 をそのまま納める） */
export const ATLAS_CELL_W = 640;
export const ATLAS_CELL_H = 400;
export const ATLAS_COLS = 2;

export interface AtlasLayout {
  cols: number;
  rows: number;
  width: number;
  height: number;
}

export function atlasLayout(cellCount: number): AtlasLayout {
  const cols = Math.min(ATLAS_COLS, Math.max(1, cellCount));
  const rows = Math.max(1, Math.ceil(cellCount / cols));
  return { cols, rows, width: cols * ATLAS_CELL_W, height: rows * ATLAS_CELL_H };
}

export interface UvRect {
  u0: number;
  u1: number;
  /** 下端（three のテクスチャは v=0 が画像の下） */
  v0: number;
  /** 上端 */
  v1: number;
}

/** セル index の UV 矩形。行 0 がキャンバス上端 = v が最大 */
export function atlasCellUv(index: number, layout: AtlasLayout): UvRect {
  const col = index % layout.cols;
  const row = Math.floor(index / layout.cols);
  return {
    u0: col / layout.cols,
    u1: (col + 1) / layout.cols,
    v1: 1 - row / layout.rows,
    v0: 1 - (row + 1) / layout.rows,
  };
}

// ---------------------------------------------------------------------------
// 純関数: 面ごとの頂点データ

export interface DrumGeometryData {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  transmission: Float32Array;
  indices: Uint16Array;
}

/**
 * 面 i を 4 頂点の平面（幅 1、弦長 1）として並べる。幅は mesh.scale.x で窓の縦横比に合わせる。
 * 頂点順: 左下・右下・右上・左上（面のローカルで「上」= 角度が大きい側）
 */
export function buildDrumGeometryData(
  frames: number,
  cellOf: (face: number) => UvRect,
  transmissionOf: (face: number) => number,
): DrumGeometryData {
  const R = drumRadius(frames);
  const half = faceStep(frames) / 2;
  const positions = new Float32Array(frames * 4 * 3);
  const normals = new Float32Array(frames * 4 * 3);
  const uvs = new Float32Array(frames * 4 * 2);
  const transmission = new Float32Array(frames * 4);
  const indices = new Uint16Array(frames * 6);
  for (let i = 0; i < frames; i++) {
    const a = faceAngle(i, frames);
    const lo = a - half;
    const hi = a + half;
    const yLo = R * Math.sin(lo);
    const zLo = R * Math.cos(lo);
    const yHi = R * Math.sin(hi);
    const zHi = R * Math.cos(hi);
    const ny = Math.sin(a);
    const nz = Math.cos(a);
    const uv = cellOf(i);
    const t = transmissionOf(i);
    const corners: [number, number, number, number, number][] = [
      [-0.5, yLo, zLo, uv.u0, uv.v0],
      [0.5, yLo, zLo, uv.u1, uv.v0],
      [0.5, yHi, zHi, uv.u1, uv.v1],
      [-0.5, yHi, zHi, uv.u0, uv.v1],
    ];
    corners.forEach(([x, y, z, u, v], c) => {
      const vi = i * 4 + c;
      positions.set([x, y, z], vi * 3);
      normals.set([0, ny, nz], vi * 3);
      uvs.set([u, v], vi * 2);
      transmission[vi] = t;
    });
    const b = i * 4;
    indices.set([b, b + 1, b + 2, b, b + 2, b + 3], i * 6);
  }
  return { positions, normals, uvs, transmission, indices };
}

/** 段 k（0 = 上）の灯の位置。帯の内面から LAMP_DEPTH だけ奥、段の中心の高さ */
export function lampPosition(row: number, frames: number): Vector3 {
  const y = (1 - row) * Math.cos(Math.PI / frames); // 隣接面の中心高さ（= cos(π/n)）
  return new Vector3(0, y, drumApothem(frames) - LAMP_DEPTH);
}

/** 段の中心で露光 1 になる光源強度（距離 LAMP_DEPTH・正対で 1 / (1 + (d/range)^2) の逆数） */
export function lampPowerForUnitExposure(): number {
  return 1 + (LAMP_DEPTH / LAMP_RANGE) ** 2;
}

// ---------------------------------------------------------------------------
// 図柄アトラス（印刷層）。同じ図柄集合の 3 リールで 1 枚を共有する。

/**
 * 面の中で図柄の絵（透明の余白を除いた範囲）が占める割合の上限。
 * 実機の図柄はコマの高さをほぼ使い切り、上下の図柄と接するほど大きい。余白が広いと「白い札に貼った絵」に見える
 */
export const SYMBOL_FIT_W = 0.94;
export const SYMBOL_FIT_H = 0.96;

export interface PixelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 不透明な画素（alpha > threshold）を囲む矩形。1 つも無ければ null */
export function opaqueBounds(
  alphaOf: (x: number, y: number) => number,
  width: number,
  height: number,
  threshold = 8,
): PixelRect | null {
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (alphaOf(x, y) <= threshold) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** 絵の範囲 source を、セルの中央へ縦横比を保って最大に収めたときの描画先 */
export function fitSymbolRect(source: PixelRect, cellW = ATLAS_CELL_W, cellH = ATLAS_CELL_H): PixelRect {
  const scale = Math.min((cellW * SYMBOL_FIT_W) / source.w, (cellH * SYMBOL_FIT_H) / source.h);
  const w = source.w * scale;
  const h = source.h * scale;
  return { x: (cellW - w) / 2, y: (cellH - h) / 2, w, h };
}

/** 画像の不透明範囲。4辺から内向きにスキャンして余白を高速検出する */
function imageOpaqueBounds(img: HTMLImageElement): PixelRect {
  const width = img.width;
  const height = img.height;
  const whole = { x: 0, y: 0, w: width, h: height };
  const probe = document.createElement('canvas');
  probe.width = width;
  probe.height = height;
  const ctx = probe.getContext('2d', { willReadFrequently: true });
  if (!ctx) return whole;
  ctx.drawImage(img, 0, 0);
  const data = ctx.getImageData(0, 0, width, height).data;
  const threshold = 8;

  let y0 = 0;
  topLoop: for (; y0 < height; y0++) {
    const row = y0 * width * 4;
    for (let x = 0; x < width; x++) {
      if (data[row + x * 4 + 3]! > threshold) break topLoop;
    }
  }
  if (y0 >= height) return whole;

  let y1 = height - 1;
  botLoop: for (; y1 > y0; y1--) {
    const row = y1 * width * 4;
    for (let x = 0; x < width; x++) {
      if (data[row + x * 4 + 3]! > threshold) break botLoop;
    }
  }

  let x0 = 0;
  leftLoop: for (; x0 < width; x0++) {
    for (let y = y0; y <= y1; y++) {
      if (data[(y * width + x0) * 4 + 3]! > threshold) break leftLoop;
    }
  }

  let x1 = width - 1;
  rightLoop: for (; x1 > x0; x1--) {
    for (let y = y0; y <= y1; y++) {
      if (data[(y * width + x1) * 4 + 3]! > threshold) break rightLoop;
    }
  }

  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

interface SymbolAtlas {
  texture: CanvasTexture;
  layout: AtlasLayout;
  cellIndex: Map<string, number>;
  /** 画像の読み込み完了で再描画したいビューの登録先 */
  listeners: Set<() => void>;
}

const atlasCache = new Map<string, SymbolAtlas>();

export interface SymbolLook {
  /** 画像が無いときの代替表示（絵文字や文字） */
  text: string;
  color: string;
}

function drawFallback(ctx: CanvasRenderingContext2D, x: number, y: number, look: SymbolLook) {
  ctx.save();
  ctx.fillStyle = look.color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const long = look.text.length > 3;
  ctx.font = `bold ${long ? 96 : 220}px system-ui, sans-serif`;
  ctx.fillText(look.text, x + ATLAS_CELL_W / 2, y + ATLAS_CELL_H / 2, ATLAS_CELL_W * SYMBOL_FIT_W);
  ctx.restore();
}

function getSymbolAtlas(symbols: readonly string[], lookOf: (symbol: string) => SymbolLook): SymbolAtlas {
  const unique = Array.from(new Set(symbols)).sort();
  const key = unique.join('\u0000');
  const cached = atlasCache.get(key);
  if (cached) return cached;

  const layout = atlasLayout(unique.length);
  const canvas = document.createElement('canvas');
  canvas.width = layout.width;
  canvas.height = layout.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable for the symbol atlas');
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace; // 標本は線形の値で返る。光量の計算は線形で行う
  texture.wrapS = ClampToEdgeWrapping;
  texture.wrapT = ClampToEdgeWrapping;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.magFilter = LinearFilter;
  texture.anisotropy = 4;
  const atlas: SymbolAtlas = { texture, layout, cellIndex: new Map(), listeners: new Set() };

  let flushRaf = 0;
  const scheduleFlush = () => {
    if (flushRaf !== 0) return;
    flushRaf = requestAnimationFrame(() => {
      flushRaf = 0;
      texture.needsUpdate = true;
      atlas.listeners.forEach((fn) => fn());
    });
  };

  unique.forEach((symbol, index) => {
    atlas.cellIndex.set(symbol, index);
    const col = index % layout.cols;
    const row = Math.floor(index / layout.cols);
    const x = col * ATLAS_CELL_W;
    const y = row * ATLAS_CELL_H;
    const url = SYMBOL_IMAGES[symbol];
    if (!url) {
      drawFallback(ctx, x, y, lookOf(symbol));
      return;
    }
    void loadSymbolImage(symbol).then((img) => {
      if (!img) {
        drawFallback(ctx, x, y, lookOf(symbol));
      } else {
        // 素材は 640x400 の透明キャンバスの中央に小さく置かれている。余白を除いた絵をコマいっぱいへ収める
        const source = imageOpaqueBounds(img);
        const target = fitSymbolRect(source);
        ctx.clearRect(x, y, ATLAS_CELL_W, ATLAS_CELL_H);
        ctx.drawImage(img, source.x, source.y, source.w, source.h, x + target.x, y + target.y, target.w, target.h);
      }
      scheduleFlush();
    });
  });
  texture.needsUpdate = true;
  atlasCache.set(key, atlas);
  return atlas;
}

// ---------------------------------------------------------------------------
// シェーダー

const VERTEX_SHADER = /* glsl */ `
attribute float aTransmission;
varying vec2 vUv;
varying float vTransmission;
uniform vec3 uOrigin;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying float vAcross;
void main() {
  vUv = uv;
  vAcross = position.x;
  vTransmission = aTransmission;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  // 灯と庇の計算はドラムの原点からの相対位置で行う（筐体の中でドラムがどこに置かれても同じ見た目）
  vWorldPos = wp.xyz - uOrigin;
  // 法線は x 成分 0 なので scale.x の影響を受けない
  vWorldNormal = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const FRAGMENT_SHADER = /* glsl */ `
precision highp float;
uniform sampler2D uMap;
uniform vec3 uLampPos[3];
uniform float uLampPower[3];
uniform vec3 uLampColor;
uniform float uLampRange;
uniform vec3 uPaper;
uniform float uAmbient;
uniform float uPaperThrough;
varying vec2 vUv;
varying float vTransmission;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying float vAcross;

void main() {
  // 以下はすべて線形の光量。1 を超えた分は後段のブルームとトーンマッピングが白飛びとにじみにする
  vec4 ink = texture2D(uMap, vUv);
  vec3 albedo = mix(uPaper, ink.rgb, ink.a);

  // 前面からの室内光（やや上から）。面の傾きで僅かに陰る
  vec3 roomDir = normalize(vec3(0.0, 0.35, 1.0));
  float room = uAmbient * (0.82 + 0.18 * max(dot(vWorldNormal, roomDir), 0.0));
  // 窓の奥まった位置にあるので、上は庇の影で深く、下はやや浅く陰る（室内光だけに掛かり、透過光には掛からない）
  room *= 1.0 - 0.50 * smoothstep(0.75, 1.5, vWorldPos.y) - 0.24 * smoothstep(-0.9, -1.5, vWorldPos.y);

  // 背面の 3 灯。帯の内面に届く光 = 強度 × 入射コサイン × 距離減衰 × 反射凹部の窓
  float exposure = 0.0;
  for (int k = 0; k < 3; k++) {
    vec3 toLamp = uLampPos[k] - vWorldPos;
    float d2 = dot(toLamp, toLamp);
    vec3 l = toLamp * inversesqrt(d2);
    float facing = max(dot(-vWorldNormal, l), 0.0);
    float cavity = 1.0 - smoothstep(0.40, 0.60, abs(vWorldPos.y - uLampPos[k].y));
    exposure += uLampPower[k] * facing * cavity / (1.0 + d2 / (uLampRange * uLampRange));
  }
  // 帯の両端はリールの枠（フランジ）に掛かり、光が回らない
  exposure *= 1.0 - 0.55 * smoothstep(0.37, 0.5, abs(vAcross));

  // 透過: 紙を透った光を、その上のインクが色フィルターとして絞る。白インクは紙とほぼ同じ明るさで、
  // 色インクは自分の色で透け、黒い縁取りは光を通さない。インクを紙と別の光量で足すと、白い絵柄が紙より暗い灰色になる
  vec3 paperT = vec3(1.0, 0.98, 0.93) * uPaperThrough;
  vec3 inkT = paperT * ink.rgb * (0.72 + 0.6 * vTransmission);
  vec3 transmitted = mix(paperT, inkT, ink.a) * exposure * uLampColor;

  gl_FragColor = vec4(albedo * room + transmitted, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// ---------------------------------------------------------------------------
// ドラム（筐体シーンに置く部品）

export interface ReelDrum {
  /** シーンに足す入れ物。位置は呼び出し側（筐体）が決める。円筒の軸はこの原点を通る x 軸 */
  readonly object: Group;
  /** 図柄帯を差し替える（機種切り替え）。コマ数が変われば円筒も作り直す */
  setStrip(strip: readonly string[]): void;
  /** コマ位置（連続値。基準段 = 下段）を合わせる */
  setKoma(koma: number): void;
  /** 上・中・下段の光量 */
  setLamps(levels: LampLevels): void;
  dispose(): void;
}

export interface ReelDrumOptions {
  lookOf: (symbol: string) => SymbolLook;
  /** 帯の幅 [コマ] */
  width: number;
  /** 見た目が変わったので描き直してほしいとき（図柄画像の読み込み完了を含む） */
  onChange: () => void;
}

/** 紙の地色（sRGB。CSS 版の .cell 背景 rgba(229,226,217,0.92) を #d7d3c8 に重ねた値） */
const PAPER = new Color().setRGB(0.89, 0.878, 0.845, SRGBColorSpace);
/** 前面からの室内光が紙に届く量。庇の奥なので弱い（明るさの主役は透過光） */
export const ROOM_LIGHT = 0.3;
/** 灯の正面で紙を透る光量。室内光ぶん（紙の地色 × ROOM_LIGHT）と足して、紙がちょうど白（1 前後）になる量。超えると図柄の明部まで飛ぶ */
export const PAPER_THROUGH = 0.8;

/**
 * リール 1 本ぶんのドラムを作る。レンダラーもカメラも持たず、筐体シーン（cabinet-gl.ts）が
 * 3 本並べて 1 回の描画で描く。
 */
export function createReelDrum(options: ReelDrumOptions): ReelDrum {
  const object = new Group();
  const origin = new Vector3();
  const material = new ShaderMaterial({
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    uniforms: {
      uMap: { value: null },
      uOrigin: { value: origin },
      uLampPos: { value: [new Vector3(), new Vector3(), new Vector3()] },
      uLampPower: { value: [0, 0, 0] },
      uLampColor: { value: new Vector3(1, 0.985, 0.95) },
      uLampRange: { value: LAMP_RANGE },
      uPaper: { value: new Vector3(PAPER.r, PAPER.g, PAPER.b) },
      uAmbient: { value: ROOM_LIGHT },
      uPaperThrough: { value: PAPER_THROUGH },
    },
  });

  let mesh: Mesh | null = null;
  let atlas: SymbolAtlas | null = null;
  let frames = 0;
  let koma = 0;
  let lamps: LampLevels = LAMPS_ALL_ON;
  let disposed = false;

  const onAtlasUpdate = () => {
    if (!disposed) options.onChange();
  };

  const applyLamps = () => {
    const power = lampPowerForUnitExposure();
    const values = material.uniforms['uLampPower']!.value as number[];
    for (let k = 0; k < 3; k++) values[k] = power * Math.max(0, lamps[k] ?? 0);
    if (frames > 0) {
      const positions = material.uniforms['uLampPos']!.value as Vector3[];
      for (let k = 0; k < 3; k++) positions[k]!.copy(lampPosition(k, frames));
    }
  };

  const applyKoma = () => {
    if (mesh) mesh.rotation.x = drumRotation(koma, frames);
  };

  return {
    object,
    setStrip(strip) {
      if (disposed) return;
      atlas?.listeners.delete(onAtlasUpdate);
      atlas = getSymbolAtlas(strip, options.lookOf);
      atlas.listeners.add(onAtlasUpdate);
      material.uniforms['uMap']!.value = atlas.texture;
      frames = strip.length;
      const layout = atlas.layout;
      const cellIndex = atlas.cellIndex;
      const data = buildDrumGeometryData(
        frames,
        (face) => atlasCellUv(cellIndex.get(strip[face]!) ?? 0, layout),
        (face) => symbolTransmission(strip[face]!),
      );
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new BufferAttribute(data.positions, 3));
      geometry.setAttribute('normal', new BufferAttribute(data.normals, 3));
      geometry.setAttribute('uv', new BufferAttribute(data.uvs, 2));
      geometry.setAttribute('aTransmission', new BufferAttribute(data.transmission, 1));
      geometry.setIndex(new BufferAttribute(data.indices, 1));
      if (mesh) {
        mesh.geometry.dispose();
        mesh.geometry = geometry;
      } else {
        mesh = new Mesh(geometry, material);
        mesh.frustumCulled = false;
        mesh.scale.x = options.width;
        // 灯はドラムの原点からの相対位置で持つ。筐体がドラムを動かしても追従するよう、描く直前に原点を取り直す
        mesh.onBeforeRender = () => {
          object.getWorldPosition(origin);
        };
        object.add(mesh);
      }
      applyLamps();
      applyKoma();
      options.onChange();
    },
    setKoma(next) {
      koma = next;
      applyKoma();
      options.onChange();
    },
    setLamps(levels) {
      lamps = levels;
      applyLamps();
      options.onChange();
    },
    dispose() {
      disposed = true;
      atlas?.listeners.delete(onAtlasUpdate);
      mesh?.geometry.dispose();
      material.dispose();
    },
  };
}
