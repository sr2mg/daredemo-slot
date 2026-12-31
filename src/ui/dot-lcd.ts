/**
 * パチスロ 4〜5 号機風 64×18 ドットマトリクス液晶エンジン（独立リーフモジュール）。
 *
 * - 論理解像度 64×18（アスペクト 3.556:1、CAD 開口 136×38 mm に正方ドットで収まる）。
 * - 物理ドットセル・暗い画素ピッチ格子・消灯ゴーストドット・微細なバックライトムラ付きで
 *   CanvasTexture（768×216 px）へレンダリングするため、接写でも「本物のドット液晶」に見える。
 * - 将来の独自アニメーション演出をそのまま差し込める 2 つの拡張口を持つ:
 *     1. setCustomRenderer((fb, nowMs, input) => void) : 毎フレーム 64×18 バッファへ直接描画
 *     2. setRawBuffer(pixels: Uint8Array)              : 外部で生成した 64×18 インデックス配列を転送
 */
import { CanvasTexture, LinearFilter, SRGBColorSpace } from 'three';

export const DOT_LCD_W = 64;
export const DOT_LCD_H = 18;
const CELL_PX = 12; // 64*12=768, 18*12=216
export const DOT_CANVAS_W = DOT_LCD_W * CELL_PX;
export const DOT_CANVAS_H = DOT_LCD_H * CELL_PX;

/** 8 色実機パレット（0 = 消灯ゴーストドット） */
export const DOT_PALETTE: readonly string[] = [
  '#23170b', // 0: off (消灯ゴースト)
  '#5e3a10', // 1: dimAmber
  '#ffa826', // 2: amber
  '#ff3a28', // 3: red
  '#38e878', // 4: green
  '#40cfff', // 5: cyan
  '#fff8e8', // 6: white
  '#ffd84a', // 7: gold
];

export type DotLcdMode = 'idle' | 'spin' | 'win' | 'chance' | 'bonus' | 'nav' | 'custom';

export interface DotLcdInput {
  mode: DotLcdMode;
  /** 払い出し枚数やボーナス種別などの補助文字列（例: "WIN +15", "BIG BONUS!"） */
  label?: string;
  /** 押し順ナビ（0=左, 1=中, 2=右） */
  navFirst?: 0 | 1 | 2;
  /** クレジット値（待機表示アクセント等） */
  credit?: number;
}

export type DotLcdCustomRenderer = (fb: DotFramebuffer, nowMs: number, input: DotLcdInput) => void;

/** 5×7 ビットマップ英数記号フォント（各文字 5 列 × 7 行） */
const FONT_5X7: Record<string, readonly string[]> = {
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  '!': ['00100', '00100', '00100', '00100', '00100', '00000', '00100'],
  '+': ['00000', '00100', '00100', '11111', '00100', '00100', '00000'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  '<': ['00010', '00100', '01000', '10000', '01000', '00100', '00010'],
  '>': ['01000', '00100', '00010', '00001', '00010', '00100', '01000'],
  '^': ['00100', '01010', '10001', '00000', '00000', '00000', '00000'],
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['01110', '10000', '11110', '10001', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
};

/** 64×18 インデックスカラー・フレームバッファ（DOM 非依存のため Node テスト可能） */
export class DotFramebuffer {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;

  constructor(width = DOT_LCD_W, height = DOT_LCD_H) {
    this.width = width;
    this.height = height;
    this.pixels = new Uint8Array(width * height);
  }

  clear(color = 0): void {
    this.pixels.fill(color);
  }

  setPixel(x: number, y: number, color: number): void {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (ix < 0 || ix >= this.width || iy < 0 || iy >= this.height) return;
    this.pixels[iy * this.width + ix] = color & 7;
  }

  getPixel(x: number, y: number): number {
    if (x < 0 || x >= this.width || y < 0 || y >= this.height) return 0;
    return this.pixels[y * this.width + x]!;
  }

  fillRect(x: number, y: number, w: number, h: number, color: number): void {
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        this.setPixel(x + dx, y + dy, color);
      }
    }
  }

  drawHLine(x: number, y: number, w: number, color: number): void {
    for (let dx = 0; dx < w; dx++) this.setPixel(x + dx, y, color);
  }

  drawCircle(cx: number, cy: number, radius: number, color: number, filled = false): void {
    const r = Math.round(radius);
    const r2 = r * r;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const d2 = dx * dx + dy * dy;
        if (filled ? d2 <= r2 : Math.abs(Math.sqrt(d2) - r) < 0.6) {
          this.setPixel(cx + dx, cy + dy, color);
        }
      }
    }
  }

  /** 文字列スプライト（'.' は透過、'0'〜'7' はパレット番号、'#' は defaultColor） */
  drawBitmap(x: number, y: number, rows: readonly string[], defaultColor = 2): void {
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r]!;
      for (let c = 0; c < row.length; c++) {
        const ch = row[c]!;
        if (ch === '.' || ch === ' ') continue;
        if (ch >= '1' && ch <= '7') this.setPixel(x + c, y + r, Number(ch));
        else this.setPixel(x + c, y + r, defaultColor);
      }
    }
  }

  /** 5×7 フォント描画。描画幅を返す */
  drawText5x7(x: number, y: number, text: string, color = 2, spacing = 1): number {
    let cursor = Math.round(x);
    const upper = text.toUpperCase();
    for (let i = 0; i < upper.length; i++) {
      const glyph = FONT_5X7[upper[i]!] ?? FONT_5X7[' '];
      if (glyph) {
        for (let r = 0; r < 7; r++) {
          const line = glyph[r]!;
          for (let c = 0; c < 5; c++) {
            if (line[c] === '1') this.setPixel(cursor + c, y + r, color);
          }
        }
      }
      cursor += 5 + spacing;
    }
    return cursor - x;
  }

  /** 中央揃え 5×7 描画 */
  drawCenteredText(y: number, text: string, color = 2, spacing = 1): void {
    const w = Math.max(0, text.length * (5 + spacing) - spacing);
    this.drawText5x7(Math.floor((this.width - w) / 2), y, text, color, spacing);
  }

  /** 横スクロール描画 */
  scrollText(y: number, text: string, offsetPx: number, color = 2, spacing = 1): void {
    const textW = Math.max(1, text.length * (5 + spacing));
    const span = textW + this.width;
    const x = this.width - (((Math.floor(offsetPx) % span) + span) % span);
    this.drawText5x7(x, y, text, color, spacing);
  }

  loadRaw(src: Uint8Array): void {
    const len = Math.min(this.pixels.length, src.length);
    for (let i = 0; i < len; i++) this.pixels[i] = src[i]! & 7;
  }
}

