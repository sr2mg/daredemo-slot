import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react';
import { availableBets, hasMultipleBets, lotteryFor, payoutFor } from '../core/bet-modes.js';
import { GameSession, initialState } from '../core/game.js';
import { playPerfect } from '../core/sim.js';
import { NavLayer } from '../core/nav.js';
import type { NavDisplay } from '../core/nav.js';
import { Xoshiro128 } from '../core/rng.js';
import type { EngineState, GameEvent, MachineDef } from '../core/types.js';
import { machines } from '../machines/index.js';
// 曲を作る画面は作曲スタジオ(bgm.html)へ一本化した。ゲーム側は試聴と BB/RB への
// 割り当てだけを持ち、スタジオ一式(タイムライン・診断・ラボ)はバンドルへ入れない。
// 作曲・編曲エンジン本体はボーナス開始時およびアイドル時に遅延ロードする。
import { loadBgmVolume } from './bgm-volume.js';
import { GuidePanel } from './guide-panel.js';
import type { SfxName } from './sfx-names.js';
import { decodeMachine, parseShareHash } from './share.js';
import { SfxPlayer } from './sfx-player.js';
import { loadStored, oneOf, saveStored, usePersistentState } from './persist.js';
import { Subboard } from './subboard.js';
import type { SubboardView } from './subboard.js';
import { PANEL_IMAGE, SYMBOL_IMAGES } from './symbol-assets.js';
import { LAMPS_ALL_ON } from './reel-gl.js';
import type { LampLevels, SymbolLook } from './reel-gl.js';
import { createCabinetView, PLAY_H, VIEW_H, VIEW_W } from './cabinet-gl.js';
import type { CabinetCameraMode, CabinetView, ControlId, DotLcdInput } from './cabinet-gl.js';
import {
  FLASH_CYCLES,
  FLASH_PERIOD_MS,
  flashLamps,
  lampsForRows,
  litRows,
  payoutSchedule,
  statusLamps,
} from './cabinet-fx.js';
import {
  ACCEL_MS,
  arrivalAt,
  isArmed,
  komaToStep,
  motorSpec,
  pushKomaAt,
  stepAt,
  stepToKoma,
  stopTargetStep,
} from './reel-motor.js';
import type { MotorCommand } from './reel-motor.js';
import { calculateLargeDisplayMetrics } from './display-mode.js';
import type { BrowserViewport } from './display-mode.js';
import { initialPlayStats, recordGameResult } from './play-stats.js';
import type { PlayStats } from './play-stats.js';
import { DataLampBar, SlumpCard } from './data-counter.js';
import type { StatusChipItem } from './data-counter.js';
import './slot-page.css';

/**
 * プレイヤー画面（docs/design/05-config-schema.md WebUI 構成）。
 * リールはステッピングモーターの整数ステップで回す（reel-motor.ts: 回転開始時刻からの
 * 経過時間 → ステップ位置の純関数）。押下時刻のステップ位置から「次に基準段（下段）へ整列する
 * コマ」を pushPosition としてコアの GameSession に渡す（決定論的量子化。docs/design/03）。
 * 描画は同じ軌道を rAF で標本化するだけで、量子化に関与しない。
 * 操作: Space = レバー / J・K・L = 左・中・右停止（ボタンクリックも可）
 */

/** 停止時のバウンド（励磁保持に入った回転子の減衰振動。行き過ぎて戻る量と時間。「ガチッ」の感触） */
const BOUNCE_KOMA = 0.16;
const BOUNCE_MS = 110;
/** ウエイト: 前ゲームのリール始動からこの時間が経つまで次のリールは回らない（実機は 4.1 秒） */
const WAIT_MS = 4100;
const INITIAL_CREDIT = 1000;
const REPOSITORY_URL = 'https://github.com/sr2mg/daredemo-slot';

const SYMBOL_VIEW: Record<string, { text: string; className: string }> = {
  seven_red: { text: '７', className: 'sym-seven' },
  bar: { text: 'BAR', className: 'sym-bar' },
  bell: { text: 'ベル（フォルダ）', className: 'sym-bell' },
  replay: { text: 'リプレイ（ごみ箱）', className: 'sym-replay' },
  cherry: { text: '🍒', className: 'sym-cherry' },
  // 役IDは互換性のため melon のまま、図柄はPCモチーフの地球儀にリニューアル
  melon: { text: 'スイカ役（地球儀）', className: 'sym-melon' },
  // 非入賞のブランクは「何のファイルか分からない」汎用EXE図柄
  blank: { text: '謎EXE', className: 'sym-blank' },
};

const ROLE_NAME: Record<string, string> = {
  replay: 'リプレイ',
  bell: 'ベル',
  bell_L: 'ベル',
  bell_C: 'ベル',
  bell_R: 'ベル',
  bell_weak: 'こぼしベル',
  cherry: 'チェリー',
  melon: 'スイカ',
  rt_in: 'RT突入役',
  bb_red: 'BIG BONUS',
  rb: 'REGULAR BONUS',
  sb_kin: 'シングル',
};

function roleLabel(machine: MachineDef, id: string, bet?: number): string {
  const name = ROLE_NAME[id] ?? id;
  const role = machine.roles.find((r) => r.id === id);
  if (!role || role.kind === 'replay') return name;
  const payout = payoutFor(machine, role, bet);
  return payout > 0 ? `${name} ${payout}枚` : name;
}

/** 強制フラグ選択の特殊値（教材モード用） */
const FORCE_PURE_MISS = 'PURE_MISS';

/** カスタム機種の localStorage キー */
const CUSTOM_KEY = 'daredemo.customMachines.v1';
/** 最後に遊んでいた機種名（再訪時に同じ台へ座り直す） */
const MACHINE_KEY = 'daredemo.machine.v1';
/** 大画面モード。モニターを使う人は再訪時も同じ表示にする */
const LARGE_DISPLAY_KEY = 'daredemo.largeDisplay.v1';

const LazyEditorPanel = lazy(() =>
  import('./editor.js').then((m) => ({ default: m.EditorPanel })),
);
const LazySoundTestPanel = lazy(() =>
  import('./sound-test.js').then((m) => ({ default: m.SoundTestPanel })),
);
const LazyBgmAssignPanel = lazy(() =>
  import('./bgm-assign-panel.js').then((m) => ({ default: m.BgmAssignPanel })),
);
const LazySfxDesignerPanel = lazy(() =>
  import('./sfx-designer.js').then((m) => ({ default: m.SfxDesignerPanel })),
);
const LazyLabPanels = lazy(() =>
  import('./panels.js').then((m) => ({
    default: ({ machine }: { machine: MachineDef }) => (
      <>
        <m.SpecPanel key={`spec-${machine.name}`} machine={machine} />
        <m.LayoutPanel key={`layout-${machine.name}`} machine={machine} />
        <m.CompliancePanel key={`comp-${machine.name}`} machine={machine} />
      </>
    ),
  })),
);

let bgmEnginePromise: Promise<{
  compose: typeof import('../core/music/compose.js').compose;
  bgmCacheKey: typeof import('../audio/render.js').bgmCacheKey;
  renderComposedBgm: typeof import('../audio/render.js').renderComposedBgm;
  resolveAssign: typeof import('./bgm-library.js').resolveAssign;
}> | null = null;

const loadBgmEngine = () =>
  (bgmEnginePromise ??= Promise.all([
    import('../core/music/compose.js'),
    import('../audio/render.js'),
    import('./bgm-library.js'),
  ]).then(([c, r, l]) => ({
    compose: c.compose,
    bgmCacheKey: r.bgmCacheKey,
    renderComposedBgm: r.renderComposedBgm,
    resolveAssign: l.resolveAssign,
  })));

/** ツールタブ。遊ぶ場所（筐体）は左ステージに常時表示し、道具は右ドックで役割別に分ける */
type TabId = 'play' | 'sound' | 'build' | 'lab';
const TAB_KEY = 'daredemo.activeTab.v1';
const CAMERA_KEY = 'daredemo.cameraMode.v1';
const TABS: readonly { id: TabId; label: string }[] = [
  { id: 'play', label: 'プレイ' },
  { id: 'sound', label: 'サウンド' },
  { id: 'build', label: '機種づくり' },
  { id: 'lab', label: '検定・実測' },
];

type LogTone = 'normal' | 'win' | 'bonus' | 'feature' | 'debug';
interface LogEntry {
  id: number;
  game: number;
  text: string;
  tone: LogTone;
}

function TabIcon({ id }: { id: TabId }) {
  switch (id) {
    case 'play':
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M3 17l6-6 4 4 8-8" />
          <path d="M14 7h7v7" />
        </svg>
      );
    case 'sound':
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M9 18V5l12-2v13" />
          <circle cx="6" cy="18" r="3" />
          <circle cx="18" cy="16" r="3" />
        </svg>
      );
    case 'build':
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L4 17l3 3 5.3-5.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2-2 2.5-2.5z" />
        </svg>
      );
    case 'lab':
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M9 3h6" />
          <path d="M10 3v6l-5 9a2 2 0 0 0 1.7 3h10.6a2 2 0 0 0 1.7-3l-5-9V3" />
        </svg>
      );
  }
}

function loadTab(): TabId {
  const v = localStorage.getItem(TAB_KEY);
  return TABS.some((t) => t.id === v) ? (v as TabId) : 'play';
}

function loadCustoms(): MachineDef[] {
  try {
    return JSON.parse(localStorage.getItem(CUSTOM_KEY) ?? '[]') as MachineDef[];
  } catch {
    return [];
  }
}

/** waiting = レバーは受け付けたがウエイト中（リールはまだ回らない。停止ボタンも効かない） */
type Phase = 'ready' | 'waiting' | 'spinning';

interface ReelView {
  /** 基準コマ番号（コアの stopPosition = 画面の下段。行番号は下から上へ 0,1,2） */
  top: number;
  stopped: boolean;
  /** モーターへの回転指令。null は回転を経ない即時配置（初期化・機種切替・即入賞） */
  motion: MotorCommand | null;
}

const freshReels = (machine: MachineDef): ReelView[] =>
  machine.strips.map(() => ({ top: 0, stopped: true, motion: null }));

function readBrowserViewport(): BrowserViewport {
  const viewport = window.visualViewport;
  return {
    width: Math.round(viewport?.width ?? document.documentElement.clientWidth ?? window.innerWidth),
    height: Math.round(viewport?.height ?? document.documentElement.clientHeight ?? window.innerHeight),
    devicePixelRatio: window.devicePixelRatio || 1,
  };
}

/** Chrome のアドレスバー等を除いた、実際にページが使える領域へ追従する */
function useBrowserViewport(): BrowserViewport {
  const [viewport, setViewport] = useState<BrowserViewport>(readBrowserViewport);

  useEffect(() => {
    let frame = 0;
    const update = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => setViewport(readBrowserViewport()));
    };
    const visualViewport = window.visualViewport;
    window.addEventListener('resize', update);
    visualViewport?.addEventListener('resize', update);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', update);
      visualViewport?.removeEventListener('resize', update);
    };
  }, []);

  return viewport;
}

