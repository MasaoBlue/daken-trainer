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

export type PatternKind = "sight" | "scratch" | "chord" | "classic";
export const PATTERN_KINDS: ReadonlyArray<PatternKind> = ["sight", "scratch", "chord", "classic"];

export type ClassicId = "stairs" | "double" | "cross" | "spiral" | "c4756";
export const CLASSIC_IDS: ReadonlyArray<ClassicId> = ["stairs", "double", "cross", "spiral", "c4756"];

// Pattern モードの設定 (App が保持し、config.json に保存する)
export interface PatternSettings {
  kind: PatternKind;
  sightCount: number;    // sight: 1 回に出すノーツの数 (全部を一度に表示する)
  streamCount: number;   // sight 以外: 1 回に入力する段の数
  visible: number;       // sight 以外: 一度に見せる段の数 (1〜3)
  includeScr: boolean;   // sight / chord: スクラッチを混ぜるか
  chordMax: number;      // chord: 同時押しの最大数 (2〜4)
  classic: ClassicId;    // classic: 形
}

export const PATTERN_SIGHT_COUNTS: ReadonlyArray<number> = [5, 7];
export const PATTERN_STREAM_COUNTS: ReadonlyArray<number> = [10, 20, 30, 50];
export const PATTERN_VISIBLES: ReadonlyArray<number> = [1, 2, 3];
export const PATTERN_CHORD_MAXES: ReadonlyArray<number> = [2, 3, 4];

export const PATTERN_DEFAULTS: PatternSettings = {
  kind: "sight", sightCount: 7, streamCount: 20, visible: 3, includeScr: false, chordMax: 2, classic: "double",
};

// 設定ファイルの値を、使える値に直す (項目が無い・範囲外のときは既定値)
export function normalizePatternSettings(raw: Partial<PatternSettings> | undefined): PatternSettings {
  const d = PATTERN_DEFAULTS;
  const pick = <T,>(v: unknown, options: ReadonlyArray<T>, fallback: T): T =>
    options.includes(v as T) ? (v as T) : fallback;
  return {
    kind: pick(raw?.kind, PATTERN_KINDS, d.kind),
    sightCount: pick(raw?.sightCount, PATTERN_SIGHT_COUNTS, d.sightCount),
    streamCount: pick(raw?.streamCount, PATTERN_STREAM_COUNTS, d.streamCount),
    visible: pick(raw?.visible, PATTERN_VISIBLES, d.visible),
    includeScr: typeof raw?.includeScr === "boolean" ? raw.includeScr : d.includeScr,
    chordMax: pick(raw?.chordMax, PATTERN_CHORD_MAXES, d.chordMax),
    classic: pick(raw?.classic, CLASSIC_IDS, d.classic),
  };
}

// 1 段 = 同時に入力するレーンの組 ("SCR" / "KEY1"〜"KEY7")
export type PatternRow = string[];

// 一度に表示する段の数の上限 (お手本の欄の高さはこの段数ぶんで固定)
export const PATTERN_MAX_ROWS = 7;

// ---- 時間の決まり -----------------------------------------------------------

// 開始の入力から譜面を出すまでの待ち時間
export const REVEAL_DELAY_MS = 500;
// 結果の表示中、この時間入力が無ければ次の入力で再挑戦できる
const ARM_MS = 500;
// 同時押しとして認める、最初の入力から最後の入力までの時間。
// 実際のコントローラーでは同時に押したつもりでも 10〜30ms ずれるので、余裕を持たせる。
// スクラッチは皿が動き出してから検知するまでが鍵盤より遅いので、含む段は広くする
export const CHORD_WINDOW_MS = 50;
export const CHORD_WINDOW_SCR_MS = 90;
// スクラッチを含む段を入力した直後は、回し続けている皿の入力を次の段の誤入力にしない
const SCR_GRACE_MS = 150;

// 演出の長さ (描画側が使う)
export const PATTERN_DROP_MS = 90;   // 上の段が 1 段下りてくる時間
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

