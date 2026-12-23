/**
 * 内蔵 VA / FM ポリフォニック・ステレオシンセエンジン（外部依存ゼロ・決定論）。
 *
 * 現代 Liquid DnB で「着メロ・90s ゲーム音源感」を消すための構成:
 * - PolyBLEP 帯域制限オシレータ（sine / triangle / saw / pulse）+ PWM
 * - 控えめな 2op FM（DX7 臭を抑え、フェルト Rhodes の丸い倍音艶に限定）
 * - ステレオ・ユニゾン（最大 7 ボイス・対称デチューン＋黄金比位相オフセット）
 * - パッチ単位 octaveShift（高音域 C5〜E6 の旋律を艶のある中音域へ落とす）
 * - 24dB/oct（4 極カスケード TPT SVF）フィルタで生鋸波のギラつきを滑らかに丸める
 * - ベース専用 Sub レイヤー（subFoldHz で常に [40, 82] Hz のスイートスポットへ畳み込み）
 * - 並列フォルマント BPF（エアリーなボーカル質感）・息遣いノイズ・ステレオオートパン
 */

import { glideDurationSec } from '../core/music/glide.js';
import type { SynthPatchId } from '../core/music/types.js';
import type { SvfMode } from './effects.js';
import { midiFreq } from './pitch.js';
import type { StereoWave } from './stage.js';

export type OscWave = 'sine' | 'triangle' | 'saw' | 'pulse';

export interface SynthPatchDef {
  id: SynthPatchId;
  label: string;
  wave: OscWave;
  /** パッチ単位のオクターブシフト（例: -1 で 1 オクターブ下げて中音域の艶を出す）。 */
  octaveShift?: number;
  /** pulse 波形時の基準デューティ（0.1..0.9）。 */
  pulseWidth?: number;
  /** PWM の LFO 深さ。 */
  pwmDepth?: number;
  /** 2op FM の変調比（指定時に FM を有効化）。 */
  fmRatio?: number;
  /** 2op FM の最大変調指数。 */
  fmIndex?: number;
  /** 2op FM 変調エンベロープ減衰（秒）。 */
  fmDecaySec?: number;
  /** ユニゾン・ボイス数（1..7）。 */
  unison: number;
  /** ユニゾン全体の最大デチューン幅（セント）。 */
  detuneCents: number;
  /** ユニゾンのステレオ広がり（0..1）。 */
  stereoSpread: number;
  /** ベース／厚みのサブオシレータ混合量（0=無し）。フィルタ非経由・完全モノラル。 */
  subMix?: number;
  /** サブのオクターブオフセット（subFoldHz 指定時は畳み込みが優先）。 */
  subOctave?: number;
  /** サブ周波数を自動でこの帯域（Hz）へオクターブ畳み込みする。 */
  subFoldHz?: readonly [number, number];
  /** サブの極薄 2 次倍音量（小口径スピーカーで聴こえやすくする）。 */
  subHarmonic2?: number;
  /** メインユニゾン層に掛ける 1 次 HPF（Hz）。サブと低域を分離する。 */
  midHighpassHz?: number;
  /** メインユニゾン層に掛ける軽い tanh ドライブ（倍、1=素通し）。 */
  midDrive?: number;
  /** フィルタモード。 */
  filterMode: SvfMode;
  /** フィルタ極数（2=12dB/oct、4=24dB/oct の滑らかな現代 LP）。 */
  filterPoles?: 2 | 4;
  /** 基準カットオフ（Hz）。 */
  cutoffHz: number;
  /** フィルタレゾナンス Q（0.5..6）。 */
  q: number;
  /** ノート周波数への追従度（0..1）。MIDI 60 を基準とする。 */
  keyTrack: number;
  /** フィルタエンベロープの加算量（Hz）。 */
  filterEnvHz: number;
  /** フィルタエンベロープの減衰時間（秒）。 */
  filterDecaySec: number;
  /** フィルタエンベロープのサステイン（0..1）。 */
  filterSustain: number;
  /** テンポ同期 LFO の周期（拍）。0 または省略で無効。 */
  lfoRateBeats?: number;
  /** テンポ同期 LFO のカットオフ揺れ幅（Hz）。 */
  lfoFilterHz?: number;
  /** 音量 ADSR（秒・サステイン 0..1）。 */
  attackSec: number;
  decaySec: number;
  sustain: number;
  releaseSec: number;
  /** パッチ基準ゲイン。 */
  gain: number;
  /** デフォルトのポルタメント時間（秒）。省略時は glideDurationSec。 */
  defaultGlideSec?: number;
  /** オクターブ上のサイン層混合量（0..1）。 */
  octaveLayerMix?: number;
  /** ノートオン時に重ねる短い打鍵ノイズ量（0..1）。 */
  clickNoise?: number;
  /** 並列フォルマント BPF の中心周波数ペア（ボーカル質感用）。 */
  formantHz?: readonly [number, number];
  /** フォルマントの到達先周波数ペア（音符の経過 0..0.9s で Ooh → Ah モーフィング）。 */
  formantEndHz?: readonly [number, number];
  /** 立ち上がり遅めのピッチビブラート（Hz / セント / 開始遅延秒）。 */
  vibratoHz?: number;
  vibratoCents?: number;
  vibratoDelaySec?: number;
  /** 持続する帯域制限ノイズ（2.5k〜6kHz）によるエア感・息遣い（0..0.2）。 */
  breathNoise?: number;
  /** ステレオ・オートパン（Rhodes トレモロ等）の周波数（Hz）。 */
  tremoloHz?: number;
  /** ステレオ・オートパンの深さ（0..0.5）。 */
  tremoloDepth?: number;
}

