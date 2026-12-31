/**
 * SoundFont2の最小パーサ+オフラインPCMレンダラ（外部依存なし）。
 *
 * 対応範囲は「00年代GM/GS音源風のBGMを鳴らす」ための実用サブセット:
 * - プリセット/インスツルメント/サンプルの解決（グローバルゾーン・レイヤ対応）
 * - キー/ベロシティレンジ、ルートキー、粗微調、スケールチューニング、ループ
 * - 音量エンベロープ（delay/attack/hold/decay/sustain/release）
 * - initialAttenuation（EMU互換の0.4倍則。GeneralUser GSはこの挙動前提で調整されている）
 * - exclusiveClass（ハイハットのチョーク等）
 * 非対応: モジュレータ、フィルタ、LFO、コーラス/リバーブ、ステレオ（モノ合成）。
 * 出力はSfxPlayerのPCM経路（Float32Array + loopStart/End）へそのまま渡せる。
 */

/* eslint-disable no-bitwise */

import { glideDurationSec } from '../core/music/glide.js';

export interface Sf2SampleHeader {
  name: string;
  start: number;
  end: number;
  loopStart: number;
  loopEnd: number;
  rate: number;
  originalKey: number;
  correction: number;
  type: number;
}

/** プリセット×インスツルメントを展開済みの発音ゾーン。 */
export interface Sf2Zone {
  keyLo: number;
  keyHi: number;
  velLo: number;
  velHi: number;
  sample: Sf2SampleHeader;
  rootKey: number;
  cents: number;
  scaleTuning: number;
  sampleModes: number;
  attenuationCb: number;
  exclusiveClass: number;
  delaySec: number;
  attackSec: number;
  holdSec: number;
  decaySec: number;
  sustainLevel: number;
  releaseSec: number;
}

export interface Sf2Preset {
  name: string;
  bank: number;
  program: number;
  zones: Sf2Zone[];
}

export interface Sf2Font {
  presets: Sf2Preset[];
  sampleData: Int16Array;
}

const GEN = {
  keyRange: 43,
  velRange: 44,
  initialAttenuation: 48,
  coarseTune: 51,
  fineTune: 52,
  sampleID: 53,
  sampleModes: 54,
  scaleTuning: 56,
  exclusiveClass: 57,
  overridingRootKey: 58,
  instrument: 41,
  delayVolEnv: 33,
  attackVolEnv: 34,
  holdVolEnv: 35,
  decayVolEnv: 36,
  sustainVolEnv: 37,
  releaseVolEnv: 38,
} as const;

/** タイムセント→秒。SF2の既定値-12000は1ms。 */
const timecentsToSec = (tc: number): number => Math.max(0.001, 2 ** (tc / 1200));

type GenMap = Map<number, number>;

interface RawZone {
  gens: GenMap;
}

function readZones(
  bagIndices: [number, number],
  bags: { genNdx: number }[],
  gens: { oper: number; amount: number }[],
  terminalOper: number,
): { global: GenMap | null; locals: RawZone[] } {
  const zones: RawZone[] = [];
  for (let bag = bagIndices[0]; bag < bagIndices[1]; bag++) {
    const genStart = bags[bag]!.genNdx;
    const genEnd = bags[bag + 1]!.genNdx;
    const map: GenMap = new Map();
    for (let g = genStart; g < genEnd; g++) map.set(gens[g]!.oper, gens[g]!.amount);
    zones.push({ gens: map });
  }
  // 最初のゾーンが終端ジェネレータ(instrument/sampleID)を持たなければグローバル。
  const first = zones[0];
  const isGlobal = first !== undefined && !first.gens.has(terminalOper) && zones.length > 1;
  return {
    global: isGlobal ? first.gens : null,
    locals: zones.filter((zone, index) => zone.gens.has(terminalOper) && (index > 0 || !isGlobal)),
  };
}

const rangeOf = (map: GenMap | null, oper: number): [number, number] | null => {
  const value = map?.get(oper);
  if (value === undefined) return null;
  return [value & 0xff, (value >> 8) & 0xff];
};

