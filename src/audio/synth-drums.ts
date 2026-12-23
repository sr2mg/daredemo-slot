/**
 * モダンシンセドラム（Phase 1: 完全内蔵・ゼロ依存）と、
 * 外部サンプル差し替え／レイヤー口（Phase 2: SynthDrumProvider）。
 *
 * Liquid DnB 向けに:
 * - キック: 急峻なピッチエンベロープ Sine + 短いクリック（完全モノラル・174BPM で濁らない尾）
 * - スネア: 主打は 175Hz 帯ボディ + バンドパスノイズ、ゴースト打点はボディを抑えて乾いたスナッピーだけ鳴らす
 * - ハット: 6 比率金属オシレータ + 高域 HPF ノイズ + 決定論 PRNG による微細なディケイ/パン揺らぎ + チョーク
 * - トランジション: セクション上昇直前のノイズライザー（TPT バンドパススイープ）
 */

import { Xoshiro128 } from '../core/rng.js';
import type { DrumEvent, SynthDrumKitId, SynthDrumMode } from '../core/music/types.js';
import { svfFilterStereo } from './effects.js';
import type { StereoWave } from './stage.js';

export const SYNTH_DRUM_KIT_LABELS: Record<SynthDrumKitId, string> = {
  liquid: 'リキッド DnB（タイト）',
  tight909: 'タイト 909（ハウス/クラブ）',
  punchy: 'パンチー（ポップ/ロック）',
  acoustic: 'ソフト・アコースティック',
};

export const SYNTH_DRUM_MODE_LABELS: Record<SynthDrumMode, string> = {
  synth: '完全内蔵シンセ',
  hybrid: 'ハイブリッド（内蔵芯＋SF2トップ）',
  sample: 'SF2 ドラム全体',
};

/** Phase 2: 外部ドラムサンプル供給口（UI が SF2 ローダ経由で注入する）。 */
export interface SynthDrumProvider {
  readonly id: string;
  render(
    events: readonly DrumEvent[],
    toSec: (beat: number) => number,
    sampleRate: number,
    totalSec: number,
    kitHint?: number,
  ): Promise<StereoWave> | StereoWave;
}

export interface SynthRiserSpan {
  startBeat: number;
  endBeat: number;
}

interface KitRecipe {
  kickBaseHz: number;
  kickSweepHz: number;
  kickSweepTau: number;
  kickDecaySec: number;
  kickClick: number;
  kickDrive: number;
  kickGain: number;
  snareBodyHz: number;
  snareSweepHz: number;
  snareBodyDecaySec: number;
  snareNoiseHz: number;
  snareNoiseDecaySec: number;
  snareGhostDecaySec: number;
  snareDrive: number;
  snareGain: number;
  hatHpHz: number;
  hatCloseDecaySec: number;
  hatOpenDecaySec: number;
  hatMetalMix: number;
  hatGain: number;
  tomBaseHz: number;
  tomDecaySec: number;
  tomGain: number;
  cymbalDecaySec: number;
  cymbalGain: number;
}

