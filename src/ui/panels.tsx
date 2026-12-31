import { useMemo, useState } from 'react';
import { availableBets, hasMultipleBets } from '../core/bet-modes.js';
import { planCompliance, RULESETS } from '../core/compliance.js';
import type { ComplianceResult, RulesetId } from '../core/compliance.js';
import { runComplianceParallel } from './compliance-runner.js';
import { describeMachine } from '../core/describe.js';
import { simulate } from '../core/sim.js';
import type { SimResult, StrategyName } from '../core/sim.js';
import type { MachineDef } from '../core/types.js';
import { checkLayout } from '../core/validate.js';
import type { LayoutReport } from '../core/validate.js';
import { guides } from './guides.js';

const STRATEGY_LABEL: Record<StrategyName, string> = {
  naive: '適当打ち',
  navFollow: 'ナビ追従',
  perfect: '完全打ち',
  betSwitch: '切替（パロンド打ち）',
};

/**
 * スペック実測パネルと配列チェックパネル
 * （docs/design/05 保存時検証パイプライン 3・4 の WebUI 前倒し実装）。
 * TODO: 計測は同期実行なので大きなゲーム数では UI が数秒固まる。Worker 化は将来。
 */

function oneIn(games: number, count: number): string {
  return count > 0 ? `1/${(games / count).toFixed(1)}` : '—';
}

/**
 * 遊び方ガイド + スペック表。
 * プリセットは手書きの読み物（guides.ts）を優先し、スペック表は定義から自動生成する。
 * カスタム機種は説明文も自動生成なので、作った機種にもガイドが付く。
 */
