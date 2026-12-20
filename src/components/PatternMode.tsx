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
import type { TFn, TextKey } from "@/lib/i18n";
import {
  CLASSIC_DIRS, CLASSIC_IDS, PATTERN_ADJACENT_COUNTS, PATTERN_JARI_COUNTS, PATTERN_JARI_NOTE_DIVS, PATTERN_JARI_VIEWS, resolveJariLimitMs, PATTERN_JARI_START_LIMITS, patternIsSets, PATTERN_CHORD_SIZES, PATTERN_KINDS_SHOWN, PATTERN_SIGHT_COUNTS,
  PATTERN_CHORD_GAPS, PATTERN_NOTE_H_MAX, PATTERN_NOTE_H_MIN, PATTERN_PITCH_MAX, PATTERN_PITCH_MIN, PATTERN_TRILL_KEYS, PATTERN_TRILL_REPEATS, PATTERN_SIGHT_SETS, PATTERN_STREAM_COUNTS, PATTERN_VISIBLES, classicHasDir, trillPairs,
  type ClassicDir, type ClassicId, type PatternEngine, type PatternKind, type PatternSettings,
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
  // BPM を変える (ジャリの設定欄に、右カラムと同じ値の入力欄を置く)
  onBpmChange: (bpm: number) => void;
  settings: PatternSettings;
  onSettingsChange: (settings: PatternSettings) => void;
  side: "1P" | "2P";
  t: TFn;
  // カードの一番上に置く要素 (モード選択)
  header?: ReactNode;
  // 過去の挑戦を見返しているときの、その回 (engine.history の添字)。見返していなければ null
  histIndex: number | null;
  // 見返す回を変える (null で、今の画面に戻る)
  onHist: (index: number | null) => void;
}

const KIND_LABELS: Record<PatternKind, TextKey> = {
  sight: "patKindSight", jari: "patKindJari", scratch: "patKindScratch", chord: "patKindChord", classic: "patKindClassic", trill: "patKindTrill",
};
const CLASSIC_LABELS: Record<ClassicId, TextKey> = {
  stairs: "patStairs", double: "patDouble", spiral: "patSpiral", white: "patWhite", black: "patBlack",
  adjacent: "patAdjacent", adjrand: "patAdjRand", cross: "patCross", c4756: "pat4756",
};
const DIR_LABELS: Record<ClassicDir, TextKey> = { up: "patDirUp", down: "patDirDown", mixed: "patDirMixed" };

const fmt = (ms: number | null) => ms === null ? "—" : `${Math.round(ms)}ms`;

// 数字の入力欄。範囲に入る値が打たれるたびに反映し、欄を離れたら今の値の表示に戻す
function NumInput({ value, min, max, onCommit, disabled, className }: {
  value: number; min: number; max: number; onCommit: (v: number) => void; disabled?: boolean; className?: string;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => { setText(String(value)); }, [value]);
  return (
    <input
      type="number" min={min} max={max} step={1} value={text} disabled={disabled}
      onChange={(e) => {
        const s = e.target.value;
        setText(s);
        const v = parseInt(s);
        if (!isNaN(v) && v >= min && v <= max && v !== value) onCommit(v);
      }}
      onBlur={() => setText(String(value))}
      onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
      // 見た目は、ほかのモードや右カラムの数字の入力欄と同じにする
      className={cn("bg-input border border-border text-foreground font-mono text-sm px-1.5 py-0.5 rounded disabled:opacity-50", className)}
    />
  );
}

