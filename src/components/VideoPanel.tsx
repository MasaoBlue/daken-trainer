import { useEffect, useRef, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Play, Repeat } from "lucide-react";
import type { TFn } from "@/lib/i18n";
import type { VideoSettings } from "../types";

// 動画と見比べる (Free モード): YouTube の動画の一部分を再生しながら入力し、
// あとで動画と自分の入力 (レーンの表示) を同じ時間で再生して見比べる。
//
// 流れ:
//   1. URL と、開始・終了の位置を決める (プレイヤーで位置を合わせて「現在位置」を押すと入る)
//   2. 「再生して入力」: 開始位置から再生する。再生が始まった瞬間のアプリ側の時刻を覚えておく
//   3. 「見比べる」: もう一度開始位置から再生し、再生が始まった瞬間に、レーンの表示も
//      2 で覚えた時刻から再生する。ずれるときは「ずれ補正」で合わせる
//
// 動画とレーンの時間合わせは、どちらも「開始位置へ移動してから再生が始まった瞬間」を基準にする
// (プレイヤーが返す現在位置は更新が粗いので、基準には使わない)。

// YouTube の IFrame Player API のうち、ここで使う部分だけの型
interface YTPlayer {
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  playVideo(): void;
  pauseVideo(): void;
  getCurrentTime(): number;
  cueVideoById(id: string, startSeconds?: number): void;
  destroy(): void;
}
interface YTNamespace {
  Player: new (el: HTMLElement, opts: {
    width: number; height: number; videoId?: string;
    playerVars?: Record<string, string | number>;
    events?: {
      onReady?: () => void;
      onStateChange?: (e: { data: number }) => void;
      onError?: (e: { data: number }) => void;
    };
  }) => YTPlayer;
}
declare global {
  interface Window { YT?: YTNamespace; onYouTubeIframeAPIReady?: () => void }
}
const YT_PLAYING = 1;

export const VIDEO_W = 640;
const VIDEO_H = 360;

let apiPromise: Promise<YTNamespace> | null = null;
function loadYouTubeApi(): Promise<YTNamespace> {
  if (apiPromise) return apiPromise;
  apiPromise = new Promise((resolve) => {
    if (window.YT?.Player) { resolve(window.YT); return; }
    window.onYouTubeIframeAPIReady = () => { if (window.YT) resolve(window.YT); };
    const s = document.createElement("script");
    s.src = "https://www.youtube.com/iframe_api";
    document.head.appendChild(s);
  });
  return apiPromise;
}

// URL から動画の id を取り出す (watch?v= / youtu.be/ / shorts/ / embed/ / live/)。読めなければ null
export function parseVideoId(url: string): string | null {
  const m = /(?:[?&]v=|youtu\.be\/|\/shorts\/|\/embed\/|\/live\/)([A-Za-z0-9_-]{11})/.exec(url.trim());
  return m ? m[1] : null;
}

// 秒 ⇔ "m:ss.s"
export function formatSec(sec: number): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const rest = Math.round((s - m * 60) * 10) / 10;
  return `${m}:${rest < 10 ? "0" : ""}${rest.toFixed(1)}`;
}
export function parseSec(text: string): number | null {
  const m = /^\s*(?:(\d+):)?(\d+(?:\.\d+)?)\s*$/.exec(text);
  if (!m) return null;
  return (m[1] ? Number(m[1]) * 60 : 0) + Number(m[2]);
}

interface VideoPanelProps {
  settings: VideoSettings;
  onSettingsChange: (s: VideoSettings) => void;
  // アプリ側の今の時刻 (起動からの ms。レーンのノーツと同じ基準)
  nowMs: () => number;
  // レーンの表示を、指定の時刻から再生する / その場で止める / ライブに戻す
  playTimelineFrom: (ms: number) => void;
  pauseTimeline: () => void;
  goLive: () => void;
  t: TFn;
}

type Phase = "idle" | "recording" | "reviewing";

