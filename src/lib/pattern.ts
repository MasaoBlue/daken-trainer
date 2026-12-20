// ---- Pattern モードのロジック ------------------------------------------------
//
// お手本の譜面を固定で表示し、下の段から順に入力していく練習。
// 譜面は流れてこない。入力できた段が消えると、上の段が 1 段ずつ下りてくる (目線は一番下の段のまま)。
//
// 流れ:
//   ready     … 譜面は隠したまま。最初の入力で countdown へ
//   countdown … REVEAL_DELAY_MS 待ってから譜面を出す (出した瞬間から時間を計る = 認識の時間も含める)
//   running   … 一番下の段のレーンをすべて入力すると、その段が消えて次へ
//   done      … 結果を表示。手を止めると (armed)、次の入力で新しい譜面が始まる
//
// 入力する量は、回数 (sight は譜面の回数、ほかは段数) か「無限」を選ぶ。
// 間違えたときの扱いは設定 (missEnds) で選ぶ: 終了 = その場で終わる / 続行 = ミスを数えて、同じ段から続ける。
// 無限 + 終了は、何回 / 何段続けられたかを競う。無限 + 続行は終わりが無いので、キャンセルでやめる。
// sight は、回数を決めたときは 1 回分 (sightCount 個) を入力し終えるとすぐ次の譜面を出す。
// 無限のときは回で区切らず、sightCount 個が見えた状態でノーツを途切れずに出し続ける

// sight = 低速 (画面の表示名)。jari = ジャリ: sight と同じ単発のノーツを、決めた数ずつまとめて出す
export type PatternKind = "sight" | "jari" | "scratch" | "chord" | "classic" | "trill";
export const PATTERN_KINDS: ReadonlyArray<PatternKind> = ["sight", "jari", "scratch", "chord", "classic", "trill"];
// 画面で選べる種類。今はジャリだけを出し、ほかの種類はコードを残したまま画面から外してある
// (戻すときはここに足す。2 つ以上あると、設定欄に「種類」の行が出る)
export const PATTERN_KINDS_SHOWN: ReadonlyArray<PatternKind> = ["jari"];
// ノーツをまとめて表示する種類か (回数で数える。ほかの種類は段数で数える)
export const patternIsSets = (s: PatternSettings) => s.kind === "sight" || s.kind === "jari";
// 1 回に出すノーツの数
export const patternSetSize = (s: PatternSettings) => s.kind === "jari" ? s.jariCount : s.sightCount;

// 定番の形。stairs〜adjacent は「階段」の仲間で、向き (上り / 下り / 連続) を選べる。
// adjacent = 隣接同時階段 (隣り合う 2 つを階段のように)、adjrand = 隣接同時 (隣り合う同時押しを、位置を決めずに出す)
export type ClassicId = "stairs" | "double" | "spiral" | "white" | "black" | "adjacent" | "adjrand" | "cross" | "c4756";
export const CLASSIC_IDS: ReadonlyArray<ClassicId> = ["stairs", "double", "spiral", "white", "black", "adjacent", "adjrand", "cross", "c4756"];
// 向き: up = 左から右へ繰り返す / down = 右から左へ繰り返す / mixed = 上り下りを不規則に折り返しながら続ける
export type ClassicDir = "up" | "down" | "mixed";
export const CLASSIC_DIRS: ReadonlyArray<ClassicDir> = ["up", "down", "mixed"];
export const classicHasDir = (c: ClassicId) => c !== "cross" && c !== "c4756" && c !== "adjrand";

// Pattern モードの設定 (App が保持し、config.json に保存する)
export interface PatternSettings {
  kind: PatternKind;
  sightCount: number;    // sight: 1 回に出すノーツの数 (全部を一度に表示する)
  sightSets: number;     // sight / jari: 譜面を何回続けるか (0 = 無限)
  jariCount: number;     // jari: 1 回に出すノーツの数 (3〜10)。入力し終えると、次の譜面をまとめて出す (無限でも同じ)
  jariLimit: number;     // jari: 1 個目の入力から最後の入力までに許す時間 (ms)。0 = 制限なし
  // jari: 制限時間の決め方。ms = 直接選ぶ (jariLimit) / note = BPM と刻み (jariNoteDiv) から計算する。
  // 切り替えても前の値が残るよう、両方持つ。エンジンには、計算した結果を jariLimit に入れた設定を渡す (resolveJariLimitMs)
  jariLimitBy: PatternJariLimitBy;
  // jari: 譜面の見え方。static = 止めたまま (入力できたノーツを薄くする) / scroll = 入力した段を消して、上の段を下ろす
  jariView: PatternJariView;
  // jari: お手本のノーツを、入力する順に薄い線でつなぐか (順番を読みやすくする補助。試しに入れてある)
  jariLink: boolean;
  // jari: お手本の欄の中央に、目線を置くための薄い点を出すか (譜面が動いても目線を動かさないための補助。試しに入れてある)
  jariFocus: boolean;
  jariNoteDiv: number;   // jari: 刻み (n分)。BPM はアプリ全体の設定を使う
  // jari: 譜面が出てから 1 個目を入力するまでの猶予 (ms)。0 = 制限なし。
  // 過ぎても間違いにはせず、そこから jariLimit の時間を数え始める (1 個目を入力したのと同じ扱い)
  jariStartLimit: number;
  // jari の「続行」: 間違えてから、同じ譜面を出し直すまでの時間 (ms)。この間は失敗の表示を出し、入力は受け付けない。
  // 0 = 時間では出し直さず、手を止めたあとの入力からやり直す (その入力が、やり直しの 1 個目の入力になる)
  jariRetryMs: number;
  streamCount: number;   // sight・jari 以外: 入力する段の数 (0 = 無限)
  visible: number;       // sight・jari 以外: 一度に見せる段の数 (1〜7)
  pitch: number;         // お手本の段と段の間隔 (px)。広いと見分けやすく、詰めると読みにくい
  noteH: number;         // お手本のノーツの高さ (px)。間隔を変えても、この高さのまま (間隔より大きいと、上の段に重なる)
  chordGap: number;      // 同時押しで、最初の入力から最後の入力までに許す時間 (ms)。0 = 制限なし (押している間に入力すればよい)
  includeScr: boolean;   // sight / jari / chord: スクラッチを混ぜるか
  chordRepeat: boolean;  // chord / scratch / trill (形の変わり目) / classic の adjacent・adjrand: 前の段と同じレーンが続く段を出すか (false = 続けて同じレーンを出さない)
  missEnds: boolean;     // 間違えたら終わるか (false = ミスを数えて続ける)
  chordSizes: number[];  // chord: 同時に押す数の候補 (1〜7 から 1 つ以上。この中からランダムに選ぶ。1 は単独のノーツ)
  classic: ClassicId;    // classic: 形
  classicDir: ClassicDir; // classic: 向き (階段の仲間だけ)
  adjacentCount: number; // classic の adjrand: 同時に押す数 (1〜7)
  // trill: 2 つの組 (A と B) を交互に入力する。trillA / trillB はそれぞれの組の鍵盤の数の候補
  // (1〜4 から 1 つ以上。形ごとに、合わせて 7 以下になる組み合わせからランダムに選ぶ)
  trillA: number[];
  trillB: number[];
  trillRepeat: number;    // trill: 同じ形 (A → B) を何回繰り返してから、次の形に変えるか
  trillAdjacent: boolean; // trill: 使う鍵盤を隣り合うレーンだけにするか (12-3 や 13-2 は可、12-4 は不可)
}