interface ReelDriverProps {
  /** 筐体ビュー。WebGL が使えない・まだ作られていない間は null */
  view: CabinetView | null;
  reel: number;
  frames: number;
  /** 停止時の基準コマ番号（コアの stopPosition = 画面の下段） */
  top: number;
  /** モーターへの回転指令（親が作り、押下の量子化にも同じ指令を使う）。null は即時配置 */
  motion: MotorCommand | null;
  /** 上・中・下段のバックライト光量（1 = 通常点灯）。入賞ライン強調などの演出口 */
  lamps: LampLevels;
}

const symbolLook = (symbol: string): SymbolLook => {
  const view = SYMBOL_VIEW[symbol];
  const color = view?.className === 'sym-seven' ? '#d32f2f' : view?.className === 'sym-bar' ? '#111' : '#333';
  return { text: view?.text ?? symbol, color };
};

/**
 * リール 1 本の駆動。描くのは筐体ビュー（cabinet-gl.ts）で、ここは「いまのコマ位置」を渡すだけ。
 * アニメーションは rAF でビューに直接コマ位置を渡し、React の再レンダリングを毎フレーム走らせない。
 * - 回転はモーターモデル（reel-motor.ts）の軌道を毎フレーム標本化する: 直線加速 → 80rpm の定速
 * - 実機準拠の下流れ: コマ番号が進む（滑る）方向のコマは画面の上から入ってくる。
 *   コアの stopPosition は下段なので、正面には常に stopPosition + 1 の面を合わせる（reel-gl.ts）
 * - 停止は目標ステップまで定速のまま進んで励磁保持（滑り 0〜4 コマ + 整列で最大 119 ステップ
 *   ≒ 186ms。実機の停止許容 190ms と整合）、回転方向へ微バウンドして着地
 * - 初期化・機種切り替え・即入賞（motion = null）は即座に合わせる
 */
