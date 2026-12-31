/**
 * オフラインDSPプリミティブ。カタログ(stage.ts/time-layer.ts)から独立した純関数群で、
 * 物理量(RT60、ms、Hz)だけを受け取る——DSPがカタログへ逆依存しない。
 */

import { Xoshiro128 } from '../core/rng.js';
import type { StereoWave } from './stage.js';

/** Float32 非正規化数（subnormal）による FPU 減速を防ぐゼロ丸め閾値（-400 dB）。 */
const DENORMAL_FLOOR = 1e-20;
const ftz = (v: number): number => (Math.abs(v) < DENORMAL_FLOOR ? 0 : v);

/**
 * Schroeder型ステレオリバーブ。
 * - フィードバックはRT60(秒)から導出: fb = 10^(-3·delay/RT60)
 * - プリディレイ: 直接音と尾を分離し、深い残響でも明瞭さを保つ古典則
 * - 左右でコム遅延を1.7%ずらしモノ送りから広がりを作る。ウェットのみ返す
 */
export function stereoReverb(
  input: Float32Array,
  sampleRate: number,
  rt60Sec: number,
  preDelayMs = 0,
): StereoWave {
  const preDelaySamples = Math.round((preDelayMs / 1000) * sampleRate);
  const render = (detune: number): Float32Array => {
    const combDelaysSec = [0.0297, 0.0371, 0.0411, 0.0437].map((sec) => sec * detune);
    const combBuffers = combDelaysSec.map((sec) => new Float32Array(Math.max(1, Math.round(sec * sampleRate))));
    const combFeedbacks = combDelaysSec.map((sec) => 10 ** (-3 * sec / Math.max(0.1, rt60Sec)));
    const combIndices = combDelaysSec.map(() => 0);
    const allpassBuffers = [5.0, 1.7].map((ms) => new Float32Array(Math.max(1, Math.round(ms * sampleRate / 1000))));
    const allpassIndices = allpassBuffers.map(() => 0);
    const allpassGain = 0.7;
    const out = new Float32Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const dry = i >= preDelaySamples ? input[i - preDelaySamples]! : 0;
      let combSum = 0;
      for (let c = 0; c < combBuffers.length; c++) {
        const buffer = combBuffers[c]!;
        const index = combIndices[c]!;
        const delayed = buffer[index]!;
        buffer[index] = ftz(dry + delayed * combFeedbacks[c]!);
        const next = index + 1;
        combIndices[c] = next === buffer.length ? 0 : next;
        combSum += delayed;
      }
      let wet = combSum / combBuffers.length;
      for (let a = 0; a < allpassBuffers.length; a++) {
        const buffer = allpassBuffers[a]!;
        const index = allpassIndices[a]!;
        const delayed = buffer[index]!;
        const stageInput = wet;
        wet = -stageInput * allpassGain + delayed;
        buffer[index] = ftz(stageInput + delayed * allpassGain);
        const next = index + 1;
        allpassIndices[a] = next === buffer.length ? 0 : next;
      }
      out[i] = ftz(wet);
    }
    return out;
  };
  return { left: render(1.0), right: render(1.017) };
}

/** ステレオコーラス。LFO位相を左右反転したモジュレーテッドディレイ。ウェットのみ返す。 */
export function stereoChorus(input: Float32Array, sampleRate: number): StereoWave {
  const baseMs = 18;
  const depthMs = 5.5;
  const rateHz = 0.55;
  const maxDelay = Math.ceil(((baseMs + depthMs) / 1000) * sampleRate) + 2;
  const lfoInc = (2 * Math.PI * rateHz) / sampleRate;
  const msToSamples = sampleRate / 1000;
  const render = (phase: number): Float32Array => {
    const buffer = new Float32Array(maxDelay);
    let writeIndex = 0;
    let lfoPhase = phase;
    const out = new Float32Array(input.length);
    for (let i = 0; i < input.length; i++) {
      buffer[writeIndex] = input[i]!;
      const delaySamples = (baseMs + depthMs * Math.sin(lfoPhase)) * msToSamples;
      lfoPhase += lfoInc;
      if (lfoPhase >= 2 * Math.PI) lfoPhase -= 2 * Math.PI;
      let readPosition = writeIndex - delaySamples;
      while (readPosition < 0) readPosition += maxDelay;
      let readFloor = readPosition | 0;
      const frac = readPosition - readFloor;
      if (readFloor >= maxDelay) readFloor -= maxDelay;
      const next = readFloor + 1 === maxDelay ? 0 : readFloor + 1;
      out[i] = ftz(buffer[readFloor]! + frac * (buffer[next]! - buffer[readFloor]!));
      writeIndex = writeIndex + 1 === maxDelay ? 0 : writeIndex + 1;
    }
    return out;
  };
  return { left: render(0), right: render(Math.PI) };
}

/**
 * ピンポン・フィードバックディレイ。左右の遅延線が互いへ送り合い、
 * フィードバック経路の1次ローパスで繰り返すほど丸くなる。ウェットのみ返す。
 */
