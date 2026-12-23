/**
 * Piece を内蔵モダンシンセ（VA/FM + シンセ/ハイブリッド/WAV ドラム）でステレオ合成する編曲・ミキサー。
 *
 * Liquid DnB をベンチマークにしたモダンミキシング構成:
 * - 演奏の引き算（phraseBreathing）: 4 小節目後半の呼吸帯＋過密弱拍の間引き＋空間コール＆レスポンス
 * - 和音ストラミング（chordStrumMs）+ 決定論ベロシティグラデーション + ±3ms ヒューマナイズ
 * - ステレオネイティブ・ステム合成（ボーカルモーフィング・ビブラート・連続エネルギー連動フィルタ）
 * - ベースの自動ポルタメント + 120Hz モノ化 + 145Hz 帯域別サイドチェイン（サブ深く・Reese 浅く）
 * - Pre-drop 抜き（境界前 2 拍）+ ライザー＆リバースシマー + サブドロップ着地 + イントロラジオ風フィルタ
 * - 16 分ローリングシェイカー + マイクロタイミング + ドラムバス（コンプ・クリップ・8kHz エア・極薄プレート送り）
 * - Dattorro 型プレートリバーブ + ダッキング付きテープピンポンディレイ + 極薄オーガニック空気感
 * - マスター段: 90Hz モノ → ステレオリンク先読みブリックウォールリミッター
 */

import { arrangementSectionFor } from '../core/music/arrangement.js';
import { gridAtBeat } from '../core/music/form.js';
import { BAR_BEATS, effectiveGroove, pulseBeats, stepBeat } from '../core/music/grid.js';
import { grooveBeat } from '../core/music/groove.js';
import { beatToSeconds, bpmAt, secondsToBeat, tempoMapOf } from '../core/music/tempo.js';
import type {
  LeadColorSlot,
  NoteEvent,
  PcmPart,
  Piece,
  SynthPatchId,
  SynthVoiceOverride,
} from '../core/music/types.js';
import { Xoshiro128 } from '../core/rng.js';
import {
  addOrganicAmbience,
  applyBandSplitSidechain,
  buildSidechainGain,
  cleanStereoReverb,
  duckWet,
  highShelfStereo,
  lookaheadLimiter,
  monoBelow,
  softClipStereo,
  stereoWidth,
  svfFilterStereo,
  tapePingPongDelay,
} from './effects.js';
import type { PcmBgmDef } from './pcm-types.js';
import { isMuted, panGains, ROLE_STAGE, roomFor } from './stage.js';
import type { BgmMix, StereoWave } from './stage.js';
import { timbreFor } from './style-timbre.js';
import { isBeatInSpans, renderSynthDrums, renderSynthDrumStem } from './synth-drums.js';
import type { SynthDrumProvider, SynthRiserSpan } from './synth-drums.js';
import {
  AUDIO_STAGE_DELAY_BEATS,
  noteStageEchoFor,
  ROLE_DELAY_SEND,
  withEchoTracks,
} from './time-layer.js';
import { renderSynthStems } from './va-synth.js';
import type { SynthNote } from './va-synth.js';

export const SYNTH_SAMPLE_RATE = 44100;

const velocityOf = (value: number | undefined): number =>
  Math.max(1, Math.min(127, Math.round(30 + (value ?? 0.75) * 97)));

const PART_GAINS: Record<PcmPart, number> = {
  lead: 0.92,
  duet: 0.42,
  counter: 0.58,
  ostinato: 0.56,
  backing: 0.60,
  stab: 0.56,
  bass: 1.0,
  drums: 1.0,
};

const DRUM_REVERB_SEND = 0.13;
const LEAD_SIDECHAIN_RATIO = 0.35;
const DELAY_DUCK_AMOUNT = 0.35;
const BASS_SPLIT_HZ = 145;
const BASS_HIGH_DUCK_RATIO = 0.28;

const PART_HP_HZ: Partial<Record<PcmPart, number>> = {
  lead: 160,
  duet: 170,
  counter: 170,
  ostinato: 160,
  backing: 150,
  stab: 160,
};

/** エネルギー上昇セクション境界から、ライザー／Pre-drop 抜き／ドロップ着地拍を導出する。 */
function dropSpansFor(piece: Piece): {
  riserBeats: SynthRiserSpan[];
  muteSpans: SynthRiserSpan[];
  dropBeats: number[];
} {
  const sections = piece.songPlan.form.sections;
  if (sections.length <= 1) return { riserBeats: [], muteSpans: [], dropBeats: [] };
  const riserBeats: SynthRiserSpan[] = [];
  const muteSpans: SynthRiserSpan[] = [];
  const dropBeats: number[] = [];
  for (let i = 1; i < sections.length; i++) {
    const prev = sections[i - 1]!;
    const curr = sections[i]!;
    if (curr.energy > prev.energy) {
      const endBeat = piece.loopStartBeat + curr.startBar * 4;
      const startBeat = Math.max(piece.loopStartBeat, endBeat - 2);
      if (endBeat > startBeat) {
        riserBeats.push({ startBeat, endBeat });
        muteSpans.push({ startBeat, endBeat });
        dropBeats.push(endBeat);
      }
    }
  }
  return { riserBeats, muteSpans, dropBeats };
}

/**
 * 演奏の引き算（phraseBreathing）:
 * 最高音（ピーク）は必ず保護したうえで、4 小節目後半 2 拍の呼吸帯および
 * 弱拍で 2 音以上連続して詰まっている箇所の 2 音目を上品に間引き、直前音を伸ばして歌わせる。
 */
