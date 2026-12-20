import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Slider } from "@/components/ui/slider";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Play, ChevronsRight, Settings, FolderOpen, Info, ExternalLink, Activity } from "lucide-react";
import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import appIconUrl from "../src-tauri/app-icon.svg";
import "./App.css";

import type {
  InputEvent, Binding, KeyConfig, KeyConfigs, Channel, Span, LaneDef,
  GridMode, ScrInfo, IntervalEntry, ChallengeState,
  AppConfig, AppMode, VideoSettings, AppRecords, ChallengeRecord, DrillResult, RapidPressResult, ConstantResult,
  ConstantNoteDiv, ConstantSettings, SustainSettings,
  ControllerInfo, ControllerSlot,
} from "./types";
import {
  CANVAS_H, HEADER_H, AXIS_TIMEOUT, SCR_INPUT_DEDUP_MS, SCR_RESET_MS,
  CHART_BAR_W, CHART_W, CHART_H, CHART_PAD_L, GREEN_NUM_DEFAULT,
  LANE_DEFS, KEY_DEFS, laneAccentColor, lanesForSide,
  ALL_LANES, chordWindowMs, VIDEO_DEFAULTS, normalizeVideoSettings, FREE_TARGET_DIVS, SUSTAIN_DEFAULTS, normalizeSustainSettings, resolveSustainLimitMs, resolveConstantRatio, roundMs, fmtMs,
  CONSTANT_DEFAULTS, normalizeConstantSettings, CHALLENGE_DURATIONS, CHALLENGE_DURATION_DEFAULT,
  CHART_MAX_MS_OPTIONS, CHART_MAX_MS_DEFAULT,
} from "./constants";
import { nearestNoteDiv } from "./lib/noteUtils";
import {
  KEY_SOUNDS, KEY_SOUND_LABELS, KEY_SOUND_LANES, SCRATCH_SOUNDS, SCRATCH_SOUND_LABELS, normalizeKeySound, normalizeScratchSound,
  playKeySound, prepareKeySound, renderKeySounds, renderScratchSounds, scratchSoundHasDir, setKeySoundVolume,
  type KeySoundId, type ScratchSoundId,
} from "./lib/keySound";
import { readConfig, writeConfig } from "./lib/storage";
import { detectLang, makeT, type Lang, type TextKey } from "./lib/i18n";
import { Segmented } from "@/components/ui/segmented";
import { cn } from "@/lib/utils";
import DrillMode from "./components/DrillMode";
import { KeyStateIcon } from "@/components/KeyStateIcon";
import { emphasize } from "@/lib/emphasize";
import ConstantMode from "./components/ConstantMode";
import SustainMode from "./components/SustainMode";
import { ModeSelect } from "./components/ModeSelect";
import PatternMode from "./components/PatternMode";
import PatternChart from "./components/PatternChart";
import VideoPanel, { VIDEO_W } from "./components/VideoPanel";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import { PatternEngine, PATTERN_DEFAULTS, PATTERN_FREEZE_DELAY_MS, normalizePatternSettings, type PatternAttempt, type PatternBand, type PatternFail, type PatternMissKind, type PatternSettings } from "./lib/pattern";
import { drawPatternGuide, patternBandH } from "./lib/patternDraw";
import { InputMonitor } from "./components/InputMonitor";

// 「動画と見比べる」を画面に出すか。いったん外してある (コードは残す)。
// 設定ファイルで on になっていても、ここが false の間は動画の欄を出さない
const VIDEO_COMPARE_SHOWN: boolean = false;

// グラフの対象の「全レーン」を選択肢に出すか。いったん外してある (コードは残す)
const ALL_LANES_SHOWN: boolean = false;

// リポジトリの URL (About に出す) と、起動時の更新の確認
import { REPO_URL, checkUpdate, type UpdateInfo } from "./lib/update";

// ---- キーコンフィグ ユーティリティ -----------------------------------------

// 鍵盤の順番入力で、入力待ちにしていく順
const KEY_SEQ = ["KEY1", "KEY2", "KEY3", "KEY4", "KEY5", "KEY6", "KEY7"];

// 設定ファイルのキー設定を、1P 用 / 2P 用の形にそろえる。
// 1P / 2P に分かれる前の形 (レーン → 割り当て) は、1P 用として扱う
function normalizeKeyConfigs(raw: unknown): KeyConfigs {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  if ("1P" in obj || "2P" in obj) {
    return { "1P": (obj["1P"] ?? {}) as KeyConfig, "2P": (obj["2P"] ?? {}) as KeyConfig };
  }
  return { "1P": obj as KeyConfig, "2P": {} };
}

// 使われていない枠を空 (null) にし、末尾の空を切り詰める。枠は 1P 用と 2P 用の割り当てで共有する
function pruneSlots(cfgs: KeyConfigs, slots: (ControllerSlot | null)[]): (ControllerSlot | null)[] {
  const used = new Set<number>();
  for (const cfg of Object.values(cfgs)) {
    for (const b of Object.values(cfg)) if (b && b.slot !== undefined) used.add(b.slot);
  }
  const next = slots.map((s, i) => (used.has(i) ? s : null));
  while (next.length > 0 && next[next.length - 1] === null) next.pop();
  return next;
}

// 枠を、今つながっている機器に結び付ける。返す map は「機器の ID → 枠の番号」。
// - 枠の機器の ID がつながっていれば、それを使う
// - 見つからない枠は、同じ機種 (VID / PID) でどの枠にも入っていない機器が 1 台だけあり、
//   見つからない同じ機種の枠もその 1 つだけなら、その機器に付け替える
//   (シリアル番号の無い機器は、差すポートを変えると ID が変わるため)
function linkControllers(
  slots: (ControllerSlot | null)[],
  connected: ControllerInfo[],
): { slots: (ControllerSlot | null)[]; map: Map<string, number>; changed: boolean } {
  const next = slots.slice();
  const map = new Map<string, number>();
  let changed = false;
  const find = (key: string) => connected.find((c) => c.key === key);
  next.forEach((s, i) => {
    if (!s) return;
    const c = find(s.key);
    if (!c) return;
    map.set(s.key, i);
    // 割り当てたときに名前などが分からなかった枠は、ここで埋める
    if ((s.vid === 0 && s.pid === 0 && (c.vid !== 0 || c.pid !== 0)) || (!s.name && c.name)) {
      next[i] = { ...c };
      changed = true;
    }
  });
  next.forEach((s, i) => {
    if (!s || find(s.key) || (s.vid === 0 && s.pid === 0)) return;
    const same = (x: { vid: number; pid: number }) => x.vid === s.vid && x.pid === s.pid;
    const candidates = connected.filter((c) => same(c) && !map.has(c.key));
    const missing = next.filter((x) => x && same(x) && !find(x.key)).length;
    if (candidates.length === 1 && missing === 1) {
      next[i] = { ...candidates[0], name: candidates[0].name || s.name };
      map.set(candidates[0].key, i);
      changed = true;
    }
  });
  return { slots: next, map, changed };
}

function resolveChannel(
  cfg: KeyConfig,
  ev: InputEvent,
  slotOfDev: Map<string, number>,
): { laneId: string; kind: "button" | "axis"; direction?: number } | null {
  for (const [laneId, binding] of Object.entries(cfg)) {
    if (!binding) continue;
    if (binding.source !== ev.source || binding.id !== ev.id) continue;
    // 枠が決まっている割り当ては、その枠の機器からの入力だけを受け付ける
    if (binding.slot !== undefined && slotOfDev.get(ev.dev ?? "") !== binding.slot) continue;
    if (ev.kind === "AxisMove" && binding.direction !== undefined && binding.direction !== ev.direction) continue;
    if (laneId === "SCR_POS") return { laneId: "SCR", kind: "axis", direction:  1 };
    if (laneId === "SCR_NEG") return { laneId: "SCR", kind: "axis", direction: -1 };
    return { laneId, kind: "button" };
  }
  return null;
}

// 割り当て名の表示。狭い欄で折り返すときは単語の切れ目 (LeftStickX+ → Left / Stick / X+) で
// 折り返すよう、切れ目に <wbr> を挟む
function bindingLabel(b: Binding | null | undefined): ReactNode {
  if (!b) return "—";
  const dir = b.direction === 1 ? "+" : b.direction === -1 ? "−" : "";
  const parts = `${b.id}${dir}`.split(/(?<=[a-z])(?=[A-Z0-9])|(?<=[0-9])(?=[A-Z])/);
  return parts.map((p, i) => <Fragment key={i}>{i > 0 && <wbr />}{p}</Fragment>);
}

// キー設定に出すノーツの色 (鍵盤の帯、スクラッチ外周の輪)。未設定の間は 30% に薄める。
// 半透明にせず、ダイアログの地色 (zinc-900) と混ぜた不透明色で返す
function dimNoteColor(color: string, hasBinding: boolean): string {
  return hasBinding ? color : `color-mix(in srgb, ${color} 30%, #18181b)`;
}

// キー設定のボタンの見た目。状態は枠と面 (無彩色) だけで表し、色はノーツの色の表示に取っておく
// - 入力待ち: 白い太枠 / 設定済: 実線の枠 + 面 / 未設定: 破線の枠、面なし
// - どれかが入力待ちの間は、ほかのボタンを暗くする
// - 入力中 (割り当てたボタンを押している / 皿を回している): 面を明るくする。割り当てが合っているかの確認用
function bindSlotClass(isAssigning: boolean, hasBinding: boolean, otherAssigning: boolean, active = false): string {
  return cn(
    "flex flex-col items-center justify-center cursor-pointer select-none text-sm text-center border",
    // 太枠は外側の影で足す。枠線の幅を変えると中身が 1px ずれて動いて見え、
    // 内側に足すと枠線にぴったり付けたノーツ色の帯と重なる
    isAssigning ? "border-white shadow-[0_0_0_1px_#fff] bg-[#3b3b41] text-white"
      : active ? "border-white bg-zinc-300 text-black [&>span:first-child]:!text-zinc-900"
      // カーソルを乗せたら、ふつうのボタンと同じように面と枠を少し明るくする (押せることが分かるように)
      // なめらかに変えるのは、カーソルを乗せたときだけ (hover:transition-colors)。
      // 常に付けると、入力中の表示 (押した瞬間に切り替えたい) までなめらかになってしまう
      : hasBinding ? "border-[#6a6a70] bg-[#2b2b2f] text-foreground hover:bg-[#3f3f46] hover:border-[#9a9aa2] hover:transition-colors"
      : "border-dashed border-[#56565c] bg-transparent text-[#7c7c84] hover:bg-[#2b2b2f] hover:border-[#8a8a92] hover:text-[#a1a1aa] hover:transition-colors",
    otherAssigning && "opacity-65",
  );
}

// ---- レーン定義 (constants.tsからimport) ------------------------------------

// ---- Canvas 描画 -----------------------------------------------------------

// ノーツ (スパン) は消さずに全部持つので、描画や当たり判定では必要な範囲だけを見る。
// スパンは押し始めの時刻の順に並んでいる。押し始めが t 以降の最初のスパンの位置を返す (無ければ length)
function firstSpanFrom(spans: Span[], t: number): number {
  let lo = 0, hi = spans.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid].start < t) lo = mid + 1; else hi = mid;
  }
  return lo;
}

// スタートボタン + スクラッチでお手本を動かすとき、1 段動かす間隔
const PATTERN_SCROLL_STEP_MS = 70;
// スタートボタンの割り当て欄を、キー設定に出すか。v1.1.0 では画面から外してある (コードは残す)。
// 割り当てが無ければ、スタートボタン + スクラッチの操作も働かない
const SHOW_START_BIND = false;

// Pattern で間違えて入力履歴を止めるとき、最後の入力のノーツが見出しのすぐ下で切れないよう、
// 少なくともこの高さ (px) ぶんは進めてから止める
const PATTERN_FREEZE_MIN_PX = 28;
// 赤い枠で囲むノーツを探すとき、指定の時刻よりこの時間だけ後に始まったノーツまで含める
const FRAME_SLACK_MS = 30;

// 入力履歴で、制限時間に収まる範囲を塗る色 (間に合っている範囲なので、青)
const TIME_BAND_COLOR = "#60a5fa";
// 制限時間を過ぎた範囲を塗る色 (判定の FAILED / SLOW と同じ赤)
const TIME_LATE_COLOR = "#f87171";

function drawTimeline(
  ctx: CanvasRenderingContext2D,
  channels: Channel[],
  viewNowMs: number,
  realNowMs: number,
  isLive: boolean,
  width: number,
  gridMode: GridMode,
  bpm: number,
  scrSessions: ReadonlyArray<{ originMs: number; lastInputMs: number }>,
  laneDefs: LaneDef[],
  timeWindow: number,
  challengeRange: { startMs: number; endMs: number } | null,
  activeLaneId: string | null,
  gridSub: 4 | 8 | 16,
  // グラフでマウスを乗せている点に対応する入力 (そのノーツだけを明るく残し、ほかを暗くする)。無ければ null
  mark: { laneId: string; t: number } | null,
  // 枠で囲むノーツ (Pattern で間違えたとき)。レーンごとに、時刻 t までに始まった最後のノーツを囲む。
  // ok が無いものは間違いのもとになった入力 (赤い点線の枠)、ok のものは正しく押せた入力 (ノーツと同じ色の影)。
  // お手本の欄の印と同じ見た目にして、上と下の対応が分かるようにする
  frames: ReadonlyArray<{ laneId: string; t: number; ok?: boolean }> | null = null,
  // 青く塗る時間の範囲 (Pattern のジャリで、制限時間に収まる範囲。この中の入力は間に合っている)。
  // end があれば、to〜end を赤く塗る (間に合わなかった範囲)。overMs があれば、遅れた時間を数字で出す
  bands: ReadonlyArray<PatternBand> | null = null,
) {
  ctx.clearRect(0, 0, width, CANVAS_H);
  ctx.fillStyle = "#111";
  ctx.fillRect(0, 0, width, CANVAS_H);
  ctx.fillStyle = "#222";
  ctx.fillRect(0, 0, width, HEADER_H);

  const BODY_BOTTOM = CANVAS_H - 1;
  const msPerPx = timeWindow / (BODY_BOTTOM - HEADER_H);
  const tToY = (t: number) => HEADER_H + (viewNowMs - t) / msPerPx;

  // 制限時間に収まる範囲: ノーツより先に、レーンの背景として薄い青で塗る。
  // まだ来ていない時刻の分は、画面の外なので出ない
  if (bands) {
    ctx.fillStyle = TIME_BAND_COLOR;
    for (const b of bands) {
      const yTo = tToY(b.to);
      const top = Math.max(HEADER_H, yTo);
      const bottom = Math.min(BODY_BOTTOM, tToY(b.from));
      // 間に合わなかった範囲 (制限時間が切れてから、挑戦が終わるまで) は赤
      // b.end は最後の入力の時刻 (= そのノーツの下端)。ノーツは下端から上へ描くので、
      // そのノーツの下端の帯が赤い範囲に入るよう、上へ少し広げる
      if (b.end !== undefined) {
        const lateTop = Math.max(HEADER_H, tToY(b.end) - 9);
        const lateBottom = Math.min(BODY_BOTTOM, yTo);
        if (lateBottom > lateTop) {
          ctx.fillStyle = TIME_LATE_COLOR;
          ctx.globalAlpha = 0.18;
          ctx.fillRect(0, lateTop, width, lateBottom - lateTop);
          ctx.fillStyle = TIME_BAND_COLOR;
        }
      }
      if (bottom <= top) continue;
      ctx.globalAlpha = 0.16;
      ctx.fillRect(0, top, width, bottom - top);
    }
    ctx.globalAlpha = 1.0;
  }

  let xOffset = 0;
  for (const lane of laneDefs) {
    const x = xOffset;
    xOffset += lane.w;

    // アクティブ中のスパンがあればヘッダーを薄く着色
    const ch = channels.find((c) => c.id === lane.id);
    // 押している最中のスパンは、あれば必ず最後の 1 つ (前のスパンを閉じてから次を足すので)
    const lastSpan = ch?.spans.at(-1);
    const activeSpan = lastSpan && lastSpan.end === null ? lastSpan : undefined;
    if (activeSpan) {
      const activeColor = activeSpan.direction !== undefined && activeSpan.direction < 0
        ? (lane.axisColorNeg ?? lane.noteColor)
        : (activeSpan.direction !== undefined ? (lane.axisColorPos ?? lane.noteColor) : lane.noteColor);
      ctx.save();
      ctx.globalAlpha = 0.25;
      ctx.fillStyle = activeColor;
      ctx.fillRect(x, 0, lane.w, HEADER_H);
      ctx.restore();
    }

    const pad = Math.max(2, Math.floor(lane.w * 0.06));
    const TICK_H = 5;
    // 集計対象のレーン: 色は使わず、レーン名の欄を白地に黒文字で反転し、レーンの背景を少し明るくする
    // (色はノーツと目標・判定だけに使う)。反転はレーン名の部分だけで、下の色帯の手前で止める
    // (色帯まで白くすると、白鍵の色帯が見えなくなる)
    const isActiveLane = activeLaneId !== null && lane.id === activeLaneId;
    if (isActiveLane) {
      ctx.fillStyle = "#e8e8e8";
      ctx.fillRect(x, 0, lane.w, HEADER_H - TICK_H - 4);
      ctx.fillStyle = "#fff";
      ctx.globalAlpha = 0.08;
      ctx.fillRect(x, HEADER_H, lane.w, CANVAS_H - HEADER_H);
      ctx.globalAlpha = 1.0;
    }

    ctx.strokeStyle = "#333"; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x + lane.w, HEADER_H); ctx.lineTo(x + lane.w, CANVAS_H); ctx.stroke();
    ctx.textAlign = "center";
    ctx.fillStyle = isActiveLane ? "#111" : "#ccc"; ctx.font = "bold 11px monospace";
    ctx.fillText(lane.label, x + lane.w / 2, HEADER_H - 11);
    ctx.textAlign = "left";
    // レーン名の下の色帯: そのレーンのノーツの色を示す (幅と高さはノーツの下端の帯と同じ)。
    // 入力していない間は薄く、入力中はノーツと同じ濃さにする。
    // スクラッチは左右に分け、左半分が ↶ (dir < 0)、右半分が ↷ (dir > 0) の色。
    // 押し引きの色は laneDefs 側で 1P / 2P に合わせてあるので、1P は左が押し、2P は右が押しになる
    // (どちらも皿の外側が押し)
    {
      const KEY_IDLE_ALPHA = 0.22;
      const sx = x + pad, sw = lane.w - pad * 2, sy = HEADER_H - TICK_H - 2;
      const activeDir = activeSpan ? (activeSpan.direction ?? 1) : 0;
      if (lane.axisColorNeg && lane.axisColorPos) {
        const half = Math.floor((sw - 1) / 2);
        ctx.globalAlpha = activeSpan && activeDir < 0 ? 1.0 : KEY_IDLE_ALPHA;
        ctx.fillStyle = lane.axisColorNeg;
        ctx.fillRect(sx, sy, half, TICK_H);
        ctx.globalAlpha = activeSpan && activeDir > 0 ? 1.0 : KEY_IDLE_ALPHA;
        ctx.fillStyle = lane.axisColorPos;
        ctx.fillRect(sx + sw - half, sy, half, TICK_H);
      } else {
        ctx.globalAlpha = activeSpan ? 1.0 : KEY_IDLE_ALPHA;
        ctx.fillStyle = lane.noteColor;
        ctx.fillRect(sx, sy, sw, TICK_H);
      }
      ctx.globalAlpha = 1.0;
    }
    if (!ch) continue;
    // 表示範囲に掛かるスパンだけを描く。下端より前に始まって範囲に掛かるのは直前のスパンだけだが、
    // 離した時刻の僅かなずれを見込んで 2 つ手前から始める
    const spans = ch.spans;
    for (let si = Math.max(0, firstSpanFrom(spans, viewNowMs - timeWindow) - 2); si < spans.length; si++) {
      const span = spans[si];
      const activeEnd = isLive ? realNowMs : viewNowMs;
      const yTop    = span.end !== null ? tToY(span.end) : tToY(activeEnd);
      const yBottom = tToY(span.start);
      if (yBottom < HEADER_H) break; // これ以降は表示範囲より新しい
      if (yTop > BODY_BOTTOM) continue;
      const drawTop    = Math.max(yTop,    HEADER_H);
      const drawBottom = Math.min(yBottom, BODY_BOTTOM);
      const color = ch.kind === "button"
        ? lane.noteColor
        : ((span.direction ?? 1) > 0 ? (lane.axisColorPos ?? lane.noteColor) : (lane.axisColorNeg ?? lane.noteColor));
      const lx = x + pad, lw = lane.w - pad * 2;
      const bodyTop    = Math.max(drawTop, HEADER_H);
      const bodyBottom = Math.min(drawBottom - TICK_H, BODY_BOTTOM);
      if (bodyBottom > bodyTop) {
        ctx.globalAlpha = 0.22; ctx.fillStyle = color;
        ctx.fillRect(lx + 1, bodyTop, lw - 2, bodyBottom - bodyTop);
        ctx.globalAlpha = 1.0;
      }
      // start marker (note の下端): yBottom が BODY_BOTTOM を超えたら描画しない
      // (画面下端で marker が貼り付いて見える残像を防ぐ)
      if (yBottom <= BODY_BOTTOM) {
        const startMarkerBottom = yBottom;
        const startMarkerTop    = Math.max(startMarkerBottom - TICK_H, HEADER_H);
        if (startMarkerBottom > startMarkerTop) {
          ctx.fillStyle = color; ctx.fillRect(lx, startMarkerTop, lw, startMarkerBottom - startMarkerTop);
          // Pattern で間違えたとき: 間違いのもとになったノーツは赤い点線の枠で囲み、正しく押せたノーツは、
          // ノーツと同じ色の影を付けて光らせる (お手本の欄の印と同じ見た目)
          // (検知の時刻のずれを見込んで、少し後に始まったものまで含める。両方に当たるときは赤を優先する)
          const hitBy = (f: { laneId: string; t: number }) => f.laneId === lane.id && span.start <= f.t + FRAME_SLACK_MS
            && (si + 1 >= spans.length || spans[si + 1].start > f.t + FRAME_SLACK_MS);
          const frame = frames ? frames.find(f => !f.ok && hitBy(f)) ?? frames.find(f => f.ok && hitBy(f)) : undefined;
          if (frame && !frame.ok) {
            ctx.strokeStyle = "#f87171"; ctx.lineWidth = 2;
            ctx.setLineDash([2, 2]);
            ctx.strokeRect(lx - 1, startMarkerTop - 1, lw + 2, startMarkerBottom - startMarkerTop + 2);
            ctx.setLineDash([]);
          } else if (frame) {
            // 影を出すために、下端の帯を同じ色で塗り直す
            ctx.shadowColor = color; ctx.shadowBlur = 8;
            ctx.fillRect(lx, startMarkerTop, lw, startMarkerBottom - startMarkerTop);
            ctx.shadowColor = "transparent"; ctx.shadowBlur = 0;
          }
        }
      }
      if (span.end !== null) {
        const endMarkerTop    = Math.max(drawTop, HEADER_H);
        const endMarkerBottom = Math.min(drawTop + 1, BODY_BOTTOM);
        if (endMarkerBottom > endMarkerTop) {
          ctx.globalAlpha = 0.06; ctx.fillStyle = color;
          ctx.fillRect(lx + 1, endMarkerTop, lw - 2, endMarkerBottom - endMarkerTop);
          ctx.globalAlpha = 1.0;
        }
      }
    }
  }

  // グリッド線をレーンの手前に描画
  ctx.strokeStyle = "#484848";
  ctx.lineWidth = 1;
  ctx.save();
  ctx.translate(0, 0.5);
  if (gridMode === "time") {
    const gridStep = 500;
    const firstGrid = Math.ceil((viewNowMs - timeWindow) / gridStep) * gridStep;
    for (let g = firstGrid; g <= viewNowMs; g += gridStep) {
      const y = Math.round(tToY(g));
      if (y < HEADER_H || y > BODY_BOTTOM) continue;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke();
      ctx.fillStyle = "#777"; ctx.font = "10px monospace";
      ctx.fillText(`${(g / 1000).toFixed(1)}s`, 2, y - 2);
    }
  } else if (gridMode === "bpm" && bpm > 0 && (gridSub === 4 || gridSub === 8 || gridSub === 16)) {
    const beatMs = 60000 / bpm;
    const subPerBeat = gridSub / 4;       // 4分=1, 8分=2, 16分=4
    const subPerMeasure = subPerBeat * 4; // 1小節分の sub 個数
    const subMs = beatMs / subPerBeat;
    const firstSub = Math.ceil((viewNowMs - timeWindow) / subMs) * subMs;
    let subIdx = Math.round(firstSub / subMs);
    for (let g = firstSub; g <= viewNowMs; g += subMs, subIdx++) {
      const y = Math.round(tToY(g));
      if (y < HEADER_H || y > BODY_BOTTOM) continue;
      const isMeasure = subIdx % subPerMeasure === 0;
      const isBeat    = subIdx % subPerBeat === 0;
      // 小節線 > 拍線 > 補助線 の順で濃さを変える
      ctx.strokeStyle = isMeasure ? "#ddd" : isBeat ? "#666" : "#404040";
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke();
      if (isMeasure) {
        ctx.fillStyle = "#ccc"; ctx.font = "10px monospace";
        ctx.fillText(`${Math.round(subIdx / subPerMeasure + 1)}`, 2, y - 2);
      }
    }
  } else if (gridMode === "scr" && scrSessions.length > 0 && bpm > 0 && (gridSub === 4 || gridSub === 8 || gridSub === 16)) {
    // 各セッションごとに小節線を描画 (スクロールで過去に戻っても当時のグリッドが見える)
    const beatMs = 60000 / bpm;
    const subPerBeat = gridSub / 4;
    const subPerMeasure = subPerBeat * 4;
    const subMs = beatMs / subPerBeat;
    const rangeStart = viewNowMs - timeWindow;
    for (let si = 0; si < scrSessions.length; si++) {
      const session = scrSessions[si];
      const next    = scrSessions[si + 1];
      const origin = session.originMs;
      if (!isFinite(origin)) continue;
      // 最後の入力から 1 秒間は描画継続。
      // ただし次のセッションが既に始まっていれば、その origin より前で打ち切る
      // (前セッションの grid が新セッション領域に被さるのを防ぐ)。
      const tailEnd = session.lastInputMs + 1000;
      const scrGridEnd = next ? Math.min(tailEnd, next.originMs) : tailEnd;
      // セッションが view 範囲外なら skip
      if (scrGridEnd < rangeStart) continue;
      if (origin > viewNowMs) continue;
      const firstSubOffset = Math.ceil((rangeStart - origin) / subMs);
      for (let i = firstSubOffset; ; i++) {
        const g = origin + i * subMs;
        if (g > viewNowMs) break;
        if (g < origin) continue;
        if (g > scrGridEnd) break;
        const y = Math.round(tToY(g));
        if (y < HEADER_H || y > BODY_BOTTOM) continue;
        const isMeasure = i % subPerMeasure === 0;
        const isBeat    = i % subPerBeat === 0;
        ctx.strokeStyle = isMeasure ? "#ddf" : isBeat ? "#668" : "#446";
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke();
        if (isMeasure) {
          ctx.fillStyle = "#ccd"; ctx.font = "10px monospace";
          ctx.fillText(`${Math.floor(i / subPerMeasure) + 1}`, 2, y - 2);
        }
      }
    }
  }
  ctx.restore();

  // 制限時間を過ぎてから押し切ったとき: 遅れた時間を、スクラッチのレーンに数字で出す (ノーツの上に重ねて描く)。
  // 赤い範囲に収まる高さがあればその中に、無ければ制限時間の線のすぐ下に置く
  if (bands) {
    let scrX = 0;
    for (const lane of laneDefs) { if (lane.id === "SCR") break; scrX += lane.w; }
    const scrW = laneDefs.find(l => l.id === "SCR")?.w ?? 0;
    ctx.font = "bold 12px monospace";
    ctx.textAlign = "center";
    for (const b of bands) {
      if (b.overMs === undefined || b.end === undefined) continue;
      const yTo = tToY(b.to);
      const yEnd = Math.max(HEADER_H, tToY(b.end));
      const y = yTo - yEnd >= 18 ? Math.round((yTo + yEnd) / 2) + 4 : Math.round(yTo) + 15;
      if (y - 12 < HEADER_H || y > BODY_BOTTOM) continue;
      const text = `+${Math.round(b.overMs)}ms`;
      const tw = ctx.measureText(text).width;
      const cx = scrX + scrW / 2;
      ctx.fillStyle = "rgba(11, 11, 11, 0.8)";
      ctx.fillRect(Math.round(cx - tw / 2) - 3, y - 12, Math.ceil(tw) + 6, 16);
      ctx.fillStyle = TIME_LATE_COLOR;
      ctx.fillText(text, cx, y);
    }
    ctx.textAlign = "left";
  }

  // チャレンジ範囲インジケータ（SCRレーンの左端に表示）
  if (challengeRange) {
    const BODY_BOTTOM = CANVAS_H - 1;
    const msPerPx = timeWindow / (BODY_BOTTOM - HEADER_H);
    const crToY = (t: number) => HEADER_H + (viewNowMs - t) / msPerPx;
    const yStart = crToY(challengeRange.startMs);
    const yEnd   = crToY(challengeRange.endMs);
    const clampTop    = Math.max(HEADER_H, Math.min(yEnd, yStart));
    const clampBottom = Math.min(BODY_BOTTOM, Math.max(yEnd, yStart));
    if (clampBottom > HEADER_H && clampTop < BODY_BOTTOM) {
      // SCRレーンの位置を取得
      let scrX = 0;
      const scrLane = laneDefs.find(l => l.id === "SCR");
      for (const lane of laneDefs) {
        if (lane.id === "SCR") break;
        scrX += lane.w;
      }
      const scrRight = laneDefs[laneDefs.length - 1].id === "SCR";
      const lx = scrRight ? scrX + (scrLane?.w ?? 0) - 4 : scrX + 1;
      // 計測している時間の範囲 (色は使わず白)
      ctx.fillStyle = "#e8e8e8";
      ctx.globalAlpha = 0.9;
      ctx.fillRect(lx, clampTop, 3, clampBottom - clampTop);
      ctx.globalAlpha = 1.0;
    }
  }

  // グラフでマウスを乗せている点の入力: レーン全体を暗くして、その入力のノーツだけを明るく描き直す
  if (mark) {
    ctx.fillStyle = "#111";
    ctx.globalAlpha = 0.6;
    ctx.fillRect(0, HEADER_H, width, CANVAS_H - HEADER_H);
    ctx.globalAlpha = 1.0;
    let mx = 0;
    for (const lane of laneDefs) {
      if (lane.id !== mark.laneId) { mx += lane.w; continue; }
      const pad = Math.max(2, Math.floor(lane.w * 0.06));
      const TICK_H = 5;
      const lx = mx + pad, lw = lane.w - pad * 2;
      for (const ch of channels) {
        if (ch.id !== lane.id) continue;
        // 同じ入力なら押し始めの時刻は一致する (念のため 2ms まで許す)
        const span = ch.spans[firstSpanFrom(ch.spans, mark.t - 2)];
        if (!span || Math.abs(span.start - mark.t) > 2) continue;
        const color = ch.kind === "button"
          ? lane.noteColor
          : ((span.direction ?? 1) > 0 ? (lane.axisColorPos ?? lane.noteColor) : (lane.axisColorNeg ?? lane.noteColor));
        const yTop = tToY(span.end ?? (isLive ? realNowMs : viewNowMs));
        const yBottom = tToY(span.start);
        if (yTop > BODY_BOTTOM || yBottom < HEADER_H) break;
        // 押している間の帯 (通常より濃く)
        const bodyTop = Math.max(yTop, HEADER_H);
        const bodyBottom = Math.min(yBottom - TICK_H, BODY_BOTTOM);
        if (bodyBottom > bodyTop) {
          ctx.globalAlpha = 0.5; ctx.fillStyle = color;
          ctx.fillRect(lx + 1, bodyTop, lw - 2, bodyBottom - bodyTop);
          ctx.globalAlpha = 1.0;
        }
        // 押し始めの帯
        if (yBottom <= BODY_BOTTOM) {
          const top = Math.max(yBottom - TICK_H, HEADER_H);
          if (yBottom > top) { ctx.fillStyle = color; ctx.fillRect(lx, top, lw, yBottom - top); }
        }
        break;
      }
      break;
    }
  }
}

