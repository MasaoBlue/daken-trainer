import { useEffect, useRef, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Segmented } from "@/components/ui/segmented";
import { CHART_H, CHART_PAD_L } from "@/constants";
import type { TFn, TextKey } from "@/lib/i18n";
import type { PatternAttempt, PatternEngine, PatternMissKind } from "@/lib/pattern";

// Pattern のグラフ欄: 起動してからの挑戦 (engine.history) を、1 回 1 本の棒にして並べる。
// 左 = 集計の数字 / 中央 = 棒グラフ / 右 = 失敗の種類の内訳。
// 棒の高さは、1 個目の入力から最後の入力までにかかった時間。横線が制限時間で、線より下の空きが余裕。
// 間違えた回は、かかった時間が無いので、低い固定の高さの赤い棒にする。過去の回を見返している間は、その回以外を薄くする。
// 右の内訳の行にマウスを乗せている間は、その種類の回の棒の下に白い線を出す。押すとそのままにする (もう一度押すと戻す)。
// 棒にマウスを乗せている間は、その回を上のお手本の欄と入力履歴に出し、押すとそのままにする (ほかのモードのグラフと同じ)。
// 時間切れのあと押し切った回は、線を越えた分だけ赤くする。
// 棒と軸は無彩色にして、色は意味のあるもの (失敗の赤、制限時間の青) だけに使う

interface PatternChartProps {
  engine: PatternEngine;
  // 上のお手本の欄に出している過去の回 (engine.history の添字)。履歴の ◀ ▶ や棒で選んだ回か、
  // 入力履歴をさかのぼって見ている時刻にあたる回。過去を見ていなければ null
  histIndex: number | null;
  // 棒を押したとき: その回を見返したままにする
  onHist: (index: number | null) => void;
  // 棒にマウスを乗せたとき: その回を一時的に見返す。外したら null (乗せる前の表示に戻す)
  onPreview: (index: number | null) => void;
  // 棒が欄に収まらなくなったときの見せ方 (ほかのモードのグラフと同じ設定): fit = 細くして全部表示 / scroll = 幅はそのままで横にスクロール
  overflow: "fit" | "scroll";
  onOverflowChange: (overflow: "fit" | "scroll") => void;
  t: TFn;
}

// 棒 1 本ぶんの幅 (棒 + すき間) の上限。回が増えて欄に収まらなくなったら、収まるところまで細くする
const STEP_MAX = 18;
// 棒の並べ方。step = 1 本ぶんの幅、barW = 棒の幅 (細くなったら、すき間を無くす)。
// fit は欄の幅 (boxW) に n 本を収め、scroll は幅を変えずに並べる (キャンバスのほうを広げる)
function barLayout(n: number, boxW: number, overflow: "fit" | "scroll") {
  const room = Math.max(1, boxW - CHART_PAD_L - PAD_X * 2);
  const step = overflow === "scroll" ? STEP_MAX : Math.min(STEP_MAX, room / Math.max(1, n));
  const barW = step >= 4 ? Math.max(2, Math.round(step * 0.72)) : Math.max(1, step);
  return { step, barW };
}
const PAD_T = 8;   // 上の余白
const PAD_B = 18;  // 下の余白 (回数の目盛りを書く)
const PAD_X = 8;   // 軸と最初の棒のあいだ
const BAR_COLOR = "#a1a1aa";
const MISS_COLOR = "#f87171";
const LIMIT_COLOR = "#60a5fa";
// 過去の回を見返している間の、ほかの回の濃さ
const DIM_ALPHA = 0.28;
// 間違えた回の棒の高さ (グラフの高さに対する割合)。時間を表さないので、どの回も同じ高さにする
const MISS_BAR_RATIO = 0.2;
// 内訳に並べる種類 (ジャリで起きるもの)
const KINDS: { kind: PatternMissKind; label: TextKey }[] = [
  { kind: "late", label: "patMissLate" },
  { kind: "early", label: "patMissEarly" },
  { kind: "wrong", label: "patMissWrong" },
  { kind: "extra", label: "patMissExtra" },
];

