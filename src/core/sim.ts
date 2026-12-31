import { availableBets, payoutFor } from './bet-modes.js';
import { ControlContext } from './control.js';
import type { GameSession } from './game.js';
import { initialState, playGame, resolveTable } from './game.js';
import { NavLayer } from './nav.js';
import type { Rng } from './rng.js';
import { Xoshiro128 } from './rng.js';
import type { EngineState, MachineDef, RoleId } from './types.js';

/**
 * 機械割の実測（docs/design/02-lottery.md「機械割の検証」）。
 * - naive（適当打ち）: 常に順押し・押下位置ランダム。ナビ無視
 * - navFollow（ナビ追従）: ナビ層の指示どおり第 1 停止を選ぶが目押しはしない。AT 機の実戦値
 * - perfect（完全打ち）: 成立役を知る前提で、第 1 停止の打ち分けと目押しを最適化
 * - betSwitch（規定数切替・パロンド打ち）: 状態ごとに最適な規定数を選びつつ完全打ち
 * メイン乱数と押下用乱数は別系統（押下戦略が抽選系列を変えないため）。
 */

export type StrategyName = 'naive' | 'navFollow' | 'perfect' | 'betSwitch';

export interface SimOptions {
  games: number;
  strategy: StrategyName;
  seed: number;
  /** 設定値（1〜settings）。省略時 1 */
  setting?: number;
  /** 複数規定数機種で規定数を固定して測る場合（別表第五の単一規定数試験用） */
  fixedBet?: number | undefined;
}

export interface SimResult {
  games: number;
  totalIn: number;
  totalOut: number;
  /** totalOut / totalIn（リプレイは投入 0 として反映） */
  payoutRate: number;
  bonusStarts: Record<RoleId, number>;
  replayCount: number;
  atGames: number;
}

/** 完全打ち: 打ち分けの正解に従い、各リールで全押下位置を試して優先ターゲットの達成度を最大化 */
export function playPerfect(session: GameSession): void {
  const machine = session.machine;
  const frames = machine.frames;
  const nReels = machine.strips.length;

  // 第 1 停止: 成立している打ち分け役の正解リールに従う（完全打ち = フラグを知っている）
  const navRole = session.active
    .map((id) => machine.roles.find((r) => r.id === id))
    .find((r) => r?.nav !== undefined);
  const order = [...Array(nReels).keys()];
  if (navRole?.nav) {
    const first = navRole.nav.correctFirst;
    order.splice(order.indexOf(first), 1);
    order.unshift(first);
  }

  for (const reel of order) {
    const ctx = session.ctx; // 第 1 停止後は打ち分け解決済みのコンテキスト
    let bestPush = 0;
    let bestScore = -1;
    for (let push = 0; push < frames; push++) {
      const slip = ctx.resolveStop(session.stopped, reel, push);
      const trial = [...session.stopped, { reel, pushPosition: push, stopPosition: (push + slip) % frames }];
      let score = 0;
      for (let i = 0; i < ctx.targets.length; i++) {
        const target = ctx.targets[i]!;
        const rank = ctx.targets.length - i;
        if (ctx.winGuaranteed(target, trial)) {
          score = rank * 2 + 1;
          break;
        }
        if (ctx.winPossible(target, trial)) {
          score = rank * 2;
          break;
        }
      }
      if (score > bestScore) {
        bestScore = score;
        bestPush = push;
      }
    }
    session.stopReel(reel, bestPush);
  }
}

const DENOM = 65536;

/**
 * 状態ごとの最適規定数を事前計算する（パロンド切替戦略用）。
 * - 通常時: 1 枚あたり RT 突入率（pRtEntry / inPerG）最大の規定数（突入役なしなら出率最大）
 * - RT 中: 1 ゲームあたり純増（outPerG - inPerG）最大の規定数（同率なら出率最大）
 * - ボーナス中・放出可能時: 最大規定数
 */