export function GuidePanel({ machine }: { machine: MachineDef }) {
  const manual = guides[machine.name];
  const auto = useMemo(() => {
    try {
      const report = checkLayout(machine);
      const measuredPullIn = Object.fromEntries(report.roleChecks.map((c) => [c.id, c.measured]));
      return describeMachine(machine, { measuredPullIn });
    } catch {
      return null;
    }
  }, [machine]);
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

export function SpecPanel({ machine }: { machine: MachineDef }) {
  const [games, setGames] = useState(100_000);
  const [setting, setSetting] = useState(1);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Record<string, SimResult> | null>(null);
  const settings = machine.lottery.settings ?? 1;
  const multiBet = hasMultipleBets(machine);
  const bets = availableBets(machine);

  const columns: { key: string; label: string; strategy: StrategyName; fixedBet?: number }[] = multiBet
    ? [
        ...bets.flatMap((b) => [
          { key: `naive:${b}`, label: `${b}枚固定(適当)`, strategy: 'naive' as const, fixedBet: b },
          { key: `perfect:${b}`, label: `${b}枚固定(完全)`, strategy: 'perfect' as const, fixedBet: b },
        ]),
        { key: 'betSwitch', label: '切替（パロンド打ち）', strategy: 'betSwitch' as const },
      ]
    : (machine.nav ? (['naive', 'navFollow', 'perfect'] as const) : (['naive', 'perfect'] as const)).map((s) => ({
        key: s,
        label: STRATEGY_LABEL[s],
        strategy: s,
      }));

  const run = () => {
    setBusy(true);
    setTimeout(() => {
      const seed = Date.now() >>> 0;
      const results: Record<string, SimResult> = {};
      for (const col of columns) {
        results[col.key] = simulate(machine, {
          games,
          strategy: col.strategy,
          seed,
          setting,
          fixedBet: col.fixedBet,
        });
      }
      setResult(results);
      setBusy(false);
    }, 30);
  };

  const bonusIds = machine.bonuses.map((b) => b.id);
  const maxFixedPerfect = multiBet
    ? Math.max(...bets.map((b) => result?.[`perfect:${b}`]?.payoutRate ?? 0))
    : 0;

  return (
    <details className="panel" open>
      <summary>スペック実測（機械割チェック）</summary>
      <div className="panel-body">
        <div className="panel-controls">
          <select value={games} onChange={(e) => setGames(Number(e.target.value))} disabled={busy}>
            <option value={10_000}>1万ゲーム（すぐ）</option>
            <option value={100_000}>10万ゲーム（標準）</option>
            <option value={500_000}>50万ゲーム（じっくり）</option>
          </select>
          {settings > 1 && (
            <select value={setting} onChange={(e) => setSetting(Number(e.target.value))} disabled={busy}>
              {Array.from({ length: settings }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>
                  設定{n}
                </option>
              ))}
            </select>
          )}
          <button onClick={run} disabled={busy} data-testid="run-spec">
            {busy ? '計測中…' : '実測する'}
          </button>
        </div>
        {result && (
          <div className="table-scroll">
            <table className="spec-table" data-testid="spec-result">
              <thead>
                <tr>
                  <th></th>
                  {columns.map((col) => (
                    <th key={col.key}>{col.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>機械割</td>
                  {columns.map((col) => (
                    <td key={col.key}>{((result[col.key]?.payoutRate ?? 0) * 100).toFixed(1)}%</td>
                  ))}
                </tr>
                {bonusIds.map((id) => (
                  <tr key={id}>
                    <td>{id}</td>
                    {columns.map((col) => (
                      <td key={col.key}>{oneIn(result[col.key]?.games ?? 0, result[col.key]?.bonusStarts[id] ?? 0)}</td>
                    ))}
                  </tr>
                ))}
                <tr>
                  <td>リプレイ</td>
                  {columns.map((col) => (
                    <td key={col.key}>{oneIn(result[col.key]?.games ?? 0, result[col.key]?.replayCount ?? 0)}</td>
                  ))}
                </tr>
                {machine.nav && (
                  <tr>
                    <td>AT 滞在率</td>
                    {columns.map((col) => (
                      <td key={col.key}>
                        {(((result[col.key]?.atGames ?? 0) / (result[col.key]?.games ?? 1)) * 100).toFixed(1)}%
                      </td>
                    ))}
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
        {result && !multiBet && result.naive && result.perfect && (
          <p className="panel-note">
            完全打ちとの差 {((result.perfect.payoutRate - result.naive.payoutRate) * 100).toFixed(1)}pt が技術介入度（ナビ・目押し）の指標
          </p>
        )}
        {result && multiBet && result.betSwitch && (
          <p className="panel-note">
            単一規定数固定（完全打ち最高 {(maxFixedPerfect * 100).toFixed(1)}%）に対し、規定数切替（パロンド打ち）は{' '}
            {(result.betSwitch.payoutRate * 100).toFixed(1)}%（差{' '}
            {((result.betSwitch.payoutRate - maxFixedPerfect) * 100).toFixed(1)}pt）
          </p>
        )}
      </div>
    </details>
  );
}

export function CompliancePanel({ machine }: { machine: MachineDef }) {
  const [ruleset, setRuleset] = useState<RulesetId>('yon');
  const [setting, setSetting] = useState<'all' | number>('all');
  const [mode, setMode] = useState<'quick' | 'standard'>('quick');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [results, setResults] = useState<ComplianceResult[]>([]);
  const settings = machine.lottery.settings ?? 1;
  const multiBet = hasMultipleBets(machine);

  const run = () => {
    setBusy(true);
    setResults([]);
    setProgress(null);
    const targets = setting === 'all' ? Array.from({ length: settings }, (_, i) => i + 1) : [setting];
    const bets: (number | undefined)[] = multiBet ? availableBets(machine) : [undefined];
    const seed = Date.now() >>> 0;
    void (async () => {
      try {
        // Worker プールで並列実行（メインスレッドを塞がないので試験中も操作できる）
        const perSetting = planCompliance({ ruleset, mode }).tasks.length;
        const total = perSetting * targets.length * bets.length;
        let doneBase = 0;
        for (const s of targets) {
          for (const bet of bets) {
            const result = await runComplianceParallel(
              machine,
              { ruleset, setting: s, bet, mode, seed },
              (done) => setProgress({ done: doneBase + done, total }),
            );
            doneBase += perSetting;
            setResults((prev) => [...prev, result]);
          }
        }
      } finally {
        setBusy(false);
        setProgress(null);
      }
    })();
  };

  const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
  const range = (min: number | undefined, max: number | undefined) =>
    `${min !== undefined ? pct(min) + ' 〜' : ''} ${max !== undefined ? pct(max) + ' 未満' : ''}`.trim();

  return (
    <details className="panel">
      <summary>適合試験チェック（試射試験風）</summary>
      <div className="panel-body">
        <p className="panel-note">
          保通協の出玉率基準の近似チェック。上限は完全打ち試行の最大値、下限は適当打ち試行の最小値で判定します
          （初期状態からの独立試行ウィンドウによる教材的な近似で、実際の試験手続きの再現ではありません）。
          試行は CPU コア数ぶんの Worker で並列実行され、試験中も画面は操作できます。
        </p>
        <div className="panel-controls">
          <select value={ruleset} onChange={(e) => setRuleset(e.target.value as RulesetId)} disabled={busy}>
            {Object.values(RULESETS).map((r) => (
              <option key={r.id} value={r.id}>{r.label}</option>
            ))}
          </select>
          {settings > 1 && (
            <select
              value={String(setting)}
              onChange={(e) => setSetting(e.target.value === 'all' ? 'all' : Number(e.target.value))}
              disabled={busy}
            >
              <option value="all">全設定（1〜{settings}）</option>
              {Array.from({ length: settings }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>設定{n}</option>
              ))}
            </select>
          )}
          <select value={mode} onChange={(e) => setMode(e.target.value as 'quick' | 'standard')} disabled={busy}>
            <option value="quick">クイック</option>
            <option value="standard">じっくり</option>
          </select>
          <button onClick={run} disabled={busy} data-testid="run-compliance">
            {busy
              ? progress
                ? `試験中… ${progress.done}/${progress.total}`
                : '試験中…'
              : '試験する'}
          </button>
        </div>
        {results.length > 0 && (
          <div data-testid="compliance-result">
            {multiBet && (
              <p className="panel-note">
                ※別表第五の試験は規定数ごとに固定して評価されます。実戦の規定数切替（パロンド打ち）は「スペック実測」で確認できます。
              </p>
            )}
            {results.length > 1 && (
              <p className={results.every((r) => r.pass) ? 'badge-ok' : 'badge-ng'}>
                {results.every((r) => r.pass)
                  ? multiBet
                    ? `✓ 全設定・全規定数で${RULESETS[ruleset].label}に適合`
                    : `✓ 全設定で${RULESETS[ruleset].label}に適合`
                  : multiBet
                    ? `✗ 不適合の設定・規定数があります: ${results
                        .filter((r) => !r.pass)
                        .map((r) => `設定${r.setting}${r.bet !== undefined ? `・${r.bet}枚` : ''}`)
                        .join(' / ')}`
                    : `✗ 不適合の設定があります: ${results.filter((r) => !r.pass).map((r) => `設定${r.setting}`).join('・')}`}
              </p>
            )}
            {results.map((result) => {
              const scope =
                result.bet !== undefined
                  ? `設定${result.setting}・${result.bet}枚掛け固定`
                  : `設定${result.setting}`;
              return (
              <div key={`${result.setting}-${result.bet ?? 'default'}`}>
                <p className={result.pass ? 'badge-ok' : 'badge-ng'}>
                  {result.pass
                    ? `✓ ${RULESETS[result.ruleset].label}に適合（${scope}）`
                    : `✗ ${RULESETS[result.ruleset].label}に不適合（${scope}）`}
                </p>
                <div className="table-scroll">
                  <table className="spec-table">
                    <thead>
                      <tr>
                        <th>区間</th>
                        <th>基準</th>
                        <th>適当打ち（最小〜最大）</th>
                        <th>完全打ち（最小〜最大）</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.spans.map((span) => (
                        <tr key={span.games}>
                          <td>{span.games.toLocaleString()}G × {span.naive.trials}回</td>
                          <td>{range(span.min, span.max)}</td>
                          <td>{pct(span.naive.min)} 〜 {pct(span.naive.max)}</td>
                          <td>{pct(span.perfect.min)} 〜 {pct(span.perfect.max)}</td>
                          <td className={span.pass ? 'ok' : 'ng'}>{span.pass ? '✓' : '✗'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
              );
            })}
          </div>
        )}
      </div>
    </details>
  );
}

export function LayoutPanel({ machine }: { machine: MachineDef }) {
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<LayoutReport | null>(null);

  const run = () => {
    setBusy(true);
    setTimeout(() => {
      setReport(checkLayout(machine));
      setBusy(false);
    }, 30);
  };

  return (
    <details className="panel">
      <summary>リール配列チェック（総当たり検証）</summary>
      <div className="panel-body">
        <div className="panel-controls">
          <button onClick={run} disabled={busy} data-testid="run-layout">
            {busy ? '検証中…' : '検証する'}
          </button>
        </div>
        {report && (
          <div data-testid="layout-result">
            <p className={report.ok ? 'badge-ok' : 'badge-ng'}>
              {report.ok ? '✓ 配列は全制約を満たしています' : '✗ 配列に問題があります'}
              （{report.casesChecked.toLocaleString()} ケース検証）
            </p>
            <div className="table-scroll">
              <table className="spec-table">
                <tbody>
                  <tr>
                    <td>蹴飛ばし違反（非成立役の入賞）</td>
                    <td className={report.kickViolations === 0 ? 'ok' : 'ng'}>{report.kickViolations}</td>
                  </tr>
                  <tr>
                    <td>リプレイ取りこぼし</td>
                    <td className={report.replayMisses === 0 ? 'ok' : 'ng'}>{report.replayMisses}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div className="table-scroll">
              <table className="spec-table">
                <thead>
                  <tr>
                    <th>役</th>
                    <th>宣言</th>
                    <th>実測引き込み率</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {report.roleChecks.map((check) => (
                    <tr key={check.id}>
                      <td>{check.id}</td>
                      <td>
                        {check.declared === 'guaranteed'
                          ? 'PB=1'
                          : `目標 ${(check.declared.missable.targetRate * 100).toFixed(0)}%`}
                      </td>
                      <td>{(check.measured * 100).toFixed(1)}%</td>
                      <td className={check.ok ? 'ok' : 'ng'}>{check.ok ? '✓' : '✗'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </details>
  );
}