export const PATTERN_SIGHT_COUNTS: ReadonlyArray<number> = [5, 7];
export const PATTERN_JARI_COUNTS: ReadonlyArray<number> = [3, 4, 5, 6, 7, 8, 9, 10];
// 0 は制限なし
export const PATTERN_JARI_LIMITS: ReadonlyArray<number> = [0, 100, 150, 200, 300, 400, 500, 700, 1000, 1500, 2000];
export type PatternJariLimitBy = "ms" | "note";
export type PatternJariView = "static" | "scroll";
// 画面に並べる順 (スクロールの「あり」「なし」)
export const PATTERN_JARI_VIEWS: ReadonlyArray<PatternJariView> = ["scroll", "static"];
export const PATTERN_JARI_LIMIT_BYS: ReadonlyArray<PatternJariLimitBy> = ["ms", "note"];
// 0 は制限なし
export const PATTERN_JARI_NOTE_DIVS: ReadonlyArray<number> = [0, 8, 12, 16, 24, 32, 48, 64];
// jari の制限時間 (ms)。刻みで決めるときは、その BPM・刻みでの、ノーツの数ぶんの長さ (間隔 × ノーツの数)。
// 1 個目から最後のノーツまでは間隔が「ノーツの数 - 1」個なので、その速さちょうどで押すと間隔 1 つぶんの余裕が残る。
// 刻みが 0 (制限なし) のときと、BPM が無効なときは制限なし
export function resolveJariLimitMs(s: PatternSettings, bpm: number): number {
  if (s.jariLimitBy !== "note") return s.jariLimit;
  return bpm > 0 && s.jariNoteDiv > 0 ? Math.round(s.jariCount * 240000 / (bpm * s.jariNoteDiv)) : 0;
}
// 0 は制限なし
export const PATTERN_JARI_START_LIMITS: ReadonlyArray<number> = [0, 200, 300, 400, 500, 700, 1000, 1500, 2000, 3000];
// 0 は、時間では出し直さず、次の入力があるまで失敗の表示を出したままにする
export const PATTERN_JARI_RETRIES: ReadonlyArray<number> = [200, 300, 500, 700, 1000, 1500, 2000, 3000, 0];
// 0 は無限
export const PATTERN_SIGHT_SETS: ReadonlyArray<number> = [1, 3, 5, 10, 0];
export const PATTERN_STREAM_COUNTS: ReadonlyArray<number> = [10, 20, 30, 50, 0];
export const PATTERN_ADJACENT_COUNTS: ReadonlyArray<number> = [1, 2, 3, 4, 5, 6, 7];
export const PATTERN_VISIBLES: ReadonlyArray<number> = [1, 2, 3, 4, 5, 6, 7];
// お手本の段と段の間隔 (px) の範囲。数字で入力する
export const PATTERN_PITCH_MIN = 3;
export const PATTERN_PITCH_MAX = 50;
// お手本のノーツの高さ (px) の範囲
export const PATTERN_NOTE_H_MIN = 1;
export const PATTERN_NOTE_H_MAX = 16;
// 0 は制限なし
export const PATTERN_CHORD_GAPS: ReadonlyArray<number> = [50, 100, 200, 500, 0];
export const PATTERN_CHORD_SIZES: ReadonlyArray<number> = [1, 2, 3, 4, 5, 6, 7];
export const PATTERN_TRILL_KEYS: ReadonlyArray<number> = [1, 2, 3, 4];
export const PATTERN_TRILL_REPEATS: ReadonlyArray<number> = [1, 2, 3, 4, 6, 8, 16];
// トリルの 2 つの組を合わせた鍵盤の数の上限 (鍵盤は 7 つなので、4-4 は選べない)
export const PATTERN_TRILL_MAX_KEYS = 7;

export const PATTERN_DEFAULTS: PatternSettings = {
  kind: "jari", sightCount: 7, sightSets: 0, jariCount: 7, jariLimit: 0, jariLimitBy: "note", jariNoteDiv: 8, jariView: "scroll", jariLink: false, jariFocus: false, jariStartLimit: 0, jariRetryMs: 0, streamCount: 20, visible: 3, pitch: 20, noteH: 8, chordGap: 0, chordRepeat: true, missEnds: false, includeScr: false, chordSizes: [2],
  classic: "stairs", classicDir: "up", adjacentCount: 2,
  trillA: [1], trillB: [1], trillRepeat: 4, trillAdjacent: true,
};

// 同時に押す数の候補を、使える値 (1〜7 の重複なし・昇順・1 つ以上) に直す。
// 候補で持つ前の形 (chordMax = 最大数) だけがあるときは、2〜chordMax を候補にする
function normalizeChordSizes(raw: Partial<PatternSettings> | undefined): number[] {
  const list = Array.isArray(raw?.chordSizes) ? raw.chordSizes : [];
  const sizes = PATTERN_CHORD_SIZES.filter(n => list.includes(n));
  if (sizes.length > 0) return sizes;
  const oldMax = (raw as { chordMax?: unknown } | undefined)?.chordMax;
  if (typeof oldMax === "number" && oldMax >= 2) return PATTERN_CHORD_SIZES.filter(n => n >= 2 && n <= oldMax);
  return [...PATTERN_DEFAULTS.chordSizes];
}

// トリルの鍵盤の数の候補を、使える値 (1〜4 の重複なし・昇順・1 つ以上) に直す。数 1 つで持つ前の形も読む
function normalizeTrillSizes(raw: unknown, fallback: number[]): number[] {
  const list = Array.isArray(raw) ? raw : typeof raw === "number" ? [raw] : [];
  const sizes = PATTERN_TRILL_KEYS.filter(n => list.includes(n));
  return sizes.length > 0 ? sizes : [...fallback];
}

// トリルで使える鍵盤の数の組み合わせ (A の数, B の数)。合わせて 7 を超えるもの (4-4) は除く
export function trillPairs(a: ReadonlyArray<number>, b: ReadonlyArray<number>): [number, number][] {
  return a.flatMap(x => b.filter(y => x + y <= PATTERN_TRILL_MAX_KEYS).map((y): [number, number] => [x, y]));
}

// 設定ファイルの値を、使える値に直す (項目が無い・範囲外のときは既定値)
export function normalizePatternSettings(raw: Partial<PatternSettings> | undefined): PatternSettings {
  const d = PATTERN_DEFAULTS;
  const pick = <T,>(v: unknown, options: ReadonlyArray<T>, fallback: T): T =>
    options.includes(v as T) ? (v as T) : fallback;
  const trillA = normalizeTrillSizes(raw?.trillA, d.trillA);
  const trillB = normalizeTrillSizes(raw?.trillB, d.trillB);
  return {
    // 画面から外した種類が保存されていたら、既定の種類にする
    kind: pick(raw?.kind, PATTERN_KINDS_SHOWN, d.kind),
    sightCount: pick(raw?.sightCount, PATTERN_SIGHT_COUNTS, d.sightCount),
    sightSets: pick(raw?.sightSets, PATTERN_SIGHT_SETS, d.sightSets),
    jariCount: pick(raw?.jariCount, PATTERN_JARI_COUNTS, d.jariCount),
    jariLimit: pick(raw?.jariLimit, PATTERN_JARI_LIMITS, d.jariLimit),
    // 画面で選べるのは刻み (n分) だけにしてある。ms を直接選ぶ仕組みは残してあるが、保存されていた値は使わない
    jariLimitBy: "note",
    jariNoteDiv: pick(raw?.jariNoteDiv, PATTERN_JARI_NOTE_DIVS, d.jariNoteDiv),
    jariView: pick(raw?.jariView, PATTERN_JARI_VIEWS, d.jariView),
    jariLink: raw?.jariLink === true,
    jariFocus: raw?.jariFocus === true,
    jariStartLimit: pick(raw?.jariStartLimit, PATTERN_JARI_START_LIMITS, d.jariStartLimit),
    // 画面から選べなくしたので、保存されていた値は使わず、いつも既定 (0 = 次の入力があるまで失敗の表示を出したまま) にする。
    // 時間で出し直す仕組みは残してある
    jariRetryMs: d.jariRetryMs,
    streamCount: pick(raw?.streamCount, PATTERN_STREAM_COUNTS, d.streamCount),
    visible: pick(raw?.visible, PATTERN_VISIBLES, d.visible),
    // 範囲の外の値 (前の版では 100px まで選べた) は、範囲に収める
    pitch: typeof raw?.pitch === "number" && Number.isFinite(raw.pitch)
      ? Math.min(PATTERN_PITCH_MAX, Math.max(PATTERN_PITCH_MIN, Math.round(raw.pitch))) : d.pitch,
    noteH: typeof raw?.noteH === "number" && Number.isFinite(raw.noteH)
      ? Math.min(PATTERN_NOTE_H_MAX, Math.max(PATTERN_NOTE_H_MIN, Math.round(raw.noteH))) : d.noteH,
    chordGap: pick(raw?.chordGap, PATTERN_CHORD_GAPS, d.chordGap),
    includeScr: typeof raw?.includeScr === "boolean" ? raw.includeScr : d.includeScr,
    chordRepeat: typeof raw?.chordRepeat === "boolean" ? raw.chordRepeat : d.chordRepeat,
    missEnds: typeof raw?.missEnds === "boolean" ? raw.missEnds : d.missEnds,
    chordSizes: normalizeChordSizes(raw),
    classic: pick(raw?.classic, CLASSIC_IDS, d.classic),
    classicDir: pick(raw?.classicDir, CLASSIC_DIRS, d.classicDir),
    adjacentCount: pick(raw?.adjacentCount, PATTERN_ADJACENT_COUNTS, d.adjacentCount),
    trillA,
    // 使える組み合わせが無い (4 だけ - 4 だけ) ときは、B を 3 にして収める
    trillB: trillPairs(trillA, trillB).length > 0 ? trillB : [3],
    trillRepeat: pick(raw?.trillRepeat, PATTERN_TRILL_REPEATS, d.trillRepeat),
    trillAdjacent: typeof raw?.trillAdjacent === "boolean" ? raw.trillAdjacent : d.trillAdjacent,
  };
}

// 1 段 = 同時に入力するレーンの組 ("SCR" / "KEY1"〜"KEY7")
export type PatternRow = string[];

