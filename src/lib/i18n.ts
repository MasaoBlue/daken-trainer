// ---- 表示文言 ---------------------------------------------------------------
//
// 表記ルール:
// - モード名 (Free / Challenge / Constant) と判定の演出 (CLEAR! / FAILED / FINISH! /
//   FAST / SLOW / EASY / NORMAL / HARD) は固有名詞扱いで常に英語。辞書には入れない。
// - それ以外の説明ラベルは言語設定に従い、すべてこの辞書を通す。

export type Lang = "ja" | "en";

const ja = {
  playFromHere: "ここから再生",
  backToLive: "ライブに戻る",
  keyConfig: "キー設定",
  // このアプリについて (About) のダイアログ
  about: "このアプリについて",
  aboutDesc: "beatmania IIDXのスクラッチや鍵盤の練習をするための非公式ツールです。",
  // 設定ファイルのあるフォルダーを開くボタン
  openConfigDir: "設定フォルダーを開く",
  // 入力チェック (About から開く)。届いている入力を、判定を通さずそのまま表示する
  inputCheck: "入力チェック",
  inputCheckDesc: "キー設定がうまくいかない場合は、この画面で操作した結果を報告してください。",
  inputCheckKeyboard: "キーボード",
  inputCheckEmpty: "コントローラーが見つかりません。",
  inputCheckWaiting: "操作すると、ここに入力が表示されます。",
  inputCheckUnnamed: "名前の分からない機器",
  inputCheckButtons: "ボタン",
  inputCheckHat: "十字キー",
  inputCheckAxes: "軸",
  inputCheckValue: "値",
  inputCheckRange: "範囲 {min}〜{max} ({bits}bit)",
  inputCheckReset: "回数をリセット",
  // 新しいバージョンのお知らせ (起動時)。{latest} {current} は v 付きのバージョン
  updateTitle: "新しいバージョンがあります",
  updateDesc: "{latest} が公開されています。\n現在のバージョン: {current}",
  updateOpen: "リリースページを開く",

  modeFree: "自由入力",
  modeChallenge: "時間内に何回入力できるか",
  modeConstant: "一定の間隔をキープ",
  modeSustain: "一定以上の速度をキープ",
  modePattern: "譜面どおりに入力",
  freeDesc: "入力情報を表示します",
  freeTarget: "基準線",
  // 動画と見比べる (Free): YouTube の動画を再生しながら入力し、あとで同じ時間で再生して見比べる
  videoCompare: "動画と見比べる",
  videoTitle: "動画",
  videoUrl: "YouTube の URL を入力",
  videoError: "この動画は再生できません (埋め込みが許可されていない可能性があります)",
  videoStart: "開始",
  videoEnd: "終了",
  videoSetNow: "現在位置",
  videoOffset: "ずれ補正",
  videoPlay: "再生して入力",
  videoReview: "見比べる",
  videoRecording: "再生中… 動画に合わせて入力してください",
  videoReviewing: "動画と入力を同じ時間で再生しています",
  videoHint: "開始と終了を決めて「再生して入力」",
  freeRefDesc: "BPM{bpm} の {div}分\n= [{ms}ms]",
  none: "なし",

  promptStart: "入力で開始",
  promptRetry: "入力で再挑戦",
  promptKeep: "手を止めると次へ",
  reset: "リセット",

  time: "制限時間",
  scratches: "回数",
  presses: "回数",
  perSec: "{v} 回/秒",
  avg: "平均 {ms}ms",
  // {key} は連打した鍵盤の番号 (1〜7)
  tweetKey: "{dur}で{key}鍵盤を{n}回連打したよ！",
  tweetScr: "{dur}で{n}回スクラッチを回したよ！",
  // Constant / Sustain の共有文。{act} には tweetActScr / tweetActKey (何を何回したか) が入る。
  // {key} は連打した鍵盤の番号 (1〜7)
  tweetActScr: "{n}回スクラッチを回したよ！",
  tweetActKey: "{key}鍵盤を{n}回連打したよ！",
  // {tol} は許容誤差 (±20% / ±10ms)
  tweetConstant: "BPM{bpm}の{div}分({ms}ms)の誤差{tol}以内で{act}",
  tweetSustainNote: "BPM{bpm}の{div}分({ms}ms)以内の間隔で{act}",
  tweetSustainMs: "{ms}ms以内の間隔で{act}",

  note: "刻み(n分)",
  count: "回数",
  countUnit: "回",
  countEndless: "無制限",
  level: "許容誤差",
  // [ ] で囲んだ部分は判定に効く数値で、画面では強調して出す (splitEmphasis を参照)
  // \n は改行位置 (「=」の手前で必ず折る)
  goalPrefix: "BPM{bpm} の {div}分\n= [{ms}ms] を",
  goalTolerance: "誤差 [{tol}] 以内で",
  goalCount: "{n}回 入力する",
  goalEndless: "何回続けられるか",
  avgDev: "平均ズレ",
  maxDev: "最大ズレ",
  nth: "{n}回目",
  stoppedAt: "{n}回で停止",

  // Pattern モード (お手本の譜面を順に入力する)
  patKind: "種類",
  patKindSight: "認識",
  patKindScratch: "皿絡み",
  patKindChord: "同時押し",
  patKindClassic: "定番の形",
  patNotes: "ノーツ数",
  patRows: "段数",
  patVisible: "表示段数",
  patPitch: "間隔",
  patChordGap: "同時猶予",
  patNoLimit: "無制限",
  patChordRange: "同時数",
  patChordRepeat: "同レーン連続",
  patChordRepeatHint: "前の段と同じレーンが続く段を出します",
  patScr: "スクラッチを含む",
  patShape: "形",
  patStairs: "階段",
  patDouble: "二重階段",
  patCross: "X型",
  patSpiral: "螺旋階段",
  patWhite: "単色階段(白)",
  patBlack: "単色階段(黒)",
  patAdjacent: "隣接同時",
  pat4756: "47-56",
  patSets: "回数",
  patDir: "向き",
  patDirUp: "上り",
  patDirDown: "下り",
  patDirMixed: "連続",
  patAdjCount: "同時数",
  // 入力する量 (目的の文に入れる)
  patAmountRows: "{n}段",
  patAmountSets: "{n}回",
  patAmountInf: "ミスするまで",
  patAmountForever: "やめるまで",
  patOnMiss: "ミス時",
  patMissEnd: "終了",
  patMissGoOn: "続行",
  patGoalSight: "出てきた [{n}個] の\nノーツを下から順に\n入力する",
  patGoalSightSets: "[{n}個] のノーツを\n下から順に入力し\n[{amount}] 繰り返す",
  patGoalSightInf: "出てくるノーツを\n下から順に\n[{amount}] 入力する",
  patGoalScratch: "皿と {keys} 鍵の\n組み合わせを\n[{amount}] 入力する",
  patGoalChord: "同時押しを\n[{amount}] 入力する",
  patGoalClassic: "{name} を\n[{amount}] 入力する",
  patMiss: "ミス",
  // 間違いの種類
  patMissExtra: "多い",
  patMissShort: "足りない",
  patMissWrong: "誤入力",
  patPerRow: "1段あたり",
  patFirst: "押し始めまで",
  patTotal: "合計",
  patSkew: "同時のズレ",

  sustainLimit: "最低速度",
  sustainGoalMs: "間隔 [{ms}ms] 以内で",
  sustainGoalNote: "BPM{bpm} の {div}分\n= [{ms}ms] 以内で",

  settings: "設定",
  greenNum: "緑数字",
  grid: "グリッド",
  gridTime: "時間",
  gridScr: "スクラッチ基点",
  gridSub: "補助線",
  clap: "クラップ音",
  // 今のモードの目標の間隔でクラップ音を鳴らす (入力が始まったら止まる)
  guideClap: "ガイド音",
  metronome: "メトロノーム",
  volume: "音量",
  maxGap: "最大間隔",
  noteOpt: "{d}分",
  noteApprox: "{d}分相当",

  input: "入力",
  infoCount: "連続回数",
  infoInterval: "間隔",
  infoAvg: "平均間隔",
  scrPushAvg: "押し 平均",
  scrPullAvg: "引き 平均",
  // 鍵盤の間隔の内訳。ON = 押し始めから離すまで (押し続けている時間) /
  // OFF = 離してから次の押し始めまで。「押し / 離し」だと動作の瞬間に読めるので、状態で書く
  keyHoldAvg: "ON 平均",
  keyGapAvg: "OFF 平均",
  scaleMs: "間隔(ms)",
  scaleNote: "刻み(n分)",
  chartStart: "開始",
  axisMax: "上限 {ms}ms",
  // 縦軸の上限を入力に合わせて決める選択肢
  axisMaxAuto: "上限 自動",
  axisMaxLabel: "縦軸の上限",
  // グラフのレーンの選択肢 (最後に入力したレーンを追う)
  auto: "自動",
  // グラフのレーンの選択肢 (全部のレーンの入力を 1 本のグラフで見る。トリルなど)
  allLanes: "全レーン",
  // 全レーンのとき: 同時押しの、最初の入力から最後の入力までのずれ
  skewAvg: "同時ズレ 平均",
  skewMax: "同時ズレ 最大",
  // 縦軸を目標や上限の線のまわりに拡大する選択肢 (Constant / Sustain)
  axisFocus: "フォーカス",
  // グラフの線の種類 (1 回ごとの点をつなぐ / 直近 5 回の移動平均)
  lineRaw: "実測値",
  lineTrend: "移動平均",
  overflowScroll: "スクロール",
  overflowFit: "全体表示",

  bindHint: "左クリック: 割り当て  右クリック: 割り当て解除",
  bindHelp: "左クリック: 入力待ち  |  右クリック: 割り当て解除",
  bindPrompt: "割り当てたいボタンを入力してください",
  bindWaiting: "入力待ち",
  unbound: "未設定",
  scrPush: "押し",
  scrPull: "引き",
  // 一括設定 (キー設定)。押してからコントローラーを操作すると、その機器のボタン 1〜7 と X 軸をまとめて割り当てる
  // スクラッチの左右の入れ替えと、鍵盤の順番入力 (キー設定)
  startButton: "スタート",
  scrSwap: "左右入れ替え",
  seqBind: "1〜7 を順番に設定",
  seqPrompt: "{n} 鍵のボタンを入力してください",
  bulkBind: "一括設定",
  bulkHint: "コントローラーのボタン 1〜7 と X 軸をまとめて割り当てます",
  bulkPrompt: "一括設定：使うコントローラーのボタンを押すか、スクラッチを回してください",
  bulkNote: "※ 正しく設定されない場合は個別に設定を行ってください。",
  clearAll: "すべて割り当て解除",
  clearAllConfirm: "すべての割り当てを解除しますか?",
  clearAllYes: "解除する",
  cancel: "キャンセル",
  close: "閉じる",
};