export const SYNTH_PATCHES: Record<SynthPatchId, SynthPatchDef> = {
  fmEp: {
    id: 'fmEp',
    label: 'モダン・フェルト Rhodes',
    wave: 'sine',
    octaveShift: -1,
    fmRatio: 2.0,
    fmIndex: 0.38,
    fmDecaySec: 0.22,
    unison: 2,
    detuneCents: 3.5,
    stereoSpread: 0.45,
    filterMode: 'lp',
    filterPoles: 4,
    cutoffHz: 1850,
    q: 0.65,
    keyTrack: 0.4,
    filterEnvHz: 1400,
    filterDecaySec: 0.25,
    filterSustain: 0.12,
    attackSec: 0.008,
    decaySec: 1.35,
    sustain: 0.30,
    releaseSec: 0.48,
    gain: 0.46,
    clickNoise: 0.025,
    tremoloHz: 3.2,
    tremoloDepth: 0.16,
  },
  liquidPluck: {
    id: 'liquidPluck',
    label: 'ディーププラック',
    wave: 'saw',
    octaveShift: -1,
    unison: 5,
    detuneCents: 13,
    stereoSpread: 0.72,
    filterMode: 'lp',
    filterPoles: 4,
    cutoffHz: 380,
    q: 0.75,
    keyTrack: 0.45,
    filterEnvHz: 2100,
    filterDecaySec: 0.24,
    filterSustain: 0.04,
    attackSec: 0.004,
    decaySec: 0.52,
    sustain: 0.12,
    releaseSec: 0.36,
    gain: 0.36,
  },
  glassBell: {
    id: 'glassBell',
    label: 'クリスタルベル',
    wave: 'sine',
    fmRatio: 3.0,
    fmIndex: 0.65,
    fmDecaySec: 0.25,
    unison: 2,
    detuneCents: 5,
    stereoSpread: 0.55,
    filterMode: 'lp',
    filterPoles: 4,
    cutoffHz: 4200,
    q: 0.65,
    keyTrack: 0.3,
    filterEnvHz: 1800,
    filterDecaySec: 0.28,
    filterSustain: 0.15,
    attackSec: 0.004,
    decaySec: 0.95,
    sustain: 0.14,
    releaseSec: 0.65,
    gain: 0.30,
  },
  vocalAir: {
    id: 'vocalAir',
    label: 'エアリー・ボーカル',
    wave: 'saw',
    octaveShift: -1,
    unison: 5,
    detuneCents: 14,
    stereoSpread: 0.78,
    filterMode: 'lp',
    filterPoles: 4,
    cutoffHz: 1450,
    q: 0.7,
    keyTrack: 0.3,
    filterEnvHz: 820,
    filterDecaySec: 0.45,
    filterSustain: 0.35,
    // Ooh → Ah の滑らかなフォルマントモーフィング + 立ち上がり遅めの微細ビブラート
    formantHz: [420, 920],
    formantEndHz: [680, 1380],
    vibratoHz: 5.2,
    vibratoCents: 12,
    vibratoDelaySec: 0.18,
    breathNoise: 0.045,
    attackSec: 0.065,
    decaySec: 0.65,
    sustain: 0.72,
    releaseSec: 0.85,
    gain: 0.34,
  },
  supersawLead: {
    id: 'supersawLead',
    label: 'モダン・スーパーソー',
    wave: 'saw',
    octaveShift: -1,
    unison: 7,
    detuneCents: 20,
    stereoSpread: 0.92,
    filterMode: 'lp',
    filterPoles: 4,
    cutoffHz: 2800,
    q: 0.75,
    keyTrack: 0.35,
    filterEnvHz: 2200,
    filterDecaySec: 0.22,
    filterSustain: 0.45,
    attackSec: 0.010,
    decaySec: 0.28,
    sustain: 0.80,
    releaseSec: 0.28,
    gain: 0.32,
  },
  softSquare: {
    id: 'softSquare',
    label: 'ソフト PWM リード',
    wave: 'pulse',
    octaveShift: -1,
    pulseWidth: 0.44,
    pwmDepth: 0.14,
    unison: 3,
    detuneCents: 8,
    stereoSpread: 0.48,
    filterMode: 'lp',
    filterPoles: 4,
    cutoffHz: 1600,
    q: 0.72,
    keyTrack: 0.4,
    filterEnvHz: 1100,
    filterDecaySec: 0.24,
    filterSustain: 0.30,
    lfoRateBeats: 4,
    lfoFilterHz: 180,
    attackSec: 0.016,
    decaySec: 0.26,
    sustain: 0.70,
    releaseSec: 0.32,
    gain: 0.32,
  },
  brassLead: {
    id: 'brassLead',
    label: 'モダン・シンセブラス',
    wave: 'saw',
    octaveShift: -1,
    unison: 5,
    detuneCents: 13,
    stereoSpread: 0.65,
    filterMode: 'lp',
    filterPoles: 4,
    cutoffHz: 750,
    q: 1.05,
    keyTrack: 0.4,
    filterEnvHz: 3200,
    filterDecaySec: 0.28,
    filterSustain: 0.42,
    attackSec: 0.028,
    decaySec: 0.30,
    sustain: 0.76,
    releaseSec: 0.24,
    gain: 0.34,
  },
  acidLead: {
    id: 'acidLead',
    label: 'アシッドリード',
    wave: 'saw',
    octaveShift: -1,
    unison: 1,
    detuneCents: 0,
    stereoSpread: 0.15,
    midDrive: 1.65,
    filterMode: 'lp',
    filterPoles: 4,
    cutoffHz: 520,
    q: 2.8,
    keyTrack: 0.5,
    filterEnvHz: 3000,
    filterDecaySec: 0.18,
    filterSustain: 0.12,
    attackSec: 0.003,
    decaySec: 0.24,
    sustain: 0.52,
    releaseSec: 0.16,
    gain: 0.34,
  },
  nylonPluck: {
    id: 'nylonPluck',
    label: 'ナイロンプラック',
    wave: 'triangle',
    octaveShift: -1,
    unison: 2,
    detuneCents: 3.5,
    stereoSpread: 0.35,
    octaveLayerMix: 0.14,
    filterMode: 'lp',
    filterPoles: 4,
    cutoffHz: 950,
    q: 0.7,
    keyTrack: 0.5,
    filterEnvHz: 2400,
    filterDecaySec: 0.16,
    filterSustain: 0.04,
    attackSec: 0.004,
    decaySec: 0.62,
    sustain: 0.08,
    releaseSec: 0.32,
    gain: 0.42,
    clickNoise: 0.04,
  },
  warmPad: {
    id: 'warmPad',
    label: 'シネマティック・ウォームパッド',
    wave: 'saw',
    unison: 5,
    detuneCents: 16,
    stereoSpread: 0.92,
    midHighpassHz: 140,
    filterMode: 'lp',
    filterPoles: 4,
    cutoffHz: 740,
    q: 0.65,
    keyTrack: 0.22,
    filterEnvHz: 460,
    filterDecaySec: 1.1,
    filterSustain: 0.42,
    lfoRateBeats: 8,
    lfoFilterHz: 190,
    breathNoise: 0.018,
    attackSec: 0.40,
    decaySec: 0.80,
    sustain: 0.80,
    releaseSec: 1.15,
    gain: 0.22,
  },
  airPad: {
    id: 'airPad',
    label: 'シマー・エアパッド',
    wave: 'saw',
    unison: 5,
    detuneCents: 19,
    stereoSpread: 0.96,
    octaveLayerMix: 0.22,
    midHighpassHz: 220,
    filterMode: 'lp',
    filterPoles: 4,
    cutoffHz: 2100,
    q: 0.65,
    keyTrack: 0.18,
    filterEnvHz: 820,
    filterDecaySec: 0.95,
    filterSustain: 0.50,
    lfoRateBeats: 8,
    lfoFilterHz: 320,
    breathNoise: 0.03,
    attackSec: 0.45,
    decaySec: 0.75,
    sustain: 0.76,
    releaseSec: 1.25,
    gain: 0.18,
  },
  epChord: {
    id: 'epChord',
    label: 'ウォーム EP コード',
    wave: 'sine',
    fmRatio: 2.0,
    fmIndex: 0.32,
    fmDecaySec: 0.18,
    unison: 2,
    detuneCents: 4.5,
    stereoSpread: 0.55,
    filterMode: 'lp',
    filterPoles: 4,
    cutoffHz: 1650,
    q: 0.68,
    keyTrack: 0.38,
    filterEnvHz: 950,
    filterDecaySec: 0.20,
    filterSustain: 0.18,
    attackSec: 0.010,
    decaySec: 0.65,
    sustain: 0.25,
    releaseSec: 0.35,
    gain: 0.32,
    tremoloHz: 2.8,
    tremoloDepth: 0.10,
  },
  organStab: {
    id: 'organStab',
    label: 'ディープ・オルガンスタブ',
    wave: 'pulse',
    pulseWidth: 0.34,
    fmRatio: 2.0,
    fmIndex: 0.28,
    fmDecaySec: 0.14,
    unison: 3,
    detuneCents: 9,
    stereoSpread: 0.62,
    octaveLayerMix: 0.18,
    filterMode: 'lp',
    filterPoles: 4,
    cutoffHz: 1750,
    q: 0.78,
    keyTrack: 0.32,
    filterEnvHz: 1400,
    filterDecaySec: 0.14,
    filterSustain: 0.22,
    attackSec: 0.006,
    decaySec: 0.28,
    sustain: 0.32,
    releaseSec: 0.18,
    gain: 0.26,
  },
  liquidReese: {
    id: 'liquidReese',
    label: 'モダン Liquid Reese',
    wave: 'saw',
    unison: 5,
    detuneCents: 15,
    stereoSpread: 0.86,
    // 完全モノラル Sine サブ（40〜82Hz 畳み込み）+ 115Hz HPF 済みステレオ Saw ミッド。
    subMix: 0.92,
    subFoldHz: [40, 82],
    subHarmonic2: 0.15,
    midHighpassHz: 115,
    midDrive: 1.35,
    filterMode: 'lp',
    filterPoles: 4,
    cutoffHz: 390,
    q: 0.82,
    keyTrack: 0.22,
    filterEnvHz: 180,
    filterDecaySec: 0.45,
    filterSustain: 0.25,
    // ワブルにならない上品な 2 小節呼吸。
    lfoRateBeats: 8,
    lfoFilterHz: 85,
    attackSec: 0.010,
    decaySec: 0.24,
    sustain: 0.94,
    releaseSec: 0.16,
    gain: 0.44,
    defaultGlideSec: 0.055,
  },
  pureSub: {
    id: 'pureSub',
    label: 'ピュアサブベース',
    wave: 'sine',
    unison: 1,
    detuneCents: 0,
    stereoSpread: 0,
    subMix: 0.92,
    subFoldHz: [40, 82],
    subHarmonic2: 0.12,
    midHighpassHz: 120,
    filterMode: 'lp',
    filterPoles: 2,
    cutoffHz: 240,
    q: 0.707,
    keyTrack: 0,
    filterEnvHz: 0,
    filterDecaySec: 0.2,
    filterSustain: 0,
    attackSec: 0.008,
    decaySec: 0.15,
    sustain: 0.95,
    releaseSec: 0.14,
    gain: 0.46,
    defaultGlideSec: 0.05,
  },
  punchSynthBass: {
    id: 'punchSynthBass',
    label: 'パンチシンセベース',
    wave: 'saw',
    unison: 3,
    detuneCents: 11,
    stereoSpread: 0.35,
    subMix: 0.72,
    subFoldHz: [40, 82],
    subHarmonic2: 0.10,
    midHighpassHz: 95,
    midDrive: 1.4,
    filterMode: 'lp',
    filterPoles: 4,
    cutoffHz: 290,
    q: 1.05,
    keyTrack: 0.32,
    filterEnvHz: 1900,
    filterDecaySec: 0.15,
    filterSustain: 0.12,
    attackSec: 0.004,
    decaySec: 0.24,
    sustain: 0.72,
    releaseSec: 0.12,
    gain: 0.42,
  },
  fingerBass: {
    id: 'fingerBass',
    label: 'ウォームベース',
    wave: 'triangle',
    unison: 2,
    detuneCents: 5,
    stereoSpread: 0.2,
    subMix: 0.60,
    subFoldHz: [42, 92],
    midHighpassHz: 90,
    midDrive: 1.2,
    filterMode: 'lp',
    filterPoles: 4,
    cutoffHz: 580,
    q: 0.78,
    keyTrack: 0.4,
    filterEnvHz: 850,
    filterDecaySec: 0.18,
    filterSustain: 0.15,
    attackSec: 0.005,
    decaySec: 0.38,
    sustain: 0.58,
    releaseSec: 0.14,
    gain: 0.42,
  },
  tubaBass: {
    id: 'tubaBass',
    label: 'ソフトブラスベース',
    wave: 'saw',
    unison: 2,
    detuneCents: 7,
    stereoSpread: 0.25,
    subMix: 0.48,
    subOctave: 0,
    filterMode: 'lp',
    filterPoles: 4,
    cutoffHz: 380,
    q: 0.85,
    keyTrack: 0.28,
    filterEnvHz: 550,
    filterDecaySec: 0.24,
    filterSustain: 0.35,
    attackSec: 0.024,
    decaySec: 0.26,
    sustain: 0.76,
    releaseSec: 0.18,
    gain: 0.40,
  },
};

