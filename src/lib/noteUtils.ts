// BPMと間隔msから最も近い音符区分を返す（4〜32の全整数）
export function nearestNoteDiv(intervalMs: number, bpm: number): number {
  const beatMs = 60000 / bpm;
  let best = 4, bestDiff = Infinity;
  for (let d = 4; d <= 32; d++) {
    const noteMs = beatMs / (d / 4);
    const diff = Math.abs(intervalMs - noteMs);
    if (diff < bestDiff) { bestDiff = diff; best = d; }
  }
  return best;
}

// 記録ファイル用の文字列表現 (画面表示には使わない。表示は i18n の noteApprox を通す)
export function nearestNoteDivision(intervalMs: number, bpm: number): string {
  return `${nearestNoteDiv(intervalMs, bpm)}分相当`;
}
