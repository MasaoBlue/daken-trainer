import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import type { TFn } from "@/lib/i18n";
import { TARGET_COUNT_DEFAULT, TARGET_COUNT_MAX, TARGET_COUNT_MIN } from "../constants";

interface TargetCountInputProps {
  value: number | null;              // 目標回数。null = ∞
  onChange: (value: number | null) => void;
  disabled?: boolean;
  t: TFn;
}

// 目標回数の指定 (Constant / Sustain 共通)。数値の入力欄と「無制限」ボタンを 1 段に並べる。
// - 「無制限」を押すと回数の上限なし (value = null)。もう一度押すか、入力欄を触ると回数指定に戻る
// - 無制限にしても直前の回数は覚えておき、戻したときにその値を使う
export function TargetCountInput({ value, onChange, disabled, t }: TargetCountInputProps) {
  const endless = value === null;
  // 入力途中の文字列 (範囲内の数値になった時点で反映する)
  const [text, setText] = useState(String(value ?? TARGET_COUNT_DEFAULT));
  const lastCountRef = useRef(value ?? TARGET_COUNT_DEFAULT);
  useEffect(() => {
    if (value !== null) {
      lastCountRef.current = value;
      setText(String(value));
    }
  }, [value]);

  return (
    <div className="flex items-center gap-1.5">
      <input
        type="number"
        min={TARGET_COUNT_MIN} max={TARGET_COUNT_MAX}
        value={text}
        disabled={disabled}
        onFocus={() => { if (endless) onChange(lastCountRef.current); }}
        onChange={e => {
          setText(e.target.value);
          const v = parseInt(e.target.value);
          if (!isNaN(v) && v >= TARGET_COUNT_MIN && v <= TARGET_COUNT_MAX && v !== value) onChange(v);
        }}
        onBlur={e => {
          // 範囲外・空欄は範囲内に丸めて確定する
          const v = parseInt(e.target.value);
          const resolved = isNaN(v)
            ? lastCountRef.current
            : Math.min(TARGET_COUNT_MAX, Math.max(TARGET_COUNT_MIN, v));
          setText(String(resolved));
          if (!endless && resolved !== value) onChange(resolved);
        }}
        className={cn(
          "w-16 bg-input border border-border text-foreground font-mono text-sm px-1.5 py-0.5 rounded disabled:opacity-50",
          endless && "opacity-50",
        )}
      />
      <span className={cn("text-xs text-muted-foreground", endless && "opacity-50")}>{t("countUnit")}</span>
      {/* 見た目は Segmented の選択中ボタンにそろえる */}
      <button
        type="button"
        aria-pressed={endless}
        disabled={disabled}
        onClick={() => onChange(endless ? lastCountRef.current : null)}
        className={cn(
          "ml-auto h-6 px-1.5 whitespace-nowrap rounded-md border border-border text-xs transition-colors",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          "disabled:opacity-50 disabled:cursor-not-allowed",
          endless
            ? "bg-primary/20 text-primary-soft shadow-[inset_0_0_0_1px_hsl(var(--primary)/0.55)]"
            : "hover:bg-muted",
        )}
      >
        {t("countEndless")}
      </button>
    </div>
  );
}