export const SYNTH_PATCH_LABELS: Record<SynthPatchId, string> = Object.fromEntries(
  (Object.keys(SYNTH_PATCHES) as SynthPatchId[]).map((id) => [id, SYNTH_PATCHES[id].label]),
) as Record<SynthPatchId, string>;

export interface SynthNote {
  patch: SynthPatchId;
  midi: number;
  /** 1..127 */
  velocity: number;
  startSec: number;
  durSec: number;
  /** パート別ミックス係数。 */
  gain: number;
  /** ポルタメント: 開始時にこの MIDI ノートから滑って入る。 */
  glideFromMidi?: number;
}

const TWO_PI = Math.PI * 2;
const GOLDEN_PHASE = 0.61803398875;

/** PolyBLEP 残差（Saw / Pulse の折り返しノイズを軽量に抑制）。 */
function polyBlep(t: number, dt: number): number {
  if (t < dt) {
    const x = t / dt;
    return x + x - x * x - 1;
  }
  if (t > 1 - dt) {
    const x = (t - 1) / dt;
    return x * x + x + x + 1;
  }
  return 0;
}

/** 決定論的な簡易ホワイトノイズ（-1..1）。 */
function hashNoise(seed: number): number {
  let x = (seed | 0) ^ 0x9e3779b9;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return ((x ^ (x >>> 16)) >>> 0) / 2147483648 - 1;
}

