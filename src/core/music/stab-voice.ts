/**
 * 和声スタブ声部: 持続パッド(chords/backing)とは独立に、シンコペーションした
 * 短いコードスタブ(Rhodes / FMエレピ等)を鳴らす。
 * arrangementSection.stabDensity === 0 または mutedLayers に 'stab' を含む区間は無音。
 */

import { barInSection, sectionIndexAt } from './form.js';
import { grooveBeat } from './groove.js';
import type { ComposeContext } from './compose-context.js';
import type { NoteEvent } from './types.js';

type StabBarSteps = readonly number[];
type StabPattern = readonly [StabBarSteps, StabBarSteps];

const STAB_16_LIGHT: readonly StabPattern[] = [
  [[0, 6, 14], [3, 10]],
  [[0, 10], [6, 14]],
  [[3, 6, 14], [0, 10]],
  [[0, 6], [3, 10, 14]],
];

const STAB_16_DENSE: readonly StabPattern[] = [
  [[0, 3, 6, 10, 14], [0, 6, 10, 14]],
  [[0, 6, 9, 14], [3, 6, 10, 14]],
  [[0, 3, 6, 14], [0, 6, 10, 12, 14]],
  [[0, 6, 10, 14], [3, 6, 9, 14]],
];

const STAB_12_LIGHT: readonly StabPattern[] = [
  [[0, 4, 10], [2, 8]],
  [[0, 8], [4, 10]],
  [[2, 4, 10], [0, 8]],
  [[0, 4], [2, 8, 10]],
];

const STAB_12_DENSE: readonly StabPattern[] = [
  [[0, 2, 4, 8, 10], [0, 4, 8, 10]],
  [[0, 4, 7, 10], [2, 4, 8, 10]],
  [[0, 2, 4, 10], [0, 4, 8, 9, 10]],
  [[0, 4, 8, 10], [2, 4, 7, 10]],
];

export function generateStab(ctx: ComposeContext): NoteEvent[] {
  const { opts, form, bars, grooveFeel, arrangementPlan, gridAt, chordAt } = ctx;
  const stab: NoteEvent[] = [];

  for (let bar = 0; bar < bars; bar++) {
    const sectionIdx = sectionIndexAt(form, bar);
    const sectionPlan = arrangementPlan.sections[sectionIdx]!;
    if (sectionPlan.stabDensity === 0 || sectionPlan.mutedLayers.includes('stab')) continue;

    const grid = gridAt(bar);
    const fineSteps = grid.sixteenthSteps;
    const stepBeats = 4 / fineSteps;
    const patterns = fineSteps === 12
      ? (sectionPlan.stabDensity === 2 ? STAB_12_DENSE : STAB_12_LIGHT)
      : (sectionPlan.stabDensity === 2 ? STAB_16_DENSE : STAB_16_LIGHT);
    const patternIndex = ((Math.imul((opts.seed ^ 0x5354_4142) >>> 0, 0x9e37_79b1) >>> 0) + sectionIdx) % patterns.length;
    const pair = patterns[patternIndex]!;
    const hits = pair[barInSection(form, bar) % 2]!;

    for (let i = 0; i < hits.length; i++) {
      const step = hits[i]!;
      const logicalBeat = bar * 4 + step * stepBeats;
      const beat = grooveBeat(logicalBeat, grooveFeel);
      const chord = chordAt(logicalBeat);
      const nextStep = i + 1 < hits.length ? hits[i + 1]! : fineSteps;
      const nextBoundary = grooveBeat(bar * 4 + nextStep * stepBeats, grooveFeel);
      const chordEnd = chord.beat + chord.dur;
      const maxDur = Math.max(0.12, Math.min(nextBoundary, chordEnd) - beat);
      const dur = Math.min(0.42, Math.max(0.14, maxDur * 0.72));
      const isStrong = step === 0 || step === Math.floor(fineSteps / 2);
      const isSyncopation = step % Math.max(1, Math.floor(fineSteps / 4)) !== 0;
      const velocity = Math.min(
        0.92,
        (sectionPlan.stabDensity === 2 ? 0.68 : 0.58)
          + (isStrong ? 0.08 : isSyncopation ? 0.04 : -0.04),
      );
      // 密集しすぎないよう最大4声まで(上声を優先してコードの色彩を残す)。
      const midis = chord.midis.length > 4 ? chord.midis.slice(chord.midis.length - 4) : chord.midis;
      for (const midi of midis) {
        stab.push({
          beat,
          dur,
          midi,
          velocity,
          articulation: 'staccato',
          role: 'structural',
        });
      }
    }
  }

  return stab;
}
