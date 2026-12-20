import type { ConstantSettings, LaneDef, SustainSettings, VideoSettings } from "./types";

// ---- Constant モード -------------------------------------------------------

export const CONSTANT_NOTE_DIVS = [8, 12, 16, 24, 32, 48] as const;
// 目標回数 (Sustain と共通)。数値を直接入力する。null = ∞ (何回続けられるか)。
// 下限が 2 なのは、1 回目は間隔を持たず、1 回では一度も判定できないため
export const TARGET_COUNT_MIN = 2;
export const TARGET_COUNT_MAX = 999;
// ∞ から回数指定に切り替えたときに最初に入る値
export const TARGET_COUNT_DEFAULT = 10;

// config.json の目標回数を範囲内に丸める。null (∞) はそのまま、数値でなければ fallback
export function normalizeTargetCount(raw: number | null | undefined, fallback: number | null): number | null {
  if (raw === null) return null;
  if (typeof raw !== "number" || !isFinite(raw)) return fallback;
  return Math.min(TARGET_COUNT_MAX, Math.max(TARGET_COUNT_MIN, Math.round(raw)));
}
// 許容幅 (target からのズレ比率) を難易度として見せる
export const CONSTANT_LEVELS = [
  { id: "EASY", ratio: 0.30 },
  { id: "NORMAL", ratio: 0.20 },
  { id: "HARD", ratio: 0.10 },
] as const;

export const CONSTANT_TOLERANCE_BYS = ["ratio", "ms"] as const;
export const CONSTANT_TOLERANCE_MS_MIN = 1;
export const CONSTANT_TOLERANCE_MS_MAX = 100;

export const CONSTANT_DEFAULTS: ConstantSettings = { noteDiv: 16, thresholdRatio: 0.20, toleranceBy: "ratio", toleranceMs: 10, targetCount: 10 };

// 今の設定での許容誤差を、目標間隔に対する割合で返す (判定とグラフはこの値を使う)。
// ms 指定のときは BPM と刻みから決まる目標間隔で割る
export function resolveConstantRatio(s: ConstantSettings, bpm: number): number {
  if (s.toleranceBy !== "ms" || bpm <= 0) return s.thresholdRatio;
  return s.toleranceMs / (60000 / bpm / (s.noteDiv / 4));
}

// config.json の値を現在の選択肢に丸める (旧バージョンの 0.40 / 0.50 などを吸収)
export function normalizeConstantSettings(raw: {
  thresholdRatio?: number; noteDivision?: number; targetCount?: number | null;
  toleranceBy?: string; toleranceMs?: number;
} | undefined): ConstantSettings {
  const ratio = raw?.thresholdRatio;
  const level = typeof ratio === "number"
    ? CONSTANT_LEVELS.reduce<(typeof CONSTANT_LEVELS)[number]>(
        (a, b) => Math.abs(b.ratio - ratio) < Math.abs(a.ratio - ratio) ? b : a, CONSTANT_LEVELS[0])
    : null;
  const noteDiv = CONSTANT_NOTE_DIVS.find(d => d === raw?.noteDivision);
  return {
    noteDiv: noteDiv ?? CONSTANT_DEFAULTS.noteDiv,
    thresholdRatio: level?.ratio ?? CONSTANT_DEFAULTS.thresholdRatio,
    toleranceBy: CONSTANT_TOLERANCE_BYS.find(b => b === raw?.toleranceBy) ?? CONSTANT_DEFAULTS.toleranceBy,
    toleranceMs: typeof raw?.toleranceMs === "number" && isFinite(raw.toleranceMs)
      ? Math.min(CONSTANT_TOLERANCE_MS_MAX, Math.max(CONSTANT_TOLERANCE_MS_MIN, Math.round(raw.toleranceMs)))
      : CONSTANT_DEFAULTS.toleranceMs,
    targetCount: normalizeTargetCount(raw?.targetCount, CONSTANT_DEFAULTS.targetCount),
  };
}

// ---- Free モード -----------------------------------------------------------

// グラフに引く目標線の刻み (n分) の選択肢。線の位置は BPM から計算する。「なし」は null
export const FREE_TARGET_DIVS = [8, 12, 16, 24, 32, 48, 64] as const;

// ---- 間隔 (ms) の精度 ------------------------------------------------------
// 間隔は小数第 1 位までで記録・判定・表示する。roundMs で丸めた値を持ち回り、
// 表示は fmtMs で必ず 1 桁出す (例: 105 → "105.0"。桁数がそろい、数字が左右に動かない)
export const roundMs = (v: number): number => Math.round(v * 10) / 10;
export const fmtMs = (v: number): string => v.toFixed(1);

