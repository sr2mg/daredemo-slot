import { describe, expect, it, vi } from 'vitest';
import {
  applyBandSplitSidechain,
  buildSidechainGain,
  cleanStereoReverb,
  lookaheadLimiter,
  monoBelow,
  svfFilterMono,
  tapePingPongDelay,
} from '../src/audio/effects.js';
import { bgmCacheKey, bgmRendererFor, isPcmBgm, renderComposedBgm } from '../src/audio/render.js';
import type { BgmPcmRenderer } from '../src/audio/render.js';
import type { Sf2Font } from '../src/audio/sf2.js';
import { STAGE_ROLES } from '../src/audio/stage.js';
import { STYLE_TIMBRES } from '../src/audio/style-timbre.js';
import { arrangeSynthParts, renderSynthBgm, renderSynthBgmSync } from '../src/audio/synth-arrange.js';
import { renderSynthDrums, renderSynthDrumStem } from '../src/audio/synth-drums.js';
import type { SynthDrumProvider } from '../src/audio/synth-drums.js';
import { createSf2DrumProvider } from '../src/audio/synth-sf2-drums.js';
import { createWavDrumProvider, inferWavDrumSlot, parseWav } from '../src/audio/synth-wav-drums.js';
import { renderSynthStems } from '../src/audio/va-synth.js';
import { compose } from '../src/core/music/compose.js';
import { normalizeComposeOptions } from '../src/core/music/options.js';
import { STYLES } from '../src/core/music/theory.js';
import { SYNTH_DRUM_KIT_IDS, SYNTH_PATCH_IDS } from '../src/core/music/types.js';
import type { ComposeOptions, DrumEvent } from '../src/core/music/types.js';
import { formFromOptions, optionsOfForm } from '../src/ui/composer-form.js';

const rms = (wave: Float32Array): number => {
  if (wave.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < wave.length; i++) sum += wave[i]! * wave[i]!;
  return Math.sqrt(sum / wave.length);
};

const peak = (wave: Float32Array): number => {
  let max = 0;
  for (let i = 0; i < wave.length; i++) {
    const a = Math.abs(wave[i]!);
    if (a > max) max = a;
  }
  return max;
};

const allFinite = (wave: Float32Array): boolean => {
  for (let i = 0; i < wave.length; i++) if (!Number.isFinite(wave[i])) return false;
  return true;
};

const sineWave = (sr: number, len: number, hz: number, amp = 0.8): Float32Array => {
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) out[i] = amp * Math.sin((2 * Math.PI * hz * i) / sr);
  return out;
};

