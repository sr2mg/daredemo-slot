import type { ComposeOptions, Piece } from '../core/music/types.js';
import { beatToSeconds, tempoMapOf } from '../core/music/tempo.js';
import { renderNesPiece, renderNesPieceAsync, NES_SAMPLE_RATE } from './nes-apu.js';
import type { PcmBgmDef } from './pcm-types.js';
import { arrangePiece } from './opll-arrange.js';
import type { SfxDef } from './opll-core.js';
import { mixCacheSuffix } from './stage.js';
import type { BgmMix } from './stage.js';
import { renderSynthBgm, renderSynthBgmSync } from './synth-arrange.js';
import type { SynthDrumProvider } from './synth-drums.js';

export type { BgmMix } from './stage.js';

export type { PcmBgmDef } from './pcm-types.js';

export type ComposedBgmDef = (SfxDef & { loopStart: number; loopEnd: number }) | PcmBgmDef;

export const isPcmBgm = (def: ComposedBgmDef): def is PcmBgmDef =>
  'kind' in def && def.kind === 'pcm';

/**
 * チップ音源の代わりに使う外部レンダラ(作曲スタジオのPCM/SoundFont等)。
 * idForはレンダリングキャッシュのキーへ混ぜるので、その曲の波形を変えるレンダラ側の
 * 要因(フォント差替え・実効音色)を必ず含める。曲別(options)に受けるのは、グローバル
 * 音色設定が「焼き込みの無い曲」にだけ効くため — 実効値で組むことで、音色を焼き込み
 * 済みの曲のキャッシュをグローバル設定の変更で無駄に割らない。
 */
export interface BgmPcmRenderer {
  idFor(options: ComposeOptions): string;
  render(piece: Piece, options: ComposeOptions, mix?: BgmMix): Promise<ComposedBgmDef>;
  /** Phase 2: synth の hybrid/sample ドラムモード用の SF2 ドラム供給口(任意)。 */
  synthDrumProvider?: SynthDrumProvider | null;
  /** SoundFont 本体が利用可能か(省略時は true)。WAV ドラムのみ読込済みのときに false を立てる。 */
  pcmReady?: boolean;
}

/**
 * 保存曲の音源指定を、既存プレイヤーが扱えるOPLL列またはPCMへ変換する単一入口。
 * soundChip='pcm'(作曲対象がPCM)の曲は、SoundFont環境が無い文脈(ゲーム本体)では
 * OPLL編曲へ品位よく劣化させる。スタジオではpcmRendererオーバーライドが優先される。
 * soundChip='synth'はSF2不要の内蔵VA/FMシンセなのでゲーム本体でもそのまま鳴る。
 */
export function arrangeComposedBgm(piece: Piece, options: ComposeOptions, mix?: BgmMix): ComposedBgmDef {
  if (options.soundChip === 'nes2a03') {
    const tempo = tempoMapOf(piece);
    return {
      kind: 'pcm',
      wave: renderNesPiece(piece, options.nes, mix),
      sampleRate: NES_SAMPLE_RATE,
      loopStart: beatToSeconds(tempo, piece.loopStartBeat),
      loopEnd: beatToSeconds(tempo, piece.beats),
    };
  }
  if (options.soundChip === 'synth') {
    return renderSynthBgmSync(piece, options.synthVoices, mix);
  }
  return arrangePiece(piece, options.styleId, options.voices, options.opllUserPatch, mix);
}

/** その曲の再生に使う外部レンダラ。曲側の音源設定がpcmのときだけPCMレンダラを使う。 */
export function bgmRendererFor(
  options: ComposeOptions,
  pcmRenderer: BgmPcmRenderer | null,
): BgmPcmRenderer | null {
  return options.soundChip === 'pcm' && pcmRenderer && pcmRenderer.pcmReady !== false ? pcmRenderer : null;
}

const synthNeedsDrumProvider = (options: ComposeOptions): boolean => (
  options.soundChip === 'synth'
  && (options.synthVoices?.drumMode === 'hybrid' || options.synthVoices?.drumMode === 'sample')
);

/**
 * BGMキャッシュのキー。曲の保存単位(ComposeOptionsのJSON)に、外部レンダラ使用時は
 * その波形を変える要因(idFor: フォント・実効音色)を連結する。生成箇所をここへ
 * 一元化する — 「同じキー ⇒ 同じ波形」の不変条件は、全キーがこの関数から出る
 * ことで保たれる(ゲーム側はレンダラ無しで呼び、従来の生JSONキーと同一になる)。
 */
export function bgmCacheKey(
  options: ComposeOptions,
  pcmRenderer: BgmPcmRenderer | null = null,
  mix?: BgmMix,
): string {
  const renderer = bgmRendererFor(options, pcmRenderer);
  let base = renderer ? `${JSON.stringify(options)}|${renderer.idFor(options)}` : JSON.stringify(options);
  if (synthNeedsDrumProvider(options)) {
    const drumId = pcmRenderer?.synthDrumProvider?.id ?? 'fallback';
    base = `${base}|drum:${drumId}`;
  }
  // 試聴用のミュートは別波形。ミュート無しは接尾辞が空なので従来キーと同一。
  return base + mixCacheSuffix(mix);
}

/**
 * 4バックエンド（OPLL / 2A03 / PCM / 内蔵シンセ）を1箇所で解決する非同期の単一入口。
 * PCMレンダラが未指定・未ロードの曲は arrangeComposedBgm の劣化経路
 * （pcm→OPLL、nes2a03→内蔵APU、synth→内蔵シンセドラム）へ落ちる。
 */
export async function renderComposedBgm(
  piece: Piece,
  options: ComposeOptions,
  pcmRenderer: BgmPcmRenderer | null = null,
  onProgress?: (ratio: number) => void,
  mix?: BgmMix,
): Promise<ComposedBgmDef> {
  const renderer = bgmRendererFor(options, pcmRenderer);
  if (renderer) return renderer.render(piece, options, mix);
  if (options.soundChip === 'synth') {
    return renderSynthBgm(piece, options.synthVoices, {
      onProgress,
      mix,
      drumProvider: pcmRenderer?.synthDrumProvider ?? null,
    });
  }
  // 2A03はサンプル合成が重い(曲丸ごと同期でレンダリングするとメインスレッドが
  // 数百ms〜秒単位止まる)ため、非同期経路ではチャンク合成を使う。
  if (options.soundChip === 'nes2a03') {
    const tempo = tempoMapOf(piece);
    return {
      kind: 'pcm',
      wave: await renderNesPieceAsync(piece, options.nes, onProgress, mix),
      sampleRate: NES_SAMPLE_RATE,
      loopStart: beatToSeconds(tempo, piece.loopStartBeat),
      loopEnd: beatToSeconds(tempo, piece.beats),
    };
  }
  return arrangeComposedBgm(piece, options, mix);
}