// 一度に表示する段の数の上限
export const PATTERN_MAX_ROWS = 10;

// ---- 時間の決まり -----------------------------------------------------------

// 開始の入力から譜面を出すまでの待ち時間
export const REVEAL_DELAY_MS = 500;
// 結果の表示中、この時間入力が無ければ次の入力で再挑戦できる
const ARM_MS = 500;
// 同時押しの決まり: 先に押した鍵盤を離す前に、残りのレーンを入力すればよい (ぴったり同時でなくてよい)。
// 先に押した鍵盤を離したとき、違うレーンを入力したとき、設定の時間 (chordGap) を過ぎたときは「ばらけた」とする。
// スクラッチには「押している間」が無いので、入力してからこの時間だけ押している扱いにする。
// 皿が動き出してから検知するまでが鍵盤より遅いので、鍵盤より長めに取る
const SCR_HOLD_MS = 150;
// chordGap を決めているときも、スクラッチを含む段はこの時間までは待つ
const SCR_MIN_GAP_MS = 90;
// スクラッチを含む段を入力した直後は、回し続けている皿の入力を次の段の誤入力にしない
const SCR_GRACE_MS = 150;

// 段を入力し終えた直後、この時間のうちに来た「次の段に無いレーン」の入力は、
// 次の段の押し間違いではなく、入力し終えた段への押しすぎ (多い) として扱う
const EXTRA_AFTER_MS = 80;
// jari: 1 回分を入力し終えた直後、この時間のうちに来た入力は、次の譜面の 1 個目の間違いではなく、
// 入力し終えた譜面への押しすぎ (多い) として扱う。正しく終われなかったということなので、
// その回は入力できた数に入れず、同じ譜面をやり直す。
// 次の譜面は、この時間が過ぎて押しすぎが無かったと分かってから出す (それまでは、入力し終えた譜面を薄いまま出しておく)
const JARI_SET_GRACE_MS = 300;
// jari: 制限時間に収まる時間の範囲を、いくつ前の挑戦まで覚えておくか (入力履歴をさかのぼったときに出す分)
const MAX_BANDS = 50;
// jari の制限時間を、入力が無いまま過ぎたと見なすまでの余裕
// (入力の時刻は検知した時刻なので、描画のたびの確認より少し遅れて届くことがある)
const LATE_SLACK_MS = 30;
// 間違えて終わったとき、入力履歴のレーンを止めるまでの時間 (最後の入力がレーンに見えるように、少し待つ)
export const PATTERN_FREEZE_DELAY_MS = 50;

// 演出の長さ (描画側が使う)
export const PATTERN_DROP_MS = 110;  // 上の段が 1 段下りてくる時間 (ほぼ下りきるまで。減速しながら止まる)
export const PATTERN_HIT_FX_MS = 220; // 入力できた段の光
export const PATTERN_MISS_FX_MS = 320; // 間違えたレーンの赤

// ---- 譜面の生成 -------------------------------------------------------------

const KEYS = ["KEY1", "KEY2", "KEY3", "KEY4", "KEY5", "KEY6", "KEY7"];

const sameRow = (a: PatternRow, b: PatternRow) => a.length === b.length && a.every(l => b.includes(l));

function pickOne<T>(items: ReadonlyArray<T>, rand: () => number): T {
  return items[Math.floor(rand() * items.length)];
}

function pickSome<T>(items: ReadonlyArray<T>, n: number, rand: () => number): T[] {
  const pool = [...items];
  const out: T[] = [];
  while (out.length < n && pool.length > 0) out.push(pool.splice(Math.floor(rand() * pool.length), 1)[0]);
  return out;
}

// 階段の仲間の「段の並び」。左 (1 鍵側) から右へ順に並べたもので、数字は鍵盤の番号 (1 要素が 1 段)
function classicSteps(s: PatternSettings): number[][] {
  switch (s.classic) {
    // 階段: 1 ノーツずつ、隣のレーンへ
    case "stairs": return [[1], [2], [3], [4], [5], [6], [7]];
    // 二重階段: 同じ色の 2 つ (1+3、2+4 …) の同時押しを、隣へずらしていく
    case "double": return [[1, 3], [2, 4], [3, 5], [4, 6], [5, 7]];
    // 螺旋階段: 3 つ離れた 2 つ (1+4、2+5 …) の同時押しを、隣へずらしていく
    case "spiral": return [[1, 4], [2, 5], [3, 6], [4, 7]];
    // 単色階段: 白鍵だけ / 黒鍵だけを階段に見立てる
    case "white": return [[1], [3], [5], [7]];
    case "black": return [[2], [4], [6]];
    // 隣接同時階段: 隣り合う 2 つの同時押しを、隣へずらしていく
    case "adjacent": {
      const n = ADJACENT_STAIRS_COUNT;
      const win = (a: number) => Array.from({ length: n }, (_, j) => a + j);
      if (s.chordRepeat) return Array.from({ length: 8 - n }, (_, i) => win(i + 1));
      // 同じレーンを続けない設定: 1 つずつではなく、同時に押す数のぶんだけずらして重ならないようにする
      const starts: number[] = [];
      for (let a = 1; a <= 8 - n; a += n) starts.push(a);
      // 右端に寄せた並びも重ならずにつなげられるなら、続けて出す (2 つ: 12 34 56 → 23 45 67)。
      // こうすると右端のレーンも使える
      const off = 8 - n - starts[starts.length - 1];
      const all = off > 0 && off < starts[starts.length - 1] - n ? [...starts, ...starts.map(a => a + off)] : starts;
      return all.map(win);
    }
    default: return [];
  }
}

// 隣接同時階段で同時に押す数
const ADJACENT_STAIRS_COUNT = 2;

// 決まった並びを繰り返す形。最後まで行ったら最初に戻る
const CLASSIC_FIXED: Partial<Record<ClassicId, ReadonlyArray<number[]>>> = {
  // X型: 両端から中央へ寄って、また開く
  cross: [[1], [7], [2], [6], [3], [5], [4], [5], [3], [6], [2], [7]],
  // 47-56: 4+7 と 5+6 の同時押しを交互に
  c4756: [[4, 7], [5, 6]],
};

// 連続 (mixed) で、端以外の段で向きを変える確率
const MIXED_TURN = 0.35;

