/**
 * 筐体まるごとの WebGL 描画（three.js）。
 *
 * リール帯だけが立体で周りが平らなボタン UI だと、目は全体を「Web アプリ」と判定する。
 * ここでは上部パネル・リール窓・表示器・操作部（BET / レバー / ストップ）・メダル投入口までを
 * 1 つのシーンに置き、同じ環境光と同じ 1 灯で照らす。光源が揃うので、陰影と映り込みの向きが食い違わない。
 *
 * 役割分担:
 * - 動きと状態はここには持たない。親（App）がコマ位置・ランプ・表示値を渡し、このモジュールは描くだけ。
 * - 操作の受け口は DOM のボタンのまま（data-testid・disabled・キーボード操作・読み上げを保つ）。
 *   透明にしたボタンを、立体のボタンが画面に映る位置へこのモジュールが重ねる（anchors）。
 * - リール帯は reel-gl.ts のドラムをそのまま 3 本置く。帯のシェーダーも筐体と同じ線形の光量で出し、
 *   同じ後段を通る。
 * - 後段は「ブルーム → トーンマッピング」。バックライトの紙や電飾は 1 を超える光量で描き、
 *   写真と同じく白飛びして周りへにじむ。全部を 0〜1 に収めると、光っている物が「明るい色の面」に見える。
 *
 * 長さの単位は 1 コマの高さ（reel-gl.ts と同じ）。筐体は実機の比率（幅 : 上部パネル : リール部 : 操作部）を
 * 目安に組むが、実在機種の意匠は写さない（パネル絵・ランプ配置は本作のもの）。
 */
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  DirectionalLight,
  DoubleSide,
  ExtrudeGeometry,
  Group,
  HalfFloatType,
  HemisphereLight,
  LatheGeometry,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  NeutralToneMapping,
  Object3D,
  PCFSoftShadowMap,
  Path,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  PointLight,
  RepeatWrapping,
  Scene,
  Shape,
  SphereGeometry,
  SRGBColorSpace,
  TextureLoader,
  TorusGeometry,
  Vector2,
  Vector3,
  WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import type { Material, Texture } from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { StatusLamps } from './cabinet-fx.js';
import { createReelDrum, drumApothem, LAMPS_ALL_ON } from './reel-gl.js';
import type { LampLevels, ReelDrum, SymbolLook } from './reel-gl.js';

// ---------------------------------------------------------------------------
// 寸法（単位: コマ。z = 0 はリール帯の正面、+z が手前）

/** リール帯の幅（従来の .reel と同じ 19:12） */
export const REEL_WIDTH = 19 / 12;
/** リール同士のすき間 */
export const REEL_GAP = 0.1;
export const REEL_COUNT = 3;

/** カメラに収める範囲（リールパネル面での幅・高さ）。canvas の縦横比もこれに合わせる */
export const VIEW_W = 10.4;
export const VIEW_H = 12.3;
/**
 * 遊ぶのに必要な高さ（canvas の下端から、リール窓の上の枠まで）。
 * 画面の高さに全体が収まらないときは上部パネル側を切るが、この高さだけは必ず 1 画面に入れる
 */
export const PLAY_H = 7.8;
/** 収める範囲の中心の高さ */
const VIEW_CENTER_Y = 0.3;
/**
 * カメラからリールパネル面までの距離と、視野中心からの高さ。
 * 着席した打ち手の目（盤面から 50〜60cm、リール窓より 15〜20cm 上）に合わせ、約 15° 見下ろす。
 * 遠くから正対すると平行投影に近くなり、リールが円筒ではなく平らな札に写る。
 */
export const CAMERA_DISTANCE = 17;
export const CAMERA_RISE = 4.5;

/**
 * にじみ（ブルーム）: この光量を超えた分だけが周りへにじむ。筐体の面（1 以下）はにじまない。
 * 光量は RGB の最大値で測る（BLOOM_HIGH_PASS）。輝度で測ると青い電飾だけがにじまない
 */
const BLOOM_THRESHOLD = 1.0;
const BLOOM_STRENGTH = 0.22;
const BLOOM_RADIUS = 0.45;
/** 環境（RoomEnvironment）の向き [rad]。照明箱は方位 -2°・97° にあり、その中間を手前へ向ける */
const ENVIRONMENT_TURN = (-47 * Math.PI) / 180;
/**
 * にじませる前の光量の上限。平行光源がクロムやヘアラインの凹凸に映る点は数百倍の光量になり、
 * そのままだと 1 画素のきらめきが面全体のにじみになる。写真のセンサーが飽和するのと同じく、ここで頭を打たせる
 */
const HIGHLIGHT_CEILING = 2.0;

