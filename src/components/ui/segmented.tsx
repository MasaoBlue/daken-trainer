import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

interface SegmentedProps<T> {
  options: readonly T[];
  value: T;
  onChange: (value: T) => void;
  label?: (value: T) => ReactNode;
  disabled?: boolean;
  className?: string;
  buttonClassName?: string;
}

// 少数の選択肢を横並びのボタンで選ぶコントロール (常に全選択肢が見える)
export function Segmented<T extends string | number | null>({
  options, value, onChange, label, disabled, className, buttonClassName,
}: SegmentedProps<T>) {
  return (
    <div className={cn("flex rounded-md border border-border overflow-hidden", className)}>
      {options.map((o, i) => (
        <button
          key={String(o)}
          type="button"
          aria-pressed={o === value}
          disabled={disabled}
          onClick={() => { if (o !== value) onChange(o); }}
          className={cn(
            "flex-1 min-w-0 h-6 px-0.5 text-xs transition-colors",
            // 両端は外枠の角丸 (6px) の内側に合わせる。四角のままだと選択中の枠線の角が切れる
            "first:rounded-l-[5px] last:rounded-r-[5px]",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            "disabled:opacity-50 disabled:cursor-not-allowed",
            i > 0 && "border-l border-border",
            o === value
              ? "bg-primary/20 text-primary-soft shadow-[inset_0_0_0_1px_hsl(var(--primary)/0.55)]"
              : "hover:bg-muted",
            buttonClassName,
          )}
        >
          {label ? label(o) : String(o)}
        </button>
      ))}
    </div>
  );
}