// その回にかかった時間 (ms)。押し切れた回と、時間切れのあと押し切った回だけ持つ
const attemptMs = (a: PatternAttempt): number | null =>
  a.fail === null ? a.ms
    : a.fail.kind === "late" && a.fail.overMs !== undefined && a.set.limit > 0 ? a.set.limit + a.fail.overMs
    : null;

// 縦軸の上限 (ms): いちばん長い棒と制限時間が収まる、きりのよい値
function axisMax(list: PatternAttempt[]): number {
  let max = 0;
  for (const a of list) max = Math.max(max, attemptMs(a) ?? 0, a.set.limit);
  if (max <= 0) return 1600;
  const step = max <= 1000 ? 200 : max <= 2400 ? 400 : 1000;
  return Math.ceil(max * 1.12 / step) * step;
}

export default function PatternChart({ engine, histIndex, onHist, onPreview, overflow, onOverflowChange, t }: PatternChartProps) {
  const overflowRef = useRef(overflow);
  overflowRef.current = overflow;
  const boxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const axisRef = useRef<HTMLCanvasElement>(null);
  // 記録が変わったら、数字の欄を描き直す
  const [, setTick] = useState(0);
  // マウスを乗せている棒
  const [hover, setHover] = useState<number | null>(null);
  const hoverRef = useRef<number | null>(null);
  hoverRef.current = hover;
  // 乗せている棒が変わったときだけ、見返す回を切り替える
  const moveHover = (i: number | null) => {
    if (i === hoverRef.current) return;
    hoverRef.current = i;
    setHover(i);
    onPreview(i);
  };
  const histRef = useRef(histIndex);
  histRef.current = histIndex;
  // 内訳の行を押して選んでいる種類と、マウスを乗せている種類。乗せている種類を優先して、その種類の回に印を付ける
  const [kindFocus, setKindFocus] = useState<PatternMissKind | null>(null);
  const [kindHover, setKindHover] = useState<PatternMissKind | null>(null);
  const kindRef = useRef(kindFocus);
  kindRef.current = kindHover ?? kindFocus;
  const limitLabel = (ms: number) => t("patChartLimit", { ms });
  const limitLabelRef = useRef(limitLabel);
  limitLabelRef.current = limitLabel;

  // 描画: 毎フレーム、記録・選んでいる回・幅が変わったかを見て、変わったときだけ描き直す
  // (エンジンの変更の通知は設定欄が受け取っているので、ここでは自分で見に行く)
  useEffect(() => {
    let raf = 0;
    let sig = "";
    let dataSig = "";
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const cv = canvasRef.current, ax = axisRef.current, box = boxRef.current;
      if (!cv || !ax || !box) return;
      const list = engine.history;
      const last = list[list.length - 1];
      const boxW = box.clientWidth;
      // 記録の中身 (押し切った直後の押しすぎでは、数は同じまま最後の回が差し替わる。遅れた時間はあとから書き足される)
      const data = `${list.length}/${last?.wall ?? 0}/${last?.fail?.kind ?? ""}/${last?.fail?.overMs ?? ""}`;
      const next = `${data}/${histRef.current}/${kindRef.current}/${boxW}/${overflowRef.current}`;
      if (next === sig) return;
      sig = next;
      const changed = data !== dataSig;
      if (changed) { dataSig = data; setTick(v => v + 1); }

      // fit: キャンバスは欄の幅のまま、棒を細くして全部を収める / scroll: 棒の幅はそのままで、キャンバスを広げる
      const { step, barW } = barLayout(list.length, boxW, overflowRef.current);
      const W = Math.max(CHART_PAD_L + 1, boxW, overflowRef.current === "scroll" ? Math.ceil(CHART_PAD_L + PAD_X * 2 + list.length * step) : 0);
      if (cv.width !== W) cv.width = W;
      const H = CHART_H;
      const g = cv.getContext("2d"), ga = ax.getContext("2d");
      if (!g || !ga) return;
      const maxMs = axisMax(list);
      const bottom = H - PAD_B;
      const y = (ms: number) => PAD_T + (bottom - PAD_T) * (1 - Math.min(ms, maxMs) / maxMs);
      const x = (i: number) => CHART_PAD_L + PAD_X + i * step;

      g.fillStyle = "#111"; g.fillRect(0, 0, W, H);
      // 目盛りの線 (4 等分)
      g.fillStyle = "#262626";
      for (let k = 0; k <= 4; k++) g.fillRect(CHART_PAD_L, Math.round(y(maxMs * k / 4)), W - CHART_PAD_L, 1);

      g.font = "12px monospace";
      list.forEach((a, i) => {
        const bx = x(i);
        const ms = attemptMs(a);
        // 過去の回を見返している間は、その回だけをそのままの濃さで出し、ほかの回を薄くする
        g.globalAlpha = histRef.current !== null && i !== histRef.current ? DIM_ALPHA : 1;
        if (ms === null) {
          // 間違えた回: 低い固定の高さの赤い棒
          const h = Math.round((bottom - PAD_T) * MISS_BAR_RATIO);
          g.fillStyle = MISS_COLOR;
          g.fillRect(bx, bottom - h, barW, h);
        } else {
          const top = y(ms);
          const lim = a.fail !== null && a.set.limit > 0 ? y(a.set.limit) : top;
          g.fillStyle = BAR_COLOR;
          g.fillRect(bx, Math.max(top, lim), barW, bottom - Math.max(top, lim));
          // 時間切れのあと押し切った回: 制限時間を越えた分を赤くする
          if (lim > top) { g.fillStyle = MISS_COLOR; g.fillRect(bx, top, barW, lim - top); }
        }
        g.globalAlpha = 1;
        // 内訳で選んでいる種類の回は、棒の下に白い線を出す (濃さは変えない。見返している回の見え方と紛れないように)
        if (kindRef.current !== null && a.fail?.kind === kindRef.current) {
          g.fillStyle = "#fafafa";
          g.fillRect(bx, bottom, barW, 2);
        }
        // 回数の目盛り (10 回ごと。棒が細くなって数字が重なるときは、50 回ごと・100 回ごとに間引く)
        if (a.n % (step * 10 >= 30 ? 10 : step * 50 >= 30 ? 50 : 100) === 0) {
          g.fillStyle = "#71717a"; g.textAlign = "center";
          g.fillText(String(a.n), bx + barW / 2, H - 4);
        }
      });

      // 制限時間の線。設定を変えたところで段になる。制限なしの回は線を引かない
      g.strokeStyle = LIMIT_COLOR; g.lineWidth = 2;
      g.beginPath();
      let prev = 0;
      list.forEach((a, i) => {
        const x0 = x(i) - (step - barW) / 2, x1 = x0 + step;
        if (a.set.limit > 0) {
          const ly = Math.round(y(a.set.limit));
          if (prev > 0) g.lineTo(x0, ly); else g.moveTo(x0, ly);
          g.lineTo(x1, ly);
        }
        prev = a.set.limit;
      });
      g.stroke();
      // 線の値は、いちばん新しい回の分を右端に書く
      if (last && last.set.limit > 0) {
        const text = limitLabelRef.current(last.set.limit);
        const ly = Math.round(y(last.set.limit));
        g.font = "12px monospace"; g.textAlign = "right";
        const tx = x(list.length - 1) + step - (step - barW) / 2;
        const ty = ly - 5 < PAD_T + 10 ? ly + 14 : ly - 5;
        g.lineJoin = "round"; g.strokeStyle = "rgba(17, 17, 17, 0.9)"; g.lineWidth = 3;
        g.strokeText(text, Math.max(tx, CHART_PAD_L + g.measureText(text).width + 4), ty);
        g.fillStyle = LIMIT_COLOR;
        g.fillText(text, Math.max(tx, CHART_PAD_L + g.measureText(text).width + 4), ty);
      }
      g.textAlign = "left";

      // scroll: 記録が変わったら、いちばん新しい棒が見える位置までスクロールする
      if (changed && overflowRef.current === "scroll") box.scrollLeft = box.scrollWidth;

      // 縦軸 (横にスクロールしても、左端に出したままにする)
      ga.fillStyle = "#111"; ga.fillRect(0, 0, CHART_PAD_L, H);
      ga.font = "12px monospace"; ga.textAlign = "right"; ga.fillStyle = "#71717a";
      for (let k = 0; k <= 4; k++) {
        const ms = maxMs * k / 4;
        ga.fillText(String(Math.round(ms)), CHART_PAD_L - 5, Math.round(y(ms)) + 4);
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [engine]);

  // 集計 (起動してからの全部の回)
  const list = engine.history;
  const total = list.length;
  const clears = list.filter(a => a.fail === null);
  // 時間の集計は、棒になっている回 (押し切れた回と、時間切れのあと押し切った回) を対象にする
  const times = list.map(attemptMs).filter((v): v is number => v !== null);
  const avg = times.length > 0 ? times.reduce((sum, v) => sum + v, 0) / times.length : null;
  const best = times.length > 0 ? Math.min(...times) : null;
  const worst = times.length > 0 ? Math.max(...times) : null;
  const kindCounts = KINDS.map(k => list.filter(a => a.fail?.kind === k.kind).length);
  const kindMax = Math.max(1, ...kindCounts);
  const signed = (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(Math.round(v))}`;

  // マウスの位置にある棒
  const barAt = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const { step, barW } = barLayout(engine.history.length, boxRef.current?.clientWidth ?? rect.width, overflow);
    const i = Math.floor((e.clientX - rect.left - CHART_PAD_L - PAD_X + (step - barW) / 2) / step);
    return i >= 0 && i < engine.history.length ? i : null;
  };
  // 乗せている棒の説明
  const tip = hover !== null && hover < list.length ? list[hover] : null;
  const tipMs = tip ? attemptMs(tip) : null;
  const tipText = !tip ? ""
    : tip.fail === null
      ? t("patChartTipClear", { ms: Math.round(tipMs ?? 0) })
        + (tip.set.limit > 0 && tipMs !== null ? `　${t("patChartTipMargin", { ms: signed(tip.set.limit - tipMs) })}` : "")
      : t(({ early: "patMissEarly", wrong: "patMissWrong", late: "patMissLate", extra: "patMissExtra", short: "patMissShort" } as const)[tip.fail.kind])
        + (tip.fail.overMs !== undefined ? `　${t("patChartTipOver", { ms: Math.round(tip.fail.overMs) })}` : "");
  const box = boxRef.current;
  const tipLeft = hover !== null && box
    ? Math.max(CHART_PAD_L, Math.min(box.clientWidth - 150, CHART_PAD_L + PAD_X + hover * barLayout(list.length, box.clientWidth, overflow).step - box.scrollLeft - 20))
    : 0;

  const stat = (label: string, value: string, on: boolean) => (
    <div className="flex items-center justify-between">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className={`text-xs tabular-nums font-mono ${on ? "text-white" : "text-zinc-400"}`}>{value}</span>
    </div>
  );

  return (
    <Card className="w-full">
      <CardHeader className="pb-1 pt-3 px-3">
        <div className="h-6 flex items-center justify-between">
          <CardTitle className="text-xs text-muted-foreground">{t("patChartTitle")}</CardTitle>
          {/* 棒が端まで来たあとの見せ方: 細くして全部表示 / 最新を追ってスクロール (ほかのモードのグラフと同じ設定)。
              棒グラフの設定だと分かるよう、右端ではなく、棒グラフの右上に置く (右の内訳の欄の幅ぶん、左へ寄せる) */}
          <Segmented<"fit" | "scroll">
            options={["fit", "scroll"] as const}
            value={overflow}
            label={(o) => t(o === "scroll" ? "overflowScroll" : "overflowFit")}
            onChange={onOverflowChange}
            buttonClassName="flex-none px-2 whitespace-nowrap"
            className="mr-[180px]"
          />
        </div>
      </CardHeader>
      <CardContent className="px-3 pb-3 flex">
        {/* 集計の数字。行数は固定で、値が無いときは「—」 */}
        <div className="w-[146px] shrink-0 pr-3 mr-1 border-r border-border flex flex-col gap-1.5">
          <div className="flex items-baseline justify-between">
            <span className="text-xs text-muted-foreground">{t("patChartCount")}</span>
            <span className={`text-2xl leading-none font-bold tabular-nums ${total > 0 ? "text-white" : "text-muted"}`}>
              {total > 0 ? total : "—"}
            </span>
          </div>
          {stat(t("patChartClear"), total > 0 ? `${clears.length} (${Math.round(clears.length * 100 / total)}%)` : "—", total > 0)}
          {stat(t("patChartAvg"), avg !== null ? `${Math.round(avg)}ms` : "—", avg !== null)}
          {stat(t("patChartBest"), best !== null ? `${Math.round(best)}ms` : "—", best !== null)}
          {stat(t("patChartWorst"), worst !== null ? `${Math.round(worst)}ms` : "—", worst !== null)}
        </div>

        {/* 棒グラフ。回が増えて幅を越えたら、棒を細くして全部を収めるか、横にスクロールする (右上で切り替える) */}
        <div className="relative flex-1 min-w-0">
          <div
            ref={boxRef}
            className={overflow === "scroll" ? "relative overflow-x-auto" : "relative overflow-hidden"}
            onWheel={(e) => { if (overflow === "scroll" && boxRef.current) { e.preventDefault(); boxRef.current.scrollLeft += e.deltaY; } }}
          >
            <canvas
              ref={canvasRef}
              width={CHART_PAD_L}
              height={CHART_H}
              className="block mb-1 cursor-pointer"
              onMouseMove={(e) => moveHover(barAt(e))}
              onMouseLeave={() => moveHover(null)}
              // 棒を押すと、その回を出したままにする
              onClick={(e) => { const i = barAt(e); if (i !== null) onHist(i); }}
            />
          </div>
          {tip && (
            <div
              className="pointer-events-none absolute z-10 top-0 border border-zinc-600 rounded px-2 py-1 text-xs whitespace-nowrap"
              style={{ left: tipLeft, background: "rgba(20,20,20,0.95)" }}
            >
              <span className="text-muted-foreground">#{tip.n}</span>
              <span className={`ml-2 ${tip.fail ? "text-red-400" : "text-foreground"}`}>{tipText}</span>
            </div>
          )}
          <canvas ref={axisRef} width={CHART_PAD_L} height={CHART_H} className="absolute left-0 top-0 pointer-events-none" />
        </div>

        {/* 失敗の種類の内訳。行は固定。棒は無彩色 */}
        <div className="w-[176px] shrink-0 pl-3 ml-1 border-l border-border flex flex-col gap-1.5">
          <span className="text-xs text-muted-foreground">{t("patChartKinds")}</span>
          {KINDS.map((k, i) => (
            // 行にマウスを乗せている間、棒グラフでその種類の回の下に白い線を出す。押すとそのままにする (もう一度押すと戻す)
            <button
              key={k.kind}
              type="button"
              aria-pressed={kindFocus === k.kind}
              onClick={() => setKindFocus(kindFocus === k.kind ? null : k.kind)}
              onMouseEnter={() => setKindHover(k.kind)}
              onMouseLeave={() => setKindHover(null)}
              className={`-mx-1 px-1 flex items-center gap-2 rounded text-left cursor-pointer hover:bg-zinc-800 ${kindFocus === k.kind ? "bg-zinc-800" : ""}`}
            >
              <span className={`w-[62px] shrink-0 text-xs ${kindFocus === k.kind || kindHover === k.kind ? "text-white" : "text-muted-foreground"}`}>{t(k.label)}</span>
              <div className="flex-1 h-3">
                {/* 選んでいる (乗せている) 種類は、横棒も明るくする */}
                <div className={`h-full ${kindFocus === k.kind || kindHover === k.kind ? "bg-zinc-200" : "bg-zinc-500"}`} style={{ width: `${kindCounts[i] * 100 / kindMax}%` }} />
              </div>
              <span className={`w-5 text-right text-xs tabular-nums font-mono ${kindCounts[i] > 0 ? "text-white" : "text-zinc-400"}`}>
                {kindCounts[i]}
              </span>
            </button>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
