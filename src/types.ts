// ---- 入力イベント型 --------------------------------------------------------

// dev: コントローラーの機器の ID (同じ機種 2 台でも別の値)。キーボードは空文字
export type InputEvent =
  | { kind: "ButtonDown"; source: string; dev?: string; id: string; t: number }
  | { kind: "ButtonUp";   source: string; dev?: string; id: string; t: number }
  | { kind: "AxisMove";   source: string; dev?: string; id: string; direction: number; value: number; t: number };

export interface Binding {
  source: string;
  id: string;
  direction?: number;
  // コントローラーの枠の番号 (AppConfig.input.controllers の添字)。
  // キーボードの割り当てと、枠ができる前に保存された割り当てには無い (無ければ、どの機器の入力でも効く)
  slot?: number;
}

// つながっているコントローラー 1 台 (Rust 側の list_controllers の結果)
export interface ControllerInfo {
  key: string;  // 機器の ID
  vid: number;
  pid: number;
  name: string; // 製品名 (取れなければ空)
}

// コントローラーの枠。割り当ては「どの枠の、どのボタンか」を持ち、枠が「実際のどの機器か」を持つ。
// 機器を差し替えたら、枠の機器を選び直すだけで割り当てはそのまま使える
export type ControllerSlot = ControllerInfo;

export type KeyConfig = Record<string, Binding | null>;
// 割り当ては 1P 用と 2P 用を別々に持つ。画面の 1P / 2P の切り替えで、使う方が替わる
export type KeyConfigs = Record<"1P" | "2P", KeyConfig>;

export interface Span {
  start: number;
  end: number | null;
  direction?: number;
  rustT?: number;
}

export interface Channel {
  id: string;
  source: string;
  kind: "button" | "axis";
  spans: Span[];
}

export interface LaneDef {
  id: string;
  label: string;
  w: number;
  noteColor: string;
  axisColorPos?: string;
  axisColorNeg?: string;
}

export type GridMode = "time" | "bpm" | "scr";

export type PlaybackMode = "live" | "paused" | "playing";

export interface ScrInfo {
  count: number;
  intervalMs: number | null;
  estimatedBpm: number | null;
  offsetMs: number | null;
  noteDivision: number | null;    // 最も近い音符 (16 = 16分)
  avgIntervalMs: number | null;
  avgNoteDivision: number | null;
  // 向きごとの平均間隔 (その向きの入力が入るまでの間隔の平均。グラフのバーの色と対応する)。
  // 押し / 引きへの読み替えは表示側で 1P / 2P に応じて行う
  avgNegMs: number | null;        // ↶ (dir < 0)
  avgPosMs: number | null;        // ↷ (dir > 0)
  // 鍵盤だけ: 間隔を「押している時間」と「離している時間」に分けたときの、それぞれの平均。
  // 離した時刻を拾えた入力だけで計算する
  avgHoldMs: number | null;
  avgGapMs: number | null;
  // 全レーンだけ: 同時押しのずれ (最初の入力から最後の入力まで) の平均と最大。同時押しが無ければ null
  avgSkewMs?: number | null;
  maxSkewMs?: number | null;
}

export interface IntervalEntry {
  ms: number;
  dir: number;
  // 鍵盤だけ: この間隔のうち、前の入力を押していた時間 (前の押し始め → 離す)。
  // 残り (ms - holdMs) が離していた時間。離した時刻を拾えなかったときは無い
  holdMs?: number;
  // この入力の時刻 (アプリ起動からの ms。タイムラインのノーツと同じ基準)。
  // グラフの点とレーンのノーツを対応づけるのに使う
  t?: number;
  // グラフの対象が「全レーン」のときだけ: この 1 回に含まれるレーン (同時押しなら複数。先頭が最初に押したレーン)
  lanes?: string[];
  // 同時押しのとき、最初の入力から最後の入力までのずれ (ms)
  skewMs?: number;
}

export type ChallengeState = "idle" | "ready" | "running" | "done";