function applyPhraseBreathing(melody: readonly NoteEvent[], loopStartBeat: number): NoteEvent[] {
  const sorted = [...melody].sort((a, b) => a.beat - b.beat);
  const maxMidi = sorted.reduce((m, ev) => Math.max(m, ev.midi), -Infinity);
  const kept: NoteEvent[] = [];
  let consecutiveDense = 0;
  for (let i = 0; i < sorted.length; i++) {
    const ev = sorted[i]!;
    if (ev.beat < loopStartBeat) {
      kept.push({ ...ev });
      continue;
    }
    const relBeat = ev.beat - loopStartBeat;
    const barIn4 = Math.floor(relBeat / 4) % 4;
    const beatInBar = relBeat % 4;
    const isPeak = ev.midi >= maxMidi;
    // 4 小節目の後半 2 拍はディレイ／リバーブへ委ねる呼吸帯（最高音は保護）。
    if (!isPeak && barIn4 === 3 && beatInBar >= 2.0 && ev.role !== 'structural') continue;
    if (!isPeak && barIn4 === 3 && beatInBar >= 2.25) continue;

    // 弱拍かつ直前音との間隔が狭い連続の 2 音目を間引く（最高音・強拍は保護）。
    const prev = kept.length > 0 ? kept[kept.length - 1]! : null;
    const onStrong = Math.abs(beatInBar) < 0.05 || Math.abs(beatInBar - 2) < 0.05;
    if (prev && ev.beat - prev.beat < 0.65) {
      consecutiveDense++;
      if (!isPeak && !onStrong && consecutiveDense >= 2) {
        prev.dur = Math.max(prev.dur, (ev.beat + ev.dur * 0.65) - prev.beat);
        consecutiveDense = 0;
        continue;
      }
    } else {
      consecutiveDense = 0;
    }
    kept.push({ ...ev });
  }
  // 呼吸帯の直前音を少し伸ばして残響へ滑らかに渡す。
  for (let i = 0; i < kept.length - 1; i++) {
    const curr = kept[i]!;
    const next = kept[i + 1]!;
    const gap = next.beat - (curr.beat + curr.dur);
    if (gap > 0.15 && gap <= 2.2) {
      curr.dur = Math.min(next.beat - curr.beat - 0.08, curr.dur + Math.min(0.45, gap * 0.35));
    }
  }
  return kept;
}

/** 和音のずらし弾き（ストラミング）と微細ヒューマナイズ。 */
function pushStrummedChord(
  out: SynthNote[],
  midis: readonly number[],
  startBeat: number,
  durBeat: number,
  baseVelocity: number,
  patch: SynthPatchId,
  gain: number,
  toSec: (beat: number) => number,
  strumSec: number,
  rng: Xoshiro128,
): void {
  const ordered = [...midis].sort((a, b) => a - b);
  const startSec = toSec(startBeat);
  const baseDurSec = Math.max(0.05, (toSec(startBeat + durBeat) - startSec) * 0.97);
  const n = ordered.length;
  for (let idx = 0; idx < n; idx++) {
    const midi = ordered[idx]!;
    const jitterSec = strumSec > 0 ? ((rng.nextUint32() / 4294967296) * 2 - 1) * 0.003 : 0;
    const offsetSec = Math.max(0, idx * strumSec + jitterSec);
    // 最低音 0.94 / 内声 0.86 / トップ音 1.04 の自然なピアノ系タッチ勾配
    const velMul = idx === 0 ? 0.94 : idx === n - 1 ? 1.04 : 0.86;
    const velocity = Math.max(1, Math.min(127, Math.round(baseVelocity * velMul)));
    out.push({
      patch,
      midi,
      velocity,
      startSec: startSec + offsetSec,
      durSec: Math.max(0.04, baseDurSec - offsetSec * 0.4),
      gain,
    });
  }
}

