import { describe, expect, it } from 'vitest';
import { availableBets, hasMultipleBets, linesFor } from '../src/core/bet-modes.js';
import { checkCompliance } from '../src/core/compliance.js';
import { describeMachine } from '../src/core/describe.js';
import { initialState, playGame } from '../src/core/game.js';
import type { Strategy } from '../src/core/game.js';
import { winningLines, winsAt } from '../src/core/judge.js';
import { Xoshiro128 } from '../src/core/rng.js';
import type { Rng, RngState } from '../src/core/rng.js';
import { playPerfect, simulate } from '../src/core/sim.js';
import type { EngineState, MachineDef } from '../src/core/types.js';
import { checkLayout, validateMachine } from '../src/core/validate.js';
import { parrondoMachine } from '../src/machines/parrondo.js';
import { cross5 } from '../src/machines/sample-a.js';
import { decodeMachine, encodeMachine } from '../src/ui/share.js';

class SeqRng implements Rng {
  private i = 0;
  constructor(
    private readonly values: readonly number[],
    private readonly fallback = 65535,
  ) {}
  draw16(): number {
    return this.values[this.i++] ?? this.fallback;
  }
  nextUint32(): number {
    return this.draw16() << 16;
  }
  nextInt(): number {
    return 0;
  }
  getState(): RngState {
    return { s0: 0, s1: 0, s2: 0, s3: 0 };
  }
}

const perfect: Strategy = (session) => playPerfect(session);
const FAST = { 400: 5, 6000: 2, 17500: 2 };

function findDiagonalOnlyBellStops(machine: MachineDef): number[] {
  const n = machine.frames;
  for (let a = 0; a < n; a++) {
    for (let b = 0; b < n; b++) {
      for (let c = 0; c < n; c++) {
        const stops = [a, b, c];
        const lines3 = winningLines(machine, stops, 3);
        const wins3 = winsAt(machine, stops, 3);
        if (wins3.includes('bell') && lines3.length > 0 && lines3.every((i) => i === 3 || i === 4)) {
          return stops;
        }
      }
    }
  }
  throw new Error('diagonal-only bell stop not found');
}

