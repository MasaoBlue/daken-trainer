// ---- Pattern モードのお手本の欄の描画 ----------------------------------------
//
// レーンの見出しのすぐ上に、同じレーン割りで置く。一番下の段が「次に入力する段」で、
// 入力するとその段が光って消え、上の段が 1 段下りてくる。自分の入力は見出しの下に出るので、
// 目線は見出しの境目に置いたままでよい。
//
// 入力履歴をさかのぼっている間と、結果が出ている間は、その時刻に出ていたお手本を動きなしで出す。
// 間違えて終わったあとの時刻では、間違えた段を一番下に出して「正解と実際」を示す:
//   押せたレーン = ノーツ + 緑の枠 / 足りなかったレーン = ノーツ + 赤い枠 / その段に無いのに押したレーン = 赤い破線の枠
//
// 入力待ちの間は、今の設定で出る譜面の見本を薄いノーツで流し続ける (実際に出る譜面とは別に作ったもの)。

import type { LaneDef } from "../types";
import {
  PATTERN_DROP_MS, PATTERN_HIT_FX_MS, PATTERN_MISS_FX_MS, makeRowSource,
  patternGoal, patternIsSets, patternSetSize,
  type PatternEngine, type PatternFail, type PatternMissKind, type PatternRow,
} from "./pattern";

// ノーツの厚み (px)。段の間隔は設定 (PatternSettings.pitch) で選ぶ。
// 間隔が狭いときは、上下の段のノーツが重ならないよう薄くする
const NOTE_H = 8;
const noteH = (pitch: number) => Math.max(2, Math.min(NOTE_H, pitch - 1));
const BOTTOM_PAD = 6;
// jari の制限時間のバーの太さ (BOTTOM_PAD の中に収める。ノーツには重ならない)
const LIMIT_BAR_H = 4;
// お手本の欄の高さ。表示する段数 × 段の間隔で決まる (案内の文字が入る高さは下回らない)。
// 入力履歴の欄が無くならないよう、上限を設ける (超える分の段は、欄の上にはみ出して見えない)
const MIN_BAND_H = 28;
const MAX_BAND_H = 420;
// jari で、欄の一番上に空けておく高さ (最後のノーツのあとに押しすぎたとき、最後のノーツの 1 つ上に印を出すため)
const STATIC_HEAD_H = 22;
const headH = (eng: PatternEngine) => eng.settings.kind === "jari" ? STATIC_HEAD_H : 0;
// 状態の帯の高さ。お手本の欄のすぐ下 (入力の位置の線と、レーンの見出しのあいだ) に出す
const STRIP_H = 24;
// 段と段の間隔 (px)。譜面を止めたまま出すときは、上の段が下りてこないので、
// すべての段が欄に収まるところまで設定の間隔を詰める
export const patternPitch = (eng: PatternEngine) => eng.staticView
  ? Math.min(eng.settings.pitch, Math.floor((MAX_BAND_H - BOTTOM_PAD - 6 - STATIC_HEAD_H) / eng.visible))
  : eng.settings.pitch;
const guideH = (eng: PatternEngine) =>
  Math.min(MAX_BAND_H, Math.max(MIN_BAND_H, eng.visible * patternPitch(eng) + BOTTOM_PAD + 6 + headH(eng)));
// お手本の欄と、その下の状態の帯を合わせた高さ (入力履歴は、この分だけ下げて描く)
export const patternBandH = (eng: PatternEngine) => guideH(eng) + STRIP_H;

// 段の下りる動きの状態 (エンジンごと)。offset は「あと何段ぶん下りるか」で、入力のたびに 1 足し、毎フレーム減らす。
// 下りきる前に次の段を入力しても、残りに足すだけなので位置が飛ばない
const dropStates = new WeakMap<PatternEngine, { done: number; offset: number; at: number }>();

