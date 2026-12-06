// ---- Pattern モードのお手本の欄の描画 ----------------------------------------
//
// レーンの見出しのすぐ上に、同じレーン割りで置く。一番下の段が「次に入力する段」で、
// 入力するとその段が光って消え、上の段が 1 段下りてくる。自分の入力は見出しの下に出るので、
// 目線は見出しの境目に置いたままでよい。

import type { LaneDef } from "../types";
import {
  PATTERN_MAX_ROWS, PATTERN_DROP_MS, PATTERN_HIT_FX_MS, PATTERN_MISS_FX_MS,
  type PatternEngine,
} from "./pattern";

// ノーツの厚み (px)。段の間隔は設定 (PatternSettings.pitch) で選ぶ
const NOTE_H = 8;
const BOTTOM_PAD = 6;
// お手本の欄の高さ。段の間隔で決まり、表示する段数には関係しない (最大の段数ぶん)
export const patternBandH = (pitch: number) => PATTERN_MAX_ROWS * pitch + BOTTOM_PAD + 6;

const MISS_COLOR = "#f87171";  // 判定の FAILED / SLOW と同じ赤
const CLEAR_COLOR = "#4ade80"; // 判定の CLEAR! と同じ緑

export function drawPatternGuide(
  ctx: CanvasRenderingContext2D,
  eng: PatternEngine,
  laneDefs: LaneDef[],
  width: number,
  now: number,
  // 譜面を出していない間に出す案内 (「入力で開始」)
  prompt: string,
) {
  const pitch = eng.settings.pitch;
  const H = patternBandH(pitch);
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
    return { x: l.x + pad, y: yBottom - NOTE_H, w: l.w - pad * 2, h: NOTE_H, color: l.color, laneX: l.x, laneW: l.w };
  };
  const baseY = H - BOTTOM_PAD;

  // 間違えたレーン: レーン全体を赤く光らせる
  const missAge = eng.missFx ? now - eng.missFx.at : Infinity;
  // 間違えて終わったとき (sight と無限) は、結果が出ている間も原因のレーンを赤いままにする
  const failed = eng.phase === "done" && eng.failLanes.length > 0;
  if (eng.missFx && (missAge < PATTERN_MISS_FX_MS || failed)) {
    const a = failed ? 0.3 : 0.45 * (1 - missAge / PATTERN_MISS_FX_MS);
    ctx.fillStyle = MISS_COLOR;
    ctx.globalAlpha = Math.max(0, a);
    for (const id of eng.missFx.lanes) {
      const l = laneX.get(id);
      if (l) ctx.fillRect(l.x, 0, l.w, H);
    }
    ctx.globalAlpha = 1;
  }

  if (eng.phase === "ready" || eng.phase === "countdown") {
    ctx.fillStyle = eng.phase === "ready" ? "#d4d4d8" : "#71717a";
    ctx.font = "bold 13px monospace";
    ctx.textAlign = "center";
    ctx.fillText(eng.phase === "ready" ? prompt : "READY", width / 2, H / 2 + 4);
    ctx.textAlign = "left";
  } else {
    // 上の段が下りてくる動き: 段が消えた直後は 1 段ぶん上から始めて、元の位置まで下ろす
    const hitAge = eng.hitFx ? now - eng.hitFx.at : Infinity;
    const drop = hitAge < PATTERN_DROP_MS ? pitch * (1 - hitAge / PATTERN_DROP_MS) : 0;
    const visible = eng.visible;
    for (let j = Math.min(visible, eng.rows.length - eng.index) - 1; j >= 0; j--) {
      const row = eng.rows[eng.index + j];
      const yBottom = baseY - j * pitch - drop;
      // 次に入力する段 (一番下) だけを明るく、その上は少し暗くする
      const dim = eng.phase === "done" ? 0.45 : j === 0 ? 1 : 0.6;
      for (const id of row) {
        const r = noteRect(id, yBottom);
        if (!r) continue;
        ctx.globalAlpha = dim;
        ctx.fillStyle = r.color;
        ctx.fillRect(r.x, r.y, r.w, r.h);
        // 同時押しの途中: もう入力したレーンは白い枠で示す
        if (j === 0 && eng.pressed.has(id)) {
          ctx.globalAlpha = 1;
          ctx.strokeStyle = "#fff"; ctx.lineWidth = 2;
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

  // 一番下の線 (ここが入力の位置)。結果が出ている間は判定の色にする
  const verdict = eng.phase === "done" ? eng.result?.verdict : null;
  ctx.fillStyle = verdict === "failed" ? MISS_COLOR : verdict ? CLEAR_COLOR : "#a1a1aa";
  ctx.fillRect(0, H - 2, width, 2);
}
