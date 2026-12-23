/**
 * サウンドテスト用の最小音楽理論データ層。
 * - コードは「キー主音からの相対ピッチクラス集合」で持つ（キー変更 = 平行移動のみ）
 * - 進行は固定列ではなく「小節スロット + 選択肢」で持つ。同じ機能の代理和音を
 *   選択制にすることで、1 エントリから破綻しない進行を組み合わせ的に生成できる
 * - メロディ検証はローマ数字表ではなく実コードの音集合で行う（セカンダリー
 *   ドミナント等のキー外の音も「正解」にするため。III7 の G# など）
 */

import { DRUM_GHOST } from './drum-articulation.js';
import type { GrooveFeel } from './groove.js';
import type {
  AccompanimentFigure,
  BarGrouping,
  BassLinePolicy,
  DiminutionPolicy,
  DuetPolicy,
  GlidePolicy,
  HarmonicFunction,
  IntroRole,
  MelodicLanguage,
  SongEnding,
  TextureStrategy,
  TupletOverlayPolicy,
} from './types.js';

/**
 * コード品質。文字列は chordName() の表示接尾辞であり、同時に tones の導出キー。
 */
export type ChordQuality =
  | '' | 'm' | 'dim' | '7' | 'm7' | 'M7' | '6' | 'sus4' | 'add9' | 'sus2'
  | 'm7add11' | '69' | 'M13' | '9sus4' | 'm7b5';

/** 表示だけ品質文字列と違う綴り(品質は導出キーなので記号を含めない)。 */
const QUALITY_LABELS: Partial<Record<ChordQuality, string>> = { m7b5: 'm7♭5' };

/**
 * 品質 → ルートからの相対音程（半音）。tones は root とこの表から導出する。
 * 並びは3度堆積順（add9 の 9th は最後）。ChordEvent.pcs はこの並びを引き継ぎ
 * ボイシングの基準順になるため、既存トークンの並びは変えないこと。
 */
const QUALITY_INTERVALS: Record<ChordQuality, readonly number[]> = {
  '': [0, 4, 7],
  m: [0, 3, 7],
  dim: [0, 3, 6],
  '7': [0, 4, 7, 10],
  m7: [0, 3, 7, 10],
  M7: [0, 4, 7, 11],
  '6': [0, 4, 7, 9],
  sus4: [0, 5, 7],
  add9: [0, 4, 7, 2],
  /** 3度を2度へ置き換えた掛留。sus4と同じく第3音を持たず長短両調で使える。並びは5度を[2]に保つ(開放五度化の参照位置)。 */
  sus2: [0, 2, 7],
  // --- 5音の和音。3度堆積を7thの先(9th/11th/13th)まで続け、伴奏ボイシングは密集配置が
  // 成立する5声(voicing.ts: 幅≤14半音)で止める。6音以上の堆積は標準の省略法に従い
  // 第5音(倍音で補われる)と第11音(長3度と短9度で衝突)を抜く。並びは3度堆積順。
  /** 短7の上に11度を足した m11(9th抜き)。 */
  m7add11: [0, 3, 7, 10, 5],
  /** 6度と9度を同時に足した6/9。7thを持たないので属7にも長7にも傾かない。 */
  '69': [0, 4, 7, 9, 2],
  /** 長13度和音。長7・9・13を残し、省略法どおり第5音と第11音を抜く。 */
  M13: [0, 4, 11, 2, 9],
  /** 掛留4度の属9(3度なし)。分数表記「IVの三和音/IIの低音」と同じ音集合で、第5音込みの綴り。 */
  '9sus4': [0, 5, 7, 10, 2],
  /** 半減七(ハーフディミニッシュ)。短調の iiø7、長調では vii ø7。 */
  m7b5: [0, 3, 6, 10],
};

/**
 * 和音の第5音(絶対pc)。tones[0] がルートという契約のもと、ルートから減5・完全5・増5の
 * 音程にある構成音を探し、第5音省略の和音(M13 等)では倍音で補われる完全5度を返す。
 * 「3度堆積順で [2] が第5音」という位置依存を、省略和音でも壊さないための導出。
 */
export function fifthPcOf(pcs: readonly number[]): number {
  const root = pcs[0]!;
  return pcs.find((pc) => [6, 7, 8].includes((((pc - root) % 12) + 12) % 12)) ?? (root + 7) % 12;
}

export interface ChordDef {
  /** キー主音からの相対ルート（半音）。変位度数（♭III=3, ♭VII=10 等）もこの値で表す。 */
  root: number;
  /** クオリティ（表示接尾辞 = tones の導出キー） */
  quality: ChordQuality;
  /** キー主音からの相対ピッチクラス集合（root + QUALITY_INTERVALS から導出） */
  tones: readonly number[];
  /**
   * 機能和声上の大まかな役割（リーマン流 T/S/D + 機能進行に属さない colour）。
   * 進行スロット設計・2コード小節の変化位置・イントロの接近和音が参照する。
   */
  function: HarmonicFunction;
}

const chord = (
  root: number,
  quality: ChordQuality,
  harmonicFunction: HarmonicFunction,
): ChordDef => ({
  root,
  quality,
  tones: QUALITY_INTERVALS[quality].map((interval) => (root + interval) % 12),
  function: harmonicFunction,
});

export const CHORDS: Record<string, ChordDef> = {
  I: chord(0, '', 'tonic'),
  ii: chord(2, 'm', 'predominant'),
  iii: chord(4, 'm', 'tonic'),
  IV: chord(5, '', 'predominant'),
  V: chord(7, '', 'dominant'),
  vi: chord(9, 'm', 'tonic'),
  IVM7: chord(5, 'M7', 'predominant'),
  III7: chord(4, '7', 'dominant'),
  /** V への二次ドミナント(ドッペルドミナント V/V)。行進曲の前半株で半終止の V を強く呼ぶ。 */
  II7: chord(2, '7', 'dominant'),
  ii7: chord(2, 'm7', 'predominant'),
  iii7: chord(4, 'm7', 'tonic'),
  vi7: chord(9, 'm7', 'tonic'),
  v7: chord(7, 'm7', 'dominant'),
  I7: chord(0, '7', 'dominant'),
  // 短調。大文字/小文字は主音から見た機能を明示し、keyRoot は常に主音として扱う。
  i: chord(0, 'm', 'tonic'),
  i7: chord(0, 'm7', 'tonic'),
  iiDim: chord(2, 'dim', 'predominant'),
  III: chord(3, '', 'tonic'),
  III7m: chord(3, '7', 'dominant'),
  iv: chord(5, 'm', 'predominant'),
  iv7: chord(5, 'm7', 'predominant'),
  /** ドリアンの♮6を3度に持つIV7（短調のF7）。iv系と選択制で使う。 */
  IV7m: chord(5, '7', 'predominant'),
  v: chord(7, 'm', 'dominant'),
  V7m: chord(7, '7', 'dominant'),
  VI: chord(8, '', 'predominant'),
  VImaj7: chord(8, 'M7', 'predominant'),
  VII: chord(10, '', 'dominant'),
  VIIm7: chord(10, 'm7', 'predominant'),
  /**
   * 和声的短音階の導音上の減三和音(vii°)。V7(♭9)の根音省略形で、短調の i へ半音で引っ張る
   * 属機能。カタログで初めて「根音が音階外」になる和音(chordScalePcs が下主音を導音へ置換する)。
   */
  viiDim: chord(11, 'dim', 'dominant'),
  /** 短調の iiø7(自然短音階のダイアトニック)。ii–V の短調版で、下属機能。 */
  iim7b5: chord(2, 'm7b5', 'predominant'),
  // --- カラーコード（M7/6th/add9/sus4）と借用和音。7thチェーン・順次ベース様式の語彙。 ---
  // 借用元は列挙せず chordOriginsFor() が旋法照合で導出する。既存進行カタログは
  // まだ使わないため追加しても音は変わらない（進行への供給はステップ3の生成器から）。
  IM7: chord(0, 'M7', 'tonic'),
  I6: chord(0, '6', 'tonic'),
  Iadd9: chord(0, 'add9', 'tonic'),
  IVadd9: chord(5, 'add9', 'predominant'),
  /** 4-3掛留。第3音を持たないため長短両調で使える。 */
  Vsus4: chord(7, 'sus4', 'dominant'),
  /** 長調では♭VIIM7（ミクソリディア借用のバックドア）、短調ではドリアの♮6を含むVIIM7。 */
  VIIM7: chord(10, 'M7', 'dominant'),
  /** 短調のダイアトニックIII△7。長調では♭IIIM7（同主短調からの借用）。 */
  IIIM7: chord(3, 'M7', 'tonic'),
  /** ♭VIIm（フリギア借用）。機能進行に属さない旋法的色彩。 */
  vii: chord(10, 'm', 'colour'),
  // --- 3度を薄めた属和音と掛留（主音へ着地しないループの語彙）。 ---
  /** 属和音に9thを足した開いた響き。b7を持たないので属7の牽引力を持たず、浮遊する。 */
  Vadd9: chord(7, 'add9', 'dominant'),
  /** 属和音の6th。add9と同じく導音は保ちつつb7を避け、旋法的な明るさで浮かせる。 */
  V6: chord(7, '6', 'dominant'),
  /**
   * 主和音の3度を2度へ掛留した形。主音・2度・5度だけなので長短どちらとも言えず、
   * 主和音の位置に置いても「着地」にならない。機能はcolour(着地判定の対象外)。
   */
  Isus2: chord(0, 'sus2', 'colour'),
  /** 短調の♭VIIを掛留した形(3度抜き)。相対長調読みのVsus4と同じ音集合。 */
  VIIsus4: chord(10, 'sus4', 'dominant'),
  // --- 5音の開離配置で周回する主和音を避けるループの語彙(長調綴り / 相対短調綴り)。
  /** vi の m11(9th抜き)。11度は調の第2音で、主音なしの浮遊を保つ。 */
  vi7add11: chord(9, 'm7add11', 'tonic'),
  i7add11: chord(0, 'm7add11', 'tonic'),
  /** IV の長13度(5度・11度省略)。構成音はすべてダイアトニック。 */
  IVM13: chord(5, 'M13', 'predominant'),
  VIM13: chord(8, 'M13', 'predominant'),
  /** V の 6/9。b7 を持たないので属7の牽引力が薄い。 */
  V69: chord(7, '69', 'dominant'),
  VII69: chord(10, '69', 'dominant'),
  /** II 上の掛留属9 = 「I の三和音 / II の低音」。V への二次ドミナントの掛留形。 */
  II9sus4: chord(2, '9sus4', 'dominant'),
  /** 短調綴りでは iv 上の掛留属9。主調では下属機能として i へ戻る。 */
  iv9sus4: chord(5, '9sus4', 'predominant'),
  // --- 主音の半音上の長七と、主音上の掛留(低音が半音・全音で主音へ降りるループの語彙)。 ---
  /**
   * ♭II の長七(ナポリの和音に長7度を足した形)。長7度が主音そのものなので、主音を共通音として
   * 保ったまま低音だけが半音上にずれる。導音も上方導音の解決も要求しない下属短調族の色彩で、
   * 古典のナポリ(下属機能)と同じく predominant として扱う。長短どちらの調でも同じ綴り。
   */
  bIIM7: chord(1, 'M7', 'predominant'),
  /**
   * 主音上の掛留属9 = 「♭VII の三和音 / 主音の低音」。上声は短調の♭VII(下主音上の属機能)で、
   * 低音は既に主音にいる。3度を持たず、同じ低音の主和音へ上声だけが降りて解決する。
   */
  i9sus4: chord(0, '9sus4', 'dominant'),
};