const KIT_RECIPES: Record<SynthDrumKitId, KitRecipe> = {
  liquid: {
    kickBaseHz: 52,
    kickSweepHz: 130,
    kickSweepTau: 0.016,
    kickDecaySec: 0.125,
    kickClick: 0.22,
    kickDrive: 1.32,
    kickGain: 0.90,
    snareBodyHz: 162,
    snareSweepHz: 33,
    snareBodyDecaySec: 0.058,
    snareNoiseHz: 4200,
    snareNoiseDecaySec: 0.105,
    snareGhostDecaySec: 0.038,
    snareDrive: 1.18,
    snareGain: 0.72,
    hatHpHz: 6800,
    hatCloseDecaySec: 0.038,
    hatOpenDecaySec: 0.22,
    hatMetalMix: 0.06,
    hatGain: 0.27,
    tomBaseHz: 112,
    tomDecaySec: 0.15,
    tomGain: 0.48,
    cymbalDecaySec: 1.05,
    cymbalGain: 0.26,
  },
  tight909: {
    kickBaseHz: 48,
    kickSweepHz: 132,
    kickSweepTau: 0.028,
    kickDecaySec: 0.21,
    kickClick: 0.28,
    kickDrive: 1.4,
    kickGain: 0.90,
    snareBodyHz: 182,
    snareSweepHz: 68,
    snareBodyDecaySec: 0.088,
    snareNoiseHz: 2400,
    snareNoiseDecaySec: 0.16,
    snareGhostDecaySec: 0.06,
    snareDrive: 1.2,
    snareGain: 0.66,
    hatHpHz: 6200,
    hatCloseDecaySec: 0.048,
    hatOpenDecaySec: 0.32,
    hatMetalMix: 0.52,
    hatGain: 0.31,
    tomBaseHz: 105,
    tomDecaySec: 0.19,
    tomGain: 0.52,
    cymbalDecaySec: 1.1,
    cymbalGain: 0.30,
  },
  punchy: {
    kickBaseHz: 54,
    kickSweepHz: 160,
    kickSweepTau: 0.024,
    kickDecaySec: 0.18,
    kickClick: 0.38,
    kickDrive: 1.5,
    kickGain: 0.88,
    snareBodyHz: 192,
    snareSweepHz: 85,
    snareBodyDecaySec: 0.09,
    snareNoiseHz: 2100,
    snareNoiseDecaySec: 0.175,
    snareGhostDecaySec: 0.065,
    snareDrive: 1.35,
    snareGain: 0.72,
    hatHpHz: 5800,
    hatCloseDecaySec: 0.052,
    hatOpenDecaySec: 0.34,
    hatMetalMix: 0.36,
    hatGain: 0.29,
    tomBaseHz: 120,
    tomDecaySec: 0.21,
    tomGain: 0.55,
    cymbalDecaySec: 1.15,
    cymbalGain: 0.34,
  },
  acoustic: {
    kickBaseHz: 58,
    kickSweepHz: 96,
    kickSweepTau: 0.032,
    kickDecaySec: 0.19,
    kickClick: 0.14,
    kickDrive: 1.05,
    kickGain: 0.76,
    snareBodyHz: 168,
    snareSweepHz: 50,
    snareBodyDecaySec: 0.10,
    snareNoiseHz: 1900,
    snareNoiseDecaySec: 0.19,
    snareGhostDecaySec: 0.075,
    snareDrive: 1.05,
    snareGain: 0.60,
    hatHpHz: 5200,
    hatCloseDecaySec: 0.055,
    hatOpenDecaySec: 0.36,
    hatMetalMix: 0.24,
    hatGain: 0.24,
    tomBaseHz: 118,
    tomDecaySec: 0.24,
    tomGain: 0.50,
    cymbalDecaySec: 1.35,
    cymbalGain: 0.30,
  },
};

const TWO_PI = Math.PI * 2;
const HAT_RATIOS = [1.0, 1.342, 1.613, 1.926, 2.473, 3.012] as const;

const panGains = (pan: number): [number, number] => {
  const angle = (Math.max(-1, Math.min(1, pan)) + 1) * (Math.PI / 4);
  return [Math.cos(angle), Math.sin(angle)];
};

/** 決定論乱数（0..1 / -1..1）。 */
const rand01 = (rng: Xoshiro128): number => rng.nextUint32() / 4294967296;
const randBi = (rng: Xoshiro128): number => rand01(rng) * 2 - 1;