describe('パロンド機（クロス規定数）の基本挙動', () => {
  it('規定数一覧と判定ヘルパーが機能する', () => {
    expect(availableBets(parrondoMachine)).toEqual([1, 3]);
    expect(hasMultipleBets(parrondoMachine)).toBe(true);
  });

  it('規定数ごとに抽選テーブルと小役払い出しが切り替わる（bell: 1枚 vs 15枚）', () => {
    // bell は 1枚・3枚ともに [9000, 16900) にあるため 10000 で必ず成立
    const state0: EngineState = initialState(parrondoMachine, 1);
    const bet1 = playGame(parrondoMachine, state0, perfect, new SeqRng([10000]), undefined, 1);
    expect(bet1.event.bet).toBe(1);
    expect(bet1.event.betMode).toBe(1);
    expect(bet1.event.wins).toContain('bell');
    expect(bet1.event.payout).toBe(1);

    const bet3 = playGame(parrondoMachine, state0, perfect, new SeqRng([10000]), undefined, 3);
    expect(bet3.event.bet).toBe(3);
    expect(bet3.event.betMode).toBe(3);
    expect(bet3.event.wins).toContain('bell');
    expect(bet3.event.payout).toBe(15);
  });

  it('1枚掛けで rt_in 入賞 → RT突入 → 次ゲーム3枚掛けに切り替えても RT 状態が維持される', () => {
    // 1枚掛けでは 26000 が rt_in 域 [25500, 32054)
    // RT中の3枚掛けでは 41000 が bell 域 [40000, 47900)（通常3枚掛けならハズレ）
    const rng = new SeqRng([26000, 41000]);
    let state = initialState(parrondoMachine, 1);

    const g1 = playGame(parrondoMachine, state, perfect, rng, undefined, 1);
    expect(g1.event.bet).toBe(1);
    expect(g1.event.wins).toContain('rt_in');
    expect(g1.event.rtEntered).toBe('parrondo_rt');
    expect(g1.state.rt).toBe('parrondo_rt');
    state = g1.state;

    const g2 = playGame(parrondoMachine, state, perfect, rng, undefined, 3);
    expect(g2.event.bet).toBe(3);
    expect(g2.event.betMode).toBe(3);
    expect(g2.state.rt).toBe('parrondo_rt');
    expect(g2.event.wins).toContain('bell');
    expect(g2.event.payout).toBe(15);
  });

  it('1枚掛けでリプレイ入賞後、次ゲームで 3枚掛けを渡しても再遊技として 1枚掛けを維持する', () => {
    // 1G目: 1枚掛けでリプレイ (0)
    // 2G目: chosenBet=3 を渡しても bet=0, betMode=1 で 1枚掛けテーブルのまま抽選 (10000 -> bell 1枚)
    const rng = new SeqRng([0, 10000]);
    const g1 = playGame(parrondoMachine, initialState(parrondoMachine, 1), perfect, rng, undefined, 1);
    expect(g1.event.replayWon).toBe(true);
    expect(g1.state.pendingRebet).toBe(true);
    expect(g1.state.lastBet).toBe(1);

    const g2 = playGame(parrondoMachine, g1.state, perfect, rng, undefined, 3);
    expect(g2.event.bet).toBe(0);
    expect(g2.event.betMode).toBe(1);
    expect(g2.event.wins).toContain('bell');
    expect(g2.event.payout).toBe(1);
    expect(g2.state.lastBet).toBe(1);
  });

  it('linesFor は規定数ごとの有効ラインを返す（省略時は 1枚=中段 / 2枚=水平3 / 3枚=全ライン）', () => {
    expect(linesFor(parrondoMachine, 1)).toEqual([[1, 1, 1]]);
    expect(linesFor(parrondoMachine, 3)).toEqual(cross5);

    const withoutExplicitLines: MachineDef = {
      ...parrondoMachine,
      betModes: parrondoMachine.betModes!.map(({ lines: _lines, ...rest }) => rest),
    };
    expect(linesFor(withoutExplicitLines, 1)).toEqual([[1, 1, 1]]);
    expect(linesFor(withoutExplicitLines, 2)).toEqual([
      [0, 0, 0],
      [1, 1, 1],
      [2, 2, 2],
    ]);
    expect(linesFor(withoutExplicitLines, 3)).toEqual(cross5);
  });

  it('1枚掛け時は斜め・上下段で入賞せず、中段1ラインのみで入賞する', () => {
    const diagStops = findDiagonalOnlyBellStops(parrondoMachine);
    expect(winsAt(parrondoMachine, diagStops, 3)).toContain('bell');
    expect(winsAt(parrondoMachine, diagStops, 1)).not.toContain('bell');
    expect(winningLines(parrondoMachine, diagStops, 1)).toEqual([]);

    const rng = new Xoshiro128(123);
    const playRng = new Xoshiro128(456);
    let state = initialState(parrondoMachine, 1);
    let wins = 0;
    for (let i = 0; i < 300; i++) {
      const res = playGame(
        parrondoMachine,
        state,
        (session) => {
          for (const reel of [0, 1, 2]) session.stopReel(reel, playRng.nextInt(parrondoMachine.frames));
        },
        rng,
        undefined,
        1,
      );
      state = res.state;
      if (res.event.wins.length > 0) {
        wins++;
        expect(winningLines(parrondoMachine, res.event.stops, 1)).toEqual([0]);
      } else {
        expect(winningLines(parrondoMachine, res.event.stops, 1)).toEqual([]);
      }
    }
    expect(wins).toBeGreaterThan(0);
  });

  it('ボーナス消化中は chosenBet=1 を渡しても既定規定数(3枚)に固定される', () => {
    const bonusState: EngineState = {
      ...initialState(parrondoMachine, 1),
      base: { type: 'bonus', run: { bonusId: 'bb_red', gamesPlayed: 0, totalPayout: 0, wins: 0 } },
      lastBet: 1,
    };
    const res = playGame(parrondoMachine, bonusState, perfect, new SeqRng([0]), undefined, 1);
    expect(res.event.bet).toBe(3);
    expect(res.event.betMode).toBe(3);
    expect(res.event.wins).toContain('bell');
    expect(res.event.payout).toBe(15);
    expect(res.state.lastBet).toBe(3);
  });

  it('describeMachine に複数規定数の案内と単体理論割が入る', () => {
    const guide = describeMachine(parrondoMachine);
    expect(guide.summary).toContain('複数規定数');
    expect(guide.points.some((p) => p.includes('1枚固定') && p.includes('3枚固定'))).toBe(true);
  });
});

