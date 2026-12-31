// 筐体の立体表示（cabinet-gl.ts / cabinet-spec.ts）の純関数部分: 寸法の関係・ミリ規格整合性・7 セグ表示。
// WebGL 本体は Headless Chrome 多視点レンダリングで見るので、ここでは数値契約を固定する。
import { describe, expect, it } from 'vitest';
import {
  cabinetFovDeg,
  counterText,
  deckSurface,
  mm,
  paylineLampLit,
  reelSightDrop,
  reelX,
  validateCabinetZones,
  CABINET_SPEC,
  CAMERA_DISTANCE,
  CAMERA_MODES,
  CAMERA_RISE,
  MM_PER_KOMA,
  REEL_COUNT,
  REEL_GAP,
  REEL_WIDTH,
  VIEW_H,
  VIEW_W,
  sevenSegmentMask,
} from '../src/ui/cabinet-gl.js';

describe('筐体の寸法', () => {
  it('リールは中央対称に並び、隣とすき間ぶんだけ離れる', () => {
    expect(reelX(1)).toBeCloseTo(0, 12);
    expect(reelX(0)).toBeCloseTo(-reelX(REEL_COUNT - 1), 12);
    expect(reelX(1) - reelX(0) - REEL_WIDTH).toBeCloseTo(REEL_GAP, 12);
  });

  it('3 本のリールは収める範囲の幅に余裕をもって入る', () => {
    const span = reelX(REEL_COUNT - 1) - reelX(0) + REEL_WIDTH;
    expect(span).toBeLessThan(VIEW_W * 0.6);
  });

  it('視野角は 0〜60 度の範囲で、縦長の画角になる', () => {
    expect(cabinetFovDeg()).toBeGreaterThan(0);
    expect(cabinetFovDeg()).toBeLessThan(60);
    expect(VIEW_H).toBeGreaterThan(VIEW_W);
  });

  it('操作部の面: 手前下がりの辺の法線は上・手前を向く単位ベクトル', () => {
    const frame = deckSurface([0.5, -3.2], [1.9, -3.95], 0.5, -2);
    expect(frame.position[0]).toBe(-2);
    expect(frame.position[1]).toBeCloseTo((-3.2 - 3.95) / 2, 12);
    expect(frame.position[2]).toBeCloseTo((0.5 + 1.9) / 2, 12);
    const [nx, ny, nz] = frame.normal;
    expect(nx).toBe(0);
    expect(ny).toBeGreaterThan(0);
    expect(nz).toBeGreaterThan(0);
    expect(Math.hypot(ny, nz)).toBeCloseTo(1, 12);
    // 法線は辺と直交する
    expect(ny * (-3.95 + 3.2) + nz * (1.9 - 0.5)).toBeCloseTo(0, 12);
  });
});