// 定番の形。数字は鍵盤の番号で、1 要素が 1 段 (配列なら同時押し)。最後まで行ったら最初に戻る
const CLASSIC_SEQS: Record<ClassicId, ReadonlyArray<number | number[]>> = {
  // 階段: 端から端まで上って下りる
  stairs: [1, 2, 3, 4, 5, 6, 7, 6, 5, 4, 3, 2],
  // 二重階段: 3 つ離れた 2 本の階段を交互に
  double: [1, 4, 2, 5, 3, 6, 4, 7, 3, 6, 2, 5],
  // X型: 両端から中央へ寄って、また開く
  cross: [1, 7, 2, 6, 3, 5, 4, 5, 3, 6, 2, 7],
  // 螺旋階段: 2 つ進んで 1 つ戻る
  spiral: [1, 3, 2, 4, 3, 5, 4, 6, 5, 7, 5, 6, 4, 5, 3, 4, 2, 3],
  // 47-56: 4+7 と 5+6 の同時押しを交互に
  c4756: [[4, 7], [5, 6]],
};

export function generatePattern(s: PatternSettings, side: "1P" | "2P", rand: () => number = Math.random): PatternRow[] {
  const rows: PatternRow[] = [];
  const push = (make: () => PatternRow) => {
    // 同じ段が続くと「次の段に進んだ」ことが見て分からないので、直前と同じ段は避ける
    let row = make();
    for (let i = 0; i < 8 && rows.length > 0 && sameRow(row, rows[rows.length - 1]); i++) row = make();
    rows.push(row);
  };

  if (s.kind === "sight") {
    const lanes = s.includeScr ? ["SCR", ...KEYS] : KEYS;
    for (let i = 0; i < s.sightCount; i++) push(() => [pickOne(lanes, rand)]);
  } else if (s.kind === "scratch") {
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
    for (let i = 0; i < s.streamCount; i++) push(() => pickOne(makers, rand)());
  } else if (s.kind === "chord") {
    for (let i = 0; i < s.streamCount; i++) {
      push(() => {
        const n = 2 + Math.floor(rand() * (s.chordMax - 1));
        const keys = pickSome(KEYS, n, rand);
        return s.includeScr && rand() < 0.3 ? ["SCR", ...keys] : keys;
      });
    }
  } else {
    const seq = CLASSIC_SEQS[s.classic];
    for (let i = 0; i < s.streamCount; i++) {
      const e = seq[i % seq.length];
      rows.push((Array.isArray(e) ? e : [e]).map(n => `KEY${n}`));
    }
  }
  return rows;
}

// 1 回に入力する段の数 / 一度に見せる段の数
export const patternTotal = (s: PatternSettings) => s.kind === "sight" ? s.sightCount : s.streamCount;
export const patternVisible = (s: PatternSettings) =>
  s.kind === "sight" ? Math.min(PATTERN_MAX_ROWS, s.sightCount) : s.visible;

// ---- 進行 -------------------------------------------------------------------

export type PatternPhase = "ready" | "countdown" | "running" | "done";

export interface PatternResult {
  // clear = ミスなしで最後まで / finish = ミスありで最後まで / failed = 途中で終了 (sight のミス)
  verdict: "clear" | "finish" | "failed";
  cleared: number;             // 入力できた段の数
  total: number;
  misses: number;
  totalMs: number;             // 譜面を出してから終わるまで
  firstMs: number | null;      // 譜面を出してから最初の段を入力するまで (認識にかかった時間)
  avgRowMs: number | null;     // 2 段目以降の、1 段あたりの時間
  avgSkewMs: number | null;    // 同時押しの段の、最初と最後の入力のずれの平均
}

export interface PatternFx { lanes: string[]; at: number }

export class PatternEngine {
  settings: PatternSettings = PATTERN_DEFAULTS;
  side: "1P" | "2P" = "1P";

  phase: PatternPhase = "ready";
  armed = true;
  rows: PatternRow[] = [];
  index = 0;                    // 次に入力する段
  misses = 0;
  result: PatternResult | null = null;

  // 描画用
  revealAt = 0;                 // 譜面を出す (出した) 時刻
  pressed = new Set<string>();  // 今の段で入力済みのレーン
  hitFx: PatternFx | null = null;   // 直前に入力できた段
  missFx: PatternFx | null = null;  // 直前に間違えたレーン (段がばらけたときは、押せていたレーン)
  failLanes: string[] = [];     // FAILED の原因になったレーン (sight)

  private rowShownAt = 0;
  private rowFirstPressAt = 0;
  private lastInputAt = -Infinity;
  private scrGraceUntil = -Infinity;
  private rowTimes: number[] = [];
  private skews: number[] = [];
  // 画面 (カード) に出す値が変わったときに呼ぶ
  onChange: () => void = () => {};

  configure(settings: PatternSettings, side: "1P" | "2P") {
    this.settings = settings;
    this.side = side;
    this.reset();
  }