export function pingPongDelay(
  input: Float32Array,
  sampleRate: number,
  delaySec: number,
  feedback = 0.45,
): StereoWave {
  const delaySamples = Math.max(1, Math.round(delaySec * sampleRate));
  const bufferL = new Float32Array(delaySamples);
  const bufferR = new Float32Array(delaySamples);
  const left = new Float32Array(input.length);
  const right = new Float32Array(input.length);
  let index = 0;
  let dampL = 0;
  let dampR = 0;
  for (let i = 0; i < input.length; i++) {
    const outL = bufferL[index]!;
    const outR = bufferR[index]!;
    left[i] = outL;
    right[i] = outR;
    dampL = ftz(dampL + (outR - dampL) * 0.4);
    dampR = ftz(dampR + (outL - dampR) * 0.4);
    bufferL[index] = ftz(input[i]! + dampL * feedback);
    bufferR[index] = ftz(dampR * feedback);
    index = index + 1 === delaySamples ? 0 : index + 1;
  }
  return { left, right };
}

/** 1次ローパス(インプレース)。深度由来の「遠いほどこもる」用。 */
export function onePoleLowpass(wave: Float32Array, sampleRate: number, cutoffHz: number): void {
  const alpha = 1 - Math.exp(-2 * Math.PI * cutoffHz / sampleRate);
  let state = 0;
  for (let i = 0; i < wave.length; i++) {
    state = ftz(state + (wave[i]! - state) * alpha);
    wave[i] = state;
  }
}

/** 1次ハイパス(インプレース)。低域の濁り抜き用。 */
export function onePoleHighpass(wave: Float32Array, sampleRate: number, cutoffHz: number): void {
  const clamped = Math.max(10, Math.min(sampleRate * 0.45, cutoffHz));
  const rc = 1 / (2 * Math.PI * clamped);
  const dt = 1 / sampleRate;
  const alpha = rc / (rc + dt);
  let prevX = 0;
  let prevY = 0;
  for (let i = 0; i < wave.length; i++) {
    const x = wave[i]!;
    const y = ftz(alpha * (prevY + x - prevX));
    prevX = x;
    prevY = y;
    wave[i] = y;
  }
}

/**
 * レゾナント・ローパス(TPT状態変数フィルタ、インプレース)。
 * 時間変化するカットオフでも発散しない。cutoff は [40, sampleRate*0.42]、Q は [0.5, 4.0] へクランプ。
 */
export function resonantLowpass(
  wave: Float32Array,
  sampleRate: number,
  cutoffHz: number | ((index: number) => number),
  q = 0.707,
): void {
  const maxFc = sampleRate * 0.42;
  const k = 1 / Math.max(0.5, Math.min(4.0, q));
  let a1 = 0;
  let a2 = 0;
  let a3 = 0;
  let lastFc = -1;
  const updateCoeffs = (fc: number): void => {
    const clamped = Math.max(40, Math.min(maxFc, fc));
    if (clamped === lastFc) return;
    lastFc = clamped;
    const g = Math.tan((Math.PI * clamped) / sampleRate);
    a1 = 1 / (1 + g * (g + k));
    a2 = g * a1;
    a3 = g * a2;
  };
  const isDynamic = typeof cutoffHz === 'function';
  if (!isDynamic) updateCoeffs(cutoffHz);
  let ic1eq = 0;
  let ic2eq = 0;
  for (let i = 0; i < wave.length; i++) {
    if ((i & 15) === 0) {
      if (isDynamic) updateCoeffs(cutoffHz(i));
      ic1eq = ftz(ic1eq);
      ic2eq = ftz(ic2eq);
    }
    const x = wave[i]!;
    const v3 = x - ic2eq;
    const v1 = a1 * ic1eq + a2 * v3;
    const v2 = ic2eq + a2 * ic1eq + a3 * v3;
    ic1eq = 2 * v1 - ic1eq;
    ic2eq = 2 * v2 - ic2eq;
    wave[i] = ftz(v2);
  }
}

/**
 * キック同期サイドチェイン・ダッキングのゲインカーブ。
 * 5ms のアタックで `1 - amount` まで沈め、時定数 `0.35 * spb` の指数減衰で `1.0` へ戻す。
 */
export function buildKickDuckGain(
  kickTimesSec: readonly number[],
  length: number,
  sampleRate: number,
  spb: number,
  amount: number,
): Float32Array {
  const gain = new Float32Array(length);
  gain.fill(1);
  if (amount <= 0 || kickTimesSec.length === 0) return gain;
  const depth = Math.max(0, Math.min(0.95, amount));
  const attackSamples = Math.max(1, Math.round(0.005 * sampleRate));
  const releaseDecay = Math.exp(-1 / Math.max(1, 0.35 * spb * sampleRate));
  const triggers = kickTimesSec
    .map((sec) => Math.max(0, Math.round(sec * sampleRate)))
    .filter((sample) => sample < length)
    .sort((a, b) => a - b);
  let triggerIdx = 0;
  let attackEnd = -1;
  let env = 0;
  for (let i = 0; i < length; i++) {
    while (triggerIdx < triggers.length && triggers[triggerIdx]! <= i) {
      attackEnd = triggers[triggerIdx]! + attackSamples;
      triggerIdx++;
    }
    if (i < attackEnd) {
      env += (1 - env) / Math.max(1, attackEnd - i);
    } else {
      env *= releaseDecay;
    }
    gain[i] = 1 - depth * env;
  }
  return gain;
}

