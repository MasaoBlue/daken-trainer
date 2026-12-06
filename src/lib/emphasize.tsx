import type { ReactNode } from "react";
import { splitEmphasis } from "./i18n";

// 辞書の文言のうち [ ] で囲んだ部分 (判定に効く数値) を強調して出す。
// 白の太字にし、文字の下半分に重なる太い線 (蛍光ペン風) を引く。
// 線は背景のグラデーションで描く (text-decoration の下線は文字に重ねられないため)。
// 色は選択中のボタンと同じ青
export function emphasize(text: string): ReactNode {
  return splitEmphasis(text).map((p, i) =>
    p.strong
      ? (
        <b
          key={i}
          className="text-white whitespace-nowrap"
          style={{ background: "linear-gradient(transparent 55%, hsl(var(--primary) / 0.6) 55%)" }}
        >
          {p.text}
        </b>
      )
      : <span key={i}>{p.text}</span>,
  );
}