/** 1 拍〜数拍のノイズライザー + 終了直前 1 拍のリバース・エアシマー。 */
function renderRisers(
  outL: Float32Array,
  outR: Float32Array,
  risers: readonly SynthRiserSpan[],
  toSec: (beat: number) => number,
  sampleRate: number,
  rng: Xoshiro128,
): void {
  const length = outL.length;
  const maxFc = sampleRate * 0.42;
  const k = 1 / 2.2;
  const kShim = 1 / 3.8;
  for (const span of risers) {
    const startSec = toSec(span.startBeat);
    const endSec = toSec(span.endBeat);
    const startIdx = Math.max(0, Math.floor(startSec * sampleRate));
    const endIdx = Math.min(length, Math.floor(endSec * sampleRate));
    const count = endIdx - startIdx;
    if (count <= 16) continue;
    let ic1L = 0; let ic2L = 0; let ic1R = 0; let ic2R = 0;
    let a1 = 0; let a2 = 0; let a3 = 0;
    let s1L = 0; let s2L = 0; let s1R = 0; let s2R = 0;
    let sa1 = 0; let sa2 = 0; let sa3 = 0;
    const tailCutSamples = Math.max(1, Math.round(0.008 * sampleRate));
    for (let i = 0; i < count; i++) {
      const p = i / (count - 1);
      if ((i & 15) === 0) {
        const fc = Math.min(maxFc, 350 * (5200 / 350) ** p);
        const g = Math.tan((Math.PI * fc) / sampleRate);
        a1 = 1 / (1 + g * (g + k));
        a2 = g * a1;
        a3 = g * a2;
        if (p > 0.48) {
          const sp = (p - 0.48) / 0.52;
          const sfc = Math.min(maxFc, 900 * (6400 / 900) ** sp);
          const sg = Math.tan((Math.PI * sfc) / sampleRate);
          sa1 = 1 / (1 + sg * (sg + kShim));
          sa2 = sg * sa1;
          sa3 = sg * sa2;
        }
      }
      const xL = randBi(rng);
      const xR = randBi(rng);
      const v3L = xL - ic2L;
      const v1L = a1 * ic1L + a2 * v3L;
      const v2L = ic2L + a2 * ic1L + a3 * v3L;
      ic1L = 2 * v1L - ic1L; ic2L = 2 * v2L - ic2L;
      const v3R = xR - ic2R;
      const v1R = a1 * ic1R + a2 * v3R;
      const v2R = ic2R + a2 * ic1R + a3 * v3R;
      ic1R = 2 * v1R - ic1R; ic2R = 2 * v2R - ic2R;

      const tailCut = i > count - tailCutSamples ? Math.max(0, (count - i) / tailCutSamples) : 1;
      const amp = 0.16 * p * p * tailCut;
      let addL = v1L * amp;
      let addR = v1R * amp;

      // 終了直前 1 拍のリバース吸込みエアシマー
      if (p > 0.48) {
        const sp = (p - 0.48) / 0.52;
        const sv3L = xL - s2L;
        const sv1L = sa1 * s1L + sa2 * sv3L;
        const sv2L = s2L + sa2 * s1L + sa3 * sv3L;
        s1L = 2 * sv1L - s1L; s2L = 2 * sv2L - s2L;
        const sv3R = xR - s2R;
        const sv1R = sa1 * s1R + sa2 * sv3R;
        const sv2R = s2R + sa2 * s1R + sa3 * sv3R;
        s1R = 2 * sv1R - s1R; s2R = 2 * sv2R - s2R;
        const sAmp = 0.11 * sp * sp * sp * tailCut;
        addL += sv1L * sAmp;
        addR += sv1R * sAmp;
      }
      outL[startIdx + i] = outL[startIdx + i]! + addL;
      outR[startIdx + i] = outR[startIdx + i]! + addR;
    }
  }
}

/** ドロップ着地インパクト（深いサブドロップ + 控えめなステレオ・ダウンリフター）。 */
function renderDropImpacts(
  outL: Float32Array,
  outR: Float32Array,
  dropBeats: readonly number[],
  toSec: (beat: number) => number,
  sampleRate: number,
  rng: Xoshiro128,
): void {
  const length = outL.length;
  const invSr = 1 / sampleRate;
  const maxFc = sampleRate * 0.42;
  const k = 1 / 1.2;
  for (const beat of dropBeats) {
    const startIdx = Math.max(0, Math.floor(toSec(beat) * sampleRate));
    if (startIdx >= length) continue;
    const dur = Math.min(length - startIdx, Math.ceil(0.75 * sampleRate));
    let phase = 0;
    let ic1L = 0; let ic2L = 0; let ic1R = 0; let ic2R = 0;
    let a1 = 0; let a2 = 0; let a3 = 0;
    for (let i = 0; i < dur; i++) {
      const t = i * invSr;
      // サブドロップ（78Hz → 34Hz）
      let sub = 0;
      if (t < 0.45) {
        const hz = 34 + 44 * Math.exp(-t / 0.14);
        phase += hz * invSr;
        if (phase >= 1) phase -= 1;
        sub = Math.sin(TWO_PI * phase) * Math.min(1, t / 0.005) * Math.exp(-t / 0.18) * 0.24;
      }
      // ステレオ・ダウンリフター（5kHz → 800Hz）
      if ((i & 15) === 0) {
        const fc = Math.min(maxFc, 800 + 4200 * Math.exp(-t / 0.20));
        const g = Math.tan((Math.PI * fc) / sampleRate);
        a1 = 1 / (1 + g * (g + k));
        a2 = g * a1;
        a3 = g * a2;
      }
      const xL = randBi(rng);
      const xR = randBi(rng);
      const v3L = xL - ic2L;
      const v1L = a1 * ic1L + a2 * v3L;
      const v2L = ic2L + a2 * ic1L + a3 * v3L;
      ic1L = 2 * v1L - ic1L; ic2L = 2 * v2L - ic2L;
      const v3R = xR - ic2R;
      const v1R = a1 * ic1R + a2 * v3R;
      const v2R = ic2R + a2 * ic1R + a3 * v3R;
      ic1R = 2 * v1R - ic1R; ic2R = 2 * v2R - ic2R;
      const envDown = Math.min(1, t / 0.01) * Math.exp(-t / 0.26) * 0.14;
      outL[startIdx + i] = outL[startIdx + i]! + sub + v1L * envDown;
      outR[startIdx + i] = outR[startIdx + i]! + sub + v1R * envDown;
    }
  }
}