/**
 * リバーブ・ダッキング: ドライの包絡でウェットを沈め、音の切れ目で尾が開花する。
 * アタック10ms/リリース200msの包絡フォロワ(現代の定番のオフライン版)。
 */
export function duckWet(wet: StereoWave, dry: Float32Array, sampleRate: number, amount: number): void {
  if (amount <= 0) return;
  const attack = 1 - Math.exp(-1 / (0.01 * sampleRate));
  const release = 1 - Math.exp(-1 / (0.2 * sampleRate));
  // 2パス: 包絡と全体ピークを先に確定してから適用(正規化が時間位置で偏らない)。
  const envelope = new Float32Array(dry.length);
  let state = 0;
  let peak = 1e-6;
  for (let i = 0; i < dry.length; i++) {
    const level = Math.abs(dry[i]!);
    state += (level - state) * (level > state ? attack : release);
    if (state < DENORMAL_FLOOR) state = 0;
    envelope[i] = state;
    if (state > peak) peak = state;
  }
  const threshold = peak * 0.6 + 1e-6;
  for (let i = 0; i < dry.length; i++) {
    const gain = 1 - amount * Math.min(1, envelope[i]! / threshold);
    wet.left[i] = wet.left[i]! * gain;
    wet.right[i] = wet.right[i]! * gain;
  }
}

export type SvfMode = 'lp' | 'hp' | 'bp' | 'notch';

/**
 * TPT 状態変数フィルタ（モノラル・インプレース）。
 * 16 サンプルごとに係数を更新し、動的カットオフでも発散しない。
 */
export function svfFilterMono(
  wave: Float32Array,
  sampleRate: number,
  mode: SvfMode,
  cutoffHz: number | ((index: number) => number),
  q = 0.707,
): void {
  const maxFc = sampleRate * 0.42;
  const k = 1 / Math.max(0.5, Math.min(6.0, q));
  let a1 = 0;
  let a2 = 0;
  let a3 = 0;
  let lastFc = -1;
  const updateCoeffs = (fc: number): void => {
    const clamped = Math.max(25, Math.min(maxFc, fc));
    if (clamped === lastFc) return;
    lastFc = clamped;
    const g = Math.tan((Math.PI * clamped) / sampleRate);
    a1 = 1 / (1 + g * (g + k));
    a2 = g * a1;
    a3 = g * a2;
  };
  const isDynamic = typeof cutoffHz === 'function';
  if (!isDynamic) updateCoeffs(cutoffHz);
  let ic1eq = 0;
  let ic2eq = 0;
  for (let i = 0; i < wave.length; i++) {
    if ((i & 15) === 0) {
      if (isDynamic) updateCoeffs(cutoffHz(i));
      ic1eq = ftz(ic1eq);
      ic2eq = ftz(ic2eq);
    }
    const x = wave[i]!;
    const v3 = x - ic2eq;
    const v1 = a1 * ic1eq + a2 * v3;
    const v2 = ic2eq + a2 * ic1eq + a3 * v3;
    ic1eq = 2 * v1 - ic1eq;
    ic2eq = 2 * v2 - ic2eq;
    if (mode === 'lp') wave[i] = ftz(v2);
    else if (mode === 'bp') wave[i] = ftz(v1);
    else if (mode === 'hp') wave[i] = ftz(x - k * v1 - v2);
    else wave[i] = ftz(x - k * v1);
  }
}

/** TPT 状態変数フィルタ（ステレオ・インプレース）。 */
export function svfFilterStereo(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  mode: SvfMode,
  cutoffHz: number | ((index: number) => number),
  q = 0.707,
): void {
  svfFilterMono(left, sampleRate, mode, cutoffHz, q);
  svfFilterMono(right, sampleRate, mode, cutoffHz, q);
}

/**
 * 任意のトリガー時刻列（キック＋スネア主打など）から高速サイドチェイン・ダッキングカーブを生成する。
 * `attackMs` で `1 - amount` まで沈め、`releaseMs` の指数減衰で `1.0` へ戻す。
 */