/** ローマ数字トークンの和声機能。カタログのメタデータを引く（未知トークンは colour）。 */
export function harmonicFunctionForToken(token: string): HarmonicFunction {
  return CHORDS[token]?.function ?? 'colour';
}

/** 同主音上の音組織（教会旋法 + 和声的短音階）。借用判定の導出元。 */
export type ModalSource =
  | 'ionian' | 'dorian' | 'phrygian' | 'lydian' | 'mixolydian' | 'aeolian' | 'harmonicMinor';

const MODAL_SCALES: Record<ModalSource, readonly number[]> = {
  ionian: [0, 2, 4, 5, 7, 9, 11],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  aeolian: [0, 2, 3, 5, 7, 8, 10],
  harmonicMinor: [0, 2, 3, 5, 7, 8, 11],
};

/**
 * トークンの出自解釈。同じ和音が複数の導出を持ちうる（例: 短調のIV7mは
 * ドリアン借用ともV/VIIとも読める）ため、単一ラベルに丸めず候補を全て返し、
 * どの解釈を採るかは文脈（進行・解決先）を知る呼び出し側に委ねる。
 */
export interface ChordOrigins {
  /**
   * 全構成音がその調性のダイアトニック音階（長調=長音階、短調=自然短音階）に収まる。
   * 注意: 短調の主要ドミナントV7mは和声的短音階由来なので false になるが借用ではない
   * （modes に harmonicMinor が入ることで判別できる）。false を即「借用」と読まないこと。
   */
  diatonic: boolean;
  /**
   * ドミナント7thとして五度下のダイアトニック度数 x へ解決しうる場合、その x の root。
   * 主和音への解決（x=0）は主要ドミナントでありセカンダリーとは呼ばないため除く。
   */
  secondaryDominantOf: number | null;
  /** 同主音の旋法・和声的短音階のうち全構成音を含むもの（旋法的借用の候補）。 */
  modes: readonly ModalSource[];
}

export function chordOriginsFor(
  token: string,
  tonality: ProgressionTonality,
): ChordOrigins | null {
  const def = CHORDS[token];
  if (!def) return null;
  const scale: readonly number[] = tonality === 'minor' ? NATURAL_MINOR_SCALE : MAJOR_SCALE;
  const diatonic = def.tones.every((pc) => scale.includes(pc));
  const target = (def.root + 5) % 12;
  // 属7族 = 短7度を含み短3度を含まない品質(7/9sus4 等)。m7 は短7度を持つが属機能ではない。
  const intervals = QUALITY_INTERVALS[def.quality];
  const dominantSeventhFamily = intervals.includes(10) && !intervals.includes(3);
  const secondaryDominantOf = dominantSeventhFamily && !diatonic && target !== 0 && scale.includes(target)
    ? target
    : null;
  const modes = (Object.keys(MODAL_SCALES) as ModalSource[])
    .filter((mode) => def.tones.every((pc) => MODAL_SCALES[mode].includes(pc)));
  return { diatonic, secondaryDominantOf, modes };
}

/** 1 スロット選択肢 = その小節で鳴らすコード列（2 つなら半小節ずつ） */
export type SlotOption = readonly string[];

export type ProgressionTonality = 'major' | 'minor';

export interface ProgressionRealization {
  /** slots[小節] = 選択肢の配列 */
  slots: readonly (readonly SlotOption[])[];
  /** 定番の選び方（各小節のスロット index） */
  defaultChoice: readonly number[];
  /** ボタン・自動変化で抽選する、音楽的に確認済みの進行レシピ */
  variations: readonly (readonly number[])[];
}

export type ProgressionRealizationOverride = Pick<ProgressionRealization, 'slots'>
  & Partial<Pick<ProgressionRealization, 'defaultChoice' | 'variations'>>;

export interface ProgressionDef extends ProgressionRealization {
  /**
   * 恒久凍結ID。compose が旋律シードへハッシュ化して混ぜ(音が変わる)、保存曲の
   * ComposeOptions が参照し、未知IDは throw する。リネーム・削除・再利用は保存曲を
   * 壊すため禁止。用途ラベル等のクライアント文脈の表示語彙は core に置かず、
   * このIDをキーにクライアント側(ui/progression-usage.ts の表引き)が持つ。
   */
  id: string;
  name: string;
  feel: string;
  /** 基準となる調性。和風五音は major カタログを開放五度化して共有する。 */
  tonality: ProgressionTonality;
  /** 同じ進行原理を別の調性で鳴らすための、ローマ数字による実体。 */
  realizations?: Partial<Record<ProgressionTonality, ProgressionRealizationOverride>>;
}

