import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Segmented } from "@/components/ui/segmented";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { emphasize } from "@/lib/emphasize";
import type { TFn, TextKey } from "@/lib/i18n";
import {
  CLASSIC_DIRS, CLASSIC_IDS, PATTERN_ADJACENT_COUNTS, PATTERN_JARI_COUNTS, PATTERN_JARI_LIMITS, PATTERN_JARI_LIMIT_BYS, PATTERN_JARI_NOTE_DIVS, PATTERN_JARI_VIEWS, resolveJariLimitMs, PATTERN_JARI_RETRIES, PATTERN_JARI_START_LIMITS, patternIsSets, patternSetSize, PATTERN_CHORD_SIZES, PATTERN_KINDS_SHOWN, PATTERN_SIGHT_COUNTS,
  PATTERN_CHORD_GAPS, PATTERN_PITCHES, PATTERN_TRILL_KEYS, PATTERN_TRILL_REPEATS, PATTERN_SIGHT_SETS, PATTERN_STREAM_COUNTS, PATTERN_VISIBLES, classicHasDir, patternGoal, trillPairs,
  type ClassicDir, type ClassicId, type PatternEngine, type PatternKind, type PatternMissKind, type PatternSettings,
} from "@/lib/pattern";

// Pattern モード: お手本の譜面 (レーンの見出しの上に固定で表示) を、下の段から順に入力する。
// 進行と判定は PatternEngine (lib/pattern.ts)、お手本の描画は App の描画ループ (lib/patternDraw.ts) が行い、
// このカードは設定と結果の表示だけを受け持つ。Start ボタンは無く、最初の入力で始まる。
// 途中でやめるときは、進行中だけ出る「キャンセル」を押す。

interface PatternModeProps {
  // 任意レーンのカウント済み入力ごとに発火 (鍵盤は押した瞬間、スクラッチは 1 回の入力ごと)
  onAnyInput: (cb: (laneId: string, nowJs: number) => void) => void;
  offAnyInput: (cb: (laneId: string, nowJs: number) => void) => void;
  // 進行を持つエンジン。描画ループからも参照するので App が持つ
  engine: PatternEngine;
  // アプリ全体の BPM (ジャリの制限時間を刻みで決めるときに使う)
  bpm: number;
  settings: PatternSettings;
  onSettingsChange: (settings: PatternSettings) => void;
  side: "1P" | "2P";
  t: TFn;
  // カードの一番上に置く要素 (モード選択)
  header?: ReactNode;
}

const KIND_LABELS: Record<PatternKind, TextKey> = {
  sight: "patKindSight", jari: "patKindJari", scratch: "patKindScratch", chord: "patKindChord", classic: "patKindClassic", trill: "patKindTrill",
};
const CLASSIC_LABELS: Record<ClassicId, TextKey> = {
  stairs: "patStairs", double: "patDouble", spiral: "patSpiral", white: "patWhite", black: "patBlack",
  adjacent: "patAdjacent", adjrand: "patAdjRand", cross: "patCross", c4756: "pat4756",
};
const DIR_LABELS: Record<ClassicDir, TextKey> = { up: "patDirUp", down: "patDirDown", mixed: "patDirMixed" };
const MISS_LABELS: Record<PatternMissKind, TextKey> = { extra: "patMissExtra", short: "patMissShort", wrong: "patMissWrong", early: "patMissEarly", late: "patMissLate" };
// 回数 / 段数の選択肢の表示。0 は無限
const countLabel = (n: number) => n === 0 ? "∞" : String(n);

const fmt = (ms: number | null) => ms === null ? "—" : `${Math.round(ms)}ms`;