export type TextKey = keyof typeof ja;

const en: Record<TextKey, string> = {
  playFromHere: "Play from here",
  backToLive: "Back to live",
  keyConfig: "Key Config",
  about: "About",
  aboutDesc: "An unofficial tool for practicing beatmania IIDX scratching and key presses.",
  openConfigDir: "Open config folder",
  inputCheck: "Input check",
  inputCheckDesc: "If key bindings do not work well, operate your controller on this screen and report the result.",
  inputCheckKeyboard: "Keyboard",
  inputCheckEmpty: "No controller found.",
  inputCheckWaiting: "Operate it to show its input here.",
  inputCheckUnnamed: "Unnamed device",
  inputCheckButtons: "Buttons",
  inputCheckHat: "D-pad",
  inputCheckAxes: "Axes",
  inputCheckValue: "Value",
  inputCheckRange: "Range {min} to {max} ({bits}-bit)",
  inputCheckReset: "Reset counts",
  updateTitle: "Update available",
  updateDesc: "{latest} is available.\nCurrent version: {current}",
  updateOpen: "Open release page",

  // 英語の説明も 1 行 (約 20 文字) に収める。折り返すと左カラムの縦幅が足りなくなる
  modeFree: "Free input",
  modeChallenge: "Timed input count",
  modeConstant: "Keep a steady pace",
  modeSustain: "Keep up the speed",
  modePattern: "Play the shown notes",
  freeDesc: "Shows your input info",
  freeTarget: "Reference line",
  videoCompare: "Compare with video",
  videoTitle: "Video",
  videoUrl: "Enter a YouTube URL",
  videoError: "This video can't be played (embedding may be disabled)",
  videoStart: "Start",
  videoEnd: "End",
  videoSetNow: "Now",
  videoOffset: "Offset",
  videoPlay: "Play & input",
  videoReview: "Review",
  videoRecording: "Playing… play along with the video",
  videoReviewing: "Replaying the video and your input together",
  videoHint: "Set start and end, then Play & input",
  freeRefDesc: "1/{div} at BPM{bpm}\n= [{ms}ms]",
  none: "None",

  promptStart: "Input to start",
  promptRetry: "Input to retry",
  promptKeep: "Stop to go again",
  reset: "Reset",

  time: "Time",
  scratches: "Scratches",
  presses: "Presses",
  perSec: "{v} / sec",
  avg: "Avg {ms}ms",
  tweetKey: "{n} presses on key {key} in {dur}!",
  tweetScr: "{n} scratches in {dur}!",
  tweetActScr: "{n} scratches",
  tweetActKey: "{n} presses on key {key}",
  tweetConstant: "{act} at 1/{div} of BPM{bpm} ({ms}ms), all within {tol}!",
  tweetSustainNote: "{act}, every interval within 1/{div} of BPM{bpm} ({ms}ms)!",
  tweetSustainMs: "{act}, every interval within {ms}ms!",

  note: "Note value",
  count: "Count",
  // 英語は "No limit" と並べると幅が足りないので、単位は出さない (ラベルの "Count" で意味は通る)
  countUnit: "",
  countEndless: "No limit",
  level: "Tolerance",
  goalPrefix: "Hold 1/{div} at BPM{bpm}\n= [{ms}ms]",
  goalTolerance: "within [{tol}]",
  goalCount: "for {n} inputs",
  goalEndless: "as long as you can",
  avgDev: "Avg off",
  maxDev: "Max off",
  nth: "#{n}",
  stoppedAt: "Stopped at {n}",

  patKind: "Type",
  patKindSight: "Sight",
  patKindScratch: "Scratch mix",
  patKindChord: "Chords",
  patKindClassic: "Classic",
  patNotes: "Notes",
  patRows: "Rows",
  patVisible: "Visible",
  patPitch: "Spacing",
  patChordGap: "Chord gap",
  patNoLimit: "No limit",
  patChordRange: "Chord size",
  patChordRepeat: "Repeats",
  patChordRepeatHint: "Allow the same lane in consecutive rows",
  patScr: "Include scratch",
  patShape: "Shape",
  patStairs: "Stairs",
  patDouble: "Double stairs",
  patCross: "X shape",
  patSpiral: "Spiral",
  patWhite: "White stairs",
  patBlack: "Black stairs",
  patAdjacent: "Adjacent",
  pat4756: "47-56",
  patSets: "Sets",
  patDir: "Direction",
  patDirUp: "Up",
  patDirDown: "Down",
  patDirMixed: "Mixed",
  patAdjCount: "Chord size",
  patAmountRows: "{n} rows",
  patAmountSets: "{n} sets",
  patAmountInf: "until a miss",
  patAmountForever: "until you stop",
  patOnMiss: "On miss",
  patMissEnd: "End",
  patMissGoOn: "Go on",
  patGoalSight: "Hit the [{n}] notes\nfrom the bottom up",
  patGoalSightSets: "Hit [{n}] notes\nfrom the bottom up,\n[{amount}]",
  patGoalSightInf: "Hit the notes\nfrom the bottom up,\n[{amount}]",
  patGoalScratch: "Scratch + keys {keys},\n[{amount}]",
  patGoalChord: "Chords,\n[{amount}]",
  patGoalClassic: "{name},\n[{amount}]",
  patMiss: "Misses",
  patMissExtra: "Extra",
  patMissShort: "Missing",
  patMissWrong: "Wrong",
  patPerRow: "Per row",
  patFirst: "First hit",
  patTotal: "Total",
  patSkew: "Chord skew",

  sustainLimit: "Minimum speed",
  sustainGoalMs: "Stay within [{ms}ms]",
  sustainGoalNote: "Stay within 1/{div} at BPM{bpm}\n= [{ms}ms]",

  settings: "Settings",
  greenNum: "Green No.",
  grid: "Grid",
  gridTime: "Time",
  gridScr: "From scratch",
  gridSub: "Subdivision",
  clap: "Clap sound",
  guideClap: "Guide clap",
  metronome: "Metronome",
  volume: "Volume",
  maxGap: "Max gap",
  noteOpt: "1/{d}",
  noteApprox: "≈ 1/{d}",

  input: "Input",
  infoCount: "Streak",
  infoInterval: "Interval",
  infoAvg: "Average",
  scrPushAvg: "Push avg",
  scrPullAvg: "Pull avg",
  keyHoldAvg: "ON avg",
  keyGapAvg: "OFF avg",
  scaleMs: "Interval (ms)",
  scaleNote: "Note value (1/n)",
  chartStart: "Start",
  axisMax: "Max {ms}ms",
  axisMaxAuto: "Max auto",
  axisMaxLabel: "Vertical axis maximum",
  auto: "Auto",
  allLanes: "All lanes",
  skewAvg: "Skew avg",
  skewMax: "Skew max",
  axisFocus: "Focus",
  lineRaw: "Raw",
  lineTrend: "Moving avg",
  overflowScroll: "Scroll",
  overflowFit: "Fit all",

  bindHint: "Left click: assign  Right click: unbind",
  bindHelp: "Left click: wait for input  |  Right click: unbind",
  bindPrompt: "Press the button to assign",
  bindWaiting: "Waiting",
  unbound: "Not set",
  scrPush: "Push",
  scrPull: "Pull",
  startButton: "Start",
  scrSwap: "Swap left and right",
  seqBind: "Set 1 to 7 in order",
  seqPrompt: "Press the button for key {n}",
  bulkBind: "Quick setup",
  bulkHint: "Assigns the controller's buttons 1 to 7 and the X axis in one step",
  bulkPrompt: "Quick setup: press a button or turn the scratch on the controller to use",
  bulkNote: "* If it is not set correctly, set each one individually.",
  clearAll: "Unbind all",
  clearAllConfirm: "Unbind everything?",
  clearAllYes: "Unbind",
  cancel: "Cancel",
  close: "Close",
};