describe('モダン DSP プリミティブ', () => {
  const sr = 16000;

  it('svfFilterMono: LP/HP/BP/Notch が期待する帯域を通過・減衰させる', () => {
    const low = sineWave(sr, 2000, 150);
    const high = sineWave(sr, 2000, 5000);
    const mix = new Float32Array(2000);
    for (let i = 0; i < 2000; i++) mix[i] = low[i]! + high[i]!;

    const lp = mix.slice();
    svfFilterMono(lp, sr, 'lp', 600, 0.707);
    expect(rms(lp.subarray(400))).toBeGreaterThan(0.45);
    expect(rms(lp.subarray(400))).toBeLessThan(rms(mix.subarray(400)) * 0.8);

    const hp = high.slice();
    svfFilterMono(hp, sr, 'hp', 2000, 0.707);
    const hpLow = low.slice();
    svfFilterMono(hpLow, sr, 'hp', 2000, 0.707);
    expect(rms(hp.subarray(400))).toBeGreaterThan(rms(hpLow.subarray(400)) * 10);

    const bpPass = sineWave(sr, 2000, 1000);
    const bpStop = sineWave(sr, 2000, 120);
    svfFilterMono(bpPass, sr, 'bp', 1000, 2.5);
    svfFilterMono(bpStop, sr, 'bp', 1000, 2.5);
    expect(rms(bpPass.subarray(400))).toBeGreaterThan(rms(bpStop.subarray(400)) * 5);

    const notch = sineWave(sr, 2000, 1000);
    svfFilterMono(notch, sr, 'notch', 1000, 2.5);
    expect(rms(notch.subarray(400))).toBeLessThan(0.15);
  });

  it('monoBelow: 低域（60Hz）をモノラル化し、高域（2000Hz）の左右差は維持する', () => {
    const lowL = sineWave(sr, 4000, 60, 0.8);
    const lowR = new Float32Array(4000); // 60Hz を片chのみ
    monoBelow(lowL, lowR, sr, 120);
    let lowDiff = 0;
    for (let i = 1000; i < 4000; i++) lowDiff += Math.abs(lowL[i]! - lowR[i]!);
    expect(lowDiff / 3000).toBeLessThan(0.12);

    const hiL = sineWave(sr, 4000, 2000, 0.8);
    const hiR = new Float32Array(4000);
    monoBelow(hiL, hiR, sr, 120);
    expect(rms(hiL.subarray(1000)) - rms(hiR.subarray(1000))).toBeGreaterThan(0.45);
  });

  it('cleanStereoReverb: 低域（60Hz）をカットし、中高域の残響尾を生成する', () => {
    const low = sineWave(sr, sr, 60, 0.8);
    const mid = sineWave(sr, sr / 4, 1500, 0.8);
    const midPadded = new Float32Array(sr);
    midPadded.set(mid, 0);

    const revLow = cleanStereoReverb(low, low, sr, 1.5, { preDelayMs: 10, lowCutHz: 300 });
    const revMid = cleanStereoReverb(midPadded, midPadded, sr, 1.5, { preDelayMs: 10, lowCutHz: 300 });
    expect(allFinite(revLow.left)).toBe(true);
    expect(rms(revMid.left.subarray(sr / 2))).toBeGreaterThan(0.01);
    expect(rms(revLow.left.subarray(sr / 4))).toBeLessThan(rms(revMid.left.subarray(sr / 8, sr / 2)) * 0.25);
  });

  it('lookaheadLimiter: 大信号でも ceiling 以下に収まり NaN が出ない', () => {
    const l = sineWave(sr, 4000, 220, 2.5);
    const r = sineWave(sr, 4000, 330, 1.8);
    l[500] = Number.NaN;
    lookaheadLimiter(l, r, sr, { ceiling: 0.94, lookaheadMs: 4, releaseMs: 60, inputGainDb: 3 });
    expect(allFinite(l)).toBe(true);
    expect(allFinite(r)).toBe(true);
    expect(peak(l)).toBeLessThanOrEqual(0.9401);
    expect(peak(r)).toBeLessThanOrEqual(0.9401);
  });

  it('buildSidechainGain: トリガー直後に沈み、リリース後に戻る', () => {
    const sc = buildSidechainGain([0.1], sr, sr, 2.5, 75, 0.72);
    const dipped = sc[Math.round(0.103 * sr)]!;
    const recovered = sc[Math.round(0.45 * sr)]!;
    expect(dipped).toBeLessThan(0.4);
    expect(recovered).toBeGreaterThan(0.95);
  });

  it('tapePingPongDelay: 左右交互の遅延尾を生成し、低域（80Hz）を抑える', () => {
    const imp = new Float32Array(sr);
    imp[0] = 1;
    const d = tapePingPongDelay(imp, sr, 0.1, { feedback: 0.45, lowCutHz: 350, highCutHz: 3200 });
    expect(allFinite(d.left)).toBe(true);
    expect(allFinite(d.right)).toBe(true);
    expect(peak(d.left.subarray(Math.round(0.095 * sr), Math.round(0.11 * sr)))).toBeGreaterThan(0.5);
    expect(peak(d.right.subarray(Math.round(0.19 * sr), Math.round(0.22 * sr)))).toBeGreaterThan(0.08);

    const low = sineWave(sr, sr, 80, 0.8);
    const hi = sineWave(sr, sr, 1200, 0.8);
    const dl = tapePingPongDelay(low, sr, 0.05, { feedback: 0.6, lowCutHz: 350, highCutHz: 3200 });
    const dh = tapePingPongDelay(hi, sr, 0.05, { feedback: 0.6, lowCutHz: 350, highCutHz: 3200 });
    // フィードバック蓄積後の後半で 80Hz は 1200Hz より大幅に抑えられる。
    expect(rms(dl.right.subarray(sr / 2))).toBeLessThan(rms(dh.right.subarray(sr / 2)) * 0.4);
  });

  it('applyBandSplitSidechain: 低域（60Hz）が深く沈み、高域（1200Hz）の沈みは浅い', () => {
    const sc = buildSidechainGain([0.1], sr, sr, 2.0, 90, 1.0);
    const lowL = sineWave(sr, 4000, 60, 0.8);
    const lowR = lowL.slice();
    const hiL = sineWave(sr, 4000, 1200, 0.8);
    const hiR = hiL.slice();
    applyBandSplitSidechain(lowL, lowR, sr, sc, { splitHz: 145, lowDepth: 0.85, highDepth: 0.22 });
    applyBandSplitSidechain(hiL, hiR, sr, sc, { splitHz: 145, lowDepth: 0.85, highDepth: 0.22 });
    const wStart = Math.round(0.102 * sr);
    const wEnd = Math.round(0.12 * sr);
    expect(rms(lowL.subarray(wStart, wEnd))).toBeLessThan(rms(hiL.subarray(wStart, wEnd)) * 0.55);
  });
});

