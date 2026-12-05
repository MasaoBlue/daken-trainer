import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Segmented } from "@/components/ui/segmented";
import { cn } from "@/lib/utils";
import { emphasize } from "@/lib/emphasize";
import type { TFn } from "@/lib/i18n";
import {
  CONSTANT_NOTE_DIVS, SUSTAIN_LIMIT_BYS,
  SUSTAIN_LIMIT_MS_MAX, SUSTAIN_LIMIT_MS_MIN, resolveSustainLimitMs, fmtMs,
} from "../constants";
import type { ConstantState, SustainSettings } from "../types";
import { TargetCountInput } from "./TargetCountInput";
import { ShareOnX } from "./ShareOnX";

// Sustain モード: 間隔の上限 (ms) より遅れずに入力し続ける。速いぶんには失敗にならない。
// (Constant は目標間隔どおり = 速すぎても遅すぎても失敗。Sustain は遅れたときだけ失敗)
//
// 流れは Constant と同じ:
//   ready   … モードを選んだ時点でこの状態。最初の入力で running へ
//   running … 間隔が上限を超えたら FAILED、目標枚数に届いたら CLEAR!
//   done    … 結果を表示。入力し続けている間は結果を残し (armed=false)、
//             一度手を止めると (armed=true) 次の入力で新しい run が始まる
// 設定 (上限 / 枚数 / BPM) を変えると ready に戻る。Start ボタンは無い。記録は保存しない。

interface SustainModeProps {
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
  // 間隔が上限を超えて FAILED になった瞬間に呼ぶ (グラフのその点に印を付ける)
  onDeviation: () => void;
  settings: SustainSettings;
  onSettingsChange: (settings: SustainSettings) => void;
  bpm: number;
  t: TFn;
  // カードの一番上に置く要素 (モード選択)
  header?: ReactNode;
  // 目的の文の下に置く要素 (お手本の音の切り替え)
  guide?: ReactNode;
}

type EndReason = "clear" | "over" | "stopped";

interface RunResult {
  reason: EndReason;
  endless: boolean;          // ∞ (何枚続くか) の run だったか
  laneId: string;            // 入力したレーン ("SCR" / "KEY3" など。共有文の出し分けに使う)
  count: number;             // 上限以内で入力できた枚数
  failedMs: number | null;   // 失敗した interval (over 時のみ)
  overMs: number | null;     // そのうち上限を超えた量 (over 時のみ)
}

interface View {
  state: ConstantState;
  armed: boolean;            // done 中、次の入力で新しい run を始めてよいか
  count: number;
  result: RunResult | null;
  best: number;              // ∞ のときの、現在の設定でのベスト枚数
}

const INITIAL_VIEW: View = { state: "ready", armed: true, count: 0, result: null, best: 0 };

