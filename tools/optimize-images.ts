/**
 * 画像アセット（panel.png / symbols/*.png）を WebP へ最適化するツール。
 * 元 PNG は tools/check-symbols.ts / degpt-assets.ts 等の原本として保持し、
 * 配信用バンドルにはこのツールで生成した .webp を取り込む。
 *
 * 使い方: npm run assets:webp
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const ASSETS_DIR = resolve('src/ui/assets');
const SYMBOLS_DIR = join(ASSETS_DIR, 'symbols');

function readPngSize(filePath: string): { width: number; height: number } {
  const header = readFileSync(filePath);
  return {
    width: header.readUInt32BE(16),
    height: header.readUInt32BE(20),
  };
}

function encodeWebp(src: string, dst: string, lossless: boolean): number {
  const args = lossless
    ? ['-y', '-loglevel', 'error', '-i', src, '-c:v', 'libwebp', '-lossless', '1', '-compression_level', '6', dst]
    : ['-y', '-loglevel', 'error', '-i', src, '-c:v', 'libwebp', '-quality', '90', '-compression_level', '6', dst];
  execFileSync('ffmpeg', args, { stdio: 'inherit' });
  return statSync(dst).size;
}

function optimizeFile(src: string): { before: number; after: number; mode: string } {
  const before = statSync(src).size;
  const dst = src.replace(/\.png$/i, '.webp');
  const { width, height } = readPngSize(src);
  const preferLossless = Math.max(width, height) <= 256;

  if (preferLossless) {
    const tmpLossless = `${dst}.ll.tmp.webp`;
    const tmpLossy = `${dst}.ls.tmp.webp`;
    const sLL = encodeWebp(src, tmpLossless, true);
    const sL = encodeWebp(src, tmpLossy, false);
    if (sLL <= sL) {
      rmSync(tmpLossy, { force: true });
      renameSync(tmpLossless, dst);
      return { before, after: sLL, mode: 'lossless' };
    }
    rmSync(tmpLossless, { force: true });
    renameSync(tmpLossy, dst);
    return { before, after: sL, mode: 'lossy(q90)' };
  }

  const after = encodeWebp(src, dst, false);
  return { before, after, mode: 'lossy(q90)' };
}

const targets: string[] = [];
const panelPath = join(ASSETS_DIR, 'panel.png');
if (existsSync(panelPath)) targets.push(panelPath);
if (existsSync(SYMBOLS_DIR)) {
  for (const name of readdirSync(SYMBOLS_DIR).sort()) {
    if (name.toLowerCase().endsWith('.png')) targets.push(join(SYMBOLS_DIR, name));
  }
}

let totalBefore = 0;
let totalAfter = 0;
for (const src of targets) {
  const { before, after, mode } = optimizeFile(src);
  totalBefore += before;
  totalAfter += after;
  const ratio = ((1 - after / before) * 100).toFixed(1);
  console.log(
    `${basename(src).padEnd(16)} ${(before / 1024).toFixed(1).padStart(6)} KB -> ${(after / 1024).toFixed(1).padStart(5)} KB  (-${ratio}%)  [${mode}]`,
  );
}
console.log(
  `TOTAL            ${(totalBefore / 1024).toFixed(1).padStart(6)} KB -> ${(totalAfter / 1024).toFixed(1).padStart(5)} KB  (-${((1 - totalAfter / totalBefore) * 100).toFixed(1)}%)`,
);