export function buildSidechainGain(
  triggerTimesSec: readonly number[],
  length: number,
  sampleRate: number,
  attackMs: number,
  releaseMs: number,
  amount: number,
): Float32Array {
  const gain = new Float32Array(length);
  gain.fill(1);
  if (amount <= 0 || triggerTimesSec.length === 0) return gain;
  const depth = Math.max(0, Math.min(0.95, amount));
  const attackSamples = Math.max(1, Math.round((Math.max(0.5, attackMs) / 1000) * sampleRate));
  const releaseTau = Math.max(1e-4, Math.max(5, releaseMs) / 1000);
  const releaseDecay = Math.exp(-1 / Math.max(1, releaseTau * sampleRate));
  const triggers = triggerTimesSec
    .map((sec) => Math.max(0, Math.round(sec * sampleRate)))
    .filter((sample) => sample < length)
    .sort((a, b) => a - b);
  let triggerIdx = 0;
  let attackEnd = -1;
  let env = 0;
  for (let i = 0; i < length; i++) {
    while (triggerIdx < triggers.length && triggers[triggerIdx]! <= i) {
      attackEnd = triggers[triggerIdx]! + attackSamples;
      triggerIdx++;
    }
    if (i < attackEnd) {
      env += (1 - env) / Math.max(1, attackEnd - i);
    } else {
      env *= releaseDecay;
    }
    gain[i] = 1 - depth * env;
  }
  return gain;
}

/**
 * 現代的な Dattorro 型モジュレーテッド・プレートリバーブ。
 * 入力を 2 次 HPF（低域濁り抜き）＋ 1 次 LPF ＋ 4 段オールパス拡散器で溶かし、
 * LFO 変調付きオールパスを持つフィギュア 8 タンクへ送ることで金属的コム共振を消す。
 * ウェットのみ返す。
 */