export const PROGRESSIONS: ProgressionDef[] = [
  {
    id: 'royal-pop',
    name: '王道ポップ',
    feel: '明るく安定',
    tonality: 'major',
    // 安定→陰り→助走→帰結という役割を i→VI→iv→V7 へ移す。
    realizations: {
      minor: {
        slots: [[['i']], [['VI'], ['V7m'], ['III']], [['iv'], ['VI'], ['iiDim']], [['V7m'], ['iv', 'V7m'], ['iv']]],
      },
    },
    slots: [[['I']], [['vi'], ['V'], ['iii']], [['IV'], ['vi'], ['ii']], [['V'], ['IV', 'V'], ['IV']]],
    defaultChoice: [0, 0, 0, 0],
    variations: [
      [0, 0, 0, 1], // I → vi → IV → IV・V
      [0, 1, 1, 2], // I → V → vi → IV
      [0, 2, 0, 0], // I → iii → IV → V
      [0, 0, 2, 0], // I → vi → ii → V
    ],
  },
  {
    id: 'fanfare',
    name: 'ファンファーレ',
    feel: '祝祭・完結感',
    tonality: 'major',
    // 短調でもファンファーレの明確な終止を失わないよう i→iv→V7→i とする。
    realizations: {
      minor: {
        slots: [[['i']], [['iv'], ['iiDim']], [['V7m'], ['iv', 'V7m']], [['i'], ['V7m']]],
      },
    },
    slots: [[['I']], [['IV'], ['ii']], [['V'], ['IV', 'V']], [['I'], ['V']]],
    defaultChoice: [0, 0, 0, 0],
    variations: [
      [0, 0, 0, 1], // I → IV → V → V（ループへ引っ張る）
      [0, 1, 0, 0], // I → ii → V → I
      [0, 0, 1, 0], // I → IV → IV・V → I
      [0, 1, 0, 1], // I → ii → V → V
    ],
  },
  {
    id: 'tanaka-manabe',
    name: '4-5-6 進行',
    feel: 'アニソン的疾走感・切なさ',
    tonality: 'major',
    // C長調の IV→V→vi→I は、相対短調Aでは VI→VII→i→III として同じ引力を保つ。
    realizations: {
      minor: {
        slots: [
          [['VI'], ['iv']],
          [['VII'], ['v']],
          [['i']],
          [['III'], ['v'], ['VII'], ['i']],
        ],
      },
    },
    // 1 小節目 = サブドミナント枠、2 小節目 = ドミナント枠、3 小節目 = Am 固定、4 小節目 = 自由枠
    slots: [
      [['IV'], ['ii']],
      [['V'], ['iii']],
      [['vi']],
      [['I'], ['iii'], ['V'], ['vi']],
    ],
    defaultChoice: [0, 0, 0, 0], // 定番: F → G → Am → C（キー C の場合）
    variations: [
      [1, 0, 0, 0], // ii → V → vi → I
      [0, 1, 0, 0], // IV → iii → vi → I
      [0, 0, 0, 1], // IV → V → vi → iii
      [0, 0, 0, 2], // IV → V → vi → V
      [1, 0, 0, 2], // ii → V → vi → V
    ],
  },
  {
    id: 'komuro',
    name: '小室進行',
    feel: '疾走感・ドラマチック',
    tonality: 'major',
    // vi→IV→V→I を短調の i→VI→VII→III として解釈する。
    realizations: {
      minor: {
        slots: [[['i']], [['VI'], ['iv'], ['v']], [['VII'], ['VI', 'VII'], ['VI']], [['III'], ['VII']]],
      },
    },
    slots: [[['vi']], [['IV'], ['ii'], ['iii']], [['V'], ['IV', 'V'], ['IV']], [['I'], ['V']]],
    defaultChoice: [0, 0, 0, 0],
    variations: [
      [0, 0, 0, 1], // vi → IV → V → V
      [0, 1, 0, 0], // vi → ii → V → I
      [0, 0, 1, 0], // vi → IV → IV・V → I
      [0, 2, 2, 1], // vi → iii → IV → V
    ],
  },
  {
    id: 'canon',
    name: 'カノン風',
    feel: '壮大',
    tonality: 'major',
    // カノンの下降感と8小節の輪郭を、自然短調＋終端の和声的短音階で保つ。
    realizations: {
      minor: {
        slots: [
          [['i']],
          [['v']],
          [['VI']],
          [['III']],
          [['iv']],
          [['i'], ['VI']],
          [['iv'], ['iiDim']],
          [['V7m'], ['iv', 'V7m']],
        ],
      },
    },
    slots: [[['I']], [['V']], [['vi']], [['iii']], [['IV']], [['I'], ['vi']], [['IV'], ['ii']], [['V'], ['IV', 'V']]],
    defaultChoice: [0, 0, 0, 0, 0, 0, 0, 0],
    variations: [
      [0, 0, 0, 0, 0, 1, 0, 0], // 後半を vi へ寄せる
      [0, 0, 0, 0, 0, 0, 1, 0], // 終盤を ii → V
      [0, 0, 0, 0, 0, 0, 0, 1], // 最後を IV → V
      [0, 0, 0, 0, 0, 1, 1, 1], // vi → ii → IV・V
    ],
  },
  {
    id: 'jttou',
    name: 'Just the Two of Us 進行',
    feel: 'シティポップ・浮遊感',
    tonality: 'major',
    // 相対短調では VImaj7→V7→i7。末尾の借用ii–VはVImaj7へ戻る色彩として残す。
    realizations: {
      minor: {
        slots: [[['VImaj7'], ['iv7']], [['V7m'], ['v7']], [['i7']], [['VIIm7', 'III7m'], ['III7m']]],
      },
    },
    slots: [[['IVM7'], ['ii7']], [['III7'], ['iii7']], [['vi7']], [['v7', 'I7'], ['I7']]],
    defaultChoice: [0, 0, 0, 0],
    variations: [
      [1, 0, 0, 0], // ii7 → III7 → vi7 → v7・I7
      [0, 1, 0, 0], // IVM7 → iii7 → vi7 → v7・I7
      [0, 0, 0, 1], // 最後の I7 を長く鳴らす
      [1, 1, 0, 1], // ダイアトニック寄りに柔らかくする
    ],
  },
  {
    id: 'minor-pedal',
    name: '短調ペダル・リフ',
    feel: '主音を保ったままリフで押す',
    tonality: 'minor',
    slots: [
      [['i']],
      [['i'], ['VII']],
      [['i'], ['VI'], ['VI', 'VII']],
      [['i'], ['VII', 'i'], ['V7m'], ['iv', 'V7m']],
    ],
    // ペダルはベース声部で担い、和声まで全小節iへ固定しない。後半でVI→V7としてAへ戻す。
    defaultChoice: [0, 0, 1, 2],
    variations: [
      [0, 0, 0, 2], // V7 で次の i を強く呼ぶ（1小節1コード）
      [0, 1, 0, 2], // 一度だけ VII、末尾は V7
      [0, 0, 2, 2], // VI・VII だけを半小節化し、末尾は V7
      [0, 1, 2, 1], // 中盤の VI・VII と終止の VII・i で加速
      [0, 1, 1, 2], // VII と VI を使うが、和声リズムは拡大しない
    ],
  },
  {
    id: 'minor-incantation',
    name: '半音下行のクリシェ（短調）',
    feel: '妖しい浮遊感・半音下行',
    tonality: 'minor',
    // i7–V7–♭VII–IV7。上声部の最短連結が主音→導音→♭7→♮6の半音下行クリシェを描く。
    // 5度(V7/v7)と4度(IV7/iv7)を選択制にし、和声的短音階⇔自然短音階⇔ドリアンの
    // 陰影をスロットで切り替える。終端は意図してドミナントを持たずIVから頭のiへ回帰する。
    slots: [
      [['i7'], ['i']],
      [['V7m'], ['v7']],
      [['VII']],
      [['IV7m'], ['iv7']],
    ],
    defaultChoice: [0, 0, 0, 0],
    variations: [
      [0, 1, 0, 0], // 5度を自然短音階のv7へ（導音を外して陰らせる）
      [0, 0, 0, 1], // IVをiv7へ（ドリアンを解いて回帰を柔らげる）
      [1, 0, 0, 0], // 頭を三和音のiへ（リフ寄りの提示）
      [0, 1, 0, 1], // 全面的に自然短音階へ寄せる
    ],
  },
  {
    id: 'relative-orbit',
    name: '6-4-1-5 進行',
    feel: '寂しげだが開ける・00年代ネトゲ',
    tonality: 'major',
    // 平行短調の主和音(vi)から出発し、長調の機能衛星(IV→I→V)を巡回して開ける。
    // 「短調ではなく、長調のviを第二の主音として往復する」のが寂しげ×開放感の正体
    // (ESTi系実測: 四千年はBm(vi)開始→Em→A→D(I)の衛星軌道)。
    realizations: {
      // 相対短調読みでは i を出発点にした i→VI→III→VII の巡回になる。
      minor: {
        slots: [
          [['i'], ['i7']],
          [['VI'], ['VImaj7'], ['iiDim']],
          [['III'], ['v7'], ['III', 'VII']],
          [['VII'], ['VI', 'VII'], ['V7m']],
        ],
      },
    },
    slots: [
      [['vi'], ['vi7']],
      [['IV'], ['IVM7'], ['ii7']],
      [['I'], ['iii7'], ['I', 'V']],
      [['V'], ['IV', 'V'], ['iii7', 'vi7']],
    ],
    defaultChoice: [0, 0, 0, 0],
    variations: [
      [1, 1, 0, 0], // vi7 → IVM7 → I → V（カラートーンで浮かせる）
      [0, 2, 1, 0], // vi → ii7 → iii7 → V（上行の衛星巡回）
      [1, 0, 2, 1], // vi7 → IV → I・V → IV・V（和声リズムで押す）
      [0, 1, 0, 2], // vi → IVM7 → I → iii7・vi7（viへ回帰して閉じる）
    ],
  },
  {
    id: 'minor-drive',
    name: 'エオリアン循環（i–♭VI–♭III–♭VII）',
    feel: '暗い疾走・回帰感',
    tonality: 'minor',
    slots: [
      [['i']],
      [['VI'], ['iv'], ['VI', 'VII']],
      [['III'], ['VII'], ['iv', 'V7m']],
      [['VII'], ['V7m'], ['v'], ['VII', 'V7m']],
    ],
    defaultChoice: [0, 0, 0, 0],
    variations: [
      [0, 1, 0, 0], // i → iv → III → VII
      [0, 0, 1, 3], // i → VI → VII → VII・V7
      [0, 0, 0, 1], // V7 で強く戻る
      [0, 1, 1, 2], // 教会旋法寄りの v
      [0, 2, 2, 3], // VI・VII → iv・V7 → VII・V7
    ],
  },
  {
    id: 'drifting-orbit',
    name: '主和音を避けるループ',
    feel: '浮遊・夜明け前の弾き語り',
    tonality: 'major',
    // vi→IV→V を回り続け、I が一度も来ない。V は b7 を持たない add9/6/sus4 で属7の
    // 牽引力を薄め、末尾の掛留から vi へ戻る(偽終止の恒常化)。主音を鳴らさないまま
    // 長調の衛星(vi/IV/V)だけで周回するため、聴き手は vi(相対短調)・IV(リディア)・
    // V(ミクソ)のどこを主音と取ってもよい=「主音が浮遊する」旋法感の正体。
    // 参照音源の測定では、歌が調の第4音(IVの根音)をほぼ使わず、和音は 9th/11th/13th と
    // 第5音省略を含む5音の開離配置だった(analysis/ 参照。旋律側は六音語法が担う)。
    realizations: {
      // 相対短調読み: i7→VI→VII→VIIsus4。同じ音集合を短調の度数で綴り直す。
      minor: {
        // スロットの選択肢数は長調と揃える(variations の添字を両調性で共有するため)。
        slots: [
          [['i7'], ['i'], ['i7add11']],
          [['VI'], ['VImaj7'], ['iv7'], ['VIM13']],
          [['VII'], ['VIIM7'], ['VIIsus4'], ['VII69']],
          [['VIIsus4'], ['VI', 'VIIsus4'], ['VII'], ['iv9sus4']],
        ],
      },
    },
    // 各スロットの末尾は5音の開離配置(m11 / M13 / 6-9 / 掛留属9)。参照音源の実測どおり
    // 9th・11th・13th を含み、末尾は「I の三和音 / II の低音」で vi へ戻る。
    slots: [
      [['vi7'], ['vi'], ['vi7add11']],
      [['IVadd9'], ['IV'], ['IVM7'], ['IVM13']],
      [['Vadd9'], ['V6'], ['Vsus4'], ['V69']],
      [['Vsus4'], ['Isus2'], ['IVadd9', 'Vsus4'], ['II9sus4']],
    ],
    defaultChoice: [0, 0, 0, 0],
    variations: [
      [0, 1, 1, 0], // vi7 → IV → V6 → Vsus4
      [0, 0, 2, 1], // vi7 → IVadd9 → Vsus4 → Isus2（掛留のまま主音の位置へ）
      [1, 2, 0, 2], // vi → IVM7 → Vadd9 → IVadd9・Vsus4（和声リズムで押す）
      [0, 0, 1, 1], // vi7 → IVadd9 → V6 → Isus2
      [2, 3, 3, 3], // vi7add11 → IVM13 → V69 → II9sus4（全スロット5音の開離配置）
    ],
  },
  {
    id: 'aeolian-ladder',
    name: 'エオリアン階段',
    feel: '短調の8小節ループ・半音の導音で戻る',
    tonality: 'minor',
    // i i iv iv VI VI VII vii° の8小節。自然短音階のダイアトニックを2小節ずつ上り、
    // 末尾だけ和声的短音階の導音(vii°=V7♭9の根音省略)で i へ半音で引っ張る。
    // VII(♮7)と vii°(導音)を同じ曲で併用するのがエオリアン＋和声的短音階の混用。
    slots: [
      [['i']],
      [['i']],
      [['iv']],
      [['iv']],
      [['VI']],
      [['VI'], ['VI', 'VII']],
      [['VII'], ['iim7b5']],
      [['viiDim'], ['V7m'], ['VII', 'viiDim']],
    ],
    defaultChoice: [0, 0, 0, 0, 0, 0, 0, 0],
    variations: [
      [0, 0, 0, 0, 0, 0, 0, 1], // 末尾を V7 へ（ループ頭へ強く引く）
      [0, 0, 0, 0, 0, 1, 0, 0], // VI・VII で和声リズムを押す
      [0, 0, 0, 0, 0, 0, 1, 0], // iiø7 → vii°（短調の ii–V 相当）
      [0, 0, 0, 0, 0, 1, 0, 2], // VI・VII → VII・vii°（終端で半音の梯子）
    ],
  },
  {
    id: 'neapolitan-drift',
    name: 'ナポリの長七ループ',
    feel: '短調の8小節ループ・♭IIの長七へ降りる',
    tonality: 'minor',
    // 長調の実体: 主和音を長七にし、同主短調(♭III・♭VI)とフリギア(♭II)から借りた長七を並べる。
    // 4 つとも長七の平行移動になり、末尾の掛留(3 度なし)は長短どちらの主和音へも降りられる。
    realizations: {
      major: {
        slots: [
          [['IM7']],
          [['IM7']],
          [['IIIM7']],
          [['IIIM7']],
          [['bIIM7']],
          [['bIIM7']],
          [['VImaj7'], ['i9sus4'], ['bIIM7']],
          [['VImaj7'], ['IM7'], ['i9sus4', 'IM7']],
        ],
      },
    },
    // 2小節に1和音。低音は i → ♭III → ♭II と動き、♭III→♭II→(i) が半音・半音の下行になる。
    // 和音はすべて七の和音で、属七(導音)を一度も使わない: ♭IIM7 の長7度は主音そのものなので、
    // 主音を保ったまま低音だけがずれ、解決を要求しない(機能進行ではなく色彩の並置)。
    // 末尾 2 小節は開くか閉じるかの選択(8 小節進行の規約どおり、前半 4 小節は固定して頭を保つ):
    //   開く = ♭VIM7(主和音の 3 音を含む下属短調。頭の i へ長3度上行で戻る)。
    //   閉じる = 主音上の掛留(♭VII/i)→ i7。低音は ♭II から半音で主音に着き、上声が遅れて解決する。
    //   7 小節目は ♭IIM7 を保つこともできる(低音の半音下行を 1 小節遅らせる)。
    // 8 小節区間を 2 つ並べると harmony-plan が隣接区間のレシピを変えるので、「開く前半 / 閉じる後半」の
    // 16 小節周期になる。
    slots: [
      [['i7']],
      [['i7']],
      [['IIIM7']],
      [['IIIM7']],
      [['bIIM7']],
      [['bIIM7']],
      [['VImaj7'], ['i9sus4'], ['bIIM7']],
      [['VImaj7'], ['i7'], ['i9sus4', 'i7']],
    ],
    defaultChoice: [0, 0, 0, 0, 0, 0, 0, 0],
    variations: [
      [0, 0, 0, 0, 0, 0, 1, 1], // ♭VII/i を 1 小節保ち、i7 へ閉じる
      [0, 0, 0, 0, 0, 0, 0, 1], // ♭VIM7 を 1 小節で切り上げ、i7 を先取りする
      [0, 0, 0, 0, 0, 0, 0, 2], // ♭VIM7 のあと、末尾の小節内で ♭VII/i → i7
      [0, 0, 0, 0, 0, 0, 2, 1], // ♭IIM7 を 3 小節保ち、低音の半音下行だけで i7 へ着く
      [0, 0, 0, 0, 0, 0, 2, 2], // ♭IIM7 を 3 小節保ち、末尾の小節内で掛留を経て i7
    ],
  },
  {
    id: 'mixture-rise',
    name: '借用の上行',
    feel: '♭VI→♭VII→I の全音上行・壮大',
    tonality: 'major',
    // 同主短調から借りた ♭VI・♭VII を全音で上って I へ着く(ゲーム音楽の決め台詞)。
    // 前半は同じ借用元の iv(iv→♭VII→I のバックドア進行)にも置き換えられる。
    // 末尾は V / IV・V で次の頭へ、または I で止める。
    realizations: {
      minor: {
        slots: [
          [['VI'], ['iv']],
          [['VII'], ['iv', 'VII']],
          [['i'], ['i', 'VI']],
          [['V7m'], ['iv', 'V7m'], ['i']],
        ],
      },
    },
    slots: [
      [['VI'], ['iv']],
      [['VII'], ['iv', 'VII']],
      [['I'], ['I', 'vi']],
      [['V'], ['IV', 'V'], ['I']],
    ],
    defaultChoice: [0, 0, 0, 0],
    variations: [
      [0, 0, 0, 1], // ♭VI → ♭VII → I → IV・V（押して戻る）
      [0, 0, 1, 1], // ♭VI → ♭VII → I・vi → IV・V（陰らせてから押す）
      [0, 0, 0, 2], // ♭VI → ♭VII → I → I（単発の決め）
      [1, 0, 0, 0], // iv → ♭VII → I → V（バックドア）
      [1, 1, 1, 0], // iv → iv・♭VII → I・vi → V（和声リズムを詰める）
    ],
  },
  {
    id: 'march-period',
    name: '行進曲の平行楽節（II7→V）',
    feel: 'ドッペルドミナント半終止と明快な終止',
    tonality: 'major',
    // 行進曲の株(8小節=4小節×2周)を、前半は V/V(II7)→V の半終止、後半は V→I の完全終止(ループ末は V)で
    // 組める4小節スロット。II7 を選ぶレシピはすべて4小節目頭を V(単独 V または V・I)で受け、偽解決しない。
    realizations: {
      minor: {
        slots: [
          [['i']],
          [['i'], ['VI'], ['iv'], ['iiDim'], ['i', 'VI']],
          [['II7'], ['iv', 'II7'], ['iv']],
          [['V7m'], ['V7m', 'i'], ['i']],
        ],
      },
    },
    slots: [
      [['I']],
      [['I'], ['vi'], ['IV'], ['ii'], ['I', 'vi']],
      [['II7'], ['IV', 'II7'], ['IV']],
      [['V'], ['V', 'I'], ['I']],
    ],
    defaultChoice: [0, 0, 0, 0], // I → I → II7 → V（王道の前句半終止）
    variations: [
      [0, 1, 0, 1], // I → vi → II7 → V・I（vi を経て V→I で閉じる後句）
      [0, 2, 1, 0], // I → IV → IV・II7 → V（下属和音から半音上行で V へ押す）
      [0, 4, 2, 1], // I → I・vi → IV → V・I（ダイアトニックに閉じる終止句）
      [0, 3, 0, 1], // I → ii → II7 → V・I（ii→II7→V→I の半音上行ライン）
      [0, 4, 1, 0], // I → I・vi → IV・II7 → V（和声リズムを動かして半終止へ）
    ],
  },
  {
    id: 'deep-house-loop',
    name: 'ディープハウス循環（♭VIM7–v7–♭VIM7–i7）',
    feel: '浮遊する短調の8小節ループ・属七なし',
    tonality: 'minor',
    realizations: {
      major: {
        slots: [
          [['IVM7']],
          [['IVM7']],
          [['iii7']],
          [['iii7']],
          [['IVM7'], ['ii7'], ['IVM13']],
          [['IVM7'], ['ii7', 'IVM7'], ['Vadd9']],
          [['vi7'], ['vi7add11'], ['V6']],
          [['vi7'], ['iii7'], ['ii7', 'vi7'], ['Vadd9', 'vi7']],
        ],
      },
    },
    slots: [
      [['VImaj7']],
      [['VImaj7']],
      [['v7']],
      [['v7']],
      [['VImaj7'], ['iv7'], ['VIM13']],
      [['VImaj7'], ['iv7', 'VImaj7'], ['VII']],
      [['i7'], ['i7add11'], ['VIIm7']],
      [['i7'], ['v7'], ['iv7', 'i7'], ['VII', 'i7']],
    ],
    defaultChoice: [0, 0, 0, 0, 0, 0, 0, 0],
    variations: [
      [0, 0, 0, 0, 0, 1, 0, 0],
      [0, 0, 0, 0, 1, 0, 0, 1],
      [0, 0, 0, 0, 2, 0, 1, 0],
      [0, 0, 0, 0, 0, 2, 2, 2],
      [0, 0, 0, 0, 1, 1, 0, 3],
    ],
  },
  {
    id: 'house-vamp',
    name: 'ハウス・ヴァンプ（i7–iv7）',
    feel: 'ミニマルな2コード循環・深夜フロア',
    tonality: 'minor',
    realizations: {
      major: {
        slots: [
          [['vi7'], ['vi7add11']],
          [['vi7'], ['IVM7'], ['vi7', 'Vadd9']],
          [['ii7'], ['IVM13'], ['V6']],
          [['ii7'], ['iii7'], ['ii7', 'iii7'], ['Vadd9', 'vi7']],
        ],
      },
    },
    slots: [
      [['i7'], ['i7add11']],
      [['i7'], ['VImaj7'], ['i7', 'VII']],
      [['iv7'], ['iv9sus4'], ['VIIm7']],
      [['iv7'], ['v7'], ['iv7', 'v7'], ['VII', 'i7']],
    ],
    defaultChoice: [0, 0, 0, 0],
    variations: [
      [0, 1, 0, 0],
      [0, 0, 1, 1],
      [1, 0, 0, 2],
      [0, 2, 2, 3],
      [1, 1, 0, 1],
    ],
  },
];