export default function PatternMode({
  onAnyInput, offAnyInput, engine, bpm, settings, onSettingsChange, side, t, header,
}: PatternModeProps) {
  // ジャリの制限時間 (ms)。刻みで決めているときは、BPM から計算した値
  const jariLimitMs = resolveJariLimitMs(settings, bpm);
  // エンジンに渡す設定: 制限時間を、計算した値に置き換える
  const engineSettings = useMemo(() => ({ ...settings, jariLimit: jariLimitMs }), [settings, jariLimitMs]);
  // エンジンの状態が変わるたびに描き直す
  const [, setVersion] = useState(0);
  useEffect(() => {
    engine.onChange = () => setVersion(v => v + 1);
    return () => { engine.onChange = () => {}; };
  }, [engine]);

  // 設定や 1P / 2P を変えたら、最初 (入力待ち) に戻す
  useEffect(() => { engine.configure(engineSettings, side); }, [engine, engineSettings, side]);

  useEffect(() => {
    const cb = (laneId: string, nowJs: number) => engine.onInput(laneId, nowJs);
    onAnyInput(cb);
    return () => offAnyInput(cb);
  }, [engine, onAnyInput, offAnyInput]);

  const { phase, armed, result } = engine;
  const locked = phase === "countdown" || phase === "running";
  // 段を途切れずに出す種類か (低速とジャリは、ノーツをまとめて出して回数で数える)
  const stream = !patternIsSets(settings);
  const setSize = patternSetSize(settings);
  // 入力する量 (認識は譜面の回数、ほかは段数)。0 は無限
  const goalCount = patternGoal(settings);
  const infinite = goalCount === 0;
  // 進捗に出す数。認識を 1 回だけやるときは、回数 (0 か 1) ではなくノーツの数で見せる
  const singleSet = !stream && goalCount === 1;
  const total = singleSet ? setSize : goalCount;
  const shown = phase === "ready" ? 0 : singleSet ? engine.index : engine.count;
  const set = (patch: Partial<PatternSettings>) => onSettingsChange({ ...settings, ...patch });
  // 同時押しが出る設定か (同時の猶予の行を出すかどうか)
  const hasChord = settings.kind === "scratch" || settings.kind === "chord"
    || (settings.kind === "classic" && ["double", "spiral", "adjacent", "adjrand", "c4756"].includes(settings.classic))
    || (settings.kind === "trill" && [...settings.trillA, ...settings.trillB].some(n => n > 1));

  const row = (label: string, control: ReactNode) => (
    <div className="h-6 flex items-center justify-between gap-2">
      <span className="text-xs text-muted-foreground shrink-0">{label}</span>
      {control}
    </div>
  );
  const smallSelect = <T extends string | number>(
    value: T, options: ReadonlyArray<T>, label: (v: T) => string, onChange: (v: T) => void, width = "w-[84px]",
  ) => (
    <Select
      value={String(value)}
      disabled={locked}
      onValueChange={(v) => { const o = options.find(x => String(x) === v); if (o !== undefined) onChange(o); }}
    >
      <SelectTrigger className={cn("h-6 text-xs", width)}><SelectValue /></SelectTrigger>
      <SelectContent>
        {options.map(o => <SelectItem key={String(o)} value={String(o)} className="text-xs">{label(o)}</SelectItem>)}
      </SelectContent>
    </Select>
  );

  // トリルの組の鍵盤の数の候補 (複数選べる)。選んだ数の中から、形ごとにランダムに決める。
  // 候補が空になる操作と、相手の組と合わせて使える組み合わせが無くなる操作 (4 だけ - 4 だけ) はできない
  const trillToggles = (sizes: number[], other: number[], onChange: (sizes: number[]) => void) => (
    <div className="flex w-[84px] rounded-md border border-border overflow-hidden">
      {PATTERN_TRILL_KEYS.map((n, i) => {
        const on = sizes.includes(n);
        const next = on ? sizes.filter(x => x !== n) : [...sizes, n].sort((a, b) => a - b);
        const ok = next.length > 0 && trillPairs(next, other).length > 0;
        return (
          <button
            key={n}
            type="button"
            aria-pressed={on}
            disabled={locked || !ok}
            onClick={() => onChange(next)}
            className={cn(
              "flex-1 min-w-0 h-6 text-xs transition-colors",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              (locked || (!ok && !on)) && "opacity-50 cursor-not-allowed",
              i > 0 && "border-l border-border",
              on
                ? "bg-primary/20 text-primary-soft shadow-[inset_0_0_0_1px_hsl(var(--primary)/0.55)]"
                : "text-muted-foreground hover:bg-muted",
            )}
          >
            {n}
          </button>
        );
      })}
    </div>
  );

  // 間違えたら終わる設定か (false = ミスを数えて続ける)
  const strict = settings.missEnds;
  const amount = infinite ? t(strict ? "patAmountInf" : "patAmountForever") : t(stream ? "patAmountRows" : "patAmountSets", { n: goalCount });
  // 定番の形の呼び名: 形 + (隣接同時は同時に押す数) + 向き
  const classicName = t(CLASSIC_LABELS[settings.classic])
    + (settings.classic === "adjrand" ? settings.adjacentCount : "")
    + (classicHasDir(settings.classic) ? "・" + t(DIR_LABELS[settings.classicDir]) : "");
  const goal = !stream
    ? (singleSet ? t("patGoalSight", { n: setSize })
      // 低速の無限は区切らずに出し続ける。ジャリは無限でも 1 回分ずつ出す
      : infinite && settings.kind === "sight" ? t("patGoalSightInf", { amount })
      : t("patGoalSightSets", { n: setSize, amount }))
    : settings.kind === "scratch"
    ? t("patGoalScratch", { keys: side === "1P" ? "1-3" : "5-7", amount })
    : settings.kind === "chord"
    ? t("patGoalChord", { amount })
    : settings.kind === "trill"
    ? t("patGoalTrill", { a: settings.trillA.join("/"), b: settings.trillB.join("/"), amount })
    : t("patGoalClassic", { name: classicName, amount });

  // 結果の詳細 (最大 3 行)。認識の練習は「出てから押すまで」、ほかは「1 段あたり」を主に見る
  const details: [string, string][] = [];
  if (result) {
    if (!stream) {
      details.push([t("patFirst"), fmt(result.firstMs)], [t("patTotal"), fmt(result.totalMs)]);
    } else {
      details.push([t("patPerRow"), fmt(result.avgRowMs)]);
    }
    // ミス: 間違えて終わったときはその種類 (多い / 足りない / 誤入力)、続行の設定なら数
    if (engine.fail) details.push([t("patMiss"), t(MISS_LABELS[engine.fail.kind])]);
    else if (!strict) details.push([t("patMiss"), String(result.misses)]);
    // 詳細は 3 行まで
    if (stream && result.avgSkewMs !== null && details.length < 3) details.push([t("patSkew"), fmt(result.avgSkewMs)]);
  }

  return (
    <Card className="h-fit shrink-0 w-[170px]">
      {header}
      <CardContent className="px-3 py-3 flex flex-col gap-2">
        {/* 種類。選べる種類が 1 つだけのときは出さない */}
        {PATTERN_KINDS_SHOWN.length > 1
          && row(t("patKind"), smallSelect(settings.kind, PATTERN_KINDS_SHOWN, k => t(KIND_LABELS[k]), kind => set({ kind }), "w-[96px]"))}

        {/* 種類ごとの設定。行数は設定で変わるので、一番多いときの高さで固定する (ジャリ = 10 行で 276px。トリルは 9 行)。
            行が多いので、1 行の高さは 24px に詰める */}
        <div className="h-[276px] flex flex-col gap-1">
          {settings.kind === "sight" && row(t("patNotes"), (
            <Segmented
              options={PATTERN_SIGHT_COUNTS} value={settings.sightCount} disabled={locked}
              onChange={(sightCount) => set({ sightCount })} className="w-[84px]"
            />
          ))}
          {/* ジャリ: 1 回に出すノーツの数 */}
          {settings.kind === "jari" && row(t("patNotes"),
            smallSelect(settings.jariCount, PATTERN_JARI_COUNTS, n => String(n), jariCount => set({ jariCount })))}
          {!stream && row(t("patSets"),
            smallSelect(settings.sightSets, PATTERN_SIGHT_SETS, countLabel, sightSets => set({ sightSets })))}
          {/* 同時に押す数の候補。選んだ数の中からランダムに出す (1 つは必ず残す)。7 つ並べるので、見出しと 2 行に分ける */}
          {settings.kind === "chord" && (
            <>
              <div className="h-6 flex items-center justify-between">
                <span className="text-xs text-muted-foreground">{t("patChordRange")}</span>
                {/* 前の段と同じレーンが続く段を出すか */}
                <div className="flex items-center gap-1.5" title={t("patChordRepeatHint")}>
                  <Checkbox
                    id="pattern-repeat" checked={settings.chordRepeat} disabled={locked}
                    onCheckedChange={(c) => set({ chordRepeat: !!c })}
                  />
                  <Label htmlFor="pattern-repeat" className="text-xs cursor-pointer">{t("patChordRepeat")}</Label>
                </div>
              </div>
              <div className="h-6 flex items-center">
                <div className="flex w-full rounded-md border border-border overflow-hidden">
                  {PATTERN_CHORD_SIZES.map((n, i) => {
                    const on = settings.chordSizes.includes(n);
                    return (
                      <button
                        key={n}
                        type="button"
                        aria-pressed={on}
                        disabled={locked || (on && settings.chordSizes.length === 1)}
                        onClick={() => set({
                          chordSizes: on ? settings.chordSizes.filter(x => x !== n) : [...settings.chordSizes, n].sort((a, b) => a - b),
                        })}
                        className={cn(
                          "flex-1 min-w-0 h-6 text-xs transition-colors",
                          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          locked && "opacity-50 cursor-not-allowed",
                          i > 0 && "border-l border-border",
                          on
                            ? "bg-primary/20 text-primary-soft shadow-[inset_0_0_0_1px_hsl(var(--primary)/0.55)]"
                            : "text-muted-foreground hover:bg-muted",
                        )}
                      >
                        {n}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}
          {settings.kind === "classic" && row(t("patShape"),
            smallSelect(settings.classic, CLASSIC_IDS, c => t(CLASSIC_LABELS[c]), classic => set({ classic }), "w-[118px]"))}
          {settings.kind === "classic" && classicHasDir(settings.classic) && row(t("patDir"), (
            <Segmented
              options={CLASSIC_DIRS} value={settings.classicDir} disabled={locked} label={d => t(DIR_LABELS[d])}
              onChange={(classicDir) => set({ classicDir })} className="w-[108px]"
            />
          ))}
          {/* 隣接同時: 同時に押す数 */}
          {settings.kind === "classic" && settings.classic === "adjrand" && row(t("patAdjCount"),
            smallSelect(settings.adjacentCount, PATTERN_ADJACENT_COUNTS, n => String(n), adjacentCount => set({ adjacentCount })))}
          {/* 隣接同時階段・隣接同時: 前の段と同じレーンが続く段を出すか (同時押し・皿絡みと同じ設定) */}
          {settings.kind === "classic" && (settings.classic === "adjacent" || settings.classic === "adjrand") && (
            <div className="h-6 flex items-center gap-2" title={t("patChordRepeatHint")}>
              <Checkbox
                id="pattern-repeat-adj" checked={settings.chordRepeat} disabled={locked}
                onCheckedChange={(c) => set({ chordRepeat: !!c })}
              />
              <Label htmlFor="pattern-repeat-adj" className="text-xs cursor-pointer">{t("patChordRepeat")}</Label>
            </div>
          )}
          {/* トリル: 同じ形を繰り返す回数、2 つの組の鍵盤の数、隣り合うレーンだけを使うか */}
          {settings.kind === "trill" && row(t("patTrillRepeat"),
            smallSelect(settings.trillRepeat, PATTERN_TRILL_REPEATS, n => t("patTrillRepeatN", { n }), trillRepeat => set({ trillRepeat })))}
          {settings.kind === "trill" && row(t("patTrillKeysA"), trillToggles(settings.trillA, settings.trillB, trillA => set({ trillA })))}
          {settings.kind === "trill" && row(t("patTrillKeysB"), trillToggles(settings.trillB, settings.trillA, trillB => set({ trillB })))}
          {/* 隣接と、形の変わり目で同じレーンが続くのを許すか。行を増やさないよう、1 行に並べる */}
          {settings.kind === "trill" && (
            <div className="h-6 flex items-center justify-between">
              <div className="flex items-center gap-1" title={t("patTrillAdjacentHint")}>
                <Checkbox
                  id="pattern-trill-adj" checked={settings.trillAdjacent} disabled={locked}
                  onCheckedChange={(c) => set({ trillAdjacent: !!c })}
                />
                <Label htmlFor="pattern-trill-adj" className="text-xs cursor-pointer">{t("patTrillAdjacent")}</Label>
              </div>
              <div className="flex items-center gap-1" title={t("patTrillRepeatHint")}>
                <Checkbox
                  id="pattern-trill-rep" checked={settings.chordRepeat} disabled={locked}
                  onCheckedChange={(c) => set({ chordRepeat: !!c })}
                />
                <Label htmlFor="pattern-trill-rep" className="text-xs cursor-pointer">{t("patChordRepeat")}</Label>
              </div>
            </div>
          )}
          {/* 皿絡み: 前の段と同じレーンが続く段を出すか (同時押しと同じ設定) */}
          {settings.kind === "scratch" && (
            <div className="h-6 flex items-center gap-2" title={t("patChordRepeatHint")}>
              <Checkbox
                id="pattern-repeat-scr" checked={settings.chordRepeat} disabled={locked}
                onCheckedChange={(c) => set({ chordRepeat: !!c })}
              />
              <Label htmlFor="pattern-repeat-scr" className="text-xs cursor-pointer">{t("patChordRepeat")}</Label>
            </div>
          )}
          {/* ジャリ: 譜面が出てから 1 個目を入力するまでの猶予 (過ぎると制限時間を数え始める) と、
              1 個目の入力から最後の入力までに許す時間 */}
          {settings.kind === "jari" && (
            <div title={t("patJariStartLimitHint")}>
              {row(t("patJariStartLimit"),
                smallSelect(settings.jariStartLimit, PATTERN_JARI_START_LIMITS, n => n === 0 ? t("patNoLimit") : `${n}ms`, jariStartLimit => set({ jariStartLimit }), "w-[88px]"))}
            </div>
          )}
          {/* 制限時間の決め方 (ms を直接選ぶ / BPM と刻みから計算する) と、その値。どちらも 1 行なので、切り替えても高さは変わらない */}
          {settings.kind === "jari" && (
            <div title={t("patJariLimitHint")}>
              {row(t("patJariLimit"), (
                <Segmented
                  options={PATTERN_JARI_LIMIT_BYS} value={settings.jariLimitBy} disabled={locked}
                  label={b => b === "note" ? t("patJariLimitByNote") : "ms"}
                  onChange={(jariLimitBy) => set({ jariLimitBy })} className="w-[84px]"
                />
              ))}
            </div>
          )}
          {settings.kind === "jari" && (settings.jariLimitBy === "note" ? (
            // 刻みで決める: 左に計算した制限時間を出す
            <div title={t("patJariLimitNoteHint", { bpm, d: settings.jariNoteDiv, n: settings.jariCount, ms: jariLimitMs })}>
              {row(`= ${jariLimitMs}ms`,
                smallSelect(settings.jariNoteDiv, PATTERN_JARI_NOTE_DIVS, d => t("noteOpt", { d }), jariNoteDiv => set({ jariNoteDiv }), "w-[88px]"))}
            </div>
          ) : row("",
            smallSelect(settings.jariLimit, PATTERN_JARI_LIMITS, n => n === 0 ? t("patNoLimit") : `${n}ms`, jariLimit => set({ jariLimit }), "w-[88px]")))}
          {(!stream || settings.kind === "chord") && (
            <div className="h-6 flex items-center gap-2">
              <Checkbox
                id="pattern-scr" checked={settings.includeScr} disabled={locked}
                onCheckedChange={(c) => set({ includeScr: !!c })}
              />
              <Label htmlFor="pattern-scr" className="text-xs cursor-pointer">{t("patScr")}</Label>
            </div>
          )}
          {stream && row(t("patRows"),
            smallSelect(settings.streamCount, PATTERN_STREAM_COUNTS, countLabel, streamCount => set({ streamCount })))}
          {stream && row(t("patVisible"),
            smallSelect(settings.visible, PATTERN_VISIBLES, n => String(n), visible => set({ visible })))}
          {/* ジャリの譜面の見え方: 止める = 譜面をその場に置いたまま / 流す = 入力した段を消して上の段を下ろす */}
          {settings.kind === "jari" && (
            <div title={t("patJariViewHint")}>
              {row(t("patJariView"), (
                <Segmented
                  options={PATTERN_JARI_VIEWS} value={settings.jariView} disabled={locked}
                  label={v => t(v === "static" ? "patJariViewStatic" : "patJariViewScroll")}
                  onChange={(jariView) => set({ jariView })} className="w-[84px]"
                />
              ))}
            </div>
          )}
          {/* お手本の段と段の間隔。広いと見分けやすく、詰めると読みにくい */}
          {row(t("patPitch"),
            smallSelect(settings.pitch, PATTERN_PITCHES, n => `${n}px`, pitch => set({ pitch })))}
          {/* 間違えたときの扱い: 終了 = その場で終わる / 続行 = ミスを数えて続ける */}
          {row(t("patOnMiss"), (
            <Segmented
              options={["end", "goOn"] as const} value={settings.missEnds ? "end" : "goOn"} disabled={locked}
              label={v => t(v === "end" ? "patMissEnd" : "patMissGoOn")}
              onChange={(v) => set({ missEnds: v === "end" })} className="w-[84px]"
            />
          ))}
          {/* ジャリの「続行」: 間違えてから、同じ譜面を出し直すまでの時間 */}
          {settings.kind === "jari" && !settings.missEnds && row(t("patJariRetry"),
            smallSelect(settings.jariRetryMs, PATTERN_JARI_RETRIES, n => n === 0 ? t("patJariRetryWait") : `${n}ms`, jariRetryMs => set({ jariRetryMs }), "w-[88px]"))}
          {/* 同時押しで、最初の入力から最後の入力までに許す時間。制限なしは、先に押した鍵盤を離す前に入力すればよい */}
          {hasChord && row(t("patChordGap"),
            smallSelect(settings.chordGap, PATTERN_CHORD_GAPS, n => n === 0 ? t("patNoLimit") : `${n}ms`, chordGap => set({ chordGap }), "w-[88px]"))}
        </div>

        {/* 目的: 今の設定で何をすればよいか。行数は種類で変わるので、一番多い 3 行の高さで固定する */}
        <div className="whitespace-pre-line text-xs leading-relaxed rounded-md bg-muted px-2 py-1.5 text-zinc-300 min-h-[71px]">
          {emphasize(goal)}
        </div>

        {/* 進捗 */}
        <div className="border-t border-border pt-2">
          <div className={cn(
            "text-3xl font-bold tabular-nums text-center leading-tight",
            locked || result || shown > 0 ? "text-foreground" : "text-zinc-700",
          )}>
            {/* 結果が出ているときは、0 でも数を出す (無限を 1 つも入力できずに終えたとき) */}
            {result || shown > 0 ? shown : "—"}
            <span className="text-sm font-normal text-muted-foreground"> / {infinite ? "∞" : total}</span>
          </div>
          {/* 無限は終わりが無いので、バーは空のままにする (高さは変えない) */}
          <div className="h-1 mt-1.5 rounded-full bg-muted overflow-hidden">
            <div className="h-full bg-primary" style={{ width: infinite ? 0 : `${Math.min(100, (shown / total) * 100)}%` }} />
          </div>
        </div>

        {/* 結果 + 次に何をすればよいか。高さは「判定 1 行 + 詳細 3 行 + 案内 1 行」ぶんで固定する */}
        <div className="h-[112px] flex flex-col justify-center gap-1 text-xs">
          {result && (
            <div className={cn(
              "text-base font-bold text-center",
              result.verdict === "failed" ? "text-red-400" : "text-green-400",
            )}>
              {result.verdict === "clear" ? "CLEAR!" : result.verdict === "finish" ? "FINISH!" : "FAILED"}
            </div>
          )}
          {/* 進行中のミスの数 (ミスしても続ける設定のときだけ) */}
          {phase === "running" && !strict && (
            <div className="flex justify-between">
              <span className="text-muted-foreground">{t("patMiss")}</span>
              {/* 直前の間違いの種類も添える */}
              <span className={cn("tabular-nums", engine.misses > 0 && "text-red-400")}>
                {engine.misses}{engine.lastMissKind && `（${t(MISS_LABELS[engine.lastMissKind])}）`}
              </span>
            </div>
          )}
          {details.map(([k, v]) => (
            <div key={k} className="flex justify-between">
              <span className="text-muted-foreground">{k}</span>
              <span className="tabular-nums">{v}</span>
            </div>
          ))}
          {/* 途中でやめる (入力待ちに戻す)。進行中だけ出す */}
          {locked && (
            <Button
              variant="secondary" size="sm"
              className="h-7 mt-1 text-xs border bg-[#2b2b2f] hover:bg-zinc-600 border-zinc-400 text-white"
              onClick={() => engine.cancel()}
            >
              {t("cancel")}
            </Button>
          )}
          {/* ジャリの「続行」で、入力があるまで失敗の表示を出している間: どうすれば出し直せるか */}
          {phase === "running" && engine.retryWaiting && (engine.retryArmed ? (
            <span className="animate-pulse text-center">{t("promptRetry")}</span>
          ) : (
            <span className="text-muted-foreground text-center">{t("promptKeep")}</span>
          ))}
          {phase === "ready" && <span className="animate-pulse text-center">{t("promptStart")}</span>}
          {phase === "done" && (armed ? (
            <span className="animate-pulse text-center">{t("promptRetry")}</span>
          ) : (
            <span className="text-muted-foreground text-center">{t("promptKeep")}</span>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
