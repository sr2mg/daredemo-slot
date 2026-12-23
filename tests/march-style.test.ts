import { describe, expect, it } from 'vitest';
import { arrangePiece } from '../src/audio/opll-arrange.js';
import { arrangeSf2Parts } from '../src/audio/pcm-arrange.js';
import { compose } from '../src/core/music/compose.js';
import { diagnosePiece, validatePiece } from '../src/core/music/diagnostics.js';
import { resolveForm, sectionStartBars, totalBars, validateForm } from '../src/core/music/form.js';
import { canonicalForm } from '../src/core/music/options.js';
import { CHORDS, harmonicFunctionForToken, kitUsesHat, PROGRESSIONS, STYLES } from '../src/core/music/theory.js';
import type { ComposeOptions, SongFormSpec } from '../src/core/music/types.js';

describe('マーチ様式と行進曲の3要素', () => {
  const marchStyle = STYLES.find((style) => style.id === 'march')!;

  it('1. PCM の裏打ち伴奏型(offbeat): 4/4 は 8 分裏(+0.5)、12/8(6/8系)は 3 連後ろ(+2/3)で短くブロックコードを切る', () => {
    const piece44 = compose({
      progressionId: 'march-period', styleId: 'march', keyRoot: 5, bpm: 120,
      form: 'loop8', soundChip: 'pcm', intro: false, seed: 12,
    });
    expect(piece44.arrangementPlan.sections[0]!.accompaniment).toBe('offbeat');
    expect(piece44.arrangementPlan.sections[0]!.backingRhythm).toBe('offbeat');
    const spb = 60 / piece44.bpm;
    const parts44 = arrangeSf2Parts(piece44);
    const onsets44 = [...new Set(parts44.backing.map((note) => Math.round((note.startSec / spb) * 1000) / 1000))];
    expect(onsets44.length).toBe(8 * 4);
    for (const onset of onsets44) {
      const frac = onset - Math.floor(onset);
      expect(frac).toBeCloseTo(0.5, 2);
    }
    for (const note of parts44.backing) {
      // 次の拍頭へ被らないスタッカート音価(≤0.3拍)。
      expect(note.durSec / spb).toBeLessThanOrEqual(0.3);
      expect(note.program).toBe(60); // French Horn
    }
    // ベース(チューバ 58)は各拍頭で根音と5度を交互に踏み、伴奏と表裏で噛み合う。
    expect(parts44.bass.every((note) => note.program === 58)).toBe(true);
    const bassOnsets = parts44.bass
      .filter((note) => Math.abs((note.startSec / spb) - Math.round(note.startSec / spb)) < 1e-3)
      .map((note) => Math.round(note.startSec / spb));
    expect(bassOnsets.slice(0, 4)).toEqual([0, 1, 2, 3]);

    // 6/8系複合拍子マーチ(4x3 = 12/8): 裏打ちは各拍の 2/3 位置(ブン・ー・チャ)へ導出される。
    const form68: SongFormSpec = {
      sections: [{ id: 'A', role: 'hook', bars: 8, energy: 3, theme: 'A', grouping: '4x3' }],
      ending: 'loop',
    };
    const piece68 = compose({
      progressionId: 'march-period', styleId: 'march', keyRoot: 10, bpm: 120,
      form: form68, soundChip: 'pcm', intro: false, seed: 12,
    });
    const parts68 = arrangeSf2Parts(piece68);
    const onsets68 = [...new Set(parts68.backing.map((note) => (note.startSec / spb)))];
    expect(onsets68.length).toBe(8 * 4);
    for (const onset of onsets68) {
      const frac = onset - Math.floor(onset + 1e-6);
      expect(frac).toBeCloseTo(2 / 3, 2);
    }

    // 保続型の様式(rock)でも区間明示で accompaniment: 'offbeat' を指定すれば OPLL/PCM とも裏打ちになる。
    const rockOffbeat = compose({
      progressionId: 'royal-pop', styleId: 'rock', keyRoot: 0, bpm: 120, seed: 3, intro: false,
      form: { sections: [{ id: 'A', role: 'hook', bars: 4, energy: 3, theme: 'A', accompaniment: 'offbeat' }], ending: 'loop' },
    });
    const opllRock = arrangePiece(rockOffbeat, 'rock');
    const backingBeats = opllRock.channelNotes.filter((n) => n.part === 'backing').map((n) => n.beat - Math.floor(n.beat));
    expect(backingBeats.length).toBeGreaterThan(0);
    for (const frac of backingBeats) expect(frac).toBeCloseTo(0.5, 2);
  });

  it('2. マーチング打楽器: ハット・タムを一切鳴らさず、合わせシンバルとクレッシェンド小太鼓ロールで分節する', () => {
    expect(marchStyle.percussion.kind).toBe('kit');
    if (marchStyle.percussion.kind === 'kit') {
      expect(kitUsesHat(marchStyle.percussion)).toBe(false);
    }
    const piece = compose({
      progressionId: 'march-period', styleId: 'march', keyRoot: 5, bpm: 120,
      form: 'march', soundChip: 'pcm', seed: 7,
    });
    // イントロ・本編・境界フィル・トリオ・終止の全区間で hat と tom は 0 発。
    expect(piece.drums.filter((d) => d.inst === 'hat')).toEqual([]);
    expect(piece.drums.filter((d) => d.inst === 'tom')).toEqual([]);
    // 大太鼓・小太鼓・合わせシンバルだけで構成される。
    expect(piece.drums.filter((d) => d.inst === 'kick').length).toBeGreaterThan(50);
    expect(piece.drums.filter((d) => d.inst === 'snare').length).toBeGreaterThan(50);
    // 区間頭以外の平時にも合わせシンバル(cymbal レーン)が鳴る。
    const starts = new Set(sectionStartBars(resolveForm('march')).map((bar) => piece.loopStartBeat + bar * 4));
    const lastBarStart = piece.beats - 4;
    const midSectionCymbals = piece.drums.filter(
      (d) => d.inst === 'cymbal' && d.beat >= piece.loopStartBeat && d.beat < lastBarStart && !starts.has(d.beat),
    );
    expect(midSectionCymbals.length).toBeGreaterThan(0);

    // ファンファーレ導入が選ばれた曲では、2小節目はタム回しではなくクレッシェンドする小太鼓ロールで本編へ渡す。
    const fanfarePiece = [0, 1, 2, 3, 4, 5, 6, 8].map((seed) => compose({
      progressionId: 'march-period', styleId: 'march', keyRoot: 5, bpm: 120,
      form: 'march', soundChip: 'pcm', seed,
    })).find((candidate) => candidate.introRole === 'fanfare')!;
    expect(fanfarePiece).toBeDefined();
    expect(fanfarePiece.drums.filter((d) => d.inst === 'hat' || d.inst === 'tom')).toEqual([]);
    const introRoll = fanfarePiece.drums
      .filter((d) => d.inst === 'snare' && d.beat >= 6 && d.beat < fanfarePiece.loopStartBeat)
      .sort((a, b) => a.beat - b.beat);
    expect(introRoll.length).toBeGreaterThanOrEqual(4);
    expect((introRoll.at(-1)!.velocity ?? 1)).toBeGreaterThan(introRoll[0]!.velocity ?? 1);
  });

  it('3. 付点16分細分(dotted)と II7→V 進行、下属調(+5半音)トリオ転調の行進曲プリセットが全音源・両調性で検証を通る', () => {
    const marchForm = resolveForm('march');
    expect(totalBars(marchForm)).toBe(52);
    expect(marchForm.ending).toBe('final');
    expect(validateForm(marchForm, { tonality: 'major', progressionId: 'march-period' })).toEqual([]);

    // どのキーで鳴らしても T・D・T' が下属調(+5半音)へ転調し、Grandioso(T')は T の主題を転調先の高さで帰還させる。
    for (const keyRoot of [0, 5, 10]) {
      const expectedTrioKey = (keyRoot + 5) % 12;
      const piece = compose({
        progressionId: 'march-period', styleId: 'march', keyRoot, bpm: 120,
        form: 'march', soundChip: 'pcm', seed: 19,
      });
      expect(validatePiece(piece), `key=${keyRoot}`).toEqual([]);
      expect(diagnosePiece(piece).issues.filter((i) => i.severity === 'error'), `key=${keyRoot}`).toEqual([]);

      const sectionKeys = piece.songPlan.form.sections.map((s) => [s.id, s.keyRoot]);
      expect(sectionKeys).toEqual([
        ['A', keyRoot],
        ["A'", keyRoot],
        ['B', keyRoot],
        ["B'", keyRoot],
        ['T', expectedTrioKey],
        ['D', expectedTrioKey],
        ["T'", expectedTrioKey],
      ]);

      // ドッグファイト(D, pulse 4小節)の末尾は下属調の主要ドミナントへ寄り、Grandioso(T')を強く呼ぶ。
      const dSection = piece.songPlan.form.sections.find((s) => s.id === 'D')!;
      const dLastBar = piece.songPlan.harmony[dSection.startBar + dSection.bars - 1]!;
      expect(harmonicFunctionForToken(dLastBar.tokens.at(-1)!)).toBe('dominant');

      // 4/4(4x2)では dotted 細分が発火し、拍頭の 16 分前(x.75 拍)にタッカの装飾音が入る。
      const dottedPickups = piece.melody.filter(
        (n) => n.role === 'ornament' && Math.abs(((n.beat % 1) + 1) % 1 - 0.75) < 1e-3,
      );
      expect(dottedPickups.length, `dotted pickups key=${keyRoot}`).toBeGreaterThan(0);

      // PCM の受け渡し: 主部/Grandioso=トランペット(56)、第2株=ブラス(61)、トリオ=クラリネット(71)、ハモリあり。
      const parts = arrangeSf2Parts(piece);
      const leadPrograms = new Set(parts.lead.map((n) => n.program));
      expect(leadPrograms.has(56)).toBe(true);
      expect(leadPrograms.has(61)).toBe(true);
      expect(leadPrograms.has(71)).toBe(true);
      expect(parts.duet.length).toBeGreaterThan(0);
    }

    // 全音源(OPLL / 2A03 / PCM) × 両調性でエラーゼロ。
    for (const soundChip of ['opll', 'nes2a03', 'pcm'] as const) {
      for (const tonality of ['major', 'minor'] as const) {
        const opts: ComposeOptions = {
          progressionId: 'march-period', styleId: 'march', keyRoot: 3, bpm: 120,
          form: 'march', tonality, soundChip, seed: 23,
        };
        const piece = compose(opts);
        expect(validatePiece(piece), `${soundChip}/${tonality}`).toEqual([]);
      }
    }

    // march-period の全レシピで II7 の直後は必ず V 系(root=7)で受け、偽解決しない。
    const prog = PROGRESSIONS.find((p) => p.id === 'march-period')!;
    for (const recipe of [prog.defaultChoice, ...prog.variations]) {
      const slot2 = prog.slots[2]![recipe[2]!]!;
      const slot3 = prog.slots[3]![recipe[3]!]!;
      if (slot2.at(-1) === 'II7') {
        expect(CHORDS[slot3[0]!]!.root).toBe(7);
      }
    }

    // keyOffset の検証と正準化。
    const badBoth: SongFormSpec = {
      sections: [{ id: 'A', role: 'hook', bars: 8, energy: 3, theme: 'A', keyRoot: 5, keyOffset: 5 }],
      ending: 'loop',
    };
    expect(validateForm(badBoth, { tonality: 'major', progressionId: 'royal-pop' })[0]?.message)
      .toContain('併用できない');
    const customOffset: SongFormSpec = {
      sections: [
        { id: 'A', role: 'hook', bars: 8, energy: 3, theme: 'A' },
        { id: 'T', role: 'relief', bars: 8, energy: 2, theme: 'T', keyOffset: 5 },
      ],
      ending: 'final',
    };
    const canonical = canonicalForm(customOffset, { progressionId: 'march-period', keyRoot: 0, tonality: 'major' }) as SongFormSpec;
    expect(canonical.sections[1]!.keyOffset).toBe(5);
  });
});
