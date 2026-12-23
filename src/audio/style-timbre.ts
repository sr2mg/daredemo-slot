/**
 * 様式の音色定義(1様式1レコード)。
 *
 * 以前は OPLL音色(opll-arrange の STYLE_VOICES)・GMプログラム(pcm-arrange の STYLE_PROGRAMS)・
 * ドラムバス(pcm-arrange の STYLE_DRUM_BUS)・部屋(stage の STYLE_ROOMS)の4表に分かれ、
 * 様式を1つ足すのに4ファイルを回る必要があった。ここへ同居させ、各レンダラは引く側になる。
 * Record<StyleId, …> で閉じるので、様式を足して音色を忘れるとコンパイルエラーになる。
 *
 * 部屋は RT60 という単一の物理量だけを持ち、送り量・ダッキング量・ディレイ帰還を含む全
 * パラメータは stage.ts の room() が導出する(スタイル別の係数・指数の列挙はしない)。
 * ドラムバスのパラメータの導出根拠は bus-fx.ts のモジュールコメントを参照。
 */

import { styleLookup } from '../core/music/theory.js';
import type { StyleId } from '../core/music/theory.js';
import type { DrumBusFx } from './bus-fx.js';
import type { DrumEvent, PcmPart, SynthDrumKitId, SynthPatchId } from '../core/music/types.js';

/**
 * OPLL リズムモードの鳴らし方(様式が宣言したときだけ有効)。
 * 省略した様式は従来の固定値(BD/SD -12dB, HH -6dB, BD 109Hz)でベロシティも無視し、
 * 音は 1 サンプルも変わらない。宣言した様式は opll-arrange が
 * (1) 5 音の音量を様式のバランスで持ち、(2) 打点ごとのベロシティ(ゴースト・拍節アクセント)を
 * 3dB/段の音量レジスタへ写し、(3) BD を打点ごとにベースの根音へ調律する。全てレジスタ領域の
 * 操作で、実機ドライバが当時やっていた範囲を出ない。
 */
export interface OpllRhythmMix {
  /** 5 音の音量(0 = 最大、3dB/段)。 */
  levels: Record<DrumEvent['inst'], number>;
  /**
   * BD の調律。リズムモード BD は 2op の FM 音で ch6 の fnum/blk の高さにはっきり鳴るので、
   * 固定(既定 109Hz)のままだとベースと別の音程がキックごとに重なる。'bassRoot' は打点ごとに
   * その瞬間のベース音(無ければコードのベース音)の音名をサブ帯(E1〜D#2)へ畳んで ch6 を
   * 書き換える。低くするほど減衰も伸びる(KSR)ので、100Hz 以下の成分も同時に増える。
   */
  kickTuning: 'bassRoot';
  /**
   * 旋律 ch へ重ねるサブキック(BD と同じ音高へ落ちるピッチスイープ)の音色。省略 = 重ねない。
   * リズムモード BD(アタック)の下に胴を足す、実機ドライバのハイブリッド型。
   */
  subKickVoice?: number;
}

/** OPLL(YM2413)の内蔵音色割り当て(0〜15。0はユーザー音色)。 */
export interface StyleVoices {
  lead: number;
  backing: number;
  /** 和声スタブ声部の音色。省略時は backing と同じ音色。 */
  stab?: number;
  bass: number;
  counter: number;
  ostinato: number;
  /** バッキングの刻み: offbeat = 裏打ち 8 分 / half = 2 分音符サステイン */
  backingPattern: 'offbeat' | 'half';
  /**
   * 主旋律の音色パレット(セクションのleadColorが添字)。省略時は[lead]=全区間同色。
   * ユーザーが音色を上書きした場合はパレットより上書きが勝つ(全区間固定)。
   */
  leadPalette?: readonly number[];
  /** リズムモードの様式別の鳴らし方。省略 = 従来の固定値(OpllRhythmMix を参照)。 */
  rhythm?: OpllRhythmMix;
  /**
   * ベースのゲート。legato = 次の低音打点の直前まで伸ばす(OPLL 編曲の中だけ)。
   * 短い刻み(kickSync の 0.18〜0.4 拍)をそのまま鳴らすと低域が「点」になる様式向け。
   */
  bassGate?: 'legato';
}