const progressionRealizationCache = new WeakMap<
  ProgressionDef,
  Map<ProgressionTonality, ProgressionDef>
>();

/** 進行IDを保ったまま、指定調性用のローマ数字実体へ解決する。 */
export function progressionForTonality(
  progression: ProgressionDef,
  tonality: ProgressionTonality,
): ProgressionDef | null {
  if (progression.tonality === tonality) return progression;
  const override = progression.realizations?.[tonality];
  if (!override) return null;

  let byTonality = progressionRealizationCache.get(progression);
  if (!byTonality) {
    byTonality = new Map();
    progressionRealizationCache.set(progression, byTonality);
  }
  const cached = byTonality.get(tonality);
  if (cached) return cached;

  const realized: ProgressionDef = {
    ...progression,
    tonality,
    slots: override.slots,
    defaultChoice: override.defaultChoice ?? progression.defaultChoice,
    variations: override.variations ?? progression.variations,
  };
  byTonality.set(tonality, realized);
  return realized;
}

export function progressionsForTonality(tonality: ProgressionTonality): ProgressionDef[] {
  return PROGRESSIONS.flatMap((progression) => {
    const realized = progressionForTonality(progression, tonality);
    return realized ? [realized] : [];
  });
}

/**
 * コードスケール（一般法則）: キーの音階を、鳴っているコードの変位音で局所的に
 * 上書きした音組織。変位音が押しのけた音階音（コード構成上の同じ度数に当たる隣接音）を
 * 特定して置換する。例: 短調のV7の導音は♭7を、IV7のドリアン♮6は♭6を置き換える。
 * これにより弱拍の経過音がその小節のコードトーンと短9度でぶつからない。
 */