// 段を 1 つずつ作る関数を返す。呼ぶたびに次の段が出て、終わりは無い
export function makeRowSource(s: PatternSettings, side: "1P" | "2P", rand: () => number = Math.random): () => PatternRow {
  let prev: PatternRow | null = null;
  // 同じ段が続くと「次の段に進んだ」ことが見て分からないので、直前と同じ段は避ける
  const distinct = (make: () => PatternRow) => () => {
    let row = make();
    for (let i = 0; i < 8 && prev !== null && sameRow(row, prev); i++) row = make();
    prev = row;
    return row;
  };
  const toRow = (keys: ReadonlyArray<number>) => keys.map(n => `KEY${n}`);

  if (patternIsSets(s)) {
    const lanes = s.includeScr ? ["SCR", ...KEYS] : KEYS;
    return distinct(() => [pickOne(lanes, rand)]);
  }
  if (s.kind === "scratch") {
    // 皿の隣の 3 鍵 (1P は 1〜3、2P は 5〜7) と皿の組み合わせ
    const near = side === "1P" ? ["KEY1", "KEY2", "KEY3"] : ["KEY5", "KEY6", "KEY7"];
    const makers: (() => PatternRow)[] = [
      () => ["SCR"], () => ["SCR"],
      () => ["SCR", pickOne(near, rand)], () => ["SCR", pickOne(near, rand)],
      () => ["SCR", pickOne(near, rand)], () => ["SCR", pickOne(near, rand)],
      () => [pickOne(near, rand)], () => [pickOne(near, rand)], () => [pickOne(near, rand)],
      () => ["SCR", ...pickSome(near, 2, rand)],
      () => pickSome(near, 2, rand),
    ];
    return distinct(() => {
      let row = pickOne(makers, rand)();
      // 同じレーンを続けない設定のときは、前の段と鍵盤が重ならない段が出るまで選び直す。
      // 皿は続いてよい (鍵盤は 1 段に多くて 2 つなので、空いている鍵盤は必ず残る)
      const last: PatternRow = prev ?? [];
      for (let i = 0; i < 60 && !s.chordRepeat && row.some(l => l !== "SCR" && last.includes(l)); i++) row = pickOne(makers, rand)();
      return row;
    });
  }
  if (s.kind === "chord") {
    return distinct(() => {
      const n = pickOne(s.chordSizes, rand);
      // 同じレーンを続けない設定のときは、前の段に無いレーンから選ぶ。
      // 数が足りないとき (前の段と合わせて 7 を超える) だけ、足りない分を前の段のレーンから補う
      const last: PatternRow = prev ?? [];
      const fresh = s.chordRepeat ? KEYS : KEYS.filter(k => !last.includes(k));
      const keys = pickSome(fresh, n, rand);
      if (keys.length < n) keys.push(...pickSome(KEYS.filter(k => !keys.includes(k)), n - keys.length, rand));
      const scr = s.includeScr && rand() < 0.3 && (s.chordRepeat || !last.includes("SCR"));
      return scr ? ["SCR", ...keys] : keys;
    });
  }
  if (s.kind === "trill") {
    // トリル: 2 つの組 (A と B) を交互に出す。trillRepeat 回 (A → B で 1 回) 繰り返したら、次の形に変える
    const pairs = trillPairs(s.trillA, s.trillB);
    const inOrder = (keys: string[]) => KEYS.filter(k => keys.includes(k));
    const makeShape = (a: number, b: number): [PatternRow, PatternRow] => {
      const n = a + b;
      // 隣接: 隣り合う n レーンのかたまりから選ぶ (かたまりの中での分け方は自由)
      const start = Math.floor(rand() * (8 - n));
      const pool = s.trillAdjacent ? KEYS.slice(start, start + n) : pickSome(KEYS, n, rand);
      const first = pickSome(pool, a, rand);
      return [inOrder(first), inOrder(pool.filter(k => !first.includes(k)))];
    };
    let shape: [PatternRow, PatternRow] | null = null;
    let left = 0;
    return () => {
      if (left === 0 || shape === null) {
        const before = shape;
        // 鍵盤の数は、選んだ候補の組み合わせから形ごとに決める (数を決めてから形を選ぶので、数の出方は偏らない)
        const [a, b] = pairs.length > 0 ? pickOne(pairs, rand) : [1, 1];
        let next = makeShape(a, b);
        // 前と同じ形 (A と B が入れ替わっただけのものも) と、前の形の最後の段と同じ段から始まる形は避ける
        const bad = (x: [PatternRow, PatternRow]) => before !== null && (
          (sameRow(x[0], before[0]) && sameRow(x[1], before[1])) || sameRow(x[0], before[1]));
        for (let i = 0; i < 40 && bad(next); i++) next = makeShape(a, b);
        if (before !== null && !s.chordRepeat) {
          // 同じレーンを続けない設定: 形の変わり目で連打にならないよう、前の形の最後の段と
          // 重なる鍵盤が一番少ない形を選ぶ (いくつか作って比べる。鍵盤が多いと重なりは残る)
          const overlap = (x: [PatternRow, PatternRow]) => x[0].filter(l => before[1].includes(l)).length;
          for (let i = 0; i < 60 && overlap(next) > 0; i++) {
            const other = makeShape(a, b);
            if (!bad(other) && overlap(other) < overlap(next)) next = other;
          }
        }
        shape = next;
        left = s.trillRepeat * 2;
      }
      const row = shape[left % 2 === 0 ? 0 : 1];
      left--;
      return row;
    };
  }
  if (s.classic === "adjrand") {
    // 隣接同時: 隣り合う adjacentCount 個の同時押しを、位置を決めずに出す
    const n = s.adjacentCount;
    const wins = Array.from({ length: 8 - n }, (_, i) => toRow(Array.from({ length: n }, (_, j) => i + 1 + j)));
    return distinct(() => {
      const before = prev;
      if (before === null) return pickOne(wins, rand);
      // 直前と同じ位置は出さない (7 つは位置が 1 つしか無いので、同じ段が続く)
      const others = wins.filter(w => !sameRow(w, before));
      if (others.length === 0) return wins[0];
      if (s.chordRepeat) return pickOne(others, rand);
      // 同じレーンを続けない設定: 前の段との重なりが一番少ない位置から選ぶ。
      // 4 つ以上は必ずどこかが重なるので、そのときは重なりの少ない位置になる
      const overlap = (w: PatternRow) => w.filter(l => before.includes(l)).length;
      const least = Math.min(...others.map(overlap));
      return pickOne(others.filter(w => overlap(w) === least), rand);
    });
  }
  const fixed = CLASSIC_FIXED[s.classic];
  if (fixed) {
    let i = 0;
    return () => toRow(fixed[i++ % fixed.length]);
  }
  const steps = classicSteps(s);
  const last = steps.length - 1;
  if (s.classicDir !== "mixed") {
    // 上り / 下り: 端まで行ったら、反対の端に戻って繰り返す
    let i = 0;
    return () => {
      const k = i++ % steps.length;
      return toRow(steps[s.classicDir === "up" ? k : last - k]);
    };
  }
  // 連続: 隣の段へ進み続け、ときどき向きを変える (端では必ず折り返す)
  let pos = Math.floor(rand() * steps.length);
  let dir = rand() < 0.5 ? 1 : -1;
  let first = true;
  return () => {
    if (first || last === 0) { first = false; return toRow(steps[pos]); }
    if (rand() < MIXED_TURN) dir = -dir;
    if (pos + dir < 0 || pos + dir > last) dir = -dir;
    pos += dir;
    return toRow(steps[pos]);
  };
}

// 段をまとめて作る (画面ショット用の確認などで使う)
export function generatePattern(s: PatternSettings, side: "1P" | "2P", rand: () => number = Math.random): PatternRow[] {
  const next = makeRowSource(s, side, rand);
  const n = patternIsSets(s) ? patternSetSize(s) : s.streamCount || 20;
  return Array.from({ length: n }, () => next());
}

// 入力する量: sight は譜面の回数、ほかは段数。0 は無限 (間違えるまで続く)
export const patternGoal = (s: PatternSettings) => patternIsSets(s) ? s.sightSets : s.streamCount;
export const patternVisible = (s: PatternSettings) =>
  patternIsSets(s) ? Math.min(PATTERN_MAX_ROWS, patternSetSize(s)) : s.visible;

// ---- 進行 -------------------------------------------------------------------

export type PatternPhase = "ready" | "countdown" | "running" | "done";

export interface PatternResult {
  // clear = ミスなしで最後まで / finish = ミスありで最後まで、または無限を間違えて終えた /
  // failed = 回数や段数を決めた譜面を、途中で間違えて終えた
  verdict: "clear" | "finish" | "failed";
  cleared: number;             // 入力できた量 (sight は譜面の回数、ほかは段数)
  total: number;               // 目標の量 (0 = 無限)
  misses: number;
  totalMs: number;             // 譜面を出してから終わるまで
  firstMs: number | null;      // 譜面を出してから最初の段を入力するまで (認識にかかった時間)。sight を続けたときは各回の平均
  avgRowMs: number | null;     // それ以外の段の、1 段あたりの時間
  avgSkewMs: number | null;    // 同時押しの段の、最初と最後の入力のずれの平均
}

// i は、その段が今の譜面の何番目か (譜面を止めたまま出すとき、光らせる位置を決めるために使う)
export interface PatternFx { lanes: string[]; at: number; i?: number }

// 間違いの種類: extra = 多い (その段に無いレーンも押した) / short = 足りない (同時押しがそろわなかった) /
// wrong = 誤入力 (何も押していない状態で、その段に無いレーンを押した)
// early = 先走り (jari だけ: 今の段を飛ばして、同じ譜面のあとの段のレーンを押した)
// late = jari の制限時間を過ぎた
export type PatternMissKind = "extra" | "short" | "wrong" | "early" | "late";

// 間違えて終わったときの記録 (お手本の欄に「正解と実際」を出すために使う)
export interface PatternFail {
  kind: PatternMissKind;
  at: number;
  row: PatternRow;      // 間違えた段 (prev のときは、入力し終えた直前の段)
  index: number;        // その段が、そのときの譜面の何番目か
  pressed: string[];    // その段のうち、押せていたレーン
  extra: string[];      // その段に無いのに押したレーン
  prev: boolean;        // 入力し終えた直後の押しすぎ (row は直前の段)
  ahead?: number;       // early のとき: 先に押してしまったノーツの段が、譜面の何番目か
  overMs?: number;      // late で、制限時間を過ぎてから最後まで押し切ったとき: 何 ms 遅れたか
  inTime?: number;      // late のとき: 制限時間のうちに入力し終えていた段の数 (この番号の段で時間が切れた)
  // jari: この挑戦で正しく押せた入力 (レーンと時刻)。入力履歴の、対応するノーツを緑の枠で囲むために使う。
  // 時間切れのときは、制限時間に間に合った分だけ
  ok?: { lane: string; at: number }[];
}

// jari: 制限時間に収まる時間の範囲 (from〜to)。入力履歴に色を付けるために使う。
// end は、制限時間を過ぎたあと挑戦が終わった (続いている) 時刻。to〜end が、間に合わなかった範囲。
// overMs は、過ぎてから最後まで押し切ったときの、遅れた時間
export interface PatternBand { from: number; to: number; end?: number; overMs?: number }