export function cleanStereoReverb(
  inputL: Float32Array,
  inputR: Float32Array,
  sampleRate: number,
  rt60Sec: number,
  opts: { preDelayMs?: number; lowCutHz?: number; dampHz?: number } = {},
): StereoWave {
  const length = Math.min(inputL.length, inputR.length);
  const preDelaySamples = Math.max(0, Math.round(((opts.preDelayMs ?? 18) / 1000) * sampleRate));
  const lowCutHz = opts.lowCutHz ?? 280;
  const dampHz = opts.dampHz ?? 5400;
  const inLpHz = Math.min(7500, Math.max(1200, dampHz * 1.25));
  const dampAlpha = 1 - Math.exp((-2 * Math.PI * Math.max(500, Math.min(sampleRate * 0.42, dampHz))) / sampleRate);
  const decay = Math.max(0.25, Math.min(0.92, 10 ** ((-3 * 0.26) / Math.max(0.2, rt60Sec))));

  // 入力プリフィルタ（低域濁り抜き + 柔らかな高域ロールオフ）。
  const filteredL = inputL.slice(0, length);
  const filteredR = inputR.slice(0, length);
  if (lowCutHz > 10) {
    onePoleHighpass(filteredL, sampleRate, lowCutHz);
    onePoleHighpass(filteredR, sampleRate, lowCutHz);
    onePoleHighpass(filteredL, sampleRate, lowCutHz);
    onePoleHighpass(filteredR, sampleRate, lowCutHz);
  }
  onePoleLowpass(filteredL, sampleRate, inLpHz);
  onePoleLowpass(filteredR, sampleRate, inLpHz);

  // 入力 4 段オールパス拡散器（アタックの粒を完全に溶かす）。
  const makeAllpass = (ms: number, gain: number) => ({
    buf: new Float32Array(Math.max(4, Math.round((ms * sampleRate) / 1000))),
    ptr: 0,
    gain,
  });
  const inDiffL = [
    makeAllpass(4.77, 0.72),
    makeAllpass(3.60, 0.72),
    makeAllpass(12.73, 0.625),
    makeAllpass(9.31, 0.625),
  ];
  const inDiffR = [
    makeAllpass(4.91, 0.72),
    makeAllpass(3.73, 0.72),
    makeAllpass(13.07, 0.625),
    makeAllpass(9.61, 0.625),
  ];
  const runAllpass = (ap: { buf: Float32Array; ptr: number; gain: number }, x: number): number => {
    const d = ap.buf[ap.ptr]!;
    const v = ftz(x - ap.gain * d);
    ap.buf[ap.ptr] = v;
    const next = ap.ptr + 1;
    ap.ptr = next === ap.buf.length ? 0 : next;
    return d + ap.gain * v;
  };

  // タンク L/R（LFO 変調付きオールパス + 遅延線 + 固定オールパス + クロスフィードバック）。
  const modDepthSamples = (0.65 * sampleRate) / 1000;
  const makeModAllpass = (baseMs: number, rateHz: number, gain: number) => {
    const base = Math.max(8, (baseMs * sampleRate) / 1000);
    const size = Math.ceil(base + modDepthSamples + 4);
    return {
      buf: new Float32Array(size),
      size,
      ptr: 0,
      base,
      gain,
      phase: 0,
      inc: (2 * Math.PI * rateHz) / sampleRate,
    };
  };
  const runModAllpass = (
    ap: ReturnType<typeof makeModAllpass>,
    x: number,
  ): number => {
    const delay = ap.base + Math.sin(ap.phase) * modDepthSamples;
    ap.phase += ap.inc;
    if (ap.phase >= 2 * Math.PI) ap.phase -= 2 * Math.PI;
    let readPos = ap.ptr - delay;
    while (readPos < 0) readPos += ap.size;
    let i0 = readPos | 0;
    const frac = readPos - i0;
    if (i0 >= ap.size) i0 -= ap.size;
    const i1 = i0 + 1 === ap.size ? 0 : i0 + 1;
    const d = ap.buf[i0]! + frac * (ap.buf[i1]! - ap.buf[i0]!);
    const v = ftz(x - ap.gain * d);
    ap.buf[ap.ptr] = v;
    const next = ap.ptr + 1;
    ap.ptr = next === ap.size ? 0 : next;
    return d + ap.gain * v;
  };

  const makeDelay = (ms: number) => {
    const size = Math.max(4, Math.round((ms * sampleRate) / 1000));
    return { buf: new Float32Array(size), size, ptr: 0 };
  };
  const readTap = (dl: ReturnType<typeof makeDelay>, frac: number): number => {
    const offset = Math.max(1, Math.min(dl.size - 1, Math.floor(dl.size * frac)));
    let idx = dl.ptr - offset;
    if (idx < 0) idx += dl.size;
    return dl.buf[idx]!;
  };

  const modApL = makeModAllpass(22.58, 0.68, 0.70);
  const dL1 = makeDelay(149.6);
  const apL2 = makeAllpass(54.0, 0.50);
  const dL2 = makeDelay(125.0);

  const modApR = makeModAllpass(30.51, 0.87, 0.70);
  const dR1 = makeDelay(141.7);
  const apR2 = makeAllpass(61.2, 0.50);
  const dR2 = makeDelay(106.3);

  let dampL = 0;
  let dampR = 0;
  let tankFeedL = 0;
  let tankFeedR = 0;

  const outL = new Float32Array(length);
  const outR = new Float32Array(length);

  for (let i = 0; i < length; i++) {
    const srcIdx = i - preDelaySamples;
    const rawL = srcIdx >= 0 ? filteredL[srcIdx]! : 0;
    const rawR = srcIdx >= 0 ? filteredR[srcIdx]! : 0;

    let diffL = rawL * 0.82 + rawR * 0.18;
    let diffR = rawR * 0.82 + rawL * 0.18;
    for (let s = 0; s < 4; s++) {
      diffL = runAllpass(inDiffL[s]!, diffL);
      diffR = runAllpass(inDiffR[s]!, diffR);
    }

    // タンク L
    const mL = runModAllpass(modApL, diffL + tankFeedR);
    const outDL1 = dL1.buf[dL1.ptr]!;
    dL1.buf[dL1.ptr] = mL;
    dL1.ptr = dL1.ptr + 1 === dL1.size ? 0 : dL1.ptr + 1;
    dampL = ftz(dampL + (outDL1 - dampL) * dampAlpha);
    const aL2 = runAllpass(apL2, dampL * decay);
    const outDL2 = dL2.buf[dL2.ptr]!;
    dL2.buf[dL2.ptr] = aL2;
    dL2.ptr = dL2.ptr + 1 === dL2.size ? 0 : dL2.ptr + 1;
    tankFeedL = outDL2;

    // タンク R
    const mR = runModAllpass(modApR, diffR + tankFeedL);
    const outDR1 = dR1.buf[dR1.ptr]!;
    dR1.buf[dR1.ptr] = mR;
    dR1.ptr = dR1.ptr + 1 === dR1.size ? 0 : dR1.ptr + 1;
    dampR = ftz(dampR + (outDR1 - dampR) * dampAlpha);
    const aR2 = runAllpass(apR2, dampR * decay);
    const outDR2 = dR2.buf[dR2.ptr]!;
    dR2.buf[dR2.ptr] = aR2;
    dR2.ptr = dR2.ptr + 1 === dR2.size ? 0 : dR2.ptr + 1;
    tankFeedR = outDR2;

    // 非対称マルチタップ出力（広がりのあるベルベット系プレート残響）。
    const wetL = (
      readTap(dR1, 0.089) * 0.60
      + readTap(dR1, 0.667) * 0.45
      - readTap(dL2, 0.421) * 0.38
      + readTap(dR2, 0.781) * 0.35
      - readTap(dL1, 0.517) * 0.32
    ) * 0.52;
    const wetR = (
      readTap(dL1, 0.119) * 0.60
      + readTap(dL1, 0.729) * 0.45
      - readTap(dR2, 0.387) * 0.38
      + readTap(dL2, 0.813) * 0.35
      - readTap(dR1, 0.493) * 0.32
    ) * 0.52;
    outL[i] = Number.isFinite(wetL) ? ftz(wetL) : 0;
    outR[i] = Number.isFinite(wetR) ? ftz(wetR) : 0;
  }

  return { left: outL, right: outR };
}