export function isBeatInSpans(beat: number, spans: readonly SynthRiserSpan[] | undefined): boolean {
  if (!spans || spans.length === 0) return false;
  return spans.some((span) => beat >= span.startBeat - 1e-4 && beat < span.endBeat - 1e-4);
}

/** 16 分ローリング・シェイカー（Liquid DnB 特有の転がる推進力）。 */
function renderRollingShaker(
  outL: Float32Array,
  outR: Float32Array,
  startBeat: number,
  endBeat: number,
  muteSpans: readonly SynthRiserSpan[] | undefined,
  toSec: (beat: number) => number,
  sampleRate: number,
  rng: Xoshiro128,
): void {
  const length = outL.length;
  const invSr = 1 / sampleRate;
  const accents = [0.85, 0.35, 0.62, 0.42] as const;
  const stepDur = 0.25;
  const totalSteps = Math.floor((endBeat - startBeat) / stepDur);
  for (let step = 0; step < totalSteps; step++) {
    const beat = startBeat + step * stepDur;
    if (isBeatInSpans(beat, muteSpans)) continue;
    const isOff = (step & 1) === 1;
    const pocketSec = isOff ? 0.003 : 0;
    const startIdx = Math.max(0, Math.floor((toSec(beat) + pocketSec) * sampleRate));
    if (startIdx >= length) continue;
    const dur = Math.min(length - startIdx, Math.ceil(0.068 * sampleRate));
    const accent = accents[step & 3]! * (0.9 + rand01(rng) * 0.2);
    const gain = 0.13 * accent;
    const pan = (isOff ? 0.14 : -0.14) + (rand01(rng) * 2 - 1) * 0.08;
    const [pL, pR] = panGains(pan);
    const centerHz = Math.min(sampleRate * 0.42, 8200 + rand01(rng) * 2200);
    const g = Math.tan((Math.PI * centerHz) / sampleRate);
    const k = 1 / 0.85;
    const a1 = 1 / (1 + g * (g + k));
    const a2 = g * a1;
    const a3 = g * a2;
    let ic1L = 0; let ic2L = 0; let ic1R = 0; let ic2R = 0;
    for (let i = 0; i < dur; i++) {
      const t = i * invSr;
      const env = Math.min(1, t / 0.006) * Math.exp(-t / 0.022);
      const xL = randBi(rng);
      const xR = randBi(rng);
      const v3L = xL - ic2L;
      const v1L = a1 * ic1L + a2 * v3L;
      const v2L = ic2L + a2 * ic1L + a3 * v3L;
      ic1L = 2 * v1L - ic1L; ic2L = 2 * v2L - ic2L;
      const v3R = xR - ic2R;
      const v1R = a1 * ic1R + a2 * v3R;
      const v2R = ic2R + a2 * ic1R + a3 * v3R;
      ic1R = 2 * v1R - ic1R; ic2R = 2 * v2R - ic2R;
      outL[startIdx + i] = outL[startIdx + i]! + v1L * env * gain * pL * 1.414;
      outR[startIdx + i] = outR[startIdx + i]! + v1R * env * gain * pR * 1.414;
    }
  }
}

/**
 * 完全内蔵シンセドラムをステレオ合成する（Phase 1）。
 * `layer: 'coreOnly'` ではキックとスネア主打の芯だけを出し、トップは外部サンプルへ譲る（Phase 2 hybrid）。
 */