/** Piece から各メロディ・和声・ベース声部の SynthNote 列を組み立てる。 */
export function arrangeSynthParts(
  piece: Piece,
  overrides: SynthVoiceOverride = {},
): Record<Exclude<PcmPart, 'drums'>, SynthNote[]> {
  const synthTimbre = timbreFor(piece.styleId).synth;
  const gainFor = (part: PcmPart): number => synthTimbre.mix.partGains?.[part] ?? PART_GAINS[part];
  const tempo = tempoMapOf(piece);
  const toSec = (beat: number): number => beatToSeconds(tempo, beat);
  const strumSec = (synthTimbre.mix.chordStrumMs ?? 0) / 1000;
  const breathing = synthTimbre.mix.phraseBreathing === true;
  const preDropBreak = synthTimbre.mix.preDropBreak === true;
  const drops = dropSpansFor(piece);
  const humanRng = new Xoshiro128(0x2c1b_3c6d);

  const leadPatchAt = (beat: number): SynthPatchId => {
    const color = (arrangementSectionFor(piece, beat).leadColor ?? 0) as LeadColorSlot;
    return overrides.leadColorVoices?.[color]
      ?? overrides.lead
      ?? synthTimbre.leadPalette[color % synthTimbre.leadPalette.length]!;
  };
  const noteFor = (
    event: { beat: number; dur: number; midi: number; velocity?: number; glideFrom?: number },
    patch: SynthPatchId,
    gain: number,
  ): SynthNote => ({
    patch,
    midi: event.midi,
    velocity: velocityOf(event.velocity),
    startSec: toSec(event.beat),
    durSec: Math.max(0.03, toSec(event.beat + event.dur) - toSec(event.beat)),
    gain,
    ...(event.glideFrom !== undefined ? { glideFromMidi: event.glideFrom } : {}),
  });

  const melodySource = breathing ? applyPhraseBreathing(piece.melody, piece.loopStartBeat) : piece.melody;
  const leadOverlaps = (beat: number): boolean => (
    melodySource.some((m) => beat >= m.beat - 0.05 && beat < m.beat + m.dur + 0.05)
  );

  const backingPatch = overrides.backing ?? synthTimbre.backing;
  const backingGain = gainFor('backing');
  const backingNotes: SynthNote[] = [];
  let sustained: { startBeat: number; endBeat: number; midis: string; notes: SynthNote[] } | null = null;
  for (const chord of piece.chords) {
    const section = arrangementSectionFor(piece, chord.beat);
    if (chord.beat >= piece.loopStartBeat && section.mutedLayers.includes('backing')) {
      sustained = null;
      continue;
    }
    const rhythm = chord.beat >= piece.loopStartBeat ? section.backingRhythm : 'normal';
    if (rhythm === 'beat') {
      const grid = gridAtBeat(piece.songPlan.form, piece.loopStartBeat, chord.beat);
      const barStart = Math.floor(chord.beat / 4) * 4;
      const pulses = pulseBeats(grid)
        .map((pulse) => barStart + pulse)
        .filter((beat) => beat >= chord.beat - 1e-6 && beat < chord.beat + chord.dur - 1e-6);
      pulses.forEach((pulse, index) => {
        const end = pulses[index + 1] ?? chord.beat + chord.dur;
        pushStrummedChord(backingNotes, chord.midis, pulse, end - pulse, 80, backingPatch, backingGain, toSec, strumSec, humanRng);
      });
      sustained = null;
      continue;
    }
    if (rhythm === 'offbeat') {
      const grid = gridAtBeat(piece.songPlan.form, piece.loopStartBeat, chord.beat);
      const feel = effectiveGroove(piece.grooveFeel, grid.grouping);
      const barStart = Math.floor(chord.beat / 4) * 4;
      const chordOffset = chord.beat - barStart;
      const offbeat = stepBeat(grid, Math.ceil(grid.subdivision / 2));
      const pulseSpan = BAR_BEATS / grid.pulses;
      const pulses = pulseBeats(grid)
        .filter((pulse) => pulse >= chordOffset - 1e-6 && pulse + offbeat < chordOffset + chord.dur - 0.001);
      const velocity = section.backingDensity === 'sparse' ? 68 : 82;
      for (const pulse of pulses) {
        const onset = grooveBeat(barStart + pulse + offbeat, feel);
        const nextPulse = barStart + pulse + pulseSpan;
        const dur = Math.min(0.28, Math.max(0.12, (nextPulse - onset) * 0.65));
        pushStrummedChord(backingNotes, chord.midis, onset, dur, velocity, backingPatch, backingGain, toSec, strumSec * 0.6, humanRng);
      }
      sustained = null;
      continue;
    }
    if (rhythm === 'stab') {
      const grid = gridAtBeat(piece.songPlan.form, piece.loopStartBeat, chord.beat);
      const count = Math.round(chord.dur / grid.stepBeats);
      for (let step = 0; step < count; step++) {
        pushStrummedChord(backingNotes, chord.midis, chord.beat + step * grid.stepBeats, grid.stepBeats * 0.6, 86, backingPatch, backingGain, toSec, strumSec * 0.4, humanRng);
      }
      sustained = null;
      continue;
    }
    const midisKey = chord.midis.join(',');
    if (rhythm === 'sustain' && sustained && Math.abs(sustained.endBeat - chord.beat) < 1e-6 && sustained.midis === midisKey) {
      sustained.endBeat = chord.beat + chord.dur;
      const baseStart = toSec(sustained.startBeat);
      const targetDur = Math.max(0.05, (toSec(sustained.endBeat) - baseStart) * 0.97);
      for (const note of sustained.notes) {
        note.durSec = Math.max(0.05, targetDur - (note.startSec - baseStart) * 0.4);
      }
      continue;
    }
    const before = backingNotes.length;
    pushStrummedChord(backingNotes, chord.midis, chord.beat, chord.dur, 74, backingPatch, backingGain, toSec, strumSec, humanRng);
    const added = backingNotes.slice(before);
    sustained = rhythm === 'sustain' ? { startBeat: chord.beat, endBeat: chord.beat + chord.dur, midis: midisKey, notes: added } : null;
  }

  // ベース: 自動ポルタメント + Pre-drop 抜き（境界 2 拍前でリリース）
  const bassPatch = overrides.bass ?? synthTimbre.bass;
  const bassGain = gainFor('bass');
  const autoGlide = (synthTimbre.mix.bassGlideMs ?? 0) > 0;
  const sortedBass = [...piece.bass].sort((a, b) => a.beat - b.beat);
  const bassNotes: SynthNote[] = [];
  for (let i = 0; i < sortedBass.length; i++) {
    const ev = sortedBass[i]!;
    if (preDropBreak && isBeatInSpans(ev.beat, drops.muteSpans)) continue;
    let dur = ev.dur;
    if (preDropBreak) {
      for (const span of drops.muteSpans) {
        if (ev.beat < span.startBeat && ev.beat + dur > span.startBeat) {
          dur = Math.max(0.05, span.startBeat - ev.beat - 0.04);
        }
      }
    }
    const prev = i > 0 ? sortedBass[i - 1]! : null;
    const shouldGlide = autoGlide
      && ev.glideFrom === undefined
      && prev !== null
      && prev.midi !== ev.midi
      && ev.beat - (prev.beat + prev.dur) <= 0.25
      && ev.beat - prev.beat > 0.05;
    bassNotes.push(noteFor(
      shouldGlide ? { ...ev, dur, glideFrom: prev!.midi } : { ...ev, dur },
      bassPatch,
      bassGain,
    ));
  }

  // 対旋律・分散和音: breathing 時は主旋律の鳴っている瞬間だけ控えめにして余白で浮かび上がらせる。
  const counterPatch = overrides.counter ?? synthTimbre.counter;
  const counterGain = gainFor('counter');
  const counterNotes = piece.counterMelody.map((ev) => noteFor(
    ev, counterPatch, breathing && leadOverlaps(ev.beat) ? counterGain * 0.62 : counterGain,
  ));

  const ostinatoPatch = overrides.ostinato ?? synthTimbre.ostinato;
  const ostinatoGain = gainFor('ostinato');
  const ostinatoNotes = piece.ostinato.map((ev) => noteFor(
    ev, ostinatoPatch, breathing && leadOverlaps(ev.beat) ? ostinatoGain * 0.65 : ostinatoGain,
  ));

  // コードスタブにも微細なストラムを適用。
  const stabPatch = overrides.stab ?? synthTimbre.stab;
  const stabGain = gainFor('stab');
  const stabNotes = piece.stab.map((ev, idx) => {
    const base = noteFor(ev, stabPatch, stabGain);
    if (strumSec > 0) base.startSec += (idx % 3) * strumSec * 0.35;
    return base;
  });

  return {
    lead: melodySource.map((ev) => noteFor(ev, leadPatchAt(ev.beat), gainFor('lead'))),
    duet: piece.duet.map((ev) => noteFor(ev, overrides.duet ?? leadPatchAt(ev.beat), gainFor('duet'))),
    counter: counterNotes,
    ostinato: ostinatoNotes,
    backing: backingNotes,
    stab: stabNotes,
    bass: bassNotes,
  };
}