/**
 * `crossoverHz` 以下の低域をモノラル化する（Mono Maker）。
 * Mid 信号は無加工のまま保ち、Side 信号にのみ 4 次（2 段カスケード 2 次 TPT）HPF を掛けることで、
 * モノラル成分の位相歪みゼロかつ低域（60Hz 等）をしっかりセンターへ寄せる。
 */
export function monoBelow(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  crossoverHz: number,
): void {
  const length = Math.min(left.length, right.length);
  if (crossoverHz <= 10 || length === 0) return;
  const clamped = Math.max(20, Math.min(sampleRate * 0.25, crossoverHz));
  const g = Math.tan((Math.PI * clamped) / sampleRate);
  const k = Math.SQRT2; // Q = 0.7071（バターワース特性）
  const a1 = 1 / (1 + g * (g + k));
  const a2 = g * a1;
  const a3 = g * a2;
  let s1Ic1 = 0;
  let s1Ic2 = 0;
  let s2Ic1 = 0;
  let s2Ic2 = 0;
  for (let i = 0; i < length; i++) {
    const l = left[i]!;
    const r = right[i]!;
    const mid = 0.5 * (l + r);
    const side0 = 0.5 * (l - r);
    // 1 段目 HPF
    if ((i & 15) === 0) {
      s1Ic1 = ftz(s1Ic1);
      s1Ic2 = ftz(s1Ic2);
      s2Ic1 = ftz(s2Ic1);
      s2Ic2 = ftz(s2Ic2);
    }
    const v3a = side0 - s1Ic2;
    const v1a = a1 * s1Ic1 + a2 * v3a;
    const v2a = s1Ic2 + a2 * s1Ic1 + a3 * v3a;
    s1Ic1 = 2 * v1a - s1Ic1;
    s1Ic2 = 2 * v2a - s1Ic2;
    const side1 = side0 - k * v1a - v2a;
    // 2 段目 HPF
    const v3b = side1 - s2Ic2;
    const v1b = a1 * s2Ic1 + a2 * v3b;
    const v2b = s2Ic2 + a2 * s2Ic1 + a3 * v3b;
    s2Ic1 = 2 * v1b - s2Ic1;
    s2Ic2 = 2 * v2b - s2Ic2;
    const sideOut = ftz(side1 - k * v1b - v2b);
    left[i] = mid + sideOut;
    right[i] = mid - sideOut;
  }
}

/** Mid/Side でステレオ幅を調整する（0=モノ、1=不変、>1=ワイド）。 */
export function stereoWidth(left: Float32Array, right: Float32Array, width: number): void {
  const length = Math.min(left.length, right.length);
  const w = Math.max(0, width);
  if (Math.abs(w - 1) < 1e-6) return;
  for (let i = 0; i < length; i++) {
    const l = left[i]!;
    const r = right[i]!;
    const mid = 0.5 * (l + r);
    const side = 0.5 * (l - r) * w;
    left[i] = mid + side;
    right[i] = mid - side;
  }
}

/** バス用ステレオ・ソフトクリッパー（`ceiling * tanh((x * drive) / ceiling)`）。 */
export function softClipStereo(
  left: Float32Array,
  right: Float32Array,
  drive: number,
  ceiling = 0.98,
): void {
  const length = Math.min(left.length, right.length);
  const d = Math.max(0.01, drive);
  const ceil = Math.max(0.05, ceiling);
  let maxAbs = 0;
  for (let i = 0; i < length; i++) {
    const al = Math.abs(left[i]!);
    const ar = Math.abs(right[i]!);
    if (al > maxAbs) maxAbs = al;
    if (ar > maxAbs) maxAbs = ar;
  }
  if (d <= 1 && maxAbs <= ceil) return;
  const invCeil = 1 / ceil;
  const scale = d * invCeil;
  for (let i = 0; i < length; i++) {
    left[i] = ceil * Math.tanh(left[i]! * scale);
    right[i] = ceil * Math.tanh(right[i]! * scale);
  }
}

/** RBJ バイカッドのハイシェルフフィルタ（ステレオ・インプレース）。 */
export function highShelfStereo(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  freqHz: number,
  gainDb: number,
): void {
  if (Math.abs(gainDb) < 1e-3) return;
  const fc = Math.max(200, Math.min(sampleRate * 0.44, freqHz));
  const A = 10 ** (gainDb / 40);
  const w0 = (2 * Math.PI * fc) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = (sinW0 / 2) * Math.SQRT2; // S = 1
  const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
  const b0 = A * (A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha);
  const b1 = -2 * A * (A - 1 + (A + 1) * cosW0);
  const b2 = A * (A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha);
  const a0 = A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha;
  const a1 = 2 * (A - 1 - (A + 1) * cosW0);
  const a2 = A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha;
  const c0 = b0 / a0;
  const c1 = b1 / a0;
  const c2 = b2 / a0;
  const d1 = a1 / a0;
  const d2 = a2 / a0;

  const filter = (wave: Float32Array): void => {
    let x1 = 0;
    let x2 = 0;
    let y1 = 0;
    let y2 = 0;
    for (let i = 0; i < wave.length; i++) {
      const x = wave[i]!;
      const y = ftz(c0 * x + c1 * x1 + c2 * x2 - d1 * y1 - d2 * y2);
      x2 = x1;
      x1 = x;
      y2 = y1;
      y1 = y;
      wave[i] = y;
    }
  };
  filter(left);
  filter(right);
}