const valueOf = (
  local: GenMap, global: GenMap | null, oper: number, fallback: number,
): number => local.get(oper) ?? global?.get(oper) ?? fallback;

/** 葉チャンクの位置(データ先頭)と長さ。 */
export type Sf2ChunkMap = Map<string, { at: number; size: number }>;

export const sf2TagAt = (view: DataView, at: number): string => String.fromCharCode(
  view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3),
);

/** [at, end) のチャンク列をたどり、LIST は入れ子へ降りて葉チャンクの位置を集める。 */
export function walkSf2Chunks(view: DataView, at: number, end: number, chunks: Sf2ChunkMap): void {
  while (at + 8 <= end) {
    const id = sf2TagAt(view, at);
    const size = view.getUint32(at + 4, true);
    if (id === 'LIST') {
      walkSf2Chunks(view, at + 12, at + 8 + size, chunks);
    } else {
      chunks.set(id, { at: at + 8, size });
    }
    at += 8 + size + (size & 1);
  }
}

export function parseSf2(buffer: ArrayBuffer): Sf2Font {
  const view = new DataView(buffer);
  if (sf2TagAt(view, 0) !== 'RIFF' || sf2TagAt(view, 8) !== 'sfbk') throw new Error('SF2ではないファイルです');
  const chunks: Sf2ChunkMap = new Map();
  walkSf2Chunks(view, 12, 8 + view.getUint32(4, true), chunks);

  const smpl = chunks.get('smpl');
  if (!smpl) throw new Error('サンプルデータ(smpl)がありません');
  const sampleData = new Int16Array(buffer, smpl.at, smpl.size / 2);
  return { presets: parseSf2Hydra(view, chunks), sampleData };
}

/**
 * 目録(pdta)だけからプリセット→発音ゾーンを展開する。波形(smpl)には触れないので、
 * 部分読み(sf2-lazy.ts)は目録だけ先に読んで、鳴らすプリセットの波形を後から取りに行ける。
 * サンプルの位置(start/end/loop)は smpl 先頭からのサンプル数。
 */
