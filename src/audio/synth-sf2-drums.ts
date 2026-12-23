/**
 * Phase 2: SF2 ドラムキットを内蔵モダンシンセの `SynthDrumProvider` へ繋ぐアダプタ。
 *
 * スロット本体バンドルへ SF2 コードを引き込まないよう、UI 層（use-soundfont.ts）から
 * 動的 import でロードする。`render.ts` / `synth-arrange.ts` からは import しない。
 */

import type { DrumEvent } from '../core/music/types.js';
import { renderSf2 } from './sf2.js';
import type { Sf2FontStack, Sf2Note } from './sf2.js';
import type { StereoWave } from './stage.js';
import type { SynthDrumProvider } from './synth-drums.js';

// バンドル分離（pcm-arrange.ts を動的チャンクへ引き込まない）のため独立定義。
// 基準キー・ベロシティは pcm-arrange.ts の DRUM_KEYS と揃えている。
const DRUM_KEYS: Record<string, { key: number; velocity: number }> = {
  kick: { key: 36, velocity: 105 },
  snare: { key: 38, velocity: 100 },
  hat: { key: 42, velocity: 78 },
  hatOpen: { key: 46, velocity: 84 },
  tom: { key: 47, velocity: 96 },
  cymbal: { key: 49, velocity: 100 },
};

/** DrumEvent 列を GM パーカッション（bank 128）の Sf2Note 列へ変換する。 */
export function drumEventsToSf2Notes(
  events: readonly DrumEvent[],
  toSec: (beat: number) => number,
  kitProgram: number,
): Sf2Note[] {
  const notes: Sf2Note[] = [];
  for (const drum of events) {
    const open = drum.inst === 'hat' && drum.open === true;
    const slot = open ? 'hatOpen' : drum.inst;
    const mapped = DRUM_KEYS[slot];
    if (!mapped) continue;
    notes.push({
      program: kitProgram,
      bank: 128,
      midi: mapped.key,
      velocity: Math.max(1, Math.min(127, Math.round(mapped.velocity * (drum.velocity ?? 1)))),
      startSec: toSec(drum.beat),
      durSec: open ? 0.7 : 0.2,
      gain: 1.0,
    });
  }
  return notes;
}

/** モノ合成の SF2 ドラムステムへ、わずかなステレオ広がり（2〜5ms Haas なし・逆位相ショート反射）を与える。 */
function widenMonoDrums(mono: Float32Array, sampleRate: number): StereoWave {
  const length = mono.length;
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  // 高域成分だけをわずかに左右差付け、低域の位相は完全モノラルに保つ。
  const hpAlpha = (1 / (2 * Math.PI * 1800)) / ((1 / (2 * Math.PI * 1800)) + (1 / sampleRate));
  const delaySamples = Math.max(1, Math.round(0.0022 * sampleRate));
  let prevX = 0;
  let prevY = 0;
  const high = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const x = mono[i]!;
    const y = hpAlpha * (prevY + x - prevX);
    prevX = x;
    prevY = y;
    high[i] = y;
  }
  for (let i = 0; i < length; i++) {
    const base = mono[i]!;
    const hDelayed = i >= delaySamples ? high[i - delaySamples]! : 0;
    const side = (high[i]! - hDelayed) * 0.14;
    left[i] = base + side;
    right[i] = base - side;
  }
  return { left, right };
}

/** SF2 フォント読み込み関数から `SynthDrumProvider` を組み立てる。 */
export function createSf2DrumProvider(
  id: string,
  loadFont: (kitProgram: number) => Promise<Sf2FontStack>,
): SynthDrumProvider {
  return {
    id,
    async render(events, toSec, sampleRate, totalSec, kitHint = 0) {
      const font = await loadFont(kitHint);
      const notes = drumEventsToSf2Notes(events, toSec, kitHint);
      const mono = renderSf2(font, notes, sampleRate, totalSec);
      return widenMonoDrums(mono, sampleRate);
    },
  };
}