export function chordScalePcs(
  scalePcs: readonly number[],
  chordPcs: readonly number[],
  chordRootPc: number,
): number[] {
  // コード構成音としての度数ファミリー。変位音は同じファミリーの音階音を置換する。
  const memberFamily = (interval: number): number => {
    if (interval === 0) return 0;
    if (interval <= 2) return 1; // 2度・9度
    if (interval <= 4) return 2; // 3度
    if (interval === 5) return 3; // 4度・11度
    if (interval <= 8) return 4; // 減5度・完全5度・増5度
    return 5; // 6度・7度
  };
  const intervalFromRoot = (pc: number): number => ((pc - chordRootPc) % 12 + 12) % 12;
  const result = new Set(scalePcs);
  for (const tone of chordPcs) {
    if (result.has(tone)) continue;
    const family = memberFamily(intervalFromRoot(tone));
    // 変位音が根音そのもの(vii° の導音など)は度数ファミリーで相手を探せないので、
    // 下隣の音階音(下主音)を導音が置き換える、と読む(和声的短音階の導出と同じ向き)。
    const candidates = (family === 0 ? [(tone + 11) % 12, (tone + 1) % 12] : [(tone + 1) % 12, (tone + 11) % 12])
      .filter((pc) => scalePcs.includes(pc) && !chordPcs.includes(pc));
    const displaced = candidates.find((pc) => family !== 0 && memberFamily(intervalFromRoot(pc)) === family)
      ?? candidates[0];
    if (displaced !== undefined) result.delete(displaced);
    result.add(tone);
  }
  return [...result].sort((a, b) => a - b);
}

/**
 * スタイルの識別子。カタログ(STYLES)と各レンダラのスタイル別テーブル
 * (GM音色・OPLL音色・残響・ドラムバス)はこのunionで完全性を強制する:
 * スタイルを追加してテーブルを忘れるとコンパイルエラーになる。
 * 保存曲のstyleIdは任意文字列で来るので、参照時はstyleLookup()で照合する。
 */
export const STYLE_IDS = ['eurobeat', 'rock', 'kmmo', 'ska', 'garage2step', 'dnb', 'acoustic', 'breaks', 'march', 'deepHouse'] as const;
export type StyleId = (typeof STYLE_IDS)[number];

export const isStyleId = (value: string): value is StyleId =>
  (STYLE_IDS as readonly string[]).includes(value);

/** スタイル別テーブルの照合。保存曲の未知idはfallback(既定値)で鳴らす。 */
export function styleLookup<T>(table: Record<StyleId, T>, styleId: string, fallback: T): T {
  return isStyleId(styleId) ? table[styleId] : fallback;
}

/** カタログからのスタイル解決。保存曲の未知idはundefined(呼び出し側が既定へ落とす)。 */
export function styleForId(styleId: string): StyleDef | undefined {
  return STYLES.find((style) => style.id === styleId);
}

/** 16分グリッドの発音強度の譜(kick/snare/hat + 任意の合わせシンバル cymbal)。 */
export interface DrumKitPatterns {
  /**
   * 値は 0=休符 / 1=通常打 / 中間値=ゴースト(DRUM_GHOST、ベロシティとして鳴る)。
   * 長さは 16 の倍数: 16=1小節ループ、32=2小節フレーズ(ブレイクビーツ系の小節間変化)。
   * 声部ごとに長さが違ってよく、小節をまたぐ参照は drumPatternStep() が折り返す。
   */
  kick: readonly number[];
  snare: readonly number[];
  hat: readonly number[];
  /** 強拍の合わせシンバル等(行進曲)。省略=平時は鳴らさない(区間頭・終止の合図のみ)。 */
  cymbal?: readonly number[];
}

/**
 * 打楽器キットがハイハットを使う編成か(スタイル譜からの導出)。
 * ハットを一切持たない太鼓・シンバル編成(行進曲等)では、境界フィルやブレイクダウンでも
 * ドラムセット固有のハット・タム回しを出さず、スネアロールと大太鼓で分節する。
 */
export function kitUsesHat(kit: DrumKitPatterns & { sectionB: DrumKitPatterns }): boolean {
  return kit.hat.some((v) => v > 0) || kit.sectionB.hat.some((v) => v > 0);
}

/**
 * 打楽器ファセット(判別共用体)。
 * - kit: スタイル譜のドラムを敷く。sectionB は16小節曲のBセクション用で、バックビート
 *   (強度1のスネア位置)は保ち、密度やシンコペーションだけを変える。
 * - none: 打楽器なし(弾き語り・室内楽的な編成)。本編・イントロ・フィル・シンバルの全てを
 *   鳴らさない。譜を持たないので、全休符のダミーを置く必要がない。
 */
export type PercussionFacet =
  | (DrumKitPatterns & { kind: 'kit'; sectionB: DrumKitPatterns })
  | { kind: 'none' };

/** 低音ファセット: 刻みの様式・終止の作法・アーティキュレーション・ライン装置の既定。 */
export interface BassFacet {
  /**
   * 刻みの様式(bass-voice.ts が分岐する):
   * - octave8 / root8 / rootFifth: 8分・4分の刻み系。
   * - sustain: コードイベントごとの持続低音。刻まずイベント長のほぼ全部を鳴らす
   *   (倍速ドラムとの速度対比を核とするブレイクビーツ、ベース楽器を持たない撥弦の
   *   低弦など、持続が様式の核である編成用)。
   * - kickSync: その小節で実際に鳴るキック骨格(A/B/ブレイクダウン)に同置し、各キックの
   *   8分裏で応答するシンコペ。低域でキックとベースが一体化する編成用。実音列は列挙せず、
   *   キック譜から毎回導出する(percussion が kit であることが前提)。
   */
  pattern: 'octave8' | 'root8' | 'rootFifth' | 'sustain' | 'kickSync' | 'sync16';
  /** ベース音域のアンカー窓 [lo, hi]（省略時は [36, 50] = C2..D3）。 */
  range?: readonly [number, number];
  /** フレーズ終端で次コードへ接続する作法。 */
  cadence: 'chromatic' | 'chordTone' | 'diatonicPickup';
  /** 刻みのアーティキュレーション既定。省略=staccato(持続低音の長音は常にテヌート)。 */
  articulation?: 'tenuto' | 'staccato';
  /** ベースライン生成(bassline.ts、分数コード)の既定。省略はoff。 */
  line?: BassLinePolicy;
}

/** 主旋律ファセット: 8分グリッド上の語彙。拍節の違いを音色だけでなく作曲へ反映する。 */
export interface MelodyFacet {
  /** step 0..7 の発音しやすさ。0・4は生成側で必ず強拍として残す。 */
  onsetWeights: readonly number[];
  /** 1小節の音数範囲。 */
  density: readonly [number, number];
  /** 音価に対するゲート比。短いほど歯切れがよい。 */
  gate: number;
  /** 弱拍で順次進行を選ぶ確率。 */
  stepwisePercent: number;
  /** 旋律の目標音域中心(MIDI)。省略=78。テッシトゥーラ変位の基準になる。 */
  center?: number;
  /** 旋律モチーフの基本格子(省略=8分格子。16は4/4の16分シンコペリフを直接生成)。 */
  subdivision?: 8 | 16;
  /**
   * 弱拍音の様式的アーティキュレーション。省略=normal。
   * - offbeatStaccato: 弱拍を常にスタッカートで切る(裏打ち感)。
   * - longTenuto: 1拍以上残せる音だけテヌートで保続する(朗々と歌う)。
   */
  articulation?: 'offbeatStaccato' | 'longTenuto';
}

/** 編成ファセット: テクスチャ戦略の候補・分散和音と対旋律の役割・イントロ型。 */
export interface TextureFacet {
  /** 楽曲の流れ方: arc=SRDC物語＋単一頂点(既定)、loop=2小節モチーフ持続＋境界フィル抑止。 */
  flow?: 'arc' | 'loop';
  /**
   * 編成戦略の候補(声部予算が十分なバックエンド)。省略=全戦略
   * ['counterDrive','arpDrive','bassDrive','hybrid']。seedは候補内の選択にだけ使う。
   */
  strategies?: readonly TextureStrategy[];
  /** 独立アルペジオの声部予算が無いバックエンドで主導にする戦略。省略=bassDrive。 */
  compactStrategy?: TextureStrategy;
  /**
   * 和声層が拍を刻む伴奏型の候補(力の弱い順)。省略=['pad'](和音の変化点で再打鍵する保続
   * だけ。分散和音はテクスチャ戦略が選んだ区間・フレーズ帯だけで鳴る推進装置)。
   * 候補を複数宣言すると、編成計画が区間の力(1〜5)を候補列へ写して区間ごとに 1 つ選ぶ
   * (曲型の SectionSpec.accompaniment で明示もできる)。候補に分散和音を含む様式では
   * 分散和音が伴奏役になり、声部側はフレーズ帯の間引きをせず全小節に敷く。
   */
  accompaniment?: readonly AccompanimentFigure[];
  /**
   * このスタイルが常時イントロ役割候補へ挙げる型(song-plan.tsのintroRoleFor)。
   * グルーヴ・和声条件からの候補追加とは独立に効く。
   */
  introRoles?: readonly IntroRole[];
  /** 対旋律の語彙。 */
  counter?: {
    /** 密な応答句(counterDensity=2)で副旋律が確保する8分ステップ。省略=[6](4拍目表)。 */
    denseSteps?: readonly number[];
    /** 対旋律の最大音価(拍)。省略={counterline:0.85, response:0.4}。 */
    maxDur?: { counterline: number; response: number };
  };
}