export function parseSf2Hydra(view: DataView, chunks: Sf2ChunkMap): Sf2Preset[] {
  const readName = (at: number): string => {
    let name = '';
    for (let i = 0; i < 20; i++) {
      const code = view.getUint8(at + i);
      if (code === 0) break;
      name += String.fromCharCode(code);
    }
    return name;
  };
  const readRecords = <T>(id: string, stride: number, read: (at: number) => T): T[] => {
    const chunk = chunks.get(id);
    if (!chunk) throw new Error(`${id} がありません`);
    const out: T[] = [];
    for (let at = chunk.at; at + stride <= chunk.at + chunk.size; at += stride) out.push(read(at));
    return out;
  };

  const shdr = readRecords('shdr', 46, (at): Sf2SampleHeader => ({
    name: readName(at),
    start: view.getUint32(at + 20, true),
    end: view.getUint32(at + 24, true),
    loopStart: view.getUint32(at + 28, true),
    loopEnd: view.getUint32(at + 32, true),
    rate: view.getUint32(at + 36, true),
    originalKey: view.getUint8(at + 40),
    correction: view.getInt8(at + 41),
    type: view.getUint16(at + 44, true),
  }));
  const phdr = readRecords('phdr', 38, (at) => ({
    name: readName(at),
    program: view.getUint16(at + 20, true),
    bank: view.getUint16(at + 22, true),
    bagNdx: view.getUint16(at + 24, true),
  }));
  const pbag = readRecords('pbag', 4, (at) => ({ genNdx: view.getUint16(at, true) }));
  const pgen = readRecords('pgen', 4, (at) => ({
    oper: view.getUint16(at, true),
    amount: view.getInt16(at + 2, true),
  }));
  const inst = readRecords('inst', 22, (at) => ({
    name: readName(at),
    bagNdx: view.getUint16(at + 20, true),
  }));
  const ibag = readRecords('ibag', 4, (at) => ({ genNdx: view.getUint16(at, true) }));
  const igen = readRecords('igen', 4, (at) => ({
    oper: view.getUint16(at, true),
    amount: view.getInt16(at + 2, true),
  }));

  // レンジ系ジェネレータは符号なしで読む必要がある(lo/hiバイト対)。
  const unsignedAmount = (records: { oper: number; amount: number }[]): void => {
    for (const record of records) {
      if (record.oper === GEN.keyRange || record.oper === GEN.velRange) {
        record.amount = record.amount & 0xffff;
      }
    }
  };
  unsignedAmount(pgen);
  unsignedAmount(igen);

  const presets: Sf2Preset[] = [];
  for (let p = 0; p + 1 < phdr.length; p++) { // 末尾はEOP終端
    const header = phdr[p]!;
    const { global: pGlobal, locals: pLocals } = readZones(
      [header.bagNdx, phdr[p + 1]!.bagNdx], pbag, pgen, GEN.instrument,
    );
    const zones: Sf2Zone[] = [];
    for (const pz of pLocals) {
      const instIndex = pz.gens.get(GEN.instrument)!;
      if (instIndex === undefined || instIndex + 1 >= inst.length + 1) continue;
      const instDef = inst[instIndex];
      if (!instDef) continue;
      const instEnd = inst[instIndex + 1]?.bagNdx ?? ibag.length - 1;
      const { global: iGlobal, locals: iLocals } = readZones(
        [instDef.bagNdx, instEnd], ibag, igen, GEN.sampleID,
      );
      const pKey = rangeOf(pz.gens, GEN.keyRange) ?? rangeOf(pGlobal, GEN.keyRange) ?? [0, 127];
      const pVel = rangeOf(pz.gens, GEN.velRange) ?? rangeOf(pGlobal, GEN.velRange) ?? [0, 127];
      // プリセット層の値ジェネレータはインスツルメント層への相対加算。
      const pAdd = (oper: number): number =>
        (pz.gens.get(oper) ?? pGlobal?.get(oper) ?? 0);
      for (const iz of iLocals) {
        const sample = shdr[iz.gens.get(GEN.sampleID)!];
        if (!sample || sample.type & 0x8000) continue; // ROMサンプルは対象外
        const iKey = rangeOf(iz.gens, GEN.keyRange) ?? rangeOf(iGlobal, GEN.keyRange) ?? [0, 127];
        const iVel = rangeOf(iz.gens, GEN.velRange) ?? rangeOf(iGlobal, GEN.velRange) ?? [0, 127];
        const keyLo = Math.max(pKey[0], iKey[0]);
        const keyHi = Math.min(pKey[1], iKey[1]);
        const velLo = Math.max(pVel[0], iVel[0]);
        const velHi = Math.min(pVel[1], iVel[1]);
        if (keyLo > keyHi || velLo > velHi) continue;
        const iv = (oper: number, fallback: number): number => valueOf(iz.gens, iGlobal, oper, fallback);
        zones.push({
          keyLo, keyHi, velLo, velHi, sample,
          rootKey: (() => {
            const override = iv(GEN.overridingRootKey, -1);
            return override >= 0 ? override : sample.originalKey <= 127 ? sample.originalKey : 60;
          })(),
          cents: (iv(GEN.coarseTune, 0) + pAdd(GEN.coarseTune)) * 100
            + iv(GEN.fineTune, 0) + pAdd(GEN.fineTune) + sample.correction,
          scaleTuning: iv(GEN.scaleTuning, 100),
          sampleModes: iv(GEN.sampleModes, 0),
          attenuationCb: Math.max(0, iv(GEN.initialAttenuation, 0) + pAdd(GEN.initialAttenuation)),
          exclusiveClass: iv(GEN.exclusiveClass, 0),
          delaySec: timecentsToSec(iv(GEN.delayVolEnv, -12000) + pAdd(GEN.delayVolEnv)),
          attackSec: timecentsToSec(iv(GEN.attackVolEnv, -12000) + pAdd(GEN.attackVolEnv)),
          holdSec: timecentsToSec(iv(GEN.holdVolEnv, -12000) + pAdd(GEN.holdVolEnv)),
          decaySec: timecentsToSec(iv(GEN.decayVolEnv, -12000) + pAdd(GEN.decayVolEnv)),
          sustainLevel: 10 ** (-Math.min(1440, Math.max(0, iv(GEN.sustainVolEnv, 0) + pAdd(GEN.sustainVolEnv))) / 200),
          releaseSec: timecentsToSec(iv(GEN.releaseVolEnv, -12000) + pAdd(GEN.releaseVolEnv)),
        });
      }
    }
    presets.push({ name: header.name, bank: header.bank, program: header.program, zones });
  }
  return presets;
}

