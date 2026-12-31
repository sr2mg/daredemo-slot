import { describe, expect, it } from 'vitest';
import {
  buildSlumpPath,
  formatRatio,
  formatSignedCoins,
  initialPlayStats,
  recordGameResult,
} from '../src/ui/play-stats.js';

describe('遊技統計（play-stats）', () => {
  it('初期状態はすべて 0 でグラフは [0]', () => {
    const s = initialPlayStats();
    expect(s.totalGames).toBe(0);
    expect(s.sinceBonusGames).toBe(0);
    expect(s.bbCount).toBe(0);
    expect(s.rbCount).toBe(0);
    expect(s.diffCoins).toBe(0);
    expect(s.maxDiff).toBe(0);
    expect(s.minDiff).toBe(0);
    expect(s.graph).toEqual([0]);
    expect(s.bonusHistory).toEqual([]);
  });

  it('通常ハズレ・小役・リプレイ（bet=0）を正しく積算する', () => {
    let s = initialPlayStats();
    s = recordGameResult(s, { bet: 3, payout: 0, bonusStarted: null, bonusEnded: null, inBonus: false });
    expect(s.totalGames).toBe(1);
    expect(s.sinceBonusGames).toBe(1);
    expect(s.diffCoins).toBe(-3);
    expect(s.minDiff).toBe(-3);
    expect(s.maxDiff).toBe(0);

    s = recordGameResult(s, { bet: 3, payout: 15, bonusStarted: null, bonusEnded: null, inBonus: false });
    expect(s.totalGames).toBe(2);
    expect(s.sinceBonusGames).toBe(2);
    expect(s.diffCoins).toBe(9);
    expect(s.maxDiff).toBe(9);
    expect(s.minDiff).toBe(-3);

    // リプレイ時は bet=0, payout=0 なので差枚変わらずゲーム数だけ増える
    s = recordGameResult(s, { bet: 0, payout: 0, bonusStarted: null, bonusEnded: null, inBonus: false });
    expect(s.totalGames).toBe(3);
    expect(s.sinceBonusGames).toBe(3);
    expect(s.diffCoins).toBe(9);
    expect(s.graph).toEqual([0, -3, 9, 9]);
  });

  it('BB の開始・消化・終了で回数・ハマりG数・履歴獲得枚数を追従する', () => {
    let s = initialPlayStats();
    for (let i = 0; i < 4; i++) {
      s = recordGameResult(s, { bet: 3, payout: 0, bonusStarted: null, bonusEnded: null, inBonus: false });
    }
    // 5G 目で BB 開始
    s = recordGameResult(s, {
      bet: 3,
      payout: 0,
      bonusStarted: { id: 'bb_red', kind: 'bb', label: 'BIG BONUS' },
      bonusEnded: null,
      inBonus: true,
    });
    expect(s.bbCount).toBe(1);
    expect(s.rbCount).toBe(0);
    expect(s.sinceBonusGames).toBe(0);
    expect(s.bonusHistory[0]).toMatchObject({
      kind: 'bb',
      label: 'BIG BONUS',
      gamesAtHit: 5,
      totalGames: 5,
      payout: 0,
      active: true,
    });

    // 消化中 1G 目: +15枚、sinceBonusGames は増えない
    s = recordGameResult(s, { bet: 3, payout: 15, bonusStarted: null, bonusEnded: null, inBonus: true });
    expect(s.sinceBonusGames).toBe(0);
    expect(s.bonusHistory[0]?.payout).toBe(15);
    expect(s.bonusHistory[0]?.active).toBe(true);

    // 消化終了ゲーム: +15枚、active = false、sinceBonusGames はまだ 0
    s = recordGameResult(s, {
      bet: 3,
      payout: 15,
      bonusStarted: null,
      bonusEnded: { id: 'bb_red', kind: 'bb' },
      inBonus: false,
    });
    expect(s.sinceBonusGames).toBe(0);
    expect(s.bonusHistory[0]?.payout).toBe(30);
    expect(s.bonusHistory[0]?.active).toBe(false);

    // 次の通常ゲームで sinceBonusGames = 1 になる
    s = recordGameResult(s, { bet: 3, payout: 0, bonusStarted: null, bonusEnded: null, inBonus: false });
    expect(s.sinceBonusGames).toBe(1);
  });

  it('RB は rbCount に入り、SB は BB/RB カウンタ・履歴に入らない', () => {
    let s = initialPlayStats();
    s = recordGameResult(s, {
      bet: 3,
      payout: 15,
      bonusStarted: { id: 'sb_kin', kind: 'sb', label: 'シングル 15枚' },
      bonusEnded: { id: 'sb_kin', kind: 'sb' },
      inBonus: false,
    });
    expect(s.bbCount).toBe(0);
    expect(s.rbCount).toBe(0);
    expect(s.bonusHistory).toEqual([]);
    expect(s.sinceBonusGames).toBe(1);

    s = recordGameResult(s, {
      bet: 3,
      payout: 0,
      bonusStarted: { id: 'rb', kind: 'rb', label: 'REGULAR BONUS' },
      bonusEnded: null,
      inBonus: true,
    });
    expect(s.rbCount).toBe(1);
    expect(s.bonusHistory).toHaveLength(1);
    expect(s.bonusHistory[0]?.kind).toBe('rb');
    expect(s.bonusHistory[0]?.gamesAtHit).toBe(2);
  });

  it('グラフ点数が上限を超えたら始点 0 と最新値を保ったまま間引く', () => {
    let s = initialPlayStats();
    for (let i = 1; i <= 450; i++) {
      s = recordGameResult(s, { bet: 3, payout: 4, bonusStarted: null, bonusEnded: null, inBonus: false });
    }
    expect(s.graph.length).toBeLessThanOrEqual(400);
    expect(s.graph[0]).toBe(0);
    expect(s.graph[s.graph.length - 1]).toBe(450);
  });

  it('formatRatio と formatSignedCoins が仕様どおり', () => {
    expect(formatRatio(0, 0)).toBe('---');
    expect(formatRatio(100, 0)).toBe('---');
    expect(formatRatio(100, 2)).toBe('1/50.0');
    expect(formatRatio(237, 1)).toBe('1/237');
    expect(formatSignedCoins(0)).toBe('0');
    expect(formatSignedCoins(45)).toBe('+45');
    expect(formatSignedCoins(-12)).toBe('-12');
  });

  it('buildSlumpPath は 1 点・プラス・マイナス・ゼロ跨ぎを安全に描ける', () => {
    const empty = buildSlumpPath([], 360, 112, 10);
    expect(empty.minVal).toBe(-50);
    expect(empty.maxVal).toBe(50);
    expect(empty.zeroY).toBeCloseTo(56, 5);
    expect(empty.linePath).toContain('M');

    const single = buildSlumpPath([0], 360, 112, 10);
    expect(single.zeroY).toBeCloseTo(56, 5);
    expect(single.lastY).toBeCloseTo(56, 5);

    const plus = buildSlumpPath([0, 40, 120], 360, 112, 10);
    expect(plus.maxVal).toBe(120);
    expect(plus.minVal).toBe(-50);
    expect(plus.lastY).toBeCloseTo(10, 5);
    expect(plus.zeroY).toBeGreaterThan(plus.lastY);

    const minus = buildSlumpPath([0, -200, -100], 360, 112, 10);
    expect(minus.minVal).toBe(-200);
    expect(minus.maxVal).toBe(50);
    expect(minus.lastY).toBeGreaterThan(minus.zeroY);

    const cross = buildSlumpPath([0, -80, 160, -20], 360, 112, 10);
    expect(cross.minVal).toBe(-80);
    expect(cross.maxVal).toBe(160);
    expect(cross.areaPath).toContain('Z');
  });
});