describe('内蔵 VA/FM シンセエンジン', () => {
  const sr = 22050;

  it('全 18 パッチが有限値かつ非無音で合成される', () => {
    for (const patch of SYNTH_PATCH_IDS) {
      const midi = patch.toLowerCase().includes('bass') || patch === 'liquidReese' || patch === 'pureSub' ? 40 : 64;
      const { main } = renderSynthStems(
        [{ patch, midi, velocity: 100, startSec: 0, durSec: 0.35, gain: 1 }],
        sr,
        0.55,
      );
      expect(allFinite(main.left), patch).toBe(true);
      expect(allFinite(main.right), patch).toBe(true);
      expect(rms(main.left), patch).toBeGreaterThan(0.005);
    }
  });

  it('liquidReese はステレオ広がり（L !== R）と低域サブ成分を持つ', () => {
    const { main } = renderSynthStems(
      [{ patch: 'liquidReese', midi: 41, velocity: 112, startSec: 0, durSec: 0.5, gain: 1 }],
      sr,
      0.65,
      { spb: 60 / 174 },
    );
    let diff = 0;
    for (let i = 500; i < 8000; i++) diff += Math.abs(main.left[i]! - main.right[i]!);
    expect(diff / 7500).toBeGreaterThan(0.002);
    const mono = new Float32Array(main.left.length);
    for (let i = 0; i < mono.length; i++) mono[i] = 0.5 * (main.left[i]! + main.right[i]!);
    svfFilterMono(mono, sr, 'lp', 100, 0.707);
    expect(rms(mono.subarray(500, 8000))).toBeGreaterThan(0.05);
  });

  it('vocalAir（ボーカルモーフィング）と連続 energyAtSample が有限値・非無音で合成される', () => {
    const { main } = renderSynthStems(
      [{ patch: 'vocalAir', midi: 69, velocity: 100, startSec: 0, durSec: 1.0, gain: 1 }],
      sr,
      1.3,
      { energyAtSample: (i) => 1 + (4 * i) / (sr * 1.3) },
    );
    expect(allFinite(main.left)).toBe(true);
    expect(allFinite(main.right)).toBe(true);
    expect(rms(main.left)).toBeGreaterThan(0.02);
  });
});