export function renderSynthDrums(
  events: readonly DrumEvent[],
  toSec: (beat: number) => number,
  sampleRate: number,
  totalSec: number,
  kitId: SynthDrumKitId,
  opts: {
    layer?: 'all' | 'coreOnly';
    riserBeats?: readonly SynthRiserSpan[] | undefined;
    dropBeats?: readonly number[] | undefined;
    muteSpans?: readonly SynthRiserSpan[] | undefined;
    shaker?: { startBeat: number; endBeat: number } | undefined;
  } = {},
): StereoWave {
  const recipe = KIT_RECIPES[kitId];
  const coreOnly = opts.layer === 'coreOnly';
  const length = Math.max(0, Math.ceil(totalSec * sampleRate));
  const outL = new Float32Array(length);
  const outR = new Float32Array(length);
  const invSr = 1 / sampleRate;
  const rng = new Xoshiro128(0x51a7_d41b);
  const isLiquid = kitId === 'liquid';
  const sorted = [...events]
    .filter((ev) => !isBeatInSpans(ev.beat, opts.muteSpans))
    .sort((a, b) => a.beat - b.beat);

  // オープンハットのチョーク先時刻（次のハット打点）を前処理で算出。
  const hatTimes: number[] = [];
  for (const ev of sorted) {
    if (ev.inst === 'hat') hatTimes.push(toSec(ev.beat));
  }
  let hatCursor = 0;

  for (let idx = 0; idx < sorted.length; idx++) {
    const ev = sorted[idx]!;
    const vel = Math.max(0.05, Math.min(1, ev.velocity ?? 1));
    // マイクロタイミング（liquid キット: ゴーストスネアとハットにポケット揺らぎ）
    let microSec = 0;
    if (isLiquid) {
      if (ev.inst === 'snare' && vel < 0.55) microSec = 0.004 + rand01(rng) * 0.003;
      else if (ev.inst === 'hat') microSec = (rand01(rng) * 2 - 1) * 0.0022;
    }
    const startSec = Math.max(0, toSec(ev.beat) + microSec);
    const startIdx = Math.max(0, Math.floor(startSec * sampleRate));
    if (startIdx >= length) continue;

    if (ev.inst === 'kick') {
      const dur = Math.min(length - startIdx, Math.ceil((recipe.kickDecaySec * 4.5 + 0.02) * sampleRate));
      const clickLen = Math.min(dur, Math.round(0.0045 * sampleRate));
      const gain = recipe.kickGain * (0.45 + 0.55 * vel);
      let phase = 0;
      let clickState = 0;
      // クリックを 2.4kHz LPF で丸め、ポコポコ感を抑えて太くタイトなパンチに。
      const clickAlpha = 1 - Math.exp((-TWO_PI * 2400) / sampleRate);
      for (let i = 0; i < dur; i++) {
        const t = i * invSr;
        const hz = recipe.kickBaseHz + recipe.kickSweepHz * Math.exp(-t / recipe.kickSweepTau);
        phase += hz * invSr;
        if (phase >= 1) phase -= 1;
        const bodyEnv = Math.min(1, t / 0.0012) * Math.exp(-t / recipe.kickDecaySec);
        let s = Math.sin(TWO_PI * phase) * bodyEnv;
        if (i < clickLen) {
          clickState += (randBi(rng) - clickState) * clickAlpha;
          s += clickState * recipe.kickClick * (1 - i / clickLen);
        }
        s = Math.tanh(s * recipe.kickDrive) * gain;
        // 完全モノラル（位相クリーン）。
        outL[startIdx + i] = outL[startIdx + i]! + s;
        outR[startIdx + i] = outR[startIdx + i]! + s;
      }
      continue;
    }

    if (ev.inst === 'snare') {
      const isGhost = vel < 0.55;
      if (coreOnly && isGhost) continue;
      const decay = isGhost ? recipe.snareGhostDecaySec : recipe.snareNoiseDecaySec;
      const dur = Math.min(length - startIdx, Math.ceil((decay * 4.2 + 0.02) * sampleRate));
      const gain = (coreOnly ? recipe.snareGain * 0.85 : recipe.snareGain) * (0.35 + 0.65 * vel);
      const bodyGain = isGhost ? 0.06 : 0.74;
      const noiseGain = coreOnly ? 0.24 : isGhost ? 0.88 : 0.76;
      const noiseCenterHz = isGhost ? 3200 : recipe.snareNoiseHz;
      const gBp = Math.tan((Math.PI * Math.min(sampleRate * 0.42, noiseCenterHz)) / sampleRate);
      const kBp = 1 / 0.82;
      const a1 = 1 / (1 + gBp * (gBp + kBp));
      const a2 = gBp * a1;
      const a3 = gBp * a2;
      // 1.5kHz の乾いたスナッピークラック（主打のみ）。
      const gCr = Math.tan((Math.PI * Math.min(sampleRate * 0.42, 1500)) / sampleRate);
      const kCr = 1 / 1.4;
      const cA1 = 1 / (1 + gCr * (gCr + kCr));
      const cA2 = gCr * cA1;
      const cA3 = gCr * cA2;
      const pan = isGhost ? (idx % 2 === 0 ? -0.22 : 0.22) : 0;
      const [pL, pR] = panGains(pan);
      let phase = 0;
      let ic1L = 0;
      let ic2L = 0;
      let ic1R = 0;
      let ic2R = 0;
      let crC1 = 0;
      let crC2 = 0;
      for (let i = 0; i < dur; i++) {
        const t = i * invSr;
        const hz = recipe.snareBodyHz + recipe.snareSweepHz * Math.exp(-t / 0.011);
        phase += hz * invSr;
        if (phase >= 1) phase -= 1;
        const body = Math.sin(TWO_PI * phase) * Math.exp(-t / recipe.snareBodyDecaySec) * bodyGain;

        const nL = randBi(rng);
        const nR = coreOnly ? nL : randBi(rng);
        const v3L = nL - ic2L;
        const v1L = a1 * ic1L + a2 * v3L;
        const v2L = ic2L + a2 * ic1L + a3 * v3L;
        ic1L = 2 * v1L - ic1L;
        ic2L = 2 * v2L - ic2L;
        const v3R = nR - ic2R;
        const v1R = a1 * ic1R + a2 * v3R;
        const v2R = ic2R + a2 * ic1R + a3 * v3R;
        ic1R = 2 * v1R - ic1R;
        ic2R = 2 * v2R - ic2R;

        let crack = 0;
        if (!isGhost && t < 0.025) {
          const xn = 0.5 * (nL + nR);
          const cv3 = xn - crC2;
          const cv1 = cA1 * crC1 + cA2 * cv3;
          const cv2 = crC2 + cA2 * crC1 + cA3 * cv3;
          crC1 = 2 * cv1 - crC1;
          crC2 = 2 * cv2 - crC2;
          crack = cv1 * Math.exp(-t / 0.008) * 0.65;
        }

        const nEnv = Math.exp(-t / decay);
        const sL = Math.tanh((body + crack + (v1L + nL * 0.14) * nEnv * noiseGain) * recipe.snareDrive) * gain;
        const sR = Math.tanh((body + crack + (v1R + nR * 0.14) * nEnv * noiseGain) * recipe.snareDrive) * gain;
        outL[startIdx + i] = outL[startIdx + i]! + sL * pL * 1.414;
        outR[startIdx + i] = outR[startIdx + i]! + sR * pR * 1.414;
      }
      continue;
    }

    if (coreOnly) continue;

    if (ev.inst === 'hat') {
      const open = ev.open === true;
      const nextHatTime = hatCursor + 1 < hatTimes.length ? hatTimes[hatCursor + 1]! : totalSec;
      hatCursor++;
      const jitter = 0.88 + rand01(rng) * 0.24;
      const decay = (open ? recipe.hatOpenDecaySec : recipe.hatCloseDecaySec) * jitter;
      const hatAttackSec = open ? 0.0012 : 0.0015 + rand01(rng) * 0.002;
      const chokeSec = open ? Math.max(0.03, nextHatTime - startSec) : decay * 5;
      const dur = Math.min(length - startIdx, Math.ceil((Math.min(decay * 4.5, chokeSec + 0.02)) * sampleRate));
      const chokeSamples = Math.floor(chokeSec * sampleRate);
      const gain = recipe.hatGain * (0.28 + 0.72 * vel);
      const hpHz = Math.min(sampleRate * 0.42, recipe.hatHpHz * (0.9 + rand01(rng) * 0.2));
      const gHp = Math.tan((Math.PI * hpHz) / sampleRate);
      const kHp = 1 / 0.8;
      const a1 = 1 / (1 + gHp * (gHp + kHp));
      const a2 = gHp * a1;
      const a3 = gHp * a2;
      const pan = (rand01(rng) * 2 - 1) * 0.26;
      const [pL, pR] = panGains(pan);
      const baseMetal = 315;
      let ic1L = 0;
      let ic2L = 0;
      let ic1R = 0;
      let ic2R = 0;
      const metalPhases = new Float64Array(HAT_RATIOS.length);
      for (let i = 0; i < dur; i++) {
        const t = i * invSr;
        let metal = 0;
        for (let m = 0; m < HAT_RATIOS.length; m++) {
          metalPhases[m] = (metalPhases[m]! + baseMetal * HAT_RATIOS[m]! * invSr) % 1;
          metal += metalPhases[m]! < 0.5 ? 1 : -1;
        }
        metal /= HAT_RATIOS.length;
        const xL = randBi(rng) * (1 - recipe.hatMetalMix) + metal * recipe.hatMetalMix;
        const xR = randBi(rng) * (1 - recipe.hatMetalMix) + metal * recipe.hatMetalMix;
        const v3L = xL - ic2L;
        const v1L = a1 * ic1L + a2 * v3L;
        const v2L = ic2L + a2 * ic1L + a3 * v3L;
        ic1L = 2 * v1L - ic1L;
        ic2L = 2 * v2L - ic2L;
        const hpL = xL - kHp * v1L - v2L;

        const v3R = xR - ic2R;
        const v1R = a1 * ic1R + a2 * v3R;
        const v2R = ic2R + a2 * ic1R + a3 * v3R;
        ic1R = 2 * v1R - ic1R;
        ic2R = 2 * v2R - ic2R;
        const hpR = xR - kHp * v1R - v2R;

        let env = Math.min(1, t / hatAttackSec) * Math.exp(-t / decay);
        if (open && i >= chokeSamples) {
          env *= Math.max(0, 1 - (i - chokeSamples) / Math.max(1, Math.round(0.018 * sampleRate)));
        }
        outL[startIdx + i] = outL[startIdx + i]! + hpL * env * gain * pL * 1.414;
        outR[startIdx + i] = outR[startIdx + i]! + hpR * env * gain * pR * 1.414;
      }
      continue;
    }

    if (ev.inst === 'tom') {
      const dur = Math.min(length - startIdx, Math.ceil((recipe.tomDecaySec * 4 + 0.02) * sampleRate));
      const gain = recipe.tomGain * (0.45 + 0.55 * vel);
      const [pL, pR] = panGains(idx % 2 === 0 ? -0.25 : 0.25);
      let phase = 0;
      for (let i = 0; i < dur; i++) {
        const t = i * invSr;
        const hz = recipe.tomBaseHz + 68 * Math.exp(-t / 0.032);
        phase += hz * invSr;
        if (phase >= 1) phase -= 1;
        const env = Math.min(1, t / 0.002) * Math.exp(-t / recipe.tomDecaySec);
        const s = (Math.sin(TWO_PI * phase) + (t < 0.006 ? randBi(rng) * 0.25 * (1 - t / 0.006) : 0)) * env * gain;
        outL[startIdx + i] = outL[startIdx + i]! + s * pL;
        outR[startIdx + i] = outR[startIdx + i]! + s * pR;
      }
      continue;
    }

    if (ev.inst === 'cymbal') {
      const dur = Math.min(length - startIdx, Math.ceil((recipe.cymbalDecaySec * 3.5 + 0.05) * sampleRate));
      const gain = recipe.cymbalGain * (0.4 + 0.6 * vel);
      const hpHz = Math.min(sampleRate * 0.42, 4600);
      const gHp = Math.tan((Math.PI * hpHz) / sampleRate);
      const kHp = 1 / 0.7;
      const a1 = 1 / (1 + gHp * (gHp + kHp));
      const a2 = gHp * a1;
      const a3 = gHp * a2;
      let ic1L = 0;
      let ic2L = 0;
      let ic1R = 0;
      let ic2R = 0;
      const metalPhases = new Float64Array(HAT_RATIOS.length);
      for (let i = 0; i < dur; i++) {
        const t = i * invSr;
        let metal = 0;
        for (let m = 0; m < HAT_RATIOS.length; m++) {
          metalPhases[m] = (metalPhases[m]! + 275 * HAT_RATIOS[m]! * invSr) % 1;
          metal += metalPhases[m]! < 0.5 ? 1 : -1;
        }
        metal /= HAT_RATIOS.length;
        const xL = randBi(rng) * 0.95 + metal * 0.05;
        const xR = randBi(rng) * 0.95 - metal * 0.05;
        const v3L = xL - ic2L;
        const v1L = a1 * ic1L + a2 * v3L;
        const v2L = ic2L + a2 * ic1L + a3 * v3L;
        ic1L = 2 * v1L - ic1L;
        ic2L = 2 * v2L - ic2L;
        const v3R = xR - ic2R;
        const v1R = a1 * ic1R + a2 * v3R;
        const v2R = ic2R + a2 * ic1R + a3 * v3R;
        ic1R = 2 * v1R - ic1R;
        ic2R = 2 * v2R - ic2R;
        const env = Math.min(1, t / 0.002) * Math.exp(-t / recipe.cymbalDecaySec);
        outL[startIdx + i] = outL[startIdx + i]! + (xL - kHp * v1L - v2L) * env * gain;
        outR[startIdx + i] = outR[startIdx + i]! + (xR - kHp * v1R - v2R) * env * gain;
      }
    }
  }

  if (opts.shaker && !coreOnly) {
    renderRollingShaker(outL, outR, opts.shaker.startBeat, opts.shaker.endBeat, opts.muteSpans, toSec, sampleRate, rng);
  }
  if (opts.riserBeats && opts.riserBeats.length > 0) {
    renderRisers(outL, outR, opts.riserBeats, toSec, sampleRate, rng);
  }
  if (opts.dropBeats && opts.dropBeats.length > 0) {
    renderDropImpacts(outL, outR, opts.dropBeats, toSec, sampleRate, rng);
  }
  return { left: outL, right: outR };
}