/** ステレオリンクの軽バスコンプ（ドラムバス用）。メイクアップはピーク一致。 */
function compressDrumBusStereo(
  wave: StereoWave,
  sampleRate: number,
  spb: number,
  thresholdDbBelowPeak: number,
  ratio: number,
): void {
  const { left, right } = wave;
  const length = left.length;
  let peak = 0;
  for (let i = 0; i < length; i++) {
    const m = Math.max(Math.abs(left[i]!), Math.abs(right[i]!));
    if (m > peak) peak = m;
  }
  if (peak <= 1e-6 || ratio <= 1) return;
  const threshold = peak * 10 ** (-thresholdDbBelowPeak / 20);
  const attackCoef = Math.exp(-1 / (sampleRate * 0.008));
  const releaseCoef = Math.exp(-1 / (sampleRate * Math.max(0.03, 0.25 * spb)));
  let env = 0;
  for (let i = 0; i < length; i++) {
    const level = Math.max(Math.abs(left[i]!), Math.abs(right[i]!));
    const coef = level > env ? attackCoef : releaseCoef;
    env = coef * env + (1 - coef) * level;
    if (env > threshold) {
      const g = (threshold + (env - threshold) / ratio) / env;
      left[i] = left[i]! * g;
      right[i] = right[i]! * g;
    }
  }
  let postPeak = 0;
  for (let i = 0; i < length; i++) {
    const m = Math.max(Math.abs(left[i]!), Math.abs(right[i]!));
    if (m > postPeak) postPeak = m;
  }
  if (postPeak > 1e-6) {
    const makeUp = peak / postPeak;
    for (let i = 0; i < length; i++) {
      left[i] = left[i]! * makeUp;
      right[i] = right[i]! * makeUp;
    }
  }
}

/** セクション計画の section.echo からサンプル単位のゲート（0/1）を作る。 */
function echoGateFor(piece: Piece, length: number, sampleRate: number): Float32Array {
  const tempo = tempoMapOf(piece);
  const beatCount = Math.max(1, Math.ceil(secondsToBeat(tempo, length / sampleRate))) + 1;
  const gate = new Float32Array(length);
  const ramp = Math.max(1, Math.round(0.01 * sampleRate));
  let state = arrangementSectionFor(piece, 0.01).echo ? 1 : 0;
  let index = 0;
  for (let beat = 0; beat < beatCount && index < length; beat++) {
    const at = Math.min(beat + 0.01, Math.max(0, piece.beats - 0.001));
    const target = arrangementSectionFor(piece, at).echo ? 1 : 0;
    const end = Math.min(length, Math.round(beatToSeconds(tempo, beat + 1) * sampleRate));
    for (; index < end; index++) {
      state += (target - state) / ramp;
      gate[index] = state;
    }
  }
  for (; index < length; index++) gate[index] = state;
  return gate;
}

/** イントロ区間のドラムへ、ラジオ風バンドパスから本編頭へじわっと解放するフィルタを掛ける。 */
function applyIntroDrumFilter(wave: StereoWave, loopStartSample: number, sampleRate: number): void {
  const span = Math.min(wave.left.length, loopStartSample);
  if (span <= 128) return;
  const segL = wave.left.slice(0, span);
  const segR = wave.right.slice(0, span);
  svfFilterStereo(segL, segR, sampleRate, 'hp', (i) => {
    const p = i / (span - 1);
    return 420 * (40 / 420) ** (p * p);
  }, 0.707);
  svfFilterStereo(segL, segR, sampleRate, 'lp', (i) => {
    const p = i / (span - 1);
    return 1800 * (16000 / 1800) ** (p * p);
  }, 0.75);
  // 境界 12ms でクロスフェードしてクリックを完全防止。
  const fade = Math.min(span, Math.round(0.012 * sampleRate));
  for (let i = 0; i < span; i++) {
    const mix = i >= span - fade ? (i - (span - fade)) / fade : 0;
    wave.left[i] = segL[i]! * (1 - mix) + wave.left[i]! * mix;
    wave.right[i] = segR[i]! * (1 - mix) + wave.right[i]! * mix;
  }
}

