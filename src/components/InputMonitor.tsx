import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import type { TFn } from "@/lib/i18n";
import type { ControllerInfo, InputEvent } from "../types";

// 入力チェック: キーボードとコントローラーから届いている入力を、判定を通さずそのまま表示する。
// 手元に無いコントローラーで不具合が出たとき、操作の動画とこの画面があれば状況が分かるようにするためのもの。
//
// - キーボード: 押されているキー ("input-event" から)
// - コントローラー: 機器ごとに、ボタンの ON / OFF、十字キー、軸の生の値と範囲 ("input-monitor" から)。
//   つながっている機器は、操作する前から枠を出す (list_controllers)。認識されているのに入力が来ない機器と、
//   そもそも認識されていない機器を見分けられるようにするため。抜き差しにも追従する
// - 軸には、このアプリが判定した向き (− / +) とその回数、直近の値の動きのグラフも出す。
//   一周して値が折り返す様子や、止めているときの値の揺れが見える
//
// 開いている間だけ Rust 側が "input-monitor" を送る (set_input_monitor)。

// Rust 側の MonitorReport と同じ形
interface MonitorAxis {
  name: string;
  raw: number;
  min: number;
  max: number;
  bits: number;
  dir: number;
}
interface MonitorReport {
  device: string;
  name: string;
  vid: number;
  pid: number;
  buttonMax: number;
  buttons: number[];
  hat: number | null;
  hatMask: number;
  axes: MonitorAxis[];
  t: number;
}

interface AxisState extends MonitorAxis {
  pos: number;       // 「+」と判定した回数
  neg: number;       // 「−」と判定した回数
  lastDir: number;   // 最後に判定した向き
  lastDirAt: number; // そのときの時刻 (performance.now)
  hist: { t: number; v: number }[]; // 値の履歴 (v は範囲の中での位置 0〜1)
}
interface DeviceState {
  info: ControllerInfo;
  report: MonitorReport | null; // まだ入力が届いていない機器は null
  axes: Map<string, AxisState>;
}

const HIST_SEC = 5;          // グラフに出す長さ (秒)
const DIR_LIGHT_MS = 150;    // 向きのランプを光らせておく時間
const BUTTON_BOX_MAX = 32;   // ボタンの枠を並べる上限 (これより大きい番号は、押されたときだけ出す)
const TRACE_W = 260;
const TRACE_H = 48;
const HAT_ARROWS = ["↑", "→", "↓", "←"];

const hex4 = (n: number) => n.toString(16).toUpperCase().padStart(4, "0");
// 機器の ID のうち、個体を表す部分 (VID / PID の後ろ)。同じ機種が 2 台あっても別の値になる
const shortId = (key: string) => key.split("#")[1] ?? key;

interface InputMonitorProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  t: TFn;
}

