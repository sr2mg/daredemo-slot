import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compose } from '../src/core/music/compose.js';
import { diagnosePiece, validatePiece } from '../src/core/music/diagnostics.js';
import { auditPieceInvariants } from '../src/core/music/audit.js';
import { resolveForm, totalBars, validateForm } from '../src/core/music/form.js';
import { canonicalForm } from '../src/core/music/options.js';
import { digestPiece } from '../src/core/music/piece-diff.js';
import { arrangeSf2Parts, renderSf2Bgm, SF2_SAMPLE_RATE } from '../src/audio/pcm-arrange.js';
import { arrangePiece } from '../src/audio/opll-arrange.js';
import { pieceToSmf } from '../src/audio/midi-export.js';
import { buildKickDuckGain, onePoleHighpass, resonantLowpass } from '../src/audio/effects.js';
import { parseSf2 } from '../src/audio/sf2.js';
import { scoreLanes } from '../src/ui/composer/piece-view.js';
import type { ComposeOptions, SongFormSpec } from '../src/core/music/types.js';

const rmsOf = (wave: Float32Array, fromSec: number, toSec: number, sr: number): number => {
  const start = Math.max(0, Math.floor(fromSec * sr));
  const end = Math.min(wave.length, Math.ceil(toSec * sr));
  if (end <= start) return 0;
  let sum = 0;
  for (let i = start; i < end; i++) sum += wave[i]! * wave[i]!;
  return Math.sqrt(sum / (end - start));
};

const deepHouseForm = (ending: SongFormSpec['ending'] = 'fade'): SongFormSpec => ({
  sections: [
    { id: 'Intro', role: 'hook', bars: 4, energy: 1, theme: 'I', texture: 'groove', progressionId: 'house-vamp', mute: ['lead', 'stab'] },
    { id: 'A', role: 'hook', bars: 8, energy: 3, theme: 'A', accompaniment: 'padAndStab' },
    { id: 'B', role: 'development', bars: 8, energy: 4, theme: 'B', accompaniment: 'padAndStab' },
    { id: 'Outro', role: 'finale', bars: 4, energy: 1, theme: 'I', texture: 'groove', progressionId: 'house-vamp', mute: ['lead', 'backing', 'stab'] },
  ],
  ending,
});

describe('1. 区間パート消音 (mute)・groove・fade 終止', () => {
  it('canonicalForm は mute を重複除去・PCM_PARTS順へ正準化する', () => {
    const normalized = canonicalForm(
      {
        sections: [{ id: 'A', role: 'hook', bars: 4, energy: 2, theme: 'A', mute: ['drums', 'lead', 'drums', 'bass'] }],
        ending: 'fade',
      },
      { progressionId: 'deep-house-loop', keyRoot: 11, tonality: 'minor' },
    ) as SongFormSpec;
    expect(normalized.sections[0]!.mute).toEqual(['lead', 'bass', 'drums']);
  });

  it('mute は各声部を区間限定で消し、groove は先頭区間に置けて accompaniment を保てる', () => {
    const form: SongFormSpec = {
      sections: [
        { id: 'Intro', role: 'hook', bars: 4, energy: 2, theme: 'I', texture: 'groove', accompaniment: 'padAndStab', progressionId: 'house-vamp' },
        { id: 'Mute', role: 'development', bars: 8, energy: 3, theme: 'A', accompaniment: 'padAndStab', mute: ['drums', 'bass', 'backing', 'stab'] },
        { id: 'Full', role: 'finale', bars: 8, energy: 4, theme: 'B', accompaniment: 'padAndStab' },
      ],
      ending: 'fade',
    };
    expect(validateForm(form, { tonality: 'minor', progressionId: 'deep-house-loop' }).filter((i) => i.level === 'error')).toEqual([]);
    const piece = compose({
      progressionId: 'deep-house-loop', styleId: 'deepHouse', keyRoot: 11, bpm: 128,
      tonality: 'minor', form, seed: 11, soundChip: 'pcm', intro: false,
    });
    expect(validatePiece(piece)).toEqual([]);
    // 先頭 groove 区間 (0..16拍): 旋律なし・ドラムとベースとスタブあり
    expect(piece.melody.filter((n) => n.beat < 16)).toEqual([]);
    expect(piece.drums.some((d) => d.beat < 16)).toBe(true);
    expect(piece.bass.some((n) => n.beat < 16)).toBe(true);
    expect(piece.stab.some((n) => n.beat < 16)).toBe(true);
    // Mute 区間 (16..48拍): ドラム/ベース/スタブ/PCM伴奏なし
    expect(piece.drums.filter((d) => d.beat >= 16 && d.beat < 48)).toEqual([]);
    expect(piece.bass.filter((n) => n.beat >= 16 && n.beat < 48)).toEqual([]);
    expect(piece.stab.filter((n) => n.beat >= 16 && n.beat < 48)).toEqual([]);
    const spb = 60 / piece.bpm;
    const pcm = arrangeSf2Parts(piece);
    expect(pcm.backing.filter((n) => n.startSec >= 16 * spb && n.startSec < 48 * spb - 1e-4)).toEqual([]);
    // OPLL・UIレーンも backing ミュート区間を外す
    const opll = arrangePiece(piece, piece.styleId);
    expect(opll.channelNotes.filter((n) => n.part === 'backing' && n.beat >= 16 && n.beat < 48)).toEqual([]);
    const backingLane = scoreLanes(piece).find((lane) => lane.id === 'backing')!;
    expect(backingLane.notes.filter((n) => n.beat >= 16 && n.beat < 48)).toEqual([]);
    // fade 終止は終止和音/ターンアラウンドを強制しない
    expect(piece.phrasePlan.bars.at(-1)?.cadence).toBeNull();
  });
});