function ReelDriver({ view, reel, frames, top, motion, lamps }: ReelDriverProps) {
  const spec = useMemo(() => motorSpec(frames), [frames]);

  useEffect(() => {
    view?.setReelLamps(reel, lamps);
  }, [view, reel, lamps]);

  useEffect(() => {
    if (!view) return;
    const apply = (p: number) => view.setKoma(reel, p);
    let raf = 0;

    // 回転を経ない配置
    if (motion === null) {
      apply(top);
      return;
    }

    // 自由回転: 軌道を標本化するだけ（位置の状態を持たない。押下の量子化も同じ軌道を見る）
    if (motion.targetStep === null) {
      const tick = (now: number) => {
        apply(stepToKoma(stepAt(spec, motion, now)));
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
      return () => cancelAnimationFrame(raf);
    }

    // 停止: 目標ステップまで同じ軌道で進み（実機は減速せず止まる）、到達後にバウンド
    const stopping = { ...motion, targetStep: motion.targetStep };
    const landAt = arrivalAt(spec, stopping);
    let settled = false;
    const finish = () => {
      settled = true;
      apply(top);
    };
    const tick = (now: number) => {
      if (now < landAt) {
        apply(stepToKoma(stepAt(spec, stopping, now)));
        raf = requestAnimationFrame(tick);
        return;
      }
      const bt = now - landAt;
      if (bt < BOUNCE_MS) {
        const k = bt / BOUNCE_MS;
        apply(top + BOUNCE_KOMA * Math.sin(Math.PI * k) * (1 - k)); // 減衰 1 往復
        raf = requestAnimationFrame(tick);
        return;
      }
      finish();
    };
    raf = requestAnimationFrame(tick);
    // タブが非表示だと rAF が止まり滑り込みが完了しない。タイマーで最終位置に確定させる
    const fallback = window.setTimeout(
      () => {
        if (!settled) finish();
      },
      Math.max(0, landAt - performance.now()) + BOUNCE_MS + 100,
    );
    return () => {
      // 途中で次のゲームが始まったら最終位置に確定させてから回す
      cancelAnimationFrame(raf);
      window.clearTimeout(fallback);
      finish();
    };
  }, [view, reel, motion, top, spec]);

  return null;
}

export function App() {
  const [customs, setCustoms] = useState<MachineDef[]>(loadCustoms);
  const [machine, setMachine] = useState<MachineDef>(machines[0]!);
  const [engine, setEngine] = useState<EngineState>(() => initialState(machines[0]!));
  const [credit, setCredit] = useState(INITIAL_CREDIT);
  const [phase, setPhase] = useState<Phase>('ready');
  /** リールが定速に達しストップボタンが有効か（表示用。判定は押下時刻から決定論的に行う） */
  const [armed, setArmed] = useState(false);
  const [reels, setReels] = useState<ReelView[]>(() => freshReels(machines[0]!));
  const [lastEvent, setLastEvent] = useState<GameEvent | null>(null);
  const [log, setLog] = useState<LogEntry[]>([]);
  const logSeqRef = useRef(0);
  const [playStats, setPlayStats] = useState<PlayStats>(initialPlayStats);
  const playStatsRef = useRef(playStats);
  playStatsRef.current = playStats;
  const [debug, setDebug] = usePersistentState('daredemo.debugMode.v1', false, oneOf(true, false));
  const [largeDisplay, setLargeDisplay] = usePersistentState(LARGE_DISPLAY_KEY, false, oneOf(true, false));
  const browserViewport = useBrowserViewport();
  const largeDisplayMetrics = useMemo(
    () => calculateLargeDisplayMetrics(browserViewport),
    [browserViewport],
  );
  const largeDisplayStyle = useMemo(
    () =>
      ({
        '--large-cell-h': `${largeDisplayMetrics.cellHeight}px`,
        '--large-reel-w': `${largeDisplayMetrics.reelWidth}px`,
        '--large-panel-w': `${largeDisplayMetrics.panelWidth}px`,
        '--large-app-w': `${largeDisplayMetrics.appWidth}px`,
      }) as CSSProperties,
    [largeDisplayMetrics],
  );
  const [forceSel, setForceSel] = useState('');
  /** 即入賞（教材モード）の対象ボーナス */
  const [instantSel, setInstantSel] = useState(() => machines[0]!.bonuses[0]?.id ?? '');
  /** 告知演出: なし（リーチ目を自力で探す）/ フラグ成立で点灯 / 放出可能で点灯 */
  const [noticeMode, setNoticeMode] = usePersistentState<'none' | 'flag' | 'release'>(
    'daredemo.noticeMode.v1',
    'none',
    oneOf('none', 'flag', 'release'),
  );
  /** ボーナス開始フラッシュのトリガー（インクリメントで再生） */
  const [flashKey, setFlashKey] = useState(0);
  /** 確定フラッシュ中のリールランプの明滅位相。null = フラッシュ中でない */
  const [flashOn, setFlashOn] = useState<boolean | null>(null);
  /** 全停止後に点灯させる段（リールごとの行集合）。null = 全段点灯。次のレバーで解除 */
  const [litRowsByReel, setLitRowsByReel] = useState<ReadonlySet<number>[] | null>(null);
  /** WIN 表示。払い出しを 1 枚ずつ刻むので event.payout とは別に持つ */
  const [winShown, setWinShown] = useState(0);
  /** 刻み中の払い出し（タイマーと未加算枚数）。レバーで残りを一括加算して打ち切る */
  const payoutRef = useRef<{ timers: number[]; remaining: number } | null>(null);
  /** 効果音（OPLL/YM2413 実装 = emu2413）。AudioContext は初回操作時に生成 */
  const sfxRef = useRef<SfxPlayer | null>(null);
  if (sfxRef.current === null) sfxRef.current = new SfxPlayer();
  const [sfxOn, setSfxOn] = useState(() => sfxRef.current!.enabled);
  /** BET 済みか（演出用。クレジットの投入自体はレバー ON 時に行われる） */
  const [betDone, setBetDone] = useState(false);
  const betDoneRef = useRef(betDone);
  betDoneRef.current = betDone;
  /** 複数規定数機種で選択中の規定数 */
  const [selectedBet, setSelectedBet] = useState<number>(() => machines[0]!.bet);
  const selectedBetRef = useRef(selectedBet);
  selectedBetRef.current = selectedBet;
  const [navDisplay, setNavDisplay] = useState<NavDisplay | null>(null);
  const [atRemaining, setAtRemaining] = useState<number | null>(null);
  /** サブ基板演出層（示唆・煽り）。NavLayer と同じく読み取り専用でメインに干渉しない */
  const subRef = useRef<Subboard | null>(null);
  if (subRef.current === null) subRef.current = new Subboard(machines[0]!, Date.now() >>> 0);
  const [subView, setSubView] = useState<SubboardView>(() => subRef.current!.snapshot());
  const [subFxOn, setSubFxOn] = usePersistentState('daredemo.subFx.v1', true, oneOf(true, false));
  const subFxOnRef = useRef(subFxOn);
  subFxOnRef.current = subFxOn;
  /** サブ基板モード（教材モードの覗き見用） */
  const [atMode, setAtMode] = useState<string | null>(null);
  /** 'random' = 設定を隠してランダムに座る（設定推測の遊び。教材モードで正体が見える） */
  const [settingSel, setSettingSel] = usePersistentState<'random' | number>(
    'daredemo.settingSel.v1',
    'random',
    (v): v is 'random' | number => v === 'random' || (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 6),
  );
  const [tab, setTab] = useState<TabId>(loadTab);
  const [visitedTabs, setVisitedTabs] = useState<ReadonlySet<TabId>>(() => new Set([loadTab()]));

  /**
   * 筐体の立体表示（cabinet-gl.ts）。操作の受け口は DOM のボタンのままで、透明にしたボタンを
   * 立体のボタンが映る位置へビューが重ねる。WebGL が使えない環境では従来の平面表示にする
   */
  const stageRef = useRef<HTMLDivElement | null>(null);
  const anchorsRef = useRef<Partial<Record<ControlId, HTMLElement>>>({});
  const [cabinetView, setCabinetView] = useState<CabinetView | null>(null);
  const cabinetViewRef = useRef<CabinetView | null>(null);
  cabinetViewRef.current = cabinetView;
  const [cameraMode, setCameraMode] = useState<CabinetCameraMode>(() =>
    loadStored<CabinetCameraMode>(CAMERA_KEY, 'full', oneOf('full', 'play', 'focus')),
  );
  const [glUnavailable, setGlUnavailable] = useState(false);
  const anchorRef = useCallback(
    (id: ControlId) => (element: HTMLElement | null) => {
      if (element) anchorsRef.current[id] = element;
      else delete anchorsRef.current[id];
    },
    [],
  );

  useEffect(() => {
    const host = stageRef.current;
    if (!host) return;
    let view: CabinetView;
    try {
      view = createCabinetView(host, { lookOf: symbolLook, panelImage: PANEL_IMAGE, anchors: anchorsRef.current });
    } catch (error) {
      console.warn('WebGL cabinet unavailable; falling back to the flat layout', error);
      setGlUnavailable(true);
      return;
    }
    setCabinetView(view);
    (window as unknown as { __daredemoCabinet?: CabinetView }).__daredemoCabinet = view;
    return () => {
      delete (window as unknown as { __daredemoCabinet?: CabinetView }).__daredemoCabinet;
      view.dispose();
      setCabinetView(null);
    };
  }, []);

  useEffect(() => {
    cabinetView?.setCameraMode(cameraMode);
    if (cameraMode !== 'inspect') saveStored(CAMERA_KEY, cameraMode);
  }, [cabinetView, cameraMode]);

  useEffect(() => {
    cabinetView?.setStrips(machine.strips);
  }, [cabinetView, machine]);

  const selectTab = useCallback((next: TabId) => {
    setTab(next);
    setVisitedTabs((prev) => (prev.has(next) ? prev : new Set([...prev, next])));
    try {
      localStorage.setItem(TAB_KEY, next);
    } catch {
      // 保存できなくても切り替えには支障なし
    }
  }, []);

  /** ビルトイン + カスタム（同名カスタムはビルトインを上書き） */
  const allMachines = useMemo(() => {
    const customNames = new Set(customs.map((c) => c.name));
    return [...machines.filter((m) => !customNames.has(m.name)), ...customs];
  }, [customs]);

  const rngRef = useRef(new Xoshiro128(Date.now() >>> 0));
  const sessionRef = useRef<GameSession | null>(null);
  const navRef = useRef<NavLayer | null>(machines[0]!.nav ? new NavLayer(machines[0]!, Date.now() >>> 0) : null);
  const machineRef = useRef(machine);
  machineRef.current = machine;
  const reelsRef = useRef(reels);
  reelsRef.current = reels;
  const engineRef = useRef(engine);
  engineRef.current = engine;
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const creditRef = useRef(credit);
  creditRef.current = credit;
  const forceSelRef = useRef(forceSel);
  forceSelRef.current = forceSel;
  const settingSelRef = useRef(settingSel);
  settingSelRef.current = settingSel;
  const noticeModeRef = useRef(noticeMode);
  noticeModeRef.current = noticeMode;

  /** 前回リールが回り始めた時刻（performance.now）。ウエイトの起点 */
  const lastSpinStartRef = useRef(-Infinity);

  const pushLog = useCallback((text: string, tone: LogTone = 'normal', gameOverride?: number) => {
    logSeqRef.current += 1;
    const id = logSeqRef.current;
    const game = gameOverride ?? playStatsRef.current.totalGames;
    setLog((prev) => [{ id, game, text, tone }, ...prev].slice(0, 12));
  }, []);

  /**
   * 効果音の再生入口。割り当て（自作 or プリセット）の解決とレンダリングは
   * SfxPlayer が起動時・割り当て変更時に済ませているので、ここは鳴らすだけ
   */
  const playSfx = useCallback((name: SfxName) => {
    sfxRef.current?.play(name);
  }, []);

  /** 刻み中の払い出しを打ち切る。flush なら残りを一括加算（レバー）、そうでなければ捨てる（機種切替） */
  const stopPayout = useCallback((flush: boolean) => {
    const cur = payoutRef.current;
    if (!cur) return;
    payoutRef.current = null;
    for (const t of cur.timers) window.clearTimeout(t);
    if (flush && cur.remaining > 0) {
      // レバーのクレジット判定は creditRef を同期的に読むので、state と一緒に ref も進める
      creditRef.current += cur.remaining;
      setCredit((c) => c + cur.remaining);
      setWinShown((w) => w + cur.remaining);
    }
  }, []);

  /**
   * 払い出しを 1 枚ずつ刻む（cabinet-fx.payoutSchedule）。クレジットと WIN がコイン音の拍で進み、
   * 音は 8 枚ごとに頭出しする。coinSfx が null（ファンファーレが払い出し音を消した）なら数字だけ進む
   */
  const startPayout = useCallback((payout: number, coinSfx: SfxName | null) => {
    const plan = payoutSchedule(payout);
    if (plan.coinAtMs.length === 0) return;
    const state = { timers: [] as number[], remaining: payout };
    payoutRef.current = state;
    for (const at of plan.coinAtMs) {
      state.timers.push(
        window.setTimeout(() => {
          state.remaining -= 1;
          setCredit((c) => c + 1);
          setWinShown((w) => w + 1);
          if (state.remaining === 0 && payoutRef.current === state) payoutRef.current = null;
        }, at),
      );
    }
    if (coinSfx) {
      // 1 回目は精算時のバッチ（優先度順の直列化）に含まれているので 2 回目以降だけ
      for (const at of plan.sfxAtMs.slice(1)) {
        state.timers.push(window.setTimeout(() => sfxRef.current?.play(coinSfx), at));
      }
    }
  }, []);

  // 確定フラッシュ: ファンファーレに合わせてリールのバックライトを明滅させる
  useEffect(() => {
    if (flashKey === 0) return;
    let on = true;
    let count = 0;
    setFlashOn(true);
    const id = window.setInterval(() => {
      on = !on;
      count += 1;
      if (count >= FLASH_CYCLES * 2) {
        window.clearInterval(id);
        setFlashOn(null);
        return;
      }
      setFlashOn(on);
    }, FLASH_PERIOD_MS);
    return () => {
      window.clearInterval(id);
      setFlashOn(null);
    };
  }, [flashKey]);

  /** リールごとのバックライト。フラッシュ中は全段明滅、停止後は入賞ラインの段だけ点灯 */
  const reelLamps = useMemo<LampLevels[]>(
    () =>
      machine.strips.map((_, reel) =>
        flashOn !== null ? flashLamps(flashOn) : lampsForRows(litRowsByReel?.[reel] ?? null),
      ),
    [machine, flashOn, litRowsByReel],
  );

  const applyMachine = useCallback((next: MachineDef, sel?: 'random' | number) => {
    const settings = next.lottery.settings ?? 1;
    const choice = sel ?? settingSelRef.current;
    const setting = choice === 'random' ? 1 + Math.floor(Math.random() * settings) : choice;
    sessionRef.current = null;
    stopPayout(false); // クレジットは初期値に戻すので刻みの残りは捨てる
    navRef.current = next.nav ? new NavLayer(next, Date.now() >>> 0) : null;
    subRef.current = new Subboard(next, Date.now() >>> 0);
    setSubView(subRef.current.snapshot());
    setMachine(next);
    setEngine(initialState(next, setting));
    setCredit(INITIAL_CREDIT);
    setWinShown(0);
    setLitRowsByReel(null);
    setPhase('ready');
    setReels(freshReels(next));
    setLastEvent(null);
    setLog([]);
    setPlayStats(initialPlayStats());
    setForceSel('');
    setInstantSel(next.bonuses[0]?.id ?? '');
    setNavDisplay(null);
    setAtRemaining(null);
    setAtMode(next.nav ? (navRef.current?.atMode ?? null) : null);
    setBetDone(false);
    setSelectedBet(next.bet);
    sfxRef.current?.stopBgm();
    saveStored(MACHINE_KEY, next.name); // 再訪時に同じ台へ座り直す
  }, [stopPayout]);

  const allMachinesRef = useRef(allMachines);
  allMachinesRef.current = allMachines;

  // 前回遊んでいた機種へ座り直す（共有リンクで開いた場合はそちらを優先）
  useEffect(() => {
    if (parseShareHash(location.hash)) return;
    const saved = loadStored(MACHINE_KEY, '', (v): v is string => typeof v === 'string');
    if (saved === '' || saved === machines[0]!.name) return;
    const next = allMachinesRef.current.find((m) => m.name === saved);
    if (next) applyMachine(next);
  }, [applyMachine]);

  const selectMachine = useCallback(
    (name: string) => {
      const next = allMachinesRef.current.find((m) => m.name === name);
      if (next) applyMachine(next);
    },
    [applyMachine],
  );

  /** エディタからの保存: カスタム機種として永続化し、そのままプレイ */
  const saveCustom = useCallback(
    (def: MachineDef) => {
      setCustoms((prev) => {
        const next = [...prev.filter((c) => c.name !== def.name), def];
        try {
          localStorage.setItem(CUSTOM_KEY, JSON.stringify(next));
        } catch {
          // 容量超過等は保存失敗しても遊べるようにする
        }
        return next;
      });
      applyMachine(def);
    },
    [applyMachine],
  );

  const lastPointerFireRef = useRef<Partial<Record<string, number>>>({});
  const bindInstantControl = useCallback(
    (id: string, action: () => void, hapticMs = 8) => ({
      onPointerDown: (e: ReactPointerEvent<HTMLButtonElement>) => {
        if (!e.isPrimary || e.button !== 0 || e.currentTarget.disabled) return;
        lastPointerFireRef.current[id] = performance.now();
        if (e.pointerType === 'touch') {
          try {
            navigator.vibrate?.(hapticMs);
          } catch {
            // 触覚 API 非対応・拒否時は無視
          }
        }
        action();
      },
      onClick: () => {
        if (performance.now() - (lastPointerFireRef.current[id] ?? -Infinity) < 500) return;
        action();
      },
    }),
    [],
  );

  /** BET（演出）。現在選択中の規定数で BET 済み表示にする */
  const pressBet = useCallback(() => {
    if (phaseRef.current !== 'ready' || betDoneRef.current) return;
    if (engineRef.current.pendingRebet) return; // 再遊技は自動ベット
    playSfx('bet');
    const currentBet =
      engineRef.current.base.type === 'bonus' ? machineRef.current.bet : selectedBetRef.current;
    const animId: ControlId =
      currentBet === 1 && hasMultipleBets(machineRef.current) ? 'oneBet' : 'bet';
    cabinetViewRef.current?.press(animId);
    betDoneRef.current = true;
    setBetDone(true);
  }, [playSfx]);

  /** 規定数（1〜3枚掛け）切替。複数規定数機種で再遊技待ち・ボーナス中でない待機中のみ有効 */
  const selectBetMode = useCallback(
    (bet: number) => {
      if (
        phaseRef.current !== 'ready' ||
        engineRef.current.pendingRebet ||
        engineRef.current.base.type === 'bonus'
      ) {
        return;
      }
      if (!availableBets(machineRef.current).includes(bet)) return;
      if (selectedBetRef.current === bet && betDoneRef.current) return;
      selectedBetRef.current = bet;
      setSelectedBet(bet);
      betDoneRef.current = true;
      setBetDone(true);
      cabinetViewRef.current?.press(bet === 1 ? 'oneBet' : 'bet');
      playSfx('bet');
    },
    [playSfx],
  );

  /** 3D 筐体の MAX BET ボタン。複数規定数機種では最大規定数への切替＋BET を兼ねる（ボーナス中は既定規定数の BET） */
  const pressMaxBet = useCallback(() => {
    const choices = availableBets(machineRef.current);
    if (choices.length > 1 && engineRef.current.base.type !== 'bonus') {
      selectBetMode(Math.max(...choices));
    } else {
      pressBet();
    }
  }, [pressBet, selectBetMode]);

  /** 3D 筐体の 1 BET ボタン */
  const pressOneBet = useCallback(() => {
    selectBetMode(1);
  }, [selectBetMode]);

  const pullLever = useCallback(() => {
    if (phaseRef.current !== 'ready' || sessionRef.current !== null) return;
    stopPayout(true); // 払い出しの刻みが残っていれば一括で入れてから次ゲーム
    // 強制フラグ（教材モード）: 次の 1 ゲームだけ抽選を上書き
    const sel = forceSelRef.current;
    const forceFlags = sel === '' ? undefined : sel === FORCE_PURE_MISS ? [] : sel.split('+');
    const session = new GameSession(
      machineRef.current,
      engineRef.current,
      rngRef.current,
      undefined,
      forceFlags,
      selectedBetRef.current,
    );
    if (session.bet > creditRef.current) {
      playSfx('error'); // クレジット不足 = 操作拒否
      return;
    }
    if (sel !== '') setForceSel('');
    cabinetViewRef.current?.press('lever');
    sessionRef.current = session;
    const waitMs = Math.max(0, WAIT_MS - (performance.now() - lastSpinStartRef.current));
    // ハナビ式「遅れ」演出: ボーナス（SB 以外）かレア役（目押し必須の小役）の成立時、
    // 始動音がたまに一拍遅れる。音を変えずタイミングだけで煽る当時の手法
    // （演出のみで抽選・制御には無関係。Math.random は設定ランダム着席と同じホール側の乱数）
    const chanceUp = session.flags.some((f) => {
      const bonus = machineRef.current.bonuses.find((b) => b.id === f);
      if (bonus) return bonus.kind !== 'sb';
      const role = machineRef.current.roles.find((r) => r.id === f);
      return role !== undefined && role.kind === 'small' && role.pullIn !== 'guaranteed';
    });
    // ベット済み・再遊技はレバー音のみ、未ベットなら投入込みの連結音
    const startSfx: SfxName = betDoneRef.current || session.bet === 0 ? 'lever' : 'betLever';
    // ナビ層: 成立フラグを購読して正解を開示（AT 中のみ）。ナビ音は第 1 停止リールで聞き分ける
    const nav = navRef.current?.navFor(session.flags) ?? null;
    // サブ基板演出: 第四リール始動・カットイン抽選（読み取り専用）。予告音を返す
    const subFx = subRef.current!.onLever(session.flags);
    // レバー時の音は優先度順に直列化（操作音 → ナビ → ウエイト → 予告）
    const batch: SfxName[] = [startSfx];
    if (nav) batch.push(nav.correctFirst === 0 ? 'navLeft' : nav.correctFirst === 1 ? 'navCenter' : 'navRight');
    if (waitMs > 0) batch.push('wait');
    if (subFxOnRef.current) batch.push(...subFx.sfx);
    const fire = () => sfxRef.current?.playMany(batch);
    if (chanceUp && Math.random() < 0.25) window.setTimeout(fire, 120);
    else fire();
    setBetDone(false);
    setNavDisplay(nav);
    setSubView(subFx.view);
    setCredit((c) => c - session.bet);
    setLastEvent(null);
    setWinShown(0);
    setLitRowsByReel(null); // 入賞ラインの点灯はレバーで解除（全段点灯で回り出す）
    const startSpin = () => {
      const startAt = performance.now();
      lastSpinStartRef.current = startAt;
      // 停止中の整列ステップから加速開始。3 リール同時始動
      setReels((prev) =>
        prev.map((reel) => ({
          top: reel.top,
          stopped: false,
          motion: { startAt, startStep: komaToStep(reel.top), targetStep: null },
        })),
      );
      setPhase('spinning');
      setArmed(false);
      window.setTimeout(() => {
        if (sessionRef.current === session) setArmed(true);
      }, ACCEL_MS);
    };
    if (waitMs > 0) {
      // ウエイト: レバーは受け付け済み。待ち時間が明けてからリールが回る
      setPhase('waiting');
      window.setTimeout(() => {
        if (sessionRef.current === session) startSpin(); // 機種切替等で破棄されていたら回さない
      }, waitMs);
    } else {
      startSpin();
    }
  }, [playSfx, stopPayout]);

  /** 全リール停止後の精算と演出。通常プレイ（stopReel）と即入賞（教材モード）で共用 */
  const settleSession = useCallback(
    (session: GameSession): { state: EngineState; event: GameEvent } => {
      const { state, event } = session.finish(rngRef.current);
      sessionRef.current = null;
      stopPayout(true); // 即入賞の 2 ゲーム目など、前の刻みが残っていれば先に入れる
      setEngine(state);
      setLastEvent(event);
      setLitRowsByReel(litRows(machineRef.current, event.stops, event.betMode)); // 入賞ラインの段だけ点灯
      setPhase('ready');
      setNavDisplay(null);
      const navNotes = navRef.current?.onEvent(event) ?? [];
      setAtRemaining(navRef.current?.atRemainingGames ?? null);
      setAtMode(navRef.current?.atMode ?? null);
      // サブ基板演出: 更新後のエンジン状態とナビ層の要約を読んで示唆を確定させる
      const navInfo = navRef.current
        ? {
            atActive: navRef.current.atActive,
            atMode: navRef.current.atMode,
            atStarted: navNotes.some((n) => n.includes('AT 突入')),
            atContinued: navNotes.some((n) => n.includes('AT 継続')),
          }
        : null;
      const subFx = subRef.current!.onSettle(event, state, navInfo);
      setSubView(subFx.view);
      const parts: string[] = [...navNotes];
      if (event.wins.length > 0) {
        parts.push(event.wins.map((w) => roleLabel(machineRef.current, w, event.betMode)).join(' / '));
      }
      if (event.lidReleased) parts.push('🔓 放出開始！');
      if (event.ctEntered) parts.push('⚡ CT 突入！目押しで取り切れ！');
      if (event.ctExited) parts.push('CT 終了');
      // SB（普通役物）は地味さが本体なので開始・終了を騒がない（実機も告知しない）
      const kindOf = (id: string) => machineRef.current.bonuses.find((b) => b.id === id)?.kind;
      const startedKind = event.bonusStarted ? kindOf(event.bonusStarted) : undefined;
      const endedKind = event.bonusEnded ? kindOf(event.bonusEnded) : undefined;
      const nextStats = recordGameResult(playStatsRef.current, {
        bet: session.bet,
        payout: event.payout,
        bonusStarted:
          event.bonusStarted && startedKind
            ? {
                id: event.bonusStarted,
                kind: startedKind,
                label: roleLabel(machineRef.current, event.bonusStarted, event.betMode),
              }
            : null,
        bonusEnded: event.bonusEnded && endedKind ? { id: event.bonusEnded, kind: endedKind } : null,
        inBonus: state.base.type === 'bonus',
      });
      playStatsRef.current = nextStats;
      setPlayStats(nextStats);
      if (event.bonusStarted && startedKind !== 'sb') {
        parts.push(`▶ ${roleLabel(machineRef.current, event.bonusStarted, event.betMode)} 開始！`);
        setFlashKey((k) => k + 1); // ボーナス確定フラッシュ
      }

      // --- 音（効果音 OPLL / BGM）。契機を集めて優先度順に直列化する（planSfxBatch の規則:
      // 告知があれば予告は鳴らさない、ファンファーレがあれば払い出しは鳴らさない） ---
      const sfx = sfxRef.current;
      const batch: SfxName[] = [];
      const bonusStart = event.bonusStarted !== null && kindOf(event.bonusStarted) !== 'sb';
      if (bonusStart) batch.push('fanfare');
      let coinSfx: SfxName | null = null;
      if (event.replayWon) batch.push('replay');
      else if (event.payout > 0) {
        // 払い出し音は状態と額で分ける。賭け枚数以下の払い出しは「勝ちに偽装された負け」なので
        // 祝福音ではなく受領の確認音だけにする（負けを勝ちに見せない）
        const inBonus = state.base.type === 'bonus' || state.ct !== null || (navRef.current?.atActive ?? false);
        coinSfx = inBonus ? 'payoutBonus' : event.payout <= session.betMode ? 'payoutLow' : 'payout';
        batch.push(coinSfx);
      }
      // クレジットは 1 枚ずつ刻む。ファンファーレが払い出し音を消すとき（planSfxBatch）は数字だけ進む
      startPayout(event.payout, bonusStart ? null : coinSfx);
      if (event.bonusEnded && kindOf(event.bonusEnded) !== 'sb') sfx?.stopBgm();
      if (event.queuedBonus && kindOf(event.queuedBonus) !== 'sb' && noticeModeRef.current === 'flag') {
        batch.push('kyuin');
      }
      if (event.lidReleased) batch.push('siren');
      if (
        event.ctEntered ||
        navNotes.some((n) => n.includes('AT 突入')) ||
        (event.rtEntered !== null && hasMultipleBets(machineRef.current))
      ) {
        batch.push('rush');
      }
      if (subFxOnRef.current) {
        parts.push(...subFx.notes);
        batch.push(...subFx.sfx); // 告知モードのキュインと重なっても planSfxBatch が 1 回にまとめる
      }
      const batchEndSec = sfx?.playMany(batch) ?? 0;
      if (bonusStart && sfx?.enabled) {
        // ファンファーレ（と同時に立った告知）が鳴り終わった直後に BGM をサビ（A の頭）から
        // イン。入口が最大の山なので曲のイントロは飛ばし、効果音はその曲のキーへ追従させる。
        // BGM 作成パネルの割り当て（自作曲 or プリセット曲）を鳴らす。通常はキャッシュ済みだが、
        // 未レンダリングならレンダリング完了後にインする（ボーナスは数十秒続くので間に合う）
        const slot = kindOf(event.bonusStarted!) === 'rb' ? 'rb' : 'bb';
        const requestedAt = performance.now();
        void (async () => {
          try {
            const { compose, bgmCacheKey, renderComposedBgm, resolveAssign } = await loadBgmEngine();
            const song = resolveAssign(slot);
            const piece = compose(song.options);
            // 2A03等の重い合成はチャンク化された非同期経路で行い、リール操作を固めない。
            const def = await renderComposedBgm(piece, song.options);
            const delay = Math.max(0, batchEndSec + 0.05 - (performance.now() - requestedAt) / 1000);
            void sfx.playComposedBgm(bgmCacheKey(song.options), def, delay, {
              startAtSec: def.loopStart,
              keyRoot: song.options.keyRoot,
              // 終止で閉じる曲を割り当てたときは巻き戻さない。
              loop: piece.ending === 'loop',
            });
          } catch {
            // 保存データ破損等。音は演出なので無音で続行する
          }
        })();
      }
      if (event.bonusEnded && kindOf(event.bonusEnded) !== 'sb') parts.push(`■ ボーナス終了`);
      if (event.rtEntered) parts.push(`RT 突入`);
      if (event.rtExited) parts.push(`RT 終了`);
      if (parts.length > 0) {
        const tone: LogTone =
          bonusStart || event.bonusEnded
            ? 'bonus'
            : event.lidReleased || event.ctEntered || event.rtEntered || navNotes.length > 0
              ? 'feature'
              : event.wins.length > 0
                ? 'win'
                : 'normal';
        pushLog(parts.join(' '), tone, nextStats.totalGames);
      }
      return { state, event };
    },
    [pushLog, startPayout, stopPayout],
  );

  const stopReel = useCallback(
    (reel: number) => {
      const session = sessionRef.current;
      if (phaseRef.current !== 'spinning' || !session) return;
      const view = reelsRef.current[reel]!;
      if (view.stopped || view.motion === null || session.stopped.some((s) => s.reel === reel)) return;
      const now = performance.now();
      // 定速到達前はボタン未点灯（実機のボタン有効化）。押しても何も起きない
      if (!isArmed(now - view.motion.startAt)) return;
      cabinetViewRef.current?.press(`stop${reel}` as ControlId);
      const spec = motorSpec(machineRef.current.frames);
      // 押下時刻の量子化: 押下ステップから次に基準段（下段）へ整列するコマ = 押下位置
      // （ここから前進 0〜4 コマに滑る）。描画の状態ではなく軌道の式から直接求める
      const pushStep = stepAt(spec, view.motion, now);
      const push = pushKomaAt(spec, pushStep);
      const stopEvent = session.stopReel(reel, push);
      const motion = { ...view.motion, targetStep: stopTargetStep(spec, pushStep, stopEvent.stopPosition) };
      // 停止音は見た目の停止（目標ステップへの到達）に合わせる。最大 119 ステップ ≒ 186ms
      const landMs = Math.max(0, arrivalAt(spec, motion) - now);
      window.setTimeout(() => playSfx('reelStop'), landMs);
      setReels((prev) =>
        prev.map((r, i) => (i === reel ? { top: stopEvent.stopPosition, stopped: true, motion } : r)),
      );
      if (session.isComplete) {
        // 精算（払い出し音・WIN 表示・BGM イン）が見た目の停止より先に走らないよう、
        // 第 3 停止の滑り込み + バウンドの着地を待つ。抽選・制御はすでに確定済みで、
        // 遅らせるのは演出だけ（この間 phase は spinning のままなので次ゲームは始まらない）
        window.setTimeout(() => {
          // 待っている間に機種切り替え等でセッションが破棄されていたら精算しない
          if (sessionRef.current === session) settleSession(session);
        }, landMs + BOUNCE_MS);
      }
    },
    [playSfx, settleSession],
  );

  /**
   * 即入賞（教材モード）: 対象ボーナスを強制成立させ、完全打ち（playPerfect）で
   * 目押しを省略して揃える。抽選・制御・精算は通常プレイと同じ経路。
   * ストック機は 1 ゲーム目で貯留に入るだけなので、蓋を強制開放して 2 ゲーム目で揃える。
   * BB 中の挙動や BGM をすぐ確認したいとき用
   */
  const instantWin = useCallback(
    (bonusId: string) => {
      if (phaseRef.current !== 'ready') return;
      const playOnce = (engine: EngineState, forceFlags: string[]) => {
        const maxBet = Math.max(...availableBets(machineRef.current));
        const session = new GameSession(
          machineRef.current,
          engine,
          rngRef.current,
          undefined,
          forceFlags,
          maxBet,
        );
        if (session.bet > creditRef.current) return null; // クレジット不足
        sessionRef.current = session;
        setBetDone(false);
        setCredit((c) => c - session.bet);
        playPerfect(session);
        // stopped は押し順（打ち分けあり）なのでリール番号で引き直す
        setReels(
          machineRef.current.strips.map((_, reel) => {
            const stop = session.stopped.find((s) => s.reel === reel)!;
            return { top: stop.stopPosition, stopped: true, motion: null };
          }),
        );
        return settleSession(session);
      };

      // 貯留済みで蓋が閉まっていたら強制開放（教材モード。放出条件の学習は蓋を見ればできる）
      let engine = engineRef.current;
      if (engine.queue.includes(bonusId) && engine.lid) {
        engine = { ...engine, lid: false, lidReleaseIn: null };
        setEngine(engine);
      }
      let result = playOnce(engine, engine.queue.includes(bonusId) ? [] : [bonusId]);
      if (result && result.event.bonusStarted !== bonusId && result.state.queue.includes(bonusId)) {
        // ストック機: 1 ゲーム目は貯留入りしただけ。蓋を開けて純ハズレの 2 ゲーム目で揃える
        const opened = { ...result.state, lid: false, lidReleaseIn: null };
        setEngine(opened);
        result = playOnce(opened, []);
      }
      if (result === null) return;
      if (result.event.bonusStarted === bonusId) {
        pushLog('⚡ 即入賞（教材モード・目押し省略）', 'debug');
      } else {
        pushLog(`⚠ 即入賞できず（${roleLabel(machineRef.current, bonusId)} を揃えられる状態ではないかも）`, 'debug');
      }
    },
    [settleSession, pushLog],
  );

  /** 強制 AT 突入（教材モード）: NavLayer を抽選を経ずに作動させる。メインの抽選には無関係 */
  const forceAt = useCallback(() => {
    if (phaseRef.current !== 'ready') return;
    const nav = navRef.current;
    if (!nav || !nav.forceAt()) return;
    setAtRemaining(nav.atRemainingGames);
    setSubView(subRef.current!.onForcedAt().view);
    playSfx('rush');
    pushLog('🎉 AT 突入！（教材モード・強制）', 'debug');
  }, [playSfx, pushLog]);

  /**
   * 強制対決（教材モード）: 蓋の解除カウンタを残り 4G に書き換え、
   * 次ゲームから対決演出（残り 3G で開始）→ 高確率（赤）→ 放出勝利の流れを通しで見せる
   */
  const forceBattle = useCallback(() => {
    if (phaseRef.current !== 'ready') return;
    const engine = engineRef.current;
    const kinds = new Map(machineRef.current.bonuses.map((b) => [b.id, b.kind]));
    if (!engine.lid || !engine.queue.some((id) => kinds.get(id) !== 'sb')) return;
    setEngine({ ...engine, lidReleaseIn: 4 });
    pushLog('⚔ 放出を残り 4G に短縮（教材モード・強制）', 'debug');
  }, [pushLog]);

  /** 強制放出ゾーン（教材モード）: 蓋を強制開放して SB 放出ゾーンの祭りを見せる */
  const forceSbZone = useCallback(() => {
    if (phaseRef.current !== 'ready') return;
    const engine = engineRef.current;
    const kinds = new Map(machineRef.current.bonuses.map((b) => [b.id, b.kind]));
    if (!engine.lid || !engine.queue.some((id) => kinds.get(id) === 'sb')) return;
    setEngine({ ...engine, lid: false, lidReleaseIn: null });
    playSfx('siren');
    pushLog('💰 蓋を強制開放（教材モード）', 'debug');
  }, [playSfx, pushLog]);

  // 効果音の事前レンダリング（WASM 取得含む。AudioContext はまだ作らない）。
  // BB/RB に割り当て済みの自作 BGM は初期描画・GLB 読込を邪魔しないようアイドル時に先行レンダリングする
  useEffect(() => {
    const sfx = sfxRef.current;
    if (!sfx) return;
    sfx.setBgmVolume(loadBgmVolume() / 100);
    void sfx.preload();

    let cancelled = false;
    let idleId: number | null = null;
    let timerId: number | null = null;
    const warmBgm = () => {
      void (async () => {
        try {
          const { compose, bgmCacheKey, renderComposedBgm, resolveAssign } = await loadBgmEngine();
          if (cancelled) return;
          await sfx.preload();
          for (const slot of ['bb', 'rb'] as const) {
            if (cancelled) return;
            const song = resolveAssign(slot);
            try {
              const piece = compose(song.options);
              const def = await renderComposedBgm(piece, song.options);
              if (cancelled) return;
              void sfx.ensureComposedBgm(bgmCacheKey(song.options), def);
            } catch {
              // 壊れた保存データはボーナス開始時にプリセットへフォールバックされる
            }
          }
        } catch {
          // 遅延読み込み失敗時はボーナス開始時に再試行される
        }
      })();
    };

    if (typeof window.requestIdleCallback === 'function') {
      timerId = window.setTimeout(() => {
        if (cancelled) return;
        idleId = window.requestIdleCallback(warmBgm, { timeout: 2500 });
      }, 1500);
    } else {
      timerId = window.setTimeout(warmBgm, 2500);
    }

    return () => {
      cancelled = true;
      if (idleId !== null && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(idleId);
      }
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, []);

  // 共有リンク（#m=...）からの機種読み込み
  useEffect(() => {
    const payload = parseShareHash(location.hash);
    if (!payload) return;
    void Promise.all([decodeMachine(payload), import('../core/validate.js')])
      .then(([def, { checkLayout, validateMachine }]) => {
        const { errors } = validateMachine(def);
        if (errors.length > 0 || !checkLayout(def).ok) throw new Error('invalid shared machine');
        // 同名の別内容カスタムがあるときは上書きせず別名にする
        const existing = loadCustoms().find((c) => c.name === def.name);
        if (existing && JSON.stringify(existing) !== JSON.stringify(def)) {
          def = { ...def, name: `${def.name}（共有）` };
        }
        saveCustom(def);
        pushLog(`🔗 共有された機種「${def.name}」を読み込みました`);
      })
      .catch(() => pushLog('共有リンクの機種を読み込めませんでした（リンクが壊れています）'))
      .finally(() => history.replaceState(null, '', location.pathname + location.search));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // キーボード操作（テキスト入力・セレクト操作中は誤爆を防ぐ。3D ボタンは除外しない）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
      ) {
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        pullLever();
      } else if (e.key === 'j') stopReel(0);
      else if (e.key === 'k') stopReel(1);
      else if (e.key === 'l') stopReel(2);
      else if (e.key === 'b') pressBet();
      else if (e.key === '1' || e.key === '2' || e.key === '3') {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        selectBetMode(Number(e.key));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pullLever, stopReel, pressBet, selectBetMode]);

  // 告知ランプ: SB 以外のボーナスがキューにあるとき、モードに応じて点灯。
  // サブ基板演出（完全告知・放出ゾーン）の点灯要求は OR で重ねる
  const bonusKinds = new Map(machine.bonuses.map((b) => [b.id, b.kind]));
  const pendingBonus = engine.queue.some((id) => bonusKinds.get(id) !== 'sb');
  const lampOn =
    (noticeMode === 'flag' ? pendingBonus : noticeMode === 'release' ? pendingBonus && !engine.lid : false) ||
    (subFxOn && subView.lamp);
  const lampRainbow = subFxOn && subView.zone?.rainbow === true;
  const betChoices = availableBets(machine);
  const multiBet = betChoices.length > 1;
  const maxBet = Math.max(...betChoices);
  const supportsOneBet = multiBet && betChoices.includes(1);
  const inBonus = engine.base.type === 'bonus';
  const betLocked = engine.pendingRebet || inBonus;
  const activeBet = engine.pendingRebet ? (engine.lastBet ?? machine.bet) : inBonus ? machine.bet : selectedBet;
  const cabinetLamps = statusLamps({ phase, betDone, pendingRebet: engine.pendingRebet, bet: activeBet });

  // 筐体ビューへ表示内容を渡す（毎レンダリング。ビュー側は次の 1 フレームにまとめて描く）
  useEffect(() => {
    let dot: DotLcdInput;
    if (engine.base.type === 'bonus') {
      const kind = bonusKinds.get(engine.base.run.bonusId);
      dot = { mode: 'bonus', label: kind === 'rb' ? 'REG BONUS! * CHANCE! *' : 'BIG BONUS! * CONGRATS! *' };
    } else if (lampOn || (subFxOn && subView.fourth?.flash)) {
      dot = { mode: 'chance', label: '!CHANCE!' };
    } else if (navDisplay !== null) {
      const navFirst: 0 | 1 | 2 = navDisplay.correctFirst === 1 ? 1 : navDisplay.correctFirst === 2 ? 2 : 0;
      dot = { mode: 'nav', navFirst };
    } else if (phase === 'spinning' || phase === 'waiting') {
      dot = { mode: 'spin' };
    } else if (lastEvent && (lastEvent.replayWon || lastEvent.payout > 0)) {
      dot = { mode: 'win', label: lastEvent.replayWon ? 'REPLAY!' : `WIN +${lastEvent.payout}` };
    } else {
      dot = { mode: 'idle', label: 'SARUDORA A-TYPE', credit };
    }
    cabinetView?.setState({
      credit,
      win: winShown,
      lamps: cabinetLamps,
      notice: lampOn ? (lampRainbow ? 'rainbow' : 'on') : 'off',
      betLit: phase === 'ready' && !engine.pendingRebet && (!betDone || (multiBet && !inBonus && selectedBet !== maxBet)),
      oneBetLit: supportsOneBet && phase === 'ready' && !betLocked && (!betDone || selectedBet !== 1),
      leverLit: cabinetLamps.start,
      stopLit: reels.map((reel) => phase === 'spinning' && armed && !reel.stopped),
      flash: flashOn,
      inBonus: engine.base.type === 'bonus',
      lowerPanelOff: flashOn === false,
      dot,
    });
  });

  const toggleSfx = useCallback((checked: boolean) => {
    setSfxOn(checked);
    sfxRef.current?.setEnabled(checked); // 自作 BGM も同じ経路なので一緒に止まる
  }, []);

  const statusChips: StatusChipItem[] = [];
  if (engine.base.type === 'bonus') {
    const run = engine.base.run;
    statusChips.push({
      text: `${roleLabel(machine, run.bonusId)} 消化中 ${run.gamesPlayed}G / 獲得 ${run.totalPayout}枚`,
      tone: 'bonus',
    });
  }
  if (engine.rt !== null) statusChips.push({ text: `RT中 ${engine.rtGames}G`, tone: 'feature' });
  if (engine.ct !== null) {
    statusChips.push({ text: `CT中 ${engine.ctGames}G / 獲得${engine.ctPayout}枚`, tone: 'feature' });
  }
  if (atRemaining !== null) statusChips.push({ text: `AT中 残り${atRemaining}G`, tone: 'feature' });
  if (debug) {
    if (engine.queue.length > 0) {
      statusChips.push({
        text: `内部中 ストック${engine.queue.length}個${engine.lid ? ` 蓋on(残${engine.lidReleaseIn ?? '?'}G)` : ' 放出可'}`,
        tone: 'debug',
      });
    }
    if (engine.mode !== null) statusChips.push({ text: `モード: ${engine.mode}`, tone: 'debug' });
    if (atMode !== null) statusChips.push({ text: `ATモード: ${atMode}`, tone: 'debug' });
  }

  const stageMood: 'idle' | 'notice' | 'bonus' | 'rush' | 'ct' | 'zone' =
    flashOn !== null || engine.base.type === 'bonus'
      ? 'bonus'
      : atRemaining !== null || (subFxOn && subView.zone?.rainbow)
        ? 'rush'
        : engine.ct !== null
          ? 'ct'
          : subFxOn && subView.zone && subView.zone.level >= 2
            ? 'zone'
            : lampOn
              ? 'notice'
              : 'idle';

  const activeFlags = sessionRef.current?.flags ?? lastEvent?.flags ?? [];
  const activeTargets = sessionRef.current?.active ?? [];
  const betKeyReady = phase === 'ready' && !betDone && !engine.pendingRebet;
  const leverKeyReady = phase === 'ready';
  const stopKeyReady = (reel: number) => phase === 'spinning' && armed && !reels[reel]!.stopped;

  return (
    <div className={`slot-app app ${largeDisplay ? 'app-large-display' : ''}`} style={largeDisplayStyle}>
      <header className="slot-topbar">
        <div className="topbar-brand">
          <span className="brand-mark" aria-hidden>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="4" width="18" height="16" rx="3" />
              <line x1="9" y1="4" x2="9" y2="20" />
              <line x1="15" y1="4" x2="15" y2="20" />
              <line x1="3" y1="12" x2="21" y2="12" opacity="0.5" />
            </svg>
          </span>
          <div className="brand-text">
            <span className="brand-title">daredemo_slot</span>
            <span className="brand-sub">内部構造シミュレータ</span>
          </div>
        </div>

        <div className="topbar-selectors">
          <select
            className="machine-select"
            value={machine.name}
            onChange={(e) => selectMachine(e.target.value)}
            disabled={phase !== 'ready'}
            data-testid="machine-select"
            aria-label="機種選択"
          >
            {allMachines.map((m) => (
              <option key={m.name} value={m.name}>
                {customs.some((c) => c.name === m.name) ? `★ ${m.name}` : m.name}
              </option>
            ))}
          </select>
          {(machine.lottery.settings ?? 1) > 1 && (
            <select
              className="setting-select"
              value={String(settingSel)}
              onChange={(e) => {
                const v = e.target.value === 'random' ? ('random' as const) : Number(e.target.value);
                setSettingSel(v);
                applyMachine(machineRef.current, v); // 設定変更 = リセット（実機同様）
              }}
              disabled={phase !== 'ready'}
              data-testid="setting-select"
              aria-label="設定"
              title="設定（ホール側の操作）。ランダムなら教材モードで正体を確認できる"
            >
              <option value="random">設定?（ランダム）</option>
              {Array.from({ length: machine.lottery.settings ?? 1 }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>
                  設定{n}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="topbar-actions">
          <button
            type="button"
            className={`topbar-btn ${sfxOn ? 'is-active' : 'is-muted'}`}
            aria-pressed={sfxOn}
            onClick={() => toggleSfx(!sfxOn)}
            data-testid="header-sfx-toggle"
            title={sfxOn ? '効果音・BGM をミュート' : '効果音・BGM をオン'}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
              {sfxOn ? (
                <>
                  <path d="M15.5 8.5a5 5 0 0 1 0 7" />
                  <path d="M18.8 5.2a9.5 9.5 0 0 1 0 13.6" />
                </>
              ) : (
                <>
                  <line x1="22" y1="9" x2="16" y2="15" />
                  <line x1="16" y1="9" x2="22" y2="15" />
                </>
              )}
            </svg>
            <span className="topbar-btn-label">{sfxOn ? '音 ON' : '音 OFF'}</span>
          </button>

          <button
            type="button"
            className={`large-display-toggle ${largeDisplay ? 'large-display-toggle-active' : ''}`}
            aria-pressed={largeDisplay}
            data-testid="large-display-toggle"
            onClick={() => setLargeDisplay(!largeDisplay)}
            title={
              largeDisplay
                ? `表示領域 ${browserViewport.width}×${browserViewport.height} CSS px / 実描画 ${largeDisplayMetrics.physicalWidth}×${largeDisplayMetrics.physicalHeight} px / リール1コマ ${largeDisplayMetrics.cellHeight}px`
                : '表示領域に合わせて筐体を大きくシアター表示します'
            }
          >
            {largeDisplay ? `↙ 通常 (${largeDisplayMetrics.scale.toFixed(1)}×)` : '⛶ 大画面'}
          </button>

          <a className="topbar-btn" href="bgm.html" target="_blank" rel="noreferrer" title="作曲スタジオを別タブで開く">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M9 18V5l12-2v13" />
              <circle cx="6" cy="18" r="3" />
              <circle cx="18" cy="16" r="3" />
            </svg>
            <span className="topbar-btn-label">作曲スタジオ</span>
          </a>

          <a className="topbar-btn" href={REPOSITORY_URL} target="_blank" rel="noreferrer" title="GitHub リポジトリ">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
              <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z" />
            </svg>
            <span className="topbar-btn-label">GitHub</span>
          </a>
        </div>
      </header>

      <div className="slot-workspace">
        <section className={`stage-pane ${multiBet ? 'has-bet-modes' : ''}`} data-mood={stageMood} data-camera={cameraMode}>
          <DataLampBar stats={playStats} statusChips={statusChips} />

          <div className={`cabinet stage-cabinet-wrap ${glUnavailable ? '' : 'cabinet-gl'}`}>
            {flashKey > 0 && <div key={flashKey} className="bonus-flash" aria-hidden />}
            {subFxOn && subView.cutin && (
              <div key={subView.cutin.key} className="cutin" data-testid="cutin" aria-hidden>
                {subView.cutin.text}
              </div>
            )}

            <div className="stage-hud-corner">
              <span
                className={`notice-lamp ${lampOn ? 'lamp-on' : ''} ${lampRainbow ? 'lamp-rainbow' : ''} ${glUnavailable ? '' : 'gl-mirrored'}`}
                data-testid="notice-lamp"
                title="告知ランプ"
              />
              {subFxOn && subView.fourth && (
                <span
                  className="fourth-reel"
                  data-testid="fourth-reel"
                  title="第四リール（演出専用）: 図柄は成立役に正直 / 点滅はチャンス / 成立役との矛盾はボーナス確定 / ボーナス図柄停止で完全告知"
                >
                  {subView.fourth.symbol === null ? (
                    <span className="fourth-roll" aria-hidden>
                      {['seven_red', 'bell', 'replay', 'blank', 'seven_red', 'bell', 'replay', 'blank'].map(
                        (s, i) => {
                          const v = SYMBOL_VIEW[s]!;
                          return (
                            <span key={i} className={`fourth-cell ${v.className}`}>
                              {v.text}
                            </span>
                          );
                        },
                      )}
                    </span>
                  ) : (
                    (() => {
                      const v = SYMBOL_VIEW[subView.fourth.symbol] ?? { text: subView.fourth.symbol, className: '' };
                      const img = SYMBOL_IMAGES[subView.fourth.symbol];
                      return (
                        <span className={`fourth-cell ${v.className} ${subView.fourth.flash ? 'fourth-flash' : ''}`}>
                          {img ? <img className="cell-img" src={img} alt={v.text} /> : v.text}
                        </span>
                      );
                    })()
                  )}
                </span>
              )}
              {subFxOn && subView.stage && (
                <span className="stage-badge" data-stage={subView.stage.id} data-testid="stage-badge">
                  {subView.stage.label}
                </span>
              )}
            </div>

            <div className="stage-hud-banners">
              {subFxOn && subView.zone && (
                <div
                  className={`zone-banner zone-l${subView.zone.level} ${subView.zone.rainbow ? 'zone-rainbow' : ''}`}
                  data-testid="zone-banner"
                >
                  {subView.zone.label}
                </div>
              )}
              {subFxOn && subView.battle && (
                <div className="battle-banner" data-testid="battle-banner">
                  {subView.battle.label}
                </div>
              )}
              {navDisplay && (
                <div className="nav-banner" data-testid="nav-banner">
                  ナビ: 🦁 {['左', '中', '右'][navDisplay.correctFirst]}から狩れ！
                </div>
              )}
            </div>

            {!glUnavailable && (
              <div className="stage-camera-bar" role="group" aria-label="カメラ視点切替">
                {(
                  [
                    ['full', '全体'],
                    ['play', 'ズーム'],
                    ['focus', 'プレイ特化'],
                    ['inspect', '3D鑑賞'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={`stage-camera-btn ${cameraMode === id ? 'is-active' : ''}`}
                    aria-pressed={cameraMode === id}
                    data-testid={`camera-mode-${id}`}
                    onClick={() => setCameraMode(id)}
                    title={
                      id === 'inspect'
                        ? 'ドラッグで回転・ホイールで拡大して3D筐体を鑑賞'
                        : id === 'focus'
                          ? 'ドット液晶・電飾演出・リールを正面寄りで最大化＆ハイコントラスト表示'
                          : id === 'play'
                            ? 'リール窓と操作部を拡大して目押ししやすく表示'
                            : '実機475×810mmの全貌を表示'
                    }
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}

            {/* 筐体。WebGL が使えるときは立体で描き、下の DOM（ランプ・ボタン・カウンター）は
                操作の受け口と読み上げ用に透明のまま重ねる。使えないときは DOM をそのまま見せる */}
            <div
              className="cabinet-crop"
              style={{ '--cab-view-w': VIEW_W, '--cab-view-h': VIEW_H, '--cab-play-h': PLAY_H } as CSSProperties}
            >
              <div
                className={`cabinet-stage ${glUnavailable ? 'cabinet-stage-flat' : `cabinet-stage-gl${cameraMode === 'inspect' ? ' cabinet-inspecting' : ''}`}`}
                ref={stageRef}
              >
                {PANEL_IMAGE && glUnavailable && <img className="panel-art" src={PANEL_IMAGE} alt="" />}
                {machine.strips.map((strip, reel) => (
                  <ReelDriver
                    key={reel}
                    view={cabinetView}
                    reel={reel}
                    frames={strip.length}
                    top={reels[reel]!.top}
                    motion={reels[reel]!.motion}
                    lamps={reelLamps[reel] ?? LAMPS_ALL_ON}
                  />
                ))}
                {glUnavailable && (
                  <div className="reels">
                    {machine.strips.map((strip, reel) => (
                      <div key={reel} className="reel">
                        <div className="reel-fallback" aria-hidden="true">
                          {[2, 1, 0].map((row) => {
                            const symbol = strip[(reels[reel]!.top + row) % strip.length]!;
                            return (
                              <span key={row} className={`reel-fallback-cell ${SYMBOL_VIEW[symbol]?.className ?? ''}`}>
                                {SYMBOL_VIEW[symbol]?.text ?? symbol}
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* 状態ランプ: 投入 → BET → スタート点滅 → 回転中は消灯（cabinet-fx.statusLamps） */}
                <div className="status-lamps" data-testid="status-lamps" aria-hidden>
                  <span className={`status-lamp ${cabinetLamps.insert ? 'status-lamp-blink' : ''}`}>INSERT</span>
                  <span className="status-lamp-group">
                    {[1, 2, 3].map((n) => (
                      <span key={n} className={`status-lamp status-lamp-bet ${n <= cabinetLamps.betCount ? 'status-lamp-lit' : ''}`}>
                        {n}
                      </span>
                    ))}
                    <span className="status-lamp-caption">BET</span>
                  </span>
                  <span className={`status-lamp ${cabinetLamps.replay ? 'status-lamp-lit' : ''}`}>REPLAY</span>
                  <span className={`status-lamp ${cabinetLamps.start ? 'status-lamp-blink' : ''}`}>START</span>
                  <span className={`status-lamp ${cabinetLamps.wait ? 'status-lamp-lit' : ''}`}>WAIT</span>
                </div>

                <div className="controls">
                  <button
                    className="bet-btn"
                    ref={anchorRef('bet')}
                    {...bindInstantControl('bet', pressMaxBet, 10)}
                    disabled={phase !== 'ready' || engine.pendingRebet || (betDone && (!multiBet || inBonus || selectedBet === maxBet))}
                    data-testid="bet"
                    title={engine.pendingRebet ? '再遊技（自動ベット）' : multiBet ? `${maxBet}枚掛け (MAX BET)` : 'MAX BET'}
                  >
                    {betDone && (!multiBet || inBonus || selectedBet === maxBet)
                      ? 'BET済'
                      : engine.pendingRebet
                        ? '再遊技'
                        : multiBet
                          ? `${maxBet}BET`
                          : 'BET (B)'}
                  </button>
                  <button
                    className="one-bet-btn"
                    ref={anchorRef('oneBet')}
                    {...bindInstantControl('oneBet', pressOneBet, 10)}
                    disabled={!supportsOneBet || phase !== 'ready' || betLocked || (betDone && selectedBet === 1)}
                    hidden={glUnavailable && !supportsOneBet}
                    data-testid="one-bet"
                    aria-label="1 BET"
                    title={supportsOneBet ? '1枚掛け (1)' : 'この機種は1枚掛け非対応'}
                  >
                    1 BET
                  </button>
                  <button
                    className="lever"
                    ref={anchorRef('lever')}
                    {...bindInstantControl('lever', pullLever, 14)}
                    disabled={phase !== 'ready'}
                    data-testid="lever"
                  >
                    {phase === 'waiting' ? 'ウエイト中…' : 'レバー (Space)'}
                  </button>
                  {[0, 1, 2].map((reel) => (
                    <button
                      key={reel}
                      className="stop-btn"
                      ref={anchorRef(`stop${reel}` as ControlId)}
                      {...bindInstantControl(`stop${reel}` as ControlId, () => stopReel(reel), 8)}
                      disabled={phase !== 'spinning' || !armed || reels[reel]!.stopped}
                      data-testid={`stop-${reel}`}
                    >
                      {['左 (J)', '中 (K)', '右 (L)'][reel]}
                    </button>
                  ))}
                </div>

                <div className="counter-row">
                  <div className="counter">
                    <span className="counter-label">CREDIT</span>
                    <span className="counter-value" data-testid="credit">{credit}</span>
                  </div>
                  <div className="counter">
                    <span className="counter-label">WIN</span>
                    <span className="counter-value win-value" data-testid="win">{winShown}</span>
                  </div>
                </div>
              </div>
            </div>

            {!glUnavailable && cameraMode === 'inspect' && (
              <div className="stage-inspect-hint" aria-hidden>
                <span className="hint-desktop">ドラッグで回転・ホイールで拡大・右ドラッグで移動</span>
                <span className="hint-touch">1本指で回転・ピンチで拡大・2本指で移動</span>
              </div>
            )}

            {lastEvent && lastEvent.wins.length > 0 && (
              <div className="stage-hud-win">
                <div className="win-banner">
                  {lastEvent.wins.map((w) => roleLabel(machine, w, lastEvent.betMode)).join(' / ')}
                </div>
              </div>
            )}
          </div>

          <div className="stage-controls-footer">
            {multiBet && (
              <div className="bet-mode-bar" role="group" aria-label="規定数切替" data-testid="bet-mode-bar">
                {betChoices.map((b) => (
                  <button
                    key={b}
                    type="button"
                    className={`bet-mode-btn ${activeBet === b ? 'bet-mode-btn-active' : ''}`}
                    {...bindInstantControl(`bet-mode-${b}`, () => selectBetMode(b), 10)}
                    disabled={phase !== 'ready' || betLocked}
                    aria-pressed={activeBet === b}
                    data-testid={`bet-mode-${b}`}
                    title={
                      engine.pendingRebet
                        ? '再遊技中は直前の規定数に固定されます'
                        : inBonus
                          ? `ボーナス中は${machine.bet}枚掛けに固定されます`
                          : `${b}枚掛けに切り替えます（キー ${b}）`
                    }
                  >
                    <span>{b}枚掛け</span>
                    <kbd>{b}</kbd>
                  </button>
                ))}
              </div>
            )}

            <div className="key-bar" role="group" aria-label="キーボード・クリック操作バー">
              <button
                type="button"
                className={`key-chip ${betKeyReady ? 'key-amber' : ''}`}
                {...bindInstantControl('bet', pressBet, 10)}
                disabled={!betKeyReady}
                data-testid="bar-bet"
                title={multiBet ? `${activeBet}枚掛け BET (B)` : 'MAX BET (B)'}
              >
                <kbd>B</kbd>{' '}
                {engine.pendingRebet
                  ? '再遊技'
                  : betDone
                    ? multiBet
                      ? `${activeBet}BET済`
                      : 'BET済'
                    : multiBet
                      ? `${activeBet}BET`
                      : 'BET'}
              </button>
              <button
                type="button"
                className={`key-chip ${phase === 'waiting' ? 'key-wait' : leverKeyReady ? 'key-amber' : ''}`}
                {...bindInstantControl('lever', pullLever, 14)}
                disabled={phase !== 'ready'}
                data-testid="bar-lever"
                title="スタートレバー (Space)"
              >
                <kbd>Space</kbd> {phase === 'waiting' ? 'ウエイト中' : 'レバー'}
              </button>
              {(['J', 'K', 'L'] as const).map((k, reel) => {
                const ready = stopKeyReady(reel);
                return (
                  <button
                    key={k}
                    type="button"
                    className={`key-chip ${ready ? 'key-blue' : ''}`}
                    {...bindInstantControl(`stop${reel}` as ControlId, () => stopReel(reel), 8)}
                    disabled={!ready}
                    data-testid={`bar-stop-${reel}`}
                    title={`${['左', '中', '右'][reel]}ストップ (${k})`}
                  >
                    <kbd>{k}</kbd> {['左', '中', '右'][reel]}
                  </button>
                );
              })}
            </div>

            <div className="mobile-play-deck" role="group" aria-label="タッチ操作デッキ">
              <button
                type="button"
                className={`mobile-deck-btn mobile-bet-btn ${betKeyReady ? 'is-lit' : ''}`}
                {...bindInstantControl('bet', pressBet, 10)}
                disabled={!betKeyReady}
                data-testid="mobile-bet"
                aria-label={multiBet ? `${activeBet}枚掛け BET` : 'MAX BET'}
              >
                {engine.pendingRebet
                  ? '再遊技'
                  : betDone
                    ? multiBet
                      ? `${activeBet}BET済`
                      : 'BET済'
                    : multiBet
                      ? `${activeBet}BET`
                      : 'BET'}
              </button>
              <button
                type="button"
                className={`mobile-deck-btn mobile-lever-btn ${phase === 'waiting' ? 'is-wait' : leverKeyReady ? 'is-lit' : ''}`}
                {...bindInstantControl('lever', pullLever, 14)}
                disabled={phase !== 'ready'}
                data-testid="mobile-lever"
                aria-label="スタートレバー"
              >
                <span className="mobile-lever-ball" aria-hidden />
                <span>{phase === 'waiting' ? 'WAIT' : 'START'}</span>
              </button>
              <span className="mobile-deck-divider" aria-hidden />
              {[0, 1, 2].map((reel) => {
                const ready = stopKeyReady(reel);
                const navTarget = ready && navDisplay?.correctFirst === reel;
                return (
                  <button
                    key={reel}
                    type="button"
                    className={`mobile-deck-btn mobile-stop-btn ${ready ? 'is-lit' : ''} ${navTarget ? 'is-nav' : ''}`}
                    {...bindInstantControl(`stop${reel}` as ControlId, () => stopReel(reel), 8)}
                    disabled={!ready}
                    data-testid={`mobile-stop-${reel}`}
                    aria-label={`${['左', '中', '右'][reel]}ストップ`}
                  >
                    <span className="mobile-stop-label">{['左', '中', '右'][reel]}</span>
                    <span className="mobile-stop-num">{['1', '2', '3'][reel]}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        <aside className="dock-pane">
          {/* ツールタブ: 遊ぶ場所（左ステージ）は常時表示、道具は役割別に分ける。
              切り替えは hidden で行い、アンマウントしない（実測結果や再生状態を保つ） */}
          <div className="dock-tabs" role="tablist">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                className={`dock-tab-btn ${tab === t.id ? 'is-active' : ''}`}
                onClick={() => selectTab(t.id)}
                data-testid={`tab-${t.id}`}
              >
                <TabIcon id={t.id} />
                <span>{t.label}</span>
              </button>
            ))}
          </div>

          <div className="dock-scroll">
            <div className="tab-content" hidden={tab !== 'play'}>
              <SlumpCard stats={playStats} />

              <section className="dock-card log-card" aria-label="遊技ログ">
                <div className="dock-card-head">
                  <h2 className="dock-card-title">遊技ログ</h2>
                </div>
                <div className="log">
                  {log.length === 0 ? (
                    <p className="log-empty">まだイベントはありません</p>
                  ) : (
                    log.map((entry) => (
                      <div key={entry.id} className={`log-line log-${entry.tone}`}>
                        <span className="log-game">{entry.game}G</span>
                        <span>{entry.text}</span>
                      </div>
                    ))
                  )}
                </div>
              </section>

              <section className="dock-card" aria-label="演出と教材設定">
                <div className="dock-card-head">
                  <h2 className="dock-card-title">演出・教材コントロール</h2>
                </div>
                <div className="control-field">
                  <label htmlFor="notice-select">告知演出</label>
                  <select
                    id="notice-select"
                    value={noticeMode}
                    onChange={(e) => setNoticeMode(e.target.value as typeof noticeMode)}
                  >
                    <option value="none">なし（出目から自力で察知）</option>
                    <option value="flag">完全告知（ボーナス成立で点灯）</option>
                    <option value="release">放出告知（揃えられる状態で点灯）</option>
                  </select>
                </div>
                <div className="toggle-list">
                  <label className="toggle-switch">
                    <span>サブ基板演出（示唆・煽り）</span>
                    <input
                      type="checkbox"
                      checked={subFxOn}
                      onChange={(e) => setSubFxOn(e.target.checked)}
                      data-testid="subfx-toggle"
                    />
                  </label>
                  <label className="toggle-switch">
                    <span>成立フラグを見る（教材モード）</span>
                    <input type="checkbox" checked={debug} onChange={(e) => setDebug(e.target.checked)} />
                  </label>
                </div>

                {debug && (
                  <div className="debug-box">
                    <div className="force-row">
                      <label htmlFor="force-select">強制フラグ:</label>
                      <select
                        id="force-select"
                        value={forceSel}
                        onChange={(e) => setForceSel(e.target.value)}
                        data-testid="force-select"
                      >
                        <option value="">なし（通常抽選）</option>
                        <option value={FORCE_PURE_MISS}>純ハズレ</option>
                        {lotteryFor(machine, activeBet).base.map((entry) => {
                          const value = entry.roles.join('+');
                          return (
                            <option key={value} value={value}>
                              {entry.roles.map((r) => roleLabel(machine, r, activeBet)).join(' + ')}
                            </option>
                          );
                        })}
                      </select>
                      {forceSel !== '' && <span className="force-armed">次のレバーONで適用</span>}
                    </div>

                    {machine.bonuses.length > 0 && (
                      <div className="force-row">
                        <label htmlFor="instant-select">即入賞:</label>
                        <select
                          id="instant-select"
                          value={instantSel}
                          onChange={(e) => setInstantSel(e.target.value)}
                          data-testid="instant-select"
                        >
                          {machine.bonuses.map((b) => (
                            <option key={b.id} value={b.id}>
                              {roleLabel(machine, b.id)}
                            </option>
                          ))}
                        </select>
                        <button
                          className="form-mini-btn"
                          onClick={() => instantWin(instantSel)}
                          disabled={phase !== 'ready' || instantSel === ''}
                          data-testid="instant-win"
                          title="対象ボーナスを強制成立させ、完全打ちで目押しを省略して 1 ゲームで揃える"
                        >
                          ⚡ 揃える（目押し省略）
                        </button>
                        {machine.nav && (
                          <button
                            className="form-mini-btn"
                            onClick={forceAt}
                            disabled={phase !== 'ready' || atRemaining !== null}
                            data-testid="force-at"
                            title="AT を抽選を経ずに強制作動させる（サブ基板だけの操作。メインの抽選・出目には無関係）"
                          >
                            🎉 AT 突入（強制）
                          </button>
                        )}
                        {subView.kind === 'battle' && (
                          <button
                            className="form-mini-btn"
                            onClick={forceBattle}
                            disabled={phase !== 'ready' || !engine.lid || !pendingBonus}
                            data-testid="force-battle"
                            title="蓋の解除を残り 4G に書き換え、対決 → 高確率（赤）→ 放出勝利の流れを見せる。内部にストックが必要（強制フラグで成立させてから）"
                          >
                            ⚔ 対決発生（強制）
                          </button>
                        )}
                        {subView.kind === 'sbzone' && (
                          <button
                            className="form-mini-btn"
                            onClick={forceSbZone}
                            disabled={
                              phase !== 'ready' || !engine.lid || !engine.queue.some((id) => bonusKinds.get(id) === 'sb')
                            }
                            data-testid="force-sbzone"
                            title="蓋を強制開放して SB 放出ゾーンへ。SB のストックが必要（強制フラグで成立させてから）"
                          >
                            💰 放出ゾーン（強制）
                          </button>
                        )}
                      </div>
                    )}

                    <div className="debug-summary-grid">
                      <div className="debug-stat">
                        <span className="debug-stat-label">成立フラグ</span>
                        <span className="debug-stat-value">
                          {activeFlags.length > 0 ? activeFlags.join(' + ') : 'ハズレ'}
                        </span>
                      </div>
                      <div className="debug-stat">
                        <span className="debug-stat-label">制御対象</span>
                        <span className="debug-stat-value">
                          {activeTargets.length > 0 ? activeTargets.join(' + ') : 'なし'}
                        </span>
                      </div>
                      <div className="debug-stat">
                        <span className="debug-stat-label">ストック / 蓋</span>
                        <span className="debug-stat-value">
                          {engine.queue.length}個 / {engine.lid ? `ON (${engine.lidReleaseIn ?? '?'}G)` : 'OFF'}
                        </span>
                      </div>
                      <div className="debug-stat">
                        <span className="debug-stat-label">内部モード / 設定</span>
                        <span className="debug-stat-value">
                          {engine.mode ?? '通常'} / 設定{engine.setting}
                        </span>
                      </div>
                    </div>

                    <details className="debug-json-details" open>
                      <summary>エンジン状態 JSON</summary>
                      <pre className="debug-panel" data-testid="debug">
                        {JSON.stringify(
                          {
                            成立フラグ: activeFlags,
                            制御対象: activeTargets,
                            エンジン状態: engine,
                          },
                          null,
                          2,
                        )}
                      </pre>
                    </details>
                  </div>
                )}
              </section>

              <GuidePanel key={`guide-${machine.name}`} machine={machine} />
            </div>

            <div className="tab-content" hidden={tab !== 'sound'}>
              <section className="studio-cta">
                <div className="studio-cta-copy">
                  <strong>作曲スタジオ（単独ページ）</strong>
                  <span>タイムライン中心の作曲ワークスペースでオリジナル BGM を作成できます。</span>
                </div>
                <a className="studio-cta-link" href="bgm.html" target="_blank" rel="noreferrer">
                  開く ↗
                </a>
              </section>

              <section className="dock-card">
                <label className="toggle-switch">
                  <span>音（効果音 OPLL / BGM）</span>
                  <input
                    type="checkbox"
                    checked={sfxOn}
                    onChange={(e) => toggleSfx(e.target.checked)}
                    data-testid="sfx-toggle"
                  />
                </label>
                <span className="panel-note">
                  ベット/レバー等の音色変更は「効果音作成」パネルで（レシピ・音色を選んで契機に割り当て）
                </span>
              </section>

              {visitedTabs.has('sound') && (
                <Suspense fallback={<p className="panel-note">読み込み中…</p>}>
                  <LazySoundTestPanel player={sfxRef.current!} />
                  <LazyBgmAssignPanel player={sfxRef.current!} />
                  <LazySfxDesignerPanel player={sfxRef.current!} />
                </Suspense>
              )}
              <p className="panel-note credit-note">
                音源コア:{' '}
                <a href="https://github.com/digital-sound-antiques/emu2413" target="_blank" rel="noreferrer">
                  emu2413
                </a>{' '}
                © Mitsutaka Okazaki（MIT License）— YM2413（OPLL）互換実装。2A03 BGM は NES APU 公開仕様に基づく内蔵実装です
              </p>
            </div>

            <div className="tab-content" hidden={tab !== 'build'}>
              {visitedTabs.has('build') && (
                <Suspense fallback={<p className="panel-note">読み込み中…</p>}>
                  <LazyEditorPanel
                    key={`edit-${machine.name}`}
                    machine={machine}
                    onSave={saveCustom}
                    defaultTier={customs.length === 0 ? 'easy' : 'normal'}
                  />
                </Suspense>
              )}
            </div>

            <div className="tab-content" hidden={tab !== 'lab'}>
              {visitedTabs.has('lab') && (
                <Suspense fallback={<p className="panel-note">読み込み中…</p>}>
                  <LazyLabPanels machine={machine} />
                </Suspense>
              )}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