/** PCM(SoundFont)のGMプログラム(0基点)。 */
export interface GmProgramMap {
  /** 主旋律の音色パレット。leadColor(セクションの受け渡し計画)が添字になる。 */
  leadPalette: readonly number[];
  counter: number;
  ostinato: number;
  backing: number;
  /** 和声スタブ声部のGMプログラム。省略時は 4 (Electric Piano 1)。 */
  stab?: number;
  bass: number;
  /**
   * パーカッションバンク(bank128)のキットprogram。省略=0(スタンダードキット)。
   * GeneralUser GSの実装キット(8=Room/16=Power/24=Electronic/25=808909/26=Dance)から選ぶ。
   * 未指定フォントでもGM/GS準拠なら同系キットへ解決される。
   */
  drumKit?: number;
}

/** PCMレンダラの様式別ミックス・DSP指定(省略した項目は従来既定のまま)。 */
export interface PcmStyleMix {
  partGains?: Partial<Record<PcmPart, number>>;
  /** レゾナントローパスの基準カットオフ(Hz)。区間エネルギーで上下に開閉する。 */
  lowpassHz?: number;
  /** レゾナントローパスのQ値(既定 0.707)。 */
  lowpassQ?: number;
  /** パート別の1次ハイパス(Hz)。 */
  highpassHz?: Partial<Record<PcmPart, number>>;
  /** オーディオ段ピンポンディレイ送り量の上書き。 */
  delaySend?: Partial<Record<PcmPart, number>>;
  /** true のとき section.echo ゲートを無視して常時ディレイへ送る。 */
  alwaysDelay?: boolean;
  /** キック同期サイドチェインダッキングの深さ(0..0.95)。backing / stab へ適用。 */
  kickDuckAmount?: number;
  /** ドラムキー・既定ベロシティの様式別上書き(例: スネア→Hand Clap 39)。 */
  drumKeys?: Partial<Record<'kick' | 'snare' | 'hat' | 'hatOpen' | 'tom' | 'cymbal', { key: number; velocity?: number }>>;
}

/** モダンシンセ（内蔵VA/FM）の様式別音色・ミキシング定義。 */
export interface SynthStyleTimbre {
  leadPalette: readonly SynthPatchId[];
  counter: SynthPatchId;
  ostinato: SynthPatchId;
  backing: SynthPatchId;
  stab: SynthPatchId;
  bass: SynthPatchId;
  drumKit: SynthDrumKitId;
  drumBus: {
    compRatio: number;
    compThresholdDb: number;
    clipDrive: number;
    airDb: number;
  };
  sidechain: {
    bassAmount: number;
    padAmount: number;
    releaseMs: number;
    includeSnare: boolean;
  };
  mix: {
    partGains?: Partial<Record<PcmPart, number>>;
    reverbRt60Sec: number;
    reverbLowCutHz: number;
    reverbDampHz: number;
    delaySend?: Partial<Record<PcmPart, number>>;
    alwaysDelay?: boolean;
    riser?: boolean;
    bassGlideMs?: number;
    masterDriveDb: number;
    stereoPadsWidth?: number;
    /** 演奏の引き算（メロディに余白を作り、対旋律を空間レスポンス化）。 */
    phraseBreathing?: boolean;
    /** 和音のずらし弾き（ms）。 */
    chordStrumMs?: number;
    /** エネルギー上昇境界直前 2 拍のドラム＆ベース抜き＋ドロップ着地インパクト。 */
    preDropBreak?: boolean;
    /** イントロ区間のドラムをラジオ風バンドパスから本編頭へじわっと解放。 */
    introDrumFilter?: boolean;
    /** 16 分ローリングシェイカー常設。 */
    rollingShaker?: boolean;
    /** 極薄スタジオ空気感レベル（dB、例 -39）。 */
    ambienceDb?: number;
    /** ベース 145Hz 帯域別サイドチェイン（サブ深く・中高域浅く）。 */
    bandSplitSidechain?: boolean;
  };
}