// jari: 1 回の挑戦 (譜面 1 つを、押し切るか間違えるまで) の記録。起動している間、あとから見返すために残す。
// n は通し番号、wall は終わった日時 (Date.now())、endAt は終わった時刻 (入力と同じ、起動からの ms)。
// fail が null なら押し切れた回。band は入力履歴に出す時間の範囲。set はそのときの設定。
// ms は、押し切れた回の、1 個目の入力から最後の入力までにかかった時間 (間違えた回は null)
export interface PatternAttempt {
  n: number;
  wall: number;
  endAt: number;
  ms: number | null;
  rows: PatternRow[];
  fail: PatternFail | null;
  band: PatternBand | null;
  set: { count: number; limit: number; limitBy: PatternJariLimitBy; noteDiv: number; missEnds: boolean };
}

// 入力し終えた段の記録 (あとでお手本をさかのぼるために使う)。set は 1 回分ずつ出すときの、何番目に出した譜面か
// (jari のやり直しは、同じ譜面でも別の番号にする)
// i はその譜面の中で何番目の段か
interface PatternLogEntry { row: PatternRow; at: number; set: number; i: number }

const avg = (xs: number[]) => xs.length > 0 ? xs.reduce((s, v) => s + v, 0) / xs.length : null;

export class PatternEngine {
  settings: PatternSettings = PATTERN_DEFAULTS;
  side: "1P" | "2P" = "1P";

  phase: PatternPhase = "ready";
  armed = true;
  // これから入力する段。sight は今の 1 回分、ほかは先頭から作った順 (表示に要る分だけ先に作る)
  rows: PatternRow[] = [];
  index = 0;                    // 次に入力する段
  sets = 0;                     // sight: 入力し終えた譜面の回数
  misses = 0;
  result: PatternResult | null = null;

  // 描画用
  revealAt = 0;                 // 譜面を出す (出した) 時刻
  pressed = new Set<string>();  // 今の段で入力済みのレーン
  hitFx: PatternFx | null = null;   // 直前に入力できた段
  missFx: PatternFx | null = null;  // 直前に間違えたレーン (段がばらけたときは、押せていたレーン)
  failLanes: string[] = [];     // 間違えて終わったときの、原因のレーン
  fail: PatternFail | null = null;  // 間違えて終わったときの記録
  lastMissKind: PatternMissKind | null = null; // 直前の間違いの種類
  // jari の「続行」で間違えたあと、同じ譜面を出し直す時刻 (失敗の表示を出している間だけ値が入る)
  // 入力があるまで待つ設定のときは Infinity
  retryAt: number | null = null;
  // 入力があるまで待っている間、手を止めたと見なせて、次の入力で出し直せる状態か (カードの案内に使う)
  retryArmed = false;
  // その間に出す、間違えた瞬間のお手本 (間違えた段を一番下にしたもの) と、間違いの中身
  retryView: { rows: PatternRow[]; fail: PatternFail } | null = null;
  private setFirstAt = 0;       // jari: 今の譜面の 1 個目を入力した時刻
  // jari: これまでの挑戦の記録 (古い順)。やり直しても設定を変えても消さない
  history: PatternAttempt[] = [];
  // 押し切ったあとの押しすぎで、押し切った記録を取り消したとき、その回の時間の範囲 (間違いの記録に引き継ぐ)
  private histBand: PatternBand | null = null;
  private doneAt = -Infinity;   // 終わった時刻 (結果を出してから再挑戦を受け付けるまでの時間を、ここからも数える)
  // jari: 時間切れにしたあとの「押し切り」の追跡。時間切れは切れた瞬間に出すが、そのまま残りを正しく押し切ったら、
  // 何 ms 遅れたかを出す。rows / index は切れたときの譜面と位置、fail はそのときの記録 (押し切ったら overMs を書き足す)、
  // band は入力履歴に出す時間の範囲 (押した所まで「間に合わなかった範囲」を伸ばす)。追跡していないときは null
  private over: { rows: PatternRow[]; index: number; deadline: number; fail: PatternFail; band: PatternBand | null } | null = null;
  private bands: PatternBand[] = []; // jari: これまでの挑戦の、制限時間に収まる時間の範囲
  private curBand: PatternBand | null = null; // そのうち、今の挑戦の分 (挑戦が終わったら null)
  private log: PatternLogEntry[] = [];
  private lastRow: PatternRow | null = null;
  private lastRowDoneAt = -Infinity;
  // 1 回分ずつ出すときの、今出している譜面の番号 (出し直すたびに増える)
  private chunk = 0;
  // 番号ごとの譜面 (さかのぼったときに、その時点で残っていたノーツを出すため)
  private chunkRows = new Map<number, PatternRow[]>();
  // jari を間違えて終わったときの譜面。次に始めるとき、新しい譜面ではなくこれをやり直す
  private retryRows: PatternRow[] | null = null;

  private next: () => PatternRow = () => [];
  private rowShownAt = 0;
  private rowFirstPressAt = 0;
  private scrPressAt = 0;       // 今の段でスクラッチを入力した時刻
  private lastInputAt = -Infinity;
  private scrGraceUntil = -Infinity;
  private setGraceUntil = -Infinity; // jari: 1 回分を入力し終えた直後の、押しすぎを見る時間の終わり
  // その間だけ入る、入力し終えた譜面 (この間は rows がこの譜面のままで、index は譜面の終わりを指す)
  private graceRows: PatternRow[] | null = null;
  private firstTimes: number[] = [];
  private rowTimes: number[] = [];
  private skews: number[] = [];
  // 画面 (カード) に出す値が変わったときに呼ぶ
  onChange: () => void = () => {};
  // 新しい譜面を始めたときに呼ぶ (間違えて止めた入力履歴の表示を、ライブに戻すため)
  onStart: () => void = () => {};

  configure(settings: PatternSettings, side: "1P" | "2P") {
    this.settings = settings;
    this.side = side;
    this.reset();
  }

  reset() {
    this.retryRows = null;
    this.retryAt = null;
    this.retryView = null;
    this.retryArmed = false;
    this.setGraceUntil = -Infinity;
    this.graceRows = null;
    this.bands = [];
    this.curBand = null;
    this.phase = "ready";
    this.armed = true;
    this.rows = [];
    this.index = 0;
    this.sets = 0;
    this.misses = 0;
    this.result = null;
    this.pressed.clear();
    this.hitFx = null;
    this.missFx = null;
    this.failLanes = [];
    this.fail = null;
    this.lastMissKind = null;
    this.log = [];
    this.onChange();
  }

  // 途中でやめる (入力待ちに戻す。結果は出さない)
  cancel() {
    if (this.phase === "countdown" || this.phase === "running") this.reset();
  }

  // 譜面を止めたまま出すか: 入力した段を消して上の段を下ろすのではなく、譜面をその場に置いたまま、
  // 入力できたノーツを薄くする (間違えたときも、譜面の形がそのまま残る)。jari で、設定が「止める」のときだけ
  get staticView() { return this.settings.kind === "jari" && this.settings.jariView === "static"; }
  // 譜面を 1 回分ずつ出すか (jari はいつも、sight は回数を決めたときだけ)。それ以外は段を途切れずに出す
  private get chunked() { return this.settings.kind === "jari" || (this.settings.kind === "sight" && !this.infinite); }
  // 目標の量 (sight は譜面の回数、ほかは段数)。0 は無限
  get goal() { return patternGoal(this.settings); }
  get infinite() { return this.goal === 0; }
  // 入力できた量 (goal と同じ単位)
  get count() { return this.chunked ? this.sets : this.index; }
  get visible() { return patternVisible(this.settings); }
  // 間違えて終わったときの、その時刻 (それ以外は null)
  get failedAt() { return this.phase === "done" && this.fail ? this.fail.at : null; }

  // ---- お手本をさかのぼるときの位置 ----
  // 位置 p は「p 段を入力し終えた状態」。間違えて終わったときは、その状態を最後の位置 (入力し終えた段の数 + 1) とする
  // 今回の譜面で入力し終えた段の数 (描画側が、段の下りる動きを続けるために使う)
  get rowsDone() { return this.log.length; }
  get maxRowPos() { return this.log.length + (this.fail ? 1 : 0); }
  // 時刻 T の時点の位置
  rowPosAt(T: number) {
    if (this.fail && T >= this.fail.at) return this.log.length + 1;
    let k = 0;
    while (k < this.log.length && this.log[k].at <= T) k++;
    return k;
  }
  // 位置 p を表示するときの時刻。入力履歴にその段の入力が見えるよう、入力し終えた少しあとにする
  // (次の段をすぐに入力し終えているときは、その手前まで)
  timeOfRowPos(p: number) {
    if (p <= 0 || this.log.length === 0 && !this.fail) return this.revealAt;
    if (p > this.log.length) return (this.fail ? this.fail.at : this.log[this.log.length - 1].at) + PATTERN_FREEZE_DELAY_MS;
    const at = this.log[p - 1].at;
    const nextAt = p < this.log.length ? this.log[p].at : this.fail ? this.fail.at : Infinity;
    return at + Math.min(PATTERN_FREEZE_DELAY_MS, (nextAt - at) / 2);
  }