const CEILING_SHADER = {
  uniforms: { tDiffuse: { value: null }, uCeiling: { value: HIGHLIGHT_CEILING } },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uCeiling;
    varying vec2 vUv;
    void main() {
      vec4 texel = texture2D(tDiffuse, vUv);
      // 成分ごとに切ると色相が回る（青 → 水色）。RGB の最大値が上限に収まるよう、全成分を同じ率で縮める
      float peak = max(texel.r, max(texel.g, texel.b));
      gl_FragColor = vec4(texel.rgb * min(1.0, uCeiling / max(peak, 1e-4)), texel.a);
    }
  `,
};

/**
 * ブルームの高域通過。three の既定（LuminosityHighPassShader）は、輝度が閾値を超えた画素の色を全量通す。
 * それだと閾値ちょうどの面（リールの紙）が丸ごとにじむので、超えた分だけを色相を保って通す
 */
const BLOOM_HIGH_PASS = /* glsl */ `
  uniform sampler2D tDiffuse;
  uniform float luminosityThreshold;
  varying vec2 vUv;
  void main() {
    vec3 color = texture2D(tDiffuse, vUv).rgb;
    float peak = max(color.r, max(color.g, color.b));
    gl_FragColor = vec4(color * (max(peak - luminosityThreshold, 0.0) / max(peak, 1e-4)), 1.0);
  }
`;

/** リールパネル（窓の周りの化粧板）の正面の z */
const PANEL_Z = 0.5;
/** 化粧板の半幅。その外側が左右の柱 */
const FACE_HW = 3.9;
const BODY_HW = 4.4;
/** 窓の内側開口（帯の直前。ここで 3 段ちょうどに切る）と、化粧板面の外側開口（面取りぶん広い） */
const WINDOW_HW = (REEL_COUNT * REEL_WIDTH + (REEL_COUNT - 1) * REEL_GAP) / 2 + 0.04;
const WINDOW_HH = 1.5;
const WINDOW_INNER_Z = 0.1;
const WINDOW_FLARE = 0.18;
const REEL_PANEL_Y0 = -3.25;
const REEL_PANEL_Y1 = 2.2;
/** 表示器（ランプと 7 セグ）の帯 */
const DISPLAY_W = 7.2;
const DISPLAY_H = 1.2;
const DISPLAY_Y = -2.55;
/** 上部パネルの絵（panel.png は 560x266） */
const ART_W = 7.5;
const ART_ASPECT = 560 / 266;
const ART_H = ART_W / ART_ASPECT;
const ART_Y = REEL_PANEL_Y1 + 0.12 + ART_H / 2;

/** 操作部の断面（[z, y]）。棚（BET・投入口）と、手前に傾いた面（レバー・ストップ） */
const SHELF_A: readonly [number, number] = [0.5, -3.2];
const SHELF_B: readonly [number, number] = [1.9, -3.95];
const FACE_B: readonly [number, number] = [2.5, -5.0];

/** リール i（0 = 左）の中心の x */
export function reelX(reel: number): number {
  return (reel - (REEL_COUNT - 1) / 2) * (REEL_WIDTH + REEL_GAP);
}

/** 収める高さ VIEW_H がリールパネル面でちょうど入る垂直視野角 [deg] */
export function cabinetFovDeg(): number {
  const distance = Math.hypot(CAMERA_DISTANCE, CAMERA_RISE);
  return (2 * Math.atan(VIEW_H / 2 / distance) * 180) / Math.PI;
}

/**
 * リール帯を窓の中心からどれだけ下げて置くか [コマ]。
 * 見下ろすと、奥にある帯は手前の化粧板に対して上へずれて見える（視差）。
 * 化粧板の有効ライン表示（高さ 0）を通る視線が帯の正面に当たる高さへ中段を合わせる。
 * 上段が窓の上枠に隠れるのも同じずれなので、これで 3 段とも窓に収まる
 */
export function reelSightDrop(): number {
  return (PANEL_Z * (VIEW_CENTER_Y + CAMERA_RISE)) / CAMERA_DISTANCE;
}

export interface SurfaceFrame {
  /** 面上の点（筐体ローカル） */
  position: [number, number, number];
  /** 面の外向き法線（単位長。x 成分は 0） */
  normal: [number, number, number];
}

/**
 * 操作部の断面の 1 辺 a→b 上で、割合 s の位置にある点と外向き法線。
 * 断面は [z, y] で与える。辺が手前下がりのとき、法線は上・手前を向く。
 */
export function deckSurface(
  a: readonly [number, number],
  b: readonly [number, number],
  s: number,
  x: number,
): SurfaceFrame {
  const tz = b[0] - a[0];
  const ty = b[1] - a[1];
  const len = Math.hypot(tz, ty);
  return {
    position: [x, a[1] + ty * s, a[0] + tz * s],
    normal: [0, tz / len, -ty / len],
  };
}

// ---------------------------------------------------------------------------
// 純関数: 7 セグ表示

/** セグメントのビット: a=上 b=右上 c=右下 d=下 e=左下 f=左上 g=中 */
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

/** 1 文字 → 点灯するセグメントのビット集合（表示できない文字は消灯） */
export function sevenSegmentMask(ch: string): number {
  return SEGMENTS[ch] ?? 0;
}

/** 表示器の桁数に合わせた文字列。右詰め・先頭は消灯（ゼロ埋めしない）。桁あふれは上限で止める */
export function counterText(value: number, digits: number): string {
  const max = 10 ** digits - 1;
  const v = Math.max(0, Math.min(max, Math.floor(Number.isFinite(value) ? value : 0)));
  return String(v).padStart(digits, ' ');
}

// ---------------------------------------------------------------------------
// 表示器の描画（2D キャンバス → 発光テクスチャ）

const DISPLAY_PX_W = 1536;
const DISPLAY_PX_H = 256;
const CREDIT_DIGITS = 5;
const WIN_DIGITS = 3;
const LAMP_LIT = '#ffb62e';
const LED_LIT = '#ff3a22';
const LED_OFF = '#2a0705';

function drawSegmentDigit(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, mask: number) {
  const t = w * 0.17; // セグメントの太さ
  const gap = t * 0.18;
  const half = h / 2;
  const horizontal = (cy: number) => {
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
  const vertical = (cx: number, y0: number, y1: number) => {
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
  const bottom = y + h - t / 2;
  const left = x + t / 2;
  const right = x + w - t / 2;
  const parts: [number, () => void][] = [
    [SEG.a, () => horizontal(top)],
    [SEG.g, () => horizontal(mid)],
    [SEG.d, () => horizontal(bottom)],
    [SEG.f, () => vertical(left, top, mid)],
    [SEG.b, () => vertical(right, top, mid)],
    [SEG.e, () => vertical(left, mid, bottom)],
    [SEG.c, () => vertical(right, mid, bottom)],
  ];
  // 消灯セグメントも薄く見える（実機の 7 セグは樹脂越しに形が透ける）
  ctx.shadowBlur = 0;
  ctx.fillStyle = LED_OFF;
  for (const [, draw] of parts) draw();
  ctx.fillStyle = LED_LIT;
  ctx.shadowColor = LED_LIT;
  ctx.shadowBlur = t * 1.4;
  for (const [bit, draw] of parts) if (mask & bit) draw();
  ctx.shadowBlur = 0;
}

function drawCounter(ctx: CanvasRenderingContext2D, x: number, label: string, text: string) {
  const digitW = 46;
  const digitH = 96;
  const pitch = 58;
  const width = text.length * pitch + 26;
  // 表示窓（黒い凹み）
  ctx.fillStyle = '#060303';
  ctx.strokeStyle = '#3a3a40';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect(x, 96, width, 128, 10);
  ctx.fill();
  ctx.stroke();
  ctx.save();
  ctx.transform(1, 0, -0.07, 1, 12, 0); // 7 セグは少し右へ傾いている
  for (let i = 0; i < text.length; i++) {
    drawSegmentDigit(ctx, x + 18 + i * pitch, 112, digitW, digitH, sevenSegmentMask(text[i]!));
  }
  ctx.restore();
  ctx.fillStyle = '#9a9aa6';
  ctx.font = '600 30px "Arial Narrow", Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, x + width / 2, 62);
  return width;
}

function drawLampPill(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, text: string, lit: boolean) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, Math.min(h / 2, 14));
  if (lit) {
    ctx.shadowColor = LAMP_LIT;
    ctx.shadowBlur = 26;
    ctx.fillStyle = LAMP_LIT;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#2a1600';
  } else {
    ctx.fillStyle = '#140f08';
    ctx.fill();
    ctx.strokeStyle = '#3a2c14';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#5c4a26';
  }
  ctx.font = `700 ${Math.round(h * 0.5)}px "Arial Narrow", Arial, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + w / 2, y + h / 2 + 1);
}

interface DisplayContent {
  credit: number;
  win: number;
  lamps: StatusLamps;
  /** 点滅ランプの現在の位相 */
  blinkOn: boolean;
}

function drawDisplay(ctx: CanvasRenderingContext2D, content: DisplayContent) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.shadowBlur = 0;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, DISPLAY_PX_W, DISPLAY_PX_H);
  const { lamps, blinkOn } = content;
  // 上段: INSERT / BET 1-2-3 / REPLAY、下段: START / WAIT（実機の表示パネルの並びを目安に）
  drawLampPill(ctx, 44, 46, 190, 66, 'INSERT', lamps.insert && blinkOn);
  drawLampPill(ctx, 44, 142, 190, 66, 'START', lamps.start && blinkOn);
  for (let n = 1; n <= 3; n++) {
    drawLampPill(ctx, 262 + (n - 1) * 84, 46, 70, 66, String(n), n <= lamps.betCount);
  }
  ctx.fillStyle = '#8a8a96';
  ctx.font = '600 26px "Arial Narrow", Arial, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('BET', 518, 80);
  drawLampPill(ctx, 262, 142, 190, 66, 'REPLAY', lamps.replay);
  drawLampPill(ctx, 480, 142, 150, 66, 'WAIT', lamps.wait);
  const creditX = 760;
  const creditW = drawCounter(ctx, creditX, 'CREDIT', counterText(content.credit, CREDIT_DIGITS));
  drawCounter(ctx, creditX + creditW + 70, 'WIN', counterText(content.win, WIN_DIGITS));
}

function displayKey(c: DisplayContent): string {
  const l = c.lamps;
  return [
    counterText(c.credit, CREDIT_DIGITS),
    counterText(c.win, WIN_DIGITS),
    l.insert && c.blinkOn,
    l.start && c.blinkOn,
    l.betCount,
    l.replay,
    l.wait,
  ].join('|');
}

// ---------------------------------------------------------------------------
// 形の部品

function roundedRect(path: Shape | Path, x: number, y: number, w: number, h: number, r: number) {
  path.moveTo(x + r, y);
  path.lineTo(x + w - r, y);
  path.absarc(x + w - r, y + r, r, -Math.PI / 2, 0, false);
  path.lineTo(x + w, y + h - r);
  path.absarc(x + w - r, y + h - r, r, 0, Math.PI / 2, false);
  path.lineTo(x + r, y + h);
  path.absarc(x + r, y + h - r, r, Math.PI / 2, Math.PI, false);
  path.lineTo(x, y + r);
  path.absarc(x + r, y + r, r, Math.PI, Math.PI * 1.5, false);
}

/** 穴あきの枠（面取り付き）。内寸 w×h、枠の太さ t、奥行き depth。原点は開口の中心、背面が z = 0 */
function frameRing(w: number, h: number, t: number, depth: number, radius: number): ExtrudeGeometry {
  const shape = new Shape();
  roundedRect(shape, -w / 2 - t, -h / 2 - t, w + 2 * t, h + 2 * t, radius + t);
  const hole = new Path();
  roundedRect(hole, -w / 2, -h / 2, w, h, radius);
  shape.holes.push(hole);
  const bevel = Math.min(t, depth) * 0.3;
  return new ExtrudeGeometry(shape, {
    depth: depth - bevel,
    bevelEnabled: true,
    bevelSize: bevel,
    bevelThickness: bevel,
    bevelSegments: 3,
    curveSegments: 10,
  });
}