/** ドラムステムにドラムバス処理を掛けて加算するための共通ヘルパー。 */
function finalizeDrumBus(
  wave: StereoWave,
  sampleRate: number,
  spb: number,
  bus: { compRatio: number; compThresholdDb: number; clipDrive: number; airDb: number },
  gain: number,
): void {
  compressDrumBusStereo(wave, sampleRate, spb, bus.compThresholdDb, bus.compRatio);
  softClipStereo(wave.left, wave.right, bus.clipDrive, 0.96);
  highShelfStereo(wave.left, wave.right, sampleRate, 8000, bus.airDb);
  monoBelow(wave.left, wave.right, sampleRate, 100);
  for (let i = 0; i < wave.left.length; i++) {
    wave.left[i] = wave.left[i]! * gain;
    wave.right[i] = wave.right[i]! * gain;
  }
}

/** ドラムバスに極薄プレートリバーブ送りを足す（260Hz HPF でキックの低域濁りを回避）。 */
function addDrumReverbSend(ctx: ReturnType<typeof buildMixContext>, drumWave: StereoWave): void {
  const sendL = drumWave.left.slice();
  const sendR = drumWave.right.slice();
  svfFilterStereo(sendL, sendR, SYNTH_SAMPLE_RATE, 'hp', 260, 0.707);
  for (let i = 0; i < ctx.length; i++) {
    ctx.revLeft[i] = ctx.revLeft[i]! + sendL[i]! * DRUM_REVERB_SEND;
    ctx.revRight[i] = ctx.revRight[i]! + sendR[i]! * DRUM_REVERB_SEND;
  }
}

/** ドラムステムにイントロフィルタ・バス処理・プレート送り・ドライ合算を適用する。 */
function applyDrumStemToMix(
  ctx: ReturnType<typeof buildMixContext>,
  piece: Piece,
  drumWave: StereoWave,
): void {
  if (ctx.synthTimbre.mix.introDrumFilter && piece.introBars > 0) {
    applyIntroDrumFilter(drumWave, ctx.loopStartSample, SYNTH_SAMPLE_RATE);
  }
  finalizeDrumBus(drumWave, SYNTH_SAMPLE_RATE, ctx.spb, ctx.synthTimbre.drumBus, ctx.drumGain);
  addDrumReverbSend(ctx, drumWave);
  for (let i = 0; i < ctx.length; i++) {
    const l = drumWave.left[i]!;
    const r = drumWave.right[i]!;
    ctx.dryLeft[i] = ctx.dryLeft[i]! + l;
    ctx.dryRight[i] = ctx.dryRight[i]! + r;
    ctx.dryMono[i] = ctx.dryMono[i]! + 0.5 * (l + r);
  }
}

/** 単一パート（メロディ・和声・ベース）を合成し、ミキサーのドライ・センドバスへ流し込む。 */
function renderPartIntoMix(
  ctx: ReturnType<typeof buildMixContext>,
  piece: Piece,
  part: Exclude<PcmPart, 'drums'>,
  baseNotes: readonly SynthNote[],
  echoSpecAt: (note: SynthNote) => ReturnType<typeof noteStageEchoFor>,
): void {
  const notes = part === 'lead'
    ? [
      ...baseNotes.filter((note) => !arrangementSectionFor(piece, ctx.toBeat(note.startSec)).echo),
      ...withEchoTracks(
        baseNotes.filter((note) => arrangementSectionFor(piece, ctx.toBeat(note.startSec)).echo),
        echoSpecAt,
        { toSec: ctx.toSec, toBeat: ctx.toBeat },
        { startSec: ctx.loopStartSec, endSec: ctx.loopEndSec },
      ),
    ]
    : baseNotes;
  const baseSend = ctx.room.sendAt(ROLE_STAGE[part].depth) * (part === 'bass' ? 0.08 : part === 'lead' || part === 'counter' || part === 'ostinato' ? 1.15 : 1.05);
  const stems = renderSynthStems(notes, SYNTH_SAMPLE_RATE, ctx.totalSec, {
    spb: ctx.spb,
    energyAtSample: ctx.energyAtSample,
    ...(baseSend > 0
      ? { sendWeight: (note: SynthNote) => baseSend * Math.max(0.25, Math.min(1, note.durSec * bpmAt(ctx.tempo, ctx.toBeat(note.startSec)) / 60)) }
      : {}),
  });
  mixDryAndSends(ctx, part, stems);
}

