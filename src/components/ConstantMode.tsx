import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Segmented } from "@/components/ui/segmented";
import { cn } from "@/lib/utils";
import { emphasize } from "@/lib/emphasize";
import { signedMs, type TFn } from "@/lib/i18n";
import {
  CONSTANT_LEVELS, CONSTANT_NOTE_DIVS, CONSTANT_TOLERANCE_BYS,
  CONSTANT_TOLERANCE_MS_MIN, CONSTANT_TOLERANCE_MS_MAX, resolveConstantRatio,
} from "../constants";
import { TargetCountInput } from "./TargetCountInput";
import { ShareOnX } from "./ShareOnX";
import type { ConstantResult, ConstantSettings, ConstantState } from "../types";

// Constant モード: 指定テンポ (BPM × 音符) の間隔を保ったまま、目標枚数を回し切る。
//
// 流れ:
//   ready   … モードを選んだ時点でこの状態。最初の入力で running へ
//   running … 間隔が許容幅を外れたら FAILED、目標枚数に届いたら CLEAR!
//   done    … 結果を表示。回し続けている間は結果を残し (armed=false)、
//             一度手を止めると (armed=true) 次の入力で新しい run が始まる
// 設定 (音符 / 枚数 / 判定 / BPM) を変えると ready に戻る。Start ボタンは無い。

interface ConstantModeProps {
  // 任意レーンのカウント済み入力ごとに発火 (run 開始とレーン自動検出に使う)
  onAnyInput: (cb: (laneId: string, nowJs: number) => void) => void;
  offAnyInput: (cb: (laneId: string, nowJs: number) => void) => void;
  // graphLane の interval / session reset 通知
  onGraphLaneInterval: (cb: (intervalMs: number, dir: number) => void) => void;
  offGraphLaneInterval: (cb: (intervalMs: number, dir: number) => void) => void;
  onGraphLaneReset: (cb: (finalCount: number) => void) => void;
  offGraphLaneReset: (cb: (finalCount: number) => void) => void;
  // 検出されたレーンに graphLane を切り替える
  switchGraphLane: (laneId: string) => void;
  setScrResetMs: (ms: number | null) => void;
  onComplete: (result: ConstantResult) => void;
  // 間隔が許容範囲を外れて FAILED になった瞬間に呼ぶ (グラフのその点に印を付ける)
  onDeviation: () => void;
  settings: ConstantSettings;
  onSettingsChange: (settings: ConstantSettings) => void;
  bpm: number;
  t: TFn;
  // カードの一番上に置く要素 (モード選択)
  header?: ReactNode;
  // 目的の文の下に置く要素 (お手本の音の切り替え)
  guide?: ReactNode;
}

type EndReason = "clear" | "deviation" | "stopped";

interface RunResult {
  reason: EndReason;
  endless: boolean;          // ∞ (何枚続くか) の run だったか
  laneId: string;            // 入力したレーン ("SCR" / "KEY3" など。共有文の出し分けに使う)
  count: number;             // 許容幅内で回せた枚数
  devMs: number | null;      // 失敗した interval の target からのズレ (deviation 時のみ)
  // 失敗した interval が許容範囲の端をどれだけ越えたか (deviation 時のみ。画面にはこちらを出す)。
  // 遅すぎ = 上限からの超過 (+) / 速すぎ = 下限からの超過 (−)
  overMs: number | null;
  avgDevMs: number | null;   // 成功 interval の平均ズレ
  maxDevMs: number | null;   // 成功 interval の最大ズレ (符号付き)
}

interface View {
  state: ConstantState;
  armed: boolean;            // done 中、次の入力で新しい run を始めてよいか
  count: number;
  result: RunResult | null;
  best: number;              // ∞ のときの、現在の設定でのベスト枚数
}

const INITIAL_VIEW: View = { state: "ready", armed: true, count: 0, result: null, best: 0 };