/** 伴奏型の候補(力の弱い順)。省略は保続(pad)だけ。 */
export function accompanimentCandidates(texture: TextureFacet | undefined): readonly AccompanimentFigure[] {
  return texture?.accompaniment ?? ['pad'];
}

/**
 * 分散和音が伴奏役の様式か(候補に分散和音を含む)。伴奏役の分散和音は推進装置の規則
 * (フレーズ帯の間引き・「足し算」「貼り付き」の診断)から外れる。
 */
export function hasArpeggioAccompaniment(texture: TextureFacet | undefined): boolean {
  return accompanimentCandidates(texture).some((figure) => figure === 'arpeggio8' || figure === 'arpeggio16');
}

/**
 * 曲型ファセット: この様式の曲型が取ってよい形。読むのは曲型生成器(form-generator.ts)だけで、
 * 明示の曲型(プリセット・手入力)は制限しない。
 * - groupings: 使ってよい拍の割り方(grid.ts)。省略 = 4/4(4x2)だけ。16 分格子そのものが
 *   同一性の様式(シャッフル 16 分・ブレイクビーツ・4 つ打ち)は宣言しない。×3 の格子では
 *   スウィングも連符レイヤーも無効(effectiveGroove)なので、shuffle16 を既定に持つ様式が
 *   4x2 以外を宣言すると矛盾する(tests/form-generator.test.ts が固定)。
 * - ending: 終止で閉じるときの終わり方。省略 = final。ritardando は様式の演奏慣習
 *   (弾き語り・バラード)で、編成(打楽器の有無)からは導けないので宣言で持つ。
 */
export interface FormFacet {
  groupings?: readonly BarGrouping[];
  ending?: Exclude<SongEnding, 'loop'>;
}

/** 様式が許す拍の割り方(省略は 4x2 だけ)。 */
export function allowedGroupings(form: FormFacet | undefined): readonly BarGrouping[] {
  return form?.groupings ?? ['4x2'];
}

/** 様式が終止で閉じるときの終わり方(省略は final)。 */
export function closingEndingFor(form: FormFacet | undefined): SongEnding {
  return form?.ending ?? 'final';
}

/** 装置ファセット: スタイル既定の装置方針。省略はすべてoff(素の和音・骨格のみ)。 */
export interface DeviceDefaults {
  /** テンション方針(tension.ts)。 */
  tension?: 'soft' | 'lush';
  /** ディミニューション方針(diminution.ts)。 */
  diminution?: Exclude<DiminutionPolicy, 'off'>;
  /** ハモリ(平行下3度、duet.ts)。 */
  duet?: DuetPolicy;
  /** スライド(ポルタメント)指示(glide.ts)。 */
  glide?: GlidePolicy;
  /**
   * 連符レイヤー(arrangement.ts の withTupletLayer)。bySection は区間エネルギーを
   * 分割数へ写し、数値は全区間同値。独立した分散和音声部の予算がある音源だけで効く。
   */
  tuplet?: Exclude<TupletOverlayPolicy, 'off'>;
}

/**
 * 様式の既定。UIのスタイル切替が追従する(その後の手動変更は自由)。compose 自体は常に
 * opts の値を使うので、保存済みの曲には影響しない。ジャンルはパターン単体でなく
 * 「パターン×テンポ×グルーヴ×旋律語法×進行」の結合で成立するため、様式が自分の
 * 既定を宣言し、ユーザーが4つの軸を別々に揃える必要をなくす。
 */
export interface StyleDefaults {
  /** テンポ(BPM)。 */
  bpm: number;
  /** グルーヴ。省略=straight。 */
  groove?: GrooveFeel;
  /** 旋律語法。省略=標準。 */
  melodicLanguage?: MelodicLanguage;
  /** 優先する進行(先頭から、現在の調性・尺で使える最初のものを選ぶ)。省略=進行を変えない。 */
  progressionIds?: readonly string[];
}

/**
 * 様式(StyleDef)。独立したファセットの合成で表し、各ファセットは対応する生成器だけが読む:
 * percussion→drum-voice/intro、bass→bass-voice/intro、melody→phrase-plan/melody-voice、
 * texture→arrangement/song-plan/ostinato-voice/counter-voice、devices→compose の装置解決。
 * 様式を足すときは各ファセットの「機構名」で宣言し、様式名での分岐は書かない。
 */
export interface StyleDef {
  id: StyleId;
  name: string;
  feel: string;
  defaults: StyleDefaults;
  percussion: PercussionFacet;
  bass: BassFacet;
  melody: MelodyFacet;
  texture: TextureFacet;
  devices?: DeviceDefaults;
  form?: FormFacet;
}

