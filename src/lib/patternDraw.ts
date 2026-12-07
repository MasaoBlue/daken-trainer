// ---- Pattern モードのお手本の欄の描画 ----------------------------------------
//
// レーンの見出しのすぐ上に、同じレーン割りで置く。一番下の段が「次に入力する段」で、
// 入力するとその段が光って消え、上の段が 1 段下りてくる。自分の入力は見出しの下に出るので、
// 目線は見出しの境目に置いたままでよい。
//
// 入力履歴をさかのぼっている間と、結果が出ている間は、その時刻に出ていたお手本を動きなしで出す。
// 間違えて終わったあとの時刻では、間違えた段を一番下に出して「正解と実際」を示す:
//   押せたレーン = ノーツ + 緑の枠 / 足りなかったレーン = ノーツ + 赤い枠 / その段に無いのに押したレーン = 赤い破線の枠

import type { LaneDef } from "../types";
import {
  PATTERN_DROP_MS, PATTERN_HIT_FX_MS, PATTERN_MISS_FX_MS,
  type PatternEngine,
} from "./pattern";

// ノーツの厚み (px)。段の間隔は設定 (PatternSettings.pitch) で選ぶ。
// 間隔が狭いときは、上下の段のノーツが重ならないよう薄くする
const NOTE_H = 8;
const noteH = (pitch: number) => Math.max(2, Math.min(NOTE_H, pitch - 1));
const BOTTOM_PAD = 6;
// お手本の欄の高さ。表示する段数 × 段の間隔で決まる (案内の文字が入る高さは下回らない)。
// 入力履歴の欄が無くならないよう、上限を設ける (超える分の段は、欄の上にはみ出して見えない)
const MIN_BAND_H = 28;
const MAX_BAND_H = 420;
export const patternBandH = (eng: PatternEngine) =>
  Math.min(MAX_BAND_H, Math.max(MIN_BAND_H, eng.visible * eng.settings.pitch + BOTTOM_PAD + 6));

// 段の下りる動きの状態 (エンジンごと)。offset は「あと何段ぶん下りるか」で、入力のたびに 1 足し、毎フレーム減らす。
// 下りきる前に次の段を入力しても、残りに足すだけなので位置が飛ばない
const dropStates = new WeakMap<PatternEngine, { done: number; offset: number; at: number }>();

const MISS_COLOR = "#f87171";  // 判定の FAILED / SLOW と同じ赤
const CLEAR_COLOR = "#4ade80"; // 判定の CLEAR! と同じ緑 (押せたレーンの枠にも使う)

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
) {
  const pitch = eng.settings.pitch;
  const H = patternBandH(eng);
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

  // 過去を表示している間と、結果が出ている間: その時刻のお手本を動きなしで出す
  if (viewT !== null || eng.phase === "done") {
    const view = eng.viewAt(viewT ?? now);
    const fail = view.fail;
    // 間違えたあとの時刻: 問題のあるレーン (足りなかった / 余分に押した) を赤くする
    if (fail) tintLanes(fail.kind === "short" ? fail.row.filter(l => !fail.pressed.includes(l)) : fail.extra, 0.3);
    for (let j = Math.min(eng.visible, view.rows.length) - 1; j >= 0; j--) {
      const yBottom = baseY - j * pitch;
      const marked = j === 0 && fail !== null;
      for (const id of view.rows[j]) {
        const r = noteRect(id, yBottom);
        if (!r) continue;
        const hit = marked && fail.pressed.includes(id);
        ctx.globalAlpha = j === 0 ? 1 : 0.6;
        ctx.fillStyle = r.color;
        ctx.fillRect(r.x, r.y, r.w, r.h);
        ctx.globalAlpha = 1;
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
    const verdict = eng.phase === "done" ? eng.result?.verdict : null;
    ctx.fillStyle = verdict === "failed" || fail ? MISS_COLOR : verdict ? CLEAR_COLOR : "#a1a1aa";
    ctx.fillRect(0, H - 2, width, 2);
    return;
  }

  // 間違えたレーン: レーン全体を赤く光らせる
  const missAge = eng.missFx ? now - eng.missFx.at : Infinity;
  if (eng.missFx && missAge < PATTERN_MISS_FX_MS) tintLanes(eng.missFx.lanes, 0.45 * (1 - missAge / PATTERN_MISS_FX_MS));

  if (eng.phase === "ready" || eng.phase === "countdown") {
    ctx.fillStyle = eng.phase === "ready" ? "#d4d4d8" : "#71717a";
    ctx.font = "bold 13px monospace";
    ctx.textAlign = "center";
    ctx.fillText(eng.phase === "ready" ? prompt : "READY", width / 2, H / 2 + 4);
    ctx.textAlign = "left";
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
      // 次に入力する段 (一番下) だけを明るく、その上は少し暗くする
      const dim = j === 0 ? 1 : 0.6;
      for (const id of row) {
        const r = noteRect(id, yBottom);
        if (!r) continue;
        ctx.globalAlpha = dim;
        ctx.fillStyle = r.color;
        ctx.fillRect(r.x, r.y, r.w, r.h);
        // 同時押しの途中: もう入力したレーンは緑の枠で示す
        if (j === 0 && eng.pressed.has(id)) {
          ctx.globalAlpha = 1;
          ctx.strokeStyle = CLEAR_COLOR; ctx.lineWidth = 2;
          ctx.strokeRect(r.x - 1, r.y - 1, r.w + 2, r.h + 2);
        }
      }
      ctx.globalAlpha = 1;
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
  ctx.fillStyle = "#a1a1aa";
  ctx.fillRect(0, H - 2, width, 2);
}
