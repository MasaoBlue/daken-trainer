// 鍵盤の状態を表す小さなアイコン (18×16px)。グラフ欄の「ON / OFF」の行で使う。
// どちらも下の線に鍵盤を乗せ、高さと光り方で区別する:
//   hold … 押している。背の低い鍵盤が光っている (塗り + まわりににじむ光)
//   gap  … 離している。背の高い鍵盤が消灯している (薄い塗り + 点線の枠)
// 塗り = グラフの実線 (押している時間)、点線の枠 = グラフの点線 (離している時間) に対応する。
// 下の線は文字のベースライン (下端から 3.5px 上) に合わせてある (下端に置くと文字より下がって見える)。
// color はノーツの色
export function KeyStateIcon({ state, color }: { state: "hold" | "gap"; color: string }) {
  const common = {
    width: 18, height: 16, viewBox: "0 0 18 16", fill: "none",
    strokeLinecap: "round", strokeLinejoin: "round", className: "shrink-0", "aria-hidden": true,
  } as const;
  if (state === "hold") {
    return (
      <svg
        {...common}
        // 発光は控えめに: 近くの光は 7 割の濃さ、外側に広がる光はさらに薄くする
        style={{
          overflow: "visible",
          filter: `drop-shadow(0 0 1.5px color-mix(in srgb, ${color} 70%, transparent)) drop-shadow(0 0 3.5px color-mix(in srgb, ${color} 45%, transparent))`,
        }}
      >
        <path d="M0.5 12.5 H17.5" stroke="#5a5a62" />
        <rect x="2.5" y="9.5" width="13" height="3" rx="1" fill={color} stroke={color} />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <path d="M0.5 12.5 H17.5" stroke="#5a5a62" />
      <rect
        x="2.5" y="3.5" width="13" height="9" rx="1.5"
        fill={color} fillOpacity="0.22" stroke={color} strokeOpacity="0.6" strokeDasharray="2.5 2"
      />
    </svg>
  );
}