export const STYLES: StyleDef[] = [
  {
    id: 'eurobeat',
    name: 'ユーロビート',
    feel: '疾走・パチスロ王道',
    defaults: { bpm: 170 }, // 従来のUI既定を継承(パチスロの疾走文脈)。
    percussion: {
      kind: 'kit',
      kick: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
      snare: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
      hat: [0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0],
      sectionB: {
        kick: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 1, 0, 0, 0],
        snare: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
        hat: [1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0],
      },
    },
    bass: { pattern: 'octave8', cadence: 'chromatic' },
    melody: {
      onsetWeights: [100, 72, 38, 76, 100, 68, 42, 78],
      density: [5, 6],
      gate: 0.78,
      stepwisePercent: 72,
    },
    texture: { introRoles: ['runup'] },
  },
  {
    id: 'rock',
    name: 'ロックファンファーレ',
    feel: '熱い・獣王系',
    defaults: { bpm: 170 }, // 従来のUI既定を継承(未実測)。
    percussion: {
      kind: 'kit',
      kick: [1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0],
      snare: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
      hat: [1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0],
      sectionB: {
        kick: [1, 0, 0, 0, 0, 0, 1, 0, 1, 0, 1, 0, 0, 0, 1, 0],
        snare: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
        hat: [1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0],
      },
    },
    bass: { pattern: 'root8', cadence: 'chordTone', articulation: 'tenuto' },
    melody: {
      onsetWeights: [100, 24, 82, 28, 100, 22, 78, 34],
      density: [4, 5],
      gate: 0.9,
      stepwisePercent: 62,
      center: 77,
      articulation: 'longTenuto',
    },
    texture: {
      strategies: ['bassDrive', 'counterDrive', 'hybrid'],
      introRoles: ['fanfare'],
      counter: { maxDur: { counterline: 1.25, response: 0.75 } },
    },
    // 8 ビートの 4/4 に加え、12/8(シャッフル・バラード)はロックの常用拍節。
    form: { groupings: ['4x2', '4x3'] },
  },
  {
    id: 'kmmo',
    name: '韓国MMO風',
    feel: '寂しげ×疾走・00年代ネトゲ',
    defaults: { bpm: 100 }, // ESTi系実測BPM96-103(下のコメント)の中央値。
    // 中庸テンポの8ビート+16分ハットの推進。疾走感はBPMでなく細分密度で作る
    // (ESTi系実測: BPM96-103で音符の6割超が16分)。
    percussion: {
      kind: 'kit',
      kick: [1, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 0],
      snare: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
      hat: [1, 0, 1, 0, 1, 0, 1, 1, 1, 0, 1, 0, 1, 0, 1, 1],
      sectionB: {
        kick: [1, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1, 0, 0, 0, 0],
        snare: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
        hat: [1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0],
      },
    },
    bass: { pattern: 'root8', cadence: 'diatonicPickup' },
    melody: {
      // 表裏の重みを平滑にし、ラン(ディミニューション)が均等に流れる下地を作る。
      onsetWeights: [100, 64, 58, 70, 100, 62, 60, 74],
      density: [5, 6],
      gate: 0.7,
      // 実測の旋律語彙は+2/+3セルの順次優勢(P4/P5は彩り)。
      stepwisePercent: 80,
    },
    // 編成戦略・イントロ型は全候補のまま(宣言なし=既定)。
    texture: {},
    devices: {
      tension: 'lush',
      diminution: 'rich',
      // 様式仮説(未検証): 四千年系の3度ハモリ+スライド。測定物のコミットを経るまで
      // 「実測由来」とは呼ばない(duet.ts / glide.ts の注記を参照)。
      duet: 'on',
      glide: 'on',
    },
  },
  {
    id: 'ska',
    name: 'スカ',
    feel: '陽気・コミカル',
    defaults: { bpm: 170 }, // 従来のUI既定を継承(未実測)。
    percussion: {
      kind: 'kit',
      kick: [1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0],
      snare: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
      hat: [0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0],
      sectionB: {
        kick: [1, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 1, 0],
        snare: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
        hat: [0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1],
      },
    },
    bass: { pattern: 'rootFifth', cadence: 'diatonicPickup' },
    melody: {
      onsetWeights: [100, 82, 30, 88, 100, 84, 34, 90],
      density: [5, 6],
      gate: 0.58,
      stepwisePercent: 78,
      center: 79,
      articulation: 'offbeatStaccato',
    },
    texture: {
      strategies: ['counterDrive', 'hybrid'],
      compactStrategy: 'counterDrive',
      introRoles: ['groove'],
      // 密な応答句は裏打ち2打(5,7)で裏拍の会話にする。
      counter: { denseSteps: [5, 7] },
    },
  },
  {
    id: 'garage2step',
    name: '2ステップ',
    feel: '跳ねる16分・UKガラージ',
    // UKガラージの常用域(130-135)の中央。シャッフルした16分は様式の核なので
    // 既定グルーヴで有効にする(スナップショット検証も同じ組で行う)。
    defaults: { bpm: 132, groove: 'shuffle16' },
    percussion: {
      kind: 'kit',
      // 2小節フレーズ(32ステップ)。骨格は「4つ打ちから3拍目のキックを抜く」変則:
      // 1小節目=1拍目+3拍裏、2小節目=1拍目+3拍目直前の16分押し込み(s7)。
      // シャッフル16分グルーヴと合わせると16分位置(s7・ゴースト)だけが跳ねる。
      kick: [
        1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0,
        1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0,
      ],
      // バックビート(2・4拍=強度1)は2小節とも不変、ゴーストの位置だけが小節間で変わる。
      snare: [
        0, 0, 0, 0, 1, 0, 0, 0, 0, 0, DRUM_GHOST, 0, 1, 0, 0, 0,
        0, 0, 0, 0, 1, 0, 0, DRUM_GHOST, 0, 0, 0, 0, 1, 0, 0, DRUM_GHOST,
      ],
      // 裏打ち8分+拍4裏の16分足し。16分(s7,s15)がシャッフルの跳ねを聴かせる。
      hat: [0, 0, 1, 0, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1],
      sectionB: {
        // Bは4つ打ちへ寄せて持ち上げる(ガラージのハウス的側面)。スネアはAと同一。
        kick: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
        snare: [
          0, 0, 0, 0, 1, 0, 0, 0, 0, 0, DRUM_GHOST, 0, 1, 0, 0, 0,
          0, 0, 0, 0, 1, 0, 0, DRUM_GHOST, 0, 0, 0, 0, 1, 0, 0, DRUM_GHOST,
        ],
        hat: [0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0],
      },
    },
    // ベースはキック骨格と同置+8分裏の応答(kickSync)。低域の一体化が様式。
    bass: { pattern: 'kickSync', cadence: 'chordTone' },
    melody: {
      // 裏拍(2拍裏・4拍裏)を押すシンコペーション優位の語彙。
      onsetWeights: [100, 55, 40, 90, 100, 50, 45, 92],
      density: [4, 6],
      gate: 0.6,
      stepwisePercent: 68,
    },
    texture: {},
    // UKガラージの7th/9thボイシングをソフトテンションで近似する。
    devices: { tension: 'soft' },
  },
  {
    id: 'dnb',
    name: 'ドラムンベース',
    feel: '疾走ブレイクビーツ(BPM170前後)',
    // DnBの常用域(170-178)の代表値(スナップショット検証も同値)。
    defaults: { bpm: 174 },
    percussion: {
      kind: 'kit',
      // ツーステップ・ブレイクの骨格: キックは1拍目+3拍裏の1小節ループ。
      kick: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0],
      // 主打(2・4拍=強度1)は不変のまま、ゴーストの位置が2小節で入れ替わり
      // ブレイクビーツの転がる感じを作る(32ステップ)。
      snare: [
        0, 0, 0, 0, 1, 0, 0, DRUM_GHOST, 0, 0, 0, 0, 1, 0, 0, 0,
        0, 0, 0, 0, 1, 0, 0, 0, 0, DRUM_GHOST, 0, 0, 1, 0, 0, DRUM_GHOST,
      ],
      // 拍頭に16分ペアを置くチョップ気味の刻み。
      hat: [1, 1, 1, 0, 1, 0, 1, 0, 1, 1, 1, 0, 1, 0, 1, 0],
      sectionB: {
        // Bは2小節目にキックの追い打ちを足して前進させる。スネアはAと同一。
        kick: [
          1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0,
          1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0,
        ],
        snare: [
          0, 0, 0, 0, 1, 0, 0, DRUM_GHOST, 0, 0, 0, 0, 1, 0, 0, 0,
          0, 0, 0, 0, 1, 0, 0, 0, 0, DRUM_GHOST, 0, 0, 1, 0, 0, DRUM_GHOST,
        ],
        hat: [1, 1, 1, 0, 1, 0, 1, 1, 1, 1, 1, 0, 1, 0, 1, 1],
      },
    },
    // 倍速ドラムの下で低音は持続(sustain)。melodyの速度対比と同じ原則をベースへも適用。
    bass: { pattern: 'sustain', cadence: 'chordTone' },
    melody: {
      // 速いテンポの上に長い音価で歌うパッド/リード型(ドラムとの速度対比が様式)。
      onsetWeights: [100, 30, 55, 45, 100, 35, 60, 50],
      density: [3, 5],
      gate: 0.92,
      stepwisePercent: 60,
    },
    texture: {},
    // アトモスフェリックなカラートーン和声(リキッド系)をlushで近似する。
    devices: { tension: 'lush' },
  },
  {
    id: 'breaks',
    name: 'ブレイクス',
    feel: 'ツーステップのブレイクに七の和音と持続サブ(BPM148前後)',
    defaults: {
      // 参照音源の実測(analysis/): 148.0 BPM 一定・16 分ストレート。
      bpm: 148,
      // 和声は 2 小節に 1 和音の色彩ループ(短調で使える最初の進行。長調では進行を変えない)。
      progressionIds: ['neapolitan-drift'],
    },
    percussion: {
      kind: 'kit',
      // 実測の 1 小節ループ(128 小節中 91 小節が同一): 1 拍目と 3 拍裏のキック(DnB と同じ
      // ツーステップ・ブレイクの骨格)に、2 拍裏と 4 拍裏の弱打が付く。弱打は主打の 8 分前に
      // 置かれ、次の主打(3 拍裏のキック・次の小節頭)へ転がり込む。
      kick: [1, 0, 0, 0, 0, 0, DRUM_GHOST, 0, 0, 0, 1, 0, 0, 0, DRUM_GHOST, 0],
      // バックビート(2・4拍)だけ。ゴーストはキック側が担う。
      snare: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
      // 8 分の表が骨格(実測の打点率 91〜100%)。16 分の裏は 34〜52% で揺れるので、率の高い
      // 2 か所(3 拍頭の直後・小節末)だけを弱打で足す。
      hat: [1, 0, 1, 0, 1, 0, 1, 0, 1, DRUM_GHOST, 1, 0, 1, 0, 1, DRUM_GHOST],
      sectionB: {
        kick: [1, 0, 0, 0, 0, 0, DRUM_GHOST, 0, 0, 0, 1, 0, 0, 0, DRUM_GHOST, 0],
        // 実測では 2 周目以降の区間で 3 拍頭に打点が加わる(66%)。バックビートは不変。
        snare: [0, 0, 0, 0, 1, 0, 0, 0, DRUM_GHOST, 0, 0, 0, 1, 0, 0, 0],
        hat: [1, 0, 1, 0, 1, 0, 1, DRUM_GHOST, 1, DRUM_GHOST, 1, 0, 1, 0, 1, DRUM_GHOST],
      },
    },
    // 低音は和音ごとの持続サブ(実測: 発音 1.3 回/小節、80Hz 未満が全エネルギーの 5 割超)。
    bass: { pattern: 'sustain', cadence: 'chordTone' },
    melody: {
      // 実測の上声は長い音が 1 拍目と 3 拍目に入るだけ(発音 0.3 回/小節、間隔の中央値 2.5 拍、
      // 8 分格子への畳み込みで step 0 と 4 に 23/33)。ブレイクの細かさは打楽器に任せ、旋律は
      // 拍頭の長音でつなぐ。音程の動きは未実測で、パッドの上声らしい順次進行寄りを仮に置く。
      onsetWeights: [100, 10, 25, 15, 100, 10, 25, 20],
      density: [2, 4],
      gate: 0.96,
      stepwisePercent: 70,
    },
    texture: {},
    // 実測の和音は m9・M9・add9(七の和音に 9th)。lush のテンションで出す。
    devices: { tension: 'lush' },
  },
  {
    id: 'acoustic',
    name: 'アコースティック',
    feel: '弾き語り・ナイロン弦と息の長い歌',
    defaults: {
      // 参照音源の実測(analysis/): 拍間隔中央値534ms=112BPM、拍間隔の変動係数4.7%。
      // 揺れ自体は未実装なので中央値だけを継承する。
      bpm: 112,
      // 歌は調の第4音をほぼ使わず(六音)、和音は主音に着地しないループで周回する。
      // 様式の同一性はこの3軸の結合なので、スタイル切替で語法と進行も揃える。
      melodicLanguage: 'hexatonic',
      progressionIds: ['drifting-orbit'],
    },
    // 打楽器なし。譜を持たない(本編・イントロ・フィル・シンバルの全てが無音)。
    percussion: { kind: 'none' },
    // 低音はギターの低弦が担う持続音(実測: ベース楽器なし、小節ごとの最頻低音が
    // 2小節単位で持続)。刻まず、終止だけ全音階の経過音で次コードへ渡す。
    bass: { pattern: 'sustain', cadence: 'diatonicPickup', articulation: 'tenuto' },
    melody: {
      // 実測の歌の発音位置は拍頭・8分裏・16分位置に広く分布し、表裏の偏りが小さい。
      // 表(0,4)は生成規則で必ず残るので、裏と拍半ばを平滑に持ち上げる。
      onsetWeights: [100, 62, 70, 66, 100, 60, 72, 68],
      // 実測 1.25音/拍 ≈ 5音/小節。
      density: [4, 6],
      // 息の長い歌(音価中央値=8分、1秒超8.7%)。スタッカートにしない。
      gate: 0.88,
      // 実測: 順次(≤2半音)66%。
      stepwisePercent: 66,
      // 歌の中央値は F#4(67) だが旋律音域の下限(MELODY_LO=72)が固定なので、
      // 窓の中で最も低い中心を取る。音色側(フルート系)が1オクターブ上を自然に聴かせる。
      center: 75,
    },
    texture: {
      // 分散和音(撥弦)を伴奏役にし、対旋律・低音主導へは振らない。
      strategies: ['arpDrive'],
      // 打楽器が無いので和声層が拍を刻む。静かな区間はブロックコードの拍打ち、中位は 8 分の
      // 分散和音、頂点だけ 16 分へ加速する(全区間に同じ分散和音を敷かない)。
      accompaniment: ['chords', 'arpeggio8', 'arpeggio16'],
      // 独立アルペジオの予算が無いバックエンド(2A03)では分散和音の候補が chords へ落ち、
      // compact 戦略は低音主導になる(tests/acoustic-style.test.ts 参照)。
      compactStrategy: 'bassDrive',
      // 導入はモチーフの断片だけ(打楽器が無いのでグルーヴ提示・カウントインは成立しない)。
      introRoles: ['motif'],
    },
    // 参照音源は 12/8 の歌と 6/4 のヘミオラ、4/4 を同じ小節長で行き来する(grid.ts)。
    // 弾き語りの終止はリタルダンドで閉じる(打楽器の有無ではなく様式の演奏慣習)。
    form: { groupings: ['4x2', '4x3', '3x4'], ending: 'ritardando' },
    // 色付けは和音トークン側(add9/6/sus)で持つ。テンション装置で b7 を足すと属7の
    // 牽引力が戻り、主音不在の浮遊が壊れるので装置は宣言しない(off)。
  },
  {
    id: 'march',
    name: 'マーチ',
    feel: '行進曲・チューバと後打ちの歩み(BPM120前後)',
    defaults: {
      bpm: 120,
      progressionIds: ['march-period'],
    },
    percussion: {
      kind: 'kit',
      // 大太鼓: 1・3拍を重く、2・4拍をやや軽く踏む4歩の行進。
      kick: [1, 0, 0, 0, 0.78, 0, 0, 0, 1, 0, 0, 0, 0.78, 0, 0, 0],
      // 小太鼓(32ステップ=2小節周期): 裏拍の主打にフラム・ロールの弱打を添える。
      // 4x3(12/8=6/8×2のスーザ系マーチ)へ導出すると「ウン・ー・タ / ウン・タ・タ / タ・ー・タ」になる。
      snare: [
        0, 0, 1, 0, 0, 0, 1, DRUM_GHOST, 0, 0, 1, 0, 0, DRUM_GHOST, 1, DRUM_GHOST,
        1, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, DRUM_GHOST, 0, DRUM_GHOST, 1, 1,
      ],
      // ハイハットは使わない(kitUsesHat=false となり、境界フィルや導入も小太鼓ロールになる)。
      hat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      // 平時は2小節の頭だけに控えめな合わせシンバルを添える。
      cymbal: [
        0.72, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
      ],
      sectionB: {
        kick: [
          1, 0, 0, 0, 0.82, 0, 0, 0, 1, 0, 0, 0, 0.82, 0, 0, 0,
          1, 0, 0, 0, 0.82, 0, 0, 0, 1, 0, 0.72, 0, 1, 0, 0, 0,
        ],
        snare: [
          0, 0, 1, DRUM_GHOST, 0, DRUM_GHOST, 1, DRUM_GHOST, 0, 0, 1, 0, 0, DRUM_GHOST, 1, DRUM_GHOST,
          1, 0, 1, DRUM_GHOST, 0, 0, 1, 0, 0, DRUM_GHOST, 1, DRUM_GHOST, 0, DRUM_GHOST, 1, 1,
        ],
        hat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
        // 高揚区間(第2株・Grandioso)は強拍(1・3拍)で大太鼓と合わせシンバルが一体化する。
        cymbal: [0.85, 0, 0, 0, 0, 0, 0, 0, 0.72, 0, 0, 0, 0, 0, 0, 0],
      },
    },
    // チューバ役: 各拍頭で根音と5度を交互に踏み、フレーズ末は音階を歩いて次コードへ渡す。
    bass: { pattern: 'rootFifth', cadence: 'diatonicPickup', articulation: 'staccato' },
    melody: {
      // 拍頭(0,2,4,6)を強く保って4分対を残し、そこへ dotted 細分が付点8分+16分(タッカ)を挿す。
      onsetWeights: [100, 38, 86, 44, 100, 36, 84, 52],
      density: [4, 5],
      gate: 0.74,
      stepwisePercent: 62,
      center: 77,
    },
    texture: {
      strategies: ['counterDrive', 'bassDrive', 'hybrid'],
      compactStrategy: 'counterDrive',
      // 和声層(ホルン)が全通常区間で後打ち(・チャッ・チャッ)を刻み、ベース(ブン・)と噛み合う。
      accompaniment: ['offbeat'],
      introRoles: ['fanfare'],
      counter: { maxDur: { counterline: 1.2, response: 0.6 } },
    },
    devices: {
      // 4/4(4x2)では4分対を付点8分+16分(タッカ)へ割り、12/8(4x3=6/8系マーチ)では3連骨格へ譲る。
      diminution: 'dotted',
      // 金管・木管の平行下3度ハモリ。
      duet: 'on',
    },
    // 単純拍子マーチ(4/4=2/4×2)と複合拍子マーチ(12/8=6/8×2、スーザ系)の両方を許す。
    form: { groupings: ['4x2', '4x3'] },
  },
  {
    id: 'deepHouse',
    name: 'ディープハウス',
    feel: '暗いLP・4つ打ち・持続ループとサイドチェイン(BPM128)',
    defaults: {
      bpm: 128,
      progressionIds: ['deep-house-loop', 'house-vamp'],
    },
    percussion: {
      kind: 'kit',
      kick: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
      snare: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
      hat: [0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0],
      sectionB: {
        kick: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
        snare: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
        hat: [0, 0, 1, 0, 0, DRUM_GHOST, 1, 0, 0, 0, 1, 0, 0, DRUM_GHOST, 1, 0],
      },
    },
    bass: { pattern: 'sync16', cadence: 'chordTone', articulation: 'staccato', range: [28, 43] },
    melody: {
      onsetWeights: [65, 50, 80, 60, 65, 55, 82, 70],
      density: [4, 6],
      gate: 0.65,
      stepwisePercent: 72,
      center: 79,
      subdivision: 16,
    },
    texture: {
      flow: 'loop',
      strategies: ['arpDrive', 'hybrid'],
      compactStrategy: 'bassDrive',
      accompaniment: ['pad', 'padAndStab'],
      introRoles: ['groove'],
    },
    devices: { tension: 'lush' },
    form: { ending: 'fade' },
  },
];

