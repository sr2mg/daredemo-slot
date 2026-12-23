/**
 * 決定論的な作曲エンジン（サウンドテスト用）。
 * 決定順序は「テンポ・キー → スタイル → フォーム → コード進行 → モチーフ → メロディ」の
 * トップダウン（docs 未整備。UI の SoundTestPanel が唯一の呼び出し元）。
 * 同一シード + 同一オプションなら常に同じ Piece を返す（Xoshiro128 再利用）。
 *
 * メロディの制約:
 * - 強拍（1・3 拍目）はその時点のコードトーンに限定
 * - 弱拍は 2 小節単位の動き方を反復し、スケール音の順次進行 or コードトーンへの跳躍
 * - クライマックス（最高音）はフォーム後半の2候補からシードで選び、頭に1箇所
 * - 最終小節の後半は音を減らしてループの頭に「渡す」
 *
 * データモデル（Piece / ComposeOptions / 各設計図の型）は types.ts が正本。
 */

import { Xoshiro128 } from '../rng.js';
import type { Rng } from '../rng.js';
import {
  CHORDS, COUNTER_HI, COUNTER_LO, MELODY_HI, MELODY_LO, PROGRESSIONS, STYLES, chordName,
  chordScalePcs, drumPatternStep, harmonicFunctionForToken, progressionForTonality,
} from './theory.js';
import { idiomFor } from './melodic-idiom.js';
import type { StyleDef } from './theory.js';
import { featuredGuideStrand } from './voice-leading.js';
import { arrangementPlanFor, arrangementSectionFor } from './arrangement.js';
import {
  formErrorMessage, formPresetIdOf, gridAtBeat, groupingAt, introDefaultFor, resolveForm, sectionIndexAt, sectionRng, sectionStreamSeed,
  totalBars, validateForm,
} from './form.js';
import { effectiveGroove, gridFor, stepBeat, strongBeatOffsets } from './grid.js';
import type { GridDef } from './grid.js';
import { defaultChoiceFor, variedChoiceFor as chooseVariedHarmony } from './harmony-plan.js';
import {
  DEFAULT_GROOVE_FEEL, grooveBeat, grooveFor, hasStraightSixteenths, tripletHatOffsets,
} from './groove.js';
import type { GrooveFeel } from './groove.js';
import { groupingDissonanceFor } from './metric-modulation.js';
import { selectTensionPcs } from './tension.js';
import { capabilitiesFor } from './sound-capabilities.js';
import { resolveDevices } from './devices.js';
import { applyDiminution } from './diminution.js';
import { applyDrumArticulation } from './drum-articulation.js';
import { duetLayerFor } from './duet.js';
import { applyGlideMarks } from './glide.js';
import {
  appoggiaturaRatePercent, fragmentOf, invertTheme, realizeDegree,
  themeDegreeSpan, themeFromGesture, transposeTheme,
} from './melodic-theme.js';
import type { ThemeSpec } from './melodic-theme.js';
import {
  createSongPlan,
  resolveMelodicLanguage,
  resolveTonality,
} from './song-plan.js';
import type {
  ArrangementPlan,
  BassLinePolicy,
  CadenceType,
  ChordEvent,
  ComposeInput,
  DiminutionPolicy,
  DrumEvent,
  DuetPolicy,
  GlidePolicy,
  HarmonicFunction,
  IntroRole,
  JapanesePlan,
  JapaneseScale,
  JapaneseScaleChoice,
  MelodicLanguage,
  MelodicMotif,
  MelodyEdit,
  MotifMove,
  MotifTransform,
  NoteArticulation,
  NoteEvent,
  OrnamentType,
  PhraseBarPlan,
  PhraseFunction,
  PhrasePlan,
  PhraseSection,
  Piece,
  SongPlan,
  TensionPolicy,
  Tonality,
  TupletDivision,
} from './types.js';
import { engineRevOf } from './types.js';
import { bridgeWithPc, nearestWithPc, stepOnScale } from './pitch.js';
import { makePhraseGesture, makePhrasePlan, sanitizeMotif } from './phrase-plan.js';
import { voiceChord } from './voicing.js';
import { overlayTempoMap, ritardandoTempoMap, sectionTempoMap } from './tempo.js';
import { realizeIntro } from './intro.js';
import type { ComposeContext } from './compose-context.js';
import { generateMelody } from './melody-voice.js';
import { generateCounterMelody } from './counter-voice.js';
import { generateBass } from './bass-voice.js';
import { generateOstinato } from './ostinato-voice.js';
import { generateStab } from './stab-voice.js';
import { generateDrums } from './drum-voice.js';

