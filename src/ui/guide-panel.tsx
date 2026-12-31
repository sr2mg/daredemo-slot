import { useEffect, useMemo, useState } from 'react';
import { describeMachine } from '../core/describe.js';
import type { MachineDef } from '../core/types.js';
import { guides } from './guides.js';

const pullInCache = new WeakMap<MachineDef, Record<string, number>>();

/**
 * 遊び方ガイド + スペック表。
 * プリセットは手書きの読み物（guides.ts）を優先し、スペック表は定義から自動生成する。
 * 初回描画は理論近似値で即座に描き、配列実測の引込率（checkLayout）はアイドル時に非同期で補完する。
 */
export function GuidePanel({ machine }: { machine: MachineDef }) {
  const manual = guides[machine.name];
  const [measuredPullIn, setMeasuredPullIn] = useState<Record<string, number> | undefined>(
    () => pullInCache.get(machine),
  );

  useEffect(() => {
    const cached = pullInCache.get(machine);
    if (cached) {
      setMeasuredPullIn(cached);
      return;
    }
    setMeasuredPullIn(undefined);
    let cancelled = false;
    let idleId: number | null = null;
    let timerId: number | null = null;

    const run = () => {
      void import('../core/validate.js')
        .then(({ checkLayout }) => {
          if (cancelled) return;
          const report = checkLayout(machine);
          const map = Object.fromEntries(report.roleChecks.map((c) => [c.id, c.measured]));
          pullInCache.set(machine, map);
          if (!cancelled) setMeasuredPullIn(map);
        })
        .catch(() => {
          // 補完に失敗しても理論値表示のまま続行
        });
    };

    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
      idleId = window.requestIdleCallback(run, { timeout: 1500 });
    } else {
      timerId = window.setTimeout(run, 300);
    }

    return () => {
      cancelled = true;
      if (idleId !== null && typeof window !== 'undefined' && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(idleId);
      }
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [machine]);

  const auto = useMemo(() => {
    try {
      return describeMachine(machine, measuredPullIn ? { measuredPullIn } : undefined);
    } catch {
      return null;
    }
  }, [machine, measuredPullIn]);

  if (!manual && !auto) return null;
  const hasSettingColumn = auto?.specRows.some((r) => r.probMax !== null) ?? false;

  return (
    <details className="panel" open>
      <summary>この機種の遊び方とスペック</summary>
      <div className="panel-body">
        <p className="guide-summary">{manual?.summary ?? auto?.summary}</p>
        <ul className="guide-list">
          {(manual?.points ?? auto?.points ?? []).map((point) => (
            <li key={point}>{point}</li>
          ))}
        </ul>
        {auto && (
          <>
            <div className="table-scroll">
              <table className="spec-table" data-testid="guide-spec">
                <thead>
                  <tr>
                    <th>役</th>
                    <th>払い出し</th>
                    <th>{hasSettingColumn ? '確率（設定1）' : '確率'}</th>
                    {hasSettingColumn && <th>確率（最高設定）</th>}
                    <th>備考</th>
                  </tr>
                </thead>
                <tbody>
                  {auto.specRows.map((row) => (
                    <tr key={row.label}>
                      <td>{row.label}</td>
                      <td>{row.payout}</td>
                      <td>{row.prob}</td>
                      {hasSettingColumn && <td>{row.probMax ?? '同左'}</td>}
                      <td>{row.note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="panel-note">{auto.rateNote}（理論近似値）</p>
          </>
        )}
        <p className="panel-note">操作: Space = レバー / J・K・L = 左・中・右停止</p>
      </div>
    </details>
  );
}