/**
 * ドラムパターン配列から「小節barのステップstep」の強度を取る。
 * 長さ16は毎小節同じ、32は2小節フレーズとして折り返す(声部ごとに長さが違ってよい)。
 */
export function drumPatternStep(pattern: readonly number[], bar: number, step: number): number {
  return pattern[(bar * 16 + step) % pattern.length] ?? 0;
}

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

export const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11] as const;
export const NATURAL_MINOR_SCALE = [0, 2, 3, 5, 7, 8, 10] as const;
/** 陽旋法寄りの五音音階。強拍のコードトーンと組み合わせ、和風の節回しに使う。 */
export const YO_SCALE = [0, 2, 5, 7, 9] as const;
/**
 * 無半音五音音階(anhemitonic pentatonic)。完全五度を4回積む {0,7,2,9,4} が
 * 「半音間隔を一つも含まない最大の音集合」で、その長旋法回転が長五音、
 * 短三度始まりの回転(相対短)が短五音。文化圏固有の様式(和風の核音・間)とは
 * 独立した、機能和声の上でも使える旋律語彙として置く(ESTi系実測: 四千年の
 * 旋律pc上位5音=Dメジャーペンタで54%、隣接2/3半音セルの上行が最頻)。
 */
export const MAJOR_PENTATONIC_SCALE = [0, 2, 4, 7, 9] as const;
export const MINOR_PENTATONIC_SCALE = [0, 3, 5, 7, 10] as const;

/**
 * 主音から完全五度を count-1 回積んだ音集合(五度圏の連続 count 音)。
 * count=5 が長五音(MAJOR_PENTATONIC_SCALE と同値)、6 が長六音、7 がリディア。
 * 半音は count=6 で初めて1つ現れる(第7音と主音の間)ので、五音の無半音性を
 * ほぼ保ったまま導音だけを得る。相対短調の形は +3 半音の回転で得る
 * (MINOR_PENTATONIC_SCALE が MAJOR_PENTATONIC の回転であるのと同じ関係)。
 */
export function stackedFifthsScale(count: number): number[] {
  return Array.from({ length: count }, (_, index) => (index * 7) % 12).sort((a, b) => a - b);
}
const relativeMinorOf = (scale: readonly number[]): number[] =>
  scale.map((pc) => (pc + 3) % 12).sort((a, b) => a - b);
/**
 * 六音語法(五度圏6連続)。長調では長音階から第4音を除いた形 {0,2,4,7,9,11}、
 * 短調では自然短音階から第6音を除いた形 {0,2,3,5,7,10}(短五音+長2度)。
 * 第4音(長調)/第6音(短調)が無いので、IV系・VI系の和音上でも旋律が和音の根音を
 * 避けて 9th/13th 側に座り、主音の確定を先送りする(参照音源の歌の音集合)。
 */
export const MAJOR_HEXATONIC_SCALE: readonly number[] = stackedFifthsScale(6);
export const MINOR_HEXATONIC_SCALE: readonly number[] = relativeMinorOf(MAJOR_HEXATONIC_SCALE);

/**
 * 選べるキー(全12)。表記はNOTE_NAMESから導出し、和音チップ・音名表示
 * (chordName/noteName)と必ず同じ綴りになるようにする。キーに応じた
 * 異名同音の選択(D♭ vs C#等)は表示側の将来課題。
 */
export const KEYS: readonly { root: number; label: string }[] =
  NOTE_NAMES.map((label, root) => ({ root, label }));

/**
 * 声部のテッシトゥーラ(単一ソース)。生成(compose)と検査(diagnostics)が同じ値を
 * 参照する。主旋律 C5..E6、副旋律はその1オクターブ下。
 */
export const MELODY_LO = 72;
export const MELODY_HI = 88;
/**
 * ループ境界(本編の最初の骨格音と最後の骨格音)の許容最大半音数。完全5度まで。
 * 診断(loop)が検査し、主旋律のターンアラウンド着地(rev3以降)が設計時に守る。
 */
export const LOOP_BOUNDARY_MAX_SEMITONES = 7;
export const COUNTER_LO = 60;
export const COUNTER_HI = 76;

/** トークン + キー → 表示名（例: 'IVM7', キー C → 'FM7'） */
export function chordName(token: string, keyRoot: number): string {
  const def = CHORDS[token];
  if (!def) return token;
  return NOTE_NAMES[(def.root + keyRoot) % 12]! + (QUALITY_LABELS[def.quality] ?? def.quality);
}

/** MIDI ノート番号 → 表示名（例: 76 → 'E5'） */
export function noteName(midi: number): string {
  return `${NOTE_NAMES[midi % 12]!}${Math.floor(midi / 12) - 1}`;
}