// 入力待ちの間に流す見本の状態 (エンジンごと)。設定か 1P / 2P が変わったら作り直す。
// rows[0] が一番下の段で、pos は rows[0] が入力の位置から何段ぶん下へ流れたか
const previewStates = new WeakMap<PatternEngine, { key: string; next: () => PatternRow; rows: PatternRow[]; pos: number; at: number }>();
// 見本の濃さ
const PREVIEW_ALPHA = 0.3;
// 譜面を止めたまま出すときの、入力できたノーツの濃さ
const DONE_ALPHA = 0.22;
// 段を下ろす見え方で押しすぎたとき、出し直す譜面の濃さ
const REPLAY_ALPHA = 0.5;
// 見本が 1 段ぶん流れる時間。段の間隔に合わせて、流れる速さがおよそ 80px/秒になるようにする
// (間隔が狭くても広くても見やすいよう、範囲を限る)
const previewRowMs = (pitch: number) => Math.min(500, Math.max(120, pitch * 12.5));

const RUN_BAR_COLOR = "#e4e4e7";   // jari: 制限時間のバー
const START_BAR_COLOR = "#60a5fa"; // jari: 1 個目を入力するまでの猶予のバー (警告ではないので、青)
const MISS_COLOR = "#f87171";  // 判定の FAILED / SLOW と同じ赤
const CLEAR_COLOR = "#4ade80"; // 判定の CLEAR! と同じ緑 (押せたレーンの枠にも使う)

