const VOLUME_KEY = 'daredemo.bgmComposer.volume.v1';

/** BGM 音量（0..100）。ゲーム中の BGM も試聴も同じ音量で鳴らす */
export function loadBgmVolume(): number {
  const raw = localStorage.getItem(VOLUME_KEY);
  const v = raw === null ? NaN : Number(raw);
  return Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : 50;
}

export function saveBgmVolume(volume: number): void {
  try {
    localStorage.setItem(VOLUME_KEY, String(volume));
  } catch {
    // 保存できなくても再生には支障なし
  }
}