const STAR_SMALL = ['.#.', '###', '.#.'] as const;

function drawSpark(fb: DotFramebuffer, cx: number, cy: number, phase: number, colorA: number, colorB: number): void {
  const r = Math.floor(phase * 6);
  if (r === 0) {
    fb.setPixel(cx, cy, 6);
    return;
  }
  const c = phase < 0.55 ? colorA : colorB;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    fb.setPixel(cx + Math.cos(a) * r, cy + Math.sin(a) * r, c);
  }
}

/** 状態に応じたビルトイン演出フレームを描画（純関数・Node テスト可能） */
export function renderDotLcdScene(fb: DotFramebuffer, nowMs: number, input: DotLcdInput): void {
  fb.clear(0);
  const t = nowMs / 1000;
  const blink = Math.floor(nowMs / 220) % 2 === 0;

  switch (input.mode) {
    case 'idle': {
      // 上下ドット罫線 + 緩やかスクロールロゴ + きらめく星
      for (let x = 0; x < DOT_LCD_W; x += 2) {
        fb.setPixel(x, 0, ((x >> 1) + Math.floor(t * 4)) % 6 === 0 ? 7 : 1);
        fb.setPixel(x, DOT_LCD_H - 1, ((x >> 1) + Math.floor(t * 4)) % 6 === 3 ? 7 : 1);
      }
      // 初回フレームからロゴが見えるよう位相を先送りしてスクロール
      fb.scrollText(5, input.label ?? 'SARUDORA A-TYPE', t * 18 + 62, 2, 1);
      const sx1 = (Math.floor(t * 7) * 11) % DOT_LCD_W;
      const sx2 = (Math.floor(t * 5) * 19 + 30) % DOT_LCD_W;
      fb.setPixel(sx1, 2, blink ? 7 : 1);
      fb.setPixel(sx2, 15, blink ? 1 : 5);
      return;
    }

    case 'spin': {
      // 回転連動のドット波形 + 流れ星
      for (let x = 0; x < DOT_LCD_W; x++) {
        const y1 = Math.round(8.5 + Math.sin(x * 0.28 + t * 14) * 5.2);
        const y2 = Math.round(8.5 + Math.sin(x * 0.28 + t * 14 + Math.PI) * 5.2);
        fb.setPixel(x, y1, x % 4 === 0 ? 7 : 2);
        fb.setPixel(x, y2, x % 4 === 2 ? 5 : 1);
      }
      const cometX = Math.floor((t * 95) % (DOT_LCD_W + 14)) - 7;
      for (let i = 0; i < 6; i++) fb.setPixel(cometX - i, 2, i === 0 ? 6 : i < 3 ? 7 : 1);
      const cometX2 = DOT_LCD_W - Math.floor((t * 78 + 20) % (DOT_LCD_W + 14)) + 7;
      for (let i = 0; i < 5; i++) fb.setPixel(cometX2 + i, 15, i === 0 ? 6 : 5);
      return;
    }

    case 'nav': {
      const first = input.navFirst ?? 0;
      const label = first === 0 ? '<<< L' : first === 1 ? '^ C ^' : 'R >>>';
      const color = first === 0 ? 5 : first === 1 ? 7 : 3;
      const shift = Math.floor(t * 14) % 4;
      for (let x = 0; x < DOT_LCD_W; x++) {
        const hit = (x + shift) % 4 === 0;
        fb.setPixel(x, 1, hit ? color : 1);
        fb.setPixel(DOT_LCD_W - 1 - x, DOT_LCD_H - 2, hit ? color : 1);
      }
      fb.drawCenteredText(5, label, blink ? 6 : color, 2);
      return;
    }

    case 'win': {
      const text = input.label ?? 'WIN!';
      fb.drawCenteredText(5, text, blink ? 6 : 7, 1);
      drawSpark(fb, 8, 8, (t * 1.4) % 1, 7, 3);
      drawSpark(fb, 55, 8, (t * 1.4 + 0.5) % 1, 4, 5);
      return;
    }

    case 'chance': {
      const flash = Math.floor(nowMs / 130) % 2 === 0;
      const chase = Math.floor(t * 22);
      for (let x = 0; x < DOT_LCD_W; x++) {
        const on = (x + chase) % 6 < 3;
        fb.setPixel(x, 0, on ? (flash ? 3 : 7) : 1);
        fb.setPixel(DOT_LCD_W - 1 - x, DOT_LCD_H - 1, on ? (flash ? 7 : 3) : 1);
      }
      if (flash) {
        fb.drawHLine(0, 1, DOT_LCD_W, 7);
        fb.drawHLine(0, DOT_LCD_H - 2, DOT_LCD_W, 7);
      }
      fb.drawCenteredText(5, input.label ?? '!CHANCE!', flash ? 6 : 3, 1);
      const starY = flash ? 6 : 8;
      fb.drawBitmap(1, starY, STAR_SMALL, flash ? 7 : 3);
      fb.drawBitmap(60, 14 - starY, STAR_SMALL, flash ? 7 : 3);
      return;
    }

    case 'bonus': {
      // 花火打ち上げ + スクロール BIG/REG BONUS
      const p1 = (t * 0.9) % 1;
      const p2 = (t * 0.9 + 0.37) % 1;
      const p3 = (t * 0.9 + 0.71) % 1;
      drawSpark(fb, 11, 5, p1, 3, 7);
      drawSpark(fb, 52, 6, p2, 5, 6);
      drawSpark(fb, 32, 3, p3, 4, 7);
      fb.scrollText(5, input.label ?? 'BIG BONUS! * CONGRATS! *', t * 28, blink ? 7 : 6, 1);
      for (let x = 0; x < DOT_LCD_W; x++) {
        fb.setPixel(x, DOT_LCD_H - 1, (x + Math.floor(t * 16)) % 3 === 0 ? 3 : 7);
      }
      return;
    }

    case 'custom':
    default: {
      fb.drawCenteredText(5, input.label ?? 'READY', 2, 1);
    }
  }
}

