/**
 * スロットページの遊技統計・スランプグラフ計算（純関数）。
 * コアエンジン（src/core/）を変更せず、精算結果からゲーム数・BB/RB 回数・
 * 差枚推移・ボーナス履歴・SVG パスを算出する。
 */

export type BonusKind = 'bb' | 'rb';

export interface BonusHistoryEntry {
  id: string;
  kind: BonusKind;
  label: string;
  /** 当該ボーナス当選時のハマりゲーム数（当選ゲームを含む） */
  gamesAtHit: number;
  /** 当選時点の累計ゲーム数 */
  totalGames: number;
  /** 獲得枚数（消化中は毎ゲーム加算） */
  payout: number;
  /** 消化中フラグ */
  active: boolean;
}

export interface PlayStats {
  totalGames: number;
  /** BB/RB 非消化中の現在ハマりG数。BB/RB 開始で 0 にリセットし、消化中は増やさない */
  sinceBonusGames: number;
  bbCount: number;
  rbCount: number;
  /** 累計差枚（payout - bet の総和。払い出し 1 枚刻み演出に左右されない） */
  diffCoins: number;
  maxDiff: number;
  minDiff: number;
  /** 差枚推移（初期値 [0]。上限超過時は偶数番目を間引いて始点・最新を保持する） */
  graph: readonly number[];
  /** 直近の BB/RB 履歴（先頭が最新、最大 20 件） */
  bonusHistory: readonly BonusHistoryEntry[];
}

export interface RecordGameInput {
  bet: number;
  payout: number;
  bonusStarted: { id: string; kind: 'bb' | 'rb' | 'sb'; label: string } | null;
  bonusEnded: { id: string; kind: 'bb' | 'rb' | 'sb' } | null;
  /** 精算後のエンジンがボーナス消化中（BB/RB/SB 問わず）かどうか */
  inBonus: boolean;
}

export interface SlumpPathData {
  linePath: string;
  areaPath: string;
  zeroY: number;
  minVal: number;
  maxVal: number;
  lastX: number;
  lastY: number;
}

const MAX_GRAPH_POINTS = 400;
const MAX_HISTORY_ENTRIES = 20;
const MIN_SCALE_HALF = 50;

export function initialPlayStats(): PlayStats {
  return {
    totalGames: 0,
    sinceBonusGames: 0,
    bbCount: 0,
    rbCount: 0,
    diffCoins: 0,
    maxDiff: 0,
    minDiff: 0,
    graph: [0],
    bonusHistory: [],
  };
}

function appendGraphPoint(graph: readonly number[], value: number): readonly number[] {
  const next = [...graph, value];
  if (next.length <= MAX_GRAPH_POINTS) return next;
  // 先頭（始点 0）と末尾（最新値）を残しつつ偶数インデックスを間引く
  const thinned: number[] = [];
  for (let i = 0; i < next.length - 1; i += 2) {
    thinned.push(next[i]!);
  }
  thinned.push(next[next.length - 1]!);
  return thinned;
}

export function recordGameResult(stats: PlayStats, input: RecordGameInput): PlayStats {
  const totalGames = stats.totalGames + 1;
  const diffCoins = stats.diffCoins + (input.payout - input.bet);
  const maxDiff = Math.max(stats.maxDiff, diffCoins);
  const minDiff = Math.min(stats.minDiff, diffCoins);
  const graph = appendGraphPoint(stats.graph, diffCoins);

  const startedKind: BonusKind | null =
    input.bonusStarted && input.bonusStarted.kind !== 'sb' ? input.bonusStarted.kind : null;
  const endedKind: BonusKind | null =
    input.bonusEnded && input.bonusEnded.kind !== 'sb' ? input.bonusEnded.kind : null;

  let bbCount = stats.bbCount;
  let rbCount = stats.rbCount;
  let sinceBonusGames = stats.sinceBonusGames;
  let bonusHistory = stats.bonusHistory;

  if (startedKind !== null && input.bonusStarted !== null) {
    if (startedKind === 'bb') bbCount += 1;
    else rbCount += 1;
    const gamesAtHit = stats.sinceBonusGames + 1;
    sinceBonusGames = 0;
    const entry: BonusHistoryEntry = {
      id: `${input.bonusStarted.id}-${totalGames}`,
      kind: startedKind,
      label: input.bonusStarted.label,
      gamesAtHit,
      totalGames,
      payout: input.payout,
      // 同一ゲームで開始→終了するケースに備えて active を判定
      active: endedKind === null,
    };
    // 前のボーナスがもし active のまま残っていたら閉じる
    const prevClosed =
      bonusHistory.length > 0 && bonusHistory[0]!.active
        ? [{ ...bonusHistory[0]!, active: false }, ...bonusHistory.slice(1)]
        : bonusHistory;
    bonusHistory = [entry, ...prevClosed].slice(0, MAX_HISTORY_ENTRIES);
  } else {
    if (bonusHistory.length > 0 && bonusHistory[0]!.active) {
      const head = bonusHistory[0]!;
      const updatedHead: BonusHistoryEntry = {
        ...head,
        payout: head.payout + input.payout,
        active: endedKind === null,
      };
      bonusHistory = [updatedHead, ...bonusHistory.slice(1)];
    }
    if (!input.inBonus && endedKind === null) {
      sinceBonusGames = stats.sinceBonusGames + 1;
    }
  }

  return {
    totalGames,
    sinceBonusGames,
    bbCount,
    rbCount,
    diffCoins,
    maxDiff,
    minDiff,
    graph,
    bonusHistory,
  };
}

export function formatRatio(games: number, count: number): string {
  if (count <= 0 || games <= 0) return '---';
  const denom = games / count;
  return denom < 100 ? `1/${denom.toFixed(1)}` : `1/${Math.round(denom)}`;
}

export function formatSignedCoins(value: number): string {
  if (value > 0) return `+${value}`;
  return String(value);
}

export function buildSlumpPath(
  points: readonly number[],
  width: number,
  height: number,
  pad: number,
): SlumpPathData {
  const safePoints = points.length >= 2 ? points : [0, points[0] ?? 0];
  let dataMin = 0;
  let dataMax = 0;
  for (const p of safePoints) {
    if (p < dataMin) dataMin = p;
    if (p > dataMax) dataMax = p;
  }

  const minVal = Math.min(-MIN_SCALE_HALF, dataMin);
  const maxVal = Math.max(MIN_SCALE_HALF, dataMax);
  const span = maxVal - minVal || 1;
  const innerW = Math.max(1, width - pad * 2);
  const innerH = Math.max(1, height - pad * 2);

  const toX = (i: number) => pad + (i / (safePoints.length - 1)) * innerW;
  const toY = (v: number) => pad + ((maxVal - v) / span) * innerH;
  const fmt = (n: number) => n.toFixed(1);

  const zeroY = toY(0);
  const coords = safePoints.map((v, i) => ({ x: toX(i), y: toY(v) }));
  const linePath = coords
    .map((c, i) => `${i === 0 ? 'M' : 'L'}${fmt(c.x)},${fmt(c.y)}`)
    .join(' ');
  const first = coords[0]!;
  const last = coords[coords.length - 1]!;
  const areaPath = `${linePath} L${fmt(last.x)},${fmt(zeroY)} L${fmt(first.x)},${fmt(zeroY)} Z`;

  return {
    linePath,
    areaPath,
    zeroY,
    minVal,
    maxVal,
    lastX: last.x,
    lastY: last.y,
  };
}