// ---- Sustain モード --------------------------------------------------------

// 刻みの選択肢と目標回数の範囲は Constant と共通 (CONSTANT_NOTE_DIVS / TARGET_COUNT_*)
export const SUSTAIN_LIMIT_BYS = ["note", "ms"] as const;
// ms 直接入力の範囲
export const SUSTAIN_LIMIT_MS_MIN = 5;
export const SUSTAIN_LIMIT_MS_MAX = 300;

export const SUSTAIN_DEFAULTS: SustainSettings = { limitBy: "ms", noteDiv: 16, limitMs: 150, targetCount: null };

// config.json の値を現在の選択肢に丸める。旧 config.json には sustain 自体が無い
export function normalizeSustainSettings(raw: {
  limitBy?: string; noteDivision?: number; limitMs?: number; targetCount?: number | null;
} | undefined): SustainSettings {
  const limitBy = SUSTAIN_LIMIT_BYS.find(b => b === raw?.limitBy);
  const noteDiv = CONSTANT_NOTE_DIVS.find(d => d === raw?.noteDivision);
  const ms = raw?.limitMs;
  return {
    limitBy: limitBy ?? SUSTAIN_DEFAULTS.limitBy,
    noteDiv: noteDiv ?? SUSTAIN_DEFAULTS.noteDiv,
    limitMs: typeof ms === "number" && isFinite(ms)
      ? Math.min(SUSTAIN_LIMIT_MS_MAX, Math.max(SUSTAIN_LIMIT_MS_MIN, Math.round(ms)))
      : SUSTAIN_DEFAULTS.limitMs,
    targetCount: normalizeTargetCount(raw?.targetCount, SUSTAIN_DEFAULTS.targetCount),
  };
}

// 間隔の上限 (ms)。刻み指定のときは BPM から計算する。BPM が無効なら null
export function resolveSustainLimitMs(s: SustainSettings, bpm: number): number | null {
  if (s.limitBy === "ms") return s.limitMs;
  return bpm > 0 ? 60000 / bpm / (s.noteDiv / 4) : null;
}

// ---- Challenge モード ------------------------------------------------------

export const CHALLENGE_DURATIONS = [1, 5, 10, 20, 30, 60] as const;
export const CHALLENGE_DURATION_DEFAULT = 10;

// ---- Canvas定数 -----------------------------------------------------------

export const CANVAS_H = 600;
export const HEADER_H = 40;
// SCR 同一入力判定の最大間隔 (ms)。
// 同方向の axis/button イベントがこの間隔以内に連続する限り「1 回のスクラッチ」として扱う。
// クラップ音発火・スパン描画・カウント加算は全てこの判定 1 箇所のみが起点。
export const SCR_INPUT_DEDUP_MS = 300;
// AXIS_TIMEOUT は「axis が来なくなったら現スパンを閉じる」閾値。
// SCR_INPUT_DEDUP_MS より小さいと「カウント上は同一入力継続なのに span は閉じてる」
// という不整合が出るので、SCR_INPUT_DEDUP_MS と同値以上に揃える。
export const AXIS_TIMEOUT = SCR_INPUT_DEDUP_MS;
export const SCR_RESET_MS = 300;

// 動画と見比べる機能の既定値と、設定ファイルの値の読み込み (項目が無い・おかしいときは既定値)
export const VIDEO_DEFAULTS: VideoSettings = { on: false, url: "", startSec: 0, endSec: 30, offsetMs: 0 };
export function normalizeVideoSettings(raw: Partial<VideoSettings> | undefined): VideoSettings {
  const d = VIDEO_DEFAULTS;
  const num = (v: unknown, fallback: number, min: number, max: number) =>
    typeof v === "number" && isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
  return {
    on: typeof raw?.on === "boolean" ? raw.on : d.on,
    url: typeof raw?.url === "string" ? raw.url : d.url,
    startSec: num(raw?.startSec, d.startSec, 0, 86400),
    endSec: num(raw?.endSec, d.endSec, 0, 86400),
    offsetMs: num(raw?.offsetMs, d.offsetMs, -2000, 2000),
  };
}

// グラフの対象を「全レーン」にするときのレーン id (トリルなど、複数のレーンにまたがる入力のリズムを見る)
export const ALL_LANES = "ALL";