/** 共通ミキシング・マスタリング段（同期・非同期の両経路で共有）。 */
function buildMixContext(piece: Piece, mix: BgmMix | undefined) {
  const synthTimbre = timbreFor(piece.styleId).synth;
  const spb = 60 / piece.bpm;
  const tempo = tempoMapOf(piece);
  const toSec = (beat: number): number => beatToSeconds(tempo, beat);
  const toBeat = (sec: number): number => secondsToBeat(tempo, sec);
  const room = roomFor(piece.styleId);
  const loopEndSec = toSec(piece.beats);
  const loopStartSec = toSec(piece.loopStartBeat);
  const tailSec = Math.min(3, synthTimbre.mix.reverbRt60Sec + AUDIO_STAGE_DELAY_BEATS * spb * 2);
  const totalSec = loopEndSec + tailSec;
  const length = Math.ceil(totalSec * SYNTH_SAMPLE_RATE);
  const loopEndSample = Math.floor(loopEndSec * SYNTH_SAMPLE_RATE);
  const loopStartSample = Math.floor(loopStartSec * SYNTH_SAMPLE_RATE);

  // 連続エネルギー曲線（境界前 4 拍から次区間へ滑らかに補間 → ビルドでフィルタが開く）。
  const sectionEnergies = piece.songPlan.form.sections;
  const energyAtSample = (sampleIdx: number): number => {
    const beat = toBeat(sampleIdx / SYNTH_SAMPLE_RATE);
    if (sectionEnergies.length === 0) return 3;
    if (beat < piece.loopStartBeat) {
      const firstE = sectionEnergies[0]!.energy;
      const p = piece.loopStartBeat > 0 ? Math.max(0, Math.min(1, beat / piece.loopStartBeat)) : 1;
      return Math.max(1, firstE - 1.0) + Math.min(1.0, firstE - 1) * p;
    }
    const relBeat = beat - piece.loopStartBeat;
    const bar = Math.floor(relBeat / 4);
    const secIdx = sectionEnergies.findIndex((s) => bar >= s.startBar && bar < s.startBar + s.bars);
    if (secIdx < 0) return sectionEnergies[sectionEnergies.length - 1]!.energy;
    const curr = sectionEnergies[secIdx]!;
    const next = secIdx + 1 < sectionEnergies.length ? sectionEnergies[secIdx + 1]! : null;
    if (next) {
      const endBeat = (curr.startBar + curr.bars) * 4;
      const dist = endBeat - relBeat;
      if (dist > 0 && dist <= 4) {
        const ramp = 1 - dist / 4;
        return curr.energy + (next.energy - curr.energy) * ramp;
      }
    }
    return curr.energy;
  };

  const drops = dropSpansFor(piece);
  const preDropBreak = synthTimbre.mix.preDropBreak === true;
  const drumsMuted = isMuted(mix, 'drums');
  const scTriggers: number[] = [];
  if (!drumsMuted) {
    for (const d of piece.drums) {
      if (preDropBreak && isBeatInSpans(d.beat, drops.muteSpans)) continue;
      if (d.inst === 'kick') scTriggers.push(toSec(d.beat));
      else if (synthTimbre.sidechain.includeSnare && d.inst === 'snare' && (d.velocity ?? 1) >= 0.55) {
        scTriggers.push(toSec(d.beat));
      }
    }
  }
  const useBandSplit = synthTimbre.mix.bandSplitSidechain === true;
  const bassDuck = !drumsMuted && synthTimbre.sidechain.bassAmount > 0
    ? buildSidechainGain(
      scTriggers,
      length,
      SYNTH_SAMPLE_RATE,
      2.5,
      synthTimbre.sidechain.releaseMs,
      useBandSplit ? 1.0 : synthTimbre.sidechain.bassAmount,
    )
    : null;
  const padDuck = !drumsMuted && synthTimbre.sidechain.padAmount > 0
    ? buildSidechainGain(
      scTriggers, length, SYNTH_SAMPLE_RATE, 3, synthTimbre.sidechain.releaseMs + 25, synthTimbre.sidechain.padAmount,
    )
    : null;

  return {
    synthTimbre,
    spb,
    tempo,
    toSec,
    toBeat,
    room,
    loopEndSec,
    loopStartSec,
    totalSec,
    length,
    loopEndSample,
    loopStartSample,
    energyAtSample,
    drumsMuted,
    useBandSplit,
    bassDuck,
    padDuck,
    dryLeft: new Float32Array(length),
    dryRight: new Float32Array(length),
    dryMono: new Float32Array(length),
    revLeft: new Float32Array(length),
    revRight: new Float32Array(length),
    delayBus: new Float32Array(length),
    echoGate: echoGateFor(piece, length, SYNTH_SAMPLE_RATE),
    riserBeats: synthTimbre.mix.riser ? drops.riserBeats : [],
    dropBeats: preDropBreak ? drops.dropBeats : [],
    muteSpans: preDropBreak ? drops.muteSpans : [],
    shaker: synthTimbre.mix.rollingShaker
      ? { startBeat: piece.loopStartBeat, endBeat: piece.beats }
      : undefined,
    drumGain: synthTimbre.mix.partGains?.drums ?? PART_GAINS.drums,
    hasSound: false,
  };
}