const DICT: Record<Lang, Record<TextKey, string>> = { ja, en };

export type TFn = (key: TextKey, vars?: Record<string, string | number>) => string;

export function makeT(lang: Lang): TFn {
  const dict = DICT[lang];
  return (key, vars) =>
    vars ? dict[key].replace(/\{(\w+)\}/g, (_, name: string) => String(vars[name] ?? "")) : dict[key];
}

// 文言中の [ ] で囲んだ部分を「強調する部分」として切り分ける。
// 例: "誤差[±20%]以内で" → [{ text: "誤差", strong: false }, { text: "±20%", strong: true }, { text: "以内で", strong: false }]
export function splitEmphasis(text: string): { text: string; strong: boolean }[] {
  return text.split(/\[([^\]]*)\]/)
    .map((part, i) => ({ text: part, strong: i % 2 === 1 }))
    .filter(p => p.text !== "");
}

// 設定ファイルに言語が無いときの初期値 (OS / WebView のロケールから決める)
export function detectLang(): Lang {
  return navigator.language.toLowerCase().startsWith("ja") ? "ja" : "en";
}

// ズレ量の符号付き表示。小数第 1 位まで (例: +3.2ms / −12.0ms / ±0.0ms)
export function signedMs(v: number): string {
  const r = Math.round(v * 10) / 10;
  return `${r > 0 ? "+" : r < 0 ? "−" : "±"}${Math.abs(r).toFixed(1)}ms`;
}