  // 時刻 T の時点で出ていたお手本 (下から順) を返す。入力履歴をさかのぼったときと、結果の表示に使う。
  // 間違えて終わったあとの時刻なら、間違えた段を一番下にして fail を付ける
  viewAt(T: number): { rows: PatternRow[]; fail: PatternFail | null } {
    if (this.phase === "ready" || T < this.revealAt) return { rows: [], fail: null };
    const upcoming = this.rows.slice(this.index);
    if (this.fail && T >= this.fail.at) {
      return { rows: this.fail.prev ? [this.fail.row, ...upcoming] : upcoming, fail: this.fail };
    }
    let k = 0;
    while (k < this.log.length && this.log[k].at <= T) k++;
    if (k === this.log.length) return { rows: upcoming, fail: null };
    // T より後に入力し終えた段 = T の時点ではまだ残っていた段。
    // 1 回分ずつ出すときは、そのとき出ていた譜面の残り (やり直す前の回も、押せなかった分まで出す)
    if (this.chunked) {
      const entry = this.log[k];
      return { rows: (this.chunkRows.get(entry.set) ?? []).slice(entry.i), fail: null };
    }
    return { rows: [...this.log.slice(k).map(e => e.row), ...upcoming], fail: null };
  }
  // 譜面を止めたまま出すとき用: 時刻 T の時点で出ていた譜面をまるごと返す。
  // done は入力し終えていた段の数 (下から done 段を薄く出す)。
  // 間違えて終わったあとの時刻なら fail を付ける (fail.index の段が間違えた段)
  staticViewAt(T: number): { rows: PatternRow[]; done: number; fail: PatternFail | null } {
    if (this.phase === "ready" || T < this.revealAt) return { rows: [], done: 0, fail: null };
    if (this.fail && T >= this.fail.at) return { rows: this.rows, done: this.fail.index, fail: this.fail };
    let k = 0;
    while (k < this.log.length && this.log[k].at <= T) k++;
    if (k === this.log.length) return { rows: this.rows, done: this.index, fail: null };
    // T より後に入力し終えた段 = T の時点ではまだ残っていた段。そのとき出ていた譜面を、その段の手前まで薄くして出す
    const entry = this.log[k];
    return { rows: this.chunkRows.get(entry.set) ?? [], done: entry.i, fail: null };
  }
  // jari の制限時間 (ms)。制限なし・jari 以外は 0
  private get jariLimit() { return this.settings.kind === "jari" ? this.settings.jariLimit : 0; }
  // jari: 譜面が出てから 1 個目を入力するまでの猶予 (ms)。制限なし・jari 以外は 0
  private get jariStartLimit() { return this.settings.kind === "jari" ? this.settings.jariStartLimit : 0; }
  // jari: 1 個目を入力していないとき、開始までの猶予が切れる時刻 (猶予が無ければ、切れない)
  private get startDeadline() { return this.jariStartLimit > 0 ? this.rowShownAt + this.jariStartLimit : Infinity; }
  // jari: 制限時間を数え始めた (数え始める) 時刻。1 個目を入力したときか、開始までの猶予が切れたときの早いほう
  private get runStartAt() { return this.index === 0 ? this.startDeadline : this.setFirstAt; }
  // jari: 時刻 t の時点で、制限時間を過ぎているか (slack は、過ぎたと見なすまでの余裕)
  private lateAt(t: number, slack: number) {
    // 1 回分を入力し終えて次の譜面を待っている間は、時間切れにしない
    return this.jariLimit > 0 && this.graceRows === null && t - this.runStartAt > this.jariLimit + slack;
  }
  // jari の時間のバー。left は 1 = まるごと残っている、0 = 使い切った。
  // kind は start = 1 個目を入力するまでの猶予 / run = 制限時間 (1 個目の入力から最後まで)。
  // 1 個目を入力するまでは start が減り、入力するか start を使い切ると run が減り始める。
  // 失敗の表示を出している間は 0。出すものが無いとき・入力中でないときは null。
  // behind は、start の後ろに run がまるごと控えているか (start が減ったところに run が見えるようにする)
  limitBar(now: number): { kind: "start" | "run"; left: number; behind?: boolean } | null {
    if (this.phase !== "running" || (this.jariLimit <= 0 && this.jariStartLimit <= 0)) return null;
    const frac = (used: number, limit: number) => Math.max(0, Math.min(1, 1 - used / limit));
    if (this.retryAt !== null) return { kind: "run", left: 0 };
    // 1 回分を入力し終えて次の譜面を待っている間: 入力し終えたときの残りで止めておく
    if (this.graceRows !== null) {
      return this.jariLimit > 0 ? { kind: "run", left: frac(this.lastRowDoneAt - this.runStartAt, this.jariLimit) } : null;
    }
    if (this.index === 0 && now < this.startDeadline) {
      // まだ数え始めていない: 開始までの猶予があればその残り、無ければ制限時間をまるごと
      return this.jariStartLimit > 0
        ? { kind: "start", left: frac(now - this.rowShownAt, this.jariStartLimit), behind: this.jariLimit > 0 }
        : { kind: "run", left: 1 };
    }
    if (this.jariLimit > 0) return { kind: "run", left: frac(now - this.runStartAt, this.jariLimit) };
    // 制限時間が無い: 猶予を使い切ったあとは空のまま、1 個目を入力したあとは出さない
    return this.index === 0 ? { kind: "start", left: 0 } : null;
  }
  // jari: 時刻 t の入力が、時間切れのあとの押し切りの続きとして扱われるか (その入力を onInput に渡す前に呼ぶ)。
  // 画面側が、時間切れのあとに押した分も入力履歴に出すために使う
  overtimeOn(t: number) { return this.over !== null && t - Math.max(this.lastInputAt, this.over.deadline) <= ARM_MS; }
  // 結果を出している間、時刻 t の入力で次の挑戦が始まるか (その入力を onInput に渡す前に呼ぶ)
  restartsOn(t: number) { return this.phase === "done" && (this.armed || t - Math.max(this.lastInputAt, this.doneAt) > ARM_MS); }
  // 失敗の表示を、次の入力があるまで出したままにしているか
  get retryWaiting() { return this.retryAt === Infinity; }
  // その間、時刻 t の入力で出し直してよいか: 間違えた勢いで押した分で進まないよう、
  // 間違えた時刻と直前の入力のどちらからも ARM_MS たっていること
  private retryReady(t: number, lastInputAt: number) {
    return this.retryView !== null && t - Math.max(lastInputAt, this.retryView.fail.at) > ARM_MS;
  }
  // 時刻 t に入力が来たら、失敗の表示を消してやり直しが始まるか (その入力を onInput に渡す前に呼ぶ)
  resumesOn(t: number) { return this.retryWaiting && this.retryReady(t, this.lastInputAt); }
  // jari: 制限時間に収まる時間の範囲 (制限時間を数え始めた時刻から、切れる時刻まで)。入力履歴に色を付けるために使う。
  // これまでの挑戦の分と、まだ 1 個目を入力していないが「開始まで」が切れて数え始めている分を返す
  limitBands(now: number): PatternBand[] {
    // 今の挑戦が制限時間を過ぎて続いている間は、今の時刻までを「間に合わなかった範囲」にする
    const live = (b: PatternBand): PatternBand => b.end === undefined && now > b.to ? { ...b, end: now } : b;
    const list = this.bands.map(b => b === this.curBand ? live(b) : b);
    const waiting = this.phase === "running" && this.retryAt === null && this.graceRows === null
      && this.index === 0 && this.jariLimit > 0 && now >= this.startDeadline;
    if (waiting) list.push(live({ from: this.startDeadline, to: this.startDeadline + this.jariLimit }));
    return list;
  }
  private addBand(from: number) {
    this.curBand = { from, to: from + this.jariLimit };
    this.bands.push(this.curBand);
    if (this.bands.length > MAX_BANDS) this.bands.shift();
  }
  // 設定が「終了」なら 1 回でも間違えたら終わり。「続行」なら数えるだけで、正しく入力するまで同じ段に留まる
  private get strict() { return this.settings.missEnds; }

  // 1 回分ずつ出すとき: 次の 1 回分を作る
  private newSet() {
    this.rows = Array.from({ length: patternSetSize(this.settings) }, () => this.next());
    this.index = 0;
    this.chunk += 1;
    this.chunkRows.set(this.chunk, this.rows);
  }

  // 段を途切れずに出すとき: 表示に要る段まで作っておく (段数を決めているときは、その数まで)
  private fill() {
    const want = this.index + this.visible;
    const upTo = this.infinite ? want : Math.min(want, this.goal);
    while (this.rows.length < upTo) this.rows.push(this.next());
  }

