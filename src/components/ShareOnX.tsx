// 結果を X に共有するボタン (Constant / Sustain の結果欄用)。
// text の末尾にハッシュタグを付けて、投稿画面を既定のブラウザで開く。
// 見た目は Challenge の共有ボタンと同じで、高さを固定の結果欄に収めるため縦の余白だけ詰めてある
export function ShareOnX({ text }: { text: string }) {
  return (
    <a
      href={`https://twitter.com/intent/tweet?text=${encodeURIComponent(`${text}\n#daken_trainer`)}`}
      target="_blank"
      rel="noopener noreferrer"
      className="self-center inline-flex items-center justify-center gap-1 text-xs px-3 py-1 rounded border border-border text-muted-foreground hover:text-foreground hover:border-zinc-500 transition-colors"
    >
      Share on 𝕏
    </a>
  );
}