function planBetSwitch(machine: MachineDef, setting: number): (state: EngineState) => number {
  const bets = availableBets(machine);
  if (bets.length <= 1) return () => machine.bet;

  const byId = new Map(machine.roles.map((r) => [r.id, r]));
  const bonusIds = new Set(machine.bonuses.map((b) => b.id));
  const rtEntryRoles = new Set<RoleId>();
  for (const rt of machine.rtStates) {
    for (const t of rt.entry) {
      if (t.on === 'roleHit') rtEntryRoles.add(t.of);
    }
  }

  const maxBet = Math.max(...bets);
  const evalTable = (state: EngineState, bet: number) => {
    const table = resolveTable(machine, state, bet);
    let outPerG = 0;
    let pReplay = 0;
    let pRtEntry = 0;
    for (const entry of table) {
      const p = entry.weight / DENOM;
      let hasRtEntry = false;
      for (const id of entry.roles) {
        if (rtEntryRoles.has(id)) hasRtEntry = true;
        const role = byId.get(id);
        if (!role || bonusIds.has(id)) continue;
        outPerG += p * payoutFor(machine, role, bet);
        if (role.kind === 'replay') pReplay += p;
      }
      if (hasRtEntry) pRtEntry += p;
    }
    const inPerG = bet * (1 - pReplay);
    const rate = inPerG > 0 ? outPerG / inPerG : outPerG > 0 ? Infinity : 0;
    const net = outPerG - inPerG;
    const rtEfficiency = inPerG > 0 ? pRtEntry / inPerG : pRtEntry > 0 ? Infinity : 0;
    return { pRtEntry, rtEfficiency, net, rate };
  };

  const baseState = initialState(machine, setting);
  const normalStats = bets.map((bet) => ({ bet, ...evalTable(baseState, bet) }));
  const hasRtEntry = normalStats.some((s) => s.pRtEntry > 0);
  const normalBet = normalStats.reduce((best, cur) => {
    if (hasRtEntry) {
      if (cur.rtEfficiency !== best.rtEfficiency) return cur.rtEfficiency > best.rtEfficiency ? cur : best;
    }
    return cur.rate > best.rate ? cur : best;
  }).bet;

  const rtBetMap = new Map<string, number>();
  for (const rt of machine.rtStates) {
    const rtState: EngineState = { ...baseState, rt: rt.id };
    const rtStats = bets.map((bet) => ({ bet, ...evalTable(rtState, bet) }));
    const best = rtStats.reduce((a, b) => {
      if (Math.abs(b.net - a.net) > 1e-12) return b.net > a.net ? b : a;
      return b.rate > a.rate ? b : a;
    });
    rtBetMap.set(rt.id, best.bet);
  }

  return (state) => {
    if (state.base.type === 'bonus' || (!state.lid && state.queue.length > 0)) return maxBet;
    if (state.rt !== null) return rtBetMap.get(state.rt) ?? maxBet;
    return normalBet;
  };
}

export function simulate(machine: MachineDef, opts: SimOptions): SimResult {
  const mainRng = new Xoshiro128(opts.seed);
  const playRng = new Xoshiro128(opts.seed ^ 0x5f3759df);
  const ctxCache = new Map<string, ControlContext>();
  const navLayer = machine.nav ? new NavLayer(machine, opts.seed ^ 0x9e3779b9) : null;
  const pickSwitchBet = opts.strategy === 'betSwitch' ? planBetSwitch(machine, opts.setting ?? 1) : null;

  const nReels = machine.strips.length;
  const defaultOrder = [...Array(nReels).keys()];

  const randomStops = (session: GameSession, order: readonly number[]) => {
    for (const reel of order) session.stopReel(reel, playRng.nextInt(machine.frames));
  };

  let state = initialState(machine, opts.setting ?? 1);
  let totalIn = 0;
  let totalOut = 0;
  let replayCount = 0;
  let atGames = 0;
  const bonusStarts: Record<RoleId, number> = {};

  for (let i = 0; i < opts.games; i++) {
    if (navLayer?.atActive) atGames++;
    const chosenBet =
      opts.fixedBet !== undefined
        ? opts.fixedBet
        : pickSwitchBet !== null
          ? pickSwitchBet(state)
          : machine.bet;
    const result = playGame(
      machine,
      state,
      (session) => {
        if (opts.strategy === 'perfect' || opts.strategy === 'betSwitch') {
          playPerfect(session);
          return;
        }
        let order = defaultOrder;
        if (opts.strategy === 'navFollow') {
          const nav = navLayer?.navFor(session.flags);
          if (nav) {
            order = [nav.correctFirst, ...defaultOrder.filter((r) => r !== nav.correctFirst)];
          }
        }
        randomStops(session, order);
      },
      mainRng,
      ctxCache,
      chosenBet,
    );
    state = result.state;
    const event = result.event;
    navLayer?.onEvent(event);
    totalIn += event.bet;
    totalOut += event.payout;
    if (event.replayWon) replayCount++;
    if (event.bonusStarted !== null) {
      bonusStarts[event.bonusStarted] = (bonusStarts[event.bonusStarted] ?? 0) + 1;
    }
  }

  return {
    games: opts.games,
    totalIn,
    totalOut,
    payoutRate: totalIn > 0 ? totalOut / totalIn : 0,
    bonusStarts,
    replayCount,
    atGames,
  };
}
