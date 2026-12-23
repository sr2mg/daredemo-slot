/**
 * Phase 2 拡張: ローカル WAV ワンショットを内蔵モダンシンセの `SynthDrumProvider` へ繋ぐ。
 *
 * 外部依存ゼロの純 TypeScript RIFF WAVE パーサ（8/16/24/32bit PCM および IEEE float 32bit、
 * モノ/ステレオ両対応）と、ファイル名からのスロット自動推論・線形補間リサンプリング配置を備える。
 * スロット本体バンドルへ引き込まないよう、UI 層から動的 import でロードする。
 */

import type { DrumEvent } from '../core/music/types.js';
import type { StereoWave } from './stage.js';
import type { SynthDrumProvider } from './synth-drums.js';

export type WavDrumSlot = 'kick' | 'snare' | 'ghost' | 'hat' | 'hatOpen' | 'tom' | 'cymbal';

export interface ParsedWav {
  sampleRate: number;
  left: Float32Array;
  right: Float32Array;
}

const tagAt = (view: DataView, offset: number): string => String.fromCharCode(
  view.getUint8(offset),
  view.getUint8(offset + 1),
  view.getUint8(offset + 2),
  view.getUint8(offset + 3),
);

/** 標準 RIFF WAVE（PCM 8/16/24/32bit・IEEE float 32bit）をパースしてステレオ正規化波形を返す。 */
export function parseWav(buffer: ArrayBuffer): ParsedWav {
  if (buffer.byteLength < 44) throw new Error('WAV ファイルが短すぎます');
  const view = new DataView(buffer);
  if (tagAt(view, 0) !== 'RIFF' || tagAt(view, 8) !== 'WAVE') {
    throw new Error('RIFF WAVE 形式ではないファイルです');
  }

  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataSize = 0;

  let at = 12;
  while (at + 8 <= buffer.byteLength) {
    const id = tagAt(view, at);
    const size = view.getUint32(at + 4, true);
    const body = at + 8;
    if (body > buffer.byteLength) break;
    if (id === 'fmt ' && size >= 16) {
      audioFormat = view.getUint16(body, true);
      channels = view.getUint16(body + 2, true);
      sampleRate = view.getUint32(body + 4, true);
      bitsPerSample = view.getUint16(body + 14, true);
    } else if (id === 'data') {
      dataOffset = body;
      dataSize = Math.min(size, buffer.byteLength - body);
    }
    at = body + size + (size & 1);
  }

  if (dataOffset < 0 || channels < 1 || sampleRate < 1000) {
    throw new Error('WAV の fmt / data チャンクが不正です');
  }
  const bytesPerSample = Math.max(1, bitsPerSample >> 3);
  const frameSize = bytesPerSample * channels;
  const frames = Math.floor(dataSize / frameSize);
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);

  const readSample = (offset: number): number => {
    if (audioFormat === 3 && bitsPerSample === 32) {
      const v = view.getFloat32(offset, true);
      return Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0;
    }
    if (audioFormat !== 1) throw new Error(`未対応の WAV フォーマットです (format=${audioFormat}, bits=${bitsPerSample})`);
    if (bitsPerSample === 8) return (view.getUint8(offset) - 128) / 128;
    if (bitsPerSample === 16) return view.getInt16(offset, true) / 32768;
    if (bitsPerSample === 24) {
      const lo = view.getUint8(offset);
      const mid = view.getUint8(offset + 1);
      const hi = view.getInt8(offset + 2);
      return ((hi << 16) | (mid << 8) | lo) / 8388608;
    }
    if (bitsPerSample === 32) return view.getInt32(offset, true) / 2147483648;
    throw new Error(`未対応のビット深度です (${bitsPerSample}bit)`);
  };

  for (let i = 0; i < frames; i++) {
    const base = dataOffset + i * frameSize;
    const l = readSample(base);
    const r = channels >= 2 ? readSample(base + bytesPerSample) : l;
    left[i] = l;
    right[i] = r;
  }
  return { sampleRate, left, right };
}