/** 押し出し形状の UV を、正面から見た矩形 [x0, x0+w] × [y0, y0+h] に貼り直す */
function projectUv(geometry: BufferGeometry, x0: number, y0: number, w: number, h: number) {
  const position = geometry.getAttribute('position');
  const uv = new Float32Array(position.count * 2);
  for (let i = 0; i < position.count; i++) {
    uv[i * 2] = (position.getX(i) - x0) / w;
    uv[i * 2 + 1] = (position.getY(i) - y0) / h;
  }
  geometry.setAttribute('uv', new BufferAttribute(uv, 2));
}

/** 窓の面取り（外側開口 → 内側開口へすぼまる 4 面） */
function windowRecess(): BufferGeometry {
  const ox = WINDOW_HW + WINDOW_FLARE;
  const oy = WINDOW_HH + WINDOW_FLARE;
  const ix = WINDOW_HW;
  const iy = WINDOW_HH;
  const zo = PANEL_Z - 0.02;
  const zi = WINDOW_INNER_Z;
  // 外周 4 点・内周 4 点（左下から反時計回り）
  const outer = [[-ox, -oy], [ox, -oy], [ox, oy], [-ox, oy]] as const;
  const inner = [[-ix, -iy], [ix, -iy], [ix, iy], [-ix, iy]] as const;
  const positions: number[] = [];
  for (let k = 0; k < 4; k++) {
    const n = (k + 1) % 4;
    const [ax, ay] = outer[k]!;
    const [bx, by] = outer[n]!;
    const [cx, cy] = inner[n]!;
    const [dx, dy] = inner[k]!;
    positions.push(ax, ay, zo, bx, by, zo, cx, cy, zi, ax, ay, zo, cx, cy, zi, dx, dy, zi);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geometry.computeVertexNormals();
  return geometry;
}

/** 操作部の本体（断面を幅方向へ押し出す） */
function deckGeometry(): ExtrudeGeometry {
  const bevel = 0.04;
  const shape = new Shape();
  // 断面は [z, y]。Shape の x を z として描き、あとで y 軸まわりに回して幅方向へ向ける
  shape.moveTo(0.2, SHELF_A[1]);
  shape.lineTo(SHELF_A[0], SHELF_A[1]);
  shape.lineTo(SHELF_B[0], SHELF_B[1]);
  shape.lineTo(FACE_B[0], FACE_B[1]);
  shape.lineTo(FACE_B[0] - 0.1, FACE_B[1] - 0.22);
  shape.lineTo(0.7, FACE_B[1] - 0.5);
  shape.lineTo(0.2, FACE_B[1] - 0.5);
  shape.closePath();
  const geometry = new ExtrudeGeometry(shape, {
    depth: 2 * BODY_HW - 2 * bevel,
    bevelEnabled: true,
    bevelSize: bevel,
    bevelThickness: bevel,
    bevelSegments: 3,
  });
  geometry.rotateY(-Math.PI / 2); // (x, y, z) → (-z, y, x): 断面の x が手前方向、押し出しが -x 方向
  geometry.translate(BODY_HW - bevel, 0, 0);
  return geometry;
}

/** 面の法線に y 軸を合わせた入れ物（ボタン類は y 軸を「面から生える向き」として作る） */
function onSurface(frame: SurfaceFrame, lift = 0): Group {
  const group = new Group();
  const n = new Vector3(...frame.normal);
  group.position.set(...frame.position).addScaledVector(n, lift);
  group.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), n);
  return group;
}

function labelTexture(text: string, w: number, h: number, color: string, font: string): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = color;
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, w / 2, h / 2 + 2);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

/**
 * 表面のむら。three は roughnessMap の G・bumpMap の R を読むので、灰色 1 枚で両方に使える。
 * 真っ平らで均一な面は映り込みが一様になり、CG に見える最大の要因になる。
 * - grain: シボ加工の樹脂（細かい粒）
 * - brushed: ヘアライン仕上げの金属（横に流れる筋）
 * - smudge: 光沢面の拭きむら（大きくゆるい濃淡）
 */
function surfaceTexture(kind: 'grain' | 'brushed' | 'smudge'): CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  // 再現性のある乱数（見た目がリロードごとに変わらないように）
  let seed = kind === 'grain' ? 11 : kind === 'brushed' ? 23 : 37;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  if (kind === 'smudge') {
    ctx.fillStyle = '#8a8a8a';
    ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 46; i++) {
      const x = random() * size;
      const y = random() * size;
      const r = 20 + random() * 70;
      const light = random() < 0.5;
      // 端をまたぐ分も描いて、繰り返しの継ぎ目を消す
      for (const [ox, oy] of [[0, 0], [size, 0], [-size, 0], [0, size], [0, -size]] as const) {
        const g = ctx.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
        g.addColorStop(0, light ? 'rgba(255,255,255,0.16)' : 'rgba(0,0,0,0.16)');
        g.addColorStop(1, 'rgba(128,128,128,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, size, size);
      }
    }
  } else {
    const image = ctx.createImageData(size, size);
    for (let y = 0; y < size; y++) {
      // ヘアラインは行ごとに基準の明るさを決め、横方向にはゆっくりしか変えない
      let streak = random();
      for (let x = 0; x < size; x++) {
        if (kind === 'brushed') streak = streak * 0.94 + random() * 0.06;
        const v = kind === 'grain' ? 96 + random() * 128 : 70 + streak * 150 + random() * 24;
        const i = (y * size + x) * 4;
        image.data[i] = v;
        image.data[i + 1] = v;
        image.data[i + 2] = v;
        image.data[i + 3] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);
  }
  const texture = new CanvasTexture(canvas);
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.anisotropy = 8;
  return texture;
}

/** 光のにじみ（発光部の周りに足す放射グラデーション） */
function haloTexture(): CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,0.9)');
  g.addColorStop(0.35, 'rgba(255,255,255,0.32)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return new CanvasTexture(canvas);
}

/** リールパネルの印刷（黒地に金の縁取り・中段マーカー・告知ランプの台座） */
function reelPanelTexture(): CanvasTexture {
  const w = 2 * FACE_HW;
  const h = REEL_PANEL_Y1 - REEL_PANEL_Y0;
  const scale = 220; // px / コマ
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext('2d')!;
  // キャンバス座標（上が 0）←→ 筐体座標
  const px = (x: number) => (x + FACE_HW) * scale;
  const py = (y: number) => (REEL_PANEL_Y1 - y) * scale;
  const base = ctx.createLinearGradient(0, 0, 0, canvas.height);
  base.addColorStop(0, '#2c2c33');
  base.addColorStop(0.5, '#222229');
  base.addColorStop(1, '#2a2a30');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  // 細かいヘアライン（横方向）。面の映り込みに方向感が出る
  ctx.globalAlpha = 0.05;
  for (let y = 0; y < canvas.height; y += 3) {
    ctx.fillStyle = y % 6 === 0 ? '#ffffff' : '#000000';
    ctx.fillRect(0, y, canvas.width, 1);
  }
  ctx.globalAlpha = 1;
  // 窓まわりの金の二重線
  const gold = ctx.createLinearGradient(0, py(2), 0, py(-2));
  gold.addColorStop(0, '#f4d98a');
  gold.addColorStop(0.5, '#b8862c');
  gold.addColorStop(1, '#e8c56a');
  ctx.strokeStyle = gold;
  for (const [pad, lw] of [[0.5, 5], [0.6, 2]] as const) {
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.roundRect(
      px(-WINDOW_HW - pad),
      py(WINDOW_HH + pad),
      (WINDOW_HW + pad) * 2 * scale,
      (WINDOW_HH + pad) * 2 * scale,
      0.22 * scale,
    );
    ctx.stroke();
  }
  // 中段（有効ライン）のマーカー
  ctx.fillStyle = '#e04a2a';
  for (const side of [-1, 1]) {
    const tip = px(side * (WINDOW_HW + WINDOW_FLARE + 0.06));
    const back = px(side * (WINDOW_HW + WINDOW_FLARE + 0.3));
    ctx.beginPath();
    ctx.moveTo(tip, py(0));
    ctx.lineTo(back, py(0.14));
    ctx.lineTo(back, py(-0.14));
    ctx.closePath();
    ctx.fill();
  }
  // 告知ランプの銘と、右側の有効ライン表示（1 ライン機の中段）
  ctx.fillStyle = gold;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `italic 800 ${Math.round(0.2 * scale)}px "Arial Narrow", Arial, sans-serif`;
  const sideX = WINDOW_HW + WINDOW_FLARE + (FACE_HW - WINDOW_HW - WINDOW_FLARE) / 2 + 0.02;
  ctx.fillText('CHANCE', px(-sideX), py(0.42));
  ctx.font = `700 ${Math.round(0.15 * scale)}px "Arial Narrow", Arial, sans-serif`;
  ctx.fillStyle = '#b9bcc6';
  ctx.fillText('LINE', px(sideX + 0.08), py(0.3));
  ctx.strokeStyle = '#e04a2a';
  ctx.lineWidth = 0.035 * scale;
  ctx.beginPath();
  ctx.roundRect(px(sideX - 0.2), py(0.14), 0.56 * scale, 0.28 * scale, 0.06 * scale);
  ctx.stroke();
  ctx.fillStyle = '#f0f0f4';
  ctx.font = `800 ${Math.round(0.2 * scale)}px "Arial Narrow", Arial, sans-serif`;
  ctx.fillText('1', px(sideX + 0.08), py(0));
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/** パネル絵が無いときの代わり（暗い放射グラデーション） */
function placeholderArt(): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 560;
  canvas.height = 266;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(280, 133, 20, 280, 133, 320);
  g.addColorStop(0, '#5a1f6a');
  g.addColorStop(0.6, '#1c1440');
  g.addColorStop(1, '#07060f');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 560, 266);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