  private start(t: number) {
    this.next = makeRowSource(this.settings, this.side);
    this.rows = [];
    this.index = 0;
    this.sets = 0;
    this.chunk = 0;
    this.chunkRows.clear();
    // retryRows が入っていれば、その譜面で始める (今は入れる所が無いので、いつも新しい譜面になる)
    this.retryAt = null;
    this.retryView = null;
    const retry = this.settings.kind === "jari" ? this.retryRows : null;
    this.retryRows = null;
    if (retry) { this.rows = retry; this.chunk = 1; this.chunkRows.set(1, retry); }
    else if (this.chunked) this.newSet(); else this.fill();
    this.misses = 0;
    this.result = null;
    this.pressed.clear();
    this.hitFx = null;
    this.missFx = null;
    this.failLanes = [];
    this.fail = null;
    this.lastMissKind = null;
    this.log = [];
    this.lastRow = null;
    this.lastRowDoneAt = -Infinity;
    this.firstTimes = [];
    this.rowTimes = [];
    this.skews = [];
    this.phase = "countdown";
    this.revealAt = t + REVEAL_DELAY_MS;
    this.scrGraceUntil = -Infinity;
    this.setGraceUntil = -Infinity;
    this.graceRows = null;
    this.bands = [];
    this.curBand = null;
    this.over = null;
    this.onStart();
    this.onChange();
  }

  private finish(t: number, byMiss: boolean) {
    this.result = {
      // 無限は間違えて終わるのが普通の終わり方なので、FAILED にはしない
      verdict: byMiss ? (this.infinite ? "finish" : "failed") : this.misses === 0 ? "clear" : "finish",
      cleared: this.count,
      total: this.goal,
      misses: this.misses,
      totalMs: t - this.revealAt,
      firstMs: avg(this.firstTimes),
      avgRowMs: avg(this.rowTimes),
      avgSkewMs: avg(this.skews),
    };
    this.phase = "done";
    this.doneAt = t;
    this.armed = false;
    this.onChange();
  }

  // jari: 今の譜面の挑戦を、記録の形にする
  private attempt(fail: PatternFail | null, band: PatternBand | null, t: number): PatternAttempt {
    const s = this.settings;
    return {
      n: this.history.length + 1, wall: Date.now(), endAt: t, ms: fail === null ? Math.max(0, t - this.setFirstAt) : null,
      rows: this.rows, fail, band,
      set: { count: s.jariCount, limit: this.jariLimit, limitBy: s.jariLimitBy, noteDiv: s.jariNoteDiv, missEnds: s.missEnds },
    };
  }

  // extra はその段に無いのに押したレーン。prev は「入力し終えた直後の押しすぎ」(直前の段への間違いとして扱う)
  // ahead は early のときの、先に押してしまったノーツの段 (譜面の何番目か)
  // overMs は late で、制限時間を過ぎてから最後まで押し切ったときの、遅れた時間
  private miss(kind: PatternMissKind, t: number, extra: string[] = [], prev = false, ahead?: number, overMs?: number) {
    // (jari で最後のノーツのあとに押しすぎたときは、今の段が無いので空にする)
    const row = prev && this.lastRow ? this.lastRow : this.rows[this.index] ?? [];
    const pressed = prev ? [...row] : [...this.pressed];
    const index = prev && this.lastRow ? this.index - 1 : this.index;
    this.over = null;
    // 時間切れ: 制限時間のうちに入力し終えていた段の数 (今の譜面の分だけ数える)
    let inTime: number | undefined;
    let ok: { lane: string; at: number }[] | undefined;
    if (this.settings.kind === "jari") {
      let hits = this.log.filter(e => e.set === this.chunk);
      if (kind === "late" && this.jariLimit > 0) {
        const deadline = this.runStartAt + this.jariLimit;
        hits = hits.filter(e => e.at <= deadline);
        inTime = hits.length;
      }
      ok = hits.flatMap(e => e.row.map(lane => ({ lane, at: e.at })));
    }
    // jari: 1 個目を入力しないまま「開始まで」が切れて数え始めていたなら、その範囲を残す
    if (this.index === 0 && this.jariLimit > 0 && this.retryAt === null && t >= this.startDeadline) this.addBand(this.startDeadline);
    // jari: 1 個目から間違えたときは、まだ数え始めていないので範囲が無い。入力履歴でその回の場所が分かるよう、
    // 間違えた入力の時刻から数え始めたものとして、範囲を残す (正しく押せていれば、ここから数え始めていた)
    else if (this.settings.kind === "jari" && this.index === 0 && this.jariLimit > 0 && this.retryAt === null
      && this.graceRows === null && !this.curBand && !this.histBand) this.addBand(t);
    // 記録に残す時間の範囲 (押し切った直後の押しすぎは、取り消した記録の分を引き継ぐ)
    const band = this.curBand ?? this.histBand;
    this.histBand = null;
    // 今の挑戦の範囲を閉じる。制限時間を過ぎていたら、ここまでを「間に合わなかった範囲」として残す
    if (this.curBand) {
      if (t > this.curBand.to) { this.curBand.end = t; this.curBand.overMs = overMs; }
      this.curBand = null;
    }
    // 問題のあるレーン: 足りないときは押せなかったレーン、それ以外は余分に押したレーン
    const lanes = kind === "short" ? row.filter(l => !this.pressed.has(l)) : extra;
    this.misses += 1;
    this.lastMissKind = kind;
    this.missFx = { lanes, at: t };
    this.pressed.clear();
    const fail: PatternFail = { kind, at: t, row, index, pressed, extra, prev, ahead, overMs, inTime, ok };
    if (this.settings.kind === "jari") this.history.push(this.attempt(fail, band, t));
    if (this.strict) {
      this.failLanes = lanes;
      this.fail = fail;
      // 間違えて終わったあとの再挑戦では、同じ譜面ではなく新しい譜面を出す。
      // (同じ譜面をやり直す仕組み retryRows は残してある。ここで this.rows を入れると、次の開始で同じ譜面になる)
      this.finish(t, true);
    } else {
      if (this.settings.kind === "jari") {
        // jari の「続行」: 間違えたら失敗の表示を出し、少し間をあけてから、今の譜面を最初のノーツからやり直す
        this.retryAt = this.settings.jariRetryMs > 0 ? t + this.settings.jariRetryMs : Infinity;
        this.retryArmed = false;
        const left = this.rows.slice(this.index);
        // 譜面を止めたまま出すときは、譜面をまるごと出す (間違えた段は fail.index)
        this.retryView = { rows: this.staticView ? this.rows : prev ? [row, ...left] : left, fail };
        this.index = 0;
        this.chunk += 1;
        this.chunkRows.set(this.chunk, this.rows);
        this.rowShownAt = t;
        this.lastRow = null;
        this.scrGraceUntil = -Infinity;
      }
      this.onChange();
    }
  }

  // jari: 制限時間が切れた。切れた瞬間に時間切れにして (表示はすぐ出す)、残りを押し切るかどうかの追跡を始める
  private declareLate() {
    const deadline = this.runStartAt + this.jariLimit;
    const rows = this.rows, index = this.index;
    this.miss("late", deadline);
    const fail = this.fail ?? this.retryView?.fail;
    const band = this.bands[this.bands.length - 1];
    if (fail) this.over = { rows, index, deadline, fail, band: band && band.to === deadline ? band : null };
  }

  // jari: 時間切れのあとの入力。押し切りの続きとして受け取ったら true (その入力は、ほかの判定に回さない)
  private overInput(lane: string, t: number, prevInputAt: number): boolean {
    const o = this.over;
    if (!o) return false;
    // 手を止めたあとの入力は、押し切りの続きではない (次の挑戦の入力として扱う)
    if (t - Math.max(prevInputAt, o.deadline) > ARM_MS) { this.over = null; return false; }
    // 失敗の表示を時間で消す設定のときは、押している間に譜面が出し直されないよう、最後の入力から数え直す
    if (this.retryAt !== null && this.retryAt !== Infinity) this.retryAt = Math.max(this.retryAt, t + this.settings.jariRetryMs);
    const row = o.rows[o.index];
    if (!row || !row.includes(lane)) {
      // 回し続けている皿の入力は見逃す。それ以外の押し間違いは、押し切れなかったとして追跡をやめる
      if (!(lane === "SCR" && o.index > 0 && o.rows[o.index - 1].includes("SCR"))) this.over = null;
      return true;
    }
    // 残りを 1 個押せた: お手本の「押せた所」と、入力履歴の「間に合わなかった範囲」をここまで進める
    o.index += 1;
    o.fail.index = o.index;
    if (o.band) o.band.end = t;
    if (o.index >= o.rows.length) {
      // 最後まで押し切った: 何 ms 遅れたかを残す
      o.fail.overMs = t - o.deadline;
      if (o.band) o.band.overMs = o.fail.overMs;
      this.over = null;
    }
    this.onChange();
    return true;
  }