export interface DotLcdUnit {
  readonly texture: CanvasTexture;
  readonly framebuffer: DotFramebuffer;
  /** 入力状態と時刻で 1 フレーム更新。更新が行われたら true */
  update(nowMs: number, input: DotLcdInput): boolean;
  /** 将来の独自アニメーション演出を差し込む */
  setCustomRenderer(fn: DotLcdCustomRenderer | null): void;
  /** 64×18 生バッファ（0〜7）を直接表示する（null で解除） */
  setRawBuffer(pixels: Uint8Array | null): void;
  dispose(): void;
}

/** 物理ドット格子＋消灯ゴースト＋微細バックライトムラを描く実機ドット液晶ユニット */
export function createDotLcdUnit(): DotLcdUnit {
  const canvas = document.createElement('canvas');
  canvas.width = DOT_CANVAS_W;
  canvas.height = DOT_CANVAS_H;
  const ctx = canvas.getContext('2d')!;
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  texture.anisotropy = 4;

  const pad = 1.5;
  const dotSize = CELL_PX - pad * 2;
  const r = 2.0;

  // 静的ベース（暗褐色背景グラデ + 1,152 個の消灯ゴーストドット）を初回 1 回だけ焼く
  const baseCanvas = document.createElement('canvas');
  baseCanvas.width = DOT_CANVAS_W;
  baseCanvas.height = DOT_CANVAS_H;
  const baseCtx = baseCanvas.getContext('2d')!;
  const bg = baseCtx.createLinearGradient(0, 0, 0, DOT_CANVAS_H);
  bg.addColorStop(0, '#0c0805');
  bg.addColorStop(0.5, '#120b05');
  bg.addColorStop(1, '#090603');
  baseCtx.fillStyle = bg;
  baseCtx.fillRect(0, 0, DOT_CANVAS_W, DOT_CANVAS_H);
  baseCtx.fillStyle = DOT_PALETTE[0]!;
  for (let y = 0; y < DOT_LCD_H; y++) {
    for (let x = 0; x < DOT_LCD_W; x++) {
      baseCtx.beginPath();
      baseCtx.roundRect(x * CELL_PX + pad, y * CELL_PX + pad, dotSize, dotSize, r);
      baseCtx.fill();
    }
  }

  // 点灯ドット 7 色分のグロー付きスプライトを事前生成（毎フレームの shadowBlur 再計算を排除）
  const glowMargin = 9;
  const spriteSize = CELL_PX + glowMargin * 2;
  const dotSprites: (HTMLCanvasElement | null)[] = [null];
  for (let idx = 1; idx < DOT_PALETTE.length; idx++) {
    const col = DOT_PALETTE[idx]!;
    const sp = document.createElement('canvas');
    sp.width = spriteSize;
    sp.height = spriteSize;
    const sctx = sp.getContext('2d')!;
    sctx.fillStyle = col;
    sctx.shadowColor = col;
    sctx.shadowBlur = idx === 6 || idx === 7 ? 7 : 5;
    sctx.beginPath();
    sctx.roundRect(glowMargin + pad, glowMargin + pad, dotSize, dotSize, r);
    sctx.fill();
    dotSprites.push(sp);
  }

  const sheen = ctx.createLinearGradient(0, 0, 0, DOT_CANVAS_H);
  sheen.addColorStop(0, 'rgba(255,255,255,0.06)');
  sheen.addColorStop(0.3, 'rgba(0,0,0,0)');
  sheen.addColorStop(1, 'rgba(0,0,0,0.14)');

  const fb = new DotFramebuffer(DOT_LCD_W, DOT_LCD_H);
  const prevPixels = new Uint8Array(DOT_LCD_W * DOT_LCD_H);
  let hasPainted = false;
  let customRenderer: DotLcdCustomRenderer | null = null;
  let rawOverride: Uint8Array | null = null;
  let lastDrawMs = -Infinity;

  const paintCanvas = () => {
    ctx.drawImage(baseCanvas, 0, 0);

    // 点灯ドットのみ事前ベイク済みスプライトで転送
    for (let y = 0; y < DOT_LCD_H; y++) {
      const rowOff = y * DOT_LCD_W;
      const py = y * CELL_PX - glowMargin;
      for (let x = 0; x < DOT_LCD_W; x++) {
        const idx = fb.pixels[rowOff + x]!;
        if (idx === 0) continue;
        const sprite = dotSprites[idx] ?? dotSprites[2]!;
        ctx.drawImage(sprite, x * CELL_PX - glowMargin, py);
      }
    }

    // ガラス越し液晶の微細スキャン陰影
    ctx.fillStyle = sheen;
    ctx.fillRect(0, 0, DOT_CANVAS_W, DOT_CANVAS_H);

    prevPixels.set(fb.pixels);
    hasPainted = true;
    texture.needsUpdate = true;
  };

  // 初期フレーム描画
  renderDotLcdScene(fb, 0, { mode: 'idle' });
  paintCanvas();

  return {
    texture,
    framebuffer: fb,
    update(nowMs, input) {
      // 約 24fps に間引いて CPU / GPU 負荷を抑えつつレトロ液晶らしいコマ感を出す
      if (nowMs - lastDrawMs < 40) return false;
      lastDrawMs = nowMs;
      if (rawOverride) {
        fb.loadRaw(rawOverride);
      } else if (customRenderer) {
        fb.clear(0);
        customRenderer(fb, nowMs, input);
      } else {
        renderDotLcdScene(fb, nowMs, input);
      }
      // 前フレームと完全一致なら再描画と GPU 転送を丸ごとスキップ
      if (hasPainted) {
        let same = true;
        for (let i = 0; i < fb.pixels.length; i++) {
          if (fb.pixels[i] !== prevPixels[i]) {
            same = false;
            break;
          }
        }
        if (same) return false;
      }
      paintCanvas();
      return true;
    },
    setCustomRenderer(fn) {
      customRenderer = fn;
      lastDrawMs = -Infinity;
    },
    setRawBuffer(pixels) {
      rawOverride = pixels ? new Uint8Array(pixels) : null;
      lastDrawMs = -Infinity;
    },
    dispose() {
      texture.dispose();
    },
  };
}
