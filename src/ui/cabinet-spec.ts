/**
 * パチスロ実機 A タイプ筐体の単一ソース寸法仕様（475 × 810 × 380 mm）。
 * Python Code-CAD 生成スクリプトと Three.js 描画が同じ tools/cad/cabinet-spec.json を読む。
 *
 * 単位変換:
 * - 長さのワールド単位は 1 コマの高さ（reel-gl.ts と同じ）。
 * - 1 コマ = 47.5 mm（筐体外幅 475 mm = 10.000 koma）。
 * - 原点（shell ローカル）: X=0 中央、Y=0 リール窓中段中心、Z=0 リール帯正面（+Z 手前）。
 */
import specJson from '../../tools/cad/cabinet-spec.json';

export interface CabinetZoneSpec {
  readonly id: string;
  readonly yTop: number;
  readonly yBot: number;
  readonly height: number;
}

export interface CabinetSpec {
  readonly meta: {
    readonly name: string;
    readonly version: string;
    readonly standard: string;
    readonly mmPerKoma: number;
    readonly units: string;
    readonly coordinateSystem: string;
  };
  readonly outer: {
    readonly width: number;
    readonly height: number;
    readonly depth: number;
    readonly topY: number;
    readonly bottomY: number;
    readonly wallThickness: number;
    readonly frontZ: number;
    readonly backZ: number;
    readonly cavityWidth: number;
    readonly cavityHeight: number;
  };
  readonly door: {
    readonly width: number;
    readonly height: number;
    readonly topY: number;
    readonly bottomY: number;
    readonly shadowGap: number;
    readonly frontZ: number;
    readonly chassisBackZ: number;
    readonly pillarWidth: number;
    readonly pillarInnerX: number;
    readonly pillarOuterX: number;
    readonly sidePrismCenterX: number;
    readonly sidePrismWidth: number;
    readonly sidePrismYTop: number;
    readonly sidePrismYBot: number;
    readonly hingeYs: readonly number[];
  };
  readonly reels: {
    readonly count: number;
    readonly widthKoma: number;
    readonly widthMm: number;
    readonly gapKoma: number;
    readonly gapMm: number;
    readonly totalSpanMm: number;
    readonly windowInnerHW: number;
    readonly windowInnerHH: number;
    readonly windowInnerZ: number;
    readonly windowOuterHW: number;
    readonly windowOuterHH: number;
    readonly windowOuterZ: number;
    readonly dividerX: number;
    readonly dividerWidth: number;
    readonly dividerZFront: number;
    readonly dividerZBack: number;
  };
  readonly zones: readonly CabinetZoneSpec[];
  readonly topCanopy: {
    readonly yTop: number;
    readonly yBot: number;
    readonly centerY: number;
    readonly frontZ: number;
    readonly speakerCenterX: number;
    readonly speakerWidth: number;
    readonly speakerHeight: number;
    readonly speakerY: number;
    readonly centerPrismWidth: number;
    readonly centerPrismHeight: number;
    readonly centerPrismSegments: number;
    readonly cornerPrismCenterX: number;
    readonly cornerPrismWidth: number;
    readonly cornerPrismHeight: number;
  };
  readonly upperPanel: {
    readonly centerY: number;
    readonly artWidth: number;
    readonly artHeight: number;
    readonly artAspect: number;
    readonly frontZ: number;
    readonly glassZ: number;
  };
  readonly dotLcdBay: {
    readonly yTop: number;
    readonly yBot: number;
    readonly centerY: number;
    readonly lcdWidth: number;
    readonly lcdHeight: number;
    readonly logicalWidth: number;
    readonly logicalHeight: number;
    readonly screenZ: number;
    readonly hoodFrontZ: number;
    readonly glassZ: number;
    readonly sideLensCenterX: number;
    readonly sideLensWidth: number;
    readonly sideLensHeight: number;
  };
  readonly reelZone: {
    readonly yTop: number;
    readonly yBot: number;
    readonly faceHalfWidth: number;
    readonly frontZ: number;
    readonly glassZ: number;
    readonly bezelThickness: number;
    readonly paylineX: number;
    readonly paylineYs: readonly number[];
    readonly paylineLineIndices: readonly number[];
    readonly noticeWindow: {
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly frontZ: number;
    };
  };
  readonly displayVisor: {
    readonly centerY: number;
    readonly width: number;
    readonly height: number;
    readonly frontZ: number;
  };
  readonly controlDeck: {
    readonly yTop: number;
    readonly yBot: number;
    readonly maxZ: number;
    readonly shelfA: readonly [number, number];
    readonly shelfB: readonly [number, number];
    readonly faceB: readonly [number, number];
    readonly chinBottom: readonly [number, number];
    readonly chinBack: readonly [number, number];
    readonly stopPlate: { readonly s: number; readonly width: number; readonly depth: number };
    readonly stopButtons: {
      readonly s: number;
      readonly xs: readonly number[];
      readonly outerDiameter: number;
      readonly capDiameter: number;
    };
    readonly lever: {
      readonly s: number;
      readonly x: number;
      readonly baseDiameter: number;
      readonly knobDiameter: number;
    };
    readonly doorKey: { readonly s: number; readonly x: number; readonly outerDiameter: number };
    readonly maxBet: { readonly s: number; readonly x: number; readonly width: number; readonly depth: number };
    readonly oneBet: { readonly s: number; readonly x: number; readonly width: number; readonly depth: number };
    readonly payoutBtn: { readonly s: number; readonly x: number; readonly diameter: number };
    readonly coinSlot: {
      readonly s: number;
      readonly x: number;
      readonly width: number;
      readonly depth: number;
      readonly slitHeight: number;
      readonly slitWidth: number;
    };
    readonly coinReturn: { readonly s: number; readonly x: number; readonly width: number; readonly depth: number };
  };
  readonly lowerPanel: {
    readonly yTop: number;
    readonly yBot: number;
    readonly centerY: number;
    readonly width: number;
    readonly height: number;
    readonly frontZ: number;
    readonly glassZ: number;
  };
  readonly lowerTray: {
    readonly yTop: number;
    readonly yBot: number;
    readonly centerY: number;
    readonly outerWidth: number;
    readonly innerWidth: number;
    readonly backZ: number;
    readonly maxZ: number;
    readonly innerFrontZ: number;
    readonly floorOuterY: number;
    readonly floorInnerY: number;
    readonly frontRimTopY: number;
    readonly payoutChute: {
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly recessBackZ: number;
    };
    readonly drainLever: { readonly x: number; readonly y: number; readonly z: number };
    readonly speakerCenterX: number;
    readonly speakerY: number;
    readonly speakerWidth: number;
    readonly speakerHeight: number;
    readonly ashtray: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
    readonly specPlate: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
    readonly medal: { readonly diameter: number; readonly thickness: number; readonly count: number };
  };
  readonly camera: {
    readonly viewW: number;
    readonly viewH: number;
    readonly playH: number;
    readonly viewCenterY: number;
    readonly distance: number;
    readonly rise: number;
    readonly playZoomDistance: number;
    readonly playZoomRise: number;
    readonly playZoomCenterY: number;
    readonly focusWidthMm: number;
    readonly focusMobileWidthMm: number;
    readonly focusHeightMm: number;
    readonly focusCenterYMm: number;
    readonly focusRise: number;
  };
}

