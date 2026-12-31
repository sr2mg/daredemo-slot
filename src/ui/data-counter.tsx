import { useId, useMemo } from 'react';
import { buildSlumpPath, formatRatio, formatSignedCoins } from './play-stats.js';
import type { PlayStats } from './play-stats.js';

export interface StatusChipItem {
  text: string;
  tone: 'idle' | 'bonus' | 'feature' | 'debug';
}

/**
 * 筐体ステージ最上部のホール風データランプバー。
 * 左に現在の状態チップ、右にデジタル LED カウンタを並べる。
 */
export function DataLampBar({
  stats,
  statusChips,
}: {
  stats: PlayStats;
  statusChips: readonly StatusChipItem[];
}) {
  const diffClass =
    stats.diffCoins > 0 ? 'metric-pos' : stats.diffCoins < 0 ? 'metric-neg' : 'metric-zero';
  const combinedRatio = formatRatio(stats.totalGames, stats.bbCount + stats.rbCount);

  return (
    <div className="data-lamp-bar" aria-label="データカウンタ">
      <div className={`lamp-status-list ${statusChips.length === 0 ? 'is-idle' : ''}`}>
        {statusChips.length > 0 ? (
          statusChips.map((chip) => (
            <span key={chip.text} className={`lamp-status-pill tone-${chip.tone}`}>
              {chip.text}
            </span>
          ))
        ) : (
          <span className="lamp-status-pill tone-idle">通常</span>
        )}
      </div>

      <div className="lamp-metrics">
        <div className="lamp-metric">
          <span className="lamp-metric-label">GAME</span>
          <span className="lamp-metric-value" data-testid="stat-game">
            {stats.sinceBonusGames}
          </span>
        </div>
        <div className="lamp-metric lamp-metric-hide-sm">
          <span className="lamp-metric-label">TOTAL</span>
          <span className="lamp-metric-value metric-muted" data-testid="stat-total">
            {stats.totalGames}
          </span>
        </div>
        <div className="lamp-metric">
          <span className="lamp-metric-label">BB</span>
          <span className="lamp-metric-value metric-bb" data-testid="stat-bb">
            {stats.bbCount}
          </span>
        </div>
        <div className="lamp-metric">
          <span className="lamp-metric-label">RB</span>
          <span className="lamp-metric-value metric-rb" data-testid="stat-rb">
            {stats.rbCount}
          </span>
        </div>
        <div className="lamp-metric lamp-metric-hide-sm">
          <span className="lamp-metric-label">合算</span>
          <span className="lamp-metric-value metric-ratio">{combinedRatio}</span>
        </div>
        <div className="lamp-metric">
          <span className="lamp-metric-label">差枚</span>
          <span className={`lamp-metric-value ${diffClass}`} data-testid="stat-diff">
            {formatSignedCoins(stats.diffCoins)}
          </span>
        </div>
      </div>
    </div>
  );
}

const SLUMP_W = 360;
const SLUMP_H = 112;
const SLUMP_PAD = 12;

/**
 * 右ドック「プレイ」タブ最上部のリアルタイムスランプグラフ＆ボーナス履歴カード。
 */