export interface Sf2Note {
  /** GMプログラム番号(0基点)。ドラムはbank=128で叩く。 */
  program: number;
  bank: number;
  midi: number;
  /** 0..127 */
  velocity: number;
  startSec: number;
  durSec: number;
  /** パート別ミックス係数。 */
  gain: number;
  /** ポルタメント: このMIDIノートの音高から目標へ滑って入る。 */
  glideFromMidi?: number;
}

interface Voice {
  zone: Sf2Zone;
  note: Sf2Note;
  /** このゾーンのサンプルが属するフォントのPCM(スタック対応)。 */
  data: Int16Array;
  releaseStartSec: number;
  releaseSec: number;
}

/**
 * フォントの重ね。先頭が主フォントで、無いプリセットは後続が補う。
 * ワークステーション時代の「足りない音は隣のモジュールから鳴らす」MIDIレイヤリングを
 * 再生側で再現する仕組みで、部分的なフォント(実機抜粋のsf2等)を実用にする。
 */
export type Sf2FontStack = Sf2Font | readonly Sf2Font[];

const fontsOf = (stack: Sf2FontStack): readonly Sf2Font[] =>
  Array.isArray(stack) ? stack as readonly Sf2Font[] : [stack as Sf2Font];

/**
 * 段階制の解決: 「正確な(bank,program)一致」を全フォント順に探し、無ければ
 * 劣化代替(ドラムは任意のbank128→同番号→ピアノ)も同じ順で探す。
 * 「主フォントのピアノ」より「補完フォントの本物」を優先するのが狙い。
 * 波形を持たない目録だけのフォント(sf2-lazy.ts)にも同じ規則を使うため、型は構造で受ける。
 */
export function findSf2Preset<F extends { readonly presets: readonly Sf2Preset[] }>(
  fonts: readonly F[],
  bank: number,
  program: number,
): { preset: Sf2Preset; font: F } | null {
  for (const font of fonts) {
    const exact = font.presets.find((p) => p.bank === bank && p.program === program);
    if (exact && exact.zones.length > 0) return { preset: exact, font };
  }
  if (bank === 128) {
    for (const font of fonts) {
      const kit = font.presets.find((p) => p.bank === 128);
      if (kit && kit.zones.length > 0) return { preset: kit, font };
    }
  }
  for (const font of fonts) {
    const sameProgram = font.presets.find((p) => p.bank === 0 && p.program === program);
    if (sameProgram && sameProgram.zones.length > 0) return { preset: sameProgram, font };
  }
  for (const font of fonts) {
    const piano = font.presets.find((p) => p.bank === 0 && p.program === 0);
    if (piano && piano.zones.length > 0) return { preset: piano, font };
  }
  return null;
}

/** ノート列をモノラルPCMへオフライン合成する(単一ステム)。 */
export function renderSf2(
  font: Sf2FontStack,
  notes: readonly Sf2Note[],
  sampleRate: number,
  totalSec: number,
): Float32Array {
  return renderSf2Stems(font, notes, sampleRate, totalSec).main;
}

/**
 * 合成は加法なので、1パスで「本線」と「ノート別重み付き送り」の2ステムを出せる。
 * sendWeightは音価比例センド(時間マスキング則: 持続音はウェット、ランはドライ)の受け皿。
 */