export default function ConstantMode({
  onAnyInput,
  offAnyInput,
  onGraphLaneInterval,
  offGraphLaneInterval,
  onGraphLaneReset,
  offGraphLaneReset,
  switchGraphLane,
  setScrResetMs,
  onComplete,
  onDeviation,
  settings,
  onSettingsChange,
  bpm,
  t,
  header,
  guide,
}: ConstantModeProps) {
  // 入力コールバックは描画と無関係なタイミングで来るので、最新値は ref で持つ
  const [view, setView] = useState<View>(INITIAL_VIEW);
  const viewRef = useRef<View>(INITIAL_VIEW);
  const update = useCallback((patch: Partial<View>) => {
    viewRef.current = { ...viewRef.current, ...patch };
    setView(viewRef.current);
  }, []);

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const bpmRef = useRef(bpm);
  bpmRef.current = bpm;
  // 今の run で入力しているレーン (共有文で「スクラッチを回した / n鍵盤を連打した」を出し分ける)
  const laneRef = useRef("SCR");
  const intervalsRef = useRef<number[]>([]);

  const targetMs = () => 60000 / bpmRef.current / (settingsRef.current.noteDiv / 4);

  // マウント時 + 設定 / BPM 変更時: ready に戻す。
  // 遅いテンポでも連皿の途切れ判定で中断されないよう、reset 閾値を target の 2.5 倍に広げる。
  useEffect(() => {
    intervalsRef.current = [];
    update(INITIAL_VIEW);
    setScrResetMs(bpm > 0 ? Math.max(500, Math.round(targetMs() * 2.5)) : null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.noteDiv, settings.thresholdRatio, settings.toleranceBy, settings.toleranceMs, settings.targetCount, bpm]);

  // 許容誤差 (ms 指定) の入力欄。入力途中の文字列を持ち、範囲内の値になったら設定に反映する
  const [tolText, setTolText] = useState(String(settings.toleranceMs));
  useEffect(() => { setTolText(String(settings.toleranceMs)); }, [settings.toleranceMs]);

  // モードを抜けたら reset 閾値を既定値に戻す
  useEffect(() => () => setScrResetMs(null), [setScrResetMs]);

  const finish = useCallback((reason: EndReason, devMs: number | null) => {
    const s = settingsRef.current;
    const v = viewRef.current;
    const target = targetMs();
    const ivs = intervalsRef.current;
    const devs = ivs.map(iv => iv - target);
    const avgDevMs = devs.length > 0 ? devs.reduce((a, b) => a + b, 0) / devs.length : null;
    const maxDevMs = devs.length > 0 ? devs.reduce((a, b) => Math.abs(b) > Math.abs(a) ? b : a, 0) : null;
    const endless = s.targetCount === null;
    // 許容範囲の端 (target ± 許容幅) からの超過。丸めで 0.0 にならないよう、最小でも 0.1ms にする
    const tol = target * resolveConstantRatio(s, bpmRef.current);
    const overMs = devMs === null ? null
      : devMs < 0 ? Math.min(-0.1, devMs + tol) : Math.max(0.1, devMs - tol);

    update({
      state: "done",
      // 手を止めて終わった場合は、既に入力が途切れているのでそのまま次を受け付ける
      armed: reason === "stopped",
      best: endless ? Math.max(v.best, v.count) : v.best,
      result: { reason, endless, laneId: laneRef.current, count: v.count, devMs, overMs, avgDevMs, maxDevMs },
    });

    onComplete({
      date: new Date().toISOString(),
      bpm: bpmRef.current,
      noteDivision: s.noteDiv,
      targetIntervalMs: Math.round(target),
      targetCount: s.targetCount,
      achievedCount: v.count,
      success: reason === "clear",
      endReason: reason === "clear" ? "success" : reason === "deviation" ? "deviation" : "timeout",
      failedIntervalMs: devMs !== null ? Math.round(target + devMs) : null,
      failedDeviationMs: devMs !== null ? Math.round(devMs) : null,
      avgIntervalMs: ivs.length > 0 ? Math.round(ivs.reduce((a, b) => a + b, 0) / ivs.length) : null,
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onComplete, update]);

  // graphLane の interval 確定 (2 枚目以降)。running 中だけ判定する。
  // run の 1 枚目は interval を持たないので onFirstInput 側で数える。
  const onInterval = useCallback((intervalMs: number, _dir: number) => {
    if (viewRef.current.state !== "running") return;
    const target = targetMs();
    const dev = intervalMs - target;
    if (Math.abs(dev) / target > resolveConstantRatio(settingsRef.current, bpmRef.current)) {
      onDeviation();
      finish("deviation", dev);
      return;
    }
    intervalsRef.current.push(intervalMs);
    const count = viewRef.current.count + 1;
    update({ count });
    const goal = settingsRef.current.targetCount;
    if (goal !== null && count >= goal) finish("clear", null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finish, update, onDeviation]);
  useEffect(() => {
    onGraphLaneInterval(onInterval);
    return () => offGraphLaneInterval(onInterval);
  }, [onGraphLaneInterval, offGraphLaneInterval, onInterval]);

  // graphLane の入力が途切れた
  const onReset = useCallback(() => {
    const v = viewRef.current;
    if (v.state === "running") {
      // 1 枚だけで止まった場合は間隔を一度も判定していないので、結果を出さず入力待ちに戻す
      // (皿に触れただけで FAILED が出るのを防ぐ)
      if (v.count < 2) update({ state: "ready", armed: true, count: 0 });
      else finish("stopped", null);
    } else if (v.state === "done" && !v.armed) {
      update({ armed: true });
    }
  }, [finish, update]);
  useEffect(() => {
    onGraphLaneReset(onReset);
    return () => offGraphLaneReset(onReset);
  }, [onGraphLaneReset, offGraphLaneReset, onReset]);

  // 任意レーンの入力。ready (または手を止めたあとの done) なら、そのレーンで run を始める。
  // App 側では interval 通知のあとに呼ばれるので、run の 1 枚目はここで数える。
  const onFirstInput = useCallback((laneId: string, _nowJs: number) => {
    const v = viewRef.current;
    if (v.state === "running") return;
    if (v.state === "done" && !v.armed) return;
    intervalsRef.current = [];
    switchGraphLane(laneId);
    laneRef.current = laneId;
    update({ state: "running", armed: false, count: 1, result: null });
  }, [switchGraphLane, update]);
  useEffect(() => {
    onAnyInput(onFirstInput);
    return () => offAnyInput(onFirstInput);
  }, [onAnyInput, offAnyInput, onFirstInput]);

  // ---- 表示 ----
  const { state, armed, count, result, best } = view;
  const locked = state === "running";
  const endless = settings.targetCount === null;
  const targetForDisplay = bpm > 0 ? 60000 / bpm / (settings.noteDiv / 4) : 0;
  const level = CONSTANT_LEVELS.find(l => l.ratio === settings.thresholdRatio) ?? CONSTANT_LEVELS[1];
  const shown = state === "ready" ? 0 : count;

  // 結果の詳細は最大 2 行 (表示欄の高さを固定しているため)。
  // 優先順: 失敗理由 → 平均ズレ → 最大ズレ
  const detailLines: ReactNode[] = [];
  if (result) {
    // 失敗理由の数値は、目標からのズレではなく、許容範囲の上限 / 下限をどれだけ越えたか
    if (result.reason === "deviation" && result.devMs !== null && result.overMs !== null) {
      detailLines.push(
        <div key="dev" className="flex items-baseline justify-center gap-2">
          <span className="text-muted-foreground tabular-nums">{t("nth", { n: result.count + 1 })}</span>
          <span className={cn("font-bold tabular-nums", result.devMs < 0 ? "text-blue-400" : "text-red-400")}>
            {result.devMs < 0 ? "FAST" : "SLOW"} {signedMs(result.overMs)}
          </span>
        </div>,
      );
    }
    if (result.reason === "stopped" && !result.endless) {
      detailLines.push(
        <div key="stop" className="text-center text-muted-foreground tabular-nums">{t("stoppedAt", { n: result.count })}</div>,
      );
    }
    if ((result.reason === "clear" || result.endless) && result.avgDevMs !== null && result.maxDevMs !== null) {
      detailLines.push(
        <div key="avg" className="flex justify-between">
          <span className="text-muted-foreground">{t("avgDev")}</span>
          <span className="tabular-nums">{signedMs(result.avgDevMs)}</span>
        </div>,
      );
      if (detailLines.length < 2) {
        detailLines.push(
          <div key="max" className="flex justify-between">
            <span className="text-muted-foreground">{t("maxDev")}</span>
            <span className="tabular-nums">{signedMs(result.maxDevMs)}</span>
          </div>,
        );
      }
    }
  }

  // 許容誤差の表記 (±20% / ±10ms)。目的の文と共有文で使う
  const tolLabel = settings.toleranceBy === "ms" ? `±${settings.toleranceMs}ms` : `±${Math.round(level.ratio * 100)}%`;

  // 共有するのは、目標を達成したとき (CLEAR!) と、無制限で 2 回以上続けたとき (FINISH!)。
  // FAILED と、回数指定で手を止めたときは出さない
  const shareText = result && (result.endless ? result.count >= 2 : result.reason === "clear")
    ? t("tweetConstant", {
        act: result.laneId === "SCR"
          ? t("tweetActScr", { n: result.count })
          : t("tweetActKey", { n: result.count, key: result.laneId.replace("KEY", "") }),
        bpm, div: settings.noteDiv, ms: Math.round(targetForDisplay * 10) / 10,
        tol: tolLabel,
      })
    : null;

  return (
    <Card className="h-fit shrink-0 w-[170px]">
      {header}
      <CardContent className="px-3 py-3 flex flex-col gap-2">
        {/* 音符 */}
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">{t("note")}</span>
          <Segmented
            options={CONSTANT_NOTE_DIVS}
            value={settings.noteDiv}
            disabled={locked}
            onChange={(noteDiv) => onSettingsChange({ ...settings, noteDiv })}
          />
        </div>

        {/* 目標枚数 */}
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">{t("count")}</span>
          <TargetCountInput
            value={settings.targetCount}
            disabled={locked}
            t={t}
            onChange={(targetCount) => onSettingsChange({ ...settings, targetCount })}
          />
        </div>

        {/* 判定 (許容幅) */}
        <div className="flex flex-col gap-1">
          {/* 指定方法 (% / ms) は見出しの行の右に置く (カードの高さを増やさないため) */}
          <div className="flex items-center justify-between">
            <span className="text-xs text-muted-foreground">{t("level")}</span>
            <Segmented
              options={CONSTANT_TOLERANCE_BYS}
              value={settings.toleranceBy}
              disabled={locked}
              label={(b) => b === "ratio" ? "%" : "ms"}
              onChange={(toleranceBy) => onSettingsChange({ ...settings, toleranceBy })}
              className="w-auto"
              buttonClassName="flex-none h-5 px-2"
            />
          </div>
          {/* どちらも 1 段なので、切り替えても高さは変わらない */}
          <div className="h-7 flex items-center">
            {settings.toleranceBy === "ratio" ? (
              // % は目標間隔に対する割合。実際の ms 範囲はグラフの許容ラインで示す。狭い順に並べる
              <Segmented
                options={CONSTANT_LEVELS.map(l => l.id).reverse()}
                value={level.id}
                label={(id) => `±${Math.round((CONSTANT_LEVELS.find(l => l.id === id)?.ratio ?? 0) * 100)}%`}
                disabled={locked}
                className="w-full"
                onChange={(id) => {
                  const next = CONSTANT_LEVELS.find(l => l.id === id);
                  if (next) onSettingsChange({ ...settings, thresholdRatio: next.ratio });
                }}
              />
            ) : (
              <div className="flex items-center gap-1.5 w-full justify-end">
                <span className="text-xs text-muted-foreground">±</span>
                <input
                  type="number"
                  min={CONSTANT_TOLERANCE_MS_MIN} max={CONSTANT_TOLERANCE_MS_MAX}
                  value={tolText}
                  disabled={locked}
                  onChange={e => {
                    setTolText(e.target.value);
                    const v = parseInt(e.target.value);
                    if (!isNaN(v) && v >= CONSTANT_TOLERANCE_MS_MIN && v <= CONSTANT_TOLERANCE_MS_MAX && v !== settings.toleranceMs) {
                      onSettingsChange({ ...settings, toleranceMs: v });
                    }
                  }}
                  onBlur={e => {
                    // 範囲外・空欄は範囲内に丸めて確定する
                    const v = parseInt(e.target.value);
                    const resolved = isNaN(v)
                      ? settings.toleranceMs
                      : Math.min(CONSTANT_TOLERANCE_MS_MAX, Math.max(CONSTANT_TOLERANCE_MS_MIN, v));
                    setTolText(String(resolved));
                    if (resolved !== settings.toleranceMs) onSettingsChange({ ...settings, toleranceMs: resolved });
                  }}
                  className="w-16 bg-input border border-border text-foreground font-mono text-sm px-1.5 py-0.5 rounded disabled:opacity-50"
                />
                <span className="text-xs text-muted-foreground">ms</span>
              </div>
            )}
          </div>
        </div>

        {/* 目的: 今の設定で何をすればよいかを 1 文で。
            選択肢を選ぶ → 何に挑戦するかを確認する → 入力を始める、の順に上から読めるよう、選択肢の下に置く */}
        <div className="whitespace-pre-line text-xs leading-relaxed rounded-md bg-muted px-2 py-1.5 text-zinc-300">
          {/* 判定に効く数値 (目標の ms と許容誤差) だけを、選択中のボタンと同じ青の太字で強調する */}
          {emphasize(t("goalPrefix", { bpm, div: settings.noteDiv, ms: Math.round(targetForDisplay * 10) / 10 }))}
          <br />
          {emphasize(t("goalTolerance", { tol: tolLabel }))}
          <br />
          {endless ? t("goalEndless") : t("goalCount", { n: settings.targetCount ?? 0 })}
        </div>

        {guide}

        {/* 進捗 */}
        <div className="border-t border-border pt-2">
          <div className={cn(
            "text-3xl font-bold tabular-nums text-center leading-tight",
            locked || shown > 0 ? "text-foreground" : "text-zinc-700",
          )}>
            {shown > 0 ? shown : "—"}
            {!endless && <span className="text-sm font-normal text-muted-foreground"> / {settings.targetCount}</span>}
          </div>
          {endless ? (
            <div className="text-xs text-muted-foreground text-center tabular-nums">
              BEST {best > 0 ? best : "—"}
            </div>
          ) : (
            <div className="h-1 mt-1.5 rounded-full bg-muted overflow-hidden">
              <div
                className="h-full bg-primary"
                style={{ width: `${Math.min(100, (shown / (settings.targetCount ?? 1)) * 100)}%` }}
              />
            </div>
          )}
        </div>

        {/* 結果 + 次に何をすればよいか。
            高さは「判定 1 行 + 詳細 2 行 + 共有ボタン + 案内 1 行」ぶんで固定する。状態が変わっても
            カードの高さが変わらないので、終了時に左カラムが伸びてスクロールバーが出ることがない。 */}
        <div className="h-[114px] flex flex-col justify-center gap-1 text-xs">
          {result && (
            <div className={cn(
              "text-base font-bold text-center",
              result.endless || result.reason === "clear" ? "text-green-400" : "text-red-400",
            )}>
              {result.endless ? "FINISH!" : result.reason === "clear" ? "CLEAR!" : "FAILED"}
            </div>
          )}
          {detailLines}
          {shareText !== null && <ShareOnX text={shareText} />}
          {state === "ready" && (
            <span className="animate-pulse text-center">{t("promptStart")}</span>
          )}
          {state === "done" && (armed ? (
            <span className="animate-pulse text-center">{t("promptRetry")}</span>
          ) : (
            <span className="text-muted-foreground text-center">{t("promptKeep")}</span>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