describe('2. 持続ループモード・sync16ベース・16分リフ', () => {
  it('flow=loop は breakdown/entrance/exitFill を出さず、上昇境界で hatDrop を立てて後半のハットを落とす', () => {
    const piece = compose({
      progressionId: 'deep-house-loop', styleId: 'deepHouse', keyRoot: 11, bpm: 128,
      tonality: 'minor', form: deepHouseForm('fade'), seed: 23, soundChip: 'pcm', intro: false,
    });
    for (const section of piece.arrangementPlan.sections) {
      expect(section.drum).not.toBe('breakdown');
      expect(section.entrance).toBe('none');
      expect(section.exitFill).toBe('none');
    }
    const introPlan = piece.arrangementPlan.sections[0]!;
    expect(introPlan.exitTransition).toBe('hatDrop');
    // Intro最終小節(bar 3: 12..16拍)の後半(14..16拍)にハットがない
    expect(piece.drums.filter((d) => d.inst === 'hat' && d.beat >= 14 && d.beat < 16)).toEqual([]);
    // 前半(12..14拍)にはハットがある
    expect(piece.drums.some((d) => d.inst === 'hat' && d.beat >= 12 && d.beat < 14)).toBe(true);
  });

  it('sync16 ベースは低音域窓に収まり16分シンコペ打点を持つ。16分リフは奇数16分ステップを含み診断エラー0', () => {
    const piece = compose({
      progressionId: 'deep-house-loop', styleId: 'deepHouse', keyRoot: 11, bpm: 128,
      tonality: 'minor', form: deepHouseForm('fade'), seed: 31, soundChip: 'pcm', intro: false,
    });
    expect(piece.bass.length).toBeGreaterThan(0);
    expect(piece.bass.every((n) => n.midi >= 28 && n.midi <= 57)).toBe(true);
    expect(piece.bass.some((n) => Math.abs(((n.beat * 4) % 2) - 1) < 0.05)).toBe(true);
    const riffBars = piece.phrasePlan.bars.filter((bar) => bar.riff16Steps !== undefined);
    expect(riffBars.length).toBeGreaterThan(0);
    expect(riffBars.some((bar) => bar.riff16Steps!.some((step) => step % 2 === 1))).toBe(true);
    expect(diagnosePiece(piece).issues.filter((issue) => issue.severity === 'error')).toEqual([]);
  });
});

describe('3. 和声スタブ声部 (stab / padAndStab)', () => {
  it('PCM/OPLL で stab を発音し、2A03 では pad へフォールバックする', () => {
    const base: ComposeOptions = {
      progressionId: 'deep-house-loop', styleId: 'deepHouse', keyRoot: 11, bpm: 128,
      tonality: 'minor', form: deepHouseForm('fade'), seed: 7, intro: false,
    };
    const pcm = compose({ ...base, soundChip: 'pcm' });
    expect(pcm.stab.length).toBeGreaterThan(0);
    expect(arrangeSf2Parts(pcm).stab.length).toBe(pcm.stab.length);
    const digest = digestPiece(pcm);
    expect(digest.sections.some((s) => s.parts.stab !== undefined)).toBe(true);
    // MIDI 出力は ch6 (0x96) にスタブを書く
    const smf = pieceToSmf(pcm);
    let hasCh6NoteOn = false;
    for (let i = 0; i < smf.length; i++) if (smf[i] === 0x96) { hasCh6NoteOn = true; break; }
    expect(hasCh6NoteOn).toBe(true);

    const opll = compose({ ...base, soundChip: 'opll' });
    expect(opll.stab.length).toBeGreaterThan(0);
    const arrangedOpll = arrangePiece(opll, opll.styleId);
    expect(arrangedOpll.voiceStats.parts.stab.assigned + arrangedOpll.voiceStats.parts.stab.dropped).toBeGreaterThan(0);

    const nes = compose({ ...base, soundChip: 'nes2a03' });
    expect(nes.stab).toEqual([]);
    expect(nes.arrangementPlan.sections.every((s) => s.accompaniment === 'pad')).toBe(true);
    const nesDigest = digestPiece(nes);
    expect(nesDigest.sections.every((s) => !('stab' in s.parts))).toBe(true);
  });
});