/** サブ周波数を指定 Hz 帯へオクターブ畳み込みする。 */
function foldFreqToRange(freqHz: number, range: readonly [number, number]): number {
  let f = Math.max(10, freqHz);
  while (f < range[0]) f *= 2;
  while (f > range[1]) f *= 0.5;
  return f;
}

/** 単一ボイス波形生成。 */
function oscSample(
  wave: OscWave,
  phase: number,
  dt: number,
  pw: number,
  fmMod: number,
): number {
  if (wave === 'sine') return Math.sin(TWO_PI * phase + fmMod);
  if (wave === 'saw') {
    const raw = 2 * phase - 1 - polyBlep(phase, dt);
    return fmMod !== 0 ? raw * 0.85 + Math.sin(TWO_PI * phase + fmMod) * 0.15 : raw;
  }
  if (wave === 'pulse') {
    const p2 = phase + pw >= 1 ? phase + pw - 1 : phase + pw;
    return (phase < pw ? 1 : -1) + polyBlep(phase, dt) - polyBlep(p2, dt);
  }
  return phase < 0.5 ? 4 * phase - 1 : 3 - 4 * phase;
}

/**
 * ノート列をステレオ PCM ステムへオフライン合成する。
 * sendWeight 指定時は、音価比例などのリバーブセンドステムを 1 パスで同時出力する。
 */