// ---- モード定義 -------------------------------------------------------------

// モード選択に並べるモード (名前は固有名詞として常に英語、説明は言語設定に従う)
const MODE_DEFS: ReadonlyArray<{ id: AppMode; name: string; desc: TextKey }> = [
  { id: "free", name: "Free", desc: "modeFree" },
  { id: "challenge", name: "Challenge", desc: "modeChallenge" },
  { id: "constant", name: "Constant", desc: "modeConstant" },
  { id: "sustain", name: "Sustain", desc: "modeSustain" },
  { id: "pattern", name: "Pattern", desc: "modePattern" },
];

// 棒グラフの Y軸スケール。画面上は「何を読む軸か」で表記する。
// - linear (標準): 間隔を ms で読む。速いか遅いかを見る。Constant では目標間隔のまわりを拡大
// - log: BPM に対する音符 (4分〜32分) の位置で読む。何分相当かを見る
type ChartScale = "linear" | "log";
const CHART_SCALES: ReadonlyArray<ChartScale> = ["linear", "log"];

// ---- 棒グラフ Canvas 描画 ---------------------------------------------------

// グラフに引く目安の線。
// - Constant: 目標 (targetMs) と許容範囲の上下 (lowerMs / upperMs) の 3 本
// - Sustain: 間隔の上限の 1 本だけ (limitOnly。3 つの値はすべて上限 ms)
// - Free: 目標線の 1 本だけ (targetOnly。3 つの値はすべて目標 ms)。縦軸は拡大しない
// goalCount は目標回数 (∞ のときは null)。横軸のその回数の位置に目印を出す
type ChartGuide = {
  targetMs: number; lowerMs: number; upperMs: number;
  limitOnly?: boolean; targetOnly?: boolean; goalCount: number | null;
};

// 平均の線 (数値欄の「平均間隔」「押し 平均」「引き 平均」にマウスを乗せている間だけ出す)。
type ChartAvgLine = { ms: number; color: string };

// Constant は target+許容ライン、Sustain は上限ラインの情報を返す。それ以外のモードは null
function computeConstantInfo(
  appMode: AppMode,
  bpm: number,
  constantNoteDiv: ConstantNoteDiv,
  thresholdRatio: number,
  sustainLimitMs: number | null,
  goalCount: number | null,
  freeTargetDiv: number | null,
): ChartGuide | null {
  if (appMode === "free") {
    if (freeTargetDiv === null || bpm <= 0) return null;
    const ms = 60000 / bpm / (freeTargetDiv / 4);
    return { targetMs: ms, lowerMs: ms, upperMs: ms, targetOnly: true, goalCount: null };
  }
  if (appMode === "sustain") {
    return sustainLimitMs !== null
      ? { targetMs: sustainLimitMs, lowerMs: sustainLimitMs, upperMs: sustainLimitMs, limitOnly: true, goalCount }
      : null;
  }
  if (appMode !== "constant" || bpm <= 0) return null;
  const targetMs = 60000 / bpm / (constantNoteDiv / 4);
  return {
    targetMs,
    // 許容誤差を ms で大きく指定すると下限が 0 を下回るので、0 で止める (速すぎの判定は実質なくなる)
    lowerMs: Math.max(0, targetMs * (1 - thresholdRatio)),
    upperMs: targetMs * (1 + thresholdRatio),
    goalCount,
  };
}

// 現在の linear モード Y軸 range を決定する
// - focus が true のとき (Constant / Sustain で縦軸の上限に「フォーカス」を選んでいる):
//   - Constant: 許容比率 (±X%) に合わせて zoom (threshold ラインがハミ出ないよう許容幅の外側も表示)
//   - Sustain: 上限の線のまわり
// - それ以外: 0ms 〜 (chartMaxMs - 1)。0 から始めるのは、上端に 0 の目盛り線を出すため。
//   chartMaxMs はユーザーが選ぶ縦軸の上限
//   (連皿しきい値「最大間隔」とは独立。表示だけに効き、カウントには影響しない)
function computeLinRange(
  constantInfo: ChartGuide | null,
  chartMaxMs: number,
  focus: boolean,
): { minMs: number; maxMs: number } {
  if (!focus) return { minMs: 0, maxMs: Math.max(2, chartMaxMs - 1) };
  if (constantInfo?.limitOnly) {
    // Sustain: 0ms 〜 上限の 1.5 倍。上限の線が下から 1/3 の高さに来る
    // (線を越えたバーの伸びと、届かなかったバーの両方が読める)
    return { minMs: 0, maxMs: Math.max(20, Math.ceil(constantInfo.targetMs * 1.5 / 10) * 10) };
  }
  if (constantInfo !== null && !constantInfo.targetOnly) {
    // 許容幅は上限側で測る (下限は 0 で止めていることがある)
    const halfThresholdMs = constantInfo.upperMs - constantInfo.targetMs; // = target * ratio
    const halfRange = halfThresholdMs * 1.3; // ±30% の余白を持たせて threshold ラインの外側も見える
    return {
      minMs: Math.max(1, Math.round(constantInfo.targetMs - halfRange)),
      maxMs: Math.round(constantInfo.targetMs + halfRange),
    };
  }
  return { minMs: 0, maxMs: Math.max(2, chartMaxMs - 1) };
}

// 横スクロール時もY軸ラベルが見えるよう、スクロール領域の外に固定overlayで描画する
function drawYAxisLabels(
  ctx: CanvasRenderingContext2D,
  h: number,
  bpm: number,
  scaleMode: "log" | "linear",
  linRange: { minMs: number; maxMs: number },
  constantInfo: ChartGuide | null,
  // 平均の線を出している間は、その値を線と同じ色で出し、ほかの数字は薄くする
  avgLine: ChartAvgLine | null,
) {
  const w = CHART_PAD_L;
  // 背景: バーや線が overlay 領域の裏に来ても透けないようマスク
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "#111";
  ctx.fillRect(0, 0, w, h);
  const AXIS_DIM = 0.35;
  if (avgLine) ctx.globalAlpha = AXIS_DIM;

  const PAD_T = 4;
  const PAD_B = 18;
  const plotH = h - PAD_T - PAD_B;
  const plotX = CHART_PAD_L;

  // Y軸ティック (ラベルの右、軸エッジ手前まで短い横線)
  const TICK_LEN = 4;
  const drawYTick = (y: number, color: string) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(plotX - TICK_LEN, y);
    ctx.lineTo(plotX, y);
    ctx.stroke();
  };

  if (scaleMode === "linear") {
    const linMinMs = linRange.minMs;
    const linMaxMs = linRange.maxMs;
    const msToY = (ms: number) => {
      const clamped = Math.max(linMinMs, Math.min(linMaxMs, ms));
      const ratio = (clamped - linMinMs) / (linMaxMs - linMinMs);
      return PAD_T + Math.round(ratio * plotH);
    };
    ctx.font = "bold 11px monospace";
    ctx.textAlign = "right";
    // labelY: 数字を線の高さからずらして置くとき (ほかの数字と重なるとき)。目盛りの短い線は線の高さのまま
    const drawLabel = (ms: number, color: string, useDecimal: boolean, labelY?: number) => {
      const y = msToY(ms);
      if (y < PAD_T || y > PAD_T + plotH) return;
      const ty = labelY ?? y;
      const text = useDecimal ? ms.toFixed(1) : `${Math.round(ms)}`;
      ctx.strokeStyle = "#000";
      ctx.lineWidth = 4;
      ctx.lineJoin = "round";
      ctx.strokeText(text, plotX - 6, ty + 4);
      ctx.fillStyle = color;
      ctx.fillText(text, plotX - 6, ty + 4);
      drawYTick(y, color);
    };
    if (constantInfo && !constantInfo.limitOnly && !constantInfo.targetOnly && linMinMs > 0) {
      // Constant モード (フォーカス表示): 下限 (青) / 上限 (赤) と目標 (黄) のみ、小数表示。
      // 0ms からの表示のときは 3 本の線が近いので、下で数字の位置をずらして出す
      // 縦軸の範囲の外にある線の数字は出さない (端に張り付いた位置に、範囲外の値が出てしまうため)
      if (constantInfo.lowerMs >= linMinMs) drawLabel(constantInfo.lowerMs, ZONE_FAST_COLOR, true);
      if (constantInfo.upperMs <= linMaxMs) drawLabel(constantInfo.upperMs, ZONE_SLOW_COLOR, true);
      drawLabel(constantInfo.targetMs, "#ff3", true);
    } else {
      // 通常 linear: 適応的 tick、整数表示
      const TICK_STEP_MS = pickTickStep(linMaxMs - linMinMs);
      const TICK_COLOR = "#888";
      const firstTick = Math.ceil(linMinMs / TICK_STEP_MS) * TICK_STEP_MS;
      // Sustain の上限 / Free の目標線: そのラベルと重なる目盛りは出さない。
      // Free の目標線は縦軸の範囲外になることがあり、そのときは線もラベルも出さない
      const guideInRange = constantInfo !== null
        && constantInfo.targetMs >= linMinMs && constantInfo.targetMs <= linMaxMs;
      const limitY = constantInfo && guideInRange ? msToY(constantInfo.targetMs) : null;
      // Constant (0ms からの表示): 下限 (青) / 目標 (黄) / 上限 (赤) の 3 つの数字を出す。
      // 線どうしが近くて数字が重なるので、目標の数字は線の高さに置き、下限は上へ、上限は下へ、
      // 重ならないところまでずらす (目盛りの短い線は、それぞれの線の高さのまま)
      const LABEL_GAP = 12;
      const zoneLabels: { ms: number; color: string; y: number }[] = [];
      if (constantInfo && !constantInfo.limitOnly && !constantInfo.targetOnly) {
        const inRange = (ms: number) => ms >= linMinMs && ms <= linMaxMs;
        const items = [
          { ms: constantInfo.lowerMs, color: ZONE_FAST_COLOR },
          { ms: constantInfo.targetMs, color: "#ff3" },
          { ms: constantInfo.upperMs, color: ZONE_SLOW_COLOR },
        ].filter(it => inRange(it.ms) && it.ms > 0); // 下限が 0 (許容誤差が目標以上) のときは下限の数字を出さない
        for (const it of items) zoneLabels.push({ ...it, y: msToY(it.ms) });
        // 目標 (範囲内に無ければ先頭) を基準に、上下へ順に離していく
        const c = Math.max(0, zoneLabels.findIndex(l => l.color === "#ff3"));
        for (let i = c - 1; i >= 0; i--) zoneLabels[i].y = Math.min(zoneLabels[i].y, zoneLabels[i + 1].y - LABEL_GAP);
        for (let i = c + 1; i < zoneLabels.length; i++) zoneLabels[i].y = Math.max(zoneLabels[i].y, zoneLabels[i - 1].y + LABEL_GAP);
        // 上下の端からはみ出すときは、まとめて内側へ寄せる
        if (zoneLabels.length > 0) {
          const over = Math.max(0, PAD_T + 6 - zoneLabels[0].y) - Math.max(0, zoneLabels[zoneLabels.length - 1].y - (PAD_T + plotH - 2));
          for (const l of zoneLabels) l.y += over;
        }
      }
      for (let ms = firstTick; ms <= linMaxMs; ms += TICK_STEP_MS) {
        if (ms === 0) continue; // 0 は線だけ出す (ラベルは出さない)
        if (limitY !== null && Math.abs(msToY(ms) - limitY) < 12) continue;
        if (zoneLabels.some(l => Math.abs(msToY(ms) - l.y) < LABEL_GAP)) continue;
        drawLabel(ms, TICK_COLOR, false);
      }
      if (zoneLabels.length > 0) {
        for (const l of zoneLabels) drawLabel(l.ms, l.color, !Number.isInteger(l.ms), l.y);
      } else
      // Sustain モード: 上限 (赤)。刻み指定で端数が出るときだけ小数表示
      // Free の基準線は白 (目標ではなく物差しなので、色は使わない)
      if (constantInfo && guideInRange) {
        drawLabel(constantInfo.targetMs, constantInfo.targetOnly ? "#e8e8e8" : constantInfo.limitOnly ? ZONE_SLOW_COLOR : "#ff3", !Number.isInteger(constantInfo.targetMs));
      }
    }
    // 平均の値 (薄くせずに出す)。間隔(ms) 表示のときだけ (刻み表示の軸は n分 なので ms は出さない)
    if (avgLine && avgLine.ms >= linMinMs && avgLine.ms <= linMaxMs) {
      ctx.globalAlpha = 1.0;
      drawLabel(avgLine.ms, avgLine.color, true);
      ctx.globalAlpha = AXIS_DIM;
    }
    // 単位 (ms): Y軸の最下端 (X軸ラベルと同じ高さ) に表示
    ctx.font = "bold 11px monospace";
    ctx.strokeStyle = "#000";
    ctx.lineWidth = 3;
    ctx.lineJoin = "round";
    ctx.strokeText("ms", plotX - 6, h - 6);
    ctx.fillStyle = "#aaa";
    ctx.fillText("ms", plotX - 6, h - 6);
    ctx.textAlign = "left";
    ctx.lineJoin = "miter";
  } else {
    const ALL_DIVS = Array.from({ length: 29 }, (_, i) => i + 4);
    const LABELED_DIVS = new Set([4, 8, 12, 16, 24, 32]);
    const beatMs = bpm > 0 ? 60000 / bpm : 0;
    const noteRefMs = ALL_DIVS.map(d => ({ d, ms: beatMs > 0 ? beatMs / (d / 4) : 0 }));
    const lastMs = noteRefMs.at(-1)?.ms ?? 0;
    const logMinMs = lastMs > 0 ? lastMs * 0.5 : 10;
    const logMaxMs = noteRefMs[0]?.ms > 0 ? noteRefMs[0].ms * 1.5 : 1000;
    const msToY = (ms: number) => {
      const clamped = Math.max(logMinMs, Math.min(logMaxMs, ms));
      const ratio = (Math.log(clamped) - Math.log(logMinMs)) / (Math.log(logMaxMs) - Math.log(logMinMs));
      return PAD_T + Math.round(ratio * plotH);
    };
    ctx.font = "bold 11px monospace";
    ctx.textAlign = "right";
    for (const { d, ms } of noteRefMs) {
      if (ms <= 0) continue;
      if (!LABELED_DIVS.has(d)) continue;
      const y = msToY(ms);
      if (y < PAD_T || y > PAD_T + plotH) continue;
      // log: 線・ラベル・ティックは linear の目盛りと同じ無彩色で統一
      const color = "#888";
      ctx.strokeStyle = "#000";
      ctx.lineWidth = 4;
      ctx.lineJoin = "round";
      ctx.strokeText(`${d}`, plotX - 6, y + 4);
      ctx.fillStyle = color;
      ctx.fillText(`${d}`, plotX - 6, y + 4);
      drawYTick(y, color);
    }
    ctx.textAlign = "left";
    ctx.lineJoin = "miter";
  }
  ctx.globalAlpha = 1.0;
}

// linear モードで使う Y軸 tick の刻み幅をレンジから決定 (5〜8 本になるよう)
function pickTickStep(rangeMs: number): number {
  if (rangeMs <= 50) return 10;
  if (rangeMs <= 120) return 20;
  if (rangeMs <= 250) return 50;
  return 100;
}

// バーが表示幅を超えたときの見せ方
// - scroll: バー幅は固定のまま canvas を横に伸ばし、最新が見えるよう自動スクロールする
// - fit:    canvas は表示幅のまま、バーを細くして全部を 1 画面に収める
type ChartOverflow = "scroll" | "fit";
// 選択欄の並び順 (標準の全体表示を左に)
const CHART_OVERFLOWS: ReadonlyArray<ChartOverflow> = ["fit", "scroll"];

// グラフの線の種類。点 (1 回ごとの値) はどちらでも同じように出す
// - raw (標準): 1 回ごとの点をそのままつなぐ
// - trend: 移動平均 (直近 CHART_TREND_WINDOW 回ぶんの平均)。時間とともにどう変わったかを読む
type ChartLine = "raw" | "trend";
const CHART_LINES: ReadonlyArray<ChartLine> = ["raw", "trend"];
const CHART_TREND_WINDOW = 5;

// 表示幅とバー本数から、canvas 幅と 1 本あたりの幅を決める
// goalCount: 目標回数 (無ければ null)。全体表示では、目標の目印が最初から見えるよう、
// 目標の回数ぶんの幅を先に確保する
function chartLayout(overflow: ChartOverflow, containerW: number, count: number, goalCount: number | null): { canvasW: number; barW: number } {
  if (overflow === "fit") {
    const avail = Math.max(1, containerW - CHART_PAD_L);
    const n = Math.max(count, goalCount ?? 0);
    return { canvasW: containerW, barW: n * CHART_BAR_W > avail ? avail / n : CHART_BAR_W };
  }
  return { canvasW: Math.max(containerW, CHART_PAD_L + count * CHART_BAR_W), barW: CHART_BAR_W };
}

// Constant / Sustain の許容範囲の外側の色。判定の SLOW / FAST の文字 (text-red-400 / text-blue-400) と同じ
// お手本のクラップ: 何回鳴らしたら間をあけるか。
// あける時間は「間隔 × GUIDE_CLAP_REST_BEATS」で、速い刻みでも短すぎないよう下限 (ms) を設ける
const GUIDE_CLAP_COUNT = 5;
const GUIDE_CLAP_REST_BEATS = 10;
const GUIDE_CLAP_REST_MIN_MS = 1500;

// 縦軸の上限「自動」の範囲と刻み (ms)
const CHART_AUTO_MIN_MS = 200;
const CHART_AUTO_MAX_MS = 500;
const CHART_AUTO_STEP_MS = 50;

const ZONE_SLOW_COLOR = "#f87171";
const ZONE_FAST_COLOR = "#60a5fa";