export function InputMonitor({ open, onOpenChange, t }: InputMonitorProps) {
  const devicesRef = useRef<Map<string, DeviceState>>(new Map());
  const keysRef = useRef<Set<string>>(new Set());
  const canvasesRef = useRef<Map<string, HTMLCanvasElement>>(new Map());
  // 表示は 1 フレームに 1 回だけ更新する (レポートは 1 秒に 1000 回届くことがある)
  const [, setFrame] = useState(0);

  useEffect(() => {
    if (!open) return;
    devicesRef.current = new Map();
    keysRef.current = new Set();

    const unMonitor = listen<MonitorReport>("input-monitor", (e) => {
      const r = e.payload;
      const now = performance.now();
      let dev = devicesRef.current.get(r.device);
      if (!dev) {
        dev = { info: { key: r.device, vid: r.vid, pid: r.pid, name: r.name }, report: r, axes: new Map() };
        devicesRef.current.set(r.device, dev);
      }
      dev.report = r;
      for (const a of r.axes) {
        let st = dev.axes.get(a.name);
        if (!st) {
          st = { ...a, pos: 0, neg: 0, lastDir: 0, lastDirAt: 0, hist: [] };
          dev.axes.set(a.name, st);
        }
        const changed = st.hist.length === 0 || st.raw !== a.raw;
        st.raw = a.raw; st.min = a.min; st.max = a.max; st.bits = a.bits;
        if (a.dir > 0) { st.pos += 1; st.lastDir = 1; st.lastDirAt = now; }
        else if (a.dir < 0) { st.neg += 1; st.lastDir = -1; st.lastDirAt = now; }
        if (changed) {
          const span = Math.max(1, a.max - a.min);
          st.hist.push({ t: now, v: Math.min(1, Math.max(0, (a.raw - a.min) / span)) });
        }
      }
    });
    const unInput = listen<InputEvent>("input-event", (e) => {
      const ev = e.payload;
      if (ev.source !== "keyboard") return;
      if (ev.kind === "ButtonDown") keysRef.current.add(ev.id);
      else if (ev.kind === "ButtonUp") keysRef.current.delete(ev.id);
    });
    invoke("set_input_monitor", { enabled: true }).catch(console.error);

    // つながっているコントローラーを、操作する前から枠として出す。外された機器の枠は消す
    let closed = false;
    const refreshList = async () => {
      const list = (await invoke<ControllerInfo[] | null>("list_controllers").catch(() => null)) ?? [];
      if (closed) return;
      const connected = new Set(list.map((c) => c.key));
      for (const c of list) {
        if (!devicesRef.current.has(c.key)) devicesRef.current.set(c.key, { info: c, report: null, axes: new Map() });
      }
      for (const key of [...devicesRef.current.keys()]) {
        if (!connected.has(key)) devicesRef.current.delete(key);
      }
    };
    refreshList();
    const unDevices = listen("input-devices-changed", () => { refreshList(); });

    let raf = 0;
    const loop = () => {
      const now = performance.now();
      for (const [devId, dev] of devicesRef.current) {
        for (const [name, st] of dev.axes) {
          // 画面の外に出た古い履歴を捨てる (左端より前の点を 1 つだけ残す)
          const from = now - HIST_SEC * 1000;
          while (st.hist.length > 2 && st.hist[1].t < from) st.hist.shift();
          const canvas = canvasesRef.current.get(`${devId}:${name}`);
          if (canvas) drawTrace(canvas, st, now);
        }
      }
      setFrame((n) => (n + 1) % 1_000_000);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(raf);
      invoke("set_input_monitor", { enabled: false }).catch(console.error);
      closed = true;
      unDevices.then((f) => f());
      unMonitor.then((f) => f());
      unInput.then((f) => f());
    };
  }, [open]);

  const resetCounts = () => {
    for (const dev of devicesRef.current.values()) {
      for (const st of dev.axes.values()) {
        st.pos = 0; st.neg = 0; st.lastDir = 0;
        st.hist = st.hist.slice(-1);
      }
    }
  };

  const now = performance.now();
  const devices = [...devicesRef.current.entries()];
  const keys = [...keysRef.current];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="bg-zinc-900 border-border w-[600px] max-w-[600px] font-mono opacity-100">
        <DialogHeader>
          <DialogTitle className="text-lg text-muted-foreground">{t("inputCheck")}</DialogTitle>
        </DialogHeader>
        <p className="text-xs leading-relaxed text-zinc-300">{t("inputCheckDesc")}</p>

        <div className="flex flex-col gap-3 max-h-[640px] overflow-y-auto pr-1">
          {/* キーボード: 押されているキー。高さは固定 */}
          <section className="rounded-md border border-border p-2">
            <h3 className="text-xs text-muted-foreground mb-1">{t("inputCheckKeyboard")}</h3>
            <div className="flex flex-wrap gap-1 h-6 overflow-hidden">
              {keys.length === 0 ? (
                <span className="text-xs text-zinc-500">—</span>
              ) : keys.map((k) => (
                <span key={k} className="h-6 px-1.5 rounded-sm bg-white text-black text-xs leading-6">{k}</span>
              ))}
            </div>
          </section>

          {devices.length === 0 && (
            <p className="text-xs text-zinc-400 py-6 text-center">{t("inputCheckEmpty")}</p>
          )}

          {devices.map(([devId, dev]) => {
            // まだ入力が届いていない機器は、名前だけの空の枠にする
            const r: MonitorReport = dev.report ?? {
              device: devId, name: dev.info.name, vid: dev.info.vid, pid: dev.info.pid,
              buttonMax: 0, buttons: [], hat: null, hatMask: 0, axes: [], t: 0,
            };
            const pressed = new Set(r.buttons);
            // 枠は 1〜最大の番号まで並べる。上限を超える番号は、押されているものだけ後ろに足す
            const boxCount = Math.min(r.buttonMax, BUTTON_BOX_MAX);
            const extra = r.buttons.filter((b) => b > boxCount).sort((a, b) => a - b);
            return (
              <section key={devId} className="rounded-md border border-border p-2 flex flex-col gap-2">
                <h3 className="text-xs text-foreground">
                  {r.name || t("inputCheckUnnamed")}
                  <span className="text-muted-foreground tabular-nums"> (VID {hex4(r.vid)} / PID {hex4(r.pid)} / ID {shortId(devId)})</span>
                </h3>
                {dev.report === null && (
                  <p className="text-xs text-zinc-400">{t("inputCheckWaiting")}</p>
                )}

                {(boxCount > 0 || extra.length > 0) && (
                  <div>
                    <div className="text-xs text-muted-foreground mb-1">{t("inputCheckButtons")}</div>
                    <div className="flex flex-wrap gap-1">
                      {Array.from({ length: boxCount }, (_, i) => i + 1).concat(extra).map((b) => (
                        <span
                          key={b}
                          className={cn(
                            "w-7 h-6 rounded-sm border text-xs leading-[22px] text-center tabular-nums",
                            pressed.has(b) ? "bg-white text-black border-white" : "border-zinc-700 text-zinc-500",
                          )}
                        >
                          {b}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {r.hat !== null && (
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground">{t("inputCheckHat")}</span>
                    <div className="flex gap-1">
                      {HAT_ARROWS.map((a, bit) => (
                        <span
                          key={a}
                          className={cn(
                            "w-7 h-6 rounded-sm border text-xs leading-[22px] text-center",
                            r.hatMask & (1 << bit) ? "bg-white text-black border-white" : "border-zinc-700 text-zinc-500",
                          )}
                        >
                          {a}
                        </span>
                      ))}
                    </div>
                    <span className="text-xs text-muted-foreground tabular-nums">{t("inputCheckValue")} {r.hat}</span>
                  </div>
                )}

                {dev.axes.size > 0 && (
                  <div className="flex flex-col gap-2">
                    <div className="text-xs text-muted-foreground">{t("inputCheckAxes")}</div>
                    {[...dev.axes.values()].map((st) => {
                      const lit = now - st.lastDirAt < DIR_LIGHT_MS ? st.lastDir : 0;
                      return (
                        <div key={st.name} className="flex items-center gap-3">
                          <div className="flex flex-col gap-0.5 w-[240px] shrink-0">
                            <div className="flex items-baseline gap-2">
                              <span className="text-sm text-foreground w-12">{st.name}</span>
                              <span className="text-xs text-muted-foreground">{t("inputCheckValue")}</span>
                              <span className="text-sm text-foreground tabular-nums">{st.raw}</span>
                            </div>
                            <div className="text-xs text-muted-foreground tabular-nums">
                              {t("inputCheckRange", { min: st.min, max: st.max, bits: st.bits })}
                            </div>
                            <div className="flex items-center gap-1 text-xs tabular-nums">
                              <span className={cn(
                                "w-6 h-6 rounded-sm border text-center leading-[22px]",
                                lit < 0 ? "bg-white text-black border-white" : "border-zinc-700 text-zinc-500",
                              )}>−</span>
                              <span className="w-14 text-zinc-300">{st.neg}</span>
                              <span className={cn(
                                "w-6 h-6 rounded-sm border text-center leading-[22px]",
                                lit > 0 ? "bg-white text-black border-white" : "border-zinc-700 text-zinc-500",
                              )}>+</span>
                              <span className="w-14 text-zinc-300">{st.pos}</span>
                            </div>
                          </div>
                          <canvas
                            ref={(el) => {
                              const key = `${devId}:${st.name}`;
                              if (el) canvasesRef.current.set(key, el);
                              else canvasesRef.current.delete(key);
                            }}
                            width={TRACE_W}
                            height={TRACE_H}
                            className="rounded-sm border border-zinc-700 bg-black"
                            style={{ width: TRACE_W, height: TRACE_H }}
                          />
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })}
        </div>

        <div className="flex justify-between mt-1">
          <Button variant="secondary" size="sm" onClick={resetCounts}>{t("inputCheckReset")}</Button>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>{t("close")}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// 軸の値の動き。横が時間 (右端が今)、縦が範囲の中での位置 (上が最大)。
// 値が半分より大きく飛んだところは折り返しとみなし、線をつながない
function drawTrace(canvas: HTMLCanvasElement, st: AxisState, now: number) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  // 中央の目盛り線
  ctx.strokeStyle = "#3f3f46";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, Math.round(h / 2) + 0.5);
  ctx.lineTo(w, Math.round(h / 2) + 0.5);
  ctx.stroke();
  if (st.hist.length === 0) return;

  const span = HIST_SEC * 1000;
  const xOf = (t: number) => w - ((now - t) / span) * w;
  const yOf = (v: number) => 2 + (1 - v) * (h - 4);
  ctx.strokeStyle = "#d4d4d8";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  let prev = st.hist[0];
  ctx.moveTo(xOf(prev.t), yOf(prev.v));
  for (let i = 1; i < st.hist.length; i++) {
    const p = st.hist[i];
    const x = xOf(p.t);
    // 値は次の報告まで変わらないので、階段状に描く
    ctx.lineTo(x, yOf(prev.v));
    if (Math.abs(p.v - prev.v) > 0.5) ctx.moveTo(x, yOf(p.v));
    else ctx.lineTo(x, yOf(p.v));
    prev = p;
  }
  // 最後の値を今まで伸ばす
  ctx.lineTo(w, yOf(prev.v));
  ctx.stroke();
}