/** ファイル名からドラムスロットを自動推論する。 */
export function inferWavDrumSlot(filename: string): WavDrumSlot | null {
  const lower = filename.toLowerCase();
  if (/kick|\bbd\b|bd[_.-]/.test(lower)) return 'kick';
  if (/ghost|rim/.test(lower)) return 'ghost';
  if (/snare|\bsd\b|sd[_.-]|clap/.test(lower)) return 'snare';
  if (/open|\boh\b|oh[_.-]|hat[_ .-]?o/.test(lower)) return 'hatOpen';
  if (/hat|\bhh\b|hh[_.-]|shaker|\bch\b|ch[_.-]/.test(lower)) return 'hat';
  if (/tom/.test(lower)) return 'tom';
  if (/crash|cym|ride/.test(lower)) return 'cymbal';
  return null;
}

/** 複数 WAV ワンショットから `SynthDrumProvider` を組み立てる。 */
export function createWavDrumProvider(
  id: string,
  samples: Partial<Record<WavDrumSlot, ParsedWav>>,
): SynthDrumProvider {
  return {
    id,
    render(events: readonly DrumEvent[], toSec, sampleRate, totalSec): StereoWave {
      const length = Math.max(0, Math.ceil(totalSec * sampleRate));
      const outL = new Float32Array(length);
      const outR = new Float32Array(length);
      const sorted = [...events].sort((a, b) => a.beat - b.beat);

      const hatTimes: number[] = [];
      for (const ev of sorted) {
        if (ev.inst === 'hat') hatTimes.push(toSec(ev.beat));
      }
      let hatCursor = 0;

      for (const ev of sorted) {
        const vel = Math.max(0.05, Math.min(1, ev.velocity ?? 1));
        const startSec = toSec(ev.beat);
        let wav: ParsedWav | undefined;
        let isOpenHat = false;
        if (ev.inst === 'kick') wav = samples.kick;
        else if (ev.inst === 'snare') wav = vel < 0.55 ? (samples.ghost ?? samples.snare) : samples.snare;
        else if (ev.inst === 'hat') {
          isOpenHat = ev.open === true;
          wav = isOpenHat ? (samples.hatOpen ?? samples.hat) : samples.hat;
        } else if (ev.inst === 'tom') wav = samples.tom;
        else if (ev.inst === 'cymbal') wav = samples.cymbal;

        const nextHatTime = ev.inst === 'hat' && hatCursor + 1 < hatTimes.length
          ? hatTimes[hatCursor + 1]!
          : totalSec;
        if (ev.inst === 'hat') hatCursor++;

        if (!wav || wav.left.length < 2) continue;
        const startIdx = Math.max(0, Math.floor(startSec * sampleRate));
        if (startIdx >= length) continue;

        const ratio = wav.sampleRate / sampleRate;
        const maxOutFrames = Math.min(length - startIdx, Math.floor((wav.left.length - 1) / ratio));
        const chokeSamples = isOpenHat ? Math.max(64, Math.floor(Math.max(0.03, nextHatTime - startSec) * sampleRate)) : maxOutFrames;
        const fadeLen = Math.max(1, Math.round(0.018 * sampleRate));
        const limit = isOpenHat ? Math.min(maxOutFrames, chokeSamples + fadeLen) : maxOutFrames;
        const gain = 0.92 * (0.28 + 0.72 * vel);

        for (let i = 0; i < limit; i++) {
          const pos = i * ratio;
          const idx = Math.floor(pos);
          const frac = pos - idx;
          if (idx + 1 >= wav.left.length) break;
          const env = isOpenHat && i >= chokeSamples
            ? Math.max(0, 1 - (i - chokeSamples) / fadeLen)
            : 1;
          const l = wav.left[idx]! + frac * (wav.left[idx + 1]! - wav.left[idx]!);
          const r = wav.right[idx]! + frac * (wav.right[idx + 1]! - wav.right[idx]!);
          outL[startIdx + i] = outL[startIdx + i]! + l * gain * env;
          outR[startIdx + i] = outR[startIdx + i]! + r * gain * env;
        }
      }
      return { left: outL, right: outR };
    },
  };
}