function withMelodyEdits(notes: readonly NoteEvent[], edits: readonly MelodyEdit[] = []): NoteEvent[] {
  const result = notes.map((note) => ({ ...note }));
  for (const edit of edits) {
    const target = result.find((note) => (
      Math.abs(note.beat - edit.beat) < 0.001 && note.midi === edit.fromMidi
    ));
    if (target) target.midi = edit.toMidi;
  }
  return result;
}


export function compose(opts: ComposeInput): Piece {
  const progression = PROGRESSIONS.find((p) => p.id === opts.progressionId);
  if (!progression) throw new Error(`未知の進行: ${opts.progressionId}`);
  const style = STYLES.find((s) => s.id === opts.styleId);
  if (!style) throw new Error(`未知のスタイル: ${opts.styleId}`);
  const tonality = resolveTonality(opts);
  const prog = progressionForTonality(progression, tonality);
  if (!prog) {
    throw new Error(`${tonality === 'minor' ? '短調' : '長調'}では進行「${progression.name}」を使用できません`);
  }
  // 曲型: プリセットidか明示の区間列を解決し、以降は区間列だけを見る。
  // 検証(id 一意・主題/引用の整合・区間の進行の長さと調性)は form.ts の一本の規則。
  const presetId = formPresetIdOf(opts.form);
  const form = resolveForm(opts.form);
  const formError = formErrorMessage(validateForm(form, { tonality, progressionId: progression.id }));
  if (formError) throw new Error(`曲型が不正: ${formError}`);
  const bars = totalBars(form);

  const rng = new Xoshiro128(opts.seed >>> 0);
  const keyRoot = ((opts.keyRoot % 12) + 12) % 12;
  const melodicLanguage = resolveMelodicLanguage(opts);
  // 語法ごとの判断(音組織・着地規則・装置の抑制・間・弱起…)は melodic-idiom.ts の宣言を
  // 参照する。ここから先で語法名を比較しない。
  const idiom = idiomFor(melodicLanguage);
  const japanesePlan = idiom.culturalPlan(keyRoot, opts.japaneseScale, opts.seed);
  const scalePcs = japanesePlan?.scalePcs
    ?? idiom.scaleIntervals(tonality).map((t) => (t + keyRoot) % 12);
  // 弱拍・経過音の音組織は小節のコードスケール（変位音でキーの音階を上書きした音組織）。
  // 旋律語彙が固定の語法(五音系・和風)は対象外とし、従来の音組織を保つ。
  // テンション導出も同じキャッシュを通し、旋律側と音組織の解釈が分岐しないようにする。
  // 区間ごとの調: 音組織は区間(SongSectionPlan.scalePcs)から引き、キャッシュは
  // 「区間の音組織:根音:トークン」(転調で同じトークンが別の絶対pcになる)。
  const chordScaleCache = new Map<string, readonly number[]>();
  const chordScaleFor = (
    token: string, pcs: readonly number[], rootPc: number, sectionScale: readonly number[],
  ): readonly number[] => {
    const key = `${sectionScale.join('.')}:${rootPc}:${token}`;
    let cached = chordScaleCache.get(key);
    if (!cached) {
      cached = chordScalePcs(sectionScale, pcs, rootPc);
      chordScaleCache.set(key, cached);
    }
    return cached;
  };
  const grooveFeel = opts.grooveFeel ?? DEFAULT_GROOVE_FEEL;
  // 装置(テンション・細分・ハモリ・スライド・ベースライン・連符)は devices.ts の一本の
  // 規則で解決する(様式既定→明示→語法の抑制→音源の能力)。ここでは実効値だけを読む。
  const devices = resolveDevices({
    style,
    melodicLanguage,
    grooveFeel,
    soundChip: opts.soundChip,
    tensionPolicy: opts.tensionPolicy,
    diminution: opts.diminution,
    duet: opts.duet,
    glide: opts.glide,
    bassLine: opts.bassLine,
    tupletOverlay: opts.tupletOverlay,
  });
  const tensionPolicy = devices.tension.value;
  const diminutionPolicy = devices.diminution.value;
  const duetPolicy = devices.duet.value;
  const glidePolicy = devices.glide.value;
  const bassLinePolicy = devices.bassLine.value;
  const choice = opts.choice ?? (bars >= 8
    ? chooseVariedHarmony(prog, form, opts.seed)
    : defaultChoiceFor(prog, form));
  const songPlan = createSongPlan({
    form,
    presetId,
    seed: opts.seed,
    sectionSeeds: opts.sectionSeeds,
    keyRoot,
    tonality,
    melodicLanguage,
    idiom,
    japaneseScale: opts.japaneseScale,
    grooveFeel,
    soundChip: opts.soundChip ?? 'opll',
    progression: prog,
    style,
    choice,
    intro: opts.intro ?? introDefaultFor(opts.form),
    bassLine: bassLinePolicy,
    ...(opts.compositionStrategy ? { compositionStrategy: opts.compositionStrategy } : {}),
  });
  const arrangementPlan = arrangementPlanFor(
    form, opts.seed, opts.progressionId, songPlan, devices.tupletOverlay.value,
  );

  // 区間ごとの調・音組織・核音計画(本編内の小節で引く。イントロは先頭区間の調)。
  const sectionAtBar = (bar: number) => songPlan.form.sections[sectionIndexAt(form, Math.max(0, bar))]!;
  const scalePcsAt = (bar: number): readonly number[] => sectionAtBar(bar).scalePcs;
  const keyRootAt = (bar: number): number => sectionAtBar(bar).keyRoot;
  const japanesePlanAt = (bar: number): JapanesePlan | null => sectionAtBar(bar).japanesePlan;
  const gridAt = (bar: number): GridDef => gridFor(groupingAt(form, Math.max(0, bar)));
  const scaleAt = (chord: ChordEvent): readonly number[] => {
    // 五音系の語法は旋律語彙が固定(コードスケールで上書きしない)。変位和音への追従は
    // 強拍のコードトーン規則が担い、弱拍の歩みは五音のまま保つ(四千年型の書法)。
    const sectionScale = scalePcsAt(Math.floor(chord.beat / 4));
    if (!idiom.followsChordScale) return sectionScale;
    return chordScaleFor(chord.token, chord.pcs, chord.rootPc, sectionScale);
  };

  // --- SongPlanで確定した和声機能と変化位置を、実コードへ展開する。 ---
  const barTokens = songPlan.harmony.map((bar) => [...bar.tokens]);
  const barChordDurations = songPlan.harmony.map((bar) => [...bar.durations]);

  const chords: ChordEvent[] = [];
  // rev7: 伴奏ボイシングは音塊(2度の連続)にならない配置を優先する(voicing.ts)。rev6 までは
  // 最短連結だけで選んだので、テンションを足した5声の和音が 2 度 3 つの団子になった。
  const avoidClusters = engineRevOf(opts) >= 7;
  let previousVoicing: number[] | null = null;
  barTokens.forEach((tokens, bar) => {
    const barBassDegrees = songPlan.harmony[bar]!.bassDegrees;
    if (barBassDegrees && barBassDegrees.length !== tokens.length) {
      // 生成器のオフバイワンを無音のルートポジション扱いですり抜けさせない。
      throw new Error(`${bar + 1}小節目のbassDegrees(${barBassDegrees.length})がtokens(${tokens.length})と不一致`);
    }
    // ローマ数字トークンは小節の調(区間ごとの転調)で絶対 pc へ展開する。
    const barKeyRoot = songPlan.harmony[bar]!.keyRoot;
    // pulse テクスチャの区間はパワーコード(開放五度・カラートーン無し)。
    const power = songPlan.form.sections[sectionIndexAt(form, bar)]!.texture === 'pulse';
    let offset = 0;
    tokens.forEach((token, i) => {
      const dur = barChordDurations[bar]![i]!;
      const def = CHORDS[token]!;
      const pcs = def.tones.map((t) => (t + barKeyRoot) % 12);
      const rootPc = (def.root + barKeyRoot) % 12;
      // カラートーンはボイシングにだけ足す。機能検証・旋律の強拍アンカーはpcsのまま。
      // イントロは薄い導入なので素の三和音に留め、本編でテンションが開く出し引きにする。
      const colorPcs = (tensionPolicy === 'off' || power
        ? []
        : selectTensionPcs(pcs, chordScaleFor(token, pcs, rootPc, scalePcsAt(bar)), rootPc, tensionPolicy)
      ).slice(0, Math.max(0, 5 - pcs.length)); // 密集配置(≤14半音)が成立する5声まで
      const midis = voiceChord(
        [...pcs, ...colorPcs], previousVoicing, power || idiom.openFifthsVoicing, avoidClusters,
      );
      const bassDegree = barBassDegrees?.[i] ?? null;
      chords.push({
        beat: bar * 4 + offset,
        dur,
        token,
        name: chordName(token, barKeyRoot),
        function: harmonicFunctionForToken(token),
        pcs,
        rootPc,
        midis,
        colorPcs,
        ...(power ? { voicing: 'power' as const } : {}),
        // 半音下行接近を-1と書ける生成器のためにmod 12へ正規化する。
        ...(bassDegree !== null ? { bassPc: (((bassDegree + barKeyRoot) % 12) + 12) % 12 } : {}),
      });
      previousVoicing = midis;
      offset += dur;
    });
  });
  // ループ曲型は末尾→先頭も同じ声部進行として扱い、循環パスで配置を安定させる。
  // 終止曲型は閉じないので、先頭からの一方向パスだけで決める。
  if (form.ending === 'loop') {
    for (let pass = 0; pass < 2; pass++) {
      let previous = chords.at(-1)?.midis ?? null;
      for (const chord of chords) {
        chord.midis = voiceChord(
          [...chord.pcs, ...(chord.colorPcs ?? [])], previous, chord.voicing === 'power' || idiom.openFifthsVoicing,
          avoidClusters,
        );
        previous = chord.midis;
      }
    }
  }
  const chordAt = (beat: number): ChordEvent => {
    let cur = chords[0]!;
    for (const c of chords) {
      if (c.beat <= beat) cur = c;
      else break;
    }
    return cur;
  };

  // --- PhrasePlan（旋律・副旋律・ベースが共有する設計図） ---
  // 強拍の着地候補は語法の規則(melodic-idiom.ts の landingPcs)。終止目標(phrase-plan)も
  // 同じ関数を使い、二重実装にしない。核音の優先は PhrasePlan の到達点だけで行う。
  const melodyPcsForChord = (chord: ChordEvent): readonly number[] => (
    idiom.landingPcs(chord.pcs, scalePcsAt(Math.floor(chord.beat / 4)))
  );
  const startMidi = nearestWithPc(76, melodyPcsForChord(chordAt(0)));
  const phrasePlan = makePhrasePlan(
    opts, form, style, rng, chordAt, startMidi, idiom, arrangementPlan, songPlan,
  );
  // 区間ごとに別の音程ジェスチャーを持つ。リズムだけ変えて同じ上下動を全区間へ貼らない。
  // 主題ジェスチャーは主系列rngでなく区間ごとの独立ストリームから抽選する(主系列を使うと
  // フレーズ計画の抽選回数が変わるたびにジェスチャーが連動して変わる暗黙結合になる)。
  const phraseGestures = songPlan.form.sections.map((section, sectionIndex) => makePhraseGesture(
    sectionRng(sectionStreamSeed(opts, section.id), sectionIndex, 0x4753_5452),
    style,
    gridFor(section.grouping).steps,
  ));
  // 曲間モチーフ流用: 外部モチーフは主題区間(A)のジェスチャーだけを置き換える。
  // 乱数消費は変えない(全区間ぶん生成してから差し替える)ので、他区間・他声部は不変。
  // B〜E側への浸透は既存のモチーフ借用(motifSourceBar / externalMotifPhrases)が担う。
  if (opts.externalMotif) phraseGestures[0] = sanitizeMotif(opts.externalMotif, phraseGestures[0]!);
  // 音組織上の「隣」とみなす最大半音数(語法の宣言: 標準=2、和風=4、五音系は導出)。
  // 区間ごとに音組織が違い得るので、最大側を取る。
  const scaleStepMax = Math.max(...songPlan.form.sections.map((section) => idiom.scaleStepMax(section.scalePcs)));
  const baseCenter = style.melody.center ?? 78;
  const climaxChord = chordAt(phrasePlan.climaxBar * 4);
  const climaxMidi = nearestWithPc(
    MELODY_HI,
    // 五音とコードの共通音が1音しかない場合も、山だけはコード全体へ開いて
    // 十分な高さを確保する。和声上は安定し、以後の音域制限にも12音分の余地が残る。
    climaxChord.pcs,
  );


  // --- 各声部の実音化（声部ジェネレータは乱数を持たない決定論的実現） ---
  const ctx: ComposeContext = {
    opts, style, form, gridAt, bars, keyRoot, melodicLanguage, idiom, scalePcs, grooveFeel, bassLinePolicy,
    songPlan, arrangementPlan, phrasePlan, phraseGestures, chords, chordAt, scaleAt,
    scalePcsAt, keyRootAt, japanesePlanAt,
    melodyPcsForChord, startMidi, climaxMidi, baseCenter, scaleStepMax,
  };
  const melody = generateMelody(ctx);
  const counterMelody = generateCounterMelody(ctx, melody);
  const bass = generateBass(ctx);
  const ostinato = generateOstinato(ctx);
  const stab = generateStab(ctx);
  const drums = generateDrums(ctx);

  // --- SongPlanで本編より先に決めた、初回だけのイントロ（16/40小節フォーム） ---
  // 実音はAのモチーフと入口ボイシングが確定してから逆算し、最後に本編を後ろへずらす。
  const introBars = songPlan.intro.bars;
  const introRole = songPlan.intro.role;
  const loopStartBeat = introBars * 4;
  const realizedIntro = realizeIntro(
    songPlan.intro, chords, melody, style, keyRootAt(0), scalePcsAt(0), idiom, grooveFeel,
  );
  const introChords = realizedIntro.chords;
  const introMelody = realizedIntro.melody;
  const introBass = realizedIntro.bass;
  const introDrums = realizedIntro.drums;
  const introChordNames = realizedIntro.chordNames;

  if (loopStartBeat > 0) {
    for (const event of chords) event.beat += loopStartBeat;
    for (const event of melody) event.beat += loopStartBeat;
    for (const event of counterMelody) event.beat += loopStartBeat;
    for (const event of ostinato) event.beat += loopStartBeat;
    for (const event of stab) event.beat += loopStartBeat;
    for (const event of bass) event.beat += loopStartBeat;
    for (const event of drums) event.beat += loopStartBeat;
  }

  const editedMelody = withMelodyEdits([...introMelody, ...melody], opts.melodyEdits);

  // --- ディミニューション（局所修正まで確定した後の最終旋律パス） ---
  // melodyEditsで骨格音が動いた後に経過音を選ぶことで、挿入音が必ず「編集後の
  // 両端の間」に挟まれる不変条件を守る。乱数は骨格生成と独立に持ち、装置のon/off
  // で骨格が1音も動かないことを保証する。イントロは薄い導入なので細分しない。
  let finalMelody = editedMelody;
  if (diminutionPolicy !== 'off') {
    const diminutionRng = new Xoshiro128((opts.seed ^ 0x44494d49) >>> 0);
    const bodyMelody = editedMelody.filter((note) => note.beat >= loopStartBeat);
    applyDiminution(
      bodyMelody,
      diminutionPolicy,
      (beat) => scaleAt(chordAt(beat - loopStartBeat)),
      (bound) => diminutionRng.nextInt(bound),
      {
        // 走句(4分対の16分埋め)はストレートな16分格子が有効なグルーヴのみ。他は従来の8分対まで。
        // ×3 の格子は 16 分(1/4 拍)が格子に無いので走句を置かず、対の始点の小節で判定する。
        maxGapBeats: (beat) => {
          const bar = Math.floor((beat - loopStartBeat) / 4);
          const grouping = groupingAt(form, Math.max(0, bar));
          return grouping === '4x2' && hasStraightSixteenths(effectiveGroove(grooveFeel, grouping)) ? 1.0 : 0.75;
        },
        // 走句は8分格子位置にも乗るため、副旋律が予約した発音位置を避ける。
        blockedBeats: [
          ...counterMelody.map((note) => note.beat),
          // 半小節タイのアンカー拍。ここへ走句・経過音を挿すとタイ音が短縮されて
          // 「食い」が消えるため、タイを跨ぐ骨格対にはフィギュアを置かせない。
          ...phrasePlan.bars
            .filter((barPlan) => barPlan.anchorTie)
            .map((barPlan) => loopStartBeat + barPlan.bar * 4 + stepBeat(gridAt(barPlan.bar), gridAt(barPlan.bar).anchorStep)),
        ],
      },
    );
    finalMelody = [
      ...editedMelody.filter((note) => note.beat < loopStartBeat),
      ...bodyMelody,
    ];
  }

  // --- ハモリ層(平行下3度、duet.ts) ---
  // 音量はここでは決めない: velocityは主旋律を継承し、バランスは各ミキサーが所有する。
  const sectionSource = { songPlan, loopStartBeat, arrangementPlan };
  const duet: NoteEvent[] = duetPolicy === 'on'
    ? duetLayerFor(
      finalMelody,
      loopStartBeat,
      (beat) => arrangementSectionFor(sectionSource, beat),
      (beat) => scaleAt(chordAt(beat - loopStartBeat)),
    )
    : [];

  // --- スライド(ポルタメント)指示 --- 付与規則と時間定数の共有規則はglide.ts。
  if (glidePolicy === 'on') applyGlideMarks(finalMelody, loopStartBeat, (bar) => strongBeatOffsets(gridAt(bar)));

  // テンポ写像: 区間テンポがあれば区間頭で切り替え、リタルダンドなら最終 2 小節の減速を重ねる。
  const endBeat = loopStartBeat + bars * 4;
  const sectionMap = sectionTempoMap(
    opts.bpm, loopStartBeat,
    songPlan.form.sections.map((section) => ({ startBar: section.startBar, tempo: form.sections[section.index]?.tempo })),
  );
  const tempoMap = form.ending === 'ritardando'
    ? overlayTempoMap(sectionMap ?? [{ beat: 0, bpm: opts.bpm }], ritardandoTempoMap(opts.bpm, endBeat))
    : sectionMap;

  return {
    bpm: opts.bpm,
    ...(tempoMap ? { tempoMap } : {}),
    styleId: style.id,
    tonality,
    melodicLanguage,
    japanesePlan,
    melodicScalePcs: [...scalePcs],
    motif: { moves: phraseGestures[0]!.map((move) => ({ ...move })) },
    grooveFeel,
    bars,
    ending: form.ending,
    introBars,
    introRole,
    loopStartBeat,
    beats: loopStartBeat + bars * 4,
    keyRoot,
    chords: [...introChords, ...chords],
    melody: finalMelody,
    counterMelody,
    ostinato,
    stab,
    duet,
    bass: [...introBass, ...bass],
    drums: applyDrumArticulation(
      [...introDrums, ...drums],
      loopStartBeat,
      loopStartBeat + bars * 4,
      (beat) => gridAtBeat(form, loopStartBeat, beat),
    ),
    phrasePlan,
    songPlan,
    arrangementPlan,
    introChordNames,
    barChordNames: barTokens.map((tokens, bar) => {
      const equalDuration = 4 / tokens.length;
      // 3 分の長さ(3x4 の拍頭)は「8/3拍」と分数で綴る。
      const formatBeats = (value: number): string => {
        if (Math.abs(value - Math.round(value)) < 1e-6) return String(Math.round(value));
        if (Math.abs(value * 3 - Math.round(value * 3)) < 1e-6) return `${Math.round(value * 3)}/3`;
        return value.toFixed(2);
      };
      return tokens.map((token, index) => {
        const duration = barChordDurations[bar]![index]!;
        const durationLabel = Math.abs(duration - equalDuration) > 0.001 ? `(${formatBeats(duration)}拍)` : '';
        return `${chordName(token, songPlan.harmony[bar]!.keyRoot)}${durationLabel}`;
      }).join(' ');
    }),
  };
}
