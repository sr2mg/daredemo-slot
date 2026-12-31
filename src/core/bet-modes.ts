import type { BetModeDef, MachineDef, RoleDef } from './types.js';

/**
 * 複数規定数（1〜3枚掛けの任意切替）ヘルパー。
 * 循環依存を防ぐため ./types.js のみ参照する。
 */

/** 機種が受け付ける規定数の一覧（昇順）。betModes 未指定なら [machine.bet] */
export function availableBets(machine: MachineDef): number[] {
  if (!machine.betModes || machine.betModes.length === 0) return [machine.bet];
  return [...new Set(machine.betModes.map((m) => m.bet))].sort((a, b) => a - b);
}

/** 複数規定数の切替が可能か */
export function hasMultipleBets(machine: MachineDef): boolean {
  return availableBets(machine).length > 1;
}

/** 指定規定数に対応する BetModeDef を返す（無ければ null） */
export function betModeOf(machine: MachineDef, bet: number): BetModeDef | null {
  return machine.betModes?.find((m) => m.bet === bet) ?? null;
}

/** 指定規定数での役の払い出し枚数 */
export function payoutFor(machine: MachineDef, role: RoleDef, bet?: number): number {
  if (bet === undefined) return role.payout;
  return betModeOf(machine, bet)?.payoutOverrides?.[role.id] ?? role.payout;
}

/** 指定規定数で参照する抽選テーブル（base / settingOverrides） */
export function lotteryFor(
  machine: MachineDef,
  bet?: number,
): { base: MachineDef['lottery']['base']; settingOverrides?: MachineDef['lottery']['settingOverrides'] } {
  if (bet !== undefined) {
    const mode = betModeOf(machine, bet);
    if (mode) return mode.lottery;
  }
  return machine.lottery;
}