// ---------------------------------------------------------------------------
// ビュー

export type ControlId = 'bet' | 'lever' | 'stop0' | 'stop1' | 'stop2';

export interface CabinetState {
  credit: number;
  win: number;
  /** 表示パネルの状態ランプ（cabinet-fx.statusLamps） */
  lamps: StatusLamps;
  /** 告知ランプ */
  notice: 'off' | 'on' | 'rainbow';
  /** BET ボタンが押せる（照光する） */
  betLit: boolean;
  /** レバーが有効（握り玉の根元のリングが光る） */
  leverLit: boolean;
  /** ストップボタンが押せる（照光する） */
  stopLit: readonly boolean[];
  /** 確定フラッシュの位相。null = フラッシュ中でない */
  flash: boolean | null;
}

export interface CabinetView {
  /** 図柄帯を差し替える（機種切り替え）。コマ数が変わればドラムの半径に合わせて筐体も置き直す */
  setStrips(strips: readonly (readonly string[])[]): void;
  setKoma(reel: number, koma: number): void;
  setReelLamps(reel: number, levels: LampLevels): void;
  setState(state: CabinetState): void;
  /** 押下の動き（ボタンの沈み込み・レバーの倒れ）を 1 回再生する */
  press(control: ControlId): void;
  dispose(): void;
}

export interface CabinetOptions {
  lookOf: (symbol: string) => SymbolLook;
  /** 上部パネルの絵の URL（無ければ無地） */
  panelImage: string | null;
  /** 立体のボタンが映る位置へ重ねる DOM 要素（host の中に absolute で置いてあること） */
  anchors: Partial<Record<ControlId, HTMLElement>>;
  /** 端末の devicePixelRatio の上限（既定 3） */
  maxPixelRatio?: number;
}

const BLINK_MS = 600;
const STOP_LIT = new Color(0x2f7dff);
const STOP_IDLE = new Color(0x190a0a);
const BET_LIT = new Color(0xff8a1e);
const NOTICE_ON = new Color(0xffc23a);
const TRIM_IDLE = new Color(0x3d6dff);
/** 柱の電飾の光量。上限（HIGHLIGHT_CEILING）を少し超える程度。大きく超えると縁の画素が太り、色も白へ寄る */
const TRIM_IDLE_LEVEL = 3;
const TRIM_FLASH = new Color(0xfff0c0);
const CROWN_IDLE = new Color(0xe0101a);

/**
 * host に canvas を足し、筐体を描くビューを作る。
 * WebGL が使えない環境では WebGLRenderer のコンストラクタが投げるので、呼び出し側で捕まえて代替表示にする。
 */