export function renderSf2Stems(
  font: Sf2FontStack,
  notes: readonly Sf2Note[],
  sampleRate: number,
  totalSec: number,
  sendWeight?: (note: Sf2Note) => number,
): { main: Float32Array; send: Float32Array } {
  const fonts = fontsOf(font);
  const out = new Float32Array(Math.ceil(totalSec * sampleRate));
  const send = new Float32Array(sendWeight ? out.length : 0);
  const voices: Voice[] = [];
  const exclusiveActive = new Map<string, Voice>();
  const presetCache = new Map<number, { preset: Sf2Preset; font: Sf2Font } | null>();
  const sorted = [...notes].sort((a, b) => a.startSec - b.startSec);
  for (const note of sorted) {
    const pkey = (note.bank << 8) | note.program;
    let resolved = presetCache.get(pkey);
    if (resolved === undefined) {
      resolved = findSf2Preset(fonts, note.bank, note.program);
      presetCache.set(pkey, resolved);
    }
    if (!resolved) continue;
    for (const zone of resolved.preset.zones) {
      if (note.midi < zone.keyLo || note.midi > zone.keyHi) continue;
      if (note.velocity < zone.velLo || note.velocity > zone.velHi) continue;
      const voice: Voice = {
        zone,
        note,
        data: resolved.font.sampleData,
        releaseStartSec: note.startSec + note.durSec,
        releaseSec: zone.releaseSec,
      };
      if (zone.exclusiveClass > 0) {
        // 同一排他クラスの先行声部を即リリースへ落とす(ハイハットのチョーク)。
        const key = `${note.bank}:${zone.exclusiveClass}`;
        const previous = exclusiveActive.get(key);
        if (previous && previous.releaseStartSec > note.startSec) {
          previous.releaseStartSec = note.startSec;
          previous.releaseSec = 0.02;
        }
        exclusiveActive.set(key, voice);
      }
      voices.push(voice);
    }
  }

  const invSr = 1 / sampleRate;
  for (const voice of voices) {
    const { zone, note, data } = voice;
    const noteSendWeight = sendWeight ? sendWeight(note) : 0;
    const ratio = (zone.sample.rate * invSr)
      * 2 ** (((note.midi - zone.rootKey) * zone.scaleTuning + zone.cents) / 1200);
    // ポルタメント: 開始時は前音の音高、共有規則(glide.ts)の時間で目標へ等比で滑る。
    const glideCents = note.glideFromMidi !== undefined ? (note.glideFromMidi - note.midi) * 100 : 0;
    const glideSamples = glideCents !== 0
      ? Math.max(1, Math.floor(glideDurationSec(note.durSec) * sampleRate))
      : 0;
    let currentRatio = glideSamples > 0 ? ratio * 2 ** (glideCents / 1200) : ratio;
    // EMU互換: initialAttenuationは実測0.4倍で効く(fluidsynth互換。GeneralUser前提)。
    const baseAmp = 10 ** (-(zone.attenuationCb * 0.4) / 200)
      * (note.velocity / 127) ** 2
      * note.gain;
    if (baseAmp === 0) continue;
    const ampScale = baseAmp * (0.25 / 32768);
    const sendScale = ampScale * noteSendWeight;
    const hasSend = noteSendWeight > 0;
    const hasGlide = glideSamples > 0;
    const loops = zone.sampleModes === 1 || zone.sampleModes === 3;
    const startIndex = Math.floor(note.startSec * sampleRate);
    const releaseStartIndex = Math.floor(voice.releaseStartSec * sampleRate);
    const endIndex = Math.min(
      out.length,
      Math.floor((voice.releaseStartSec + voice.releaseSec + 0.05) * sampleRate),
    );
    if (startIndex >= endIndex) continue;
    let position = zone.sample.start;
    const sampleEnd = zone.sample.end;
    const loopStart = zone.sample.loopStart;
    const loopEnd = Math.min(zone.sample.loopEnd, sampleEnd);
    const loopLen = loopEnd - loopStart;
    const hasLoop = loops && loopLen > 0;
    const delaySec = zone.delaySec;
    const attackSec = Math.max(1e-6, zone.attackSec);
    const decaySec = Math.max(1e-6, zone.decaySec);
    const attackEnd = delaySec + zone.attackSec;
    const holdEnd = attackEnd + zone.holdSec;
    const decayEnd = holdEnd + zone.decaySec;
    const sustainLevel = zone.sustainLevel;
    // 等比減衰をループ外の係数計算＋毎サンプルの乗算漸化式に落とす（Math.pow の大量呼び出しを除去）。
    const decayMul = sustainLevel > 0 && sustainLevel < 1
      ? sustainLevel ** (1 / (decaySec * sampleRate))
      : sustainLevel >= 1 ? 1 : 0;
    const relEffSec = Math.max(0.005, voice.releaseSec);
    const releaseMul = 0.0001 ** (1 / (relEffSec * sampleRate));
    const delayIdx = startIndex + Math.ceil(delaySec * sampleRate);
    const attackIdx = startIndex + Math.ceil(attackEnd * sampleRate);
    const holdIdx = startIndex + Math.ceil(holdEnd * sampleRate);
    const decayIdx = startIndex + Math.ceil(decayEnd * sampleRate);
    let decayEnv = 1;
    let decayInit = false;
    let relEnv = 1;
    let relInit = false;
    for (let i = startIndex; i < endIndex; i++) {
      if (position + 1 >= sampleEnd) {
        if (hasLoop) position = loopStart + (position - loopEnd);
        else break;
      }
      if (hasLoop && position >= loopEnd) {
        position = loopStart + (position - loopEnd);
      }
      let env: number;
      if (i < delayIdx) {
        env = 0;
      } else if (i < attackIdx) {
        env = ((i - startIndex) * invSr - delaySec) / attackSec;
      } else if (i < holdIdx) {
        env = 1;
      } else if (i < decayIdx) {
        if (!decayInit) {
          // 初回のみ端数 dt から厳密に初期化して元実装との誤差を抑える。
          const dt = (i - startIndex) * invSr - holdEnd;
          decayEnv = sustainLevel > 0 && sustainLevel < 1
            ? sustainLevel ** (dt / decaySec)
            : sustainLevel >= 1 ? 1 : 0;
          decayInit = true;
        } else {
          decayEnv *= decayMul;
        }
        env = decayEnv > sustainLevel ? decayEnv : sustainLevel;
      } else {
        env = sustainLevel;
      }
      if (i >= releaseStartIndex) {
        if (!relInit) {
          const dtRelease = (i - releaseStartIndex) * invSr;
          relEnv = dtRelease === 0 ? 1 : 0.0001 ** (dtRelease / relEffSec);
          relInit = true;
        } else {
          relEnv *= releaseMul;
        }
        env *= relEnv;
        if (env < 0.00005) break;
      }
      if (env > 0) {
        const floor = position | 0;
        const s0 = data[floor]!;
        const sample = s0 + (position - floor) * (data[floor + 1]! - s0);
        out[i] = out[i]! + sample * env * ampScale;
        if (hasSend) send[i] = send[i]! + sample * env * sendScale;
      }
      if (hasGlide) {
        const elapsed = i - startIndex;
        if (elapsed >= glideSamples) {
          currentRatio = ratio;
        } else if ((elapsed & 31) === 0) {
          // 32サンプルごとの区分等比補間(サンプル毎のpowを避ける)。
          currentRatio = ratio * 2 ** ((glideCents * (1 - elapsed / glideSamples)) / 1200);
        }
      }
      position += currentRatio;
    }
  }
  // クリップはここでは掛けない。ミキサーがバス総和の一箇所でだけソフトクリップする
  // (センドがクリップ済み信号をタップしてミックスが非線形になるのを防ぐ)。
  return { main: out, send };
}