export interface ChallengeResult {
  count: number;
  duration: number;
  avgMs: number | null;
  noteDivision: string | null;
}

// ---- ドリルモード型 --------------------------------------------------------

export type DrillState = "idle" | "ready" | "countdown" | "running" | "done";

export interface DrillResult {
  date: string;
  duration: number;
  completedChains: number;
  failedChains: number;
}

// ---- 連打モード型 ----------------------------------------------------------

export type RapidPressState = "idle" | "ready" | "running" | "done";

export interface RapidPressResult {
  date: string;
  duration: number;
  pressCount: number;
  keyLabel: string;
}

// ---- Constant モード型 ----------------------------------------------------

export type ConstantState = "ready" | "running" | "done";

export type ConstantNoteDiv = 8 | 12 | 16 | 24 | 32 | 48;

// Constant モードの設定 (App が保持し、config.json に保存する)
export interface ConstantSettings {
  noteDiv: ConstantNoteDiv;
  thresholdRatio: number;      // 許容比率。EASY 0.30 / NORMAL 0.20 / HARD 0.10
  // 許容誤差の決め方。ratio = 目標間隔に対する割合 (thresholdRatio) / ms = 直接入力 (toleranceMs)。
  // 切り替えても前の値が残るよう、両方持つ
  toleranceBy: "ratio" | "ms";
  toleranceMs: number;         // ms 直接入力のときの許容誤差 (±。1〜100)
  targetCount: number | null;  // 目標枚数。null = ∞ (何枚続くか)
}

export interface ConstantResult {
  date: string;
  bpm: number;
  noteDivision: ConstantNoteDiv;
  targetIntervalMs: number;
  targetCount: number | null;     // null = 無限モード
  achievedCount: number;          // 成功した枚数
  success: boolean;               // targetCount を達成したか
  endReason: "success" | "deviation" | "timeout"; // 終了理由
  failedIntervalMs: number | null; // 失敗した interval (deviation 時のみ)
  failedDeviationMs: number | null; // target からのズレ (符号: + 遅すぎ / - 速すぎ)
  avgIntervalMs: number | null;   // 成功 interval の平均
}

// ---- Sustain モード型 -----------------------------------------------------

// 間隔の上限の決め方。note = BPM × 刻み / ms = 直接入力
export type SustainLimitBy = "note" | "ms";

// Sustain モードの設定 (App が保持し、config.json に保存する)。
// 指定方法を切り替えても前の値が残るよう、刻みと ms は両方持つ
export interface SustainSettings {
  limitBy: SustainLimitBy;
  noteDiv: ConstantNoteDiv;
  limitMs: number;             // ms 直接入力のときの上限 (5〜300)
  targetCount: number | null;  // 目標枚数。null = ∞ (何枚続くか)
}

// ---- 動画と見比べる ---------------------------------------------------------

// Free モードで、YouTube の動画の一部分を再生しながら入力し、あとで見比べるための設定
export interface VideoSettings {
  on: boolean;       // 動画の欄を出すか
  url: string;
  startSec: number;  // 再生を始める位置 (秒)
  endSec: number;    // 再生を止める位置 (秒)
  offsetMs: number;  // 見比べるときの、レーンの表示のずれ補正 (ms。+ でレーン側を進める)
}

// ---- 設定型 ----------------------------------------------------------------

export type AppMode = "free" | "challenge" | "drill" | "constant" | "sustain" | "pattern";