describe('4. PCM DSP・サイドチェイン・実フォントレンダリング', () => {
  it('HPF / 動的レゾナントLPF / キックダッキングが有限で期待特性を満たす', () => {
    const sr = 44100;
    const len = sr;
    // 高域サイン波に LPF を掛けると減衰し、低域サイン波に HPF を掛けると減衰する
    const high = new Float32Array(len);
    const low = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      high[i] = Math.sin((2 * Math.PI * 6000 * i) / sr);
      low[i] = Math.sin((2 * Math.PI * 60 * i) / sr);
    }
    const rawHighRms = rmsOf(high, 0.2, 0.8, sr);
    const rawLowRms = rmsOf(low, 0.2, 0.8, sr);
    resonantLowpass(high, sr, (i) => 600 + (i / len) * 600, 1.2);
    onePoleHighpass(low, sr, 400);
    expect(high.some((v) => !Number.isFinite(v))).toBe(false);
    expect(low.some((v) => !Number.isFinite(v))).toBe(false);
    expect(rmsOf(high, 0.2, 0.8, sr)).toBeLessThan(rawHighRms * 0.25);
    expect(rmsOf(low, 0.2, 0.8, sr)).toBeLessThan(rawLowRms * 0.25);

    const duck = buildKickDuckGain([0, 0.5], sr, sr, 0.5, 0.6);
    expect(duck[Math.round(0.006 * sr)]!).toBeLessThan(0.5);
    expect(duck[Math.round(0.49 * sr)]!).toBeGreaterThan(0.85);
  });

  it('同梱GeneralUser GSで deepHouse fade 曲を合成でき、NaN無し・末尾がフェードアウトする', async () => {
    const form: SongFormSpec = {
      sections: [
        { id: 'A', role: 'hook', bars: 4, energy: 3, theme: 'A', accompaniment: 'padAndStab', progressionId: 'house-vamp' },
        { id: 'Outro', role: 'finale', bars: 4, energy: 1, theme: 'A', texture: 'groove', progressionId: 'house-vamp', mute: ['lead'] },
      ],
      ending: 'fade',
    };
    const piece = compose({
      progressionId: 'house-vamp', styleId: 'deepHouse', keyRoot: 11, bpm: 128,
      tonality: 'minor', form, seed: 42, soundChip: 'pcm', intro: false,
    });
    const buffer = readFileSync('public/soundfonts/GeneralUser-GS.sf2');
    const arrayBuffer =
      buffer.byteOffset === 0 && buffer.byteLength === buffer.buffer.byteLength && buffer.buffer instanceof ArrayBuffer
        ? buffer.buffer
        : buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    const font = parseSf2(arrayBuffer);
    const rendered = await renderSf2Bgm(piece, font);
    expect(rendered.sampleRate).toBe(SF2_SAMPLE_RATE);
    expect(rendered.wave.some((v) => !Number.isFinite(v))).toBe(false);
    expect(rendered.waveRight!.some((v) => !Number.isFinite(v))).toBe(false);
    expect(rmsOf(rendered.wave, 0.5, 4.0, SF2_SAMPLE_RATE)).toBeGreaterThan(0.01);
    const tailRms = rmsOf(rendered.wave, rendered.loopEnd - 0.15, rendered.loopEnd, SF2_SAMPLE_RATE);
    expect(tailRms).toBeLessThan(0.01);
  });
});

describe('5. deepHouse 88小節プリセット (全音源×長短調)', () => {
  it('resolveForm が88小節で、3音源×2調性の全6通りでエラー0・不変条件違反0', () => {
    const form = resolveForm('deepHouse');
    expect(totalBars(form)).toBe(88);
    expect(form.ending).toBe('fade');
    for (const soundChip of ['opll', 'nes2a03', 'pcm'] as const) {
      for (const tonality of ['minor', 'major'] as const) {
        const piece = compose({
          progressionId: 'deep-house-loop', styleId: 'deepHouse', keyRoot: 11, bpm: 128,
          tonality, form: 'deepHouse', seed: 101, soundChip,
        });
        expect(validatePiece(piece), `${soundChip}/${tonality}`).toEqual([]);
        expect(diagnosePiece(piece).issues.filter((i) => i.severity === 'error'), `${soundChip}/${tonality}`).toEqual([]);
        expect(auditPieceInvariants(piece), `${soundChip}/${tonality}`).toEqual([]);
      }
    }
  });
});