  // レーンへの入力 (鍵盤は押した瞬間、スクラッチは 1 回の入力ごと)。t は起動からの ms
  onInput(lane: string, t: number) {
    const prevInputAt = this.lastInputAt;
    this.lastInputAt = t;
    // 時間切れのあと、そのまま押し続けている分
    if (this.overInput(lane, t, prevInputAt)) return;
    if (this.phase === "ready" || (this.phase === "done" && (this.armed || t - Math.max(prevInputAt, this.doneAt) > ARM_MS))) {
      this.start(t);
      return;
    }
    if (this.phase !== "running") return;
    // 失敗の表示を出している間は、入力を受け付けない。
    // 入力があるまで待つ設定のときは、手を止めたあとの入力で失敗の表示を消し、
    // その入力を、やり直しの 1 個目の入力としてそのまま判定する (合図だけの入力にはしない)
    if (this.retryAt !== null) {
      if (!(this.retryWaiting && this.retryReady(t, prevInputAt))) return;
      this.retryAt = null;
      this.retryView = null;
      this.retryArmed = false;
      this.over = null;
      this.rowShownAt = t;
      this.onChange();
    }
    // jari: 1 回分を入力し終えた直後の入力は、その譜面への押しすぎ (多い)。
    // 数えてあった回数を戻して、間違いにする (間違えた位置は、最後のノーツの上)
    if (this.graceRows) {
      if (t < this.setGraceUntil) {
        // 最後のノーツが皿だったときは、回し続けている皿の入力を直後だけ見逃す
        if (lane === "SCR" && this.lastRow?.includes("SCR") && t - this.lastRowDoneAt < SCR_GRACE_MS) return;
        this.sets -= 1;
        this.setGraceUntil = -Infinity;
        this.graceRows = null;
        // 押し切った回として残した記録は取り消す (このあと、押しすぎの回として残し直す)
        const undone = this.history[this.history.length - 1];
        if (undone && undone.fail === null) { this.history.pop(); this.histBand = undone.band; }
        this.miss("extra", t, [lane]);
        return;
      }
      // 時間は過ぎているが、まだ次の譜面を出していなかった (描画のたびの確認より先に入力が届いた)
      this.endGrace(this.setGraceUntil);
    }
    // jari: 制限時間を過ぎてからの入力 (描画のたびの確認より先に届いた)。切れた時刻で時間切れにして、
    // この入力は、押し切りの続きとして受け取る
    if (this.lateAt(t, 0)) {
      this.declareLate();
      this.overInput(lane, t, prevInputAt);
      return;
    }

    const row = this.rows[this.index];
    if (!row.includes(lane)) {
      // 回し続けている皿の入力は、直後だけ見逃す
      if (lane === "SCR" && t < this.scrGraceUntil) return;
      if (this.settings.kind === "jari") {
        // jari は 1 個ずつのノーツを速く続けて押すので、直前の段への「押しすぎ」(EXTRA_AFTER_MS) にはせず、
        // いつも今の段の間違いとして扱う。押したレーンが同じ譜面のあとの段にあれば先走り、無ければ誤入力
        const ahead = this.rows.findIndex((r, i) => i > this.index && r.includes(lane));
        if (ahead >= 0) this.miss("early", t, [lane], false, ahead);
        else this.miss("wrong", t, [lane]);
        return;
      }
      if (this.pressed.size > 0) this.miss("extra", t, [lane]);
      else if (this.lastRow && t - this.lastRowDoneAt <= EXTRA_AFTER_MS) this.miss("extra", t, [lane], true);
      else this.miss("wrong", t, [lane]);
      return;
    }
    if (this.pressed.has(lane)) return; // 同じ段の中の押し直しは数えない
    if (this.pressed.size === 0) this.rowFirstPressAt = t;
    if (lane === "SCR") this.scrPressAt = t;
    this.pressed.add(lane);
    if (this.pressed.size < row.length) return;

    // この段を入力し終えた。譜面を出してから最初の段 (sight は各回の最初の段) は、認識の時間として分けて記録する
    const isFirst = this.index === 0;
    // jari の制限時間を数え始める時刻: 1 個目を入力した時刻。開始までの猶予を過ぎていたら、猶予が切れた時刻
    if (isFirst) {
      this.setFirstAt = Math.min(this.rowFirstPressAt, this.startDeadline);
      if (this.jariLimit > 0) this.addBand(this.setFirstAt);
    }
    (isFirst ? this.firstTimes : this.rowTimes).push(t - this.rowShownAt);
    if (row.length > 1) this.skews.push(t - this.rowFirstPressAt);
    this.hitFx = { lanes: row, at: t, i: this.index };
    this.log.push({ row, at: t, set: this.chunk, i: this.index });
    this.lastRow = row;
    this.lastRowDoneAt = t;
    this.pressed.clear();
    this.index += 1;
    this.rowShownAt = t;

    if (this.chunked) {
      if (this.index >= this.rows.length) {
        // jari: 制限時間を過ぎてから押し切ったときは、時間切れ (遅れた時間を残す)。その回は数に入れない
        if (this.settings.kind === "jari") {
          const over = this.jariLimit > 0 ? t - (this.setFirstAt + this.jariLimit) : 0;
          if (over > 0) { this.miss("late", t, [], false, undefined, over); return; }
          this.history.push(this.attempt(null, this.curBand, t));
          this.curBand = null;
        }
        // 1 回分を入力し終えた。決めた回数に届いたら終わり、届いていなければすぐ次の譜面を出す
        this.sets += 1;
        if (!this.infinite && this.sets >= this.goal) { this.finish(t, false); return; }
        if (this.settings.kind === "jari") {
          // jari: 押しすぎが無いと分かるまで、次の譜面は出さない (tick か次の入力で出す)
          this.setGraceUntil = t + JARI_SET_GRACE_MS;
          this.graceRows = this.rows;
          this.scrGraceUntil = -Infinity;
          this.onChange();
          return;
        }
        this.newSet();
      }
    } else {
      if (!this.infinite && this.index >= this.goal) { this.finish(t, false); return; }
      this.fill();
    }
    this.scrGraceUntil = row.includes("SCR") && !this.rows[this.index].includes("SCR") ? t + SCR_GRACE_MS : -Infinity;
    this.onChange();
  }

  // jari: 1 回分を入力し終えたあと、押しすぎが無いまま時間が過ぎた。次の譜面を出す (at は出した時刻)
  private endGrace(at: number) {
    this.setGraceUntil = -Infinity;
    this.graceRows = null;
    this.newSet();
    this.rowShownAt = at;
    this.onChange();
  }

  // 鍵盤を離した。同時押しの途中で、先に押した鍵盤を離したら「ばらけた」とする
  onRelease(lane: string, t: number) {
    if (this.phase === "running" && this.pressed.has(lane)) this.miss("short", t);
  }

  // 毎フレーム呼ぶ。時間で進む状態 (譜面を出す、同時押しの時間切れ、再挑戦の受け付け) を進める
  tick(now: number) {
    if (this.phase === "countdown" && now >= this.revealAt) {
      this.phase = "running";
      this.rowShownAt = this.revealAt;
      this.onChange();
    } else if (this.phase === "running" && this.retryAt !== null) {
      // 失敗の表示が終わった: 同じ譜面を出し直す
      if (now >= this.retryAt) {
        this.retryAt = null;
        this.retryView = null;
        this.over = null;
        this.rowShownAt = now;
        this.onChange();
      } else if (this.retryWaiting && !this.retryArmed && this.retryReady(now, this.lastInputAt)) {
        // 入力があるまで待っている: 手を止めたので、次の入力で出し直せる (カードの案内を切り替える)
        this.retryArmed = true;
        this.onChange();
      }
    } else if (this.phase === "running" && this.graceRows !== null) {
      // jari: 1 回分を入力し終えたあと、押しすぎが無いまま時間が過ぎたら、次の譜面を出す
      if (now >= this.setGraceUntil) this.endGrace(now);
    } else if (this.phase === "running" && this.lateAt(now, LATE_SLACK_MS)) {
      // jari: 制限時間を過ぎた。切れた瞬間に時間切れにする (そのまま押し切ったら、遅れた時間をあとから書き足す)
      this.declareLate();
    } else if (this.phase === "running" && this.pressed.size > 0) {
      // 同時押しの残りが来ないまま、設定の時間を過ぎた / スクラッチの「押している扱い」が切れた = ばらけた
      const gap = this.settings.chordGap;
      const hasScr = this.rows[this.index].includes("SCR");
      const timedOut = gap > 0 && now - this.rowFirstPressAt > (hasScr ? Math.max(gap, SCR_MIN_GAP_MS) : gap);
      const scrGone = this.pressed.has("SCR") && now - this.scrPressAt > Math.max(gap, SCR_HOLD_MS);
      if (timedOut || scrGone) this.miss("short", now);
    } else if (this.phase === "done" && !this.armed && now - Math.max(this.lastInputAt, this.doneAt) > ARM_MS) {
      this.armed = true;
      this.onChange();
    }
  }
}