function mixDryAndSends(
  ctx: ReturnType<typeof buildMixContext>,
  part: Exclude<PcmPart, 'drums'>,
  stems: { main: StereoWave; send: StereoWave },
): void {
  const stage = ROLE_STAGE[part];
  const { length, useBandSplit, bassDuck, padDuck, synthTimbre, room, dryLeft, dryRight, dryMono, revLeft, revRight, delayBus, echoGate } = ctx;
  ctx.hasSound = true;

  if (part === 'bass') {
    monoBelow(stems.main.left, stems.main.right, SYNTH_SAMPLE_RATE, 120);
    if (bassDuck) {
      if (useBandSplit) {
        // 低域サブを宣言値で深く抜き、中高域 Reese のうねりは浅く残す。
        const lowDepth = Math.min(0.92, synthTimbre.sidechain.bassAmount);
        const highDepth = synthTimbre.sidechain.bassAmount * BASS_HIGH_DUCK_RATIO;
        applyBandSplitSidechain(stems.main.left, stems.main.right, SYNTH_SAMPLE_RATE, bassDuck, {
          splitHz: BASS_SPLIT_HZ,
          lowDepth,
          highDepth,
        });
      } else {
        for (let i = 0; i < length; i++) {
          stems.main.left[i] = stems.main.left[i]! * bassDuck[i]!;
          stems.main.right[i] = stems.main.right[i]! * bassDuck[i]!;
        }
      }
    }
  } else {
    const hpHz = PART_HP_HZ[part];
    if (hpHz !== undefined) svfFilterStereo(stems.main.left, stems.main.right, SYNTH_SAMPLE_RATE, 'hp', hpHz, 0.707);
    if (part === 'lead' && padDuck) {
      for (let i = 0; i < length; i++) {
        const g = 1 - (1 - padDuck[i]!) * LEAD_SIDECHAIN_RATIO;
        stems.main.left[i] = stems.main.left[i]! * g;
        stems.main.right[i] = stems.main.right[i]! * g;
      }
    }
    if (part === 'backing' || part === 'stab') {
      if (synthTimbre.mix.stereoPadsWidth !== undefined) {
        stereoWidth(stems.main.left, stems.main.right, synthTimbre.mix.stereoPadsWidth);
      }
      if (padDuck) {
        for (let i = 0; i < length; i++) {
          stems.main.left[i] = stems.main.left[i]! * padDuck[i]!;
          stems.main.right[i] = stems.main.right[i]! * padDuck[i]!;
        }
        if (stems.send.left.length > 0) {
          for (let i = 0; i < length; i++) {
            stems.send.left[i] = stems.send.left[i]! * padDuck[i]!;
            stems.send.right[i] = stems.send.right[i]! * padDuck[i]!;
          }
        }
      }
    }
  }

  const [panL, panR] = panGains(stage.pan);
  const gL = panL * 0.72 + 0.707 * 0.28;
  const gR = panR * 0.72 + 0.707 * 0.28;
  const dryGain = room.dryAt(stage.depth);
  const delaySend = synthTimbre.mix.delaySend?.[part] ?? ROLE_DELAY_SEND[part];
  const preDelaySamples = Math.round((room.preDelayMsAt(stage.depth) / 1000) * SYNTH_SAMPLE_RATE);
  const hasSend = stems.send.left.length > 0;
  for (let i = 0; i < length; i++) {
    const l = stems.main.left[i]! * gL * dryGain;
    const r = stems.main.right[i]! * gR * dryGain;
    dryLeft[i] = dryLeft[i]! + l;
    dryRight[i] = dryRight[i]! + r;
    const mono = 0.5 * (l + r);
    dryMono[i] = dryMono[i]! + mono;
    if (hasSend && i + preDelaySamples < length) {
      revLeft[i + preDelaySamples] = revLeft[i + preDelaySamples]! + stems.send.left[i]!;
      revRight[i + preDelaySamples] = revRight[i + preDelaySamples]! + stems.send.right[i]!;
    }
    if (delaySend > 0) {
      delayBus[i] = delayBus[i]! + mono * delaySend * (synthTimbre.mix.alwaysDelay ? 1 : echoGate[i]!);
    }
  }
}

function finalizeMix(
  piece: Piece,
  ctx: ReturnType<typeof buildMixContext>,
  usedFallback: boolean,
): PcmBgmDef {
  const { synthTimbre, spb, toSec, length, loopEndSample, loopStartSample, dryLeft, dryRight, dryMono, revLeft, revRight, delayBus, room } = ctx;
  const reverb = cleanStereoReverb(revLeft, revRight, SYNTH_SAMPLE_RATE, synthTimbre.mix.reverbRt60Sec, {
    preDelayMs: 18,
    lowCutHz: synthTimbre.mix.reverbLowCutHz,
    dampHz: synthTimbre.mix.reverbDampHz,
  });
  duckWet(reverb, dryMono, SYNTH_SAMPLE_RATE, room.duckAmount * 0.85);

  const delay = tapePingPongDelay(delayBus, SYNTH_SAMPLE_RATE, AUDIO_STAGE_DELAY_BEATS * spb, {
    feedback: Math.min(0.75, room.delayFeedback * 0.92),
    lowCutHz: 350,
    highCutHz: 3200,
    wowDepthMs: 0.35,
    wowRateHz: 0.45,
  });
  duckWet(delay, dryMono, SYNTH_SAMPLE_RATE, DELAY_DUCK_AMOUNT);

  const sumLeft = new Float32Array(length);
  const sumRight = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    sumLeft[i] = dryLeft[i]! + reverb.left[i]! + delay.left[i]!;
    sumRight[i] = dryRight[i]! + reverb.right[i]! + delay.right[i]!;
  }
  if (piece.ending !== 'fade') {
    for (let i = loopEndSample; i < length; i++) {
      const wrapped = loopStartSample + (i - loopEndSample);
      if (wrapped >= loopEndSample) break;
      sumLeft[wrapped] = sumLeft[wrapped]! + sumLeft[i]!;
      sumRight[wrapped] = sumRight[wrapped]! + sumRight[i]!;
    }
  } else {
    const fadeStartBeat = Math.max(0, piece.beats - Math.min(8, piece.beats / 4));
    const fadeStartSample = Math.max(0, Math.min(loopEndSample, Math.floor(toSec(fadeStartBeat) * SYNTH_SAMPLE_RATE)));
    const fadeSpan = Math.max(1, loopEndSample - fadeStartSample);
    for (let i = fadeStartSample; i < loopEndSample; i++) {
      const gain = 0.5 * (1 + Math.cos((Math.PI * (i - fadeStartSample)) / fadeSpan));
      sumLeft[i] = sumLeft[i]! * gain;
      sumRight[i] = sumRight[i]! * gain;
    }
  }

  const left = sumLeft.slice(0, loopEndSample);
  const right = sumRight.slice(0, loopEndSample);
  if (ctx.hasSound && synthTimbre.mix.ambienceDb !== undefined) {
    addOrganicAmbience(left, right, SYNTH_SAMPLE_RATE, synthTimbre.mix.ambienceDb);
  }
  monoBelow(left, right, SYNTH_SAMPLE_RATE, 90);
  lookaheadLimiter(left, right, SYNTH_SAMPLE_RATE, {
    ceiling: 0.94,
    lookaheadMs: 4,
    releaseMs: 70,
    inputGainDb: synthTimbre.mix.masterDriveDb,
  });

  return {
    kind: 'pcm',
    wave: left,
    waveRight: right,
    sampleRate: SYNTH_SAMPLE_RATE,
    loopStart: ctx.loopStartSec,
    loopEnd: ctx.loopEndSec,
    ...(usedFallback ? { transient: true } : {}),
  };
}