export default function PatternMode({
  onAnyInput, offAnyInput, engine, bpm, onBpmChange, settings, onSettingsChange, side, t, header, histIndex, onHist,
}: PatternModeProps) {
  // 過去の挑戦を見返すとき、失敗した回だけをたどるか
  const [histFailOnly, setHistFailOnly] = useState(false);
  // ジャリの設定のうち、ふだん触らないもの (「詳細」) を開いているか
  const [moreOpen, setMoreOpen] = useState(false);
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
  const set = (patch: Partial<PatternSettings>) => onSettingsChange({ ...settings, ...patch });
  // 同時押しが出る設定か (同時の猶予の行を出すかどうか)
  const hasChord = settings.kind === "scratch" || settings.kind === "chord"
    || (settings.kind === "classic" && ["double", "spiral", "adjacent", "adjrand", "c4756"].includes(settings.classic))
    || (settings.kind === "trill" && [...settings.trillA, ...settings.trillB].some(n => n > 1));

  // 回数 / 段数の選択肢の表示。0 は無制限
  const countLabel = (n: number) => n === 0 ? t("patNoLimit") : String(n);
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

  const jari = settings.kind === "jari";
  // いくつかの種類で使う行 (ジャリでは並べる場所が違うので、先に作っておく)
  // 間違えたときの扱い: 続行 = ミスを数えて続ける / 終了 = その場で終わる
  const onMissRow = row(t("patOnMiss"), (
    <Segmented
      options={["goOn", "end"] as const} value={settings.missEnds ? "end" : "goOn"} disabled={locked}
      label={v => t(v === "end" ? "patMissEnd" : "patMissGoOn")}
      onChange={(v) => set({ missEnds: v === "end" })} className="w-[84px]"
    />
  ));
  // お手本の段と段の間隔 (px)。広いと見分けやすく、詰めると読みにくい
  const pitchRow = row(t("patPitch"), (
    <span className="flex items-center gap-1 text-xs text-muted-foreground">
      <NumInput
        value={settings.pitch} min={PATTERN_PITCH_MIN} max={PATTERN_PITCH_MAX} disabled={locked}
        onCommit={(pitch) => set({ pitch })} className="w-14"
      />
      px
    </span>
  ));
  // 譜面にスクラッチを混ぜるか
  const scrRow = (
    <div className="h-6 flex items-center gap-2">
      <Checkbox
        id="pattern-scr" checked={settings.includeScr} disabled={locked}
        onCheckedChange={(c) => set({ includeScr: !!c })}
      />
      <Label htmlFor="pattern-scr" className="text-xs cursor-pointer">{t("patScr")}</Label>
    </div>
  );
  // 何回やったら終わるか
  const setsRow = row(t("patSets"),
    smallSelect(settings.sightSets, PATTERN_SIGHT_SETS, countLabel, sightSets => set({ sightSets })));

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

  // 結果の時間 (最大 2 行)。認識の練習は「出てから押すまで」、ほかは「1 段あたり」を主に見る
  const details: [string, string][] = [];
  if (result) {
    if (!stream) {
      details.push([t("patFirst"), fmt(result.firstMs)], [t("patTotal"), fmt(result.totalMs)]);
    } else {
      details.push([t("patPerRow"), fmt(result.avgRowMs)]);
    }
    // 詳細は 3 行まで
    if (stream && result.avgSkewMs !== null && details.length < 3) details.push([t("patSkew"), fmt(result.avgSkewMs)]);
  }

  // 見返す回を 1 つ動かした先 (「失敗だけ」のときは、失敗した回まで進める)。動かせなければ null。
  // 見返していないときの「前」は、いちばん新しい回から探す
  const histStep = (dir: -1 | 1) => {
    const list = engine.history;
    let i = (histIndex ?? list.length) + dir;
    while (i >= 0 && i < list.length && histFailOnly && !list[i].fail) i += dir;
    return i >= 0 && i < list.length ? i : null;
  };
  const histPrev = histStep(-1);
  const histNext = histIndex === null ? null : histStep(1);

  return (
    <Card className="h-fit shrink-0 w-[170px]">
      {header}
      <CardContent className="px-3 py-3 flex flex-col gap-2">
        {/* 種類。選べる種類が 1 つだけのときは出さない */}
        {PATTERN_KINDS_SHOWN.length > 1
          && row(t("patKind"), smallSelect(settings.kind, PATTERN_KINDS_SHOWN, k => t(KIND_LABELS[k]), kind => set({ kind }), "w-[96px]"))}

        {/* 種類ごとの設定。行数は設定で変わるので、一番多いときの高さで固定する (ジャリ = 10 行で 276px。トリルは 9 行)。
            行が多いので、1 行の高さは 24px に詰める */}
        <div className={cn("flex flex-col gap-1", !jari && "h-[276px]")}>
          {/* ジャリ: よく変える設定だけを並べ、ふだん触らないものは「詳細設定」のボタンで開く。
              閉じている間は欄が短くなるので、ジャリでは高さを固定しない */}
          {jari && (
            <>
              {/* 1 回に出すノーツの数 */}
              {row(t("patNotes"),
                smallSelect(settings.jariCount, PATTERN_JARI_COUNTS, n => String(n), jariCount => set({ jariCount })))}
              {/* 制限時間: 1 個目の入力から最後の入力までに許す時間。刻み (n分) で選び、下の行の BPM から長さを計算する。
                  BPM はアプリ全体の値で、右カラムの BPM と同じもの */}
              <div title={t("patJariLimitHint")}>
                {row(t("patJariLimit"),
                  smallSelect(settings.jariNoteDiv, PATTERN_JARI_NOTE_DIVS, d => d === 0 ? t("patNoLimit") : t("noteOpt", { d }), jariNoteDiv => set({ jariNoteDiv })))}
              </div>
              <div
                className="h-6 flex items-center justify-between gap-2 text-xs text-muted-foreground"
                title={settings.jariNoteDiv === 0 ? undefined
                  : t("patJariLimitNoteHint", { bpm, d: settings.jariNoteDiv, n: settings.jariCount, ms: jariLimitMs })}
              >
                <span className="flex items-center gap-1.5">
                  BPM
                  <NumInput value={bpm} min={1} max={999} disabled={locked} onCommit={onBpmChange} className="w-14" />
                </span>
                <span className="tabular-nums">= {settings.jariNoteDiv === 0 ? "—" : `${jariLimitMs}ms`}</span>
              </div>
              {onMissRow}
              {/* スクロール: なし = 譜面をその場に置いたまま / あり = 入力した段を消して上の段を下ろす */}
              <div title={t("patJariViewHint")}>
                {row(t("patJariView"), (
                  <Segmented
                    options={PATTERN_JARI_VIEWS} value={settings.jariView} disabled={locked}
                    label={v => t(v === "static" ? "patJariViewStatic" : "patJariViewScroll")}
                    onChange={(jariView) => set({ jariView })} className="w-[72px]"
                  />
                ))}
              </div>
              {pitchRow}
              {/* ふだん触らない設定を開く / 閉じる。押せることが分かるよう、ほかのボタンと同じ見た目にする */}
              <Button
                variant="outline" size="sm" aria-expanded={moreOpen} onClick={() => setMoreOpen(o => !o)}
                className="h-6 mt-1 w-full px-2 text-xs justify-between"
              >
                {t("patMore")}<span>{moreOpen ? "▴" : "▾"}</span>
              </Button>
              {moreOpen && (
                <>
                  {/* 上の 3 つはルール (何が出て、どこまでやって、いつ時間が動き出すか)、
                      区切り線の下の 3 つは見た目 (お手本の欄の見え方だけで、判定には関係しない) */}
                  {scrRow}
                  {setsRow}
                  {/* 譜面が出てから 1 個目を入力するまでの猶予 (過ぎると制限時間を数え始める) */}
                  <div title={t("patJariStartLimitHint")}>
                    {row(t("patJariStartLimit"),
                      smallSelect(settings.jariStartLimit, PATTERN_JARI_START_LIMITS, n => n === 0 ? t("patNoLimit") : `${n}ms`, jariStartLimit => set({ jariStartLimit }), "w-[88px]"))}
                  </div>
                  <div className="border-t border-border my-1" />
                  {/* お手本のノーツの高さ (px)。間隔を変えても、この高さのまま */}
                  {row(t("patNoteH"), (
                    <span className="flex items-center gap-1 text-xs text-muted-foreground">
                      <NumInput
                        value={settings.noteH} min={PATTERN_NOTE_H_MIN} max={PATTERN_NOTE_H_MAX} disabled={locked}
                        onCommit={(noteH) => set({ noteH })} className="w-14"
                      />
                      px
                    </span>
                  ))}
                  {/* 読むための補助 (試しに入れてある): ノーツを順につなぐ線と、目線を置く点 */}
                  <div className="h-6 flex items-center gap-2" title={t("patJariLinkHint")}>
                    <Checkbox
                      id="pattern-link" checked={settings.jariLink} disabled={locked}
                      onCheckedChange={(c) => set({ jariLink: !!c })}
                    />
                    <Label htmlFor="pattern-link" className="text-xs cursor-pointer">{t("patJariLink")}</Label>
                  </div>
                  <div className="h-6 flex items-center gap-2" title={t("patJariFocusHint")}>
                    <Checkbox
                      id="pattern-focus" checked={settings.jariFocus} disabled={locked}
                      onCheckedChange={(c) => set({ jariFocus: !!c })}
                    />
                    <Label htmlFor="pattern-focus" className="text-xs cursor-pointer">{t("patJariFocus")}</Label>
                  </div>
                </>
              )}
            </>
          )}
          {settings.kind === "sight" && row(t("patNotes"), (
            <Segmented
              options={PATTERN_SIGHT_COUNTS} value={settings.sightCount} disabled={locked}
              onChange={(sightCount) => set({ sightCount })} className="w-[84px]"
            />
          ))}
          {!stream && !jari && setsRow}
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
          {!jari && (!stream || settings.kind === "chord") && scrRow}
          {stream && row(t("patRows"),
            smallSelect(settings.streamCount, PATTERN_STREAM_COUNTS, countLabel, streamCount => set({ streamCount })))}
          {stream && row(t("patVisible"),
            smallSelect(settings.visible, PATTERN_VISIBLES, n => String(n), visible => set({ visible })))}
          {!jari && pitchRow}
          {!jari && onMissRow}
          {/* 同時押しで、最初の入力から最後の入力までに許す時間。制限なしは、先に押した鍵盤を離す前に入力すればよい */}
          {hasChord && row(t("patChordGap"),
            smallSelect(settings.chordGap, PATTERN_CHORD_GAPS, n => n === 0 ? t("patNoLimit") : `${n}ms`, chordGap => set({ chordGap }), "w-[88px]"))}
        </div>

        {/* 進み具合、判定、ミスの数と種類は、入力の位置のすぐ下の帯に出す (patternDraw.ts)。ここには出さない */}
        {/* 過去の挑戦を見返す: 1 回ずつ前へ戻る。その回の譜面と間違いの印は、お手本の欄に出る。
            見出しの行の右に「最新」、その下に前後へ動かすボタン (幅いっぱい) と「失敗だけ」を置く。高さは固定 */}
        <div className="border-t border-border pt-2 flex flex-col gap-1">
          <div className="h-6 flex items-center justify-between">
            <span className="text-xs text-muted-foreground">{t("patHist")}</span>
            <Button
              variant="outline" size="sm" className="h-6 px-2 text-xs"
              disabled={histIndex === null} onClick={() => onHist(null)}
            >{t("patHistLatest")}</Button>
          </div>
          <div className="h-6 flex items-center gap-1">
            <Button
              variant="outline" size="sm" className="h-6 w-8 p-0 text-xs shrink-0" title={t("patHistPrev")}
              disabled={histPrev === null} onClick={() => onHist(histPrev)}
            >◀</Button>
            <span className="flex-1 text-center text-xs tabular-nums">
              {histIndex === null ? "—" : histIndex + 1} / {engine.history.length}
            </span>
            <Button
              variant="outline" size="sm" className="h-6 w-8 p-0 text-xs shrink-0" title={t("patHistNext")}
              disabled={histNext === null} onClick={() => onHist(histNext)}
            >▶</Button>
          </div>
          <div className="h-6 flex items-center gap-1.5">
            <Checkbox id="pattern-hist-fail" checked={histFailOnly} onCheckedChange={(c) => setHistFailOnly(!!c)} />
            <Label htmlFor="pattern-hist-fail" className="text-xs cursor-pointer">{t("patHistFailOnly")}</Label>
          </div>
        </div>

        {/* 結果の時間 + 次に何をすればよいか。高さは「詳細 2 行 + 案内 1 行」ぶんで固定する */}
        <div className="h-[72px] border-t border-border pt-2 flex flex-col justify-center gap-1 text-xs">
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