export const CABINET_SPEC: CabinetSpec = specJson as unknown as CabinetSpec;

/** 1 コマの高さ [mm]。475 mm 筐体幅 = ちょうど 10.000 コマ */
export const MM_PER_KOMA = CABINET_SPEC.meta.mmPerKoma;

/** mm → koma（ワールド座標）変換 */
export function mm(valueMm: number): number {
  return valueMm / MM_PER_KOMA;
}

/** リール帯の幅（従来の .reel と同じ 19:12） */
export const REEL_WIDTH = 19 / 12;
/** リール同士のすき間 */
export const REEL_GAP = CABINET_SPEC.reels.gapKoma;
export const REEL_COUNT = CABINET_SPEC.reels.count;

/** カメラに収める範囲（リールパネル面での幅・高さ）。canvas の縦横比もこれに合わせる */
export const VIEW_W = CABINET_SPEC.camera.viewW;
export const VIEW_H = CABINET_SPEC.camera.viewH;
/** 遊ぶのに必要な高さ（操作部〜リール窓上枠付近） */
export const PLAY_H = CABINET_SPEC.camera.playH;
/** 収める範囲の中心の高さ（+338mm と -472mm の中点） */
export const VIEW_CENTER_Y = CABINET_SPEC.camera.viewCenterY;
/** カメラ距離・高さ（着席目線 約 13.5° 見下ろし） */
export const CAMERA_DISTANCE = CABINET_SPEC.camera.distance;
export const CAMERA_RISE = CABINET_SPEC.camera.rise;