export default function SustainMode({
  onAnyInput,
  offAnyInput,
  onGraphLaneInterval,
  offGraphLaneInterval,
  onGraphLaneReset,
  offGraphLaneReset,
  switchGraphLane,
  setScrResetMs,
  onDeviation,
  settings,
  onSettingsChange,
  bpm,
  t,
  header,
  guide,
}: SustainModeProps) {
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

  const limitMs = () => resolveSustainLimitMs(settingsRef.current, bpmRef.current);

  // ms 入力欄の文字列 (入力途中の値を持つ。範囲内の数値になった時点で設定に反映する)
  const [limitText, setLimitText] = useState(String(settings.limitMs));
  useEffect(() => { setLimitText(String(settings.limitMs)); }, [settings.limitMs]);

  // マウント時 + 設定 / BPM 変更時: ready に戻す。
  // 上限ちょうど付近の入力が連続の途切れ判定で中断されないよう、reset 閾値を上限の 2.5 倍に広げる
  // (Constant と同じ)。
  const limitForEffect = resolveSustainLimitMs(settings, bpm);
  useEffect(() => {
    update(INITIAL_VIEW);
    setScrResetMs(limitForEffect !== null ? Math.max(500, Math.round(limitForEffect * 2.5)) : null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [limitForEffect, settings.targetCount]);

  // モードを抜けたら reset 閾値を既定値に戻す
  useEffect(() => () => setScrResetMs(null), [setScrResetMs]);

  const finish = useCallback((reason: EndReason, failedMs: number | null, overMs: number | null) => {
    const v = viewRef.current;
    const endless = settingsRef.current.targetCount === null;
    update({
      state: "done",
      // 手を止めて終わった場合は、既に入力が途切れているのでそのまま次を受け付ける
      armed: reason === "stopped",
      best: endless ? Math.max(v.best, v.count) : v.best,
      result: { reason, endless, laneId: laneRef.current, count: v.count, failedMs, overMs },
    });
  }, [update]);

  // graphLane の interval 確定 (2 枚目以降)。running 中だけ判定する。
  // run の 1 枚目は interval を持たないので onFirstInput 側で数える。
  // intervalMs は小数第 1 位までの値。判定も表示もこの値で行う (グラフのバーと同じ値)
  const onInterval = useCallback((intervalMs: number, _dir: number) => {
    if (viewRef.current.state !== "running") return;
    const limit = limitMs();
    if (limit === null) return;
    // 遅れたときだけ失敗 (速いぶんには構わない)
    if (intervalMs > limit) {
      onDeviation();
      finish("over", intervalMs, intervalMs - limit);
      return;
    }
    const count = viewRef.current.count + 1;
    update({ count });
    const goal = settingsRef.current.targetCount;
    if (goal !== null && count >= goal) finish("clear", null, null);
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
      if (v.count < 2) update({ state: "ready", armed: true, count: 0 });
      else finish("stopped", null, null);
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
  const limitForDisplay = limitForEffect !== null ? Math.round(limitForEffect * 10) / 10 : 0;
  const shown = state === "ready" ? 0 : count;

  // 結果の詳細は最大 2 行 (表示欄の高さを固定しているため)。
  // 上限を超えたときは「何回目か」と「実際の間隔 (超えた量)」を 1 行ずつ出す
  // (回数が 3 桁になっても 1 行に収まるよう分ける)。平均間隔は下のグラフ欄に出ているので出さない
  const detailLines: ReactNode[] = [];
  if (result) {
    if (result.reason === "over" && result.failedMs !== null && result.overMs !== null) {
      detailLines.push(
        <div key="nth" className="text-center text-muted-foreground tabular-nums">{t("nth", { n: result.count + 1 })}</div>,
        <div key="over" className="text-center font-bold tabular-nums text-red-400">
          {fmtMs(result.failedMs)}ms (+{fmtMs(Math.max(0.1, result.overMs))}ms)
        </div>,
      );
    }
    if (result.reason === "stopped" && !result.endless) {
      detailLines.push(
        <div key="stop" className="text-center text-muted-foreground tabular-nums">{t("stoppedAt", { n: result.count })}</div>,
      );
    }
  }

  // 共有するのは、目標を達成したとき (CLEAR!) と、無制限で 2 回以上続けたとき (FINISH!)。
  // FAILED と、回数指定で手を止めたときは出さない
  const shareText = result && (result.endless ? result.count >= 2 : result.reason === "clear")
    ? (() => {
        const act = result.laneId === "SCR"
          ? t("tweetActScr", { n: result.count })
          : t("tweetActKey", { n: result.count, key: result.laneId.replace("KEY", "") });
        return settings.limitBy === "ms"
          ? t("tweetSustainMs", { act, ms: limitForDisplay })
          : t("tweetSustainNote", { act, bpm, div: settings.noteDiv, ms: limitForDisplay });
      })()
    : null;

  return (
    <Card className="h-fit shrink-0 w-[170px]">
      {header}
      <CardContent className="px-3 py-3 flex flex-col gap-2">
        {/* 間隔の上限: 指定方法 (刻み / ms) と、その値。どちらも 1 段なので切り替えても高さは変わらない */}
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">{t("sustainLimit")}</span>
          <Segmented
            options={SUSTAIN_LIMIT_BYS}
            value={settings.limitBy}
            disabled={locked}
            label={(b) => b === "note" ? t("note") : "ms"}
            onChange={(limitBy) => onSettingsChange({ ...settings, limitBy })}
          />
          <div className="h-7 flex items-center">
            {settings.limitBy === "note" ? (
              <Segmented
                options={CONSTANT_NOTE_DIVS}
                value={settings.noteDiv}
                disabled={locked}
                className="w-full"
                onChange={(noteDiv) => onSettingsChange({ ...settings, noteDiv })}
              />
            ) : (
              <div className="flex items-center gap-1.5 w-full justify-end">
                <input
                  type="number"
                  min={SUSTAIN_LIMIT_MS_MIN} max={SUSTAIN_LIMIT_MS_MAX}
                  value={limitText}
                  disabled={locked}
                  onChange={e => {
                    setLimitText(e.target.value);
                    const v = parseInt(e.target.value);
                    if (!isNaN(v) && v >= SUSTAIN_LIMIT_MS_MIN && v <= SUSTAIN_LIMIT_MS_MAX && v !== settings.limitMs) {
                      onSettingsChange({ ...settings, limitMs: v });
                    }
                  }}
                  onBlur={e => {
                    // 範囲外・空欄は範囲内に丸めて確定する
                    const v = parseInt(e.target.value);
                    const resolved = isNaN(v)
                      ? settings.limitMs
                      : Math.min(SUSTAIN_LIMIT_MS_MAX, Math.max(SUSTAIN_LIMIT_MS_MIN, v));
                    setLimitText(String(resolved));
                    if (resolved !== settings.limitMs) onSettingsChange({ ...settings, limitMs: resolved });
                  }}
                  className="w-16 bg-input border border-border text-foreground font-mono text-sm px-1.5 py-0.5 rounded disabled:opacity-50"
                />
                <span className="text-xs text-muted-foreground">ms</span>
              </div>
            )}
          </div>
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

        {/* 目的: 今の設定で何をすればよいかを 1 文で。
            選択肢を選ぶ → 何に挑戦するかを確認する → 入力を始める、の順に上から読めるよう、選択肢の下に置く。
            指定方法で行数が変わるので、高さは 3 行ぶんで固定する */}
        <div className="whitespace-pre-line min-h-[71px] text-xs leading-relaxed rounded-md bg-muted px-2 py-1.5 text-zinc-300">
          {/* 判定に効く数値 (上限の ms) だけを、選択中のボタンと同じ青の太字で強調する */}
          {emphasize(settings.limitBy === "ms"
            ? t("sustainGoalMs", { ms: limitForDisplay })
            : t("sustainGoalNote", { bpm, div: settings.noteDiv, ms: limitForDisplay }))}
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

        {/* 結果 + 次に何をすればよいか。高さは Constant と同じ値で固定する
            (判定 1 行 + 詳細 2 行 + 共有ボタン + 案内 1 行。状態が変わってもカードの高さが変わらないようにする) */}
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
