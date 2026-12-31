/**
 * 図柄・筐体アセットのマニフェスト。
 * 配信用画像は最適化済みの .webp（src/ui/assets/*.webp）を参照する。
 * 元 PNG を更新した後は `npm run assets:webp` で WebP を再生成すること。
 * 新規アセットは AI 生成 + クロマキー除去後、
 * tools/prepare-generated-symbol.ts で640x400の透明キャンバスへ整形する。
 * 旧スプライトシート用パイプラインは tools/process-symbols.ts。
 * 生成プロンプト仕様: docs/asset-prompts.md
 */

const symbolFiles = import.meta.glob('./assets/symbols/*.webp', {
  eager: true,
  query: '?url',
  import: 'default',
}) as Record<string, string>;

/** 図柄ID → 画像 URL（例: seven_red → …/seven_red.webp） */
export const SYMBOL_IMAGES: Record<string, string> = {};
for (const [path, url] of Object.entries(symbolFiles)) {
  SYMBOL_IMAGES[path.split('/').pop()!.replace(/\.webp$/, '')] = url;
}

const panelFiles = import.meta.glob('./assets/panel.webp', {
  eager: true,
  query: '?url',
  import: 'default',
}) as Record<string, string>;

/** 筐体上部のパネル 1 枚絵（任意。置けば筐体に表示される） */
export const PANEL_IMAGE: string | null = Object.values(panelFiles)[0] ?? null;

const symbolImageCache = new Map<string, Promise<HTMLImageElement | null>>();

/** 図柄画像を 1 度だけ読み込み・デコードして共有する（reel-gl と下パネルでの二重デコード防止） */
export function loadSymbolImage(symbol: string): Promise<HTMLImageElement | null> {
  const url = SYMBOL_IMAGES[symbol];
  if (!url) return Promise.resolve(null);
  const cached = symbolImageCache.get(symbol);
  if (cached) return cached;
  const promise = new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
  symbolImageCache.set(symbol, promise);
  return promise;
}