export function createCabinetView(host: HTMLElement, options: CabinetOptions): CabinetView {
  const canvas = document.createElement('canvas');
  canvas.className = 'cabinet-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  host.prepend(canvas);

  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  } catch (error) {
    canvas.remove();
    throw error;
  }
  renderer.setClearColor(0x000000, 0);
  // 彩度と色相を保つトーンマッピング（電飾やパネルの色が白へ寄らない）
  renderer.toneMapping = NeutralToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFSoftShadowMap;
  // 影が動くのはボタンとレバーが動くときだけ。リール回転中の毎フレーム更新は要らない
  renderer.shadowMap.autoUpdate = false;
  const maxPixelRatio = options.maxPixelRatio ?? 3;

  const scene = new Scene();
  const pmrem = new PMREMGenerator(renderer);
  const roomEnvironment = new RoomEnvironment();
  const environment = pmrem.fromScene(roomEnvironment, 0.04).texture;
  scene.environment = environment;
  scene.environmentIntensity = 0.5;
  // 環境の照明箱が打ち手の真後ろに来ないよう回す。真後ろにあると、手前へ傾いた操作部とガラスが
  // その箱を正面から映し、面全体が白く飽和する。箱を斜め後ろの左右へ逃がすと、映り込みは縁の光沢に留まる
  scene.environmentRotation.y = ENVIRONMENT_TURN;

  const camera = new PerspectiveCamera(cabinetFovDeg(), VIEW_W / VIEW_H, 4, 80);

  // 後段: 線形・高輝度のまま描き、にじみを足してから、最後にトーンマッピングと表示色への変換を掛ける
  const composerTarget = new WebGLRenderTarget(1, 1, { type: HalfFloatType, samples: 4 });
  const composer = new EffectComposer(renderer, composerTarget);
  composer.addPass(new RenderPass(scene, camera));
  const ceiling = new ShaderPass(CEILING_SHADER);
  composer.addPass(ceiling);
  const bloom = new UnrealBloomPass(new Vector2(1, 1), BLOOM_STRENGTH, BLOOM_RADIUS, BLOOM_THRESHOLD);
  bloom.materialHighPassFilter.fragmentShader = BLOOM_HIGH_PASS;
  bloom.materialHighPassFilter.needsUpdate = true;
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  const disposables: { dispose(): void }[] = [environment, pmrem];
  const track = <T extends { dispose(): void }>(item: T): T => {
    disposables.push(item);
    return item;
  };

  // --- 材質 ---------------------------------------------------------------
  const interior = track(new MeshBasicMaterial({ color: 0x040404 }));
  const chrome = track(new MeshStandardMaterial({ color: 0xe6e8ee, metalness: 1, roughness: 0.1 }));
  // 上を向いた面の縁取りは梨地のメッキ。鏡面だと天井の照明をそのまま映し、縁全体が発光して見える
  const satin = track(new MeshStandardMaterial({ color: 0xc9ccd4, metalness: 1, roughness: 0.42 }));
  const gold = track(new MeshStandardMaterial({ color: 0xd9ae55, metalness: 1, roughness: 0.2 }));
  const grain = track(surfaceTexture('grain'));
  const brushedMap = track(surfaceTexture('brushed'));
  const smudge = track(surfaceTexture('smudge'));
  brushedMap.repeat.set(1, 3);
  const brushed = track(
    new MeshStandardMaterial({
      color: 0xc4c8d2,
      metalness: 1,
      roughness: 0.5,
      roughnessMap: brushedMap,
      bumpMap: brushedMap,
      bumpScale: 0.6,
    }),
  );
  // 黒い樹脂や塗装でも反射率は 2〜4% ある（sRGB で 0x28〜0x38）。それより暗いと光を当てても面の形が出ない
  const blackGloss = track(
    new MeshPhysicalMaterial({
      color: 0x2a2a30,
      roughness: 0.4,
      roughnessMap: smudge,
      metalness: 0.1,
      clearcoat: 1,
      clearcoatRoughness: 0.16,
      clearcoatRoughnessMap: smudge,
    }),
  );
  // 操作部はシボ加工のつや消し樹脂（手が触れる場所は光沢にしない）。光沢だと主光源の反射が面全体に乗って板金に見える
  const deckGrain = track(surfaceTexture('grain'));
  deckGrain.repeat.set(10, 10);
  const deckMaterial = track(
    new MeshStandardMaterial({
      color: 0x34343a,
      roughness: 0.95,
      roughnessMap: deckGrain,
      bumpMap: deckGrain,
      bumpScale: 0.35,
      metalness: 0,
    }),
  );
  const screwMaterial = track(new MeshStandardMaterial({ color: 0x6f737c, metalness: 1, roughness: 0.35 }));
  const halo = track(haloTexture());
  /** 発光部のにじみ。面に寝かせた板に放射グラデーションを加算で重ねる */
  const makeHalo = (size: number, parent: Object3D): MeshBasicMaterial => {
    const material = track(
      new MeshBasicMaterial({
        map: halo,
        transparent: true,
        blending: AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
        opacity: 0,
      }),
    );
    const mesh = new Mesh(track(new PlaneGeometry(size, size)), material);
    mesh.renderOrder = 2;
    parent.add(mesh);
    haloMeshes.set(material, mesh);
    return material;
  };
  const haloMeshes = new Map<MeshBasicMaterial, Mesh>();
  /** 小さなビス（十字の溝つき）。面に置いた入れ物の y 軸方向へ頭を出す */
  const addScrew = (parent: Object3D, x: number, z: number, radius = 0.055) => {
    const head = new Mesh(track(new CylinderGeometry(radius, radius * 1.08, 0.03, 20)), screwMaterial);
    head.position.set(x, 0.015, z);
    head.castShadow = true;
    parent.add(head);
    for (const turn of [0.4, 0.4 + Math.PI / 2]) {
      const groove = new Mesh(track(new PlaneGeometry(radius * 1.3, radius * 0.22)), interior);
      groove.rotation.set(-Math.PI / 2, 0, turn);
      groove.position.set(x, 0.0305, z);
      parent.add(groove);
    }
  };
  const rubber = track(new MeshStandardMaterial({ color: 0x1e1e21, roughness: 0.85, metalness: 0 }));
  const recessMaterial = track(
    new MeshStandardMaterial({ color: 0x2c2c33, roughness: 0.6, metalness: 0.2, side: DoubleSide }),
  );
  /** ガラス: 環境の映り込みだけを上から足す（下の絵やリールは暗くしない） */
  const glass = track(
    new MeshStandardMaterial({
      color: 0x16181c,
      metalness: 1,
      roughness: 0.1,
      roughnessMap: smudge,
      transparent: true,
      blending: AdditiveBlending,
      depthWrite: false,
    }),
  );

  // --- 筐体 ---------------------------------------------------------------
  // shell の z = 0 がリール帯の正面。コマ数でドラムの半径が変わるので、shell ごと前後させる
  const shell = new Group();
  scene.add(shell);
  const add = (geometry: BufferGeometry, material: Material, parent: Object3D = shell): Mesh => {
    const mesh = new Mesh(track(geometry), material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  };

  // 本体（見えない裏側のすき間を塞ぐ）と左右の柱、上の飾り
  add(new RoundedBoxGeometry(2 * BODY_HW, 4.9, 1.6, 2, 0.08), blackGloss).position.set(0, -5.6, -0.55);
  for (const side of [-1, 1]) {
    const x = side * (FACE_HW + (BODY_HW - FACE_HW) / 2);
    add(new RoundedBoxGeometry(BODY_HW - FACE_HW, 12.9, 1.3, 3, 0.1), blackGloss).position.set(x, 0, PANEL_Z - 0.4);
  }
  const trimMaterial = track(
    new MeshStandardMaterial({ color: 0x0a0a12, roughness: 0.3, emissive: TRIM_IDLE, emissiveIntensity: TRIM_IDLE_LEVEL }),
  );
  for (const side of [-1, 1]) {
    const x = side * (FACE_HW + (BODY_HW - FACE_HW) / 2);
    const strip = add(new RoundedBoxGeometry(0.13, 8.6, 0.06, 2, 0.03), trimMaterial);
    strip.position.set(x, 1.6, PANEL_Z + 0.26);
    strip.castShadow = false;
  }
  add(new RoundedBoxGeometry(2 * BODY_HW, 0.62, 1.4, 3, 0.16), blackGloss).position.set(0, 6.08, PANEL_Z - 0.4);
  const crownMaterial = track(
    new MeshStandardMaterial({ color: 0x1a0508, roughness: 0.25, emissive: CROWN_IDLE, emissiveIntensity: 0.8 }),
  );
  const crownLens = add(new RoundedBoxGeometry(6.8, 0.24, 0.08, 2, 0.04), crownMaterial);
  crownLens.position.set(0, 6.08, PANEL_Z + 0.31);
  crownLens.castShadow = false;

  // 上部パネル: バックライト付きの絵 + 枠 + ガラス
  add(new RoundedBoxGeometry(2 * FACE_HW, ART_H + 0.3, 0.2, 2, 0.05), blackGloss).position.set(0, ART_Y, PANEL_Z - 0.12);
  // バックライトで光る絵は、照明計算もトーンマッピングも通さず元の色のまま出す
  const artMaterial = track(new MeshBasicMaterial({ color: 0xffffff, toneMapped: false }));
  const setArt = (texture: Texture) => {
    artMaterial.map = texture;
    artMaterial.needsUpdate = true;
  };
  setArt(track(placeholderArt()));
  if (options.panelImage) {
    new TextureLoader().load(options.panelImage, (texture) => {
      if (disposed) {
        texture.dispose();
        return;
      }
      texture.colorSpace = SRGBColorSpace;
      texture.anisotropy = 8;
      setArt(track(texture));
      requestRender();
    });
  }
  const art = add(new PlaneGeometry(ART_W, ART_H), artMaterial);
  art.position.set(0, ART_Y, PANEL_Z);
  art.castShadow = false;
  add(frameRing(ART_W, ART_H, 0.1, 0.12, 0.06), gold).position.set(0, ART_Y, PANEL_Z);
  const artGlass = add(new PlaneGeometry(ART_W, ART_H), glass);
  artGlass.position.set(0, ART_Y, PANEL_Z + 0.03);
  artGlass.castShadow = false;
  artGlass.receiveShadow = false;

  // リールパネル（窓あきの化粧板）
  {
    const shape = new Shape();
    roundedRect(shape, -FACE_HW, REEL_PANEL_Y0, 2 * FACE_HW, REEL_PANEL_Y1 - REEL_PANEL_Y0, 0.06);
    const hole = new Path();
    roundedRect(
      hole,
      -WINDOW_HW - WINDOW_FLARE,
      -WINDOW_HH - WINDOW_FLARE,
      2 * (WINDOW_HW + WINDOW_FLARE),
      2 * (WINDOW_HH + WINDOW_FLARE),
      0.08,
    );
    shape.holes.push(hole);
    const geometry = new ExtrudeGeometry(shape, { depth: 0.14, bevelEnabled: false, curveSegments: 8 });
    projectUv(geometry, -FACE_HW, REEL_PANEL_Y0, 2 * FACE_HW, REEL_PANEL_Y1 - REEL_PANEL_Y0);
    const material = track(
      new MeshPhysicalMaterial({
        map: track(reelPanelTexture()),
        roughness: 0.3,
        metalness: 0.15,
        clearcoat: 1,
        clearcoatRoughness: 0.06,
      }),
    );
    add(geometry, material).position.z = PANEL_Z - 0.14;
  }
  add(windowRecess(), recessMaterial);
  add(
    frameRing(2 * (WINDOW_HW + WINDOW_FLARE), 2 * (WINDOW_HH + WINDOW_FLARE), 0.09, 0.1, 0.08),
    chrome,
  ).position.z = PANEL_Z;
  const reelBack = add(new PlaneGeometry(2 * WINDOW_HW + 0.6, 2 * WINDOW_HH + 0.6), interior);
  reelBack.position.z = -0.55;
  reelBack.castShadow = false;
  reelBack.receiveShadow = false;
  const windowGlass = add(
    new PlaneGeometry(2 * (WINDOW_HW + WINDOW_FLARE), 2 * (WINDOW_HH + WINDOW_FLARE)),
    glass,
  );
  windowGlass.position.z = PANEL_Z - 0.03;
  windowGlass.castShadow = false;
  windowGlass.receiveShadow = false;

  // 告知ランプ（窓の左）
  let noticeHalo: MeshBasicMaterial | null = null;
  const noticeMaterial = track(
    new MeshPhysicalMaterial({
      color: 0x3a2a12,
      roughness: 0.18,
      clearcoat: 1,
      clearcoatRoughness: 0.05,
      emissive: NOTICE_ON,
      emissiveIntensity: 0,
    }),
  );
  {
    const x = -(WINDOW_HW + WINDOW_FLARE + (FACE_HW - WINDOW_HW - WINDOW_FLARE) / 2) - 0.02;
    const lens = add(new SphereGeometry(0.34, 40, 24), noticeMaterial);
    lens.scale.z = 0.4;
    lens.position.set(x, 0.95, PANEL_Z);
    const ring = add(new TorusGeometry(0.37, 0.05, 16, 48), chrome);
    ring.position.set(x, 0.95, PANEL_Z + 0.01);
    noticeHalo = makeHalo(2.2, shell);
    haloMeshes.get(noticeHalo)!.position.set(x, 0.95, PANEL_Z + 0.16);
  }
  // 化粧板を留めるビス（四隅）
  {
    const face = new Group();
    face.rotation.x = Math.PI / 2; // 入れ物の y 軸を手前（+z）へ向ける
    face.position.z = PANEL_Z;
    shell.add(face);
    for (const sx of [-1, 1]) {
      for (const y of [REEL_PANEL_Y1 - 0.16, REEL_PANEL_Y0 + 0.16]) addScrew(face, sx * (FACE_HW - 0.16), -y);
    }
  }
  // リールのバックライトが窓の面取りと枠へ漏れる光
  const windowGlow = new PointLight(0xfff0d8, 2.2, 3.2, 1.6);
  windowGlow.position.set(0, 0, 0.75);
  shell.add(windowGlow);

  // 表示器（状態ランプ + CREDIT / WIN の 7 セグ）
  const displayCanvas = document.createElement('canvas');
  displayCanvas.width = DISPLAY_PX_W;
  displayCanvas.height = DISPLAY_PX_H;
  const displayCtx = displayCanvas.getContext('2d')!;
  const displayTexture = track(new CanvasTexture(displayCanvas));
  displayTexture.colorSpace = SRGBColorSpace;
  displayTexture.anisotropy = 8;
  const displayMaterial = track(new MeshBasicMaterial({ map: displayTexture, toneMapped: false }));
  const display = add(new PlaneGeometry(DISPLAY_W, DISPLAY_H), displayMaterial);
  display.position.set(0, DISPLAY_Y, PANEL_Z + 0.004);
  display.castShadow = false;
  add(frameRing(DISPLAY_W, DISPLAY_H, 0.05, 0.05, 0.05), chrome).position.set(0, DISPLAY_Y, PANEL_Z);

  // 下パネル（見えるのは上端だけ）
  const lowerMaterial = track(
    new MeshPhysicalMaterial({ color: 0x3a0a12, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.1 }),
  );
  add(new RoundedBoxGeometry(2 * FACE_HW, 2.6, 0.2, 2, 0.05), lowerMaterial).position.set(0, -6.85, 0.6);
  add(new RoundedBoxGeometry(2 * FACE_HW + 0.1, 0.1, 0.12, 2, 0.04), gold).position.set(0, -5.56, 0.72);

  // --- 操作部 -------------------------------------------------------------
  add(deckGeometry(), deckMaterial);
  // ストップボタンの化粧板（ヘアライン仕上げ・クロムの縁・四隅にビス）
  const PLATE_W = 4.5;
  const PLATE_D = 0.92;
  {
    const plate = onSurface(deckSurface(SHELF_B, FACE_B, 0.52, 0), 0.004);
    shell.add(plate);
    add(new RoundedBoxGeometry(PLATE_W, 0.03, PLATE_D, 2, 0.014), brushed, plate).position.y = 0.015;
    const rim = add(frameRing(PLATE_W - 0.02, PLATE_D - 0.02, 0.045, 0.05, 0.05), satin, plate);
    rim.rotation.x = -Math.PI / 2;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) addScrew(plate, sx * (PLATE_W / 2 - 0.14), sz * (PLATE_D / 2 - 0.14), 0.04);
    }
  }

  interface Pressable {
    /** 押すと沈む部分 */
    cap: Object3D;
    restY: number;
    travel: number;
  }
  const pressables: Partial<Record<ControlId, Pressable>> = {};
  /** DOM を重ねるための目印（中心になる Object3D と、画面上の半幅・半高に当たるワールド長） */
  const anchorTargets: Partial<Record<ControlId, { object: Object3D; halfW: number; halfH: number }>> = {};

  // ストップボタン 3 個: クロムの台座 → 照光リング → 天面がわずかに凹んだ乳白のキャップ
  const stopMaterials: MeshPhysicalMaterial[] = [];
  const stopRingMaterials: MeshStandardMaterial[] = [];
  const stopHalos: MeshBasicMaterial[] = [];
  const stopBezelProfile = [
    new Vector2(0.45, 0),
    new Vector2(0.45, 0.04),
    new Vector2(0.43, 0.085),
    new Vector2(0.39, 0.115),
    new Vector2(0.35, 0.12),
    new Vector2(0.335, 0.09),
    new Vector2(0.335, 0),
  ];
  const stopCapProfile = [
    new Vector2(0.29, 0),
    new Vector2(0.29, 0.15),
    new Vector2(0.278, 0.185),
    new Vector2(0.25, 0.202),
    new Vector2(0.2, 0.2),
    new Vector2(0.1, 0.186),
    new Vector2(0, 0.18),
  ];
  for (let reel = 0; reel < REEL_COUNT; reel++) {
    const button = onSurface(deckSurface(SHELF_B, FACE_B, 0.52, reelX(reel) * 0.82), 0.034);
    shell.add(button);
    add(new LatheGeometry(stopBezelProfile, 56), chrome, button);
    const ringMaterial = track(
      new MeshStandardMaterial({ color: 0x0c0c10, roughness: 0.4, emissive: STOP_LIT, emissiveIntensity: 0 }),
    );
    stopRingMaterials.push(ringMaterial);
    const ring = add(new CylinderGeometry(0.33, 0.33, 0.1, 48, 1, true), ringMaterial, button);
    ring.position.y = 0.05;
    ring.castShadow = false;
    const material = track(
      new MeshPhysicalMaterial({
        color: 0xb4bcc8,
        roughness: 0.2,
        clearcoat: 1,
        clearcoatRoughness: 0.04,
        emissive: STOP_IDLE,
        emissiveIntensity: 1,
        side: DoubleSide,
      }),
    );
    stopMaterials.push(material);
    const cap = add(new LatheGeometry(stopCapProfile, 56), material, button);
    cap.position.y = 0.07;
    const stopHalo = makeHalo(1.5, button);
    haloMeshes.get(stopHalo)!.rotation.x = -Math.PI / 2;
    haloMeshes.get(stopHalo)!.position.y = 0.3;
    stopHalo.color.copy(STOP_LIT);
    stopHalos.push(stopHalo);
    const id = `stop${reel}` as ControlId;
    pressables[id] = { cap, restY: 0.07, travel: 0.07 };
    anchorTargets[id] = { object: cap, halfW: 0.46, halfH: 0.46 };
  }

  // レバー（左）。握り玉が手前上へ伸び、叩くと下へ倒れて戻る
  const leverRingMaterial = track(
    new MeshStandardMaterial({ color: 0x1a0d04, roughness: 0.3, emissive: BET_LIT, emissiveIntensity: 0 }),
  );
  const leverPivot = new Group();
  const LEVER_REST = -0.62;
  {
    const lever = onSurface(deckSurface(SHELF_B, FACE_B, 0.5, -3.25), 0.004);
    shell.add(lever);
    // 台座（すり鉢状のクロム）と、軸の根元を覆う蛇腹のゴム
    const baseProfile = [
      new Vector2(0.4, 0),
      new Vector2(0.4, 0.03),
      new Vector2(0.36, 0.075),
      new Vector2(0.27, 0.1),
      new Vector2(0.23, 0.085),
      new Vector2(0.21, 0.03),
    ];
    add(new LatheGeometry(baseProfile, 56), chrome, lever);
    const ring = add(new TorusGeometry(0.31, 0.022, 12, 56), leverRingMaterial, lever);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.092;
    ring.castShadow = false;
    const bootProfile = [
      new Vector2(0.21, 0.02),
      new Vector2(0.2, 0.07),
      new Vector2(0.16, 0.09),
      new Vector2(0.17, 0.12),
      new Vector2(0.12, 0.14),
      new Vector2(0.13, 0.17),
      new Vector2(0.075, 0.19),
    ];
    const bootMaterial = track(new MeshStandardMaterial({ color: 0x1e1e21, roughness: 0.8, side: DoubleSide }));
    add(new LatheGeometry(bootProfile, 40), bootMaterial, lever);
    leverPivot.position.y = 0.08;
    leverPivot.rotation.x = LEVER_REST;
    lever.add(leverPivot);
    add(new CylinderGeometry(0.045, 0.06, 0.86, 28), chrome, leverPivot).position.y = 0.45;
    add(new CylinderGeometry(0.09, 0.075, 0.08, 28), chrome, leverPivot).position.y = 0.84;
    const knobMaterial = track(
      new MeshPhysicalMaterial({ color: 0x202024, roughness: 0.18, clearcoat: 1, clearcoatRoughness: 0.03 }),
    );
    const knob = add(new SphereGeometry(0.25, 48, 32), knobMaterial, leverPivot);
    knob.position.y = 1.04;
    anchorTargets.lever = { object: knob, halfW: 0.42, halfH: 0.52 };
    // 銘板
    const tag = new Mesh(
      track(new PlaneGeometry(0.56, 0.16)),
      track(
        new MeshBasicMaterial({
          map: track(labelTexture('START', 256, 72, '#c9ccd4', '800 50px "Arial Narrow", Arial, sans-serif')),
          transparent: true,
          depthWrite: false,
        }),
      ),
    );
    tag.rotation.x = -Math.PI / 2;
    tag.position.set(0, 0.006, 0.5);
    lever.add(tag);
  }

  // BET ボタン（棚の左）と投入口（棚の右）
  const betMaterial = track(
    new MeshPhysicalMaterial({
      // 橙の半透明キャップ。地色が白に近いと、点灯時に拡散光が発光色を上回って桃色に飛ぶ
      color: 0xc88a50,
      roughness: 0.25,
      clearcoat: 1,
      clearcoatRoughness: 0.06,
      emissive: BET_LIT,
      emissiveIntensity: 0,
    }),
  );
  let betHalo: MeshBasicMaterial;
  {
    const bet = onSurface(deckSurface(SHELF_A, SHELF_B, 0.55, -2.75), 0.004);
    shell.add(bet);
    add(new RoundedBoxGeometry(1.3, 0.1, 0.78, 3, 0.045), chrome, bet).position.y = 0.05;
    const cap = add(new RoundedBoxGeometry(1.08, 0.2, 0.56, 4, 0.08), betMaterial, bet);
    cap.position.y = 0.15;
    const labelMaterial = track(
      new MeshBasicMaterial({
        map: track(labelTexture('MAX BET', 512, 160, '#1a0d02', '900 92px "Arial Narrow", Arial, sans-serif')),
        transparent: true,
        depthWrite: false,
      }),
    );
    const label = add(new PlaneGeometry(0.86, 0.27), labelMaterial, cap);
    label.rotation.x = -Math.PI / 2;
    label.position.y = 0.101;
    label.castShadow = false;
    label.receiveShadow = false;
    betHalo = makeHalo(2.0, bet);
    haloMeshes.get(betHalo)!.rotation.x = -Math.PI / 2;
    haloMeshes.get(betHalo)!.position.y = 0.3;
    betHalo.color.copy(BET_LIT);
    pressables.bet = { cap, restY: 0.15, travel: 0.06 };
    anchorTargets.bet = { object: cap, halfW: 0.66, halfH: 0.32 };

    const slot = onSurface(deckSurface(SHELF_A, SHELF_B, 0.55, 2.85), 0.004);
    shell.add(slot);
    add(new RoundedBoxGeometry(1.56, 0.07, 0.8, 3, 0.03), brushed, slot).position.y = 0.035;
    add(new RoundedBoxGeometry(0.96, 0.06, 0.2, 3, 0.025), chrome, slot).position.set(-0.14, 0.09, -0.06);
    const slit = add(new RoundedBoxGeometry(0.82, 0.012, 0.06, 1, 0.005), interior, slot);
    slit.position.set(-0.14, 0.122, -0.06);
    slit.castShadow = false;
    add(new CylinderGeometry(0.11, 0.125, 0.1, 32), chrome, slot).position.set(0.56, 0.11, -0.04);
    for (const sx of [-1, 1]) addScrew(slot.children[0]!, sx * 0.68, 0.3, 0.035);
    const medal = new Mesh(
      track(new PlaneGeometry(0.9, 0.13)),
      track(
        new MeshBasicMaterial({
          map: track(labelTexture('INSERT MEDAL', 512, 74, '#1b1d22', '800 52px "Arial Narrow", Arial, sans-serif')),
          transparent: true,
          depthWrite: false,
        }),
      ),
    );
    medal.rotation.x = -Math.PI / 2;
    medal.position.set(-0.14, 0.072, 0.22);
    slot.add(medal);
  }

  // --- リール --------------------------------------------------------------
  const drums: ReelDrum[] = [];
  for (let reel = 0; reel < REEL_COUNT; reel++) {
    const drum = createReelDrum({ lookOf: options.lookOf, width: REEL_WIDTH, onChange: () => requestRender() });
    drum.object.position.set(reelX(reel), -reelSightDrop(), 0);
    scene.add(drum.object);
    drums.push(drum);
  }

  // --- 光 -----------------------------------------------------------------
  // 拡散光の大半は環境（RoomEnvironment）から来る。主光源は面の向きの差と影を付ける分だけ
  scene.add(new HemisphereLight(0xffffff, 0x1c1c26, 0.35));
  const key = new DirectionalLight(0xfff2e0, 1.5);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.left = -6;
  key.shadow.camera.right = 6;
  key.shadow.camera.top = 9;
  key.shadow.camera.bottom = -9;
  key.shadow.camera.near = 1;
  key.shadow.camera.far = 60;
  key.shadow.bias = -0.0006;
  key.shadow.normalBias = 0.02;
  key.shadow.radius = 5;
  scene.add(key);
  scene.add(key.target);

  // --- 状態 ---------------------------------------------------------------
  let disposed = false;
  let width = 0;
  let height = 0;
  let frames = 0;
  let state: CabinetState = {
    credit: 0,
    win: 0,
    lamps: { insert: false, betCount: 0, replay: false, start: false, wait: false },
    notice: 'off',
    betLit: false,
    leverLit: false,
    stopLit: [false, false, false],
    flash: null,
  };
  let lastDisplayKey = '';
  let rafId = 0;
  let blinkTimer = 0;
  /** 再生中の動き。true を返したら終了 */
  const animations = new Map<string, (now: number) => boolean>();

  const blinkOnAt = (now: number) => Math.floor(now / BLINK_MS) % 2 === 0;

  const applyLayout = () => {
    const apothem = frames > 0 ? drumApothem(frames) : 3;
    shell.position.z = apothem;
    const targetZ = apothem + PANEL_Z;
    camera.position.set(0, VIEW_CENTER_Y + CAMERA_RISE, targetZ + CAMERA_DISTANCE);
    camera.lookAt(0, VIEW_CENTER_Y, targetZ);
    key.position.set(-5, 13, targetZ + 15);
    key.target.position.set(0, -3, targetZ);
    key.target.updateMatrixWorld();
    scene.updateMatrixWorld(true);
    renderer.shadowMap.needsUpdate = true;
  };

  /** 立体のボタンが画面に映る位置へ、透明な DOM ボタンを重ねる */
  const placeAnchors = () => {
    if (width === 0 || height === 0) return;
    camera.updateMatrixWorld();
    const center = new Vector3();
    const edge = new Vector3();
    for (const id of Object.keys(anchorTargets) as ControlId[]) {
      const element = options.anchors[id];
      const target = anchorTargets[id];
      if (!element || !target) continue;
      target.object.getWorldPosition(center);
      edge.copy(center);
      edge.x += 1;
      center.project(camera);
      edge.project(camera);
      const cx = ((center.x + 1) / 2) * width;
      const cy = ((1 - center.y) / 2) * height;
      // その奥行きでの 1 コマあたりの画面 px
      const pxPerKoma = Math.abs(edge.x - center.x) * 0.5 * width;
      const hw = target.halfW * pxPerKoma;
      const hh = target.halfH * pxPerKoma;
      element.style.left = `${cx - hw}px`;
      element.style.top = `${cy - hh}px`;
      element.style.width = `${hw * 2}px`;
      element.style.height = `${hh * 2}px`;
    }
  };

  const applySize = () => {
    // 描画バッファが大きくなりすぎないよう、長辺 4096px を上限に倍率を落とす
    // 等倍（devicePixelRatio 1）の画面では 1.5 倍で描いて縮める。細い映り込みや印刷の線がちらつかない
    const ratio = Math.min(Math.max(window.devicePixelRatio || 1, 1.5), maxPixelRatio, 4096 / Math.max(width, height));
    renderer.setPixelRatio(ratio);
    renderer.setSize(width, height, false);
    composer.setPixelRatio(ratio);
    composer.setSize(width, height);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    placeAnchors();
  };

  const applyState = (now: number) => {
    // 表示器は内容が変わったときだけ描き直す
    const content: DisplayContent = { credit: state.credit, win: state.win, lamps: state.lamps, blinkOn: blinkOnAt(now) };
    const nextKey = displayKey(content);
    if (nextKey !== lastDisplayKey) {
      lastDisplayKey = nextKey;
      drawDisplay(displayCtx, content);
      displayTexture.needsUpdate = true;
    }
    stopMaterials.forEach((material, reel) => {
      const lit = state.stopLit[reel] === true;
      material.emissive.copy(lit ? STOP_LIT : STOP_IDLE);
      material.emissiveIntensity = lit ? 1.7 : 1;
      stopRingMaterials[reel]!.emissiveIntensity = lit ? 3 : 0;
      stopHalos[reel]!.opacity = lit ? 0.5 : 0;
    });
    const betLevel = state.betLit ? (blinkOnAt(now) ? 1.9 : 0.9) : 0.06;
    betMaterial.emissiveIntensity = betLevel;
    betHalo.opacity = state.betLit ? betLevel * 0.22 : 0;
    leverRingMaterial.emissiveIntensity = state.leverLit ? 2.2 : 0;
    // 告知ランプ: 点灯はゆっくり脈打ち、虹は色相を回す
    if (noticeHalo) {
      noticeHalo.opacity = state.notice === 'off' ? 0 : 0.55 + 0.2 * Math.sin(now / 190);
      noticeHalo.color.copy(noticeMaterial.emissive);
    }
    if (state.notice === 'off') {
      noticeMaterial.emissiveIntensity = 0;
    } else {
      noticeMaterial.emissiveIntensity = 2.6 + 0.9 * Math.sin(now / 190);
      if (state.notice === 'rainbow') noticeMaterial.emissive.setHSL((now / 1400) % 1, 1, 0.55);
      else noticeMaterial.emissive.copy(NOTICE_ON);
    }
    // 筐体の電飾: 確定フラッシュ中は白く明滅、ふだんは控えめに灯る
    if (state.flash === null) {
      trimMaterial.emissive.copy(TRIM_IDLE);
      trimMaterial.emissiveIntensity = TRIM_IDLE_LEVEL;
      crownMaterial.emissive.copy(CROWN_IDLE);
      crownMaterial.emissiveIntensity = 0.8;
    } else {
      const level = state.flash ? 4.5 : 0.05;
      trimMaterial.emissive.copy(TRIM_FLASH);
      trimMaterial.emissiveIntensity = level;
      crownMaterial.emissive.copy(TRIM_FLASH);
      crownMaterial.emissiveIntensity = level;
    }
  };

  const frame = (now: number) => {
    rafId = 0;
    if (disposed || width === 0 || height === 0) return;
    for (const [id, step] of animations) {
      if (step(now)) animations.delete(id);
    }
    applyState(now);
    composer.render();
    // 連続して動くもの（押下の動き・告知ランプ）がある間だけ回し続ける
    if (animations.size > 0 || state.notice !== 'off') requestRender();
    else if (state.lamps.insert || state.lamps.start || state.betLit) {
      // 点滅だけなら、位相が変わる時刻に 1 回起こせば足りる
      window.clearTimeout(blinkTimer);
      blinkTimer = window.setTimeout(requestRender, BLINK_MS - (now % BLINK_MS) + 1);
    }
  };

  function requestRender() {
    if (disposed || rafId !== 0) return;
    rafId = window.requestAnimationFrame(frame);
  }

  const resizeObserver = new ResizeObserver((entries) => {
    const rect = entries[0]?.contentRect;
    if (!rect) return;
    width = rect.width;
    height = rect.height;
    if (width === 0 || height === 0) return;
    applySize();
    requestRender();
  });
  resizeObserver.observe(host);
  // ブラウザの拡大縮小は要素の寸法を変えずに devicePixelRatio だけ変えることがある
  const onWindowResize = () => {
    if (width === 0 || height === 0) return;
    applySize();
    requestRender();
  };
  window.addEventListener('resize', onWindowResize);

  const onContextLost = (event: Event) => event.preventDefault();
  const onContextRestored = () => {
    renderer.shadowMap.needsUpdate = true;
    requestRender();
  };
  canvas.addEventListener('webglcontextlost', onContextLost);
  canvas.addEventListener('webglcontextrestored', onContextRestored);

  applyLayout();

  return {
    setStrips(strips) {
      if (disposed) return;
      const nextFrames = strips[0]?.length ?? 0;
      drums.forEach((drum, reel) => {
        const strip = strips[reel];
        if (strip) drum.setStrip(strip);
      });
      if (nextFrames !== frames) {
        frames = nextFrames;
        applyLayout();
        placeAnchors();
      }
      requestRender();
    },
    setKoma(reel, koma) {
      drums[reel]?.setKoma(koma);
    },
    setReelLamps(reel, levels) {
      drums[reel]?.setLamps(levels ?? LAMPS_ALL_ON);
    },
    setState(next) {
      state = next;
      requestRender();
    },
    press(control) {
      if (disposed) return;
      const start = performance.now();
      if (control === 'lever') {
        const duration = 420;
        animations.set(control, (now) => {
          const t = Math.min(1, (now - start) / duration);
          // 叩き下ろして（速い）、ばねで戻る（少し行き過ぎて止まる）
          const down = t < 0.22 ? Math.sin((t / 0.22) * (Math.PI / 2)) : Math.exp(-(t - 0.22) * 7) * Math.cos((t - 0.22) * 11);
          leverPivot.rotation.x = LEVER_REST + 0.85 * down * (t < 1 ? 1 : 0);
          renderer.shadowMap.needsUpdate = true;
          return t >= 1;
        });
      } else {
        const target = pressables[control];
        if (!target) return;
        const duration = 150;
        animations.set(control, (now) => {
          const t = Math.min(1, (now - start) / duration);
          target.cap.position.y = target.restY - target.travel * Math.sin(Math.PI * t);
          renderer.shadowMap.needsUpdate = true;
          return t >= 1;
        });
      }
      requestRender();
    },
    dispose() {
      disposed = true;
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(blinkTimer);
      resizeObserver.disconnect();
      window.removeEventListener('resize', onWindowResize);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      canvas.removeEventListener('webglcontextrestored', onContextRestored);
      for (const drum of drums) drum.dispose();
      for (const item of disposables) item.dispose();
      roomEnvironment.dispose();
      bloom.dispose();
      ceiling.dispose();
      composer.dispose();
      composerTarget.dispose();
      // StrictMode の二重マウントや機種切替で context を使い切らないよう明示的に手放す
      renderer.forceContextLoss();
      renderer.dispose();
      canvas.remove();
    },
  };
}