describe('Phase 1: 内蔵ドラムと全スタイル統合', () => {
  const sampleDrums: DrumEvent[] = [
    { beat: 0, inst: 'kick' },
    { beat: 0.5, inst: 'hat' },
    { beat: 1, inst: 'snare', velocity: 1 },
    { beat: 1.75, inst: 'snare', velocity: 0.3 },
    { beat: 2, inst: 'hat', open: true },
    { beat: 2.5, inst: 'hat' },
    { beat: 3, inst: 'tom' },
    { beat: 3.5, inst: 'cymbal' },
  ];

  it('全 4 キットが有限値・非無音で合成される', () => {
    for (const kit of SYNTH_DRUM_KIT_IDS) {
      const wave = renderSynthDrums(sampleDrums, (b) => b * 0.35, 22050, 2.0, kit, {
        riserBeats: [{ startBeat: 1.5, endBeat: 3.5 }],
      });
      expect(allFinite(wave.left), kit).toBe(true);
      expect(allFinite(wave.right), kit).toBe(true);
      expect(rms(wave.left), kit).toBeGreaterThan(0.01);
    }
  });

  it('全 10 スタイルが synth 定義を持ち arrangeSynthParts できる', () => {
    for (const style of STYLES) {
      expect(STYLE_TIMBRES[style.id].synth, style.id).toBeDefined();
      const piece = compose({
        progressionId: 'royal-pop',
        styleId: style.id,
        keyRoot: 0,
        bpm: style.defaults.bpm,
        form: 'loop4',
        seed: 7,
        soundChip: 'synth',
      });
      const parts = arrangeSynthParts(piece);
      expect(parts.lead.length, style.id).toBeGreaterThan(0);
    }
  });

  it('dnb（Liquid）の renderComposedBgm が決定論ステレオ出力・適切音量・ループ整合を返す', async () => {
    const opts: ComposeOptions = {
      progressionId: 'royal-pop',
      styleId: 'dnb',
      keyRoot: 5,
      bpm: 174,
      form: 'loop4',
      seed: 42,
      soundChip: 'synth',
    };
    const piece = compose(opts);
    const a = await renderComposedBgm(piece, opts);
    const b = renderSynthBgmSync(piece, opts.synthVoices);
    expect(isPcmBgm(a)).toBe(true);
    if (!isPcmBgm(a) || !isPcmBgm(b)) return;
    expect(a.waveRight).toBeDefined();
    expect(a.waveRight!.length).toBe(a.wave.length);
    expect(allFinite(a.wave)).toBe(true);
    expect(allFinite(a.waveRight!)).toBe(true);
    expect(peak(a.wave)).toBeLessThanOrEqual(0.96);
    expect(rms(a.wave)).toBeGreaterThan(0.05);
    expect(a.loopStart).toBe(0);
    expect(a.loopEnd).toBeCloseTo((16 * 60) / 174, 3);
    // 決定論性（sync/async 経路の完全一致）
    expect(a.wave).toEqual(b.wave);
    expect(a.waveRight).toEqual(b.waveRight);
  }, 15_000);

  it('全役割ミュートで完全無音になる', () => {
    const opts: ComposeOptions = {
      progressionId: 'royal-pop',
      styleId: 'dnb',
      keyRoot: 5,
      bpm: 174,
      form: 'loop4',
      seed: 42,
      soundChip: 'synth',
    };
    const piece = compose(opts);
    const muted = renderSynthBgmSync(piece, opts.synthVoices, { muted: [...STAGE_ROLES] });
    expect(peak(muted.wave)).toBeLessThan(1e-6);
    expect(peak(muted.waveRight!)).toBeLessThan(1e-6);
  });
});