export interface AppConfig {
  version: number;
  input: {
    // 古い設定ファイルでは 1P / 2P に分かれておらず、レーン → 割り当て の形 (読み込み時に 1P 用として扱う)
    keyConfig: KeyConfigs;
    // コントローラーの枠。使っていない枠は null。古い設定ファイルには無い
    controllers?: (ControllerSlot | null)[];
  };
  display: {
    side: "1P" | "2P";
    greenNum: number;
    gridMode: GridMode;
    // BPM / Scratch基点 グリッド時の補助線間隔 (4=4分, 8=8分, 16=16分)
    gridSubdivision: 4 | 8 | 16;
    // 棒グラフの Y軸。linear = 間隔 (ms、標準) / log = 音符 (何分相当か)
    chartScale?: "log" | "linear";
    // 棒グラフ (linear 表示) の縦軸上限 ms。500 / 400 / 300 / 200 / 150。
    // "auto" (標準) = 入力に合わせて 200〜500 の間で決める
    chartMaxMs?: number | "auto";
    // グラフの線。raw = 1 回ごとの点をつなぐ (標準) / trend = 移動平均
    chartLine?: "raw" | "trend";
    // バーが表示幅を超えたとき。fit = 細くして全部表示 (標準) / scroll = 最新を追ってスクロール
    chartOverflow?: "scroll" | "fit";
    // 表示言語。未設定なら起動時にロケールから決める
    language?: "ja" | "en";
  };
  tempo: {
    bpm: number;
    metronome: {
      on: boolean;
      div: 4 | 8;
      vol: number;
    };
  };
  // 旧 config.json には無いので、読み込み側 (normalizeKeySound) で既定値 (鳴らさない) を補う
  sound?: {
    keySound?: import("./lib/keySound").KeySoundId; // 鍵盤を押したときの音の種類
    // スクラッチを動かしたときの音の種類。未設定なら、scratch.clapOn (前の設定) から決める
    scratchSound?: import("./lib/keySound").ScratchSoundId;
    volume?: number; // スクラッチと鍵盤の音の音量 (0〜1)。未設定なら 1
  };
  scratch: {
    clapOn: boolean;
    // お手本のクラップ (今のモードの目標の間隔で鳴らし、入力が始まったら止める)。未設定なら鳴らさない
    guideClapOn?: boolean;
    resetMs: number; // 連皿しきい値 (ms)。500/400/300 から選択
  };
  modes: {
    current: AppMode;
    // 各モード固有設定 (将来拡張枠として常設)
    // 旧 config.json には free が無いので、読み込み側で「目標線なし」として扱う
    free?: {
      targetNoteDiv?: number | null; // グラフの目標線の刻み (n分)。null = なし
    };
    challenge: {
      duration?: number; // 制限時間 (秒)
    };
    constant: {
      thresholdRatio: number; // 許容比率 (EASY 0.30 / NORMAL 0.20 / HARD 0.10)
      // 旧 config.json には無いので、読み込み側 (normalizeConstantSettings) で既定値を補う
      toleranceBy?: "ratio" | "ms";
      toleranceMs?: number;
      noteDivision?: ConstantNoteDiv;
      targetCount?: number | null; // null = ∞
    };
    // 旧 config.json には無いので、読み込み側 (normalizeSustainSettings) で既定値を補う
    sustain?: {
      limitBy?: SustainLimitBy;
      noteDivision?: ConstantNoteDiv;
      limitMs?: number;
      targetCount?: number | null; // null = ∞
    };
    // 旧 config.json には無いので、読み込み側 (normalizePatternSettings) で既定値を補う
    pattern?: Partial<import("./lib/pattern").PatternSettings>;
    // 旧 config.json には無いので、読み込み側 (normalizeVideoSettings) で既定値を補う
    video?: Partial<VideoSettings>;
    drill: Record<string, never>;
  };
}

// ---- 記録型 ----------------------------------------------------------------

export interface ChallengeRecord {
  date: string;
  duration: number;
  scratchCount: number;
  avgIntervalMs: number | null;
  bpm: number;
  noteDivision: string | null;
}

export interface DailyCount {
  totalScratches: number;
  totalKeyPresses: number;
}

export interface AppRecords {
  version: number;
  challengeRecords: ChallengeRecord[];
  drillRecords: DrillResult[];
  rapidPressRecords: RapidPressResult[];
  constantRecords: ConstantResult[];
  dailyCounts: Record<string, DailyCount>;
}