// 全レーンのグラフで、別のレーンの入力を「同時押し」として 1 回にまとめる時間 (ms)。
// 同時に押したつもりでも実際のコントローラーでは 10〜30ms ずれるので、それは 1 回として扱いたい。
// 一方で速いトリルの隣り合う入力 (32 分で 50ms 前後) はまとめたくないので、
// それまでの平均間隔の 35% までとし、12〜40ms の範囲に収める。平均がまだ無いときは 25ms
export function chordWindowMs(avgIntervalMs: number | null): number {
  if (avgIntervalMs === null) return 25;
  return Math.min(40, Math.max(12, avgIntervalMs * 0.35));
}
export const CHART_BAR_W = 10;
// グラフ canvas の初期幅。実際の幅は表示後にコンテナに合わせて追従する
// (カード内の幅 570px から、左の数値欄 150px を引いた値)
export const CHART_W = 420;
export const CHART_H = 160;
export const CHART_PAD_L = 42;
export const GREEN_NUM_DEFAULT = 1000;
// 棒グラフ (間隔(ms) 表示) の縦軸上限の選択肢
export const CHART_MAX_MS_OPTIONS = [150, 200, 300, 400, 500] as const;
// 既定は「自動」(入力に合わせて決める)
export const CHART_MAX_MS_DEFAULT: number | "auto" = "auto";

// 旧 localStorage キーはマイグレーション専用となったため lib/storage.ts に
// 集約 (こちらからは削除)。

// ---- レーン定義 -----------------------------------------------------------

export const LANE_DEFS: LaneDef[] = [
  // スクラッチの色: 押し = 赤オレンジ (#f83800。ゲーム内のスクラッチの色に合わせる) / 引き = 水色 (#2cc8f0。
  // 押しと色相も明るさも離れていて、グラフの小さい点でも見分けられる)。1P では Neg が押し、Pos が引き
  { id: "SCR",  label: "Scratch", w: 90,  noteColor: "#f83800", axisColorPos: "#2cc8f0", axisColorNeg: "#f83800" },
  { id: "KEY1", label: "1",   w: 52,  noteColor: "#eee" },
  { id: "KEY2", label: "2",   w: 40,  noteColor: "#48f" },
  { id: "KEY3", label: "3",   w: 52,  noteColor: "#eee" },
  { id: "KEY4", label: "4",   w: 40,  noteColor: "#48f" },
  { id: "KEY5", label: "5",   w: 52,  noteColor: "#eee" },
  { id: "KEY6", label: "6",   w: 40,  noteColor: "#48f" },
  { id: "KEY7", label: "7",   w: 52,  noteColor: "#eee" },
];

// ---- 描画用 共通色ヘルパ ---------------------------------------------------
// 棒グラフの方向インジケータ・タイムラインの軸スパン色など、レーンに紐付く
// アクセント色を 1 箇所に集約。色を変えたいときはここを 1 箇所変更すれば
// グラフ・タイムライン両方に反映される。
//
// - axisColorPos / axisColorNeg を持つレーン (SCR) は dir 符号で振り分け
// - 持たないレーン (KEY*) は noteColor を返す (dir は無視)
// - 色は回転方向ではなく「押し / 引き」に付ける。2P は皿が右側にあり、同じ回転でも
//   押し引きが逆になるので、色を入れ替える
export function laneAccentColor(laneId: string, dir: number, side: "1P" | "2P"): string {
  const lane = LANE_DEFS.find(l => l.id === laneId);
  if (!lane) return "#ccc";
  if (lane.axisColorPos && lane.axisColorNeg) {
    return (dir > 0) !== (side === "2P") ? lane.axisColorPos : lane.axisColorNeg;
  }
  return lane.noteColor;
}

// タイムライン描画用のレーン定義。2P ではスクラッチを右端に置き、押し引きの色を入れ替える
export function lanesForSide(side: "1P" | "2P"): LaneDef[] {
  if (side === "1P") return LANE_DEFS;
  const scr = LANE_DEFS.find(l => l.id === "SCR")!;
  return [
    ...LANE_DEFS.filter(l => l.id !== "SCR"),
    { ...scr, axisColorPos: scr.axisColorNeg, axisColorNeg: scr.axisColorPos },
  ];
}

// ---- キーコンフィグUI定義 --------------------------------------------------

export const KEY_DEFS = [
  { id: "KEY1", label: "1", black: false },
  { id: "KEY2", label: "2", black: true  },
  { id: "KEY3", label: "3", black: false },
  { id: "KEY4", label: "4", black: true  },
  { id: "KEY5", label: "5", black: false },
  { id: "KEY6", label: "6", black: true  },
  { id: "KEY7", label: "7", black: false },
];