function drawGuide(
  ctx: CanvasRenderingContext2D,
  eng: PatternEngine,
  laneDefs: LaneDef[],
  width: number,
  now: number,
  // 入力履歴をさかのぼっているときの、表示している時刻。ライブ表示なら null
  viewT: number | null,
  // 譜面を出していない間に出す案内 (「入力で開始」)
  prompt: string,
  // 間違いの種類の呼び名 (間違えたレーンの横に添える)
  missText: Record<PatternMissKind, string>,
) {
  const pitch = patternPitch(eng);
  const H = guideH(eng);
  ctx.clearRect(0, 0, width, H);
  ctx.fillStyle = "#0b0b0b";
  ctx.fillRect(0, 0, width, H);

  // レーンの位置
  const laneX = new Map<string, { x: number; w: number; color: string }>();
  let xo = 0;
  for (const lane of laneDefs) {
    laneX.set(lane.id, { x: xo, w: lane.w, color: lane.noteColor });
    xo += lane.w;
    ctx.strokeStyle = "#262626"; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(xo - 0.5, 0); ctx.lineTo(xo - 0.5, H); ctx.stroke();
  }
  const noteRect = (laneId: string, yBottom: number) => {
    const l = laneX.get(laneId);
    if (!l) return null;
    const pad = Math.max(2, Math.floor(l.w * 0.06));
    const h = noteH(pitch);
    return { x: l.x + pad, y: yBottom - h, w: l.w - pad * 2, h, color: l.color, laneX: l.x, laneW: l.w };
  };
  const baseY = H - BOTTOM_PAD;

  const tintLanes = (lanes: string[], alpha: number) => {
    ctx.fillStyle = MISS_COLOR;
    ctx.globalAlpha = Math.max(0, alpha);
    for (const id of lanes) {
      const l = laneX.get(id);
      if (l) ctx.fillRect(l.x, 0, l.w, H);
    }
    ctx.globalAlpha = 1;
  };

  // 押しすぎ・順番ミス: その段に無いのに押したレーンの横に、間違いの種類を札で出す (何が起きたかを、起きた場所で読めるように)
  // avoid は、札を置きたくない側のレーン (押すはずだったノーツのレーン。そこから矢印が来る)
  const drawTag = (fail: PatternFail, row: number, avoid?: string) => {
    if (fail.kind !== "extra" && fail.kind !== "early") return;
    const r = fail.extra.length > 0 ? noteRect(fail.extra[0], baseY - row * pitch) : null;
    if (!r) return;
    ctx.font = "bold 12px monospace";
    const text = missText[fail.kind];
    const w = Math.ceil(ctx.measureText(text).width) + 12, h = 18;
    // レーンの右に置く。右に入らないとき・右から矢印が来るときは左に置く (左に入らなければ右のまま)
    const right = r.laneX + r.laneW + 3, left = r.laneX - 3 - w;
    const from = avoid ? laneX.get(avoid) : undefined;
    const preferLeft = from !== undefined && from.x > r.laneX;
    const x = (preferLeft && left >= 0) || right + w > width ? left : right;
    const y = Math.max(1, Math.min(H - LIMIT_BAR_H - 1 - h, Math.round(r.y + r.h / 2 - h / 2)));
    // ノーツに重なっても下が見えるよう、背景は付けない。文字が埋もれないよう、暗い縁取りだけ付ける
    ctx.textAlign = "center";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "rgba(11, 11, 11, 0.9)"; ctx.lineWidth = 3;
    ctx.strokeText(text, x + w / 2, y + 13);
    ctx.fillStyle = MISS_COLOR;
    ctx.fillText(text, x + w / 2, y + 13);
    ctx.textAlign = "left";
  };

  // お手本を動きなしで出す。fail があれば、一番下の段に「正解と実際」の印を付ける
  const drawMarked = (rows: PatternRow[], fail: PatternFail | null) => {
    // 間違えたあとの時刻: 問題のあるレーン (足りなかった / 余分に押した) を赤くする
    if (fail) tintLanes(fail.kind === "short" ? fail.row.filter(l => !fail.pressed.includes(l)) : fail.extra, 0.3);
    for (let j = Math.min(eng.visible, rows.length) - 1; j >= 0; j--) {
      const yBottom = baseY - j * pitch;
      const marked = j === 0 && fail !== null;
      for (const id of rows[j]) {
        const r = noteRect(id, yBottom);
        if (!r) continue;
        const hit = marked && fail.pressed.includes(id);
        ctx.fillStyle = r.color;
        ctx.fillRect(r.x, r.y, r.w, r.h);
        // 押せたレーンは緑の枠、足りなかったレーンは赤い枠で囲む (お手本のノーツは残す)。
        // 白鍵のノーツと見分けがつくよう、枠は白にしない
        if (hit || (marked && fail.kind === "short")) {
          ctx.strokeStyle = hit ? CLEAR_COLOR : MISS_COLOR; ctx.lineWidth = 2;
          ctx.strokeRect(r.x - 1, r.y - 1, r.w + 2, r.h + 2);
        }
      }
      // その段に無いのに押したレーン: 赤い破線の枠だけ (お手本にあったノーツと見分けるため、塗りつぶさない)
      if (marked) {
        ctx.strokeStyle = MISS_COLOR; ctx.lineWidth = 2;
        ctx.setLineDash([4, 3]);
        for (const id of fail.extra) {
          const r = noteRect(id, yBottom);
          if (r) ctx.strokeRect(r.x - 1, r.y - 1, r.w + 2, r.h + 2);
        }
        ctx.setLineDash([]);
      }
    }
    if (fail) drawTag(fail, 0);
  };

  // 譜面を止めたまま出す: 譜面をまるごとその場に置き、下から done 段 (入力できた段) を薄くする。
  // fail があれば、間違えた段 (fail.index) に「正解と実際」の印を付ける (印の付け方は drawMarked と同じ)
  const drawStatic = (rows: PatternRow[], done: number, fail: PatternFail | null, doneAlpha = DONE_ALPHA) => {
    for (let j = rows.length - 1; j >= 0; j--) {
      const yBottom = baseY - j * pitch;
      const marked = fail !== null && j === fail.index;
      for (const id of rows[j]) {
        const r = noteRect(id, yBottom);
        if (!r) continue;
        ctx.globalAlpha = j < done ? doneAlpha : 1;
        ctx.fillStyle = r.color;
        ctx.fillRect(r.x, r.y, r.w, r.h);
        ctx.globalAlpha = 1;
        // 間違えたときは、正しく押せていたノーツを薄い緑の枠で囲む (どこまで合っていたかが分かるように)
        // 時間切れのときは、制限時間に間に合った段までを緑で囲む。時間が切れた段は赤で囲み、それより後は囲まない
        const okRows = fail === null ? 0 : fail.kind === "late" && fail.inTime !== undefined ? Math.min(done, fail.inTime) : done;
        if (j < okRows) {
          ctx.globalAlpha = 0.85;
          ctx.strokeStyle = CLEAR_COLOR; ctx.lineWidth = 2;
          ctx.strokeRect(r.x - 1, r.y - 1, r.w + 2, r.h + 2);
          ctx.globalAlpha = 1;
        } else if (fail !== null && fail.kind === "late" && j === fail.inTime) {
          ctx.strokeStyle = MISS_COLOR; ctx.lineWidth = 2;
          ctx.strokeRect(r.x - 1, r.y - 1, r.w + 2, r.h + 2);
        }
        const hit = marked ? fail.pressed.includes(id) : fail === null && j === done && eng.pressed.has(id);
        if (hit || (marked && fail.kind === "short")) {
          ctx.strokeStyle = hit ? CLEAR_COLOR : MISS_COLOR; ctx.lineWidth = 2;
          ctx.strokeRect(r.x - 1, r.y - 1, r.w + 2, r.h + 2);
        }
      }
    }
    // その段に無いのに押したレーン: 間違えた段の高さに、赤い点線の枠だけを出す (ノーツの無かった場所なので、塗りつぶさない)。
    // 最後のノーツのあとに押しすぎたときは、間違えた段が譜面の外 (最後のノーツの 1 つ上) になる
    if (fail) {
      const y = baseY - fail.index * pitch;
      ctx.strokeStyle = MISS_COLOR; ctx.lineWidth = 2;
      ctx.setLineDash([2, 2]);
      for (const id of fail.extra) {
        const r = noteRect(id, y);
        if (r) ctx.strokeRect(r.x - 1, r.y - 1, r.w + 2, r.h + 2);
      }
      ctx.setLineDash([]);
      // 押し間違い・順番ミス: 押すはずだったノーツの中心から、押した場所の中心へ矢印を引く
      // (「ここを押すはずが、こっちを押した」と分かるように。始点には丸を置く)
      const want = fail.kind === "wrong" || fail.kind === "early" ? fail.row[0] : undefined;
      const a = want !== undefined ? noteRect(want, y) : null;
      if (a) {
        for (const id of fail.extra) {
          const b = noteRect(id, y);
          if (!b || id === want) continue;
          const x1 = Math.round(a.x + a.w / 2), x2 = Math.round(b.x + b.w / 2), cy = Math.round(a.y + a.h / 2);
          const dir = x2 > x1 ? 1 : -1;
          ctx.strokeStyle = MISS_COLOR; ctx.fillStyle = MISS_COLOR; ctx.lineWidth = 1.5;
          ctx.beginPath(); ctx.moveTo(x1, cy); ctx.lineTo(x2 - dir * 5, cy); ctx.stroke();
          ctx.beginPath(); ctx.moveTo(x2, cy); ctx.lineTo(x2 - dir * 6, cy - 3); ctx.lineTo(x2 - dir * 6, cy + 3); ctx.closePath(); ctx.fill();
          // 始点の丸。白や青のノーツの上でも見えるよう、暗い縁を付ける
          ctx.beginPath(); ctx.arc(x1, cy, 3, 0, Math.PI * 2); ctx.fill();
          ctx.strokeStyle = "rgba(11, 11, 11, 0.8)"; ctx.lineWidth = 1; ctx.stroke();
        }
      }
      drawTag(fail, fail.index, want);
    }
  };

  // 段を下ろす見え方で、間違えたときの表示。
  // jari では、押し終えた段が消えたままだと「どこまで合っていて、どこで何を間違えたか」が分からないので、
  // 間違えた瞬間だけ、譜面を止めたまま出すときと同じ見え方に切り替える
  // (押し終えた段を薄く出し直して譜面をまるごと見せ、間違えた段に印を付ける)
  const drawFail = (rows: PatternRow[], fail: PatternFail | null) => {
    if (fail && eng.settings.kind === "jari" && eng.rows.length > 0) {
      // 消えていた段を見せ直すので、入力中の「押せたノーツ」より濃く出す
      drawStatic(eng.rows, fail.index, fail, REPLAY_ALPHA);
    } else drawMarked(rows, fail);
  };

  // 過去を表示している間と、結果が出ている間: その時刻のお手本を動きなしで出す
  if (viewT !== null || eng.phase === "done") {
    let fail: PatternFail | null;
    if (eng.staticView) {
      const view = eng.staticViewAt(viewT ?? now);
      fail = view.fail;
      drawStatic(view.rows, view.done, fail);
    } else {
      const view = eng.viewAt(viewT ?? now);
      fail = view.fail;
      drawFail(view.rows, fail);
    }
    const verdict = eng.phase === "done" ? eng.result?.verdict : null;
    ctx.fillStyle = verdict === "failed" || fail ? MISS_COLOR : verdict ? CLEAR_COLOR : "#a1a1aa";
    ctx.fillRect(0, H - 2, width, 2);
    return;
  }

  // 間違えたレーン: レーン全体を赤く光らせる
  const missAge = eng.missFx ? now - eng.missFx.at : Infinity;
  if (eng.missFx && missAge < PATTERN_MISS_FX_MS) tintLanes(eng.missFx.lanes, 0.45 * (1 - missAge / PATTERN_MISS_FX_MS));

  if (eng.phase === "ready" || eng.phase === "countdown") {
    const label = eng.phase === "ready" ? prompt : "READY";
    ctx.font = "bold 13px monospace";
    if (eng.phase === "ready") {
      // 入力待ち: 今の設定で出る譜面の見本を、薄いノーツで上から下へ流し続ける
      const key = JSON.stringify(eng.settings) + eng.side;
      let pv = previewStates.get(eng);
      if (!pv || pv.key !== key) {
        pv = { key, next: makeRowSource(eng.settings, eng.side), rows: [], pos: 0, at: now };
        previewStates.set(eng, pv);
      }
      pv.pos += Math.max(0, Math.min(100, now - pv.at)) / previewRowMs(pitch);
      pv.at = now;
      // 入力の位置より下へ流れきった段は捨てる
      while (pv.pos >= 1) { pv.rows.shift(); pv.pos -= 1; }
      const need = Math.ceil(H / pitch) + 2;
      while (pv.rows.length < need) pv.rows.push(pv.next());
      ctx.save();
      ctx.beginPath(); ctx.rect(0, 0, width, H - 2); ctx.clip();
      ctx.globalAlpha = PREVIEW_ALPHA;
      for (let j = 0; j < pv.rows.length; j++) {
        const yBottom = Math.round(baseY - (j - pv.pos) * pitch);
        for (const id of pv.rows[j]) {
          const r = noteRect(id, yBottom);
          if (!r) continue;
          ctx.fillStyle = r.color;
          ctx.fillRect(r.x, r.y, r.w, r.h);
        }
      }
      ctx.restore();
      // 案内の文字が見本に埋もれないよう、文字の後ろを暗くする
      const tw = ctx.measureText(label).width;
      ctx.fillStyle = "rgba(11, 11, 11, 0.8)";
      ctx.fillRect(Math.round(width / 2 - tw / 2) - 8, Math.round(H / 2) - 10, Math.ceil(tw) + 16, 20);
    }
    ctx.fillStyle = eng.phase === "ready" ? "#d4d4d8" : "#71717a";
    ctx.textAlign = "center";
    ctx.fillText(label, width / 2, H / 2 + 4);
    ctx.textAlign = "left";
  } else if (eng.retryView) {
    // jari で間違えた直後: 間違えた瞬間のお手本を、間違えた段を一番下にして出す (印の付け方は、間違えて終わったときと同じ)。
    // 欄を赤くする (「MISS」と間違いの種類は、下の帯に出す)。
    // 設定の時間だけ間をあけて、同じ譜面を出し直す
    ctx.fillStyle = MISS_COLOR;
    ctx.globalAlpha = 0.14;
    ctx.fillRect(0, 0, width, H);
    ctx.globalAlpha = 1;
    if (eng.staticView) drawStatic(eng.retryView.rows, eng.retryView.fail.index, eng.retryView.fail);
    else drawFail(eng.retryView.rows, eng.retryView.fail);
  } else if (eng.staticView) {
    // 譜面を止めたまま出す: 段は動かさず、入力できたノーツをその場で薄くする
    drawStatic(eng.rows, eng.index, null);
    // 入力できた段: ノーツのあった位置から光が広がって消える
    const hitAge = eng.hitFx ? now - eng.hitFx.at : Infinity;
    if (eng.hitFx && hitAge < PATTERN_HIT_FX_MS) {
      const p = hitAge / PATTERN_HIT_FX_MS;
      for (const id of eng.hitFx.lanes) {
        const r = noteRect(id, baseY - (eng.hitFx.i ?? 0) * pitch);
        if (!r) continue;
        const grow = 14 * p;
        ctx.globalAlpha = 0.9 * (1 - p);
        ctx.fillStyle = "#fff";
        ctx.fillRect(r.laneX + 1, r.y - grow, r.laneW - 2, r.h + grow * 2);
      }
      ctx.globalAlpha = 1;
    }
  } else {
    // 上の段が下りてくる動き: 入力し終えた段の数だけ上から始めて、減速しながら元の位置まで下ろす。
    // 残りを一定の割合で減らしていく (動き出しが速く、止まる手前でゆっくりになる)
    const hitAge = eng.hitFx ? now - eng.hitFx.at : Infinity;
    let st = dropStates.get(eng);
    if (!st || eng.rowsDone < st.done) { st = { done: eng.rowsDone, offset: 0, at: now }; dropStates.set(eng, st); }
    st.offset += eng.rowsDone - st.done;
    st.done = eng.rowsDone;
    // PATTERN_DROP_MS で残りが 5% になる速さ
    st.offset *= Math.exp(-Math.max(0, Math.min(50, now - st.at)) * 3 / PATTERN_DROP_MS);
    if (st.offset < 0.02) st.offset = 0;
    st.at = now;
    const drop = st.offset * pitch;
    const visible = eng.visible;
    for (let j = Math.min(visible, eng.rows.length - eng.index) - 1; j >= 0; j--) {
      const row = eng.rows[eng.index + j];
      // 位置は整数にそろえる (小数のままだと、ノーツの縁がにじんでちらつく)
      const yBottom = Math.round(baseY - j * pitch - drop);
      // 表示している段は、どれも通常の色で出す (次に入力する段だけを明るくはしない)
      for (const id of row) {
        const r = noteRect(id, yBottom);
        if (!r) continue;
        ctx.fillStyle = r.color;
        ctx.fillRect(r.x, r.y, r.w, r.h);
        // 同時押しの途中: もう入力したレーンは緑の枠で示す
        if (j === 0 && eng.pressed.has(id)) {
          ctx.strokeStyle = CLEAR_COLOR; ctx.lineWidth = 2;
          ctx.strokeRect(r.x - 1, r.y - 1, r.w + 2, r.h + 2);
        }
      }
    }

    // 入力できた段: ノーツのあった位置から光が広がって消える
    if (eng.hitFx && hitAge < PATTERN_HIT_FX_MS) {
      const p = hitAge / PATTERN_HIT_FX_MS;
      for (const id of eng.hitFx.lanes) {
        const r = noteRect(id, baseY);
        if (!r) continue;
        const grow = 14 * p;
        ctx.globalAlpha = 0.9 * (1 - p);
        ctx.fillStyle = "#fff";
        ctx.fillRect(r.laneX + 1, r.y - grow, r.laneW - 2, r.h + grow * 2);
      }
      ctx.globalAlpha = 1;
    }
  }

  // 一番下の線 (ここが入力の位置)
  const bar = eng.limitBar(now);
  if (bar === null) {
    ctx.fillStyle = "#a1a1aa";
    ctx.fillRect(0, H - 2, width, 2);
  } else {
    // jari の制限時間: 線を太くして残り時間のバーにする (右から左へ減っていく)。
    // 1 個目を入力するまでの猶予は青、制限時間 (1 個目から最後まで) は明るい灰色で、同じ位置に出す
    // 猶予が減っている間は、後ろに制限時間のバーをまるごと出しておく (猶予が切れたとき、いきなり現れないように)
    ctx.fillStyle = bar.behind ? RUN_BAR_COLOR : "#3f3f46";
    ctx.fillRect(0, H - LIMIT_BAR_H, width, LIMIT_BAR_H);
    ctx.fillStyle = bar.kind === "start" ? START_BAR_COLOR : RUN_BAR_COLOR;
    ctx.fillRect(0, H - LIMIT_BAR_H, Math.round(width * bar.left), LIMIT_BAR_H);
  }
}