export default function VideoPanel({
  settings, onSettingsChange, nowMs, playTimelineFrom, pauseTimeline, goLive, t,
}: VideoPanelProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<YTPlayer | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const phaseRef = useRef<Phase>("idle");
  // 「再生して入力」で再生が始まった瞬間の、アプリ側の時刻。まだ入力していなければ null
  const [recordedAt, setRecordedAt] = useState<number | null>(null);
  const recordedAtRef = useRef<number | null>(null);
  // 開始位置へ移動して再生を頼んだあと、実際に再生が始まるのを待っている
  const waitingStartRef = useRef(false);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const [startText, setStartText] = useState(formatSec(settings.startSec));
  const [endText, setEndText] = useState(formatSec(settings.endSec));
  const [offsetText, setOffsetText] = useState(String(settings.offsetMs));
  const [urlText, setUrlText] = useState(settings.url);

  const videoId = parseVideoId(settings.url);
  const setPhaseBoth = (p: Phase) => { phaseRef.current = p; setPhase(p); };

  // プレイヤーを作る (最初の 1 回)
  useEffect(() => {
    let cancelled = false;
    loadYouTubeApi().then((YT) => {
      if (cancelled || !hostRef.current) return;
      const el = document.createElement("div");
      hostRef.current.appendChild(el);
      playerRef.current = new YT.Player(el, {
        width: VIDEO_W, height: VIDEO_H,
        videoId: parseVideoId(settingsRef.current.url) ?? undefined,
        playerVars: { playsinline: 1, rel: 0, origin: window.location.origin },
        events: {
          onReady: () => setReady(true),
          onError: () => setError(true),
          onStateChange: (e) => {
            if (e.data !== YT_PLAYING || !waitingStartRef.current) return;
            waitingStartRef.current = false;
            const s = settingsRef.current;
            if (phaseRef.current === "recording") {
              recordedAtRef.current = nowMs();
              setRecordedAt(recordedAtRef.current);
            } else if (phaseRef.current === "reviewing" && recordedAtRef.current !== null) {
              playTimelineFrom(recordedAtRef.current + s.offsetMs);
            }
          },
        },
      });
    });
    return () => {
      cancelled = true;
      playerRef.current?.destroy();
      playerRef.current = null;
    };
    // プレイヤーは作り直さない (動画の切り替えは下の effect で行う)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 動画が変わったら読み込み直す。入力した記録は前の動画のものなので捨てる
  useEffect(() => {
    if (!ready || !videoId) return;
    setError(false);
    playerRef.current?.cueVideoById(videoId, settingsRef.current.startSec);
    recordedAtRef.current = null;
    setRecordedAt(null);
    setPhaseBoth("idle");
  }, [ready, videoId]);

  // 終了位置まで来たら止める
  useEffect(() => {
    if (phase === "idle") return;
    const id = window.setInterval(() => {
      const p = playerRef.current;
      if (!p || waitingStartRef.current) return;
      if (p.getCurrentTime() >= settingsRef.current.endSec) {
        p.pauseVideo();
        if (phaseRef.current === "reviewing") pauseTimeline();
        setPhaseBoth("idle");
      }
    }, 50);
    return () => window.clearInterval(id);
  }, [phase, pauseTimeline]);

  const startFrom = (p: Phase) => {
    const player = playerRef.current;
    if (!player) return;
    setPhaseBoth(p);
    waitingStartRef.current = true;
    if (p === "recording") goLive();
    player.seekTo(settings.startSec, true);
    player.playVideo();
  };

  const commitTime = (key: "startSec" | "endSec", text: string, setText: (s: string) => void) => {
    const v = parseSec(text);
    const resolved = v === null ? settings[key] : v;
    setText(formatSec(resolved));
    if (resolved !== settings[key]) onSettingsChange({ ...settings, [key]: resolved });
  };
  const setFromPlayer = (key: "startSec" | "endSec", setText: (s: string) => void) => {
    const cur = playerRef.current?.getCurrentTime();
    if (cur === undefined) return;
    const v = Math.round(cur * 10) / 10;
    setText(formatSec(v));
    onSettingsChange({ ...settings, [key]: v });
  };

  const inputCls = "bg-input border border-border text-foreground font-mono text-xs px-1.5 py-1 rounded disabled:opacity-50";
  const busy = phase !== "idle";
  const canPlay = ready && videoId !== null && !error && settings.endSec > settings.startSec;

  return (
    <Card className="h-fit shrink-0" style={{ width: VIDEO_W + 26 }}>
      <CardHeader className="pb-2 pt-3 px-3">
        <CardTitle className="text-xs text-muted-foreground">{t("videoTitle")}</CardTitle>
      </CardHeader>
      <CardContent className="px-3 pb-3 flex flex-col gap-2">
        <input
          type="text"
          value={urlText}
          placeholder="https://www.youtube.com/watch?v=..."
          aria-label={t("videoUrl")}
          disabled={busy}
          onChange={(e) => setUrlText(e.target.value)}
          onBlur={() => { if (urlText !== settings.url) onSettingsChange({ ...settings, url: urlText }); }}
          onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
          className={`${inputCls} w-full`}
        />
        {/* プレイヤー。高さは動画の有無に関係なく一定 */}
        <div className="relative bg-black" style={{ width: VIDEO_W, height: VIDEO_H }}>
          <div ref={hostRef} />
          {(videoId === null || error) && (
            <div className="absolute inset-0 flex items-center justify-center text-xs text-muted-foreground bg-black">
              {error ? t("videoError") : t("videoUrl")}
            </div>
          )}
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span className="text-muted-foreground">{t("videoStart")}</span>
          <input
            type="text" value={startText} disabled={busy} className={`${inputCls} w-16`}
            onChange={(e) => setStartText(e.target.value)}
            onBlur={() => commitTime("startSec", startText, setStartText)}
          />
          <Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={busy || !ready} onClick={() => setFromPlayer("startSec", setStartText)}>
            {t("videoSetNow")}
          </Button>
          <span className="text-muted-foreground ml-2">{t("videoEnd")}</span>
          <input
            type="text" value={endText} disabled={busy} className={`${inputCls} w-16`}
            onChange={(e) => setEndText(e.target.value)}
            onBlur={() => commitTime("endSec", endText, setEndText)}
          />
          <Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={busy || !ready} onClick={() => setFromPlayer("endSec", setEndText)}>
            {t("videoSetNow")}
          </Button>
          <span className="text-muted-foreground ml-auto">{t("videoOffset")}</span>
          <input
            type="number" step={10} value={offsetText} disabled={busy} className={`${inputCls} w-16`}
            onChange={(e) => {
              setOffsetText(e.target.value);
              const v = parseInt(e.target.value);
              if (!isNaN(v) && v >= -2000 && v <= 2000) onSettingsChange({ ...settings, offsetMs: v });
            }}
            onBlur={() => setOffsetText(String(settings.offsetMs))}
          />
          <span className="text-muted-foreground">ms</span>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" className="h-7 text-xs" disabled={!canPlay || busy} onClick={() => startFrom("recording")}>
            <Play className="w-3 h-3" /> {t("videoPlay")}
          </Button>
          <Button size="sm" variant="outline" className="h-7 text-xs" disabled={!canPlay || busy || recordedAt === null} onClick={() => startFrom("reviewing")}>
            <Repeat className="w-3 h-3" /> {t("videoReview")}
          </Button>
          {/* 今どの状態か (高さは変えない) */}
          <span className="text-xs text-muted-foreground ml-1">
            {phase === "recording" ? t("videoRecording") : phase === "reviewing" ? t("videoReviewing") : recordedAt === null ? t("videoHint") : ""}
          </span>
        </div>
      </CardContent>
    </Card>
  );
}