export function renderSynthStems(
  notes: readonly SynthNote[],
  sampleRate: number,
  totalSec: number,
  options: {
    spb?: number;
    energyAtSample?: (sampleIndex: number) => number;
    sendWeight?: (note: SynthNote) => number;
  } = {},
): { main: StereoWave; send: StereoWave } {
  const length = Math.max(0, Math.ceil(totalSec * sampleRate));
  const mainL = new Float32Array(length);
  const mainR = new Float32Array(length);
  const sendL = new Float32Array(options.sendWeight ? length : 0);
  const sendR = new Float32Array(options.sendWeight ? length : 0);
  const spb = Math.max(0.1, options.spb ?? 0.35);
  const maxCutoff = sampleRate * 0.42;
  const invSr = 1 / sampleRate;
  const energyFactors = [0.76, 0.88, 1.0, 1.15, 1.32] as const;

  for (let noteIdx = 0; noteIdx < notes.length; noteIdx++) {
    const note = notes[noteIdx]!;
    const patch = SYNTH_PATCHES[note.patch];
    const startIndex = Math.max(0, Math.floor(note.startSec * sampleRate));
    if (startIndex >= length) continue;
    const attack = Math.max(0.002, patch.attackSec);
    const decay = Math.max(0.005, patch.decaySec);
    const release = Math.max(0.008, patch.releaseSec);
    const releaseStartIndex = Math.min(length, Math.floor((note.startSec + note.durSec) * sampleRate));
    const endIndex = Math.min(length, Math.floor((note.startSec + note.durSec + release + 0.05) * sampleRate));
    if (endIndex <= startIndex) continue;

    const vel = Math.max(0.05, Math.min(1, note.velocity / 127));
    const velGain = vel ** 1.5;
    const ampScale = patch.gain * velGain * note.gain;
    const noteSend = options.sendWeight ? options.sendWeight(note) : 0;

    const shiftSemis = (patch.octaveShift ?? 0) * 12;
    const effectiveMidi = Math.max(12, Math.min(108, note.midi + shiftSemis));
    const baseFreq = midiFreq(effectiveMidi);
    const glideCents = note.glideFromMidi !== undefined ? (note.glideFromMidi - note.midi) * 100 : 0;
    const glideSec = glideCents !== 0 ? (patch.defaultGlideSec ?? glideDurationSec(note.durSec)) : 0;
    const glideSamples = glideSec > 0 ? Math.max(1, Math.floor(glideSec * sampleRate)) : 0;
    let glideMul = glideSamples > 0 ? 2 ** (glideCents / 1200) : 1;

    // ユニゾン設定（対称デチューン・対称パン・決定論初期位相）
    const unison = Math.max(1, Math.min(7, patch.unison));
    const phases = new Float64Array(unison);
    const detuneMuls = new Float64Array(unison);
    const panL = new Float32Array(unison);
    const panR = new Float32Array(unison);
    const uniNorm = 1 / Math.sqrt(unison);
    const seedBase = Math.imul(noteIdx + 1, 2654435761) + Math.imul(note.midi + 17, 40503);
    for (let u = 0; u < unison; u++) {
      const pos = unison === 1 ? 0 : (u / (unison - 1)) * 2 - 1;
      detuneMuls[u] = 2 ** (((pos * patch.detuneCents) / 2) / 1200);
      const pan = pos * patch.stereoSpread;
      const angle = (pan + 1) * (Math.PI / 4);
      panL[u] = Math.cos(angle) * uniNorm;
      panR[u] = Math.sin(angle) * uniNorm;
      phases[u] = ((((u * GOLDEN_PHASE) + ((seedBase & 1023) / 1024)) % 1) + 1) % 1;
    }

    // サブオシレータ（subFoldHz 指定時は自動でスイートスポットへ畳み込み）
    let subPhase = 0;
    let octPhase = (GOLDEN_PHASE * (noteIdx + 1)) % 1;
    let fmPhase = 0;
    const subRatio = patch.subFoldHz
      ? foldFreqToRange(baseFreq * (2 ** (patch.subOctave ?? -1)), patch.subFoldHz) / baseFreq
      : 2 ** (patch.subOctave ?? -1);
    const subMix = patch.subMix ?? 0;
    const subHarm2 = patch.subHarmonic2 ?? 0;
    const hasFm = patch.fmRatio !== undefined && patch.fmIndex !== undefined && patch.fmIndex > 0;
    const fmRatio = patch.fmRatio ?? 2;
    const fmIndex = patch.fmIndex ?? 0;
    const fmDecayInv = 1 / Math.max(0.01, patch.fmDecaySec ?? 0.25);
    const octMix = patch.octaveLayerMix ?? 0;
    const hasSub = subMix > 0;
    const midDrive = patch.midDrive ?? 1;
    const hasDrive = midDrive > 1.001;
    const hasMidHp = (patch.midHighpassHz ?? 0) > 10;
    const midHpAlpha = hasMidHp
      ? (1 / (TWO_PI * patch.midHighpassHz!)) / ((1 / (TWO_PI * patch.midHighpassHz!)) + invSr)
      : 0;
    let hpPrevXL = 0;
    let hpPrevYL = 0;
    let hpPrevXR = 0;
    let hpPrevYR = 0;

    // テンポ同期 LFO
    const hasLfo = (patch.lfoRateBeats ?? 0) > 0 && (patch.lfoFilterHz ?? 0) > 0;
    const lfoInc = hasLfo ? 1 / (patch.lfoRateBeats! * spb * sampleRate) : 0;
    let lfoPhase = (note.startSec / (Math.max(0.1, patch.lfoRateBeats ?? 4) * spb)) % 1;
    const basePw = patch.pulseWidth ?? 0.5;
    const pwmDepth = patch.pwmDepth ?? 0;
    const hasPwm = patch.wave === 'pulse' && pwmDepth > 0;

    // キートラック基準カットオフ & 2/4 極 TPT SVF
    const keyTrackMul = 2 ** (((effectiveMidi - 60) / 12) * patch.keyTrack);
    const baseCutoff = patch.cutoffHz * keyTrackMul;
    const filterEnvHz = patch.filterEnvHz * (0.45 + 0.55 * vel);
    const filterDecayInv = 1 / Math.max(0.01, patch.filterDecaySec);
    const is4Pole = patch.filterPoles === 4;
    const k = 1 / Math.max(0.5, Math.min(6.0, patch.q));
    const filterMode = patch.filterMode;
    let a1 = 0;
    let a2 = 0;
    let a3 = 0;
    let ic1L = 0;
    let ic2L = 0;
    let ic1R = 0;
    let ic2R = 0;
    let ic1L2 = 0;
    let ic2L2 = 0;
    let ic1R2 = 0;
    let ic2R2 = 0;

    // 並列フォルマント BPF（モーフィング対応: Ooh → Ah）
    const hasFormant = patch.formantHz !== undefined;
    const hasFormantMorph = hasFormant && patch.formantEndHz !== undefined;
    const fmtK = 1 / 3.2;
    let f1a1 = 0; let f1a2 = 0; let f1a3 = 0;
    let f2a1 = 0; let f2a2 = 0; let f2a3 = 0;
    let f1c1L = 0; let f1c2L = 0; let f1c1R = 0; let f1c2R = 0;
    let f2c1L = 0; let f2c2L = 0; let f2c1R = 0; let f2c2R = 0;
    const updateFormants = (morph: number): void => {
      const m = Math.max(0, Math.min(1, morph));
      const f1 = hasFormantMorph
        ? patch.formantHz![0] + (patch.formantEndHz![0] - patch.formantHz![0]) * m
        : patch.formantHz![0];
      const f2 = hasFormantMorph
        ? patch.formantHz![1] + (patch.formantEndHz![1] - patch.formantHz![1]) * m
        : patch.formantHz![1];
      const g1 = Math.tan((Math.PI * Math.min(maxCutoff, f1)) / sampleRate);
      f1a1 = 1 / (1 + g1 * (g1 + fmtK));
      f1a2 = g1 * f1a1;
      f1a3 = g1 * f1a2;
      const g2 = Math.tan((Math.PI * Math.min(maxCutoff, f2)) / sampleRate);
      f2a1 = 1 / (1 + g2 * (g2 + fmtK));
      f2a2 = g2 * f2a1;
      f2a3 = g2 * f2a2;
    };
    if (hasFormant) updateFormants(0);

    // 立ち上がり遅めのピッチビブラート
    const hasVibrato = (patch.vibratoHz ?? 0) > 0 && (patch.vibratoCents ?? 0) > 0;
    const vibDelay = patch.vibratoDelaySec ?? 0.18;
    const vibOmega = hasVibrato ? TWO_PI * patch.vibratoHz! : 0;
    let vibMul = 1;

    // 息遣い・エア感ノイズ（2.5k〜6kHz 帯域制限）
    const breathAmp = patch.breathNoise ?? 0;
    const hasBreath = breathAmp > 0;
    const brG = Math.tan((Math.PI * Math.min(maxCutoff, 3800)) / sampleRate);
    const brK = 1 / 1.1;
    const brA1 = 1 / (1 + brG * (brG + brK));
    const brA2 = brG * brA1;
    const brA3 = brG * brA2;
    let brC1L = 0; let brC2L = 0; let brC1R = 0; let brC2R = 0;

    // ステレオ・オートパン（Rhodes トレモロ）
    const tremDepth = patch.tremoloDepth ?? 0;
    const tremInc = (patch.tremoloHz ?? 0) > 0 ? (TWO_PI * patch.tremoloHz!) * invSr : 0;
    let tremPhase = (noteIdx * 0.7) % TWO_PI;

    const clickSamples = (patch.clickNoise ?? 0) > 0 ? Math.min(endIndex - startIndex, Math.round(0.008 * sampleRate)) : 0;
    const clickAmp = patch.clickNoise ?? 0;
    const decayRate = 1 / decay;
    const releaseDecayMul = Math.exp(-1 / Math.max(1, (release / 5) * sampleRate));
    let relEnv = 1;
    let ampEnvAtRelease = patch.sustain;
    let released = false;

    for (let i = startIndex; i < endIndex; i++) {
      const elapsed = i - startIndex;
      const t = elapsed * invSr;
      if (glideSamples > 0) {
        if (elapsed >= glideSamples) glideMul = 1;
        else if ((elapsed & 31) === 0) {
          glideMul = 2 ** ((glideCents * (1 - elapsed / glideSamples)) / 1200);
        }
      }
      if (hasVibrato && (elapsed & 31) === 0) {
        const vibFade = t <= vibDelay ? 0 : Math.min(1, (t - vibDelay) / 0.28);
        vibMul = vibFade > 0
          ? 2 ** ((Math.sin(vibOmega * (t - vibDelay)) * patch.vibratoCents! * vibFade) / 1200)
          : 1;
      }
      const freq = baseFreq * glideMul * vibMul;

      // 音量エンベロープ
      let env: number;
      if (i < releaseStartIndex) {
        if (t < attack) env = t / attack;
        else if (t < attack + decay) {
          const dtDecay = (t - attack) * decayRate;
          env = 1 + (patch.sustain - 1) * (1 - Math.exp(-dtDecay * 3.5));
        } else {
          env = patch.sustain;
        }
        ampEnvAtRelease = env;
      } else {
        if (!released) {
          released = true;
          relEnv = ampEnvAtRelease;
        }
        relEnv *= releaseDecayMul;
        env = relEnv;
        if (env < 0.00015) break;
      }

      // フィルタ係数更新（16サンプルごと・連続エネルギー線形補間 + フォルマントモーフィング）
      if ((elapsed & 15) === 0) {
        const fEnv = patch.filterSustain + (1 - patch.filterSustain) * Math.exp(-t * filterDecayInv * 3.0);
        const lfoVal = hasLfo ? Math.sin(TWO_PI * lfoPhase) * patch.lfoFilterHz! : 0;
        const rawE = options.energyAtSample ? options.energyAtSample(i) : 3;
        const clampedE = Math.max(1, Math.min(5, rawE)) - 1;
        const eLo = Math.floor(clampedE);
        const eHi = Math.min(4, eLo + 1);
        const eFrac = clampedE - eLo;
        const eFactor = energyFactors[eLo]! + (energyFactors[eHi]! - energyFactors[eLo]!) * eFrac;
        const fc = Math.max(40, Math.min(maxCutoff, (baseCutoff + filterEnvHz * fEnv + lfoVal) * eFactor));
        const g = Math.tan((Math.PI * fc) / sampleRate);
        a1 = 1 / (1 + g * (g + k));
        a2 = g * a1;
        a3 = g * a2;
        if (hasFormantMorph) updateFormants(Math.min(1, t / 0.9));
      }
      if (hasLfo) {
        lfoPhase += lfoInc;
        if (lfoPhase >= 1) lfoPhase -= 1;
      }

      // オシレータ合成
      const fmMod = hasFm ? fmIndex * Math.exp(-t * fmDecayInv * 2.6) * Math.sin(TWO_PI * fmPhase) : 0;
      if (hasFm) {
        fmPhase += freq * fmRatio * invSr;
        if (fmPhase >= 1) fmPhase -= Math.floor(fmPhase);
      }
      const pw = hasPwm ? Math.max(0.12, Math.min(0.88, basePw + pwmDepth * Math.sin(TWO_PI * lfoPhase))) : basePw;
      let midL = 0;
      let midR = 0;
      for (let u = 0; u < unison; u++) {
        const dt = freq * detuneMuls[u]! * invSr;
        const ph = phases[u]!;
        const s = oscSample(patch.wave, ph, dt, pw, fmMod);
        midL += s * panL[u]!;
        midR += s * panR[u]!;
        let nextPh = ph + dt;
        if (nextPh >= 1) nextPh -= Math.floor(nextPh);
        phases[u] = nextPh;
      }
      if (octMix > 0) {
        const octDt = freq * 2 * invSr;
        const octS = oscSample('sine', octPhase, octDt, 0.5, 0) * octMix;
        midL += octS * 0.707;
        midR += octS * 0.707;
        octPhase += octDt;
        if (octPhase >= 1) octPhase -= Math.floor(octPhase);
      }
      if (elapsed < clickSamples) {
        const clk = hashNoise(seedBase + elapsed) * clickAmp * (1 - elapsed / clickSamples);
        midL += clk;
        midR += clk;
      }
      if (hasDrive) {
        midL = Math.tanh(midL * midDrive);
        midR = Math.tanh(midR * midDrive);
      }

      // 1 段目 SVF
      const v3L = midL - ic2L;
      const v1L = a1 * ic1L + a2 * v3L;
      const v2L = ic2L + a2 * ic1L + a3 * v3L;
      ic1L = 2 * v1L - ic1L;
      ic2L = 2 * v2L - ic2L;

      const v3R = midR - ic2R;
      const v1R = a1 * ic1R + a2 * v3R;
      const v2R = ic2R + a2 * ic1R + a3 * v3R;
      ic1R = 2 * v1R - ic1R;
      ic2R = 2 * v2R - ic2R;

      let outL: number;
      let outR: number;
      if (filterMode === 'lp') {
        outL = v2L;
        outR = v2R;
      } else if (filterMode === 'bp') {
        outL = v1L;
        outR = v1R;
      } else if (filterMode === 'hp') {
        outL = midL - k * v1L - v2L;
        outR = midR - k * v1R - v2R;
      } else {
        outL = midL - k * v1L;
        outR = midR - k * v1R;
      }

      // 2 段目 SVF（24dB/oct の滑らかなロールオフ）
      if (is4Pole && filterMode === 'lp') {
        const u3L = outL - ic2L2;
        const u1L = a1 * ic1L2 + a2 * u3L;
        const u2L = ic2L2 + a2 * ic1L2 + a3 * u3L;
        ic1L2 = 2 * u1L - ic1L2;
        ic2L2 = 2 * u2L - ic2L2;
        outL = u2L;

        const u3R = outR - ic2R2;
        const u1R = a1 * ic1R2 + a2 * u3R;
        const u2R = ic2R2 + a2 * ic1R2 + a3 * u3R;
        ic1R2 = 2 * u1R - ic1R2;
        ic2R2 = 2 * u2R - ic2R2;
        outR = u2R;
      }

      // 並列フォルマント BPF（'ooh'/'ah' ボーカル質感）
      if (hasFormant) {
        const x1L = midL - f1c2L;
        const b1L = f1a1 * f1c1L + f1a2 * x1L;
        const l1L = f1c2L + f1a2 * f1c1L + f1a3 * x1L;
        f1c1L = 2 * b1L - f1c1L; f1c2L = 2 * l1L - f1c2L;

        const x2L = midL - f2c2L;
        const b2L = f2a1 * f2c1L + f2a2 * x2L;
        const l2L = f2c2L + f2a2 * f2c1L + f2a3 * x2L;
        f2c1L = 2 * b2L - f2c1L; f2c2L = 2 * l2L - f2c2L;

        const x1R = midR - f1c2R;
        const b1R = f1a1 * f1c1R + f1a2 * x1R;
        const l1R = f1c2R + f1a2 * f1c1R + f1a3 * x1R;
        f1c1R = 2 * b1R - f1c1R; f1c2R = 2 * l1R - f1c2R;

        const x2R = midR - f2c2R;
        const b2R = f2a1 * f2c1R + f2a2 * x2R;
        const l2R = f2c2R + f2a2 * f2c1R + f2a3 * x2R;
        f2c1R = 2 * b2R - f2c1R; f2c2R = 2 * l2R - f2c2R;

        outL = outL * 0.58 + (b1L * 0.65 + b2L * 0.45) * 0.62;
        outR = outR * 0.58 + (b1R * 0.65 + b2R * 0.45) * 0.62;
      }

      // 息遣い・エア感ノイズ
      if (hasBreath) {
        const nL = hashNoise(seedBase + elapsed * 3 + 11);
        const nR = hashNoise(seedBase + elapsed * 3 + 29);
        const bv3L = nL - brC2L;
        const bv1L = brA1 * brC1L + brA2 * bv3L;
        const bv2L = brC2L + brA2 * brC1L + brA3 * bv3L;
        brC1L = 2 * bv1L - brC1L; brC2L = 2 * bv2L - brC2L;

        const bv3R = nR - brC2R;
        const bv1R = brA1 * brC1R + brA2 * bv3R;
        const bv2R = brC2R + brA2 * brC1R + brA3 * bv3R;
        brC1R = 2 * bv1R - brC1R; brC2R = 2 * bv2R - brC2R;

        outL += bv1L * breathAmp;
        outR += bv1R * breathAmp;
      }

      // ミッド層 HPF（サブとの帯域衝突を避ける）
      if (hasMidHp) {
        const yL = midHpAlpha * (hpPrevYL + outL - hpPrevXL);
        hpPrevXL = outL; hpPrevYL = yL; outL = yL;
        const yR = midHpAlpha * (hpPrevYR + outR - hpPrevXR);
        hpPrevXR = outR; hpPrevYR = yR; outR = yR;
      }

      // 完全モノラル Sine サブ（フィルタ非経由・位相クリーン）
      if (hasSub) {
        const subDt = freq * subRatio * invSr;
        const subVal = (Math.sin(TWO_PI * subPhase) + subHarm2 * Math.sin(TWO_PI * 2 * subPhase)) * subMix;
        outL = outL * 0.68 + subVal;
        outR = outR * 0.68 + subVal;
        subPhase += subDt;
        if (subPhase >= 1) subPhase -= Math.floor(subPhase);
      }

      // ステレオ・オートパン（Rhodes 等の微細な揺れ）
      if (tremDepth > 0 && tremInc > 0) {
        const lfo = Math.sin(tremPhase);
        tremPhase += tremInc;
        if (tremPhase >= TWO_PI) tremPhase -= TWO_PI;
        outL *= 1 + tremDepth * lfo;
        outR *= 1 - tremDepth * lfo;
      }

      const finalL = outL * env * ampScale;
      const finalR = outR * env * ampScale;
      mainL[i] = mainL[i]! + finalL;
      mainR[i] = mainR[i]! + finalR;
      if (noteSend > 0) {
        sendL[i] = sendL[i]! + finalL * noteSend;
        sendR[i] = sendR[i]! + finalR * noteSend;
      }
    }
  }

  return {
    main: { left: mainL, right: mainR },
    send: { left: sendL, right: sendR },
  };
}