/**
 * Phase 2 統合入口: `synth` / `hybrid` / `sample` の各モードを解決してドラムステムを返す。
 * `provider` 不在時は内蔵シンセドラムへ自動フォールバックし、`usedFallback: true` を立てる。
 */
export async function renderSynthDrumStem(
  events: readonly DrumEvent[],
  toSec: (beat: number) => number,
  sampleRate: number,
  totalSec: number,
  spec: {
    kitId: SynthDrumKitId;
    mode: SynthDrumMode;
    sampleKitHint?: number;
    riserBeats?: readonly SynthRiserSpan[] | undefined;
    dropBeats?: readonly number[] | undefined;
    muteSpans?: readonly SynthRiserSpan[] | undefined;
    shaker?: { startBeat: number; endBeat: number } | undefined;
    provider?: SynthDrumProvider | null;
  },
): Promise<{ wave: StereoWave; usedFallback: boolean }> {
  if (spec.mode === 'synth') {
    return {
      wave: renderSynthDrums(events, toSec, sampleRate, totalSec, spec.kitId, {
        layer: 'all',
        riserBeats: spec.riserBeats,
        dropBeats: spec.dropBeats,
        muteSpans: spec.muteSpans,
        shaker: spec.shaker,
      }),
      usedFallback: false,
    };
  }
  if (!spec.provider) {
    return {
      wave: renderSynthDrums(events, toSec, sampleRate, totalSec, spec.kitId, {
        layer: 'all',
        riserBeats: spec.riserBeats,
        dropBeats: spec.dropBeats,
        muteSpans: spec.muteSpans,
        shaker: spec.shaker,
      }),
      usedFallback: true,
    };
  }

  const activeEvents = events.filter((ev) => !isBeatInSpans(ev.beat, spec.muteSpans));

  if (spec.mode === 'sample') {
    // sample モードは外部ドラム全編をそのまま鳴らすため、内蔵シェイカーは重ねない。
    const sampled = await spec.provider.render(activeEvents, toSec, sampleRate, totalSec, spec.sampleKitHint);
    const length = Math.max(0, Math.ceil(totalSec * sampleRate));
    const left = new Float32Array(length);
    const right = new Float32Array(length);
    const copyLen = Math.min(length, sampled.left.length, sampled.right.length);
    left.set(sampled.left.subarray(0, copyLen));
    right.set(sampled.right.subarray(0, copyLen));
    const fxRng = new Xoshiro128(0x51a7_d41b);
    if (spec.riserBeats && spec.riserBeats.length > 0) {
      renderRisers(left, right, spec.riserBeats, toSec, sampleRate, fxRng);
    }
    if (spec.dropBeats && spec.dropBeats.length > 0) {
      renderDropImpacts(left, right, spec.dropBeats, toSec, sampleRate, fxRng);
    }
    return { wave: { left, right }, usedFallback: false };
  }

  // hybrid: 内蔵芯（キック全打点 + スネア主打）+ 外部トップ/ブレイク（260Hz HPF で低域干渉を除去）
  const core = renderSynthDrums(activeEvents, toSec, sampleRate, totalSec, spec.kitId, {
    layer: 'coreOnly',
    riserBeats: spec.riserBeats,
    dropBeats: spec.dropBeats,
    muteSpans: spec.muteSpans,
  });
  const topEvents = activeEvents.filter((ev) => ev.inst !== 'kick');
  const sampledTop = await spec.provider.render(topEvents, toSec, sampleRate, totalSec, spec.sampleKitHint);
  const length = core.left.length;
  const topL = new Float32Array(length);
  const topR = new Float32Array(length);
  const copyLen = Math.min(length, sampledTop.left.length, sampledTop.right.length);
  topL.set(sampledTop.left.subarray(0, copyLen));
  topR.set(sampledTop.right.subarray(0, copyLen));
  svfFilterStereo(topL, topR, sampleRate, 'hp', 260, 0.707);

  for (let i = 0; i < length; i++) {
    core.left[i] = core.left[i]! + topL[i]! * 0.78;
    core.right[i] = core.right[i]! + topR[i]! * 0.78;
  }
  if (spec.shaker) {
    renderRollingShaker(core.left, core.right, spec.shaker.startBeat, spec.shaker.endBeat, spec.muteSpans, toSec, sampleRate, new Xoshiro128(0x9b2f_4103));
  }
  return { wave: core, usedFallback: false };
}