// ---- 状態の帯 ----------------------------------------------------------------
//
// お手本の欄のすぐ下に 1 行で出す: 左 = 進み具合 (背景に、左から伸びるバー) / 中央 = 判定と間違いの種類 / 右 = ミスの数 (続行のときだけ)。
// お手本を見ていても入力履歴を見ていても目に入るよう、入力の位置のすぐ下に置く。高さは変えない
function drawStrip(
  ctx: CanvasRenderingContext2D,
  eng: PatternEngine,
  width: number,
  y0: number,
  missText: Record<PatternMissKind, string>,
  missLabel: string,
) {
  const s = eng.settings;
  ctx.fillStyle = "#18181b";
  ctx.fillRect(0, y0, width, STRIP_H);

  // 進み具合。1 回分だけやるときは、回数 (0 か 1) ではなくノーツの数で見せる (左カラムの表示と同じ)
  const goal = patternGoal(s);
  const singleSet = patternIsSets(s) && goal === 1;
  const total = singleSet ? patternSetSize(s) : goal;
  const shown = eng.phase === "ready" ? 0 : singleSet ? eng.index : eng.count;
  // 背景のバー (無限は終わりが無いので出さない)。無彩色にする
  if (total > 0 && shown > 0) {
    ctx.fillStyle = "#3f3f46";
    ctx.fillRect(0, y0, Math.round(width * Math.min(1, shown / total)), STRIP_H);
  }
  ctx.fillStyle = "#27272a";
  ctx.fillRect(0, y0 + STRIP_H - 1, width, 1);

  const ty = y0 + 17;
  ctx.textAlign = "left";
  ctx.font = "bold 14px monospace";
  const started = eng.phase !== "ready" || eng.result !== null;
  const countText = started ? String(shown) : "—";
  ctx.fillStyle = started ? "#fafafa" : "#71717a";
  ctx.fillText(countText, 8, ty);
  const cw = ctx.measureText(countText).width;
  ctx.font = "12px monospace";
  ctx.fillStyle = "#a1a1aa";
  ctx.fillText(` / ${total > 0 ? total : "∞"}`, 8 + cw, ty);

  // 判定と、間違いの種類 (押し間違いは印で分かるので、種類は添えない。遅れて押し切ったときは、遅れた時間も添える)
  const detail = (f: PatternFail) => f.kind === "wrong" ? ""
    : "  " + missText[f.kind] + (f.overMs !== undefined ? ` +${Math.round(f.overMs)}ms` : "");
  let text = "", color = MISS_COLOR;
  if (eng.phase === "done" && eng.result) {
    const v = eng.result.verdict;
    text = (v === "clear" ? "CLEAR!" : v === "finish" ? "FINISH!" : "FAILED") + (eng.fail ? detail(eng.fail) : "");
    if (v !== "failed") color = CLEAR_COLOR;
  } else if (eng.retryView) {
    text = "MISS" + detail(eng.retryView.fail);
  }
  if (text) {
    ctx.font = "bold 13px monospace";
    ctx.fillStyle = color;
    ctx.textAlign = "center";
    ctx.fillText(text, width / 2, ty);
  }

  // ミスの数 (間違えても続ける設定で、進行中のときだけ)
  if (eng.phase === "running" && !s.missEnds) {
    ctx.font = "12px monospace";
    ctx.fillStyle = eng.misses > 0 ? MISS_COLOR : "#a1a1aa";
    ctx.textAlign = "right";
    ctx.fillText(`${missLabel} ${eng.misses}`, width - 8, ty);
  }
  ctx.textAlign = "left";
}

// お手本の欄と、その下の状態の帯を描く
export function drawPatternGuide(
  ctx: CanvasRenderingContext2D,
  eng: PatternEngine,
  laneDefs: LaneDef[],
  width: number,
  now: number,
  // 入力履歴をさかのぼっているときの、表示している時刻。ライブ表示なら null
  viewT: number | null,
  // 譜面を出していない間に出す案内 (「入力で開始」)
  prompt: string,
  // 間違いの種類の呼び名
  missText: Record<PatternMissKind, string>,
  // 「ミス」の呼び名 (帯の右に、数と並べて出す)
  missLabel: string,
) {
  drawGuide(ctx, eng, laneDefs, width, now, viewT, prompt, missText);
  drawStrip(ctx, eng, width, guideH(eng), missText, missLabel);
}