/** カメラモード: 全体 / プレイズーム / プレイ特化 / 3D自由鑑賞 */
export type CabinetCameraMode = 'full' | 'play' | 'focus' | 'inspect';
export const CAMERA_MODES: readonly CabinetCameraMode[] = ['full', 'play', 'focus', 'inspect'];

/** リールパネル化粧面の正面 z */
export const PANEL_Z = mm(CABINET_SPEC.reelZone.frontZ);
/** 化粧板の半幅・筐体外枠半幅 */
export const FACE_HW = mm(CABINET_SPEC.reelZone.faceHalfWidth);
export const BODY_HW = mm(CABINET_SPEC.outer.width / 2);
/** 窓の内側開口（半幅・半高） */
export const WINDOW_HW = mm(CABINET_SPEC.reels.windowInnerHW);
export const WINDOW_HH = mm(CABINET_SPEC.reels.windowInnerHH);
export const WINDOW_OUTER_HW = mm(CABINET_SPEC.reels.windowOuterHW);
export const WINDOW_OUTER_HH = mm(CABINET_SPEC.reels.windowOuterHH);

/** リール i（0 = 左）の中心の x [koma] */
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
 * 見下ろし視差を補正し、化粧板の中段（y=0）を通る視線が帯の中段に当たる高さへ合わせる。
 */
export function reelSightDrop(): number {
  return (PANEL_Z * (VIEW_CENTER_Y + CAMERA_RISE)) / CAMERA_DISTANCE;
}

export interface SurfaceFrame {
  /** 面上の点（筐体ローカル、koma単位） */
  position: [number, number, number];
  /** 面の外向き法線（単位長。x 成分は 0） */
  normal: [number, number, number];
}

/**
 * 操作部の断面の 1 辺 a→b 上で、割合 s の位置にある点と外向き法線。
 * 断面は [z, y] で与える（任意の同一単位系。koma / mm のどちらでも単位ベクトル法線は同じ）。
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

/** mm 単位の断面辺から koma 単位の SurfaceFrame を求める */
export function deckSurfaceMm(
  aMm: readonly [number, number],
  bMm: readonly [number, number],
  s: number,
  xMm: number,
): SurfaceFrame {
  return deckSurface([mm(aMm[0]), mm(aMm[1])], [mm(bMm[0]), mm(bMm[1])], s, mm(xMm));
}

/** 有効ラインランプ 5 系統の点灯判定（1枚=中段、2枚=中段+上下段、3枚=全5ライン） */
export function paylineLampLit(lineGroup: number, betCount: number): boolean {
  return betCount >= lineGroup;
}

/** 垂直ゾーン仕様の整合性検証（合計高さ = outer.height かつ隙間・重複ゼロ） */
export function validateCabinetZones(spec: CabinetSpec = CABINET_SPEC): {
  ok: boolean;
  totalHeightMm: number;
  errors: string[];
} {
  const errors: string[] = [];
  let totalHeightMm = 0;
  let expectedTop = spec.outer.topY;
  for (const zone of spec.zones) {
    if (Math.abs(zone.yTop - expectedTop) > 1e-6) {
      errors.push(`zone ${zone.id}: expected yTop=${expectedTop}, got ${zone.yTop}`);
    }
    const span = zone.yTop - zone.yBot;
    if (Math.abs(span - zone.height) > 1e-6) {
      errors.push(`zone ${zone.id}: height=${zone.height} does not match span=${span}`);
    }
    if (zone.height <= 0) {
      errors.push(`zone ${zone.id}: non-positive height ${zone.height}`);
    }
    totalHeightMm += zone.height;
    expectedTop = zone.yBot;
  }
  if (Math.abs(expectedTop - spec.outer.bottomY) > 1e-6) {
    errors.push(`final yBot=${expectedTop} does not match outer.bottomY=${spec.outer.bottomY}`);
  }
  if (Math.abs(totalHeightMm - spec.outer.height) > 1e-6) {
    errors.push(`totalHeight=${totalHeightMm} does not match outer.height=${spec.outer.height}`);
  }
  return { ok: errors.length === 0, totalHeightMm, errors };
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
