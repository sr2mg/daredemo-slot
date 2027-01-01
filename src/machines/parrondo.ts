import type { MachineDef } from '../core/types.js';
import { cross5, sampleRoles, sampleStrips } from './sample-a.js';

/**
 * パロンドのパラドックス型・クロス規定数マシン（案1）。
 *
 * 別表第五の出玉試験は「規定数ごと（1枚掛け固定 / 3枚掛け固定）」に独立評価されるが、
 * 内部状態（RT）は規定数をまたいで共有される。
 * - 1枚掛け固定: RT突入役(rt_in)は軽い(1/10)が配当が1枚固定のため単体機械割は 100% 未満（約75%）
 * - 3枚掛け固定: RT中の純増が極めて高いが通常時のrt_inが重い(1/504)ため設定1の単体機械割は 100% 未満（約97%）
 * - 規定数切替（パロンド打ち）: 通常時は1枚掛けでRTを引き、RT突入時だけ3枚掛けに切り替えると
 *   設定1でも期待値が大きく跳ね上がる（約160〜175%）
 */

const threeBetBase: MachineDef['lottery']['base'] = [
  { roles: ['replay'], weight: 9000 }, //    ≒1/7.3
  { roles: ['bell'], weight: 7900 }, //      15枚（≒1/8.3）
  { roles: ['rt_in'], weight: 130 }, //      1枚・RT突入役（≒1/504）
  { roles: ['cherry'], weight: 1000 }, //    2枚（≒1/65.5）
  { roles: ['melon'], weight: 600 }, //      15枚（≒1/109）
  { roles: ['bb_red'], weight: 130 }, //     ≒1/504
  { roles: ['rb'], weight: 160 }, //         ≒1/410
];

const threeBetOverrides: NonNullable<MachineDef['lottery']['settingOverrides']> = {
  '2': [{ roles: ['bb_red'], weight: 145 }, { roles: ['rb'], weight: 175 }],
  '3': [{ roles: ['bb_red'], weight: 165 }, { roles: ['rb'], weight: 190 }],
  '4': [{ roles: ['bb_red'], weight: 185 }, { roles: ['rb'], weight: 205 }],
  '5': [{ roles: ['bb_red'], weight: 210 }, { roles: ['rb'], weight: 220 }],
  '6': [{ roles: ['bb_red'], weight: 230 }, { roles: ['rb'], weight: 235 }, { roles: ['bell'], weight: 8200 }],
};

export const parrondoMachine: MachineDef = {
  name: 'サンプル パロンド機（クロス規定数）',
  bet: 3,
  frames: 20,
  strips: sampleStrips,
  lines: cross5,
  roles: [
    ...sampleRoles.map((role) => (role.id === 'bell' ? { ...role, payout: 15 } : role)),
    // RT 突入役: replay/replay/bell は各リール PB=1（どこを押しても揃う 1 枚役）
    { id: 'rt_in', kind: 'small', payout: 1, pattern: ['replay', 'replay', 'bell'], pullIn: 'guaranteed' },
  ],
  priority: 'role-first',
  bonuses: [
    // BB: 20G（in_bb で bell 45000/65536 × 15枚 → 期待約206枚）
    { id: 'bb_red', kind: 'bb', end: { games: 20 }, tableRef: 'in_bb' },
    // RB: 10G or 6回入賞（期待約90枚）
    { id: 'rb', kind: 'rb', end: { games: 10, wins: 6 }, tableRef: 'in_rb' },
  ],
  rtStates: [
    {
      id: 'parrondo_rt',
      // 規定数をまたいで共有される純粋 RT（リプレイ確率のみ上昇、ボーナス確率は不変）
      replayWeights: { replay: 40000 },
      entry: [{ on: 'roleHit', of: 'rt_in' }],
      exit: [{ on: 'games', n: 40 }],
    },
  ],
  carryover: { queueLimit: 1, lid: null },
  lottery: {
    settings: 6,
    base: threeBetBase,
    settingOverrides: threeBetOverrides,
  },
  betModes: [
    {
      bet: 1,
      lines: [[1, 1, 1]],
      payoutOverrides: { bell: 1, cherry: 1, melon: 1 },
      lottery: {
        // 通常時合計 33054 / RT時合計 64054 (<= 65536)
        base: [
          { roles: ['replay'], weight: 9000 },
          { roles: ['bell'], weight: 16500 },
          { roles: ['rt_in'], weight: 6554 }, // 1/10 で RT 突入
          { roles: ['cherry'], weight: 1000 },
        ],
      },
    },
    {
      bet: 3,
      lottery: {
        base: threeBetBase,
        settingOverrides: threeBetOverrides,
      },
    },
  ],
  tables: {
    in_bb: [{ roles: ['bell'], weight: 45000 }],
    in_rb: [{ roles: ['bell'], weight: 40000 }],
  },
};