function drawBarChart(
  ctx: CanvasRenderingContext2D,
  intervals: IntervalEntry[],
  bpm: number,
  w: number,
  h: number,
  challengeBarRange: { startIdx: number; endIdx: number } | null,
  scaleMode: "log" | "linear",
  linRange: { minMs: number; maxMs: number },
  constantInfo: ChartGuide | null,
  graphLaneId: string,
  barW: number,
  side: "1P" | "2P",
  // 強調する向き (dir の符号)。強調しないときは null
  emphasisDir: number | null,
  // 平均の線。出さないときは null
  avgLine: ChartAvgLine | null,
  // マウスを乗せている点の番号 (0 始まり)。乗せていないときは null
  hoverIdx: number | null,
  // 鍵盤の内訳の線のうち、強調するほう。強調しないときは null
  keyFocus: "hold" | "gap" | null,
  // 線を移動平均で描くか (false = 1 回ごとの点をつなぐ)
  trend: boolean,
  // Constant / Sustain で FAILED になった点の番号 (0 始まり)。無ければ null
  failIdx: number | null,
) {
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "#111";
  ctx.fillRect(0, 0, w, h);

  // 音符区分: 4〜32の全整数（5分・7分などのタプレットも含む）
  const ALL_DIVS = Array.from({ length: 29 }, (_, i) => i + 4); // 4〜32
  const LABELED_DIVS = new Set([4, 8, 12, 16, 24, 32]); // 5,6,7は除去
  const beatMs = bpm > 0 ? 60000 / bpm : 0;
  const noteRefMs = ALL_DIVS.map(d => ({ d, ms: beatMs > 0 ? beatMs / (d / 4) : 0 }));
  // 上=速い(小さいms=32分)、下=遅い(大きいms=4分)
  // log: BPMから動的に min/max を決定 (32分*0.5 〜 4分*1.5)
  // linear: 呼び出し側から指定された linRange を使用
  const lastMs = noteRefMs.at(-1)?.ms ?? 0;
  const logMinMs = lastMs > 0 ? lastMs * 0.5 : 10;
  const logMaxMs = noteRefMs[0]?.ms > 0 ? noteRefMs[0].ms * 1.5
    : (intervals.length > 0 ? Math.max(...intervals.map(e => e.ms)) * 1.5 : 1000);
  const linMinMs = linRange.minMs;
  const linMaxMs = linRange.maxMs;

  // レイアウト
  // 上: PAD_T, 下: PAD_B(X軸ラベル), 左: CHART_PAD_L(Y軸ラベル)
  const PAD_T = 4;
  const PAD_B = 18;
  const plotX = CHART_PAD_L;      // バー描画開始X
  const plotH = h - PAD_T - PAD_B; // バー描画高さ

  // モードに応じた msToY: 上=速い(小さいms)、下=遅い(大きいms)
  const msToY = (ms: number) => {
    if (scaleMode === "linear") {
      const clamped = Math.max(linMinMs, Math.min(linMaxMs, ms));
      const ratio = (clamped - linMinMs) / (linMaxMs - linMinMs);
      return PAD_T + Math.round(ratio * plotH);
    }
    const clamped = Math.max(logMinMs, Math.min(logMaxMs, ms));
    const ratio = (Math.log(clamped) - Math.log(logMinMs)) / (Math.log(logMaxMs) - Math.log(logMinMs));
    return PAD_T + Math.round(ratio * plotH);
  };

  const count = intervals.length;

  // 平均の線を出しているか (間隔(ms) 表示で縦軸の範囲外にあるときは出さない)。
  // 出している間は、平均の線が読めるよう、Free の基準線を薄くする (guideDim)。
  // 入力の線・点は薄くしない
  const avgShown = avgLine !== null
    && (scaleMode !== "linear" || (avgLine.ms >= linMinMs && avgLine.ms <= linMaxMs));
  const guideDim = avgShown ? 0.4 : 1.0;
  // マウスを乗せている点 (ツールチップを出している点)。その点だけを濃く残し、
  // 他の点と線を薄くする (hoverDim)。「開始」の目印は点を持たないので対象外
  const hovered = hoverIdx !== null && hoverIdx >= 0 && hoverIdx < count && intervals[hoverIdx].ms !== 0
    ? hoverIdx : null;
  const hoverDim = hovered !== null ? 0.4 : 1.0;

  // Y軸リファレンスライン (ラベルは drawYAxisLabels に分離)
  if (scaleMode === "linear") {
    if (constantInfo === null || constantInfo.limitOnly || constantInfo.targetOnly || linMinMs === 0) {
      // 通常 linear (Sustain / Free の目標線あり / Constant の 0ms からの表示も同じ): tick はレンジに応じて適応的に
      const TICK_STEP_MS = pickTickStep(linMaxMs - linMinMs);
      const TICK_COLOR = "#888";
      const firstTick = Math.ceil(linMinMs / TICK_STEP_MS) * TICK_STEP_MS;
      for (let ms = firstTick; ms <= linMaxMs; ms += TICK_STEP_MS) {
        const y = msToY(ms);
        if (y < PAD_T || y > PAD_T + plotH) continue;
        ctx.strokeStyle = TICK_COLOR;
        if (ms === 0) {
          // 0 の線は下端のベースラインと同じ実線にする
          ctx.strokeStyle = "#555";
          ctx.lineWidth = 1;
          ctx.beginPath(); ctx.moveTo(plotX, y + 0.5); ctx.lineTo(w, y + 0.5); ctx.stroke();
          continue;
        }
        ctx.globalAlpha = 0.5;
        ctx.setLineDash([4, 3]);
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(plotX, y); ctx.lineTo(w, y); ctx.stroke();
        ctx.globalAlpha = 1.0;
        ctx.setLineDash([]);
      }
    }
    // Constant モードのフォーカス表示では通常 tick は省略 (上下限+目標の 3 本のみ描画)
  } else {
    // log: 音符区分リファレンスライン (lineのみ)
    for (const { d, ms } of noteRefMs) {
      if (ms <= 0) continue;
      const isLabeled = LABELED_DIVS.has(d);
      if (!isLabeled) continue;
      const y = msToY(ms);
      if (y < PAD_T || y > PAD_T + plotH) continue;
      ctx.strokeStyle = "#888";
      ctx.globalAlpha = 0.5;
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(plotX, y); ctx.lineTo(w, y); ctx.stroke();
      ctx.globalAlpha = 1.0;
      ctx.setLineDash([]);
    }
  }

  // Constant / Sustain: 許容範囲の外を薄く塗り、境目に細い線を引く。目標は黄の線 (Constant のみ)
  if (constantInfo) {
    const drawLine = (ms: number, color: string, dash: number[], width = 1.5) => {
      // 間隔(ms) 表示で縦軸の範囲外にあるときは、端に張り付かせず出さない
      if (scaleMode === "linear" && (ms < linMinMs || ms > linMaxMs)) return;
      const y = msToY(ms);
      if (y < PAD_T || y > PAD_T + plotH) return;
      ctx.strokeStyle = color;
      // 平均の線を出している間は、Free の基準線と同じく薄くする
      ctx.globalAlpha = 0.8 * guideDim;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.beginPath(); ctx.moveTo(plotX, y); ctx.lineTo(w, y); ctx.stroke();
      ctx.globalAlpha = 1.0;
      ctx.setLineDash([]);
    };
    // 許容範囲の外側。縦軸は下ほど間隔が長いので、上限より下が「遅すぎ」(赤)、下限より上が「速すぎ」(青)。
    // 色は判定の SLOW / FAST の文字と同じ。範囲の中は塗らず、点と線を読みやすいままにする。
    // 境目が縦軸の範囲外にあるときは、見えている側の全面を塗る (線は出さない)
    const drawZone = (ms: number, slow: boolean) => {
      const y = Math.min(PAD_T + plotH, Math.max(PAD_T, msToY(ms)));
      ctx.fillStyle = slow ? ZONE_SLOW_COLOR : ZONE_FAST_COLOR;
      ctx.globalAlpha = 0.16;
      if (slow) ctx.fillRect(plotX, y, w - plotX, PAD_T + plotH - y);
      else ctx.fillRect(plotX, PAD_T, w - plotX, y - PAD_T);
      ctx.globalAlpha = 1.0;
      drawLine(ms, slow ? ZONE_SLOW_COLOR : ZONE_FAST_COLOR, [], 1);
    };
    if (constantInfo.limitOnly) {
      // Sustain: 上限より遅い側だけ。点がこの範囲に入らなければ成功
      drawZone(constantInfo.targetMs, true);
    } else if (constantInfo.targetOnly) {
      // Free: 基準線の 1 本だけ。目標ではなく物差しなので、色は使わず白の細い実線にする
      // (点線の目盛りや、入力のグレーの太線とは、明るさと線種で見分ける)。
      // 間隔(ms) 表示で縦軸の範囲外にあるときは、端に張り付かせず出さない
      const inRange = scaleMode !== "linear"
        || (constantInfo.targetMs >= linMinMs && constantInfo.targetMs <= linMaxMs);
      if (inRange) {
        const y = msToY(constantInfo.targetMs) + 0.5;
        ctx.strokeStyle = "#e8e8e8";
        ctx.lineWidth = 1;
        ctx.globalAlpha = guideDim;
        ctx.beginPath(); ctx.moveTo(plotX, y); ctx.lineTo(w, y); ctx.stroke();
        ctx.globalAlpha = 1.0;
      }
    } else {
      // 下限より速い側 (青) と、上限より遅い側 (赤)
      drawZone(constantInfo.lowerMs, false);
      drawZone(constantInfo.upperMs, true);
      // 目標: 黄色実線 (一目で目立つように)
      drawLine(constantInfo.targetMs, "#ff3", []);
    }
  }

  // グラフ最下端 (X軸) のベースライン (上端の 0 の線と同じ色)
  ctx.strokeStyle = "#555";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(plotX, PAD_T + plotH + 0.5);
  ctx.lineTo(w, PAD_T + plotH + 0.5);
  ctx.stroke();

  // 入力の描画（左から並べる、最新が右端）
  // 主役の線は無彩色 (グレー) にして、意味のある色
  // (押し/引きの色、Constant の目標・許容ライン) だけが目立つようにする。
  // 折れ線で描く (入力 1 回ぶんの横幅 barW の中央に点を置く)。
  // - 主役: 全部の入力を順番につなぐ太いグレーの線 (全体の推移を見る)
  // - 補助: 押しだけ / 引きだけをそれぞれつなぐ、細く薄い色の線 (押し引きの片寄りに気づくため)。
  //   鍵盤には押し引きが無いので出さない
  // - 各入力の点: 押し / 引きの色 (鍵盤はレーンの色)
  // 間隔を持たない入力 (ms: 0 = 連続の 1 回目) は点を打たず、縦の細い線で「開始」を示す。
  // 線はそこで切る (Challenge 中に手を止めて入力し直した場合、前後をつながない)
  // 移動平均 (trend) のとき: 線は、その線に含める入力だけの直近 CHART_TREND_WINDOW 回ぶんの平均を通る
  // (押しの線なら押しの入力だけで数える)。線が切れるところ (開始の印など) で数え直し、
  // 回数が足りない間はそこまでの回数で平均する
  const pointX = (i: number) => plotX + i * barW + barW / 2;
  const makeAvg = () => {
    const recent: number[] = [];
    let sum = 0;
    return {
      reset: () => { recent.length = 0; sum = 0; },
      next: (v: number) => {
        if (!trend) return v;
        recent.push(v); sum += v;
        if (recent.length > CHART_TREND_WINDOW) sum -= recent.shift()!;
        return sum / recent.length;
      },
    };
  };
  const strokeRuns = (include: (e: IntervalEntry) => boolean) => {
    ctx.beginPath();
    let penDown = false;
    const avg = makeAvg();
    for (let i = 0; i < count; i++) {
      const e = intervals[i];
      if (e.ms === 0) { penDown = false; avg.reset(); continue; }
      if (!include(e)) continue;
      const x = pointX(i), y = msToY(avg.next(e.ms));
      if (penDown) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      penDown = true;
    }
    ctx.stroke();
  };
  ctx.lineJoin = "round";
  // 開始の目印
  for (let i = 0; i < count; i++) {
    if (intervals[i].ms !== 0) continue;
    ctx.fillStyle = laneAccentColor(intervals[i].lanes?.[0] ?? graphLaneId, intervals[i].dir, side);
    ctx.globalAlpha = 0.6;
    ctx.fillRect(Math.round(pointX(i)) - 1, PAD_T, 2, plotH);
    ctx.globalAlpha = 1.0;
  }
  // 強調する向き (押し平均 / 引き平均の行にマウスを乗せている間)。
  // その向きの線と点を濃く手前に出し、グレーの線と反対の向きは薄くする。鍵盤では無効
  const focus = graphLaneId === "SCR" && emphasisDir !== null ? (emphasisDir > 0 ? 1 : -1) : null;
  const isFocus = (dir: number) => focus !== null && (dir > 0) === (focus > 0);
  const strokeDir = (d: number, alpha: number, width: number) => {
    ctx.strokeStyle = laneAccentColor("SCR", d, side);
    ctx.globalAlpha = alpha * hoverDim;
    ctx.lineWidth = width;
    strokeRuns(e => (e.dir > 0) === (d > 0));
    ctx.globalAlpha = 1.0;
  };
  // 補助: 押し / 引きそれぞれの線 (強調中は、強調しない向きだけをここで薄く描く)
  if (graphLaneId === "SCR") {
    for (const d of [-1, 1]) {
      // 全体の平均の線を出している間 (「平均間隔」の行) は、全体の推移であるグレーの線を
      // 読ませたいので、向きごとの線は薄くする
      // 移動平均のときは、押し引きの差を読む線なので、点をつなぐときより濃く太くする
      if (focus === null) strokeDir(d, avgLine !== null ? 0.15 : trend ? 0.9 : 0.45, trend ? 1.5 : 1);
      else if (!isFocus(d)) strokeDir(d, 0.2, trend ? 1.5 : 1);
    }
  }
  // 鍵盤: 間隔の内訳の線を出すか。Constant のように縦軸を目標のまわりに拡大しているときは、
  // 線が範囲の外に出るので描かない。強調 (keyFocus) は「押下 平均 / 離し 平均」の行に乗せている間
  const showHold = graphLaneId !== "SCR" && graphLaneId !== ALL_LANES && !(scaleMode === "linear" && linMinMs > 0);
  const kFocus = showHold ? keyFocus : null;
  // 主役: 全部をつなぐ線 (強調中は薄くする)
  ctx.strokeStyle = "#707070";
  ctx.lineWidth = trend ? 2.5 : 2;
  ctx.globalAlpha = (focus === null && kFocus === null ? 1.0 : 0.3) * hoverDim;
  strokeRuns(() => true);
  ctx.globalAlpha = 1.0;
  // 鍵盤: 間隔の内訳を、間隔の線と同じ縦軸に重ねる。どちらも 0ms からの高さで描くので、
  // 片方が変わってももう片方の位置は動かない (傾向を別々に読める)。
  //   押している時間 = 実線 / 離している時間 = 点線。色はノーツの色。
  // 離した時刻を拾えなかった入力では線を切る。2 本が近い値だと交差するので、
  // 行に乗せている間はその線だけを濃くし、もう片方を薄くする
  if (showHold) {
    const strokeKey = (which: "hold" | "gap") => {
      const focused = kFocus === which;
      ctx.strokeStyle = laneAccentColor(graphLaneId, 0, side);
      ctx.lineWidth = trend ? 1.8 : 1.5;
      ctx.globalAlpha = (kFocus === null ? (which === "hold" ? 1.0 : 0.9) : focused ? 1.0 : 0.2) * hoverDim;
      ctx.setLineDash(which === "gap" ? (trend ? [4, 3] : [3, 3]) : []);
      ctx.beginPath();
      let penDown = false;
      const avg = makeAvg();
      for (let i = 0; i < count; i++) {
        const e = intervals[i];
        if (e.ms === 0 || e.holdMs === undefined) { penDown = false; avg.reset(); continue; }
        const x = pointX(i), y = msToY(avg.next(which === "hold" ? e.holdMs : e.ms - e.holdMs));
        if (penDown) ctx.lineTo(x, y); else ctx.moveTo(x, y);
        penDown = true;
      }
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1.0;
    };
    // 強調している線を後 (手前) に描く
    if (kFocus === "hold") { strokeKey("gap"); strokeKey("hold"); }
    else { strokeKey("hold"); strokeKey("gap"); }
  }
  // 強調中の向きの線は、グレーの線より手前に濃く描く
  if (focus !== null) strokeDir(focus, 1.0, trend ? 2 : 1.5);
  // 各入力の点。全体表示で 1 回ぶんの幅が狭いときは小さくする。
  // 強調中は、強調しない向きの点を先に薄く描き、強調する向きの点を最後に描く
  const pointR = barW >= 6 ? 2 : 1.2;
  for (const pass of focus === null ? [0] : [0, 1]) {
    for (let i = 0; i < count; i++) {
      const { ms, dir } = intervals[i];
      if (ms === 0) continue;
      if (focus !== null && isFocus(dir) !== (pass === 1)) continue;
      // 全レーンのときは、その入力のレーンの色。同時押しの点は一回り大きくする
      const entryLanes = intervals[i].lanes;
      ctx.fillStyle = laneAccentColor(entryLanes?.[0] ?? graphLaneId, dir, side);
      // 鍵盤の内訳の線を強調している間は、間隔の点もグレーの線と同じだけ薄くする
      ctx.globalAlpha = ((focus !== null && pass === 0) || kFocus !== null ? 0.3 : 1.0) * hoverDim;
      ctx.beginPath();
      ctx.arc(pointX(i), msToY(ms), entryLanes && entryLanes.length > 1 ? pointR + 1.5 : pointR, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1.0;
  // Constant / Sustain で FAILED になった点: 縦の線と、点を囲む輪で示す。FAILED のあとも入力を続けると
  // 点が増えていくので、どこで外れたかが後からでも分かるようにする。
  // 色は判定と同じ (速すぎ = FAST の青 / 遅すぎ = SLOW の赤)。Sustain は遅すぎだけなので常に赤
  if (failIdx !== null && failIdx < count && intervals[failIdx].ms !== 0) {
    const e = intervals[failIdx];
    const fx = pointX(failIdx), fy = msToY(e.ms);
    const color = constantInfo !== null && !constantInfo.limitOnly && e.ms < constantInfo.targetMs ? ZONE_FAST_COLOR : ZONE_SLOW_COLOR;
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.7 * hoverDim;
    ctx.fillRect(Math.round(fx - 0.5), PAD_T, 1, plotH);
    ctx.globalAlpha = 1.0;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(fx, fy, pointR + 3, 0, Math.PI * 2);
    ctx.stroke();
  }
  // マウスを乗せている点は、薄くした他の点の上に元の濃さで描き直す。
  // どの回かが下の軸まで追えるよう、点と同じ色の薄い縦線を先に引く
  if (hovered !== null) {
    const e = intervals[hovered];
    ctx.fillStyle = laneAccentColor(e.lanes?.[0] ?? graphLaneId, e.dir, side);
    ctx.globalAlpha = 0.35;
    ctx.fillRect(Math.round(pointX(hovered) - 0.5), PAD_T, 1, plotH);
    ctx.globalAlpha = 1.0;
    ctx.beginPath();
    ctx.arc(pointX(hovered), msToY(e.ms), pointR, 0, Math.PI * 2);
    ctx.fill();
  }
  // 平均の線 (数値欄の平均の行にマウスを乗せている間だけ)。点線で、一番手前に描く。
  // 色は呼び出し側が決める: 全体の平均は明るいグレー (入力の線と同じ無彩色の仲間。
  // 白の実線は Free の基準線)、押し / 引きの平均はその向きの色
  if (avgShown && avgLine !== null) {
    const y = msToY(avgLine.ms) + 0.5;
    ctx.strokeStyle = avgLine.color;
    ctx.lineWidth = 1;
    ctx.setLineDash([6, 3]);
    ctx.beginPath(); ctx.moveTo(plotX, y); ctx.lineTo(w, y); ctx.stroke();
    ctx.setLineDash([]);
  }

  // X軸ラベル（枚数）: 1, 10, 20, 30...
  // 入力の有無にかかわらず、表示範囲に入る枚数ぶんを最初から全部出す。
  // バーが細いとき (全体表示) はラベルが重ならないよう刻みを粗くする。
  ctx.fillStyle = "#aaa";
  ctx.font = "bold 11px monospace";
  ctx.textAlign = "center";
  const capacity = Math.max(count, Math.floor((w - plotX) / barW));
  const tickStep = [10, 20, 50, 100, 200, 500, 1000].find(s => s * barW >= 28) ?? 2000;
  const tickList = [1];
  for (let n = tickStep; n <= capacity; n += tickStep) tickList.push(n);
  // 目標回数の目印 (Constant / Sustain で回数を選んでいるとき)。
  // 目標の回数のバーの右端に縦線を引き、横軸にその回数を出す。バーがこの線に届けば CLEAR。
  // 色は Constant の目標ラインと同じ黄 (「目標」の意味の色)
  const goalCount = constantInfo?.goalCount ?? null;
  const goalLabelX = goalCount !== null ? plotX + (goalCount - 1) * barW + barW / 2 : null;
  if (goalCount !== null && goalLabelX !== null) {
    const gx = plotX + Math.round(goalCount * barW) - 0.5;
    ctx.strokeStyle = "#ff3";
    ctx.globalAlpha = 0.8;
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(gx, PAD_T); ctx.lineTo(gx, PAD_T + plotH + 4); ctx.stroke();
    ctx.globalAlpha = 1.0;
    ctx.fillStyle = "#ff3";
    ctx.fillText(String(goalCount), goalLabelX, h - 3);
    ctx.fillStyle = "#aaa";
  }
  for (const n of tickList) {
    const idx = n - 1;
    const x = plotX + idx * barW + barW / 2;
    // 目標回数のラベルと重なる目盛りは出さない
    if (goalLabelX !== null && Math.abs(x - goalLabelX) < 20) continue;
    ctx.strokeStyle = "#666";
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x, PAD_T + plotH); ctx.lineTo(x, PAD_T + plotH + 4); ctx.stroke();
    ctx.fillText(String(n), x, h - 3);
  }

  // チャレンジ範囲インジケータ（棒の下端に横線）
  if (challengeBarRange && count > 0 && challengeBarRange.endIdx > challengeBarRange.startIdx) {
    const si = Math.max(0, challengeBarRange.startIdx);
    const ei = Math.min(count, challengeBarRange.endIdx);
    if (ei > si) {
      const x1 = plotX + si * barW;
      const x2 = plotX + (ei - 1) * barW + barW;
      const ly = PAD_T + plotH - 1;
      ctx.fillStyle = "#e8e8e8"; // タイムラインの時間範囲の線と同じ白
      ctx.globalAlpha = 0.9;
      ctx.fillRect(x1, ly, x2 - x1, 2);
      ctx.globalAlpha = 1.0;
    }
  }
  // マウスを乗せている点の高さ (ツールチップを点に重ねないために呼び出し側で使う)
  return hovered !== null ? msToY(intervals[hovered].ms) : null;
}

// ---- 音符区分ヘルパー (lib/noteUtils.tsからimport) -------------------------

// ---- メインコンポーネント --------------------------------------------------

export default function App() {
  const canvasRef       = useRef<HTMLCanvasElement>(null);
  const ctxRef          = useRef<CanvasRenderingContext2D | null>(null);
  const channelsRef     = useRef<Channel[]>([]);
  const axisLastRef     = useRef<Map<string, number>>(new Map());
  const rafRef          = useRef<number>(0);
  const startRef        = useRef<number>(performance.now());

  type PlaybackMode = "live" | "paused" | "playing";
  const playbackRef = useRef<{ mode: PlaybackMode; viewMs: number; startedAt: number }>({
    mode: "live", viewMs: 0, startedAt: 0,
  });
  const dragRef  = useRef<{ startY: number; startViewMs: number } | null>(null);
  const pausedMaxMsRef = useRef<number | null>(null); // paused中に固定するスライダーmax
  const sliderRef = useRef<HTMLInputElement>(null);

  const [_channelCount, setChannelCount] = useState(0);
  const [mode, setMode] = useState<PlaybackMode>("live");

  // 設定値の state/ref は最初ハードコードのデフォルトで初期化。
  // 起動直後の useEffect で config.json から読み込んだ値で上書きされる。
  // グリッド設定
  const [gridMode, setGridMode] = useState<GridMode>("scr");
  const gridModeRef = useRef<GridMode>("scr");
  // bpm/scr モード時の補助線間隔 (4分/8分/16分)
  const [gridSub, setGridSub] = useState<4 | 8 | 16>(4);
  const gridSubRef = useRef<4 | 8 | 16>(4);
  const [bpm, setBpm] = useState(150);
  const bpmRef = useRef(150);
  const [bpmText, setBpmText] = useState("150");

  // 緑数字
  const [_greenNum, setGreenNum] = useState(GREEN_NUM_DEFAULT);
  const greenNumRef = useRef(GREEN_NUM_DEFAULT);
  // Pattern で間違えてから (またはそのあとの入力から)、入力履歴を止めるまでの時間。
  // 表示の速さによっては PATTERN_FREEZE_DELAY_MS が数 px にしかならないので、px でも下限を持つ
  const patternFreezeDelay = () => Math.max(PATTERN_FREEZE_DELAY_MS,
    PATTERN_FREEZE_MIN_PX * (greenNumRef.current * 1000 / 600) / (CANVAS_H - 1 - HEADER_H));
  const [greenNumText, setGreenNumText] = useState(String(GREEN_NUM_DEFAULT));

  // クラップ音 (発火タイミングは handleScrInput の入力判定 1 箇所に集約)
  // スクラッチを動かしたときの音の種類
  const [scratchSound, setScratchSound] = useState<ScratchSoundId>("clap");
  const scratchSoundRef = useRef<ScratchSoundId>("clap");
  // 種類を選んだ直後か (Rust へ渡し終えたら、その音を 1 回鳴らす)
  const scratchPreviewRef = useRef(false);
  // スクラッチと鍵盤の音の音量 (0〜1)
  const [soundVol, setSoundVol] = useState(1);
  // 鍵盤を押したときの音の種類 (入力の処理から読むので ref にも持つ)
  const [keySound, setKeySound] = useState<KeySoundId>("off");
  const keySoundRef = useRef<KeySoundId>("off");
  // お手本のクラップ: 今のモードの目標の間隔 (BPM × 刻み) でクラップ音を鳴らし、入力が始まったら止める。
  // 鳴らす間隔は描画ループで毎回決める。next = 次に鳴らす時刻 (止めている間は null) /
  // count = 今のひとまとまりで鳴らした回数 (GUIDE_CLAP_COUNT 回鳴らしたら間をあける)
  const [guideClapOn, setGuideClapOn] = useState(false);
  const guideClapOnRef = useRef(false);
  const guideClapRef = useRef<{ next: number | null; interval: number; count: number }>({ next: null, interval: 0, count: 0 });

  // メトロノーム
  const [metroOn, setMetroOn] = useState(false);
  const metroOnRef = useRef(false);
  const [metroDiv, setMetroDiv] = useState<4 | 8>(4);
  const metroDivRef = useRef<4 | 8>(4);
  const [metroVol, setMetroVol] = useState(0.5);
  const metroVolRef = useRef(0.5);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const metroNextBeatRef = useRef<number | null>(null);

  // 1P / 2P
  const [side, setSide] = useState<"1P" | "2P">("1P");
  const sideRef = useRef<"1P" | "2P">("1P");

  // SCR カウント・情報
  const [_scrCount, setScrCount] = useState(0);
  const scrCountRef     = useRef(0);
  const scrLastTimeRef  = useRef<number>(-Infinity);
  const scrLastDirRef   = useRef<number>(0);
  const scrLastEventTimeRef = useRef<number>(-Infinity); // SCRイベント毎に更新（カウント関係なく）

  // 表示用: 現 graphLane の入力情報 (旧 scrInfo を汎用化)。
  // SCR/KEY どちらでも graphLane に一致した入力でのみ更新される。
  const [inputInfo, setInputInfo] = useState<ScrInfo>({
    count: 0, intervalMs: null, estimatedBpm: null, offsetMs: null, noteDivision: null,
    avgIntervalMs: null, avgNoteDivision: null, avgNegMs: null, avgPosMs: null, avgHoldMs: null, avgGapMs: null,
  });
  const [inputActive, setInputActive] = useState(false);
  const scrIntervalHistRef  = useRef<number[]>([]);
  const scrPrevDirTimeRef   = useRef<number | null>(null);
  const scrOriginRef        = useRef<number>(-Infinity);
  // gridMode === "scr" 時の offsetMs 計算用。アプリ起動時は -Infinity、
  // 最初のスクラッチ (count 0→1) でセッション基点が設定される。
  const scrLastOriginRef    = useRef<number>(-Infinity);
  // SCR セッション履歴: 過去にスクラッチした各 run の origin/lastInput を保持し、
  // スクロールで過去に戻ったときも当時の小節線が描画されるように使う
  const scrSessionsRef      = useRef<Array<{ originMs: number; lastInputMs: number }>>([]);

  // 棒グラフ用: 直近INTERVAL_HISTORY件の間隔履歴
  const intervalHistoryRef = useRef<IntervalEntry[]>([]);
  const chartCanvasRef = useRef<HTMLCanvasElement>(null);
  const chartCtxRef    = useRef<CanvasRenderingContext2D | null>(null);
  const axisCanvasRef  = useRef<HTMLCanvasElement>(null);
  const axisCtxRef     = useRef<CanvasRenderingContext2D | null>(null);
  const chartContainerRef = useRef<HTMLDivElement>(null);
  const chartWidthRef = useRef(CHART_W);
  const [chartTooltip, setChartTooltip] = useState<{ x: number; y: number; entry: IntervalEntry; idx: number } | null>(null);

  // チャレンジモード
  // idle: Challenge モード以外 / ready: 入力待ち / running / done: 結果表示
  const [challengeState, setChallengeState] = useState<ChallengeState>("idle");
  const challengeStateRef = useRef<ChallengeState>("idle");
  const [challengeDuration, setChallengeDuration] = useState<number>(CHALLENGE_DURATION_DEFAULT);
  const challengeDurationRef = useRef<number>(CHALLENGE_DURATION_DEFAULT);
  // done 中、次の入力で新しい run を始めてよいか。
  // 終了直後は回し続けていても結果を残し (false)、一度手を止めると true になる。
  const [challengeArmed, setChallengeArmed] = useState(true);
  const challengeArmedRef = useRef(true);
  // 全レーン共通の直近入力時刻 (手を止めたかどうかの判定用)
  const lastInputEventRef = useRef<number>(-Infinity);
  const challengeStartRef = useRef(0);
  const challengeScrCountRef = useRef(0);
  const [challengeScrCount, setChallengeScrCount] = useState(0);
  const [challengeTimeLeft, setChallengeTimeLeft] = useState(0);
  const challengeIntervalsRef = useRef<IntervalEntry[]>([]);
  const challengeBarStartIdx = useRef(0);  // チャレンジ開始時のintervalHistory長
  const challengeBarEndIdx = useRef(0);    // チャレンジ終了時のintervalHistory長
  const challengeEndRef = useRef(0);       // チャレンジ終了時刻(nowMs)
  const [challengeResult, setChallengeResult] = useState<{
    count: number; duration: number; avgMs: number | null;
    noteDivision: number | null;
  } | null>(null);

  // キーコンフィグ (config 読み込みまでは空、async useEffect で上書き)
  // keyConfig / keyConfigRef は、今の側 (1P / 2P) の割り当て。両方ぶんは keyConfigsRef が持つ
  const [keyConfig, setKeyConfig] = useState<KeyConfig>({});
  const keyConfigRef    = useRef<KeyConfig>({});
  const keyConfigsRef   = useRef<KeyConfigs>({ "1P": {}, "2P": {} });
  const [showConfig, setShowConfig] = useState(false);
  // 「全クリア」を押して、確認を出している間 true
  const [confirmClear, setConfirmClear] = useState(false);
  // このアプリについて (About) のダイアログと、そこに出すバージョン (tauri.conf.json の値)
  const [showAbout, setShowAbout] = useState(false);
  const [appVersion, setAppVersion] = useState("");
  // 新しいバージョンのお知らせ。起動時に 1 回だけ GitHub の最新リリースを確認し、あればダイアログを出す
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [showUpdate, setShowUpdate] = useState(false);
  useEffect(() => {
    getVersion().then(async (v) => {
      setAppVersion(v);
      const info = await checkUpdate(v);
      if (info) { setUpdateInfo(info); setShowUpdate(true); }
    }).catch(() => {});
  }, []);
  const [assigningTarget, setAssigningTarget] = useState<string | null>(null);
  const assigningRef    = useRef<string | null>(null);
  // キー設定を開いている間の、入力中のレーン (SCR_NEG / SCR_POS / KEY1〜7)。入力中のボタンを光らせるのに使う
  const [activeLanes, setActiveLanes] = useState<Set<string>>(new Set());
  // キー設定 / 入力チェックを開いている間は、入力を練習側に流さず、ここにだけ覚える
  // (held = 押しているボタンのレーン、axis = 最後に動いた軸のレーンと時刻)
  const dialogHeldRef = useRef<Set<string>>(new Set());
  const dialogAxisRef = useRef<{ lane: string; at: number } | null>(null);
  // 鍵盤の順番入力 (1 鍵から 7 鍵まで、押した順に割り当てる) の間、この回で使ったボタンの一覧。していない間は null
  const seqRef = useRef<string[] | null>(null);
  const [seqActive, setSeqActive] = useState(false);
  // 一括設定を押して、コントローラーの入力を待っている間 true
  const [bulkWaiting, setBulkWaiting] = useState(false);
  const bulkRef = useRef(false);
  // コントローラーの枠 (設定に保存) と、今つながっているコントローラーの一覧。
  // 画面には出さない。割り当てたときに自動で作り、機器を差し替えたら自動で結び付け直す
  const controllersRef = useRef<(ControllerSlot | null)[]>([]);
  const connectedRef = useRef<ControllerInfo[]>([]);
  // 機器の ID → 枠の番号 (linkControllers の結果)。入力をどの枠のものとして扱うかに使う
  const slotOfDevRef = useRef<Map<string, number>>(new Map());
  // 最後に一覧を取り直した時刻 (知らない機器から入力が来たときの取り直しを、続けて行わないため)
  const lastListAtRef = useRef(0);

  // 入力チェック (届いている入力をそのまま表示する画面)。About から開く
  const [showInputMonitor, setShowInputMonitor] = useState(false);
  // 入力のハンドラーから見るための写し (開いている間は、入力を練習側に流さない)
  const showConfigRef = useRef(false);
  showConfigRef.current = showConfig;
  const showInputMonitorRef = useRef(false);
  showInputMonitorRef.current = showInputMonitor;

  // チャートスケール (linear = ms / log = 音符)
  const [chartScale, setChartScale] = useState<ChartScale>("linear");
  const chartScaleRef = useRef<ChartScale>("linear");
  // バーが表示幅を超えたときの見せ方 (scroll / fit) と、現在のバー 1 本の幅 (tooltip の当たり判定用)
  const [chartOverflow, setChartOverflow] = useState<ChartOverflow>("fit");
  const chartOverflowRef = useRef<ChartOverflow>("fit");
  const chartBarWRef = useRef<number>(CHART_BAR_W);
  // グラフの線の種類 (点をつなぐ / 移動平均)。描画ループから読むので ref にも持つ
  const [chartLine, setChartLine] = useState<ChartLine>("raw");
  const chartLineRef = useRef<ChartLine>("raw");
  // 縦軸の上限 (間隔(ms) 表示のとき。Constant は目標間隔まわりを自動拡大するので対象外)
  // "auto" = 入力に合わせて決める (effectiveChartMax を参照)
  const [chartMaxMs, setChartMaxMs] = useState<number | "auto">(CHART_MAX_MS_DEFAULT);
  const chartMaxMsRef = useRef<number | "auto">(CHART_MAX_MS_DEFAULT);
  // 今の縦軸の上限 (ms)。「自動」のときは 200ms から始めて、グラフに出ている間隔の最大が
  // 収まるところまで 50ms 刻みで広げる (上限 500ms)。グラフが新しい連続に切り替わると 200ms に戻る。
  // 描画ループからも呼ぶので ref だけを読む
  const effectiveChartMax = (): number => {
    const sel = chartMaxMsRef.current;
    if (sel !== "auto") return sel;
    let max = 0;
    for (const e of intervalHistoryRef.current) if (e.ms > max) max = e.ms;
    return Math.min(CHART_AUTO_MAX_MS, Math.max(CHART_AUTO_MIN_MS, Math.floor(max / CHART_AUTO_STEP_MS) * CHART_AUTO_STEP_MS + CHART_AUTO_STEP_MS));
  };
  // Constant / Sustain の縦軸: true = 目標や上限の線のまわりに拡大する (フォーカス) /
  // false = Free と同じく 0ms から chartMaxMs まで。Free / Challenge では使わない。
  // 保存はしない。モードを切り替えるたび (起動時も) フォーカスに戻す
  const [chartFocus, setChartFocus] = useState(true);
  const chartFocusRef = useRef(true);

  // 表示言語 (config 読み込みまではロケールから決めた値)
  const [lang, setLang] = useState<Lang>(detectLang);
  const t = useMemo(() => makeT(lang), [lang]);

  // ---- graphLane: グラフ・Input Info カードで表示するレーン ----
  // "SCR" または "KEY1"〜"KEY7"。SCR はリアルタイムでクラップ/スパン処理を続け
  // つつ、graphLane が指すレーンの入力だけが Input Info とグラフ棒履歴に反映される。
  // Challenge / Constant モード時は最初の入力で自動的にそのレーンへ切り替わる。
  const [graphLane, setGraphLane] = useState<string>("SCR");
  const graphLaneRef = useRef<string>("SCR");
  // Free でグラフのレーンを固定しているときの、そのレーン。null = 自動 (最後に入力したレーンを追う)。
  // Challenge / Constant / Sustain は常に自動検出なので使わない。保存はしない
  const [graphLanePin, setGraphLanePin] = useState<string | null>(null);
  const graphLanePinRef = useRef<string | null>(null);
  // graphLane が指すレーンの内部状態 (count / interval / 直前入力時刻 / 1セッション平均)
  const graphLaneCountRef = useRef(0);
  const graphLanePrevTimeRef = useRef<number | null>(null);
  const graphLaneLastEventTimeRef = useRef<number>(-Infinity);
  const graphLaneIntervalsRef = useRef<number[]>([]);
  // 向きごとの間隔の合計と件数 (押し / 引きの平均用)。graphLaneIntervalsRef と同じ範囲で集計する
  const graphLaneDirStatsRef = useRef({ negSum: 0, negN: 0, posSum: 0, posN: 0 });
  // 鍵盤の「押している時間 / 離している時間」の集計 (離した時刻を拾えた入力だけ)
  const graphLaneHoldStatsRef = useRef({ holdSum: 0, gapSum: 0, n: 0 });
  // 全レーンのとき: 今の 1 回 (同時押しのかたまり) の最初の時刻・含まれるレーン・ずれと、ずれの集計
  const graphLaneGroupRef = useRef<{ start: number; lanes: string[]; skew: number }>({ start: -Infinity, lanes: [], skew: 0 });
  const graphLaneSkewRef = useRef({ sum: 0, n: 0, max: 0 });
  // グラフのレーンの鍵盤を最後に離したときの、押していた時間 (ms)。次の押し始めで使って null に戻す
  const graphLaneLastHoldRef = useRef<number | null>(null);
  // 1枚目の方向 (SCR でのみ意味がある。KEY は 0)
  const graphLaneFirstDirRef = useRef(0);

  // ---- モードタブ ----
  const [appMode, setAppMode] = useState<AppMode>("free");
  const appModeRef = useRef<AppMode>("free");
  useEffect(() => { appModeRef.current = appMode; }, [appMode]);

  // Constant モードの設定 (音符 / 許容比率 / 目標枚数)。
  // 描画ループ (Y軸 range・許容ライン) からも参照するので、音符と許容比率は ref にも持つ。
  const [constantSettings, setConstantSettings] = useState<ConstantSettings>(CONSTANT_DEFAULTS);
  const constantNoteDivRef = useRef<ConstantNoteDiv>(CONSTANT_DEFAULTS.noteDiv);
  // 許容誤差は ms 指定だと BPM でも変わるので、設定ごと ref に持ち、使うときに割合に直す (resolveConstantRatio)
  const constantSettingsRef = useRef<ConstantSettings>(CONSTANT_DEFAULTS);
  // Sustain モードの設定 (間隔の上限 / 目標枚数)。ref は描画ループから読む用
  const [sustainSettings, setSustainSettings] = useState<SustainSettings>(SUSTAIN_DEFAULTS);
  // Pattern モード: 設定と、進行を持つエンジン (描画ループからも参照するので App が持つ)
  const [patternSettings, setPatternSettings] = useState<PatternSettings>(PATTERN_DEFAULTS);
  const patternEngineRef = useRef<PatternEngine | null>(null);
  if (patternEngineRef.current === null) patternEngineRef.current = new PatternEngine();
  const patternEngine = patternEngineRef.current;
  // Pattern: 過去の挑戦を見返しているときの、その回 (engine.history の添字)。見返していなければ null。
  // ref は描画ループ用で、その回の記録、お手本の欄に添える文、入力履歴を止めている時刻を持つ
  const [patternHist, setPatternHist] = useState<number | null>(null);
  // 入力履歴をさかのぼって見ている時刻にあたる挑戦 (engine.history の添字)。さかのぼっていなければ null。
  // グラフで、その回だけを濃く出すのに使う (履歴の ◀ ▶ で見返しているときと同じ見た目にする)
  const [patternViewIdx, setPatternViewIdx] = useState<number | null>(null);
  const patternViewIdxRef = useRef<number | null>(null);
  const patternHistRef = useRef<{ attempt: PatternAttempt; label: string; viewMs: number } | null>(null);
  // Pattern で間違えて終わったとき、入力履歴のレーンを止めた「間違えた時刻」(同じ終わりで 2 度止めないため)
  const patternFrozenAtRef = useRef<number | null>(null);
  // 「続行」で間違えて入力履歴を止めている間、止め始めたときの「間違えた時刻」(止めていなければ null)。
  // 同じ譜面を出し直したあとも、次の入力が来るまでは止めたままにする
  const patternRetryFrozenRef = useRef<number | null>(null);
  // その間、入力履歴に赤い枠で示す間違い (出し直したあとも、止めている間は出しておく)
  const patternRetryFailRef = useRef<PatternFail | null>(null);
  // 失敗の表示を出している間に続けて入力があったとき、入力履歴をこの時刻まで進めてから止め直す
  const patternFollowUntilRef = useRef<number | null>(null);
  // スタートボタンを押している間 true (押しながらスクラッチを回すと、Pattern のお手本をさかのぼる)
  const startHeldRef = useRef(false);
  const patternScrollAtRef = useRef(-Infinity);
  // Pattern のお手本を、段の単位でさかのぼる / 進める。入力履歴も、その段を入力した時刻へ一緒に動かす。
  // to には、今の位置 (入力し終えた段の数) から次の位置を返す関数を渡す
  const scrollPatternRow = (to: (pos: number) => number) => {
    const eng = patternEngine;
    if (eng.phase === "ready" || eng.phase === "countdown") return;
    const nowMs = performance.now() - startRef.current;
    const pb = playbackRef.current;
    const cur = pb.mode === "live" ? nowMs : pb.mode === "playing" ? pb.viewMs + (nowMs - pb.startedAt) : pb.viewMs;
    const pos = Math.max(0, Math.min(eng.maxRowPos, to(eng.rowPosAt(cur))));
    if (pausedMaxMsRef.current === null) pausedMaxMsRef.current = nowMs;
    playbackRef.current = { mode: "paused", viewMs: Math.min(nowMs, eng.timeOfRowPos(pos)), startedAt: 0 };
    setMode("paused");
  };
  // 動画と見比べる (Free)。欄を出している間はウィンドウの幅を広げる
  const [videoSettings, setVideoSettings] = useState<VideoSettings>(VIDEO_DEFAULTS);
  const showVideo = VIDEO_COMPARE_SHOWN && appMode === "free" && videoSettings.on;
  const videoShownRef = useRef(false);
  useEffect(() => {
    // 起動時に欄を出さない場合は、ウィンドウの大きさに触らない (手で変えた大きさを保つ)
    if (!showVideo && !videoShownRef.current) return;
    videoShownRef.current = showVideo;
    // アプリの外 (ブラウザー) で開いたときはウィンドウを操作できないので、失敗しても何もしない
    try {
      getCurrentWindow().setSize(new LogicalSize(showVideo ? 850 + VIDEO_W + 34 : 850, 930)).catch(() => {});
    } catch { /* 何もしない */ }
  }, [showVideo]);
  // お手本の欄に出す案内 (「入力で開始」)。描画ループから読むので ref にも持つ
  const patternPromptRef = useRef("");
  // 間違いの種類の呼び名 (お手本の欄の「MISS」に添える)
  const patternMissTextRef = useRef<Record<PatternMissKind, string>>({ extra: "", short: "", wrong: "", early: "", late: "" });
  const patternMissLabelRef = useRef({ clear: "", fail: "", failEnd: "", count: "", okCount: "" });
  const sustainSettingsRef = useRef<SustainSettings>(SUSTAIN_DEFAULTS);
  // 今のモードの目標回数 (Constant / Sustain で回数を選んでいるときだけ。∞ や他のモードは null)。
  // グラフの目印用に描画ループから読むので、描画のたびに最新値を入れる
  // Free モードの、グラフの目標線の刻み (n分)。null = なし。ref は描画ループから読む用
  const [freeTargetDiv, setFreeTargetDiv] = useState<number | null>(null);
  const freeTargetDivRef = useRef<number | null>(null);
  // グラフで強調する向き (押し平均 / 引き平均の行にマウスを乗せている間だけ dir の符号が入る)。
  // グラフは毎フレーム描き直すので、ref に入れるだけで反映される
  const chartEmphasisDirRef = useRef<number | null>(null);
  // 「平均間隔」の行にマウスを乗せている間、グラフに平均の線を出す。
  // 乗せている間も入力で平均は変わるので、値は描画のたびに最新を入れておく
  const chartAvgHoverRef = useRef(false);
  // 鍵盤の内訳の線のうち、強調するほう (「押下 平均 / 離し 平均」の行にマウスを乗せている間だけ入る)
  const chartKeyFocusRef = useRef<"hold" | "gap" | null>(null);
  // グラフでマウスを乗せている点の番号 (0 始まり)。ツールチップを出している間だけ入る
  const chartHoverIdxRef = useRef<number | null>(null);
  chartHoverIdxRef.current = chartTooltip ? chartTooltip.idx - 1 : null;
  // ツールチップの要素。大きさを測って、点に重ならず、グラフの表示範囲に収まる位置に置く。
  // 描画ループから毎フレーム呼ぶ (点の高さは描画のときに決まるので) ため、ref だけを読む。
  // 横: 点の右に離して置く (点を通る縦線に掛けない)。右に収まらないときは点の左に回す。
  // 縦: 点の上に離して置く (同じ高さに並ぶ隣の点に掛けない)。上に収まらないときは点の下に回す。
  //     「開始」の目印は点を持たないので、カーソルの位置を基準にする
  const chartTooltipRef = useRef<HTMLDivElement>(null);
  const chartTooltipPosRef = useRef(chartTooltip);
  chartTooltipPosRef.current = chartTooltip;
  const placeChartTooltip = (pointY: number | null) => {
    const el = chartTooltipRef.current;
    const cont = chartContainerRef.current;
    const tip = chartTooltipPosRef.current;
    if (!el || !cont || !tip) return;
    const tw = el.offsetWidth, th = el.offsetHeight;
    const px = tip.x - cont.scrollLeft;
    const right = px + 8;
    const left = right + tw <= cont.clientWidth ? right : Math.max(CHART_PAD_L, px - 8 - tw);
    const anchorY = pointY ?? tip.y;
    const above = anchorY - 10 - th;
    const top = above >= 0 ? above : Math.min(CHART_H - th, anchorY + (pointY !== null ? 10 : 18));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  };
  // ---- グラフとレーン (タイムライン) の連動 ----
  // グラフの点にマウスを乗せている間、レーンの表示をその入力が中央に来る位置へ一時的に動かす。
  // ここには動かす前の再生状態を入れておき、マウスを外したら戻す。クリックしたら捨てる (その位置で停止)
  const chartLinkSavedRef = useRef<{ pb: { mode: PlaybackMode; viewMs: number; startedAt: number }; pausedMax: number | null } | null>(null);
  // レーンの表示を、時刻 t の入力が中央に来る位置にする (停止状態)。
  // 最新の入力は「今」より先を表示できないので、中央より上に来る (目印の線で位置を示す)
  const previewTimelineAt = (t: number) => {
    const nowMs = performance.now() - startRef.current;
    if (chartLinkSavedRef.current === null) {
      chartLinkSavedRef.current = { pb: { ...playbackRef.current }, pausedMax: pausedMaxMsRef.current };
    }
    if (pausedMaxMsRef.current === null) pausedMaxMsRef.current = nowMs;
    const viewMs = Math.max(0, Math.min(nowMs, t + (greenNumRef.current * 1000 / 600) / 2));
    playbackRef.current = { mode: "paused", viewMs, startedAt: 0 };
  };
  // マウスを外したとき: レーンの表示を動かす前の状態に戻す
  const endTimelinePreview = () => {
    const saved = chartLinkSavedRef.current;
    if (saved === null) return;
    chartLinkSavedRef.current = null;
    playbackRef.current = saved.pb;
    pausedMaxMsRef.current = saved.pausedMax;
  };
  // クリックしたとき: 今の位置で停止したままにする
  const pinTimelinePreview = () => {
    if (chartLinkSavedRef.current === null) return;
    chartLinkSavedRef.current = null;
    setMode("paused");
  };
  // レーン側でノーツにマウスを乗せたとき: グラフの同じ点にツールチップを出し、見える位置までスクロールする
  const focusChartPoint = (idx: number | null) => {
    if (idx === null) {
      if (timelineHoverRef.current) { timelineHoverRef.current = false; setChartTooltip(null); }
      return;
    }
    const entry = intervalHistoryRef.current[idx];
    if (!entry) return;
    timelineHoverRef.current = true;
    const barW = chartBarWRef.current;
    const x = CHART_PAD_L + idx * barW + barW / 2;
    const cont = chartContainerRef.current;
    if (cont) {
      const margin = 24;
      if (x - cont.scrollLeft < CHART_PAD_L + margin) cont.scrollLeft = Math.max(0, x - CHART_PAD_L - margin);
      else if (x - cont.scrollLeft > cont.clientWidth - margin) cont.scrollLeft = x - cont.clientWidth + margin;
    }
    setChartTooltip(prev => prev && prev.idx === idx + 1 && prev.entry === entry ? prev : { x, y: CHART_H / 2, entry, idx: idx + 1 });
  };
  // ツールチップをレーン側から出しているあいだ true
  const timelineHoverRef = useRef(false);
  const focusChartPointRef = useRef(focusChartPoint);
  focusChartPointRef.current = focusChartPoint;
  const latestInfoRef = useRef(inputInfo);
  latestInfoRef.current = inputInfo;
  // 今グラフに出す平均の線 (描画ループから呼ぶので ref だけを読む)。
  // 「平均間隔」に乗せていれば全体の平均、「押し / 引き 平均」に乗せていればその向きの平均
  const currentAvgLine = (): ChartAvgLine | null => {
    const info = latestInfoRef.current;
    if (chartAvgHoverRef.current) {
      return info.avgIntervalMs !== null ? { ms: info.avgIntervalMs, color: "#c8c8c8" } : null;
    }
    const d = chartEmphasisDirRef.current;
    if (d !== null && graphLaneRef.current === "SCR") {
      const v = d < 0 ? info.avgNegMs : info.avgPosMs;
      return v !== null ? { ms: v, color: laneAccentColor("SCR", d, sideRef.current) } : null;
    }
    // 鍵盤: 「ON / OFF」に乗せていれば、その時間の平均 (色はノーツの色)
    const k = chartKeyFocusRef.current;
    if (k !== null && graphLaneRef.current !== "SCR") {
      const v = k === "hold" ? info.avgHoldMs : info.avgGapMs;
      return v !== null ? { ms: v, color: laneAccentColor(graphLaneRef.current, 0, sideRef.current) } : null;
    }
    return null;
  };
  // Constant / Sustain で FAILED になった入力 (グラフの履歴の要素そのもの)。グラフが新しい連続に
  // 切り替わると履歴から消えるので、印も自然に消える
  const chartFailEntryRef = useRef<IntervalEntry | null>(null);
  // 間隔の通知は履歴に足した直後に来るので、その時点の最後の要素が FAILED になった入力
  const markChartFail = useCallback(() => {
    chartFailEntryRef.current = intervalHistoryRef.current.at(-1) ?? null;
  }, []);
  const currentFailIdx = (): number | null => {
    const e = chartFailEntryRef.current;
    if (e === null) return null;
    const i = intervalHistoryRef.current.indexOf(e);
    return i >= 0 ? i : null;
  };
  // 縦軸の数字を最後に描いたときの平均の線 (変わったときだけ描き直す)
  const axisAvgKeyRef = useRef("");
  const goalCountRef = useRef<number | null>(null);
  goalCountRef.current = appMode === "constant" ? constantSettings.targetCount
    : appMode === "sustain" ? sustainSettings.targetCount
    : null;

  // チャレンジモード: 入力種別自動判別（"scr" | "key" | null=未確定）
  type ChallengeInputType = "scr" | "key" | null;
  const [challengeInputType, setChallengeInputType] = useState<ChallengeInputType>(null);
  const challengeInputTypeRef = useRef<ChallengeInputType>(null);
  // 連打モード用カウント（チャレンジ統合版）
  const challengeKeyCountRef = useRef(0);
  const [challengeKeyCount, setChallengeKeyCount] = useState(0);
  // Challenge で連打している鍵盤のレーン ID ("KEY3" など)。共有文で鍵盤の番号を出すのに使う
  const [challengeKeyLabel, setChallengeKeyLabel] = useState("");
  const challengeKeyLabelRef = useRef("");

  // Challenge を指定の状態に戻す (カウント・結果・入力種別を全てクリア)
  const resetChallenge = useCallback((state: "idle" | "ready") => {
    challengeStateRef.current = state;
    setChallengeState(state);
    challengeScrCountRef.current = 0;
    setChallengeScrCount(0);
    challengeKeyCountRef.current = 0;
    setChallengeKeyCount(0);
    challengeInputTypeRef.current = null;
    setChallengeInputType(null);
    challengeKeyLabelRef.current = "";
    setChallengeKeyLabel("");
    setChallengeResult(null);
    challengeArmedRef.current = true;
    setChallengeArmed(true);
  }, []);

  // Challenge モードに入った時点で「入力で開始」の状態にする (Start 操作は無い)。
  // 他モードでは idle にして、入力で Challenge が動かないようにする。
  useEffect(() => {
    resetChallenge(appMode === "challenge" ? "ready" : "idle");
  }, [appMode, resetChallenge]);

  // ---- 設定の永続化 (記録は一旦無効化) ----
  const [_appConfig, setAppConfig] = useState<AppConfig | null>(null);
  const configLoadedRef = useRef(false);

  // 日別カウント（メモリ内蓄積用）
  const dailyScratchCountRef = useRef(0);
  const dailyKeyPressCountRef = useRef(0);
  const lastFlushRef = useRef(Date.now());

  // 起動時: 設定ファイル読み込み
  useEffect(() => {
    if (configLoadedRef.current) return;
    configLoadedRef.current = true;
    (async () => {
      try {
        const config = await readConfig();
        setAppConfig(config);
        // 設定値をstateとrefに反映 (config が source of truth)
        keyConfigsRef.current = normalizeKeyConfigs(config.input.keyConfig);
        const cfgKey = keyConfigsRef.current[config.display.side === "2P" ? "2P" : "1P"];
        keyConfigRef.current = cfgKey;
        setKeyConfig(cfgKey);
        controllersRef.current = config.input.controllers ?? [];
        refreshControllers();
        bpmRef.current = config.tempo.bpm;
        setBpm(config.tempo.bpm);
        setBpmText(String(config.tempo.bpm));
        greenNumRef.current = config.display.greenNum;
        setGreenNum(config.display.greenNum);
        setGreenNumText(String(config.display.greenNum));
        gridModeRef.current = config.display.gridMode;
        setGridMode(config.display.gridMode);
        // 旧 config.json に gridSubdivision が無いケースのフォールバック (undefined → 4)
        const gs = config.display.gridSubdivision ?? 4;
        gridSubRef.current = gs;
        setGridSub(gs);
        metroOnRef.current = config.tempo.metronome.on;
        setMetroOn(config.tempo.metronome.on);
        metroDivRef.current = config.tempo.metronome.div;
        setMetroDiv(config.tempo.metronome.div);
        metroVolRef.current = config.tempo.metronome.vol;
        setMetroVol(config.tempo.metronome.vol);
        sideRef.current = config.display.side;
        setSide(config.display.side);
        // 既存の設定ファイルには無い項目。未設定なら、クラップ音の ON / OFF (前の設定) から決める
        scratchSoundRef.current = normalizeScratchSound(config.sound?.scratchSound, config.scratch.clapOn);
        setScratchSound(scratchSoundRef.current);
        // 既存の設定ファイルには無い項目。未設定なら最大 (今までと同じ大きさ)
        const savedVol = config.sound?.volume;
        if (typeof savedVol === "number" && savedVol >= 0 && savedVol <= 1) setSoundVol(savedVol);
        // 既存の設定ファイルには無い項目。未設定なら鳴らさない
        keySoundRef.current = normalizeKeySound(config.sound?.keySound);
        setKeySound(keySoundRef.current);
        // 既存の設定ファイルには無い項目。未設定なら鳴らさない
        if (config.scratch.guideClapOn === true) {
          guideClapOnRef.current = true;
          setGuideClapOn(true);
        }
        // 既存の設定ファイルには無い項目。未設定なら実測値 (点をつなぐ)
        if (config.display.chartLine === "raw" || config.display.chartLine === "trend") {
          chartLineRef.current = config.display.chartLine;
          setChartLine(config.display.chartLine);
        }
        if (config.display.chartOverflow === "scroll" || config.display.chartOverflow === "fit") {
          chartOverflowRef.current = config.display.chartOverflow;
          setChartOverflow(config.display.chartOverflow);
        }
        const savedMax = config.display.chartMaxMs === "auto" ? "auto" as const
          : CHART_MAX_MS_OPTIONS.find(v => v === config.display.chartMaxMs);
        if (savedMax !== undefined) {
          chartMaxMsRef.current = savedMax;
          setChartMaxMs(savedMax);
        }
        if (config.display.chartScale === "log" || config.display.chartScale === "linear") {
          chartScaleRef.current = config.display.chartScale;
          setChartScale(config.display.chartScale);
        }
        // 旧 config.json には language が無いので、その場合はロケールから決めた値のまま
        if (config.display.language === "ja" || config.display.language === "en") {
          setLang(config.display.language);
        }
        scrResetMsBaseRef.current = config.scratch.resetMs;
        setScrResetMsBase(config.scratch.resetMs);
        scrResetMsRef.current = config.scratch.resetMs;
        // Drill は一旦非表示にしているため drill 保存値は free に戻す
        setAppMode(config.modes.current === "drill" ? "free" : config.modes.current);
        const cs = normalizeConstantSettings(config.modes.constant);
        setConstantSettings(cs);
        constantNoteDivRef.current = cs.noteDiv;
        constantSettingsRef.current = cs;
        // 旧 config.json には free が無いので、その場合は目標線なし
        const savedTarget = FREE_TARGET_DIVS.find(d => d === config.modes.free?.targetNoteDiv) ?? null;
        setFreeTargetDiv(savedTarget);
        freeTargetDivRef.current = savedTarget;
        // 旧 config.json には sustain が無いので、その場合は既定値になる
        setPatternSettings(normalizePatternSettings(config.modes.pattern));
        setVideoSettings(normalizeVideoSettings(config.modes.video));
        const ss = normalizeSustainSettings(config.modes.sustain);
        setSustainSettings(ss);
        sustainSettingsRef.current = ss;
        const savedDur = CHALLENGE_DURATIONS.find(d => d === config.modes.challenge?.duration);
        if (savedDur !== undefined) {
          challengeDurationRef.current = savedDur;
          setChallengeDuration(savedDur);
        }
        if (config.tempo.metronome.on && !audioCtxRef.current) {
          audioCtxRef.current = new AudioContext();
          if (audioCtxRef.current.state === "suspended") audioCtxRef.current.resume();
        }
      } catch (err) {
        console.error("Config load failed:", err);
      }
      // 記録機能は一旦無効化 (UI 非表示 + ファイル書き出し停止)
    })();
  }, []);

  // 設定を保存するヘルパー (グループ単位で部分更新)。
  // 例: updateConfig("tempo", { bpm: 200 }) で tempo セクションだけマージ保存。
  type ConfigSection = "input" | "display" | "tempo" | "sound" | "scratch" | "modes";
  const updateConfig = useCallback(<K extends ConfigSection>(
    section: K,
    partial: Partial<AppConfig[K]>,
  ) => {
    setAppConfig(prev => {
      if (!prev) return prev;
      const updated: AppConfig = {
        ...prev,
        [section]: { ...prev[section], ...partial },
      };
      writeConfig(updated).catch(console.error);
      return updated;
    });
  }, []);

  // 鍵盤の音は Rust 側で鳴らすので、「どの入力がどの鍵盤か」を Rust へ伝える。
  // キー設定、1P / 2P、枠と機器の結び付きが変わるたびに呼ぶ。
  // 枠が決まっている割り当ては、その枠の機器ごとに 1 件ずつ送る (枠が無ければ、どの機器でもよい)
  const syncKeyBinds = useCallback(() => {
    const binds: { source: string; dev: string | null; id: string; lane: number }[] = [];
    KEY_SOUND_LANES.forEach((laneId, lane) => {
      const b = keyConfigRef.current[laneId];
      if (!b) return;
      if (b.slot === undefined) { binds.push({ source: b.source, dev: null, id: b.id, lane }); return; }
      for (const [dev, slot] of slotOfDevRef.current) {
        if (slot === b.slot) binds.push({ source: b.source, dev, id: b.id, lane });
      }
    });
    invoke("set_key_binds", { binds }).catch(() => {});
  }, []);

  // 今の側 (1P / 2P) の割り当てが変わったら、鍵盤の音の割り当ても送り直す
  useEffect(() => { syncKeyBinds(); }, [keyConfig, syncKeyBinds]);

  // 鍵盤の音の種類が変わったら、その音の波形を作って Rust へ渡す (「なし」なら空にする)
  useEffect(() => {
    let stale = false;
    renderKeySounds(keySound)
      .then(({ rate, sounds }) => { if (!stale) invoke("set_key_sound", { rate, sounds }).catch(() => {}); })
      .catch(() => {});
    return () => { stale = true; };
  }, [keySound]);

  // スクラッチの音を 1 回鳴らす (押し引きで高さが変わる種類は、押し → 引きの順に両方)。
  // 実際に鳴るのと同じ音にするため、Rust 側で鳴らす
  const previewScratchSound = useCallback(() => {
    const id = scratchSoundRef.current;
    if (id === "off") return;
    invoke("play_scratch_sound", { dir: 1 }).catch(() => {});
    if (scratchSoundHasDir(id)) setTimeout(() => { invoke("play_scratch_sound", { dir: -1 }).catch(() => {}); }, 220);
  }, []);

  // スクラッチの音の種類が変わったら、Rust へ渡す (合成する種類は、その波形も)。選んだ直後なら、渡し終えてから 1 回鳴らす
  useEffect(() => {
    let stale = false;
    renderScratchSounds(scratchSound)
      .then(({ clap, rate, sounds }) => stale ? undefined : invoke("set_scratch_sound", { clap, rate, sounds }))
      .then(() => {
        if (stale || !scratchPreviewRef.current) return;
        scratchPreviewRef.current = false;
        previewScratchSound();
      })
      .catch(() => {});
    return () => { stale = true; };
  }, [scratchSound, previewScratchSound]);

  // BPM を変える (Pattern の設定欄にある BPM の入力欄から呼ぶ。右カラムの BPM と同じ値)
  const applyBpm = useCallback((v: number) => {
    setBpm(v); bpmRef.current = v;
    setBpmText(String(v));
    metroNextBeatRef.current = null;
    updateConfig("tempo", { bpm: v });
  }, [updateConfig]);

  // 音量が変わったら、Rust 側で鳴らす音と、試し聞きの音の両方に反映する
  useEffect(() => {
    setKeySoundVolume(soundVol);
    invoke("set_sound_volume", { volume: soundVol }).catch(() => {});
  }, [soundVol]);

  // キー設定と枠を反映する (画面、入力の振り分け、設定ファイル)。cfg は今の側 (1P / 2P) の割り当て。
  // 使われなくなった枠を空にし、枠を今つながっている機器に結び付け直す。
  // save = false のときは、枠の中身が変わった場合 (自動の付け替えなど) だけ保存する
  const applyInput = useCallback((cfg: KeyConfig, slots: (ControllerSlot | null)[], save: boolean) => {
    const cfgs: KeyConfigs = { ...keyConfigsRef.current, [sideRef.current]: cfg };
    keyConfigsRef.current = cfgs;
    const pruned = pruneSlots(cfgs, slots);
    const linked = linkControllers(pruned, connectedRef.current);
    const slotsChanged = linked.changed || JSON.stringify(pruned) !== JSON.stringify(slots);
    keyConfigRef.current = cfg;
    setKeyConfig(cfg);
    controllersRef.current = linked.slots;
    slotOfDevRef.current = linked.map;
    syncKeyBinds();
    if (save || slotsChanged) updateConfig("input", { keyConfig: cfgs, controllers: linked.slots });
  }, [updateConfig, syncKeyBinds]);

  // つながっているコントローラーの一覧を取り直して、枠を結び付け直す
  const refreshControllers = useCallback(async () => {
    lastListAtRef.current = performance.now();
    try {
      const list = (await invoke<ControllerInfo[] | null>("list_controllers")) ?? [];
      connectedRef.current = list;
      applyInput(keyConfigRef.current, controllersRef.current, false);
    } catch (e) {
      console.error(e);
    }
  }, [applyInput]);

  // コントローラーが差された / 外されたら、一覧を取り直す
  useEffect(() => {
    const unlisten = listen("input-devices-changed", () => { refreshControllers(); });
    return () => { unlisten.then((f) => f()); };
  }, [refreshControllers]);

  // 記録を保存するヘルパー (一旦無効化: ファイル書き出しもメモリ更新もしない)。
  // 各 *Complete ハンドラ / flushDailyCounts は引き続きこれを呼ぶが内部で no-op。
  const saveRecords = useCallback((_updater: (prev: AppRecords) => AppRecords) => {
    // 無効化中。記録機能を復活させる場合はこの中身を元に戻す。
  }, []);

  // 日別カウントのflush
  const flushDailyCounts = useCallback(() => {
    if (dailyScratchCountRef.current === 0 && dailyKeyPressCountRef.current === 0) return;
    const today = new Date().toISOString().slice(0, 10);
    const scrDelta = dailyScratchCountRef.current;
    const keyDelta = dailyKeyPressCountRef.current;
    dailyScratchCountRef.current = 0;
    dailyKeyPressCountRef.current = 0;
    lastFlushRef.current = Date.now();
    saveRecords(prev => {
      const dc = { ...prev.dailyCounts };
      const existing = dc[today] ?? { totalScratches: 0, totalKeyPresses: 0 };
      dc[today] = {
        totalScratches: existing.totalScratches + scrDelta,
        totalKeyPresses: existing.totalKeyPresses + keyDelta,
      };
      return { ...prev, dailyCounts: dc };
    });
  }, [saveRecords]);

  // 30秒ごと + visibilitychangeでflush
  useEffect(() => {
    const interval = setInterval(flushDailyCounts, 30000);
    const onVisChange = () => { if (document.hidden) flushDailyCounts(); };
    document.addEventListener("visibilitychange", onVisChange);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisChange);
      flushDailyCounts();
    };
  }, [flushDailyCounts]);

  // ---- ドリルモード・連打モード用コールバックシステム (SCR 専用) ----
  const scratchResetCallbacks = useRef<Set<(finalCount: number, firstDir: number) => void>>(new Set());
  const scratchChangeCallbacks = useRef<Set<(count: number, dir: number) => void>>(new Set());
  const keyDownCallbacks = useRef<Set<(laneId: string) => void>>(new Set());
  const scrFirstDirRef = useRef(0);

  // ---- graphLane 汎用 callback (ConstantMode 等が利用) ----
  // anyInput: 任意レーンのカウント済み入力ごとに発火 (ready 状態の自動レーン検出用)
  // graphLaneInterval: 現 graphLane の 2 枚目以降の入力で interval 確定時に発火
  // graphLaneReset: 現 graphLane のセッションが timeout で終わったときに発火
  const anyInputCallbacks = useRef<Set<(laneId: string, nowJs: number) => void>>(new Set());
  const graphLaneIntervalCallbacks = useRef<Set<(intervalMs: number, dir: number) => void>>(new Set());
  const graphLaneResetCallbacks = useRef<Set<(finalCount: number) => void>>(new Set());

  // 連皿しきい値 (基本値、ユーザ設定。500/400/300)
  const [scrResetMsBase, setScrResetMsBase] = useState<number>(SCR_RESET_MS);
  const scrResetMsBaseRef = useRef<number>(SCR_RESET_MS);
  // SCR_RESET_MS 動的上書き用 (Constant モードで slow tempo を扱えるよう、target*2.5 等に上書き)
  const scrResetMsRef = useRef<number>(SCR_RESET_MS);
  const setScrResetMs = useCallback((ms: number | null) => {
    scrResetMsRef.current = ms ?? scrResetMsBaseRef.current;
  }, []);

  // scale / bpm / appMode / Constant 設定 が変わったら Y軸ラベル overlay を再描画
  useEffect(() => {
    if (axisCtxRef.current) {
      const ci = computeConstantInfo(appMode, bpm, constantSettings.noteDiv, resolveConstantRatio(constantSettings, bpm), resolveSustainLimitMs(sustainSettings, bpm), null, freeTargetDiv);
      const linRange = computeLinRange(ci, effectiveChartMax(), chartFocus);
      drawYAxisLabels(axisCtxRef.current, CHART_H, bpm, chartScale, linRange, ci, null);
      // 平均の線を出している最中なら、描画ループが次のフレームで数字を描き直す
      axisAvgKeyRef.current = "";
    }
  }, [chartScale, chartMaxMs, chartFocus, bpm, appMode, constantSettings, sustainSettings, freeTargetDiv]);

  // Constant の設定変更: state / 描画用 ref / config.json をまとめて更新
  const handleConstantSettingsChange = useCallback((s: ConstantSettings) => {
    setConstantSettings(s);
    constantNoteDivRef.current = s.noteDiv;
    constantSettingsRef.current = s;
    updateConfig("modes", {
      constant: { thresholdRatio: s.thresholdRatio, toleranceBy: s.toleranceBy, toleranceMs: s.toleranceMs, noteDivision: s.noteDiv, targetCount: s.targetCount },
    });
  }, [updateConfig]);

  // Sustain の設定変更: state / 描画用 ref / config.json をまとめて更新
  const handleSustainSettingsChange = useCallback((s: SustainSettings) => {
    setSustainSettings(s);
    sustainSettingsRef.current = s;
    updateConfig("modes", {
      sustain: { limitBy: s.limitBy, noteDivision: s.noteDiv, limitMs: s.limitMs, targetCount: s.targetCount },
    });
  }, [updateConfig]);

  // Pattern: 新しい譜面が始まったら、止めていた入力履歴のレーンをライブに戻す
  useEffect(() => {
    patternEngine.onStart = () => {
      if (playbackRef.current.mode === "live") return;
      chartLinkSavedRef.current = null;
      pausedMaxMsRef.current = null;
      playbackRef.current = { mode: "live", viewMs: performance.now() - startRef.current, startedAt: 0 };
      setMode("live");
    };
    return () => { patternEngine.onStart = () => {}; };
  }, [patternEngine]);

  const handlePatternSettingsChange = useCallback((s: PatternSettings) => {
    setPatternSettings(s);
    updateConfig("modes", { pattern: s });
  }, [updateConfig]);

  const handleVideoSettingsChange = useCallback((s: VideoSettings) => {
    setVideoSettings(s);
    updateConfig("modes", { video: s });
  }, [updateConfig]);
  // 動画と見比べる機能から、レーンの表示を動かす (指定の時刻から再生 / その場で止める) と、今の時刻
  const appNowMs = useCallback(() => performance.now() - startRef.current, []);
  const playTimelineFrom = useCallback((ms: number) => {
    const now = performance.now() - startRef.current;
    chartLinkSavedRef.current = null;
    pausedMaxMsRef.current = now;
    playbackRef.current = { mode: "playing", viewMs: ms, startedAt: now };
    setMode("playing");
  }, []);
  const pauseTimeline = useCallback(() => {
    const now = performance.now() - startRef.current;
    const pb = playbackRef.current;
    if (pb.mode !== "playing") return;
    playbackRef.current = { mode: "paused", viewMs: pb.viewMs + (now - pb.startedAt), startedAt: 0 };
    setMode("paused");
  }, []);

  const onScratchReset =useCallback((cb: (finalCount: number, firstDir: number) => void) => {
    scratchResetCallbacks.current.add(cb);
  }, []);
  const offScratchReset = useCallback((cb: (finalCount: number, firstDir: number) => void) => {
    scratchResetCallbacks.current.delete(cb);
  }, []);
  const onScratchChange = useCallback((cb: (count: number, dir: number) => void) => {
    scratchChangeCallbacks.current.add(cb);
  }, []);
  const offScratchChange = useCallback((cb: (count: number, dir: number) => void) => {
    scratchChangeCallbacks.current.delete(cb);
  }, []);
  // ---- graphLane callback 購読 API ----
  const onAnyInput = useCallback((cb: (laneId: string, nowJs: number) => void) => {
    anyInputCallbacks.current.add(cb);
  }, []);
  const offAnyInput = useCallback((cb: (laneId: string, nowJs: number) => void) => {
    anyInputCallbacks.current.delete(cb);
  }, []);
  const onGraphLaneInterval = useCallback((cb: (intervalMs: number, dir: number) => void) => {
    graphLaneIntervalCallbacks.current.add(cb);
  }, []);
  const offGraphLaneInterval = useCallback((cb: (intervalMs: number, dir: number) => void) => {
    graphLaneIntervalCallbacks.current.delete(cb);
  }, []);
  const onGraphLaneReset = useCallback((cb: (finalCount: number) => void) => {
    graphLaneResetCallbacks.current.add(cb);
  }, []);
  const offGraphLaneReset = useCallback((cb: (finalCount: number) => void) => {
    graphLaneResetCallbacks.current.delete(cb);
  }, []);

  // graphLane を切り替える (内部状態と intervalHistory をリセット)
  const switchGraphLane = useCallback((laneId: string) => {
    if (graphLaneRef.current === laneId) return;
    graphLaneRef.current = laneId;
    setGraphLane(laneId);
    graphLaneCountRef.current = 0;
    graphLanePrevTimeRef.current = null;
    graphLaneLastEventTimeRef.current = -Infinity;
    graphLaneIntervalsRef.current = [];
    graphLaneFirstDirRef.current = 0;
    graphLaneLastHoldRef.current = null;
    intervalHistoryRef.current = [];
    challengeBarStartIdx.current = 0;
    challengeBarEndIdx.current = 0;
    setInputInfo({
      count: 0, intervalMs: null, estimatedBpm: null, offsetMs: null,
      noteDivision: null, avgIntervalMs: null, avgNoteDivision: null, avgNegMs: null, avgPosMs: null, avgHoldMs: null, avgGapMs: null,
    });
    setInputActive(false);
  }, []);

  // ---- 記録完了ハンドラ ----
  const handleChallengeComplete = useCallback((record: ChallengeRecord) => {
    saveRecords(prev => ({
      ...prev,
      challengeRecords: [...prev.challengeRecords, record],
    }));
  }, [saveRecords]);

  const handleDrillComplete = useCallback((result: DrillResult) => {
    saveRecords(prev => ({
      ...prev,
      drillRecords: [...prev.drillRecords, result],
    }));
  }, [saveRecords]);

  const handleRapidPressComplete = useCallback((result: RapidPressResult) => {
    saveRecords(prev => ({
      ...prev,
      rapidPressRecords: [...prev.rapidPressRecords, result],
    }));
  }, [saveRecords]);

  const handleConstantComplete = useCallback((result: ConstantResult) => {
    saveRecords(prev => ({
      ...prev,
      constantRecords: [...prev.constantRecords, result],
    }));
  }, [saveRecords]);

  // Rust 側の時計 (入力イベントの t) と画面側の時計 (起動からの ms) のずれ。
  // 画面側の時刻 = t + このずれ。起動時に now_ms を何度か呼び、往復が一番短かった回の中間の時刻で見積もる。
  // 見積もる前に入力が来たときは、その入力が届いた時刻で仮に決める (入力のたびに、大きすぎれば詰める)
  const clockOffsetRef = useRef<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      let bestRtt = Infinity;
      for (let i = 0; i < 8 && !cancelled; i++) {
        const t0 = performance.now();
        const rustNow = await invoke<number>("now_ms").catch(() => null);
        const t1 = performance.now();
        if (rustNow === null) return;
        if (t1 - t0 < bestRtt) {
          bestRtt = t1 - t0;
          const offset = (t0 + t1) / 2 - startRef.current - rustNow;
          // 入力から決めた値のほうが小さければ (= より正確なら) そちらを残す
          if (clockOffsetRef.current === null || offset < clockOffsetRef.current) clockOffsetRef.current = offset;
        }
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // チャンネル取得/作成
  const getOrCreateChannel = useRef((source: string, id: string, kind: "button" | "axis"): Channel => {
    const key = `${source}:${id}`;
    let ch = channelsRef.current.find((c) => `${c.source}:${c.id}` === key);
    if (!ch) {
      ch = { id, source, kind, spans: [] };
      channelsRef.current.push(ch);
      setChannelCount(channelsRef.current.length);
    }
    return ch;
  }).current;

  // イベント受信
  useEffect(() => {
    const unlisten = listen<InputEvent>("input-event", (e) => {
      const ev = e.payload;
      // 入力の時刻は、Rust 側で入力を検知した時刻 (ev.t) を画面側の時計に直して使う。
      // 画面に届いた時刻 (arrive) には Rust からの受け渡しの揺れが乗るので、間隔の計算には使わない。
      // 届いた時刻より後にはなり得ないので、ずれの見積もりが大きすぎたらここで詰める
      const arrive = performance.now() - startRef.current;
      if (clockOffsetRef.current === null || ev.t + clockOffsetRef.current > arrive) {
        clockOffsetRef.current = arrive - ev.t;
      }
      const nowJs = ev.t + clockOffsetRef.current;

      // 一覧に無い機器から入力が来たら、一覧を取り直す (抜き差しの通知を取りこぼしたときの保険)
      const dev = ev.source === "hid" ? ev.dev : undefined;
      if (dev && !connectedRef.current.some((c) => c.key === dev) && performance.now() - lastListAtRef.current > 1000) {
        refreshControllers();
      }

      // 入力はウィンドウにフォーカスが無くても届くので、フォーカスが無い間の入力は受け付けない
      // (ほかのアプリを操作している間の入力で、練習が進んだり履歴に残ったりしないように)。
      // 離した入力だけは通す (押したままほかのアプリへ移って離したとき、押しっぱなしの扱いが残らないように)
      if (!document.hasFocus() && ev.kind !== "ButtonUp") return;

      // 機器の枠の番号を返す。まだ枠に無い機器なら、空いている枠に入れる (slots は入れたあとの枠)。
      // replaced: 今の側の割り当てのうち、これから置き換えるレーン (そのレーンだけが使っている枠は空きとみなす)
      const slotFor = (devKey: string, replaced: (lane: string) => boolean) => {
        let slots = controllersRef.current;
        let slot = slotOfDevRef.current.get(devKey);
        if (slot === undefined) {
          const used = new Set<number>();
          for (const [s, cfg] of Object.entries(keyConfigsRef.current)) {
            for (const [lane, b] of Object.entries(cfg)) {
              if (s === sideRef.current && replaced(lane)) continue;
              if (b && b.slot !== undefined) used.add(b.slot);
            }
          }
          slots = slots.slice();
          slot = 0;
          while (used.has(slot)) slot += 1;
          slots[slot] = connectedRef.current.find((c) => c.key === devKey) ?? { key: devKey, vid: 0, pid: 0, name: "" };
          for (let i = 0; i < slots.length; i++) if (slots[i] === undefined) slots[i] = null;
        }
        return { slot, slots };
      };

      // 一括設定の入力待ち: 最初に入力が来たコントローラーの、ボタン 1〜7 と X 軸をまとめて割り当てる。
      // 皿の向きは beatmania IIDX controller premium model に合わせてある (↷ が X−、↶ が X+)。
      // 並びや向きが違う機器は、このあと個別に設定し直してもらう
      if (bulkRef.current) {
        if (!document.hasFocus()) return;
        if (!dev || ev.kind === "ButtonUp") return;
        const { slot, slots } = slotFor(dev, () => true);
        const cfg: KeyConfig = {
          SCR_NEG: { source: "hid", id: "X", direction: 1, slot },
          SCR_POS: { source: "hid", id: "X", direction: -1, slot },
        };
        for (let i = 1; i <= 7; i++) cfg[`KEY${i}`] = { source: "hid", id: `Button${i}`, slot };
        bulkRef.current = false;
        setBulkWaiting(false);
        applyInput(cfg, slots, true);
        return;
      }

      if (assigningRef.current !== null) {
        // 入力はウィンドウにフォーカスが無くても届くので、割り当てはフォーカスがある間だけ受け付ける
        // (ほかのアプリを操作している間の入力で割り当てが変わらないように)
        if (!document.hasFocus()) return;
        if (ev.kind === "ButtonUp") return;
        const target = assigningRef.current;
        // スタートボタンにはボタンだけを割り当てる (軸は受け付けない)
        if (target === "START" && ev.kind !== "ButtonDown") return;
        // 鍵盤の順番入力の間: ボタンだけを受け付ける (スクラッチの軸は無視)。
        // この順番入力の中で既に使ったボタンも無視する (押し間違いや二重反応で、前のレーンが外れないように)
        const seq = seqRef.current;
        if (seq) {
          if (ev.kind !== "ButtonDown") return;
          const sig = `${ev.source}:${ev.dev ?? ""}:${ev.id}`;
          if (seq.includes(sig)) return;
          seq.push(sig);
        }
        // コントローラーの入力は、その機器の枠に結び付ける
        let slots = controllersRef.current;
        let slot: number | undefined;
        if (dev) ({ slot, slots } = slotFor(dev, (lane) => lane === target));
        const binding: Binding = {
          source: ev.source,
          id: ev.id,
          ...(ev.kind === "AxisMove" ? { direction: ev.direction } : {}),
          ...(slot !== undefined ? { slot } : {}),
        };
        // 同じ入力を使っていたほかのレーンからは外す (1 つの入力は 1 つのレーンだけ。
        // 重なっていると、先に見つかった片方のレーンしか反応しない)。
        // 軸は向きが違えば別の入力。枠の無い割り当ては、どの機器の入力でも効くので同じとみなす
        const sameInput = (b: Binding) =>
          b.source === binding.source && b.id === binding.id && b.direction === binding.direction
          && (b.slot === undefined || binding.slot === undefined || b.slot === binding.slot);
        const newCfg: KeyConfig = { ...keyConfigRef.current };
        for (const [lane, b] of Object.entries(newCfg)) {
          if (lane !== target && b && sameInput(b)) newCfg[lane] = null;
        }
        newCfg[target] = binding;
        applyInput(newCfg, slots, true);
        // 順番入力の間は、次の鍵盤の入力待ちへ進む。7 鍵まで入れたら終わる
        const next = seq ? KEY_SEQ[KEY_SEQ.indexOf(target) + 1] : undefined;
        if (next) {
          assigningRef.current = next;
          setAssigningTarget(next);
          return;
        }
        seqRef.current = null;
        setSeqActive(false);
        // 1 つ割り当てたら入力待ちを終える (続けて別の入力をして、割り当てが変わってしまわないように)
        assigningRef.current = null;
        setAssigningTarget(null);
        return;
      }

      const resolved = resolveChannel(keyConfigRef.current, ev, slotOfDevRef.current);
      if (resolved === null) return;

      // キー設定 / 入力チェックを開いている間の入力は、練習の入力として扱わない
      // (レーンに出さない、回数に数えない、音を鳴らさない、モードを進めない)。
      // キー設定の「入力中のボタンを光らせる」ために、どのレーンが入力中かだけを覚える。
      // 離した (ButtonUp) だけは通す: 開く前から押していたボタンの表示を、開いている間に閉じるため
      if (showConfigRef.current || showInputMonitorRef.current) {
        const lane = resolved.laneId === "SCR" ? (resolved.direction === 1 ? "SCR_POS" : "SCR_NEG") : resolved.laneId;
        if (ev.kind === "ButtonDown") dialogHeldRef.current.add(lane);
        else if (ev.kind === "ButtonUp") dialogHeldRef.current.delete(lane);
        else dialogAxisRef.current = { lane, at: performance.now() };
        if (ev.kind !== "ButtonUp") return;
      }

      // スタートボタンは練習の入力にしない。押しているかどうかだけを覚える
      if (resolved.laneId === "START") {
        if (ev.kind !== "AxisMove") startHeldRef.current = ev.kind === "ButtonDown";
        return;
      }
      // Pattern: スタートボタンを押しながらスクラッチを回すと、お手本を 1 段ずつさかのぼる / 進める
      // (↶ で過去へ、↷ で先へ)。回している間、一定の間隔で 1 段ずつ動かす。この間の皿は練習の入力にしない
      if (startHeldRef.current && appModeRef.current === "pattern" && resolved.laneId === "SCR" && ev.kind === "AxisMove") {
        if (nowJs - patternScrollAtRef.current >= PATTERN_SCROLL_STEP_MS) {
          patternScrollAtRef.current = nowJs;
          const d = resolved.direction === 1 ? 1 : -1;
          scrollPatternRow(pos => pos + d);
        }
        return;
      }

      // 過去を表示している (停止 / 再生) 間に入力が来たら、ライブ表示に戻す。
      // グラフの点に乗せてレーンを一時的に動かしている間も同じ (戻す先の状態も捨てる)
      // Pattern の結果を表示している間は戻さない (間違えた瞬間で止めたレーンを、続けて押した入力で流さないため)。
      // 新しい譜面が始まったときに、エンジンの onStart で戻す。
      // 「続行」で失敗の表示を出している間も戻さない。その間の入力は、描画ループが入力履歴を
      // その入力の少しあとまで進めてから止め直す (勢いで押した分も見えるように)。
      // 同じ譜面を出し直したあとは、次の入力でここを通ってライブに戻る。
      // 入力があるまで待つ設定で、手を止めたあとの入力 (= やり直しの 1 個目の入力) も、ここでライブに戻す
      // Pattern で過去の挑戦を見返している間に入力が来たら、見返すのをやめて今の画面に戻す
      if (ev.kind !== "ButtonUp" && patternHistRef.current !== null) leavePatternHist();
      const patternMissShown = appModeRef.current === "pattern"
        && patternEngine.retryView !== null && !patternEngine.resumesOn(nowJs);
      // ジャリの時間切れのあと、そのまま押し続けている分も同じように入力履歴に出す (結果を表示している間も)
      const patternOvertime = appModeRef.current === "pattern" && patternEngine.overtimeOn(nowJs);
      // 間違えて終わったあと、勢いで押した分も同じ (次の挑戦が始まる入力は除く)。最後に押した所まで見えるようにする
      const patternFailedShown = appModeRef.current === "pattern" && patternEngine.failedAt !== null && !patternEngine.restartsOn(nowJs);
      if (ev.kind !== "ButtonUp" && (patternMissShown || patternOvertime || patternFailedShown)) {
        patternFollowUntilRef.current = nowJs + patternFreezeDelay();
      }
      if (ev.kind !== "ButtonUp" && playbackRef.current.mode !== "live"
        && !(appModeRef.current === "pattern" && patternEngine.phase === "done") && !patternMissShown) {
        chartLinkSavedRef.current = null;
        pausedMaxMsRef.current = null;
        playbackRef.current = { mode: "live", viewMs: nowJs, startedAt: 0 };
        setMode("live");
      }

      // Challenge: 結果表示中 (done) でも、一度手を止めたあとの入力なら新しい run を始める。
      // ready に戻すだけで、running への遷移は直後の ready 判定に任せる。
      const rearmChallenge = () => {
        if (challengeStateRef.current === "done" && challengeArmedRef.current) resetChallenge("ready");
      };

      // graphLane 入力処理 (任意レーン汎用、Input Info / 棒グラフ / Constant
      // モード用 callback を更新)。laneId が現 graphLane と一致した入力でのみ
      // 状態更新を行う。
      const handleGraphLaneInput = (laneId: string, dir: number) => {
        const all = graphLaneRef.current === ALL_LANES;
        if (!all && laneId !== graphLaneRef.current) return;

        // 全レーン: 直前の入力とほぼ同時に来た別のレーンの入力は、同じ 1 回 (同時押し) にまとめる。
        // 間隔は最初の入力の時刻で数え、最後の入力までのずれを別に記録する
        if (all && graphLaneCountRef.current > 0) {
          const g = graphLaneGroupRef.current;
          const ints = graphLaneIntervalsRef.current;
          const avg = ints.length > 0 ? ints.reduce((s, v) => s + v, 0) / ints.length : null;
          if (nowJs - g.start <= chordWindowMs(avg) && !g.lanes.includes(laneId)) {
            const sk = graphLaneSkewRef.current;
            const skew = roundMs(nowJs - g.start);
            if (g.lanes.length === 1) sk.n += 1; else sk.sum -= g.skew;
            sk.sum += skew;
            sk.max = Math.max(sk.max, skew);
            g.lanes.push(laneId);
            g.skew = skew;
            graphLaneLastEventTimeRef.current = nowJs;
            const hist = intervalHistoryRef.current;
            const lastEntry = hist[hist.length - 1];
            if (lastEntry) intervalHistoryRef.current = [...hist.slice(0, -1), { ...lastEntry, lanes: [...g.lanes], skewMs: skew }];
            setInputInfo(prev => ({ ...prev, avgSkewMs: roundMs(sk.sum / sk.n), maxSkewMs: sk.max }));
            return;
          }
        }
        if (all) graphLaneGroupRef.current = { start: nowJs, lanes: [laneId], skew: 0 };
        // 全レーンのときは、どのレーンの入力かを点に持たせる (点の色とツールチップに使う)
        const extra = all ? { lanes: [laneId] } : {};

        // graphLane の "last event time" は session reset 判定に使うので毎回更新
        const prevInputTime = graphLanePrevTimeRef.current;
        graphLaneLastEventTimeRef.current = nowJs;
        // 前の入力を押していた時間 (鍵盤だけ。離す前に次が来たときは null)
        const prevHoldMs = graphLaneLastHoldRef.current;
        graphLaneLastHoldRef.current = null;

        // セッション開始 (graphLaneCount 0→1)
        if (graphLaneCountRef.current === 0) {
          graphLaneFirstDirRef.current = dir;
          graphLaneIntervalsRef.current = [];
          graphLaneDirStatsRef.current = { negSum: 0, negN: 0, posSum: 0, posN: 0 };
          graphLaneHoldStatsRef.current = { holdSum: 0, gapSum: 0, n: 0 };
          graphLaneSkewRef.current = { sum: 0, n: 0, max: 0 };
          if (challengeStateRef.current !== "running") {
            intervalHistoryRef.current = [{ ms: 0, dir, t: nowJs, ...extra }];
            challengeBarStartIdx.current = 0;
            challengeBarEndIdx.current = 0;
          } else {
            intervalHistoryRef.current = [...intervalHistoryRef.current, { ms: 0, dir, t: nowJs, ...extra }];
          }
        }
        graphLaneCountRef.current += 1;

        // チャレンジモード: ready→running 時に graphLane の bar range 開始位置を記録
        const addedDummy = graphLaneCountRef.current === 1;
        if (challengeStateRef.current === "running") {
          challengeBarEndIdx.current = intervalHistoryRef.current.length;
        }

        let intervalMs: number | null = null;
        let estimatedBpm: number | null = null;
        let offsetMs: number | null = null;
        let noteDivision: number | null = null;
        let avgIntervalMs: number | null = null;
        let avgNoteDivision: number | null = null;

        if (graphLaneCountRef.current >= 2 && prevInputTime !== null && isFinite(prevInputTime)) {
          // 間隔は小数第 1 位まで (グラフ・判定・表示のすべてがこの値を使う)
          intervalMs = roundMs(nowJs - prevInputTime);

          // 鍵盤: 間隔のうち、前の入力を押していた時間。間隔は JS の時刻、押していた時間は
          // Rust の時刻から出していて僅かにずれるので、間隔を超えないようにする
          const holdMs = laneId !== "SCR" && prevHoldMs !== null && prevHoldMs > 0
            ? Math.min(intervalMs, roundMs(prevHoldMs)) : undefined;
          intervalHistoryRef.current = [
            ...intervalHistoryRef.current,
            holdMs !== undefined ? { ms: intervalMs, dir, holdMs, t: nowJs } : { ms: intervalMs, dir, t: nowJs, ...extra },
          ];
          if (holdMs !== undefined) {
            const hs = graphLaneHoldStatsRef.current;
            hs.holdSum += holdMs; hs.gapSum += intervalMs - holdMs; hs.n += 1;
          }
          if (challengeStateRef.current === "running") {
            challengeIntervalsRef.current.push({ ms: intervalMs, dir });
            challengeBarEndIdx.current = intervalHistoryRef.current.length;
          }

          graphLaneIntervalsRef.current.push(intervalMs);
          const sum = graphLaneIntervalsRef.current.reduce((s, v) => s + v, 0);
          avgIntervalMs = roundMs(sum / graphLaneIntervalsRef.current.length);
          const ds = graphLaneDirStatsRef.current;
          if (dir < 0) { ds.negSum += intervalMs; ds.negN += 1; }
          else if (dir > 0) { ds.posSum += intervalMs; ds.posN += 1; }

          for (const cb of graphLaneIntervalCallbacks.current) cb(intervalMs, dir);

          // BPM 推定: SCR のみ (1 拍 = 2 スクラッチの 2:1 比率を使うため)
          if (laneId === "SCR") {
            const elapsedMs = nowJs - scrOriginRef.current;
            if (elapsedMs > 0) {
              estimatedBpm = Math.floor((graphLaneCountRef.current / 2) / (elapsedMs / 60000));
            }
          }

          // 拍ズレ計算: BPM グリッドモードなら任意レーンで OK、SCR グリッドモードは
          // SCR のときだけ scrLastOriginRef を基準に計算
          const gm = gridModeRef.current;
          const bpmVal = bpmRef.current;
          if (bpmVal > 0) {
            if (gm === "bpm") {
              const beatMs = 60000 / bpmVal;
              const beatPhase = ((nowJs - 0) % beatMs + beatMs) % beatMs;
              const raw = beatPhase <= beatMs / 2 ? beatPhase : beatPhase - beatMs;
              offsetMs = raw >= 0 ? Math.floor(raw) : -Math.floor(-raw);
            } else if (gm === "scr" && laneId === "SCR" && isFinite(scrLastOriginRef.current)) {
              const beatMs = 60000 / bpmVal;
              const beatPhase = ((nowJs - scrLastOriginRef.current) % beatMs + beatMs) % beatMs;
              const raw = beatPhase <= beatMs / 2 ? beatPhase : beatPhase - beatMs;
              offsetMs = raw >= 0 ? Math.floor(raw) : -Math.floor(-raw);
            }
            noteDivision = nearestNoteDiv(intervalMs, bpmVal);
            if (avgIntervalMs !== null) {
              avgNoteDivision = nearestNoteDiv(avgIntervalMs, bpmVal);
            }
          }
        }
        // addedDummy は使ってないので警告抑制
        void addedDummy;
        graphLanePrevTimeRef.current = nowJs;
        const dirStats = graphLaneDirStatsRef.current;
        const holdStats = graphLaneHoldStatsRef.current;
        setInputInfo({
          count: graphLaneCountRef.current, intervalMs, estimatedBpm, offsetMs, noteDivision, avgIntervalMs, avgNoteDivision,
          avgNegMs: dirStats.negN > 0 ? roundMs(dirStats.negSum / dirStats.negN) : null,
          avgPosMs: dirStats.posN > 0 ? roundMs(dirStats.posSum / dirStats.posN) : null,
          avgHoldMs: holdStats.n > 0 ? roundMs(holdStats.holdSum / holdStats.n) : null,
          avgGapMs: holdStats.n > 0 ? roundMs(holdStats.gapSum / holdStats.n) : null,
          avgSkewMs: graphLaneSkewRef.current.n > 0 ? roundMs(graphLaneSkewRef.current.sum / graphLaneSkewRef.current.n) : null,
          maxSkewMs: graphLaneSkewRef.current.n > 0 ? graphLaneSkewRef.current.max : null,
        });
        setInputActive(true);
      };

      // SCR 入力処理 (AxisMove / ButtonDown 共通の単一エントリポイント)。
      // 入力判定 + SCR 専用 downstream (span / clap / scratch session) を担当し、
      // graphLane 関連の更新は handleGraphLaneInput に委譲する。
      const handleScrInput = (
        ch: Channel,
        dir: number,
        rustT: number | undefined,
      ) => {
        // === 入力判定 ===
        const gap = nowJs - scrLastEventTimeRef.current;
        const isNewInput = (dir !== scrLastDirRef.current) || (gap >= SCR_INPUT_DEDUP_MS);
        scrLastEventTimeRef.current = nowJs;
        // 継続イベントも「手は止まっていない」扱いにする
        lastInputEventRef.current = nowJs;
        if (!isNewInput) return;

        scrLastDirRef.current = dir;
        scrLastTimeRef.current = nowJs;

        // === レーンスパン: 既存を閉じて新規を push ===
        const last = ch.spans.at(-1);
        if (last && last.end === null) last.end = nowJs;
        ch.spans.push({ start: nowJs, end: null, direction: dir, rustT });

        // === スクラッチの音 ===
        // 音の高さは押し引きで変える。1P では反時計回り (dir < 0) が押し、2P では逆
        if (scratchSoundRef.current !== "off") {
          invoke("play_scratch_sound", { dir: (dir < 0) === (sideRef.current === "1P") ? 1 : -1 }).catch(() => {});
        }

        // === SCR 専用カウント / セッション管理 ===
        if (scrCountRef.current === 0) {
          scrOriginRef.current = nowJs;
          scrLastOriginRef.current = nowJs;
          scrIntervalHistRef.current = [];
          scrPrevDirTimeRef.current = nowJs;
          scrSessionsRef.current.push({ originMs: nowJs, lastInputMs: nowJs });
        }
        const curSession = scrSessionsRef.current.at(-1);
        if (curSession) curSession.lastInputMs = nowJs;
        scrCountRef.current += 1;
        setScrCount(scrCountRef.current);
        dailyScratchCountRef.current += 1;
        if (scrCountRef.current === 1) scrFirstDirRef.current = dir;
        // ドリル/連打モード用コールバック (SCR 専用)
        for (const cb of scratchChangeCallbacks.current) cb(scrCountRef.current, dir);
        // SCR 専用 interval 蓄積 (drill 等が必要とする場合に備えて維持)
        if (scrCountRef.current >= 2 && scrPrevDirTimeRef.current !== null) {
          const sIntMs = Math.floor(nowJs - scrPrevDirTimeRef.current);
          scrIntervalHistRef.current.push(sIntMs);
        }
        scrPrevDirTimeRef.current = nowJs;

        // === Challenge モード: 最初の SCR 入力なら scr challenge へ遷移 ===
        rearmChallenge();
        if (challengeStateRef.current === "ready") {
          challengeInputTypeRef.current = "scr";
          setChallengeInputType("scr");
          challengeStateRef.current = "running";
          setChallengeState("running");
          challengeStartRef.current = nowJs;
          challengeScrCountRef.current = 1;
          setChallengeScrCount(1);
          challengeIntervalsRef.current = [];
          // グラフはこの run の分だけを表示する (前の run の棒を残さない)
          intervalHistoryRef.current = [];
          switchGraphLane("SCR");
          challengeBarStartIdx.current = intervalHistoryRef.current.length;
        } else if (challengeStateRef.current === "running" && challengeInputTypeRef.current === "scr") {
          challengeScrCountRef.current += 1;
          setChallengeScrCount(challengeScrCountRef.current);
        }

        // Free モードでは、最後に入力されたレーンをグラフの対象にする (レーンを固定しているときは変えない)
        if (appModeRef.current === "free" && graphLanePinRef.current === null) switchGraphLane("SCR");

        // === graphLane 処理 (現 graphLane が SCR ならここで反映される) ===
        handleGraphLaneInput("SCR", dir);

        // === 任意レーン入力 callback (Constant モード等が ready 状態で受け取る) ===
        for (const cb of anyInputCallbacks.current) cb("SCR", nowJs);
      };

      if (ev.kind === "ButtonDown") {
        const ch = getOrCreateChannel(ev.source, resolved.laneId, resolved.kind);
        if (resolved.laneId === "SCR" && resolved.direction !== undefined) {
          // SCR ボタン: AxisMove と同じ統一入力ハンドラに通す。
          // span push / clap / count は handleScrInput の中で全てまとめて処理する。
          handleScrInput(ch, resolved.direction, ev.t);
        } else {
          const last = ch.spans.at(-1);
          // === 鍵盤の入力判定 (ここ 1 か所) ===
          // 押している最中の鍵盤に「押した」が重ねて届いても、新しい入力ではない。ここで打ち切り、
          // このあとの処理 (入力履歴のノーツ、回数、グラフ、Challenge の連打数、Pattern の判定) には一切流さない。
          // 皿の handleScrInput と同じ形: 新しい入力かどうかを最初に 1 回だけ決め、ほかはすべてその結果に従う
          if (resolved.laneId.startsWith("KEY") && last && last.end === null) return;
          // 鍵盤など SCR 以外: スパンを足す
          if (resolved.kind === "axis" && last && last.end === null && last.direction !== resolved.direction) {
            last.end = nowJs;
            ch.spans.push({ start: nowJs, end: null, rustT: ev.t, direction: resolved.direction });
          } else if (!last || last.end !== null) {
            ch.spans.push({ start: nowJs, end: null, rustT: ev.t, direction: resolved.direction });
          }
        }
        // 鍵盤入力: コールバック通知 + 日別カウント + チャレンジ連打
        // (上の入力判定を通った、新しい入力だけがここに来る)
        if (resolved.laneId.startsWith("KEY")) {
          // (鍵盤の音は、入力を検知した瞬間に Rust 側で鳴らしている)
          dailyKeyPressCountRef.current += 1;
          for (const cb of keyDownCallbacks.current) cb(resolved.laneId);
          lastInputEventRef.current = nowJs;
          // チャレンジモード: 最初の入力がキー → 連打チャレンジ
          rearmChallenge();
          if (challengeStateRef.current === "ready") {
            challengeInputTypeRef.current = "key";
            setChallengeInputType("key");
            challengeStateRef.current = "running";
            setChallengeState("running");
            challengeStartRef.current = nowJs;
            challengeKeyCountRef.current = 1;
            setChallengeKeyCount(1);
            setChallengeKeyLabel(resolved.laneId);
            challengeKeyLabelRef.current = resolved.laneId;
            challengeIntervalsRef.current = [];
            intervalHistoryRef.current = [];
            // graphLane を検出されたキーへ自動切替し、bar range 開始位置を記録
            switchGraphLane(resolved.laneId);
            challengeBarStartIdx.current = intervalHistoryRef.current.length;
          } else if (challengeStateRef.current === "running" && challengeInputTypeRef.current === "key" && resolved.laneId === challengeKeyLabelRef.current) {
            challengeKeyCountRef.current += 1;
            setChallengeKeyCount(challengeKeyCountRef.current);
          }
          // Free モードでは、最後に入力されたレーンをグラフの対象にする (レーンを固定しているときは変えない)
          if (appModeRef.current === "free" && graphLanePinRef.current === null) switchGraphLane(resolved.laneId);
          // graphLane が一致するならグラフ・Input Info を更新
          handleGraphLaneInput(resolved.laneId, 0);
          // ready 状態の Constant モード等が最初の入力をフックする経路
          for (const cb of anyInputCallbacks.current) cb(resolved.laneId, nowJs);
        }
      } else if (ev.kind === "ButtonUp") {
        // Pattern: 同時押しの途中で先に押した鍵盤を離したかどうかを、エンジンに伝える
        if (appModeRef.current === "pattern") patternEngine.onRelease(resolved.laneId, nowJs);
        const ch = getOrCreateChannel(ev.source, resolved.laneId, resolved.kind);
        const last = ch.spans.at(-1);
        if (last && last.end === null) {
          const holdMs = last.rustT !== undefined ? ev.t - last.rustT : 0;
          last.end = last.start + holdMs;
          // グラフのレーンの鍵盤なら、押していた時間を次の入力のために覚えておく
          if (resolved.laneId === graphLaneRef.current && resolved.laneId.startsWith("KEY") && last.rustT !== undefined) {
            graphLaneLastHoldRef.current = holdMs;
          }
        }
      } else if (ev.kind === "AxisMove") {
        const ch = getOrCreateChannel(ev.source, resolved.laneId, resolved.kind);
        const key = `${ev.source}:${resolved.laneId}`;
        // AXIS_TIMEOUT 用の last event 時刻は継続/新規にかかわらず常に更新
        // (継続中に span が AXIS_TIMEOUT で閉じてしまうのを防ぐ)
        axisLastRef.current.set(key, nowJs);
        const dir = resolved.direction ?? ev.direction;
        if (resolved.laneId === "SCR") {
          // SCR: span push / clap / count は全て handleScrInput 内で判定後に発火
          handleScrInput(ch, dir, undefined);
        } else {
          // SCR 以外の axis lane (現状は無し、将来用): 既存スパンロジック
          const last = ch.spans.at(-1);
          if (!last || last.end !== null) {
            ch.spans.push({ start: nowJs, end: null, direction: dir });
          } else if (last.direction !== dir) {
            last.end = nowJs;
            ch.spans.push({ start: nowJs, end: null, direction: dir });
          }
        }
      }
    });
    return () => { unlisten.then((f) => f()); };
  }, [getOrCreateChannel]);

  useEffect(() => {
    if (canvasRef.current) ctxRef.current = canvasRef.current.getContext("2d");
    if (chartCanvasRef.current) chartCtxRef.current = chartCanvasRef.current.getContext("2d");
    if (axisCanvasRef.current) {
      axisCtxRef.current = axisCanvasRef.current.getContext("2d");
      if (axisCtxRef.current) {
        const ci = computeConstantInfo(appModeRef.current, bpmRef.current, constantNoteDivRef.current, resolveConstantRatio(constantSettingsRef.current, bpmRef.current), resolveSustainLimitMs(sustainSettingsRef.current, bpmRef.current), goalCountRef.current, freeTargetDivRef.current);
        const linRange = computeLinRange(ci, effectiveChartMax(), chartFocusRef.current);
        drawYAxisLabels(axisCtxRef.current, CHART_H, bpmRef.current, chartScaleRef.current, linRange, ci, null);
        axisAvgKeyRef.current = "";
      }
    }
    if (metroOnRef.current) {
      const ac = new AudioContext();
      audioCtxRef.current = ac;
      if (ac.state === "suspended") ac.resume();
    }
    // 棒グラフコンテナの幅を監視
    const container = chartContainerRef.current;
    if (container) {
      const ro = new ResizeObserver((entries) => {
        const w = Math.floor(entries[0].contentRect.width);
        if (w > 0 && w !== chartWidthRef.current) {
          chartWidthRef.current = w;
          if (chartCanvasRef.current && chartCtxRef.current) {
            const { canvasW: cw, barW } = chartLayout(chartOverflowRef.current, w, intervalHistoryRef.current.length, goalCountRef.current);
            chartBarWRef.current = barW;
            chartCanvasRef.current.width = cw;
            const cs = challengeStateRef.current;
            const cbr = cs === "running"
              ? { startIdx: challengeBarStartIdx.current, endIdx: intervalHistoryRef.current.length }
              : cs === "done"
              ? { startIdx: challengeBarStartIdx.current, endIdx: challengeBarEndIdx.current }
              : null;
            const ci = computeConstantInfo(appModeRef.current, bpmRef.current, constantNoteDivRef.current, resolveConstantRatio(constantSettingsRef.current, bpmRef.current), resolveSustainLimitMs(sustainSettingsRef.current, bpmRef.current), goalCountRef.current, freeTargetDivRef.current);
            const linRange = computeLinRange(ci, effectiveChartMax(), chartFocusRef.current);
            drawBarChart(chartCtxRef.current, intervalHistoryRef.current, bpmRef.current, cw, CHART_H, cbr, chartScaleRef.current, linRange, ci, graphLaneRef.current, barW, sideRef.current, chartEmphasisDirRef.current, currentAvgLine(), chartHoverIdxRef.current, chartKeyFocusRef.current, chartLineRef.current === "trend", currentFailIdx());
          }
        }
      });
      ro.observe(container);
      return () => ro.disconnect();
    }
  }, []);

  // kind: "beat1"=1拍目, "beat234"=2〜4拍目, "eighth"=8分裏
  const scheduleClick = (audioCtx: AudioContext, atTime: number, kind: "beat1" | "beat234" | "eighth", vol: number) => {
    const gainNode = audioCtx.createGain();
    gainNode.connect(audioCtx.destination);
    const freq    = kind === "beat1" ? 880 : 440;
    const peakVol = kind === "beat1" ? vol : vol * 0.4;
    const decay   = kind === "beat1" ? 0.08 : 0.05;
    // 柔らかいアタック: 短いランプアップ後にdecay
    gainNode.gain.setValueAtTime(0, atTime);
    gainNode.gain.linearRampToValueAtTime(peakVol, atTime + 0.005);
    gainNode.gain.exponentialRampToValueAtTime(0.0001, atTime + decay);
    const osc = audioCtx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, atTime);
    osc.connect(gainNode);
    osc.start(atTime);
    osc.stop(atTime + decay + 0.01);
  };

  useEffect(() => {
    const loop = () => {
      const nowMs = performance.now() - startRef.current;
      const LOOKAHEAD_MS = 120;
      if (metroOnRef.current && audioCtxRef.current) {
        const ac = audioCtxRef.current;
        const bpmVal = bpmRef.current;
        if (bpmVal > 0) {
          const origin = 0;
          const beatMs = 60000 / bpmVal;
          const subDiv = metroDivRef.current;
          const subMs = beatMs / (subDiv / 4);
          const nowBeat = Math.floor((nowMs - origin) / subMs);
          if (metroNextBeatRef.current === null || metroNextBeatRef.current <= nowBeat) {
            metroNextBeatRef.current = nowBeat;
          }
          while (true) {
            const beatIdx: number = metroNextBeatRef.current!;
            const beatTimeMs = origin + beatIdx * subMs;
            if (beatTimeMs > nowMs + LOOKAHEAD_MS) break;
            if (beatTimeMs >= nowMs - 10) {
              const acTime = ac.currentTime + (beatTimeMs - nowMs) / 1000;
              if (acTime >= ac.currentTime) {
                // 4分: beatIdx=0,1,2,3... → 4拍ごとに beat1
                // 8分: beatIdx=0,1,2,...7,8... → 8拍ごとに beat1、それ以外は eighth
                const isMeasureBeat = subDiv === 8
                  ? beatIdx % 8 === 0
                  : Math.floor((beatTimeMs - origin) / beatMs + 0.01) % 4 === 0;
                const isEighth = subDiv === 8 && !isMeasureBeat;
                const kind = isMeasureBeat ? "beat1" : isEighth ? "eighth" : "beat234";
                scheduleClick(ac, acTime, kind, metroVolRef.current);
              }
            }
            metroNextBeatRef.current = beatIdx + 1;
          }
        }
      }
      if (!metroOnRef.current) metroNextBeatRef.current = null;

      // お手本のクラップ。間隔は今のモードの目安の線と同じ値
      // (Constant = 目標 / Sustain = 最低速度 / Free = 基準線。Challenge と、基準線「なし」の Free は鳴らさない)。
      // GUIDE_CLAP_COUNT 回鳴らしたら間をあけ、また鳴らす、を繰り返す。
      // 入力が続いている間は止め、手を止めて連続が切れたら、そこから数え直して鳴らし始める
      {
        const g = guideClapRef.current;
        const ci = guideClapOnRef.current
          ? computeConstantInfo(appModeRef.current, bpmRef.current, constantNoteDivRef.current, resolveConstantRatio(constantSettingsRef.current, bpmRef.current), resolveSustainLimitMs(sustainSettingsRef.current, bpmRef.current), null, freeTargetDivRef.current)
          : null;
        const interval = ci !== null && ci.targetMs >= 30 ? ci.targetMs : null;
        if (interval !== null && nowMs - lastInputEventRef.current > scrResetMsRef.current) {
          if (g.next === null || g.interval !== interval) { g.next = nowMs + interval; g.interval = interval; g.count = 0; }
          // 描画の 1 コマ (約 16ms) より細かく合わせるため、鳴らす時刻が近づいたらタイマーで予約する
          if (g.next <= nowMs + 20) {
            const lastInput = lastInputEventRef.current;
            window.setTimeout(() => {
              // 予約してから入力が来た / オプションを切った場合は鳴らさない
              if (guideClapOnRef.current && lastInputEventRef.current === lastInput) invoke("play_clap").catch(() => {});
            }, Math.max(0, g.next - nowMs));
            g.count += 1;
            if (g.count >= GUIDE_CLAP_COUNT) {
              // ひとまとまり鳴らし終えた: 間をあける
              g.count = 0;
              g.next += Math.max(GUIDE_CLAP_REST_MIN_MS, interval * GUIDE_CLAP_REST_BEATS);
            } else {
              g.next += interval;
            }
            // ウィンドウを隠していた間などで遅れたぶんは、まとめて鳴らさずに飛ばす
            if (g.next < nowMs) { g.next = nowMs + interval; g.count = 0; }
          }
        } else {
          g.next = null;
        }
      }

      axisLastRef.current.forEach((lastT, key) => {
        if (nowMs - lastT > AXIS_TIMEOUT) {
          const ch = channelsRef.current.find((c) => `${c.source}:${c.id}` === key);
          const last = ch?.spans.at(-1);
          if (last && last.end === null) last.end = lastT + AXIS_TIMEOUT / 2;
          axisLastRef.current.delete(key);
        }
      });

      // Session reset 判定は「全イベント (継続フィルタ含む) が止まってから scrResetMs 経過」で行う。
      // scrLastTimeRef (= 直近にカウントされた入力) を使うと、ゆっくり同方向回転中に
      // 継続イベントが filter され続けていても scrLastTimeRef が更新されないため、
      // 入力が来ているのに session reset が走ってしまい「一定間隔で1枚目」が再発する。
      // SCR 専用 session reset (clap / span / drill 用)
      if (scrCountRef.current > 0 && nowMs - scrLastEventTimeRef.current > scrResetMsRef.current) {
        const finalCount = scrCountRef.current;
        const firstDir = scrFirstDirRef.current;
        scrCountRef.current = 0;
        scrLastDirRef.current = 0;
        scrLastEventTimeRef.current = -Infinity;
        scrOriginRef.current = -Infinity;
        scrPrevDirTimeRef.current = null;
        scrIntervalHistRef.current = [];
        setScrCount(0);
        // ドリルモード用コールバック通知 (SCR 専用)
        for (const cb of scratchResetCallbacks.current) cb(finalCount, firstDir);
      }

      // graphLane 汎用 session reset (Input Info / Constant モード timeout 用)
      if (graphLaneCountRef.current > 0 && nowMs - graphLaneLastEventTimeRef.current > scrResetMsRef.current) {
        const finalCount = graphLaneCountRef.current;
        graphLaneCountRef.current = 0;
        graphLanePrevTimeRef.current = null;
        graphLaneLastEventTimeRef.current = -Infinity;
        graphLaneIntervalsRef.current = [];
        graphLaneFirstDirRef.current = 0;
        setInputActive(false);
        for (const cb of graphLaneResetCallbacks.current) cb(finalCount);
      }

      // ノーツと SCR セッション履歴は、アプリを閉じるまで消さない (起動時点までさかのぼれる)

      const pb = playbackRef.current;
      let viewNowMs: number;
      if (pb.mode === "live") {
        viewNowMs = nowMs; pb.viewMs = nowMs;
      } else if (pb.mode === "playing") {
        viewNowMs = pb.viewMs + (nowMs - pb.startedAt);
        if (viewNowMs >= nowMs) {
          viewNowMs = nowMs; pb.mode = "live"; pb.viewMs = nowMs; setMode("live");
        }
      } else {
        viewNowMs = pb.viewMs;
      }

      if (sliderRef.current && !dragRef.current) {
        const sliderMax = pb.mode === "live" ? nowMs : (pausedMaxMsRef.current ?? nowMs);
        const minMs = 0;
        sliderRef.current.min = String(minMs);
        sliderRef.current.max = String(sliderMax);
        sliderRef.current.value = String(viewNowMs);
        // 自前で描いている軸の「上端からつまみまで」の割合 (App.css の .timeline-slider)
        const span = sliderMax - minMs;
        const f = span > 0 ? Math.min(1, Math.max(0, (viewNowMs - minMs) / span)) : 1;
        sliderRef.current.style.setProperty("--f", f.toFixed(4));
      }

      if (ctxRef.current && canvasRef.current) {
        const orderedLanes = lanesForSide(sideRef.current);
        const crs = challengeStateRef.current;
        const cRange = crs === "running"
          ? { startMs: challengeStartRef.current, endMs: nowMs }
          : crs === "done"
          ? { startMs: challengeStartRef.current, endMs: challengeEndRef.current }
          : null;
        const activeLane = (challengeStateRef.current === "running" || challengeStateRef.current === "done")
          ? (challengeInputTypeRef.current === "key" ? challengeKeyLabelRef.current : challengeInputTypeRef.current === "scr" ? "SCR" : null)
          : null;
        const patternOn = appModeRef.current === "pattern";
        if (patternOn) {
          patternEngine.tick(nowMs);
          // 過去の挑戦を見返している間に、入力履歴を動かした (ライブに戻した / 別の時刻へ動かした) ら、見返すのをやめる
          const hv = patternHistRef.current;
          if (hv && (playbackRef.current.mode !== "paused" || playbackRef.current.viewMs !== hv.viewMs)) {
            patternHistRef.current = null;
            setPatternHist(null);
          }
          // 間違えて終わったら、少し待ってから入力履歴のレーンをその位置で止める (何を押したかを見られるように)
          // 「続行」で間違えたときも、失敗の表示を出している間は同じように止める
          const retryFail = patternEngine.retryView?.fail ?? null;
          const failedAt = patternEngine.failedAt ?? retryFail?.at ?? null;
          if (failedAt !== null && patternFrozenAtRef.current !== failedAt && nowMs >= failedAt + patternFreezeDelay()) {
            patternFrozenAtRef.current = failedAt;
            if (retryFail === null) patternRetryFrozenRef.current = null;
            else if (patternRetryFrozenRef.current === null) patternRetryFrozenRef.current = failedAt;
            if (playbackRef.current.mode === "live") {
              pausedMaxMsRef.current = nowMs;
              playbackRef.current = { mode: "paused", viewMs: nowMs, startedAt: 0 };
              setMode("paused");
            }
          }
          if (retryFail !== null) patternRetryFailRef.current = retryFail;
          // 失敗の表示を出している間に続けて入力があった: その入力の少しあとまで進めて、止め直す
          const followUntil = patternFollowUntilRef.current;
          if (followUntil !== null) {
            if ((patternRetryFrozenRef.current !== null || patternEngine.failedAt !== null) && playbackRef.current.mode === "paused") {
              const v = Math.min(nowMs, followUntil);
              playbackRef.current = { mode: "paused", viewMs: v, startedAt: 0 };
              pausedMaxMsRef.current = Math.max(pausedMaxMsRef.current ?? v, v);
            }
            if (nowMs >= followUntil) patternFollowUntilRef.current = null;
          }
          // 次の入力でライブに戻ったら、止めていた状態を片付ける
          if (playbackRef.current.mode === "live") {
            patternRetryFrozenRef.current = null;
            patternRetryFailRef.current = null;
          }
          // 入力履歴をさかのぼっている間 (止めた位置より前を見ている間) は、その時刻にあたる挑戦を調べておく。
          // 間違えた直後に自動で止めただけの間は、さかのぼっていないので対象にしない
          let viewIdx: number | null = null;
          const pausedMax = pausedMaxMsRef.current;
          if (playbackRef.current.mode !== "live" && patternHistRef.current === null && pausedMax !== null && viewNowMs < pausedMax - 1) {
            const k = patternEngine.history.findIndex(a => a.endAt >= viewNowMs);
            if (k >= 0) viewIdx = k;
          }
          if (viewIdx !== patternViewIdxRef.current) {
            patternViewIdxRef.current = viewIdx;
            setPatternViewIdx(viewIdx);
          }
          ctxRef.current.save();
          ctxRef.current.translate(0, patternBandH(patternEngine));
        }
        drawTimeline(ctxRef.current, channelsRef.current, viewNowMs, nowMs, pb.mode === "live",
          canvasRef.current.width, gridModeRef.current, bpmRef.current,
          scrSessionsRef.current, orderedLanes,
          greenNumRef.current * 1000 / 600, cRange, activeLane, gridSubRef.current,
          (() => {
            const hi = chartHoverIdxRef.current;
            const me = hi !== null ? intervalHistoryRef.current[hi] : undefined;
            const mt = me?.t;
            return mt !== undefined ? { laneId: me?.lanes?.[0] ?? graphLaneRef.current, t: mt } : null;
          })(),
          // Pattern で間違えて終わったとき: 間違いのもとになった入力のノーツを赤い枠で囲む
          // (足りなかったときは、押せていたレーンのノーツ。それ以外は、余分に押したレーンのノーツ)
          // 「続行」で間違えて入力履歴を止めている間も同じ (同じ譜面を出し直したあとも、止めている間は出す)
          (() => {
            // 過去の挑戦を見返している間は、その回の間違いを出す
            const f = !patternOn ? null
              : patternHistRef.current ? patternHistRef.current.attempt.fail
              : patternEngine.fail ?? patternEngine.retryView?.fail ?? (patternRetryFrozenRef.current !== null ? patternRetryFailRef.current : null);
            if (!f) return null;
            return [
              ...(f.kind === "short" ? f.pressed : f.extra).map(laneId => ({ laneId, t: f.at })),
              ...(f.ok ?? []).map(o => ({ laneId: o.lane, t: o.at, ok: true })),
            ];
          })(),
          // Pattern のジャリ: 1 個目の入力から制限時間までの範囲を青く塗る
          // (過去の挑戦を見返している間は、その回の範囲だけ)
          !patternOn ? null
            : patternHistRef.current ? (patternHistRef.current.attempt.band ? [patternHistRef.current.attempt.band] : [])
            : patternEngine.limitBands(nowMs));
        if (patternOn) {
          ctxRef.current.restore();
          ctxRef.current.save();
          ctxRef.current.beginPath();
          ctxRef.current.rect(0, 0, canvasRef.current.width, patternBandH(patternEngine));
          ctxRef.current.clip();
          // 入力履歴をさかのぼっている間は、その時刻に出ていたお手本を出す
          drawPatternGuide(ctxRef.current, patternEngine, orderedLanes, canvasRef.current.width, nowMs,
            // 「続行」で間違えて入力履歴を止めている間は、お手本は過去の表示にせず、今の表示のままにする
            // (失敗の表示、そのあとは出し直した譜面と時間のバー)。間違えた時刻より前へさかのぼったときは、過去を出す
            pb.mode === "live" || (patternRetryFrozenRef.current !== null && viewNowMs >= patternRetryFrozenRef.current) ? null : viewNowMs,
            patternPromptRef.current, patternMissTextRef.current, patternMissLabelRef.current, patternHistRef.current);
          ctxRef.current.restore();
        }
      }
      if (chartCtxRef.current && chartCanvasRef.current) {
        const cs = challengeStateRef.current;
        const cBarRange = cs === "running"
          ? { startIdx: challengeBarStartIdx.current, endIdx: intervalHistoryRef.current.length }
          : cs === "done"
          ? { startIdx: challengeBarStartIdx.current, endIdx: challengeBarEndIdx.current }
          : null;
        // キャンバス幅をバー数に応じて拡張（コンテナ幅以上にする）
        // scroll: バー数に応じて canvas を拡張 / fit: 表示幅のままバーを細くする
        const { canvasW: cw, barW } = chartLayout(chartOverflowRef.current, chartWidthRef.current, intervalHistoryRef.current.length, goalCountRef.current);
        chartBarWRef.current = barW;
        if (chartCanvasRef.current.width !== cw) {
          chartCanvasRef.current.width = cw;
          // 右端に自動スクロール
          if (chartContainerRef.current) {
            chartContainerRef.current.scrollLeft = chartContainerRef.current.scrollWidth;
          }
        }
        const ci = computeConstantInfo(appModeRef.current, bpmRef.current, constantNoteDivRef.current, resolveConstantRatio(constantSettingsRef.current, bpmRef.current), resolveSustainLimitMs(sustainSettingsRef.current, bpmRef.current), goalCountRef.current, freeTargetDivRef.current);
        const linRange = computeLinRange(ci, effectiveChartMax(), chartFocusRef.current);
        const avgLine = currentAvgLine();
        const hoverY = drawBarChart(chartCtxRef.current, intervalHistoryRef.current, bpmRef.current, cw, CHART_H, cBarRange, chartScaleRef.current, linRange, ci, graphLaneRef.current, barW, sideRef.current, chartEmphasisDirRef.current, avgLine, chartHoverIdxRef.current, chartKeyFocusRef.current, chartLineRef.current === "trend", currentFailIdx());
        placeChartTooltip(hoverY);
        // 縦軸の数字は別の canvas なので、平均の線の出し入れ・値の変化があったときと、
        // 縦軸の範囲が変わったとき (上限「自動」) だけ描き直す
        const avgKey = `${linRange.minMs}-${linRange.maxMs}|${avgLine ? `${avgLine.ms}|${avgLine.color}` : ""}`;
        if (avgKey !== axisAvgKeyRef.current && axisCtxRef.current) {
          axisAvgKeyRef.current = avgKey;
          drawYAxisLabels(axisCtxRef.current, CHART_H, bpmRef.current, chartScaleRef.current, linRange, ci, avgLine);
        }
      }
      // チャレンジモード: タイマー更新
      if (challengeStateRef.current === "running") {
        const elapsed = (nowMs - challengeStartRef.current) / 1000;
        const remaining = challengeDurationRef.current - elapsed;
        if (remaining <= 0) {
          challengeStateRef.current = "done";
          setChallengeState("done");
          setChallengeTimeLeft(0);
          challengeEndRef.current = challengeStartRef.current + challengeDurationRef.current * 1000;
          challengeBarEndIdx.current = intervalHistoryRef.current.length;
          const intervals = challengeIntervalsRef.current;
          const avgMs = intervals.length > 0
            ? roundMs(intervals.reduce((s, e) => s + e.ms, 0) / intervals.length)
            : null;
          const nd = avgMs !== null && bpmRef.current > 0
            ? nearestNoteDiv(avgMs, bpmRef.current) : null;
          const dur = challengeDurationRef.current;
          // 回し続けている間は結果を残す。手を止めたら下の判定で armed になる
          challengeArmedRef.current = false;
          setChallengeArmed(false);
          if (challengeInputTypeRef.current === "key") {
            // 連打チャレンジ完了
            const cnt = challengeKeyCountRef.current;
            setChallengeResult({ count: cnt, duration: dur, avgMs: null, noteDivision: null });
            const record: RapidPressResult = {
              date: new Date().toISOString(),
              duration: dur,
              pressCount: cnt,
              keyLabel: challengeKeyLabelRef.current || "KEY",
            };
            handleRapidPressComplete(record);
          } else {
            // スクラッチチャレンジ完了
            const cnt = challengeScrCountRef.current;
            setChallengeResult({ count: cnt, duration: dur, avgMs, noteDivision: nd });
            const record: ChallengeRecord = {
              date: new Date().toISOString(),
              duration: dur,
              scratchCount: cnt,
              avgIntervalMs: avgMs,
              bpm: bpmRef.current,
              noteDivision: nd !== null ? `${nd}分相当` : null,
            };
            handleChallengeComplete(record);
          }
        } else {
          setChallengeTimeLeft(remaining);
        }
      } else if (
        challengeStateRef.current === "done" && !challengeArmedRef.current
        && nowMs - lastInputEventRef.current > scrResetMsBaseRef.current
      ) {
        // 結果表示中に手が止まった → 次の入力で再挑戦できる
        challengeArmedRef.current = true;
        setChallengeArmed(true);
      }
      rafRef.current = requestAnimationFrame(loop);
    };
    rafRef.current = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafRef.current);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const getMsPerPx = () => (greenNumRef.current * 1000 / 600) / (CANVAS_H - 1 - HEADER_H);
    const pause = (viewMs: number) => {
      if (pausedMaxMsRef.current === null) {
        pausedMaxMsRef.current = performance.now() - startRef.current;
      }
      playbackRef.current = { mode: "paused", viewMs: Math.max(0, viewMs), startedAt: 0 };
      setMode("paused");
    };
    // Pattern のお手本の欄の上か (お手本が出ているときだけ)
    const onGuide = (e: MouseEvent) =>
      appModeRef.current === "pattern" && patternEngine.phase !== "ready" && patternEngine.phase !== "countdown"
      && e.clientY - canvas.getBoundingClientRect().top < patternBandH(patternEngine);
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      // お手本の欄の上では、お手本を 1 段ずつ動かす
      if (onGuide(e)) { scrollPatternRow(pos => pos + (e.deltaY > 0 ? 1 : -1)); return; }
      const nowMs = performance.now() - startRef.current;
      const pb = playbackRef.current;
      const cur = pb.mode === "live" ? nowMs : pb.mode === "playing" ? pb.viewMs + (nowMs - pb.startedAt) : pb.viewMs;
      const next = cur + e.deltaY * getMsPerPx();
      if (next >= nowMs) {
        pausedMaxMsRef.current = null;
        playbackRef.current = { mode: "live", viewMs: nowMs, startedAt: 0 };
        setMode("live");
      } else {
        pause(next);
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      const nowMs = performance.now() - startRef.current;
      const pb = playbackRef.current;
      const cur = pb.mode === "live" ? nowMs : pb.mode === "playing" ? pb.viewMs + (nowMs - pb.startedAt) : pb.viewMs;
      // レーンをつかめるのは、ノーツの出る範囲だけ (お手本の欄やレーンの見出しでは動かさない)
      const top = HEADER_H + (appModeRef.current === "pattern" ? patternBandH(patternEngine) : 0);
      if (e.clientY - canvas.getBoundingClientRect().top < top) return;
      dragRef.current = { startY: e.clientY, startViewMs: cur };
      pause(cur);
    };
    const onMouseMove = (e: MouseEvent) => {
      if (!dragRef.current) return;
      const nowMs = performance.now() - startRef.current;
      const dy = e.clientY - dragRef.current.startY;
      playbackRef.current.viewMs = Math.max(0, Math.min(dragRef.current.startViewMs + dy * getMsPerPx() * 3, nowMs));
    };
    const onMouseUp = () => { dragRef.current = null; };
    // グラフのレーンのノーツにマウスを乗せたら、グラフの同じ点に注目させる
    const onHover = (e: MouseEvent) => {
      if (dragRef.current) return;
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left, y = e.clientY - rect.top;
      const laneId = graphLaneRef.current;
      let lx = 0, laneW = 0, found = false;
      for (const lane of lanesForSide(sideRef.current)) {
        if (lane.id === laneId) { laneW = lane.w; found = true; break; }
        lx += lane.w;
      }
      if (!found || x < lx || x >= lx + laneW || y <= HEADER_H) { focusChartPointRef.current(null); return; }
      const nowMs = performance.now() - startRef.current;
      const pb = playbackRef.current;
      const viewMs = pb.mode === "live" ? nowMs : pb.mode === "playing" ? pb.viewMs + (nowMs - pb.startedAt) : pb.viewMs;
      const msPerPx = getMsPerPx();
      const cursorT = viewMs - (y - HEADER_H) * msPerPx;
      const tol = 5 * msPerPx; // 上下 5px ぶんの遊び
      // カーソルの時刻に掛かっているノーツの、押し始めの時刻
      let start: number | null = null;
      for (const ch of channelsRef.current) {
        if (ch.id !== laneId) continue;
        for (let i = Math.max(0, firstSpanFrom(ch.spans, cursorT - tol) - 2); i < ch.spans.length; i++) {
          const sp = ch.spans[i];
          if (sp.start - tol > cursorT) break;
          if (cursorT >= sp.start - tol && cursorT <= (sp.end ?? nowMs) + tol
            && (start === null || Math.abs(sp.start - cursorT) < Math.abs(start - cursorT))) start = sp.start;
        }
      }
      if (start === null) { focusChartPointRef.current(null); return; }
      // その時刻の入力に当たる、グラフの点 (同じ入力なら時刻は一致する。念のため 2ms まで許す)
      const hist = intervalHistoryRef.current;
      let best = -1, bestD = 2;
      for (let i = 0; i < hist.length; i++) {
        const ht = hist[i].t;
        if (ht === undefined) continue;
        const d = Math.abs(ht - start);
        if (d <= bestD) { best = i; bestD = d; }
      }
      focusChartPointRef.current(best >= 0 ? best : null);
    };
    const onHoverEnd = () => focusChartPointRef.current(null);
    canvas.addEventListener("mousemove", onHover);
    canvas.addEventListener("mouseleave", onHoverEnd);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("mousedown", onMouseDown);
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      canvas.removeEventListener("mousemove", onHover);
      canvas.removeEventListener("mouseleave", onHoverEnd);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, []);

  const startPlaying = () => {
    const nowMs = performance.now() - startRef.current;
    const cur = playbackRef.current.mode === "paused" ? playbackRef.current.viewMs : nowMs;
    playbackRef.current = { mode: "playing", viewMs: cur, startedAt: nowMs };
    setMode("playing");
  };
  // Pattern: 過去の挑戦を見返すのをやめる。今の回の失敗を出している間は、その失敗の位置で入力履歴を止め直し、
  // そうでなければライブに戻す (refs だけを使うので、入力の処理からも呼べる)
  const leavePatternHist = () => {
    if (patternHistRef.current === null) return;
    patternHistRef.current = null;
    setPatternHist(null);
    const failAt = patternEngine.failedAt ?? patternEngine.retryView?.fail.at ?? null;
    if (failAt !== null) {
      playbackRef.current = { mode: "paused", viewMs: failAt + patternFreezeDelay(), startedAt: 0 };
      setMode("paused");
    } else {
      pausedMaxMsRef.current = null;
      playbackRef.current = { mode: "live", viewMs: performance.now() - startRef.current, startedAt: 0 };
      setMode("live");
    }
  };
  // Pattern: 過去の挑戦を見返す (i は engine.history の添字)。入力履歴を、その回が終わった少しあとの時刻で止める。
  // null で、今の画面に戻る
  const selectPatternHist = (i: number | null) => {
    const a = i === null ? undefined : patternEngine.history[i];
    if (!a) { leavePatternHist(); return; }
    const time = new Date(a.wall).toLocaleTimeString("ja-JP", { hour12: false });
    const label = t("patHistInfo", {
      time, n: a.set.count,
      limit: a.set.limit > 0 ? t("patHistLimit", { ms: a.set.limit }) : t("patNoLimit"),
      miss: t(a.set.missEnds ? "patMissEnd" : "patMissGoOn"),
    });
    const viewMs = Math.max(a.endAt, a.band?.end ?? 0) + patternFreezeDelay();
    patternHistRef.current = { attempt: a, label, viewMs };
    setPatternHist(i);
    if (pausedMaxMsRef.current === null) pausedMaxMsRef.current = performance.now() - startRef.current;
    playbackRef.current = { mode: "paused", viewMs, startedAt: 0 };
    setMode("paused");
  };
  // Pattern: グラフの棒にマウスを乗せている間、その回を一時的に見返す (ほかのモードのグラフと同じ動き)。
  // ここには乗せる前の状態を入れておき、マウスを外したら戻す。クリックしたら捨てる (その回を見返したままにする)。
  // shown は、乗せて出した見返しの状態。入力などで別の状態に移っていたら、戻さない
  const patternPreviewRef = useRef<{
    pb: { mode: PlaybackMode; viewMs: number; startedAt: number }; pausedMax: number | null;
    hist: typeof patternHistRef.current; shown: typeof patternHistRef.current;
  } | null>(null);
  const previewPatternHist = (i: number | null) => {
    const saved = patternPreviewRef.current;
    const valid = saved !== null && patternHistRef.current === saved.shown;
    if (i === null) {
      patternPreviewRef.current = null;
      if (!saved || !valid) return;
      patternHistRef.current = saved.hist;
      const idx = saved.hist ? patternEngine.history.indexOf(saved.hist.attempt) : -1;
      setPatternHist(idx >= 0 ? idx : null);
      playbackRef.current = saved.pb;
      pausedMaxMsRef.current = saved.pausedMax;
      setMode(saved.pb.mode);
      return;
    }
    if (!patternEngine.history[i]) return;
    const before = saved && valid ? saved
      : { pb: { ...playbackRef.current }, pausedMax: pausedMaxMsRef.current, hist: patternHistRef.current };
    selectPatternHist(i);
    patternPreviewRef.current = { pb: before.pb, pausedMax: before.pausedMax, hist: before.hist, shown: patternHistRef.current };
  };
  // クリックしたとき: その回を見返したままにする
  const pinPatternHist = (i: number | null) => {
    patternPreviewRef.current = null;
    selectPatternHist(i);
  };
  const goLive = () => {
    const nowMs = performance.now() - startRef.current;
    pausedMaxMsRef.current = null;
    playbackRef.current = { mode: "live", viewMs: nowMs, startedAt: 0 };
    setMode("live");
  };
  const onSliderChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = Number(e.target.value);
    const max = Number(e.target.max);
    if (max > 0 && val >= max) {
      goLive();
    } else {
      // 初めてpausedに入る瞬間にmaxを固定
      if (playbackRef.current.mode === "live") {
        pausedMaxMsRef.current = performance.now() - startRef.current;
      }
      playbackRef.current = { mode: "paused", viewMs: val, startedAt: 0 };
      setMode("paused");
    }
  };

  const width = LANE_DEFS.reduce((s, d) => s + d.w, 0);
  const laneLabel = (id: string) => id === ALL_LANES ? t("allLanes") : LANE_DEFS.find(l => l.id === id)?.label ?? id;

  // モード選択。各モードのカードの一番上に差し込む
  const modeSelect = (
    <ModeSelect
      options={MODE_DEFS.map(m => ({ id: m.id, name: m.name, desc: t(m.desc) }))}
      value={appMode}
      onChange={(m) => {
        setAppMode(m);
        updateConfig("modes", { current: m });
        // Constant / Sustain に入ったときは、縦軸を必ずフォーカスから始める
        setChartFocus(true);
        chartFocusRef.current = true;
        // 前のモードの FAILED の印は持ち越さない
        chartFailEntryRef.current = null;
        // Free に戻ったとき、レーンを固定していればそのレーンに戻す
        if (m === "free" && graphLanePinRef.current !== null) switchGraphLane(graphLanePinRef.current);
      }}
    />
  );

  patternPromptRef.current = t("promptStart");
  patternMissLabelRef.current = { clear: t("patResultClear"), fail: t("patResultFail"), failEnd: t("patResultFailEnd"), count: t("patMiss"), okCount: t("patOkCount") };
  patternMissTextRef.current = { extra: t("patMissExtra"), short: t("patMissShort"), wrong: t("patMissWrong"), early: t("patMissEarly"), late: t("patMissLate") };

  // お手本のクラップの切り替え。今のモードの目標の間隔で鳴らし、入力が始まったら止める。
  // モードの目標に付く設定なので、鳴るモード (Free / Constant / Sustain) のカードの中に差し込む
  const guideClapToggle = (
    <div className="flex items-center gap-2">
      <Checkbox
        id="guide-clap-on"
        checked={guideClapOn}
        onCheckedChange={(checked) => {
          const on = !!checked;
          setGuideClapOn(on); guideClapOnRef.current = on;
          guideClapRef.current.next = null;
          updateConfig("scratch", { guideClapOn: on });
        }}
      />
      <Label htmlFor="guide-clap-on" className="text-xs cursor-pointer">
        {t("guideClap")} {guideClapOn ? "ON" : "OFF"}
      </Label>
    </div>
  );

  // キーコンフィグ操作
  // キー設定を開いている間、入力中のレーンを毎フレーム調べる (変わったときだけ描き直す)
  useEffect(() => {
    if (!showConfig) return;
    let raf = 0;
    let prevKey = "";
    dialogHeldRef.current = new Set();
    dialogAxisRef.current = null;
    const loop = () => {
      const lanes = [...dialogHeldRef.current];
      // 軸は「離した」が無いので、最後の動きから AXIS_TIMEOUT の間だけ入力中とみなす
      const axis = dialogAxisRef.current;
      if (axis && performance.now() - axis.at < AXIS_TIMEOUT && !lanes.includes(axis.lane)) lanes.push(axis.lane);
      const key = lanes.sort().join(",");
      if (key !== prevKey) {
        prevKey = key;
        setActiveLanes(new Set(lanes));
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); setActiveLanes(new Set()); };
  }, [showConfig]);

  // 一括設定と、鍵盤の順番入力の入力待ちをやめる
  const stopBulk = () => { bulkRef.current = false; setBulkWaiting(false); seqRef.current = null; setSeqActive(false); };
  // 鍵盤の順番入力: 1 鍵から順に入力待ちにし、ボタンを押すたびに次の鍵盤へ進む
  const startSeq = () => {
    stopBulk();
    setConfirmClear(false);
    seqRef.current = [];
    setSeqActive(true);
    assigningRef.current = KEY_SEQ[0];
    setAssigningTarget(KEY_SEQ[0]);
    refreshControllers();
  };
  const stopSeq = () => { stopBulk(); assigningRef.current = null; setAssigningTarget(null); };
  // スクラッチの左右 (↶ と ↷) の割り当てを入れ替える。一括設定などで押し引きが逆になったとき用
  const swapScratch = () => {
    stopSeq();
    const cfg = keyConfigRef.current;
    applyInput({ ...cfg, SCR_NEG: cfg.SCR_POS ?? null, SCR_POS: cfg.SCR_NEG ?? null }, controllersRef.current, true);
  };
  const startAssigning = (target: string) => { stopBulk(); assigningRef.current = target; setAssigningTarget(target); };
  // 一括設定: 次に入力が来たコントローラーの、ボタン 1〜7 と X 軸をまとめて割り当てる
  const startBulk = () => {
    stopBulk();
    assigningRef.current = null; setAssigningTarget(null);
    setConfirmClear(false);
    bulkRef.current = true; setBulkWaiting(true);
    refreshControllers();
  };
  const clearBinding = (target: string) => {
    applyInput({ ...keyConfigRef.current, [target]: null }, controllersRef.current, true);
  };
  const clearAll = () => {
    applyInput({}, controllersRef.current, true);
    assigningRef.current = null; setAssigningTarget(null);
    stopBulk();
    setConfirmClear(false);
  };
  const closeConfig = () => { assigningRef.current = null; setAssigningTarget(null); stopBulk(); setConfirmClear(false); setShowConfig(false); };

  // KEY_DEFS imported from constants.ts

  return (
    <div className="min-h-screen bg-background text-foreground font-mono p-3 flex flex-col gap-2 items-center">

      {/* 上部の操作とメイン行。上部の 3 つの欄はメイン行の列 (左カラム / レーン / 右側) に幅を合わせる */}
      <div className="flex flex-col gap-2 max-w-full">
      {/* 上部: 左 = 表示言語 / レーンの上 = 再生の操作 (中央揃え) / 右 = 設定 */}
      <div className="flex gap-2 items-center">
        <div className="w-[170px] shrink-0 flex justify-start">
          {/* 表示言語 (選択肢は各言語の自称で固定) */}
          <Segmented<Lang>
            options={["ja", "en"]}
            value={lang}
            label={(l) => l === "ja" ? "日本語" : "English"}
            onChange={(l) => {
              setLang(l);
              updateConfig("display", { language: l });
            }}
            // 幅は文字数なりにする (等分だと、長い English が自分の幅に収まらず右の余白が無くなる)
            buttonClassName="flex-none h-7 px-2 whitespace-nowrap"
          />
        </div>
        <div className="shrink-0 flex gap-2 justify-center" style={{ width }}>
        <Button
          size="sm"
          variant="outline"
          onClick={startPlaying}
          disabled={mode === "live" || mode === "playing"}
          className="h-7 text-xs"
        >
          <Play className="w-3 h-3" /> {t("playFromHere")}
        </Button>
        <Button
          size="sm"
          variant={mode !== "live" ? "outline" : "secondary"}
          onClick={goLive}
          disabled={mode === "live"}
          className="h-7 text-xs"
        >
          <ChevronsRight className="w-3 h-3" /> {t("backToLive")}
        </Button>
        </div>
        <div className="flex-1 flex justify-end gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => setShowConfig(true)}
            className="h-7 text-xs"
          >
            <Settings className="w-3 h-3" /> {t("keyConfig")}
          </Button>
          {/* このアプリについて (バージョン、リポジトリ、設定フォルダー)。幅が無いのでアイコンだけにする */}
          <Button
            size="sm"
            variant="outline"
            onClick={() => setShowAbout(true)}
            className="h-7 w-7 px-0"
            aria-label={t("about")}
            title={t("about")}
          >
            <Info className="w-3.5 h-3.5" />
          </Button>
        </div>
      </div>

      {/* メイン行: モード別パネル + canvas + スライダー + 設定パネル */}
      <div className="flex items-start gap-2 overflow-x-auto">

        {/* 左カラム: モード選択 + モード固有カード */}
        <div className="flex flex-col gap-2 shrink-0 w-[170px]">
          {/* モード選択 (modeSelect) は各モードのカードの一番上に置き、カードの見出しを兼ねる。
              選んだ時点でそのモードは「入力で開始」の状態になる (Start 操作は無い)。 */}

        {/* Free モード: 設定は無いので、何をするモードかの説明だけを文字で置く */}
        {appMode === "free" && (
          <Card className="h-fit shrink-0 w-[170px]">
            {modeSelect}
            <CardContent className="px-3 py-3">
              <p className="text-xs leading-relaxed text-muted-foreground">{t("freeDesc")}</p>
              {/* グラフの目標線。選んだ刻み (n分) を BPM から ms に直した位置に線を引く */}
              <div className="flex items-center justify-between border-t border-border mt-2 pt-2">
                <span className="text-xs text-muted-foreground">{t("freeTarget")}</span>
                <Select
                  value={freeTargetDiv === null ? "none" : String(freeTargetDiv)}
                  onValueChange={(v) => {
                    const d = FREE_TARGET_DIVS.find(o => String(o) === v) ?? null;
                    setFreeTargetDiv(d);
                    freeTargetDivRef.current = d;
                    updateConfig("modes", { free: { targetNoteDiv: d } });
                  }}
                >
                  <SelectTrigger className="h-7 w-20 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none" className="text-xs">{t("none")}</SelectItem>
                    {FREE_TARGET_DIVS.map(d => (
                      <SelectItem key={d} value={String(d)} className="text-xs">{t("noteOpt", { d })}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {/* 基準線が何 ms の位置かの説明 (「=」の手前で折る)。基準線なしのときは出さない */}
              {freeTargetDiv !== null && bpm > 0 && (
                <p className="whitespace-pre-line text-xs leading-relaxed text-muted-foreground mt-1.5">
                  {emphasize(t("freeRefDesc", { bpm, div: freeTargetDiv, ms: Math.round(60000 / bpm / (freeTargetDiv / 4) * 10) / 10 }))}
                </p>
              )}
              <div className="border-t border-border mt-2 pt-2">{guideClapToggle}</div>
              {/* 動画と見比べる: 右側に動画の欄を出す (ウィンドウの幅が広がる) */}
              {VIDEO_COMPARE_SHOWN && (
                <div className="flex items-center gap-2 mt-2">
                  <Checkbox
                    id="video-on"
                    checked={videoSettings.on}
                    onCheckedChange={(checked) => handleVideoSettingsChange({ ...videoSettings, on: !!checked })}
                  />
                  <Label htmlFor="video-on" className="text-xs cursor-pointer">{t("videoCompare")}</Label>
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {/* チャレンジモード */}
        {appMode === "challenge" && (
        <Card className="h-fit shrink-0 w-[170px]">
          {modeSelect}
          <CardContent className="px-3 py-3 flex flex-col gap-2 items-center">
            {/* 時間選択ボタン: 選択中の時間は常に強調。選び直すと「入力で開始」に戻る */}
            <span className="text-xs text-muted-foreground self-start">{t("time")}</span>
            <div className="grid grid-cols-3 gap-1 w-full">
              {CHALLENGE_DURATIONS.map(d => (
                <Button
                  key={d}
                  size="sm"
                  variant="outline"
                  className={cn(
                    "text-xs px-1 h-7",
                    challengeDuration === d && "border-primary/55 bg-primary/20 text-primary-soft hover:bg-primary/25 hover:text-primary-soft",
                  )}
                  disabled={challengeState === "running"}
                  onClick={() => {
                    setChallengeDuration(d);
                    challengeDurationRef.current = d;
                    updateConfig("modes", { challenge: { duration: d } });
                    resetChallenge("ready");
                  }}
                >
                  {d === 60 ? "1m" : `${d}s`}
                </Button>
              ))}
            </div>

            {/* タイマー表示 */}
            <div className={`font-mono text-3xl font-bold tabular-nums text-center w-full ${
              challengeState === "running"
                ? "text-foreground"
                : challengeState === "ready" ? "text-zinc-500"
                : challengeState === "done" ? "text-zinc-500"
                : "text-zinc-700"
            }`}>
              {challengeState === "running"
                ? challengeTimeLeft.toFixed(2)
                : challengeState === "ready"
                ? `${challengeDuration}.00`
                : challengeState === "done"
                ? "0.00"
                : "0.00"}
            </div>

            {/* カウント表示（SCR/KEY自動判別） */}
            <div className="text-center w-full">
              <span className="text-xs text-muted-foreground">
                {t(challengeInputType === "key" ? "presses" : "scratches")}
              </span>
              <div className={`font-mono text-3xl font-bold tabular-nums ${
                challengeState === "running" || challengeState === "done"
                  ? "text-foreground"
                  : "text-zinc-700"
              }`}>
                {challengeState === "running"
                  ? (challengeInputType === "key" ? challengeKeyCount : challengeScrCount)
                  : challengeState === "done" && challengeResult
                  ? challengeResult.count
                  : "—"}
              </div>
            </div>

            {/* RUNNING: リセットボタン (入力待ちに戻る) */}
            {challengeState === "running" && (
              <Button
                size="sm" variant="ghost"
                className="text-xs"
                onClick={() => resetChallenge("ready")}
              >
                {t("reset")}
              </Button>
            )}

            {/* DONE: 結果詳細 */}
            {challengeState === "done" && challengeResult && (
              <div className="text-center flex flex-col gap-1 w-full">
                <div className="text-base font-bold text-green-400">FINISH!</div>
                {challengeInputType === "key" ? (
                  <span className="text-xs text-zinc-400">
                    {t("perSec", { v: (challengeResult.count / challengeResult.duration).toFixed(1) })}
                  </span>
                ) : (
                  challengeResult.avgMs !== null && (
                    <div className="flex flex-col gap-0">
                      <span className="text-xs text-zinc-400">
                        {t("avg", { ms: fmtMs(challengeResult.avgMs) })}
                      </span>
                      {challengeResult.noteDivision !== null && (
                        <span className="text-xs text-zinc-500">
                          (BPM{bpm} {t("noteApprox", { d: challengeResult.noteDivision })})
                        </span>
                      )}
                    </div>
                  )
                )}
                <a
                  href={`https://twitter.com/intent/tweet?text=${encodeURIComponent(
                    challengeInputType === "key"
                      ? t("tweetKey", { dur: challengeResult.duration === 60 ? "1m" : `${challengeResult.duration}s`, n: challengeResult.count, key: challengeKeyLabel.replace("KEY", "") })
                        + `\n${t("perSec", { v: (challengeResult.count / challengeResult.duration).toFixed(1) })}`
                        + "\n#daken_trainer"
                      : t("tweetScr", { dur: challengeResult.duration === 60 ? "1m" : `${challengeResult.duration}s`, n: challengeResult.count })
                        + (challengeResult.avgMs !== null
                          ? `\n${t("avg", { ms: fmtMs(challengeResult.avgMs) })}`
                            + (challengeResult.noteDivision !== null ? ` (BPM${bpm} ${t("noteApprox", { d: challengeResult.noteDivision })})` : "")
                          : "")
                        + "\n#daken_trainer"
                  )}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-1 inline-flex items-center justify-center gap-1 text-xs px-3 py-1.5 rounded border border-border text-muted-foreground hover:text-foreground hover:border-zinc-500 transition-colors"
                >
                  Share on 𝕏
                </a>
              </div>
            )}

            {/* 次に何をすればよいか (Constant と同じ規則) */}
            {challengeState === "ready" && (
              <span className="text-xs animate-pulse">{t("promptStart")}</span>
            )}
            {challengeState === "done" && (challengeArmed ? (
              <span className="text-xs animate-pulse">{t("promptRetry")}</span>
            ) : (
              <span className="text-xs text-muted-foreground">{t("promptKeep")}</span>
            ))}
          </CardContent>
        </Card>
        )}

        {/* ドリルモード */}
        {appMode === "drill" && (
          <DrillMode
            onScratchReset={onScratchReset}
            offScratchReset={offScratchReset}
            onScratchChange={onScratchChange}
            offScratchChange={offScratchChange}
            onComplete={handleDrillComplete}
          />
        )}

        {/* Constantモード */}
        {appMode === "constant" && (
          <ConstantMode
            header={modeSelect}
            guide={guideClapToggle}
            onAnyInput={onAnyInput}
            offAnyInput={offAnyInput}
            onGraphLaneInterval={onGraphLaneInterval}
            offGraphLaneInterval={offGraphLaneInterval}
            onGraphLaneReset={onGraphLaneReset}
            offGraphLaneReset={offGraphLaneReset}
            switchGraphLane={switchGraphLane}
            setScrResetMs={setScrResetMs}
            onComplete={handleConstantComplete}
            onDeviation={markChartFail}
            settings={constantSettings}
            onSettingsChange={handleConstantSettingsChange}
            bpm={bpm}
            t={t}
          />
        )}

        {/* Patternモード */}
        {appMode === "pattern" && (
          <PatternMode
            header={modeSelect}
            onAnyInput={onAnyInput}
            offAnyInput={offAnyInput}
            engine={patternEngine}
            bpm={bpm}
            onBpmChange={applyBpm}
            settings={patternSettings}
            onSettingsChange={handlePatternSettingsChange}
            side={side}
            t={t}
            histIndex={patternHist}
            onHist={selectPatternHist}
          />
        )}

        {/* Sustainモード */}
        {appMode === "sustain" && (
          <SustainMode
            header={modeSelect}
            guide={guideClapToggle}
            onAnyInput={onAnyInput}
            offAnyInput={offAnyInput}
            onGraphLaneInterval={onGraphLaneInterval}
            offGraphLaneInterval={offGraphLaneInterval}
            onGraphLaneReset={onGraphLaneReset}
            offGraphLaneReset={offGraphLaneReset}
            switchGraphLane={switchGraphLane}
            setScrResetMs={setScrResetMs}
            onDeviation={markChartFail}
            settings={sustainSettings}
            onSettingsChange={handleSustainSettingsChange}
            bpm={bpm}
            t={t}
          />
        )}

        </div>
        {/* 左カラム end */}

        {/* Canvas */}
        <canvas
          ref={canvasRef}
          width={width}
          height={CANVAS_H}
          className="block border border-border cursor-grab shrink-0"
        />

        {/* 縦スライダー */}
        <input
          ref={sliderRef}
          type="range"
          min={0}
          defaultValue={0}
          onChange={onSliderChange}
          className="timeline-slider cursor-pointer shrink-0"
          style={{ writingMode: "vertical-lr", width: 28, height: CANVAS_H }}
        />

        {/* グリッド + メトロノーム設定 + SCR情報 */}
        <div className="flex flex-col gap-2 shrink-0 min-w-[180px]">
        <Card className="h-fit">
          <CardHeader className="pb-2 pt-3 px-3">
            <CardTitle className="text-xs text-muted-foreground">{t("settings")}</CardTitle>
          </CardHeader>
          <CardContent className="px-3 pb-3 flex flex-col gap-2">
            {/* 1P / 2P */}
            <RadioGroup
              value={side}
              onValueChange={(v) => {
                const s = v as "1P" | "2P";
                setSide(s); sideRef.current = s;
                // 割り当ても、選んだ側のものに切り替える
                keyConfigRef.current = keyConfigsRef.current[s];
                setKeyConfig(keyConfigRef.current);
                updateConfig("display", { side: s });
              }}
              className="flex gap-3"
            >
              {(["1P", "2P"] as const).map(s => (
                <div key={s} className="flex items-center gap-2">
                  <RadioGroupItem value={s} id={`side-${s}`} />
                  <Label htmlFor={`side-${s}`} className="text-xs cursor-pointer">{s}</Label>
                </div>
              ))}
            </RadioGroup>

            {/* 緑数字 */}
            <div className="flex items-center justify-between border-t border-border pt-2">
              <span className="text-xs text-muted-foreground">{t("greenNum")}</span>
              <input
                type="number"
                min={100} max={3000}
                value={greenNumText}
                onChange={e => {
                  setGreenNumText(e.target.value);
                  const v = parseInt(e.target.value);
                  if (!isNaN(v) && v >= 100 && v <= 3000) {
                    setGreenNum(v); greenNumRef.current = v;
                    updateConfig("display", { greenNum: v });
                  }
                }}
                onBlur={e => {
                  const v = parseInt(e.target.value);
                  const resolved = (!isNaN(v) && v >= 100 && v <= 3000) ? v : GREEN_NUM_DEFAULT;
                  setGreenNum(resolved); greenNumRef.current = resolved;
                  setGreenNumText(String(resolved));
                  updateConfig("display", { greenNum: resolved });
                }}
                className="w-16 bg-input border border-border text-foreground font-mono text-sm px-1.5 py-0.5 rounded"
              />
            </div>

            <div className="border-t border-border pt-2">
              <span className="text-xs text-muted-foreground">{t("grid")}</span>
            </div>
            <RadioGroup
              value={gridMode}
              onValueChange={(v) => {
                const m = v as GridMode;
                setGridMode(m); gridModeRef.current = m;
                updateConfig("display", { gridMode: m });
              }}
              className="flex flex-col gap-1"
            >
              {(["time", "bpm", "scr"] as GridMode[]).map(m => (
                <div key={m} className="flex items-center gap-2">
                  <RadioGroupItem value={m} id={`grid-${m}`} />
                  <Label htmlFor={`grid-${m}`} className="text-xs cursor-pointer">
                    {m === "time" ? t("gridTime") : m === "bpm" ? "BPM" : t("gridScr")}
                  </Label>
                </div>
              ))}
            </RadioGroup>

            {/* 補助線間隔 (BPM/Scratch基点 モード時のみ意味あり) */}
            {(gridMode === "bpm" || gridMode === "scr") && (
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground">{t("gridSub")}</span>
                <Select
                  value={String(gridSub)}
                  onValueChange={(v) => {
                    const s = Number(v) as 4 | 8 | 16;
                    setGridSub(s);
                    gridSubRef.current = s;
                    updateConfig("display", { gridSubdivision: s });
                  }}
                >
                  <SelectTrigger className="h-7 w-20 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {([4, 8, 16] as const).map(d => (
                      <SelectItem key={d} value={String(d)} className="text-xs">{t("noteOpt", { d })}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {/* BPM（常時表示） */}
            <div className="flex items-center justify-between border-t border-border pt-2">
              <span className="text-xs text-muted-foreground">BPM</span>
              <input
                type="number"
                min={1} max={999}
                value={bpmText}
                onChange={e => {
                  setBpmText(e.target.value);
                  const v = parseInt(e.target.value);
                  if (!isNaN(v) && v >= 1 && v <= 999) {
                    setBpm(v); bpmRef.current = v;
                    metroNextBeatRef.current = null;
                    updateConfig("tempo", { bpm: v });
                  }
                }}
                onBlur={e => {
                  const v = parseInt(e.target.value);
                  const resolved = (!isNaN(v) && v >= 1 && v <= 999) ? v : 150;
                  setBpm(resolved); bpmRef.current = resolved;
                  setBpmText(String(resolved));
                  metroNextBeatRef.current = null;
                  updateConfig("tempo", { bpm: resolved });
                }}
                className="w-16 bg-input border border-border text-foreground font-mono text-sm px-1.5 py-0.5 rounded"
              />
            </div>

            {/* キー音: スクラッチと鍵盤を動かしたときの音。選んだときに、その音を 1 回鳴らす */}
            <div className="flex flex-col gap-2 border-t border-border pt-2">
            <span className="text-xs text-muted-foreground">{t("soundKeys")}</span>
            <div className="flex items-center justify-between" title={t("soundDirHint")}>
              <span className="text-xs">{t("soundScratch")}</span>
              <Select
                value={scratchSound}
                onValueChange={(v) => {
                  const id = normalizeScratchSound(v, true);
                  if (id === scratchSoundRef.current) return;
                  setScratchSound(id); scratchSoundRef.current = id;
                  scratchPreviewRef.current = true;
                  updateConfig("sound", { scratchSound: id });
                }}
              >
                <SelectTrigger className="h-7 w-[92px] text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {SCRATCH_SOUNDS.map(id => (
                    <SelectItem key={id} value={id} className="text-xs">{t(SCRATCH_SOUND_LABELS[id])}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-xs">{t("soundKeyboard")}</span>
              <Select
                value={keySound}
                onValueChange={(v) => {
                  const id = normalizeKeySound(v);
                  setKeySound(id); keySoundRef.current = id;
                  updateConfig("sound", { keySound: id });
                  prepareKeySound();
                  playKeySound(id, "KEY1");
                }}
              >
                <SelectTrigger className="h-7 w-[92px] text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {KEY_SOUNDS.map(id => (
                    <SelectItem key={id} value={id} className="text-xs">{t(KEY_SOUND_LABELS[id])}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {/* スクラッチと鍵盤の音の音量 */}
            <div className="flex items-center justify-between">
              <span className="text-xs text-muted-foreground">{t("volume")}</span>
              <Slider
                min={0} max={1} step={0.05}
                value={[soundVol]}
                onValueChange={([v]) => { setSoundVol(v); updateConfig("sound", { volume: v }); }}
                className="w-20"
              />
            </div>
            </div>

            {/* メトロノーム */}
            <div className="flex flex-col gap-2 border-t border-border pt-2">
              <span className="text-xs text-muted-foreground">{t("metronome")}</span>
              <div className="flex items-center gap-2">
                <Checkbox
                  id="metro-on"
                  checked={metroOn}
                  onCheckedChange={(checked) => {
                    const on = !!checked;
                    setMetroOn(on); metroOnRef.current = on;
                    metroNextBeatRef.current = null;
                    updateConfig("tempo", { metronome: { on, div: metroDivRef.current, vol: metroVolRef.current } });
                    if (on && !audioCtxRef.current) audioCtxRef.current = new AudioContext();
                    if (on && audioCtxRef.current?.state === "suspended") audioCtxRef.current.resume();
                  }}
                />
                <Label htmlFor="metro-on" className="text-xs cursor-pointer">
                  {metroOn ? "ON" : "OFF"}
                </Label>
              </div>
              <RadioGroup
                value={String(metroDiv)}
                onValueChange={(v) => {
                  const d = Number(v) as 4 | 8;
                  setMetroDiv(d); metroDivRef.current = d;
                  metroNextBeatRef.current = null;
                  updateConfig("tempo", { metronome: { on: metroOnRef.current, div: d, vol: metroVolRef.current } });
                }}
                className="flex gap-3"
              >
                {([4, 8] as const).map(d => (
                  <div key={d} className="flex items-center gap-1">
                    <RadioGroupItem value={String(d)} id={`metro-${d}`} />
                    <Label htmlFor={`metro-${d}`} className="text-xs cursor-pointer">{t("noteOpt", { d })}</Label>
                  </div>
                ))}
              </RadioGroup>
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground">{t("volume")}</span>
                <Slider
                  min={0} max={1} step={0.05}
                  value={[metroVol]}
                  onValueChange={([v]) => {
                    setMetroVol(v); metroVolRef.current = v;
                    updateConfig("tempo", { metronome: { on: metroOnRef.current, div: metroDivRef.current, vol: v } });
                  }}
                  className="w-20"
                />
              </div>
            </div>

            {/* 最大間隔 (連皿しきい値) */}
            <div className="flex items-center justify-between border-t border-border pt-2">
              <span className="text-xs text-muted-foreground">{t("maxGap")}</span>
              <Select
                value={String(scrResetMsBase)}
                onValueChange={(v) => {
                  const ms = parseInt(v);
                  if (![300, 400, 500].includes(ms)) return;
                  setScrResetMsBase(ms);
                  scrResetMsBaseRef.current = ms;
                  scrResetMsRef.current = ms;
                  updateConfig("scratch", { resetMs: ms });
                }}
              >
                <SelectTrigger className="h-7 w-20 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {([500, 400, 300] as const).map(ms => (
                    <SelectItem key={ms} value={String(ms)} className="text-xs">{ms}ms</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </CardContent>
        </Card>
        </div>

        {/* 動画と見比べる (Free で有効にしたときだけ) */}
        {showVideo && (
          <VideoPanel
            settings={videoSettings}
            onSettingsChange={handleVideoSettingsChange}
            nowMs={appNowMs}
            playTimelineFrom={playTimelineFrom}
            pauseTimeline={pauseTimeline}
            goLive={goLive}
            t={t}
          />
        )}
      </div>
      </div>


      {/* Pattern のときは、入力の間隔のグラフの代わりに、挑戦ごとの記録のグラフを出す */}
      {appMode === "pattern" && (
        <PatternChart
          engine={patternEngine} histIndex={patternHist ?? patternViewIdx} onHist={pinPatternHist} onPreview={previewPatternHist} t={t}
          overflow={chartOverflow}
          onOverflowChange={(o) => {
            setChartOverflow(o);
            chartOverflowRef.current = o;
            setChartTooltip(null);
            updateConfig("display", { chartOverflow: o });
          }}
        />
      )}

      {/* 棒グラフ (Canvas)。Pattern のときは隠すだけにする (外すと、描画ループが持っているキャンバスが無くなる) */}
      <Card className={appMode === "pattern" ? "hidden" : "w-full"}>
        <CardHeader className="pb-1 pt-3 px-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <CardTitle className="text-xs text-muted-foreground">{t("input")}</CardTitle>
              {/* グラフの対象レーン。手で選べるのは Free のときだけ。
                  自動 = 最後に入力したレーンを追う / レーンを選ぶ = そのレーンだけを常に表示する。
                  Challenge / Constant / Sustain は常に自動検出なので、今どのレーンを見ているかが
                  分かるよう、操作不可のまま「自動 (レーン名)」と表示する */}
              {(
                <Select
                  value={appMode === "free" && graphLanePin !== null ? graphLanePin : "auto"}
                  disabled={appMode !== "free"}
                  onValueChange={(v) => {
                    const pin = v === "auto" ? null : v;
                    graphLanePinRef.current = pin;
                    setGraphLanePin(pin);
                    if (pin !== null) switchGraphLane(pin);
                  }}
                >
                  <SelectTrigger className="h-6 w-36 text-xs">
                    <SelectValue>
                      {appMode === "free" && graphLanePin !== null
                        ? laneLabel(graphLanePin)
                        : `${t("auto")} (${laneLabel(graphLane)})`}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto" className="text-xs">{t("auto")}</SelectItem>
                    {ALL_LANES_SHOWN && <SelectItem value={ALL_LANES} className="text-xs">{t("allLanes")}</SelectItem>}
                    <SelectItem value="SCR" className="text-xs">Scratch</SelectItem>
                    {LANE_DEFS.filter(l => l.id.startsWith("KEY")).map(l => (
                      <SelectItem key={l.id} value={l.id} className="text-xs">{l.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
            <div className="flex items-center gap-2">
              {/* 縦軸の上限。間隔(ms) 表示のときだけ意味がある。
                  Constant / Sustain では「フォーカス」(目標や上限の線のまわりに拡大) も選べる。
                  ms の上限は全モード共通。フォーカスは保存せず、モードを切り替えると戻る */}
              {chartScale === "linear" && (
                <Select
                  value={(appMode === "constant" || appMode === "sustain") && chartFocus ? "focus" : String(chartMaxMs)}
                  onValueChange={(v) => {
                    if (v === "focus") {
                      setChartFocus(true);
                      chartFocusRef.current = true;
                      return;
                    }
                    const ms = v === "auto" ? "auto" as const : CHART_MAX_MS_OPTIONS.find(o => o === Number(v));
                    if (ms === undefined) return;
                    setChartMaxMs(ms);
                    chartMaxMsRef.current = ms;
                    setChartFocus(false);
                    chartFocusRef.current = false;
                    updateConfig("display", { chartMaxMs: ms });
                  }}
                >
                  <SelectTrigger className="h-6 w-auto gap-1 px-2 text-xs" aria-label={t("axisMaxLabel")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(appMode === "constant" || appMode === "sustain") && (
                      <SelectItem value="focus" className="text-xs">{t("axisFocus")}</SelectItem>
                    )}
                    <SelectItem value="auto" className="text-xs">{t("axisMaxAuto")}</SelectItem>
                    {CHART_MAX_MS_OPTIONS.map(ms => (
                      <SelectItem key={ms} value={String(ms)} className="text-xs">{t("axisMax", { ms })}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              {/* 線の種類: 1 回ごとの点をつなぐ / 移動平均。点はどちらでも出る */}
              <Segmented<ChartLine>
                options={CHART_LINES}
                value={chartLine}
                label={(l) => t(l === "raw" ? "lineRaw" : "lineTrend")}
                onChange={(l) => {
                  setChartLine(l);
                  chartLineRef.current = l;
                  updateConfig("display", { chartLine: l });
                }}
                buttonClassName="flex-none px-2 whitespace-nowrap"
              />
              {/* バーが端まで来たあとの見せ方: 最新を追ってスクロール / 細くして全部表示 */}
              <Segmented<ChartOverflow>
                options={CHART_OVERFLOWS}
                value={chartOverflow}
                label={(o) => t(o === "scroll" ? "overflowScroll" : "overflowFit")}
                onChange={(o) => {
                  setChartOverflow(o);
                  chartOverflowRef.current = o;
                  setChartTooltip(null);
                  updateConfig("display", { chartOverflow: o });
                }}
                buttonClassName="flex-none px-2 whitespace-nowrap"
              />
              {/* Y軸の読み方: 間隔 (ms。標準) / 刻み (何分相当か) */}
              <Segmented<ChartScale>
                options={CHART_SCALES}
                value={chartScale}
                label={(s) => t(s === "linear" ? "scaleMs" : "scaleNote")}
                onChange={(s) => {
                  setChartScale(s);
                  chartScaleRef.current = s;
                  updateConfig("display", { chartScale: s });
                }}
                buttonClassName="flex-none px-2 whitespace-nowrap"
              />
            </div>
          </div>
        </CardHeader>
        <CardContent className="px-3 pb-3 flex">
          {/* 入力情報 (グラフと同じ入力の結果なので同じ欄に置く)。行数は固定で、値が無いときは「—」 */}
          <div className="w-[146px] shrink-0 pr-3 mr-1 border-r border-border flex flex-col gap-1.5">
            <div className="flex items-baseline justify-between">
              <span className="text-xs text-muted-foreground">{t("infoCount")}</span>
              <span className={`text-2xl leading-none font-bold tabular-nums ${inputInfo.count > 0 ? "text-white" : "text-muted"}`}>
                {inputInfo.count > 0 ? inputInfo.count : "—"}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-xs text-muted-foreground">{t("infoInterval")}</span>
              <span className={`text-xs tabular-nums font-mono ${inputActive ? "text-white" : "text-zinc-400"}`}>
                {inputInfo.intervalMs !== null ? `${fmtMs(inputInfo.intervalMs)}ms` : "—"}
              </span>
            </div>
            {/* マウスを乗せるとグラフに平均の線が出る行。乗っていることが分かるよう、背景を付けて見出しを白くする */}
            <div
              className="group flex items-center justify-between cursor-default -mx-2 px-2 -my-0.5 py-0.5 rounded hover:bg-white/10"
              onMouseEnter={() => { chartAvgHoverRef.current = true; }}
              onMouseLeave={() => { chartAvgHoverRef.current = false; }}
            >
              <span className="text-xs text-muted-foreground group-hover:text-white">{t("infoAvg")}</span>
              <span className={`text-xs tabular-nums font-mono ${inputActive ? "text-white" : "text-zinc-400"}`}>
                {inputInfo.avgIntervalMs !== null ? `${fmtMs(inputInfo.avgIntervalMs)}ms` : "—"}
              </span>
            </div>
            {/* 押し / 引きの平均。色見本がグラフの凡例を兼ねる。押しを先に並べる
                (1P は ↶ = -1 が押し、2P は ↷ = +1 が押し)。鍵盤には押し引きが無いので Scratch のときだけ出す。
                欄の高さはグラフの高さで決まるので、出し入れしてもカードの高さは変わらない */}
            {/* 鍵盤: 間隔の内訳 (押している時間 / 離している時間) の平均。
                アイコンは鍵盤の状態 (光っている低い鍵盤 = 押している / 消えている高い鍵盤 = 離している) で、
                塗り = グラフの実線、点線の枠 = グラフの点線に対応する。
                マウスを乗せると、グラフのその線を濃くする */}
            {/* 全レーン: 同時押しのずれ (最初の入力から最後の入力まで) の平均と最大 */}
            {graphLane === ALL_LANES && (
            <div className="flex flex-col gap-1.5 border-t border-border pt-1.5">
              {([["skewAvg", inputInfo.avgSkewMs], ["skewMax", inputInfo.maxSkewMs]] as const).map(([key, v]) => (
                <div key={key} className="flex items-center justify-between">
                  <span className="text-xs text-muted-foreground">{t(key)}</span>
                  <span className={`text-xs tabular-nums font-mono ${inputActive ? "text-white" : "text-zinc-400"}`}>
                    {v !== null && v !== undefined ? `${fmtMs(v)}ms` : "—"}
                  </span>
                </div>
              ))}
            </div>
            )}
            {graphLane !== "SCR" && graphLane !== ALL_LANES && (
            <div className="flex flex-col gap-1.5 border-t border-border pt-1.5">
              {([["keyHoldAvg", inputInfo.avgHoldMs, "hold"], ["keyGapAvg", inputInfo.avgGapMs, "gap"]] as const).map(([key, v, which]) => (
                <div
                  key={key}
                  className="group flex items-center justify-between cursor-default -mx-2 px-2 -my-0.5 py-0.5 rounded hover:bg-white/10"
                  onMouseEnter={() => { chartKeyFocusRef.current = which; }}
                  onMouseLeave={() => { chartKeyFocusRef.current = null; }}
                >
                  <span className="flex items-center gap-1 text-xs text-muted-foreground group-hover:text-white">
                    <KeyStateIcon state={which} color={laneAccentColor(graphLane, 0, side)} />
                    {t(key)}
                  </span>
                  <span className={`text-xs tabular-nums font-mono ${inputActive ? "text-white" : "text-zinc-400"}`}>
                    {v !== null ? `${fmtMs(v)}ms` : "—"}
                  </span>
                </div>
              ))}
            </div>
            )}
            {graphLane === "SCR" && (
            <div className="flex flex-col gap-1.5 border-t border-border pt-1.5">
              {(side === "1P" ? [-1, 1] : [1, -1]).map((dir, i) => {
                const v = dir < 0 ? inputInfo.avgNegMs : inputInfo.avgPosMs;
                return (
                  <div
                    key={dir}
                    className="group flex items-center justify-between cursor-default -mx-2 px-2 -my-0.5 py-0.5 rounded hover:bg-white/10"
                    onMouseEnter={() => { chartEmphasisDirRef.current = dir; }}
                    onMouseLeave={() => { chartEmphasisDirRef.current = null; }}
                  >
                    <span className="flex items-center gap-1 text-xs text-muted-foreground group-hover:text-white">
                      <span className="w-2.5 h-1 shrink-0" style={{ background: laneAccentColor("SCR", dir, side) }} />
                      {/* 回転の向き (ツールチップの矢印と同じ)。押し / 引きがどちら回りかを示す */}
                      <span className="shrink-0" style={{ color: laneAccentColor("SCR", dir, side) }}>{dir > 0 ? "↷" : "↶"}</span>
                      {t(i === 0 ? "scrPushAvg" : "scrPullAvg")}
                    </span>
                    <span className={`text-xs tabular-nums font-mono ${inputActive ? "text-white" : "text-zinc-400"}`}>
                      {v !== null ? `${fmtMs(v)}ms` : "—"}
                    </span>
                  </div>
                );
              })}
            </div>
            )}
          </div>
          <div className="relative flex-1 min-w-0">
            <div
              className="relative overflow-x-auto"
              ref={chartContainerRef}
              onWheel={(e) => {
                e.preventDefault();
                if (chartContainerRef.current) {
                  chartContainerRef.current.scrollLeft += e.deltaY;
                }
              }}
            >
              <canvas
                ref={chartCanvasRef}
                width={CHART_W}
                height={CHART_H}
                className="block mb-1"
                onMouseMove={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const x = e.clientX - rect.left;
                  const intervals = intervalHistoryRef.current;
                  if (intervals.length === 0) return;
                  const barW = chartBarWRef.current;
                  const barIdx = Math.floor((x - CHART_PAD_L) / barW);
                  if (barIdx >= 0 && barIdx < intervals.length) {
                    const entry = intervals[barIdx];
                    const barCenterX = CHART_PAD_L + barIdx * barW + barW / 2;
                    timelineHoverRef.current = false;
                    setChartTooltip({ x: barCenterX, y: e.clientY - rect.top, entry, idx: barIdx + 1 });
                    // レーンの表示を、この入力が中央に来る位置へ動かす (マウスを外すと戻る)
                    if (entry.t !== undefined) previewTimelineAt(entry.t);
                  } else {
                    setChartTooltip(null);
                    endTimelinePreview();
                  }
                }}
                onMouseLeave={() => { setChartTooltip(null); endTimelinePreview(); }}
                // クリック: レーンの表示をその位置で停止したままにする
                onClick={pinTimelinePreview}
              />
            </div>
            {/* ツールチップ。横スクロールの枠の外に置く (枠の中だと端で切れる)。
                位置は描画ループが毎フレーム決める (placeChartTooltip)。それまでの 1 フレームは画面の外に置く */}
              {chartTooltip && (
                <div
                  ref={chartTooltipRef}
                  className="pointer-events-none absolute z-10 border border-zinc-600 rounded px-2 py-1 text-xs whitespace-nowrap"
                  style={{ left: -9999, top: 0, background: "rgba(20,20,20,0.95)" }}
                >
                  <span className="text-muted-foreground">#{chartTooltip.idx}</span>
                  {graphLane === "SCR" && (
                    <span style={{ color: laneAccentColor("SCR", chartTooltip.entry.dir, side) }} className="ml-2">
                      {chartTooltip.entry.dir > 0 ? "↷" : "↶"}
                    </span>
                  )}
                  {/* 全レーン: どのレーンの入力か (同時押しは + でつなぐ) と、同時押しのずれ */}
                  {chartTooltip.entry.lanes && (
                    <span className="ml-2 text-zinc-300">
                      {chartTooltip.entry.lanes.map(laneLabel).join("+")}
                      {chartTooltip.entry.skewMs !== undefined && (
                        <span className="ml-1 text-muted-foreground">(±{fmtMs(chartTooltip.entry.skewMs)}ms)</span>
                      )}
                    </span>
                  )}
                  {/* 連続の 1 回目は間隔を持たない (ms: 0 のダミー) ので、数値の代わりに「開始」と出す */}
                  <span className="ml-1 text-foreground">
                    {chartTooltip.entry.ms === 0 ? t("chartStart") : `${fmtMs(chartTooltip.entry.ms)}ms`}
                  </span>
                  {bpm > 0 && chartTooltip.entry.ms !== 0 && (
                    <span className="ml-2 text-muted-foreground">
                      {t("noteApprox", { d: nearestNoteDiv(chartTooltip.entry.ms, bpm) })}
                    </span>
                  )}
                </div>
              )}
            {/* Y軸ラベル overlay: 横スクロールしても常に左端に固定表示 */}
            <canvas
              ref={axisCanvasRef}
              width={CHART_PAD_L}
              height={CHART_H}
              className="absolute left-0 top-0 pointer-events-none"
            />
          </div>
        </CardContent>
      </Card>

      {/* キーコンフィグ ダイアログ */}
      {/* このアプリについて */}
      <Dialog open={showAbout} onOpenChange={setShowAbout}>
        <DialogContent className="bg-zinc-900 border-border w-[360px] font-mono opacity-100">
          <DialogHeader>
            <DialogTitle className="text-lg text-muted-foreground">{t("about")}</DialogTitle>
          </DialogHeader>
          <div className="flex items-center gap-3">
            <img src={appIconUrl} alt="" className="w-12 h-12 shrink-0" />
            <div className="flex flex-col">
              <span className="text-base font-bold text-foreground">Daken Trainer</span>
              <span className="text-xs text-muted-foreground tabular-nums">{appVersion ? `v${appVersion}` : " "}</span>
            </div>
          </div>
          <p className="text-xs leading-relaxed text-zinc-300">{t("aboutDesc")}</p>
          <div className="flex flex-col gap-2 border-t border-border pt-3">
            <Button
              variant="outline"
              size="sm"
              className="justify-start text-xs"
              onClick={() => { openUrl(REPO_URL).catch(console.error); }}
            >
              <ExternalLink className="w-3 h-3" /> GitHub
            </Button>
            {/* 設定ファイル (config.json) のあるフォルダーをエクスプローラーで開く */}
            <Button
              variant="outline"
              size="sm"
              className="justify-start text-xs"
              onClick={() => { invoke("open_app_data_dir").catch(console.error); }}
            >
              <FolderOpen className="w-3 h-3" /> {t("openConfigDir")}
            </Button>
            {/* 入力チェック: About を閉じて、入力チェックの画面を開く */}
            <Button
              variant="outline"
              size="sm"
              className="justify-start text-xs"
              onClick={() => { setShowAbout(false); setShowInputMonitor(true); }}
            >
              <Activity className="w-3 h-3" /> {t("inputCheck")}
            </Button>
          </div>
          <div className="flex justify-end mt-1">
            <Button variant="outline" size="sm" onClick={() => setShowAbout(false)}>{t("close")}</Button>
          </div>
        </DialogContent>
      </Dialog>

      <InputMonitor open={showInputMonitor} onOpenChange={setShowInputMonitor} t={t} />

      {/* 新しいバージョンのお知らせ (起動時に見つかったときだけ出る) */}
      <Dialog open={showUpdate && updateInfo !== null} onOpenChange={setShowUpdate}>
        <DialogContent className="bg-zinc-900 border-border w-[360px] font-mono opacity-100">
          <DialogHeader>
            <DialogTitle className="text-lg text-muted-foreground">{t("updateTitle")}</DialogTitle>
          </DialogHeader>
          <p className="text-xs leading-relaxed text-zinc-300 whitespace-pre-line">
            {t("updateDesc", { latest: `v${updateInfo?.version ?? ""}`, current: `v${appVersion}` })}
          </p>
          <div className="flex justify-end gap-2 mt-1">
            <Button variant="outline" size="sm" onClick={() => setShowUpdate(false)}>{t("close")}</Button>
            <Button
              size="sm"
              onClick={() => {
                if (updateInfo) openUrl(updateInfo.url).catch(console.error);
                setShowUpdate(false);
              }}
            >
              <ExternalLink className="w-3 h-3" /> {t("updateOpen")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={showConfig} onOpenChange={(open) => { if (!open) closeConfig(); }}>
        {/* ボタン以外の何もないところをクリックしたら、入力待ち (個別 / 一括) をやめる */}
        <DialogContent
          className="bg-zinc-900 border-border w-[600px] max-w-[600px] p-8 font-mono opacity-100"
          onClick={(e) => {
            if ((e.target as HTMLElement).closest("[data-bind-tile],button")) return;
            assigningRef.current = null; setAssigningTarget(null);
            stopBulk();
          }}
        >
          <DialogHeader>
            {/* 割り当ては 1P 用と 2P 用が別。今の側 (設定の 1P / 2P) のものだけを出す */}
            <DialogTitle className="text-lg text-muted-foreground">
              {t("keyConfig")} ({side})
            </DialogTitle>
          </DialogHeader>

          {/* 一括設定: 押してからコントローラーを操作すると、ボタン 1〜7 と X 軸をまとめて割り当てる。
              設定の入口なので見出しのすぐ下に置く (消す操作の全クリアとは離す) */}
          <div className="flex items-center gap-3">
            <Button
              variant={bulkWaiting ? "default" : "secondary"}
              size="sm"
              // 面は鍵盤のボタンと同じ色。背景 (zinc-900) に沈まないよう、明るい枠を付ける
              // (カーソルを乗せると面が明るくなる。入力待ちの間は青い「キャンセル」になる)
              // 幅は固定 (「一括設定」と「キャンセル」で幅が変わると、横の説明文が動く)。枠の太さもそろえる
              className={cn("shrink-0 w-[104px] border", bulkWaiting ? "border-transparent" : "bg-[#2b2b2f] hover:bg-zinc-600 border-zinc-400 text-white")}
              onClick={() => (bulkWaiting ? stopBulk() : startBulk())}
            >
              {t(bulkWaiting ? "cancel" : "bulkBind")}
            </Button>
            <span className="text-xs text-muted-foreground">{t("bulkHint")}</span>
          </div>

          <div className={`flex items-start gap-6 mt-5 justify-center ${side === "2P" ? "flex-row-reverse" : ""}`}>
            <div className="flex flex-col items-center gap-2">
            {/* スクラッチの左右 (↶ と ↷) の割り当てを入れ替える */}
            <Button
              variant="secondary"
              size="sm"
              className="h-7 px-3 text-xs border bg-[#2b2b2f] hover:bg-zinc-600 border-zinc-400 text-white"
              // 一括設定の入力待ちの間は押せない
              disabled={bulkWaiting || (!keyConfig.SCR_NEG && !keyConfig.SCR_POS)}
              onClick={swapScratch}
            >
              {t("scrSwap")}
            </Button>
            {/* スクラッチ円 */}
            {/* 外周の輪がノーツの色 (左半分 = ↶、右半分 = ↷。押し引きの色は 1P / 2P で入れ替わる)。
                未設定の側は薄くする */}
            <div
              className="rounded-full p-[6px] shrink-0"
              style={{ background: `linear-gradient(90deg, ${dimNoteColor(laneAccentColor("SCR", -1, side), !!keyConfig.SCR_NEG)} 0 50%, ${dimNoteColor(laneAccentColor("SCR", 1, side), !!keyConfig.SCR_POS)} 50% 100%)` }}
            >
              <div className="w-[176px] h-[176px] rounded-full bg-zinc-900 p-[3px] flex gap-0.5">
                {(["SCR_NEG", "SCR_POS"] as const).map((target, idx) => {
                  const isAssigning = assigningTarget === target;
                  const hasBinding  = !!keyConfig[target];
                  // 1P は ↶ が押し、2P は ↷ が押し
                  const isPush = (target === "SCR_NEG") === (side === "1P");
                  return (
                    <div
                      key={target}
                      onClick={() => startAssigning(target)}
                      onContextMenu={(e) => { e.preventDefault(); clearBinding(target); }}
                      className={cn(
                        bindSlotClass(isAssigning || bulkWaiting, hasBinding, assigningTarget !== null && !isAssigning, activeLanes.has(target)),
                        "flex-1 min-w-0 gap-0.5",
                        // 中央側にも余白を取り、割り当て名の札が仕切りの枠線に触れないようにする
                        idx === 0 ? "rounded-l-full pl-2 pr-1" : "rounded-r-full pr-2 pl-1",
                      )}
                      data-bind-tile title={t("bindHint")}
                    >
                      {/* ボタン名 (矢印 + 押し / 引き) はグレーの見出し、割り当て名は暗い札に白字で分ける */}
                      <span className="flex items-center gap-1 text-[#9a9aa2]">
                        <span className="text-xl leading-none">{target === "SCR_NEG" ? "↶" : "↷"}</span>
                        <span className="text-xs">{t(isPush ? "scrPush" : "scrPull")}</span>
                      </span>
                      <span className={cn(
                        "w-full text-xs leading-tight min-h-[2.5rem] flex items-center justify-center",
                        isAssigning && !hasBinding && "motion-safe:animate-pulse",
                      )}>
                        <span className={cn("min-w-0 [overflow-wrap:anywhere]", hasBinding && "rounded-sm bg-black border border-white/25 px-0.5 py-px text-white")}>
                          {hasBinding ? bindingLabel(keyConfig[target]) : t(isAssigning ? "bindWaiting" : "unbound")}
                        </span>
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
            </div>

            {/* 鍵盤 */}
            <div className="flex flex-col gap-1">
              {/* 鍵盤の順番入力: 1 鍵から 7 鍵まで、押した順に割り当てる。幅は固定 (文言が変わっても動かないように) */}
              <Button
                variant={seqActive ? "default" : "secondary"}
                size="sm"
                className={cn("h-7 w-[168px] mx-auto mb-1 text-xs border", seqActive ? "border-transparent" : "bg-[#2b2b2f] hover:bg-zinc-600 border-zinc-400 text-white")}
                // 一括設定の入力待ちの間は押せない
                disabled={bulkWaiting}
                onClick={() => (seqActive ? stopSeq() : startSeq())}
              >
                {t(seqActive ? "cancel" : "seqBind")}
              </Button>
              <div className="flex gap-1 justify-center">
                {KEY_DEFS.filter(k => k.black).map(({ id, label }) => {
                  const isAssigning = assigningTarget === id;
                  const hasBinding  = !!keyConfig[id];
                  return (
                    <div
                      key={id}
                      onClick={() => startAssigning(id)}
                      onContextMenu={(e) => { e.preventDefault(); clearBinding(id); }}
                      className={cn(
                        bindSlotClass(isAssigning || bulkWaiting, hasBinding, assigningTarget !== null && !isAssigning, activeLanes.has(id)),
                        "relative w-14 h-[84px] rounded gap-0.5 pb-[7px]",
                      )}
                      data-bind-tile title={t("bindHint")}
                    >
                      <span className="font-bold text-base text-[#9a9aa2]">{label}</span>
                      <span className={cn(
                        "w-full text-xs leading-tight min-h-[2.5rem] flex items-center justify-center",
                        isAssigning && !hasBinding && "motion-safe:animate-pulse",
                      )}>
                        <span className={cn("min-w-0 [overflow-wrap:anywhere]", hasBinding && "rounded-sm bg-black border border-white/25 px-0.5 py-px text-white")}>
                          {hasBinding ? bindingLabel(keyConfig[id]) : t(isAssigning ? "bindWaiting" : "unbound")}
                        </span>
                      </span>
                      {/* 下端の帯がこのレーンのノーツの色。未設定の間は薄くする。
                          枠線のすぐ内側にぴったり付ける (下の角は枠の内側の丸みに合わせる) */}
                      <span className="absolute inset-x-0 bottom-0 h-[7px] rounded-b-[3px]" style={{ background: dimNoteColor(laneAccentColor(id, 1, side), hasBinding) }} />
                    </div>
                  );
                })}
              </div>
              <div className="flex gap-1">
                {KEY_DEFS.filter(k => !k.black).map(({ id, label }) => {
                  const isAssigning = assigningTarget === id;
                  const hasBinding  = !!keyConfig[id];
                  return (
                    <div
                      key={id}
                      onClick={() => startAssigning(id)}
                      onContextMenu={(e) => { e.preventDefault(); clearBinding(id); }}
                      className={cn(
                        bindSlotClass(isAssigning || bulkWaiting, hasBinding, assigningTarget !== null && !isAssigning, activeLanes.has(id)),
                        "relative w-14 h-[84px] rounded gap-0.5 pb-[7px]",
                      )}
                      data-bind-tile title={t("bindHint")}
                    >
                      <span className="font-bold text-base text-[#9a9aa2]">{label}</span>
                      <span className={cn(
                        "w-full text-xs leading-tight min-h-[2.5rem] flex items-center justify-center",
                        isAssigning && !hasBinding && "motion-safe:animate-pulse",
                      )}>
                        <span className={cn("min-w-0 [overflow-wrap:anywhere]", hasBinding && "rounded-sm bg-black border border-white/25 px-0.5 py-px text-white")}>
                          {hasBinding ? bindingLabel(keyConfig[id]) : t(isAssigning ? "bindWaiting" : "unbound")}
                        </span>
                      </span>
                      {/* 下端の帯がこのレーンのノーツの色。未設定の間は薄くする。
                          枠線のすぐ内側にぴったり付ける (下の角は枠の内側の丸みに合わせる) */}
                      <span className="absolute inset-x-0 bottom-0 h-[7px] rounded-b-[3px]" style={{ background: dimNoteColor(laneAccentColor(id, 1, side), hasBinding) }} />
                    </div>
                  );
                })}
              </div>
              {/* スタートボタン。練習の入力にはならない (Pattern で、押しながらスクラッチを回すとお手本をさかのぼる) */}
              {SHOW_START_BIND && (() => {
                const isAssigning = assigningTarget === "START";
                const hasBinding  = !!keyConfig.START;
                return (
                  <div
                    onClick={() => startAssigning("START")}
                    onContextMenu={(e) => { e.preventDefault(); clearBinding("START"); }}
                    className={cn(
                      bindSlotClass(isAssigning, hasBinding, assigningTarget !== null && !isAssigning, activeLanes.has("START")),
                      "flex-row h-9 rounded gap-2 px-2 mt-1",
                    )}
                    data-bind-tile title={t("bindHint")}
                  >
                    <span className="font-bold text-xs text-[#9a9aa2]">{t("startButton")}</span>
                    <span className={cn(
                      "text-xs",
                      hasBinding && "rounded-sm bg-black border border-white/25 px-0.5 py-px text-white",
                      isAssigning && !hasBinding && "motion-safe:animate-pulse",
                    )}>
                      {hasBinding ? bindingLabel(keyConfig.START) : t(isAssigning ? "bindWaiting" : "unbound")}
                    </span>
                  </div>
                );
              })()}
            </div>
          </div>

          {/* 入力待ち (個別 / 一括) の間の案内は、今すること なので白の太字で目立たせる。
              ふだんの操作説明も、最初から使える操作なので明るい文字にする (太字にはしない) */}
          <p className={cn("text-sm mt-1 text-center", bulkWaiting || assigningTarget ? "text-white font-bold" : "text-zinc-200")}>
            {bulkWaiting ? t("bulkPrompt")
              : seqActive && assigningTarget ? t("seqPrompt", { n: assigningTarget.replace("KEY", "") })
              : t(assigningTarget ? "bindPrompt" : "bindHelp")}
          </p>
          {/* 一括設定の注意書き (機器によって、ボタンの並びやスクラッチの向きが違うことがある)。
              一括設定の入力待ちの間だけ見せる。高さが変わらないよう、行は常に確保する */}
          <p className={cn("text-xs text-zinc-300 text-center -mt-2", !bulkWaiting && "invisible")}>
            {t("bulkNote")}
          </p>

          <div className="flex justify-between mt-1">
            {/* 全クリアは 1 回目では消さず、その場で確認を出す */}
            {confirmClear ? (
              <div className="flex items-center gap-2">
                <span className="text-xs">{t("clearAllConfirm")}</span>
                <Button variant="destructive" size="sm" onClick={clearAll}>{t("clearAllYes")}</Button>
                <Button variant="outline" size="sm" onClick={() => setConfirmClear(false)}>{t("cancel")}</Button>
              </div>
            ) : (
              // めったに使わない、消す操作なので、文字だけの目立たないボタンにする (一括設定と同じ強さにしない)
              <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => { stopBulk(); setConfirmClear(true); }}>{t("clearAll")}</Button>
            )}
            <Button variant="outline" size="sm" onClick={closeConfig}>{t("close")}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