export function SlumpCard({ stats }: { stats: PlayStats }) {
  const gradId = useId();
  const plot = useMemo(
    () => buildSlumpPath(stats.graph, SLUMP_W, SLUMP_H, SLUMP_PAD),
    [stats.graph],
  );
  const positive = stats.diffCoins >= 0;
  const strokeColor = stats.diffCoins > 0 ? '#4ade80' : stats.diffCoins < 0 ? '#f87171' : '#94a3b8';
  const fillColor = stats.diffCoins > 0 ? '#4ade80' : stats.diffCoins < 0 ? '#f87171' : '#64748b';
  const diffToneClass =
    stats.diffCoins > 0 ? 'badge-pos' : stats.diffCoins < 0 ? 'badge-neg' : 'badge-flat';

  return (
    <section className="dock-card slump-card" aria-label="スランプグラフと履歴">
      <div className="dock-card-head">
        <div className="dock-card-title-row">
          <h2 className="dock-card-title">スランプグラフ</h2>
          <span className={`diff-pill ${diffToneClass}`}>
            {formatSignedCoins(stats.diffCoins)}枚
          </span>
        </div>
        <div className="slump-extremes">
          <span>
            最大 <b className={stats.maxDiff > 0 ? 'metric-pos' : ''}>{formatSignedCoins(stats.maxDiff)}</b>
          </span>
          <span>
            最小 <b className={stats.minDiff < 0 ? 'metric-neg' : ''}>{formatSignedCoins(stats.minDiff)}</b>
          </span>
        </div>
      </div>

      <div className="slump-svg-wrap">
        <svg
          className="slump-svg"
          viewBox={`0 0 ${SLUMP_W} ${SLUMP_H}`}
          role="img"
          aria-label={`差枚推移グラフ 現在${formatSignedCoins(stats.diffCoins)}枚`}
        >
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={fillColor} stopOpacity={positive ? 0.34 : 0.08} />
              <stop offset="100%" stopColor={fillColor} stopOpacity={positive ? 0.03 : 0.32} />
            </linearGradient>
          </defs>

          {/* 補助線 */}
          <line
            x1={SLUMP_PAD}
            x2={SLUMP_W - SLUMP_PAD}
            y1={SLUMP_PAD}
            y2={SLUMP_PAD}
            className="slump-grid-line"
          />
          <line
            x1={SLUMP_PAD}
            x2={SLUMP_W - SLUMP_PAD}
            y1={SLUMP_H - SLUMP_PAD}
            y2={SLUMP_H - SLUMP_PAD}
            className="slump-grid-line"
          />
          <line
            x1={SLUMP_PAD}
            x2={SLUMP_W - SLUMP_PAD}
            y1={plot.zeroY}
            y2={plot.zeroY}
            className="slump-zero-line"
          />

          {/* 軸ラベル */}
          <text x={SLUMP_PAD + 2} y={SLUMP_PAD + 9} className="slump-axis-text">
            {formatSignedCoins(Math.round(plot.maxVal))}
          </text>
          <text x={SLUMP_PAD + 2} y={plot.zeroY - 3} className="slump-axis-text">
            0
          </text>
          <text x={SLUMP_PAD + 2} y={SLUMP_H - SLUMP_PAD - 2} className="slump-axis-text">
            {formatSignedCoins(Math.round(plot.minVal))}
          </text>

          {/* 推移面と折れ線 */}
          <path d={plot.areaPath} fill={`url(#${gradId})`} />
          <path
            d={plot.linePath}
            fill="none"
            stroke={strokeColor}
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />

          {stats.totalGames > 0 && (
            <>
              <circle cx={plot.lastX} cy={plot.lastY} r={5} fill={strokeColor} opacity={0.28} />
              <circle cx={plot.lastX} cy={plot.lastY} r={2.8} fill={strokeColor} />
            </>
          )}
        </svg>

        {stats.totalGames === 0 && (
          <div className="slump-empty">レバーを叩くと差枚推移を記録します</div>
        )}
      </div>

      <div className="bonus-history">
        <div className="bonus-history-head">
          <span>ボーナス履歴</span>
          <span className="bonus-history-sub">
            BB {formatRatio(stats.totalGames, stats.bbCount)} / RB{' '}
            {formatRatio(stats.totalGames, stats.rbCount)}
          </span>
        </div>
        {stats.bonusHistory.length === 0 ? (
          <div className="bonus-history-empty">まだ BB / RB の当選はありません</div>
        ) : (
          <div className="bonus-history-chips">
            {stats.bonusHistory.slice(0, 8).map((item) => (
              <span
                key={item.id}
                className={`history-chip history-${item.kind} ${item.active ? 'history-active' : ''}`}
                title={`${item.label}（累計 ${item.totalGames}G）`}
              >
                {item.active && <span className="history-dot" aria-hidden />}
                <b>{item.kind.toUpperCase()}</b>
                <span>{item.gamesAtHit}G</span>
                <span className="history-payout">+{item.payout}</span>
              </span>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