/** 同期版（完全内蔵ドラム固定）。`arrangeComposedBgm` / ゲーム本体向け。 */
export function renderSynthBgmSync(
  piece: Piece,
  overrides: SynthVoiceOverride = {},
  mix?: BgmMix,
): PcmBgmDef {
  const ctx = buildMixContext(piece, mix);
  const drumKit = overrides.drumKit ?? ctx.synthTimbre.drumKit;
  if (!ctx.drumsMuted && piece.drums.length > 0) {
    ctx.hasSound = true;
    const drumWave = renderSynthDrums(piece.drums, ctx.toSec, SYNTH_SAMPLE_RATE, ctx.totalSec, drumKit, {
      layer: 'all',
      riserBeats: ctx.riserBeats,
      dropBeats: ctx.dropBeats,
      muteSpans: ctx.muteSpans,
      shaker: ctx.shaker,
    });
    applyDrumStemToMix(ctx, piece, drumWave);
  }

  const parts = arrangeSynthParts(piece, overrides);
  const echoSpecAt = (note: SynthNote) => noteStageEchoFor(
    piece.grooveFeel,
    gridAtBeat(piece.songPlan.form, piece.loopStartBeat, ctx.toBeat(note.startSec)),
  );
  for (const [part, baseNotes] of Object.entries(parts) as [Exclude<PcmPart, 'drums'>, SynthNote[]][]) {
    if (baseNotes.length === 0 || isMuted(mix, part)) continue;
    renderPartIntoMix(ctx, piece, part, baseNotes, echoSpecAt);
  }
  const usedFallback = (overrides.drumMode === 'hybrid' || overrides.drumMode === 'sample');
  return finalizeMix(piece, ctx, usedFallback);
}

/**
 * 非同期版（Phase 1 + Phase 2 統合入口）。
 * パートごとにイベントループへ制御を返し、`drumProvider` 注入時は hybrid / sample ドラムに対応する。
 */
export async function renderSynthBgm(
  piece: Piece,
  overrides: SynthVoiceOverride = {},
  opts: {
    onProgress?: ((ratio: number) => void) | undefined;
    mix?: BgmMix | undefined;
    drumProvider?: SynthDrumProvider | null | undefined;
  } = {},
): Promise<PcmBgmDef> {
  const ctx = buildMixContext(piece, opts.mix);
  const drumKit = overrides.drumKit ?? ctx.synthTimbre.drumKit;
  const drumMode = overrides.drumMode ?? 'synth';
  const pcmKitHint = timbreFor(piece.styleId).pcm.drumKit ?? 0;

  let usedFallback = false;
  const parts = arrangeSynthParts(piece, overrides);
  const activeParts = (Object.entries(parts) as [Exclude<PcmPart, 'drums'>, SynthNote[]][])
    .filter(([part, notes]) => notes.length > 0 && !isMuted(opts.mix, part));
  const totalSteps = activeParts.length + (!ctx.drumsMuted && piece.drums.length > 0 ? 1 : 0);
  let doneSteps = 0;

  if (!ctx.drumsMuted && piece.drums.length > 0) {
    ctx.hasSound = true;
    const drumRes = await renderSynthDrumStem(piece.drums, ctx.toSec, SYNTH_SAMPLE_RATE, ctx.totalSec, {
      kitId: drumKit,
      mode: drumMode,
      sampleKitHint: pcmKitHint,
      riserBeats: ctx.riserBeats,
      dropBeats: ctx.dropBeats,
      muteSpans: ctx.muteSpans,
      shaker: ctx.shaker,
      provider: opts.drumProvider ?? null,
    });
    usedFallback = drumRes.usedFallback;
    applyDrumStemToMix(ctx, piece, drumRes.wave);
    doneSteps++;
    opts.onProgress?.((doneSteps / Math.max(1, totalSteps)) * 0.9);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  const echoSpecAt = (note: SynthNote) => noteStageEchoFor(
    piece.grooveFeel,
    gridAtBeat(piece.songPlan.form, piece.loopStartBeat, ctx.toBeat(note.startSec)),
  );
  for (const [part, baseNotes] of activeParts) {
    renderPartIntoMix(ctx, piece, part, baseNotes, echoSpecAt);
    doneSteps++;
    opts.onProgress?.((doneSteps / Math.max(1, totalSteps)) * 0.9);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  const result = finalizeMix(piece, ctx, usedFallback);
  opts.onProgress?.(1);
  return result;
}
