import { describe, expect, it } from 'vitest';
import {
  DOT_LCD_H,
  DOT_LCD_W,
  DOT_PALETTE,
  DotFramebuffer,
  renderDotLcdScene,
} from '../src/ui/dot-lcd.js';

function litCount(fb: DotFramebuffer): number {
  let n = 0;
  for (let i = 0; i < fb.pixels.length; i++) if (fb.pixels[i]! > 0) n += 1;
  return n;
}

describe('64×18 ドット液晶フレームバッファ', () => {
  it('論理解像度 64×18 と 8 色パレットを持つ', () => {
    const fb = new DotFramebuffer();
    expect(fb.width).toBe(64);
    expect(fb.height).toBe(18);
    expect(fb.pixels.length).toBe(DOT_LCD_W * DOT_LCD_H);
    expect(DOT_PALETTE.length).toBe(8);
  });

  it('境界外書き込みは無視され、色インデックスは 0〜7 に丸められる', () => {
    const fb = new DotFramebuffer();
    fb.setPixel(-5, 0, 3);
    fb.setPixel(99, 99, 3);
    expect(litCount(fb)).toBe(0);
    fb.setPixel(10, 5, 11);
    expect(fb.getPixel(10, 5)).toBe(3);
  });

  it('5×7 フォント・スプライト描画・生バッファ転送が動く', () => {
    const fb = new DotFramebuffer();
    const w = fb.drawText5x7(2, 5, 'AB', 2, 1);
    expect(w).toBe(12);
    expect(litCount(fb)).toBeGreaterThan(10);

    fb.clear(0);
    fb.drawBitmap(10, 2, ['.#.', '###', '.#.'], 7);
    expect(fb.getPixel(11, 2)).toBe(7);
    expect(fb.getPixel(10, 2)).toBe(0);

    const raw = new Uint8Array(DOT_LCD_W * DOT_LCD_H);
    raw[0] = 5;
    raw[raw.length - 1] = 4;
    fb.loadRaw(raw);
    expect(fb.getPixel(0, 0)).toBe(5);
    expect(fb.getPixel(DOT_LCD_W - 1, DOT_LCD_H - 1)).toBe(4);
  });

  it('全ビルトイン演出モード（idle/spin/nav/win/chance/bonus）がドットを描画し時刻で動く', () => {
    const fb = new DotFramebuffer();
    for (const mode of ['idle', 'spin', 'nav', 'win', 'chance', 'bonus'] as const) {
      const input = mode === 'win' ? { mode, label: 'WIN +8', navFirst: 1 as const } : { mode, navFirst: 1 as const };
      renderDotLcdScene(fb, 100, input);
      const snapA = new Uint8Array(fb.pixels);
      expect(litCount(fb)).toBeGreaterThan(0);
      renderDotLcdScene(fb, 350, input);
      let changed = false;
      for (let i = 0; i < snapA.length; i++) {
        if (snapA[i] !== fb.pixels[i]) {
          changed = true;
          break;
        }
      }
      expect(changed).toBe(true);
    }
  });
});
