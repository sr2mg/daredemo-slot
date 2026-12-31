import { fileURLToPath, URL } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

/**
 * テストは 2 層:
 * - `npm test`         = fast 層のみ（*.slow.test.ts を除外。数秒で回る開発ループ用）
 * - `npm run test:all` = slow 層込みのフル実行（--mode all。試射シミュレーションや
 *   OPLL 実レンダリングなどの重い統合テスト。CI やプッシュ前用）
 * .claude/ 配下（worktree のコピー）は常に除外する。
 */
export default defineConfig(({ mode }) => ({
  plugins: [react()],
  base: '/daredemo-slot/',
  assetsInclude: ['**/*.glb'],
  build: {
    rollupOptions: {
      // 2エントリ構成: スロット本体と作曲スタジオ。作曲専用の重い機能
      // （将来のPCMレンダラ等）をゲーム側バンドルへ乗せないための分離。
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        bgm: fileURLToPath(new URL('./bgm.html', import.meta.url)),
      },
      output: {
        // three.js はリール描画（src/ui/reel-gl.ts）専用で更新頻度が低いので、アプリ本体と
        // 別チャンクにしてデプロイをまたいだキャッシュを効かせる（bgm エントリは参照しない）。
        manualChunks: { three: ['three'] },
      },
    },
  },
  server: {
    port: Number(process.env['PORT']) || 5173,
    // モバイル実機確認用: ngrok 等のトンネル越しアクセスを許可（それ以外のホストは既定どおり拒否）
    allowedHosts: ['.ngrok-free.app', '.ngrok.app', '.ngrok.dev', '.trycloudflare.com'],
  },
  test: {
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.claude/**',
      ...(mode === 'all' ? [] : ['**/*.slow.test.ts']),
    ],
    // slow 層は数十秒級のシミュレーションを含むためタイムアウトを緩める
    testTimeout: mode === 'all' ? 120_000 : 5_000,
  },
}));