export interface StyleTimbre {
  opll: StyleVoices;
  pcm: GmProgramMap;
  /** PCMドラムバスの処理鎖(bus-fx.ts)。null は素通し(既存スタイルの音は1サンプルも変わらない)。 */
  drumBus: DrumBusFx | null;
  /** 部屋の大きさ(RT60秒)。 */
  roomRt60Sec: number;
  /** PCMミキサーの様式別DSP・バランス指定。省略時は従来挙動と完全に同一。 */
  pcmMix?: PcmStyleMix;
  /** モダンシンセ（内蔵VA/FM）の様式別音色・DSP定義。 */
  synth: SynthStyleTimbre;
}

export const STYLE_TIMBRES: Record<StyleId, StyleTimbre> = {
  eurobeat: {
    opll: { lead: 4, backing: 8, bass: 8, counter: 3, ostinato: 4, backingPattern: 'offbeat' },
    pcm: { leadPalette: [81, 80], counter: 80, ostinato: 4, backing: 50, bass: 38 },
    drumBus: null,
    roomRt60Sec: 1.4,
    synth: {
      leadPalette: ['supersawLead', 'brassLead'],
      counter: 'softSquare',
      ostinato: 'liquidPluck',
      backing: 'airPad',
      stab: 'organStab',
      bass: 'punchSynthBass',
      drumKit: 'punchy',
      drumBus: { compRatio: 3.0, compThresholdDb: 9, clipDrive: 1.35, airDb: 2.0 },
      sidechain: { bassAmount: 0.55, padAmount: 0.42, releaseMs: 90, includeSnare: false },
      mix: { reverbRt60Sec: 1.4, reverbLowCutHz: 320, reverbDampHz: 6800, masterDriveDb: 2.8, stereoPadsWidth: 1.15 },
    },
  },
  rock: {
    opll: { lead: 4, backing: 15, bass: 8, counter: 3, ostinato: 4, backingPattern: 'half' },
    pcm: { leadPalette: [30, 29], counter: 29, ostinato: 27, backing: 17, bass: 33 },
    drumBus: null,
    roomRt60Sec: 0.9,
    synth: {
      leadPalette: ['brassLead', 'supersawLead'],
      counter: 'acidLead',
      ostinato: 'liquidPluck',
      backing: 'organStab',
      stab: 'organStab',
      bass: 'fingerBass',
      drumKit: 'punchy',
      drumBus: { compRatio: 3.0, compThresholdDb: 8, clipDrive: 1.4, airDb: 1.8 },
      sidechain: { bassAmount: 0.25, padAmount: 0.18, releaseMs: 70, includeSnare: false },
      mix: { reverbRt60Sec: 1.0, reverbLowCutHz: 280, reverbDampHz: 5600, masterDriveDb: 2.5 },
    },
  },
  kmmo: {
    // カラートーンを持続和音で聴かせたいので、裏打ちでなくハーフのパッド型。
    // 受け渡しパレット: 看板4(フルート系)→展開1(バイオリン系)→安息3(クラリネット系)。
    opll: {
      lead: 4, backing: 8, bass: 8, counter: 3, ostinato: 4, backingPattern: 'half',
      leadPalette: [4, 1, 3],
    },
    // パレットは四千年型の受け渡し(二胡系→笛→弦)。
    pcm: { leadPalette: [110, 73, 48], counter: 73, ostinato: 46, backing: 48, bass: 33 },
    drumBus: null,
    // 2.85sは未検証の参照値: かつて「四千年の実測(切れ目20箇所の中央値)」を名乗っていたが、
    // 測定スクリプトも対象音源も本リポジトリに存在しない。一次資料での測定を成果物として
    // コミットするまで、実測とは呼ばない。
    roomRt60Sec: 2.85,
    synth: {
      leadPalette: ['fmEp', 'softSquare', 'glassBell'],
      counter: 'glassBell',
      ostinato: 'nylonPluck',
      backing: 'airPad',
      stab: 'epChord',
      bass: 'fingerBass',
      drumKit: 'acoustic',
      drumBus: { compRatio: 2.2, compThresholdDb: 10, clipDrive: 1.15, airDb: 1.5 },
      sidechain: { bassAmount: 0.25, padAmount: 0.2, releaseMs: 90, includeSnare: false },
      mix: { reverbRt60Sec: 2.6, reverbLowCutHz: 320, reverbDampHz: 6000, alwaysDelay: true, delaySend: { lead: 0.26, ostinato: 0.18 }, masterDriveDb: 1.8, stereoPadsWidth: 1.2 },
    },
  },
  ska: {
    opll: { lead: 4, backing: 8, bass: 8, counter: 3, ostinato: 4, backingPattern: 'offbeat' },
    pcm: { leadPalette: [56, 66], counter: 66, ostinato: 26, backing: 16, bass: 33 },
    drumBus: null,
    roomRt60Sec: 1.1,
    synth: {
      leadPalette: ['brassLead', 'softSquare'],
      counter: 'brassLead',
      ostinato: 'nylonPluck',
      backing: 'organStab',
      stab: 'organStab',
      bass: 'fingerBass',
      drumKit: 'punchy',
      drumBus: { compRatio: 2.5, compThresholdDb: 9, clipDrive: 1.2, airDb: 1.5 },
      sidechain: { bassAmount: 0.2, padAmount: 0.15, releaseMs: 65, includeSnare: false },
      mix: { reverbRt60Sec: 1.1, reverbLowCutHz: 300, reverbDampHz: 6000, masterDriveDb: 2.0 },
    },
  },
  // クラブ系2種: OPLLはリードにシンセ10、ベースにシンセベース13。ガラージはスタブ裏打ち、
  // DnBはパッド持続でドラムとの速度対比を出す。部屋はドラムの輪郭を立てたいので短め
  // (DnBはパッドを泳がせる分だけ広く)。
  garage2step: {
    opll: {
      lead: 10, backing: 8, bass: 13, counter: 3, ostinato: 4, backingPattern: 'offbeat',
      // キックを基準(0)に、バックビート -6dB、ハットは 2 ステップの跳ねの担い手なので
      // DnB より前(-12dB)。BD 55Hz はベース床 E2 の 1 オクターブ下近辺で、実測では
      // 100Hz 以下が -1dB・60Hz 以下が -3dB(既定 109Hz の -6 / -12dB から)に増え、長さも 80ms へ伸びる。
      rhythm: { levels: { kick: 0, snare: 2, hat: 4, tom: 3, cymbal: 4 }, kickTuning: 'bassRoot', subKickVoice: 14 },
      bassGate: 'legato',
    },
    // UKガラージ: ボイスリード+EP/オルガンスタブ+シンセベース。キットはハウス系譜のDance。
    pcm: { leadPalette: [85, 80], counter: 54, ostinato: 4, backing: 17, bass: 39, drumKit: 26 },
    // 軽めの3:1バスコンプ+薄いサチュレーション。クラッシュなし
    // (UKGはMPC/DAT世代でジャングルより録り音が綺麗)。
    drumBus: {
      drive: 1.5,
      comp: { thresholdDbBelowPeak: 9, ratio: 3, attackMs: 8, releaseBeats: 0.25 },
      crush: null,
    },
    roomRt60Sec: 1.0,
    synth: {
      leadPalette: ['fmEp', 'liquidPluck'],
      counter: 'glassBell',
      ostinato: 'epChord',
      backing: 'organStab',
      stab: 'epChord',
      bass: 'punchSynthBass',
      drumKit: 'tight909',
      drumBus: { compRatio: 3.0, compThresholdDb: 8, clipDrive: 1.35, airDb: 2.0 },
      sidechain: { bassAmount: 0.62, padAmount: 0.45, releaseMs: 85, includeSnare: false },
      mix: { reverbRt60Sec: 1.3, reverbLowCutHz: 300, reverbDampHz: 6200, delaySend: { lead: 0.26, stab: 0.30 }, alwaysDelay: true, riser: true, bassGlideMs: 35, masterDriveDb: 2.8, stereoPadsWidth: 1.15, chordStrumMs: 20, bandSplitSidechain: true },
    },
  },
  dnb: {
    opll: {
      lead: 10, backing: 8, bass: 13, counter: 3, ostinato: 4, backingPattern: 'half',
      // ブレイクビーツはキックとスネアが対等に近い(-3dB)、ハットは後ろ(-15dB)。
      rhythm: { levels: { kick: 0, snare: 1, hat: 5, tom: 3, cymbal: 4 }, kickTuning: 'bassRoot', subKickVoice: 14 },
    },
    // ソウレフルなリード+ウォームパッド+サブ寄りシンセベース。
    // キットは加工前提のPower(処理鎖=drumBusでブレイクの質感へ潰す)。
    pcm: { leadPalette: [81, 85], counter: 54, ostinato: 45, backing: 89, bass: 38, drumKit: 16 },
    // 4:1で深く潰し、+6dBドライブ、Akai S950相当(12bit/26.04kHz)のサンプラー質感。
    drumBus: {
      drive: 2,
      comp: { thresholdDbBelowPeak: 9, ratio: 4, attackMs: 8, releaseBeats: 0.25 },
      crush: { bits: 12, sampleRate: 26040 },
    },
    roomRt60Sec: 1.6,
    // 現代 Liquid DnB ベンチマーク設定:
    // モノ Sine サブ + 115Hz HPF 済みステレオ Reese + FM エレピ/プラック + 呼吸するウォームパッド
    // + タイトな Liquid ドラム + キック/スネア高速サイドチェイン + 澄んだダンピング付きリバーブ。
    synth: {
      leadPalette: ['fmEp', 'liquidPluck', 'vocalAir'],
      counter: 'vocalAir',
      ostinato: 'liquidPluck',
      backing: 'warmPad',
      stab: 'epChord',
      bass: 'liquidReese',
      drumKit: 'liquid',
      drumBus: { compRatio: 3.2, compThresholdDb: 8, clipDrive: 1.42, airDb: 2.2 },
      sidechain: { bassAmount: 0.82, padAmount: 0.42, releaseMs: 65, includeSnare: true },
      mix: {
        partGains: { lead: 0.64, duet: 0.28, counter: 0.38, ostinato: 0.38, backing: 0.78, stab: 0.50, bass: 1.16, drums: 1.08 },
        reverbRt60Sec: 2.8,
        reverbLowCutHz: 320,
        reverbDampHz: 5200,
        delaySend: { lead: 0.42, counter: 0.34, ostinato: 0.28, stab: 0.36 },
        alwaysDelay: true,
        riser: true,
        bassGlideMs: 55,
        masterDriveDb: 2.2,
        stereoPadsWidth: 1.32,
        phraseBreathing: true,
        chordStrumMs: 26,
        preDropBreak: true,
        introDrumFilter: true,
        rollingShaker: true,
        ambienceDb: -39,
        bandSplitSidechain: true,
      },
    },
  },
  acoustic: {
    // 歌の代役はフルート4、分散和音と伴奏はギター2、低音はアコースティックベース14、
    // 副旋律はクラリネット5。伴奏は持続(half)で分散和音の邪魔をしない。
    // 受け渡しパレット: 看板4(フルート)→展開6(オーボエ)→安息1(バイオリン)。
    opll: {
      lead: 4, backing: 2, bass: 14, counter: 5, ostinato: 2, backingPattern: 'half',
      leadPalette: [4, 6, 1],
    },
    // 歌の代役は息の音色(パンフルート→フルート→コーラス)、分散和音と低音はナイロン弦ギター
    // (低音はギターの低弦の役)、薄い弦が背景。参照音源の実測ではギターが伴奏エネルギーの
    // ほぼ全て(41%)、弦・その他は6%。
    pcm: { leadPalette: [75, 73, 52], counter: 71, ostinato: 24, backing: 48, bass: 24 },
    // 打楽器なし。ドラムバスを通る音がない。
    drumBus: null,
    // 弾き語りは残響の長い室内(ホール寄り)。参照音源のRT60は未測定で、これは参照値。
    roomRt60Sec: 1.8,
    synth: {
      leadPalette: ['softSquare', 'fmEp', 'glassBell'],
      counter: 'nylonPluck',
      ostinato: 'nylonPluck',
      backing: 'airPad',
      stab: 'nylonPluck',
      bass: 'fingerBass',
      drumKit: 'acoustic',
      drumBus: { compRatio: 1.8, compThresholdDb: 12, clipDrive: 1.05, airDb: 1.0 },
      sidechain: { bassAmount: 0, padAmount: 0, releaseMs: 90, includeSnare: false },
      mix: { reverbRt60Sec: 2.0, reverbLowCutHz: 260, reverbDampHz: 5400, masterDriveDb: 1.2, stereoPadsWidth: 1.15, chordStrumMs: 20, ambienceDb: -42 },
    },
  },
  breaks: {
    // DnB と同じクラブ系の割り当て(シンセリード・パッド持続・シンセベース)。
    opll: {
      lead: 10, backing: 8, bass: 13, counter: 3, ostinato: 4, backingPattern: 'half',
      rhythm: { levels: { kick: 0, snare: 1, hat: 5, tom: 3, cymbal: 4 }, kickTuning: 'bassRoot', subKickVoice: 14 },
    },
    // 参照音源のキックは低域の尾が長い(スペクトログラムで 1 拍近く残る)ので 808/909 キット。
    // リードとパッドは未実測で、DnB の割り当てを仮に置く。
    pcm: { leadPalette: [81, 85], counter: 54, ostinato: 45, backing: 89, bass: 38, drumKit: 25 },
    // 参照音源のドラムの加工は未測定。素通しにする。
    drumBus: null,
    // RT60 は未測定の参照値。ドラムの輪郭を立てるクラブ系の短めの部屋。
    roomRt60Sec: 1.0,
    synth: {
      leadPalette: ['fmEp', 'softSquare', 'liquidPluck'],
      counter: 'vocalAir',
      ostinato: 'liquidPluck',
      backing: 'warmPad',
      stab: 'epChord',
      bass: 'pureSub',
      drumKit: 'tight909',
      drumBus: { compRatio: 2.8, compThresholdDb: 9, clipDrive: 1.3, airDb: 2.0 },
      sidechain: { bassAmount: 0.60, padAmount: 0.35, releaseMs: 80, includeSnare: true },
      mix: { reverbRt60Sec: 1.6, reverbLowCutHz: 300, reverbDampHz: 6000, delaySend: { lead: 0.24, stab: 0.25 }, alwaysDelay: true, bassGlideMs: 40, masterDriveDb: 2.8, stereoPadsWidth: 1.2, chordStrumMs: 20, bandSplitSidechain: true, ambienceDb: -40 },
    },
  },
  march: {
    // 吹奏楽編成: 看板=トランペット7、展開(第2株)=ホルン9、安息(トリオ)=クラリネット5。
    // 後打ちはホルン9、低音はアコースティックベース14、対旋律はホルン9、分散和音はグロッケン役のビブラフォン12。
    opll: {
      lead: 7, backing: 9, bass: 14, counter: 9, ostinato: 12, backingPattern: 'offbeat',
      leadPalette: [7, 9, 5],
      rhythm: { levels: { kick: 0, snare: 1, hat: 5, tom: 3, cymbal: 2 }, kickTuning: 'bassRoot' },
    },
    // GM吹奏楽編成: トランペット(56)→ブラスセクション(61)→クラリネット(71)の受け渡し、
    // 対旋律=トロンボーン(57)、ベルリラ役=グロッケン(9)、後打ち=フレンチホルン(60)、低音=チューバ(58)。
    pcm: { leadPalette: [56, 61, 71], counter: 57, ostinato: 9, backing: 60, bass: 58 },
    drumBus: null,
    roomRt60Sec: 1.5,
    synth: {
      leadPalette: ['brassLead', 'softSquare', 'glassBell'],
      counter: 'brassLead',
      ostinato: 'glassBell',
      backing: 'airPad',
      stab: 'brassLead',
      bass: 'tubaBass',
      drumKit: 'acoustic',
      drumBus: { compRatio: 2.0, compThresholdDb: 11, clipDrive: 1.1, airDb: 1.2 },
      sidechain: { bassAmount: 0.12, padAmount: 0.08, releaseMs: 65, includeSnare: false },
      mix: { reverbRt60Sec: 1.5, reverbLowCutHz: 280, reverbDampHz: 5600, masterDriveDb: 1.5 },
    },
  },
  deepHouse: {
    // ディープハウス: ベル系リード(12→10→4)・ウォームパッド(8)・エレピスタブ(3)・シンセベース(13)。
    opll: {
      lead: 12, backing: 8, stab: 3, bass: 13, counter: 3, ostinato: 10, backingPattern: 'half',
      leadPalette: [12, 10, 4],
      rhythm: { levels: { kick: 0, snare: 2, hat: 3, tom: 3, cymbal: 4 }, kickTuning: 'bassRoot', subKickVoice: 14 },
      bassGate: 'legato',
    },
    // GMディープハウス: クリスタル/ニュージョイ系の浮遊リフ + Warm Pad(89) + EP1スタブ(4) + Synth Bass 1(38) + 808/909(25)。
    pcm: { leadPalette: [88, 98, 11], counter: 91, ostinato: 10, backing: 89, stab: 4, bass: 38, drumKit: 25 },
    // 軽いバスコンプでキック・クラップ・ハットをまとめる(クラッシュなし)。
    drumBus: {
      drive: 1.3,
      comp: { thresholdDbBelowPeak: 10, ratio: 2.5, attackMs: 10, releaseBeats: 0.25 },
      crush: null,
    },
    roomRt60Sec: 2.3,
    pcmMix: {
      partGains: { lead: 0.72, counter: 0.5, ostinato: 0.45, backing: 0.58, stab: 0.56, bass: 1.15, drums: 0.92 },
      lowpassHz: 2600,
      lowpassQ: 0.85,
      highpassHz: { backing: 160, stab: 180, lead: 220, counter: 220, ostinato: 200 },
      delaySend: { lead: 0.34, stab: 0.36, ostinato: 0.24 },
      alwaysDelay: true,
      kickDuckAmount: 0.52,
      drumKeys: { snare: { key: 39, velocity: 82 } },
    },
    synth: {
      leadPalette: ['vocalAir', 'fmEp', 'liquidPluck'],
      counter: 'warmPad',
      ostinato: 'epChord',
      backing: 'warmPad',
      stab: 'epChord',
      bass: 'pureSub',
      drumKit: 'tight909',
      drumBus: { compRatio: 2.6, compThresholdDb: 9, clipDrive: 1.25, airDb: 1.8 },
      sidechain: { bassAmount: 0.68, padAmount: 0.62, releaseMs: 115, includeSnare: false },
      mix: {
        partGains: { lead: 0.76, counter: 0.52, ostinato: 0.48, backing: 0.64, stab: 0.60, bass: 1.08, drums: 0.96 },
        reverbRt60Sec: 2.4,
        reverbLowCutHz: 280,
        reverbDampHz: 5200,
        delaySend: { lead: 0.34, stab: 0.36, ostinato: 0.24 },
        alwaysDelay: true,
        bassGlideMs: 35,
        masterDriveDb: 2.6,
        stereoPadsWidth: 1.25,
        chordStrumMs: 20,
        bandSplitSidechain: true,
        ambienceDb: -40,
      },
    },
  },
};

/** 保存曲の未知idで鳴らす既定の音色(従来の各表の既定値と同じ)。 */
export const DEFAULT_TIMBRE: StyleTimbre = {
  opll: STYLE_TIMBRES.eurobeat.opll,
  pcm: { leadPalette: [0], counter: 73, ostinato: 46, backing: 48, bass: 33 },
  drumBus: null,
  roomRt60Sec: 1.3,
  synth: STYLE_TIMBRES.dnb.synth,
};

/** スタイルの音色。保存曲の未知idは DEFAULT_TIMBRE。 */
export function timbreFor(styleId: string): StyleTimbre {
  return styleLookup(STYLE_TIMBRES, styleId, DEFAULT_TIMBRE);
}