describe('バリデーションと共有エンコード', () => {
  it('parrondoMachine はエラー・警告とも空で、配列検証も全制約を満たす', () => {
    const v = validateMachine(parrondoMachine);
    expect(v.errors).toEqual([]);
    expect(v.warnings).toEqual([]);
    const layout = checkLayout(parrondoMachine);
    expect(layout.ok).toBe(true);
    expect(layout.kickViolations).toBe(0);
    expect(layout.replayMisses).toBe(0);

    const layout1 = checkLayout(parrondoMachine, 1);
    expect(layout1.ok).toBe(true);
    expect(layout1.kickViolations).toBe(0);
    expect(layout1.replayMisses).toBe(0);
    expect(layout1.roleChecks.find((c) => c.id === 'replay')?.measured).toBe(1);
    expect(layout1.roleChecks.find((c) => c.id === 'bell')?.measured).toBe(1);
    expect(layout1.roleChecks.find((c) => c.id === 'rt_in')?.measured).toBe(1);
    expect(layout1.roleChecks.find((c) => c.id === 'cherry')?.measured).toBe(0.25);
  });

  it('不正な betModes を validateMachine がエラー検出する', () => {
    // 重複 bet
    const dup: MachineDef = {
      ...parrondoMachine,
      betModes: [parrondoMachine.betModes![0]!, parrondoMachine.betModes![0]!],
    };
    expect(validateMachine(dup).errors.some((e) => e.includes('重複'))).toBe(true);

    // def.bet 未含有
    const missingDefault: MachineDef = {
      ...parrondoMachine,
      betModes: [parrondoMachine.betModes![0]!],
    };
    expect(validateMachine(missingDefault).errors.some((e) => e.includes('既定の bet'))).toBe(true);

    // payout 16 枚
    const overPayout: MachineDef = {
      ...parrondoMachine,
      betModes: [
        { ...parrondoMachine.betModes![0]!, payoutOverrides: { bell: 16 } },
        parrondoMachine.betModes![1]!,
      ],
    };
    expect(validateMachine(overPayout).errors.some((e) => e.includes('0〜15'))).toBe(true);

    // RT 合成後 65536 超過
    const overRt: MachineDef = {
      ...parrondoMachine,
      betModes: [
        {
          ...parrondoMachine.betModes![0]!,
          lottery: {
            base: [
              { roles: ['replay'], weight: 9000 },
              { roles: ['bell'], weight: 30000 },
              { roles: ['rt_in'], weight: 6554 },
            ],
          },
        },
        parrondoMachine.betModes![1]!,
      ],
    };
    expect(validateMachine(overRt).errors.some((e) => e.includes('RT') && e.includes('65536'))).toBe(true);

    // betModes[].lines 不正（空配列 / 長さ不一致 / 行番号範囲外）
    const emptyLines: MachineDef = {
      ...parrondoMachine,
      betModes: [{ ...parrondoMachine.betModes![0]!, lines: [] }, parrondoMachine.betModes![1]!],
    };
    expect(validateMachine(emptyLines).errors.some((e) => e.includes('lines'))).toBe(true);

    const badLenLines: MachineDef = {
      ...parrondoMachine,
      betModes: [{ ...parrondoMachine.betModes![0]!, lines: [[1, 1]] }, parrondoMachine.betModes![1]!],
    };
    expect(validateMachine(badLenLines).errors.some((e) => e.includes('長さがリール数と一致しません'))).toBe(true);

    const badRowLines: MachineDef = {
      ...parrondoMachine,
      betModes: [{ ...parrondoMachine.betModes![0]!, lines: [[1, 3, 1]] }, parrondoMachine.betModes![1]!],
    };
    expect(validateMachine(badRowLines).errors.some((e) => e.includes('行番号が範囲外'))).toBe(true);
  });

  it('共有エンコード → デコードで往復一致する', async () => {
    const encoded = await encodeMachine(parrondoMachine);
    const decoded = await decodeMachine(encoded);
    expect(decoded).toEqual(JSON.parse(JSON.stringify(parrondoMachine)));
  });
});

describe('パロンドのパラドックス実測と適合試験', () => {
  it('設定1で両規定数単体 < 100% なのに、規定数切替（パロンド打ち）は 135% 超に跳ねる', () => {
    const bet1Naive = simulate(parrondoMachine, { games: 30_000, strategy: 'naive', seed: 7, setting: 1, fixedBet: 1 });
    const bet1Perf = simulate(parrondoMachine, { games: 30_000, strategy: 'perfect', seed: 7, setting: 1, fixedBet: 1 });
    const bet3Naive = simulate(parrondoMachine, { games: 30_000, strategy: 'naive', seed: 7, setting: 1, fixedBet: 3 });
    const bet3Perf = simulate(parrondoMachine, { games: 30_000, strategy: 'perfect', seed: 7, setting: 1, fixedBet: 3 });
    const switched = simulate(parrondoMachine, { games: 30_000, strategy: 'betSwitch', seed: 7, setting: 1 });

    expect(bet1Naive.payoutRate).toBeLessThan(1.0);
    expect(bet1Perf.payoutRate).toBeLessThan(1.0);
    expect(bet3Naive.payoutRate).toBeLessThan(1.0);
    expect(bet3Perf.payoutRate).toBeLessThan(1.0);
    expect(switched.payoutRate).toBeGreaterThan(1.35);
  }, 60_000);

  it('設定1・設定6 × 1枚固定・3枚固定が 4号機基準・5号機基準のすべてで適合する', () => {
    for (const ruleset of ['yon', 'go'] as const) {
      for (const setting of [1, 6]) {
        for (const bet of [1, 3]) {
          const result = checkCompliance(parrondoMachine, {
            ruleset,
            setting,
            bet,
            seed: 42,
            trialsOverride: FAST,
          });
          expect(
            result.pass,
            `${ruleset} 設定${setting} ${bet}枚固定: ${JSON.stringify(result.spans)}`,
          ).toBe(true);
        }
      }
    }
  }, 180_000);
});