/**
 * ステレオリンク先読みブリックウォール・リミッター（インプレース）。
 * 単調減少デキューで先読み窓の最大ピークを O(N) で求め、出力絶対値を ceiling 以下に保つ。
 */
export function lookaheadLimiter(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  opts: { ceiling?: number; lookaheadMs?: number; releaseMs?: number; inputGainDb?: number } = {},
): void {
  const length = Math.min(left.length, right.length);
  if (length === 0) return;
  const ceiling = Math.max(0.05, Math.min(1, opts.ceiling ?? 0.94));
  const lookaheadSamples = Math.max(1, Math.round(((opts.lookaheadMs ?? 4) / 1000) * sampleRate));
  const releaseTau = Math.max(0.005, (opts.releaseMs ?? 70) / 1000);
  const releaseCoef = Math.exp(-1 / Math.max(1, releaseTau * sampleRate));
  const attackAlpha = 1 / lookaheadSamples;
  const inGain = 10 ** ((opts.inputGainDb ?? 0) / 20);

  // 入力ゲイン適用と NaN ガード
  const peaks = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const l = Number.isFinite(left[i]) ? left[i]! * inGain : 0;
    const r = Number.isFinite(right[i]) ? right[i]! * inGain : 0;
    left[i] = l;
    right[i] = r;
    const al = Math.abs(l);
    const ar = Math.abs(r);
    peaks[i] = al > ar ? al : ar;
  }

  // 単調デキューで [i, i + lookaheadSamples) の最大値を O(N) 算出
  const deque = new Int32Array(length);
  let head = 0;
  let tail = 0;
  let writeIdx = 0;
  const targetGains = new Float32Array(length);
  const win = lookaheadSamples;
  for (let i = 0; i < length + win - 1; i++) {
    if (i < length) {
      const val = peaks[i]!;
      while (tail > head && peaks[deque[tail - 1]!]! <= val) tail--;
      deque[tail++] = i;
    }
    if (i >= win - 1) {
      const start = writeIdx;
      while (tail > head && deque[head]! < start) head++;
      const maxPeak = tail > head ? peaks[deque[head]!]! : 0;
      targetGains[start] = maxPeak > ceiling ? ceiling / Math.max(1e-9, maxPeak) : 1;
      writeIdx++;
    }
  }

  // スムーズアタック（即時安全ガード付き）+ 指数リリース
  let envGain = 1;
  for (let i = 0; i < length; i++) {
    const desired = targetGains[i]!;
    if (desired < envGain) {
      envGain += (desired - envGain) * attackAlpha;
    } else {
      envGain = desired + (envGain - desired) * releaseCoef;
    }
    const instPeak = peaks[i]!;
    const safeGain = instPeak * envGain > ceiling ? ceiling / Math.max(1e-9, instPeak) : envGain;
    left[i] = left[i]! * safeGain;
    right[i] = right[i]! * safeGain;
  }
}

/**
 * テープ風ピンポンディレイ。
 * フィードバック経路に 350Hz HPF（低域濁り防止）・3.2kHz LPF（温かい減衰）・
 * 微細なワウ揺れ（線形補間）を通す。ウェットのみ返す。
 */