describe('実機 A タイプ ミリ規格（475 × 810 mm）', () => {
  it('外形幅 475 mm = 10 コマ、全高 810 mm、垂直 10 ゾーン（ドット液晶ベイ含む）が隙間・重複なく 810 mm に一致', () => {
    expect(CABINET_SPEC.outer.width).toBe(475);
    expect(CABINET_SPEC.outer.height).toBe(810);
    expect(CABINET_SPEC.zones.length).toBe(10);
    expect(CABINET_SPEC.zones.some((z) => z.id === 'dotLcdBay')).toBe(true);
    expect(mm(475)).toBeCloseTo(10, 12);
    expect(mm(MM_PER_KOMA)).toBeCloseTo(1, 12);
    const check = validateCabinetZones(CABINET_SPEC);
    expect(check.errors).toEqual([]);
    expect(check.ok).toBe(true);
    expect(check.totalHeightMm).toBeCloseTo(810, 9);
  });

  it('ドット液晶開口は 64×18 正方ドット比（約 3.56:1）に合致し、左右サブレンズと干渉しない', () => {
    const lcd = CABINET_SPEC.dotLcdBay;
    expect(lcd.logicalWidth).toBe(64);
    expect(lcd.logicalHeight).toBe(18);
    expect(lcd.lcdWidth / lcd.lcdHeight).toBeCloseTo(lcd.logicalWidth / lcd.logicalHeight, 1);
    const lcdHalf = lcd.lcdWidth / 2;
    const sideInner = lcd.sideLensCenterX - lcd.sideLensWidth / 2;
    expect(sideInner).toBeGreaterThan(lcdHalf + 15);
  });

  it('上部パネルは元絵 560×266 のアスペクト比を歪みゼロで保つ', () => {
    const { artWidth, artHeight } = CABINET_SPEC.upperPanel;
    expect(artWidth / artHeight).toBeCloseTo(560 / 266, 6);
  });

  it('リール窓内側開口は 3 リール合計幅を左右余裕をもって収める', () => {
    const spanMm = (REEL_WIDTH * REEL_COUNT + REEL_GAP * (REEL_COUNT - 1)) * MM_PER_KOMA;
    expect(CABINET_SPEC.reels.windowInnerHW * 2).toBeGreaterThan(spanMm);
    expect(CABINET_SPEC.reels.windowInnerHH * 2).toBeCloseTo(3 * MM_PER_KOMA, 9);
  });

  it('有効ラインランプは 1枚=中段、2枚=中段+上下段、3枚=全5ライン', () => {
    expect(paylineLampLit(1, 0)).toBe(false);
    expect(paylineLampLit(1, 1)).toBe(true);
    expect(paylineLampLit(2, 1)).toBe(false);
    expect(paylineLampLit(2, 2)).toBe(true);
    expect(paylineLampLit(3, 2)).toBe(false);
    expect(paylineLampLit(3, 3)).toBe(true);
  });

  it('カメラモードは full / play / focus / inspect の 4 種を定義する', () => {
    expect(CAMERA_MODES).toEqual(['full', 'play', 'focus', 'inspect']);
  });

  it('プレイ特化モードの寸法・目線設定がドット液晶〜7セグ・告知窓を正面寄りで収める', () => {
    const c = CABINET_SPEC.camera;
    expect(c.focusWidthMm).toBeGreaterThanOrEqual(400);
    expect(c.focusMobileWidthMm).toBeGreaterThanOrEqual(390);
    expect(c.focusHeightMm).toBeGreaterThanOrEqual(280);
    expect(c.focusRise).toBeLessThan(CAMERA_RISE);
  });
});

describe('7 セグ表示', () => {
  it('8 は全点灯、1 は右の 2 本、空白と未知の文字は消灯', () => {
    expect(sevenSegmentMask('8')).toBe(0b1111111);
    expect(sevenSegmentMask('1')).toBe(0b0000110);
    expect(sevenSegmentMask(' ')).toBe(0);
    expect(sevenSegmentMask('x')).toBe(0);
  });

  it('0〜9 はすべて異なる点灯パターン', () => {
    const masks = Array.from({ length: 10 }, (_, d) => sevenSegmentMask(String(d)));
    expect(new Set(masks).size).toBe(10);
  });

  it('右詰めで先頭は消灯、桁あふれは上限で止まり、負や非数は 0', () => {
    expect(counterText(1000, 5)).toBe(' 1000');
    expect(counterText(0, 3)).toBe('  0');
    expect(counterText(12345, 3)).toBe('999');
    expect(counterText(-4, 3)).toBe('  0');
    expect(counterText(Number.NaN, 3)).toBe('  0');
  });
});

describe('見下ろしの視点', () => {
  it('着席した目線として 10〜25 度見下ろす', () => {
    const deg = (Math.atan2(CAMERA_RISE, CAMERA_DISTANCE) * 180) / Math.PI;
    expect(deg).toBeGreaterThan(10);
    expect(deg).toBeLessThan(25);
  });

  it('帯の下げ幅は視差ぶんで、図柄の余白（1 コマの数 %）より大きく 1/4 コマより小さい', () => {
    expect(reelSightDrop()).toBeGreaterThan(0.05);
    expect(reelSightDrop()).toBeLessThan(0.25);
  });
});