describe('Phase 2: ドラムモード・キャッシュキー・保存往復・SF2 アダプタ', () => {
  const baseOpts: ComposeOptions = {
    progressionId: 'royal-pop',
    styleId: 'dnb',
    keyRoot: 0,
    bpm: 174,
    form: 'loop4',
    seed: 12,
    soundChip: 'synth',
  };

  it('モック provider は synth で呼ばれず、hybrid は非キック、sample は全打点で呼ばれる', async () => {
    const events: DrumEvent[] = [
      { beat: 0, inst: 'kick' },
      { beat: 0.5, inst: 'hat' },
      { beat: 1, inst: 'snare' },
    ];
    const renderSpy = vi.fn(async (_evs: readonly DrumEvent[], _toSec: (b: number) => number, sr: number, totalSec: number) => {
      const len = Math.ceil(sr * totalSec);
      const wave = sineWave(sr, len, 1500, 0.3);
      return { left: wave, right: wave.slice() };
    });
    const provider: SynthDrumProvider = { id: 'mock-kit', render: renderSpy };

    const synthOnly = await renderSynthDrumStem(events, (b) => b * 0.35, 16000, 1.0, {
      kitId: 'liquid', mode: 'synth', provider,
    });
    expect(synthOnly.usedFallback).toBe(false);
    expect(renderSpy).not.toHaveBeenCalled();

    const hybrid = await renderSynthDrumStem(events, (b) => b * 0.35, 16000, 1.0, {
      kitId: 'liquid', mode: 'hybrid', provider,
    });
    expect(hybrid.usedFallback).toBe(false);
    expect(renderSpy).toHaveBeenCalledTimes(1);
    expect(renderSpy.mock.calls[0]![0].every((e) => e.inst !== 'kick')).toBe(true);
    expect(rms(hybrid.wave.left)).toBeGreaterThan(0.05);

    const sample = await renderSynthDrumStem(events, (b) => b * 0.35, 16000, 1.0, {
      kitId: 'liquid', mode: 'sample', provider,
    });
    expect(sample.usedFallback).toBe(false);
    expect(renderSpy).toHaveBeenCalledTimes(2);
    expect(renderSpy.mock.calls[1]![0].length).toBe(events.length);
  });

  it('provider 不在時は hybrid / sample とも内蔵ドラムへフォールバックし transient: true を立てる', async () => {
    const piece = compose(baseOpts);
    const hybrid = await renderSynthBgm(piece, { drumMode: 'hybrid' }, { drumProvider: null });
    const sample = await renderSynthBgm(piece, { drumMode: 'sample' }, { drumProvider: null });
    expect(hybrid.transient).toBe(true);
    expect(sample.transient).toBe(true);
    expect(rms(hybrid.wave)).toBeGreaterThan(0.05);
  });

  it('bgmCacheKey は drumMode と provider.id を区別し、既存バックエンドのキーを変えない', () => {
    const opllOpts: ComposeOptions = { ...baseOpts, soundChip: 'opll' };
    const nesOpts: ComposeOptions = { ...baseOpts, soundChip: 'nes2a03' };
    expect(bgmCacheKey(opllOpts)).toBe(JSON.stringify(opllOpts));
    expect(bgmCacheKey(nesOpts)).toBe(JSON.stringify(nesOpts));

    const hybridOpts: ComposeOptions = { ...baseOpts, synthVoices: { drumMode: 'hybrid' } };
    const makeRenderer = (drumId: string): BgmPcmRenderer => ({
      idFor: () => 'unused',
      render: async () => { throw new Error('unused'); },
      synthDrumProvider: { id: drumId, render: async () => ({ left: new Float32Array(0), right: new Float32Array(0) }) },
    });
    expect(bgmCacheKey(hybridOpts, null)).toContain('|drum:fallback');
    expect(bgmCacheKey(hybridOpts, makeRenderer('kit-a'))).toContain('|drum:kit-a');
    expect(bgmCacheKey(hybridOpts, makeRenderer('kit-a'))).not.toBe(
      bgmCacheKey(hybridOpts, makeRenderer('kit-b')),
    );
    expect(bgmCacheKey(baseOpts, makeRenderer('kit-a'))).toBe(JSON.stringify(baseOpts));
  });

  it('pcmReady: false のレンダラは soundChip: pcm を OPLL 劣化へ通し、synth hybrid の drumProvider は使う', async () => {
    const drumSpy = vi.fn(async (_evs: readonly DrumEvent[], _toSec: (b: number) => number, sr: number, totalSec: number) => {
      const len = Math.ceil(sr * totalSec);
      const w = sineWave(sr, len, 1200, 0.25);
      return { left: w, right: w.slice() };
    });
    const wavOnlyRenderer: BgmPcmRenderer = {
      idFor: () => 'wav-only-no-sf2',
      render: async () => { throw new Error('pcm で呼ばれてはいけない'); },
      pcmReady: false,
      synthDrumProvider: { id: 'wav-only-kit', render: drumSpy },
    };

    const pcmOpts: ComposeOptions = { ...baseOpts, soundChip: 'pcm' };
    expect(bgmRendererFor(pcmOpts, wavOnlyRenderer)).toBeNull();
    const pcmResult = await renderComposedBgm(compose(pcmOpts), pcmOpts, wavOnlyRenderer);
    expect(isPcmBgm(pcmResult)).toBe(false); // OPLL 編曲へ安全にフォールバック

    const hybridOpts: ComposeOptions = { ...baseOpts, synthVoices: { drumMode: 'hybrid' } };
    const hybridResult = await renderComposedBgm(compose(hybridOpts), hybridOpts, wavOnlyRenderer);
    expect(isPcmBgm(hybridResult)).toBe(true);
    if (isPcmBgm(hybridResult)) expect(hybridResult.transient).toBeUndefined();
    expect(drumSpy).toHaveBeenCalledTimes(1);
  }, 15_000);

  it('normalizeComposeOptions / formFromOptions / optionsOfForm が synthVoices を往復保持する', () => {
    const saved: ComposeOptions = {
      ...baseOpts,
      synthVoices: { lead: 'supersawLead', bass: 'liquidReese', drumKit: 'liquid', drumMode: 'hybrid' },
    };
    const form = formFromOptions(saved);
    const roundtrip = optionsOfForm(form);
    expect(roundtrip.soundChip).toBe('synth');
    expect(roundtrip.synthVoices).toEqual(saved.synthVoices);

    const stripped = normalizeComposeOptions({
      ...form,
      progressionId: saved.progressionId,
      synthVoices: { drumMode: 'synth' },
    });
    expect(stripped).not.toHaveProperty('synthVoices');
  });

  it('createSf2DrumProvider は Sf2Font から hybrid 用のステレオトップを生成できる', async () => {
    const pcm = new Int16Array(4000);
    for (let i = 0; i < pcm.length; i++) {
      pcm[i] = Math.round(16000 * Math.exp(-i / 600) * Math.sin((2 * Math.PI * 1800 * i) / 22050));
    }
    const font: Sf2Font = {
      sampleData: pcm,
      presets: [{
        name: 'SyntheticKit',
        bank: 128,
        program: 16,
        zones: [{
          keyLo: 0,
          keyHi: 127,
          velLo: 0,
          velHi: 127,
          sample: {
            name: 'snare',
            start: 0,
            end: pcm.length,
            loopStart: 0,
            loopEnd: 0,
            rate: 22050,
            originalKey: 38,
            correction: 0,
            type: 1,
          },
          rootKey: 38,
          cents: 0,
          scaleTuning: 0,
          sampleModes: 0,
          attenuationCb: 0,
          exclusiveClass: 0,
          delaySec: 0.001,
          attackSec: 0.001,
          holdSec: 0.001,
          decaySec: 0.25,
          sustainLevel: 0,
          releaseSec: 0.05,
        }],
      }],
    };
    const provider = createSf2DrumProvider('synthetic-sf2', async () => font);
    const res = await renderSynthDrumStem(
      [{ beat: 0, inst: 'kick' }, { beat: 0.5, inst: 'hat' }, { beat: 1, inst: 'snare' }],
      (b) => b * 0.35,
      22050,
      1.0,
      { kitId: 'liquid', mode: 'hybrid', sampleKitHint: 16, provider },
    );
    expect(res.usedFallback).toBe(false);
    expect(allFinite(res.wave.left)).toBe(true);
    expect(rms(res.wave.left)).toBeGreaterThan(0.05);
  });

  it('WAV ワンショット: parseWav / inferWavDrumSlot / createWavDrumProvider が hybrid で動作する', async () => {
    expect(inferWavDrumSlot('liquid_kick_01.wav')).toBe('kick');
    expect(inferWavDrumSlot('ghost_rim.wav')).toBe('ghost');
    expect(inferWavDrumSlot('tight_snare.wav')).toBe('snare');
    expect(inferWavDrumSlot('open_hh.wav')).toBe('hatOpen');
    expect(inferWavDrumSlot('shaker_16.wav')).toBe('hat');
    expect(inferWavDrumSlot('crash_cym.wav')).toBe('cymbal');

    // 最小の 16bit PCM mono WAV を構築（22050Hz, 2000サンプル）
    const sr = 22050;
    const frames = 2000;
    const buf = new ArrayBuffer(44 + frames * 2);
    const view = new DataView(buf);
    const writeStr = (at: number, s: string) => {
      for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i));
    };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + frames * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // mono
    view.setUint32(24, sr, true);
    view.setUint32(28, sr * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, frames * 2, true);
    for (let i = 0; i < frames; i++) {
      view.setInt16(44 + i * 2, Math.round(14000 * Math.exp(-i / 400) * Math.sin((2 * Math.PI * 2400 * i) / sr)), true);
    }

    const parsed = parseWav(buf);
    expect(parsed.sampleRate).toBe(sr);
    expect(parsed.left.length).toBe(frames);
    const provider = createWavDrumProvider('wav-test', { hat: parsed, snare: parsed });
    const res = await renderSynthDrumStem(
      [{ beat: 0, inst: 'kick' }, { beat: 0.5, inst: 'hat' }, { beat: 1, inst: 'snare' }],
      (b) => b * 0.35,
      sr,
      1.0,
      { kitId: 'liquid', mode: 'hybrid', provider },
    );
    expect(res.usedFallback).toBe(false);
    expect(allFinite(res.wave.left)).toBe(true);
    expect(rms(res.wave.left)).toBeGreaterThan(0.05);
  });

  it('dnb の引き算（phraseBreathing）と和音ストラム・Pre-drop 抜きが arrangeSynthParts に効く', () => {
    const piece = compose({
      progressionId: 'deep-house-loop',
      styleId: 'dnb',
      tonality: 'minor',
      keyRoot: 5,
      bpm: 174,
      form: 'loop16',
      intro: true,
      seed: 103,
      soundChip: 'synth',
    });
    const parts = arrangeSynthParts(piece);
    // phraseBreathing で主旋律は元ノート数より絞られる。
    expect(parts.lead.length).toBeLessThan(piece.melody.length);
    expect(parts.lead.length).toBeGreaterThan(piece.melody.length * 0.45);
    // 和音ストラミングにより同一和音内の開始時刻がずれる。
    const firstChordStarts = parts.backing.slice(0, 3).map((n) => n.startSec);
    expect(new Set(firstChordStarts).size).toBeGreaterThan(1);
  });
});