export function tapePingPongDelay(
  input: Float32Array,
  sampleRate: number,
  delaySec: number,
  opts: {
    feedback?: number;
    lowCutHz?: number;
    highCutHz?: number;
    wowDepthMs?: number;
    wowRateHz?: number;
  } = {},
): StereoWave {
  const length = input.length;
  const feedback = Math.max(0, Math.min(0.88, opts.feedback ?? 0.42));
  const lowCutHz = Math.max(20, Math.min(sampleRate * 0.4, opts.lowCutHz ?? 350));
  const highCutHz = Math.max(400, Math.min(sampleRate * 0.42, opts.highCutHz ?? 3200));
  const wowDepthSamples = ((opts.wowDepthMs ?? 0.35) / 1000) * sampleRate;
  const wowInc = (2 * Math.PI * (opts.wowRateHz ?? 0.45)) / sampleRate;

  const baseDelay = Math.max(8, Math.round(delaySec * sampleRate));
  const size = baseDelay + Math.ceil(wowDepthSamples) + 4;
  const bufL = new Float32Array(size);
  const bufR = new Float32Array(size);
  const left = new Float32Array(length);
  const right = new Float32Array(length);

  const lpAlpha = 1 - Math.exp((-2 * Math.PI * highCutHz) / sampleRate);
  const hpRc = 1 / (2 * Math.PI * lowCutHz);
  const hpAlpha = hpRc / (hpRc + 1 / sampleRate);

  const readTape = (buf: Float32Array, wPtr: number, delay: number): number => {
    let pos = wPtr - delay;
    while (pos < 0) pos += size;
    let i0 = pos | 0;
    const frac = pos - i0;
    if (i0 >= size) i0 -= size;
    const i1 = i0 + 1 === size ? 0 : i0 + 1;
    return buf[i0]! + frac * (buf[i1]! - buf[i0]!);
  };

  let wPtr = 0;
  let wowPhase = 0;
  let lpL = 0; let lpR = 0;
  let hpPrevXL = 0; let hpPrevYL = 0;
  let hpPrevXR = 0; let hpPrevYR = 0;

  for (let i = 0; i < length; i++) {
    const wow = Math.sin(wowPhase) * wowDepthSamples;
    wowPhase += wowInc;
    if (wowPhase >= 2 * Math.PI) wowPhase -= 2 * Math.PI;
    const dL = Math.max(2, Math.min(size - 2, baseDelay + wow));
    const dR = Math.max(2, Math.min(size - 2, baseDelay - wow));

    const outL = readTape(bufL, wPtr, dL);
    const outR = readTape(bufR, wPtr, dR);
    left[i] = outL;
    right[i] = outR;

    // クロスフィードバック経路の LP → HP（テープの温かい丸みと低域整理）
    lpL = ftz(lpL + (outR - lpL) * lpAlpha);
    const fbL = ftz(hpAlpha * (hpPrevYL + lpL - hpPrevXL));
    hpPrevXL = lpL; hpPrevYL = fbL;

    lpR = ftz(lpR + (outL - lpR) * lpAlpha);
    const fbR = ftz(hpAlpha * (hpPrevYR + lpR - hpPrevXR));
    hpPrevXR = lpR; hpPrevYR = fbR;

    bufL[wPtr] = ftz(input[i]! + fbL * feedback);
    bufR[wPtr] = ftz(fbR * feedback);
    wPtr = wPtr + 1 === size ? 0 : wPtr + 1;
  }
  return { left, right };
}

/**
 * 帯域別サイドチェイン（インプレース）。
 * 1 次厳密相補分割（`lp + hp === x`）で低域サブだけを深く抜き、中高域の Reese は浅く抜く。
 * `scGain` は 0..1 の正規化サイドチェインカーブ（1 = 無減衰、0 = 最大ダッキング）。
 */
export function applyBandSplitSidechain(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  scGain: Float32Array,
  opts: { splitHz: number; lowDepth: number; highDepth: number },
): void {
  const length = Math.min(left.length, right.length, scGain.length);
  if (length === 0) return;
  const fc = Math.max(30, Math.min(sampleRate * 0.25, opts.splitHz));
  const alpha = 1 - Math.exp((-2 * Math.PI * fc) / sampleRate);
  const lowDepth = Math.max(0, Math.min(0.98, opts.lowDepth));
  const highDepth = Math.max(0, Math.min(0.98, opts.highDepth));
  let lpL = 0;
  let lpR = 0;
  for (let i = 0; i < length; i++) {
    const xL = left[i]!;
    const xR = right[i]!;
    lpL = ftz(lpL + (xL - lpL) * alpha);
    lpR = ftz(lpR + (xR - lpR) * alpha);
    const hpL = xL - lpL;
    const hpR = xR - lpR;
    const duckEnv = 1 - Math.max(0, Math.min(1, scGain[i]!));
    const gLow = 1 - lowDepth * duckEnv;
    const gHigh = 1 - highDepth * duckEnv;
    left[i] = lpL * gLow + hpL * gHigh;
    right[i] = lpR * gLow + hpR * gHigh;
  }
}

/**
 * 極薄のオーガニック・ステレオアンビエンス（決定論ピンクノイズ・帯域制限）。
 * デジタルの無菌室感を消してスタジオ／テープの空気感を足す。
 */
export function addOrganicAmbience(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  levelDb = -39,
  seed = 0x7a9e_1337,
): void {
  const length = Math.min(left.length, right.length);
  if (length === 0) return;
  const amp = 10 ** (levelDb / 20);
  const rng = new Xoshiro128(seed);
  const lpAlpha = 1 - Math.exp((-2 * Math.PI * 6500) / sampleRate);
  const hpRc = 1 / (2 * Math.PI * 250);
  const hpAlpha = hpRc / (hpRc + 1 / sampleRate);

  const gen = (out: Float32Array): void => {
    let b0 = 0; let b1 = 0; let b2 = 0; let b3 = 0; let b4 = 0; let b5 = 0; let b6 = 0;
    let lp = 0;
    let hpPrevX = 0; let hpPrevY = 0;
    for (let i = 0; i < length; i++) {
      const white = (rng.nextUint32() / 4294967296) * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
      b6 = white * 0.115926;
      lp += (pink - lp) * lpAlpha;
      const hp = hpAlpha * (hpPrevY + lp - hpPrevX);
      hpPrevX = lp; hpPrevY = hp;
      out[i] = out[i]! + hp * amp;
    }
  };
  gen(left);
  gen(right);
}