  reset() {
    this.phase = "ready";
    this.armed = true;
    this.rows = [];
    this.index = 0;
    this.misses = 0;
    this.result = null;
    this.pressed.clear();
    this.hitFx = null;
    this.missFx = null;
    this.failLanes = [];
    this.onChange();
  }

  get total() { return patternTotal(this.settings); }
  get visible() { return patternVisible(this.settings); }
  // sight は 1 回でも間違えたら終わり。ほかは数えるだけで、正しく入力するまで同じ段に留まる
  private get strict() { return this.settings.kind === "sight"; }

  private start(t: number) {
    this.rows = generatePattern(this.settings, this.side);
    this.index = 0;
    this.misses = 0;
    this.result = null;
    this.pressed.clear();
    this.hitFx = null;
    this.missFx = null;
    this.failLanes = [];
    this.rowTimes = [];
    this.skews = [];
    this.phase = "countdown";
    this.revealAt = t + REVEAL_DELAY_MS;
    this.scrGraceUntil = -Infinity;
    this.onChange();
  }

  private finish(t: number, failed: boolean) {
    const rest = this.rowTimes.slice(1);
    this.result = {
      verdict: failed ? "failed" : this.misses === 0 ? "clear" : "finish",
      cleared: this.index,
      total: this.rows.length,
      misses: this.misses,
      totalMs: t - this.revealAt,
      firstMs: this.rowTimes.length > 0 ? this.rowTimes[0] : null,
      avgRowMs: rest.length > 0 ? rest.reduce((s, v) => s + v, 0) / rest.length : null,
      avgSkewMs: this.skews.length > 0 ? this.skews.reduce((s, v) => s + v, 0) / this.skews.length : null,
    };
    this.phase = "done";
    this.armed = false;
    this.onChange();
  }

  private miss(lanes: string[], t: number) {
    this.misses += 1;
    this.missFx = { lanes, at: t };
    this.pressed.clear();
    if (this.strict) {
      this.failLanes = lanes;
      this.finish(t, true);
    } else {
      this.onChange();
    }
  }

  // レーンへの入力 (鍵盤は押した瞬間、スクラッチは 1 回の入力ごと)。t は起動からの ms
  onInput(lane: string, t: number) {
    const prevInputAt = this.lastInputAt;
    this.lastInputAt = t;
    if (this.phase === "ready" || (this.phase === "done" && (this.armed || t - prevInputAt > ARM_MS))) {
      this.start(t);
      return;
    }
    if (this.phase !== "running") return;

    const row = this.rows[this.index];
    if (!row.includes(lane)) {
      // 回し続けている皿の入力は、直後だけ見逃す
      if (lane === "SCR" && t < this.scrGraceUntil) return;
      this.miss([lane], t);
      return;
    }
    if (this.pressed.has(lane)) return; // 同じ段の中の押し直しは数えない
    if (this.pressed.size === 0) this.rowFirstPressAt = t;
    this.pressed.add(lane);
    if (this.pressed.size < row.length) return;

    // この段を入力し終えた
    this.rowTimes.push(t - this.rowShownAt);
    if (row.length > 1) this.skews.push(t - this.rowFirstPressAt);
    this.hitFx = { lanes: row, at: t };
    this.pressed.clear();
    this.index += 1;
    this.rowShownAt = t;
    this.scrGraceUntil = row.includes("SCR") && !(this.rows[this.index]?.includes("SCR")) ? t + SCR_GRACE_MS : -Infinity;
    if (this.index >= this.rows.length) this.finish(t, false);
    else this.onChange();
  }

  // 毎フレーム呼ぶ。時間で進む状態 (譜面を出す、同時押しの時間切れ、再挑戦の受け付け) を進める
  tick(now: number) {
    if (this.phase === "countdown" && now >= this.revealAt) {
      this.phase = "running";
      this.rowShownAt = this.revealAt;
      this.onChange();
    } else if (this.phase === "running" && this.pressed.size > 0) {
      const row = this.rows[this.index];
      const window = row.includes("SCR") ? CHORD_WINDOW_SCR_MS : CHORD_WINDOW_MS;
      // 同時押しの残りが時間内に来なかった = ばらけた
      if (now - this.rowFirstPressAt > window) this.miss([...this.pressed], now);
    } else if (this.phase === "done" && !this.armed && now - this.lastInputAt > ARM_MS) {
      this.armed = true;
      this.onChange();
    }
  }
}
