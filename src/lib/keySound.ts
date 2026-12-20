// ---- 鍵盤を押したときの音 ------------------------------------------------------
//
// 音はファイルを使わず、Web Audio でその場で合成する (種類を足したり、音色を直したりしやすいように)。
// 鍵盤を押したときに鳴らすのは Rust 側 (入力を検知した瞬間に鳴らすため。画面側で鳴らすと、
// 入力が画面に届くまでの時間と、ブラウザーの音の出力の遅れが乗る)。
// そのため、選んだ種類の音をここで先に作っておき (renderKeySounds)、波形を Rust へ渡す。
// 種類を選んだときの試し聞きだけ、画面側で直接鳴らす (playKeySound)。

import type { TextKey } from "./i18n";

// off = 鳴らさない / piano・pianoC・marimba = 鍵盤ごとに音の高さが違う / shaker・beep・wood = どの鍵盤も同じ音
// (piano はファ〜シ、pianoC はド〜シ。設定ファイルに残る名前なので、piano はそのままにしてある)
export const KEY_SOUNDS = ["off", "piano", "pianoC", "marimba", "shaker", "beep", "wood"] as const;
export type KeySoundId = (typeof KEY_SOUNDS)[number];
export const KEY_SOUND_LABELS: Record<KeySoundId, TextKey> = {
  off: "keySoundOff", piano: "keySoundPiano", pianoC: "keySoundPianoC", marimba: "keySoundMarimba",
  shaker: "keySoundShaker", beep: "keySoundBeep", wood: "keySoundWood",
};
export const normalizeKeySound = (raw: unknown): KeySoundId =>
  KEY_SOUNDS.find(id => id === raw) ?? "off";

// 鍵盤をピアノの白鍵・黒鍵に見立てて、ファ〜シを割り当てる
// (1・3・5・7 鍵が白鍵 = ファ・ソ・ラ・シ、2・4・6 鍵が黒鍵 = ファ♯・ソ♯・ラ♯)。高さは真ん中のドのすぐ上
export const KEY_SOUND_LANES = ["KEY1", "KEY2", "KEY3", "KEY4", "KEY5", "KEY6", "KEY7"] as const;
const NOTE_HZ: Record<string, number> = {
  KEY1: 349.23, KEY2: 369.99, KEY3: 392.00, KEY4: 415.30, KEY5: 440.00, KEY6: 466.16, KEY7: 493.88,
};
// ド〜シ: 1〜7 鍵に、白鍵のド・レ・ミ・ファ・ソ・ラ・シを順に割り当てる (真ん中のドから)
const NOTE_HZ_C: Record<string, number> = {
  KEY1: 261.63, KEY2: 293.66, KEY3: 329.63, KEY4: 349.23, KEY5: 392.00, KEY6: 440.00, KEY7: 493.88,
};
// 鍵盤ごとに音の高さが違う種類
const PITCHED: ReadonlySet<KeySoundId> = new Set<KeySoundId>(["piano", "pianoC", "marimba"]);
// 音が消えるまでの長さ (秒)。先に作っておく波形の長さになる
const LENGTH_SEC: Record<Exclude<KeySoundId, "off">, number> = {
  piano: 1.0, pianoC: 1.0, marimba: 0.4, shaker: 0.3, beep: 0.12, wood: 0.1,
};

// 全体の音量 (設定の音量が最大のとき)
const MASTER_GAIN = 0.5;
// 設定の音量 (0〜1)。試し聞きに掛ける。Rust 側で鳴らす音には、Rust 側で掛ける
let volume = 1;
// 先に作っておく波形のサンプリング周波数
const RENDER_RATE = 48000;

let ctx: AudioContext | null = null;
let master: GainNode | null = null;

// 試し聞きの音を出す準備をする。ブラウザーの決まりで、画面を一度操作するまで音が出ないことがあるので、
// 種類を選んだとき (= クリック) に呼ぶ
export function prepareKeySound() {
  if (!ctx) {
    ctx = new AudioContext({ latencyHint: "interactive" });
    master = ctx.createGain();
    master.gain.value = MASTER_GAIN * volume;
    master.connect(ctx.destination);
  }
  if (ctx.state === "suspended") ctx.resume().catch(() => {});
}

// 設定の音量を変える (試し聞きの音に効く)
export function setKeySoundVolume(v: number) {
  volume = Math.max(0, Math.min(1, v));
  if (master) master.gain.value = MASTER_GAIN * volume;
}

// 「シャン」などに使う雑音 (0.5 秒ぶん)。サンプリング周波数ごとに 1 つ作って使い回す
const noiseBuffers = new Map<number, AudioBuffer>();
function noiseBuffer(ac: BaseAudioContext): AudioBuffer {
  let buf = noiseBuffers.get(ac.sampleRate);
  if (!buf) {
    buf = new AudioBuffer({ length: Math.floor(ac.sampleRate * 0.5), sampleRate: ac.sampleRate });
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    noiseBuffers.set(ac.sampleRate, buf);
  }
  return buf;
}

// 音量の変化: すぐに peak まで上げて、decay 秒かけて消す。返した GainNode に音源をつなぐ
function envelope(ac: BaseAudioContext, out: AudioNode, t: number, peak: number, decay: number, attack = 0.003) {
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  g.connect(out);
  return g;
}

function tone(ac: BaseAudioContext, out: AudioNode, t: number, hz: number, dur: number, type: OscillatorType = "sine") {
  const o = ac.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(hz, t);
  o.connect(out);
  o.start(t);
  o.stop(t + dur + 0.05);
  return o;
}

function noiseSource(ac: BaseAudioContext, out: AudioNode, t: number, dur: number) {
  const s = ac.createBufferSource();
  s.buffer = noiseBuffer(ac);
  s.connect(out);
  s.start(t);
  s.stop(t + dur + 0.05);
}

// ピアノ: 倍音を重ねる。高い倍音ほど小さく、早く消える (弦を叩いた音に近づける)
function piano(ac: BaseAudioContext, out: AudioNode, t: number, hz: number) {
  const partials = [1, 0.5, 0.28, 0.14, 0.07];
  partials.forEach((amp, i) => {
    const k = i + 1;
    const decay = 0.9 / Math.pow(k, 0.7);
    // 本物の弦と同じように、高い倍音をわずかに高めにずらす
    tone(ac, envelope(ac, out, t, 0.3 * amp, decay), t, hz * k * (1 + 0.0005 * k * k), decay);
  });
}

// マリンバ: 丸い音。ピアノより 1 オクターブ高く、短い。叩いた瞬間だけ高い音を足す
function marimba(ac: BaseAudioContext, out: AudioNode, t: number, hz: number) {
  const f = hz * 2;
  tone(ac, envelope(ac, out, t, 0.45, 0.3), t, f, 0.3);
  tone(ac, envelope(ac, out, t, 0.12, 0.06), t, f * 4, 0.06);
}

// シャン: 高い雑音と、金属っぽい高い音の重なり (タンバリンに近い)
function shaker(ac: BaseAudioContext, out: AudioNode, t: number) {
  const hp = ac.createBiquadFilter();
  hp.type = "highpass";
  hp.frequency.value = 6000;
  hp.connect(envelope(ac, out, t, 0.5, 0.16, 0.001));
  noiseSource(ac, hp, t, 0.2);
  const bp = ac.createBiquadFilter();
  bp.type = "bandpass";
  bp.frequency.value = 9000;
  bp.Q.value = 0.8;
  bp.connect(envelope(ac, out, t, 0.12, 0.22, 0.001));
  for (const ratio of [2, 3, 4.16, 5.43, 6.79, 8.21]) tone(ac, bp, t, 540 * ratio, 0.25, "square");
}

// ピー: 高い音をまっすぐ短く鳴らす。ratio は高さの倍率 (スクラッチの向きで高さを変えるのに使う)
function beep(ac: BaseAudioContext, out: AudioNode, t: number, ratio = 1) {
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(0.22, t + 0.004);
  g.gain.setValueAtTime(0.22, t + 0.07);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
  g.connect(out);
  tone(ac, g, t, 1760 * ratio, 0.09);
}

// コッ: 木を叩いたような、ごく短い音 (高さがすばやく下がる)
function wood(ac: BaseAudioContext, out: AudioNode, t: number, ratio = 1) {
  const o = tone(ac, envelope(ac, out, t, 0.5, 0.05, 0.001), t, 1300 * ratio, 0.06);
  o.frequency.exponentialRampToValueAtTime(750 * ratio, t + 0.03);
  const hp = ac.createBiquadFilter();
  hp.type = "highpass";
  hp.frequency.value = 3000;
  hp.connect(envelope(ac, out, t, 0.15, 0.012, 0.001));
  noiseSource(ac, hp, t, 0.02);
}

// 時刻 t に、その種類の音を 1 回ぶん組み立てる
function build(ac: BaseAudioContext, out: AudioNode, t: number, id: Exclude<KeySoundId, "off">, laneId: string) {
  const scale = id === "pianoC" ? NOTE_HZ_C : NOTE_HZ;
  const hz = scale[laneId] ?? scale.KEY1;
  if (id === "piano" || id === "pianoC") piano(ac, out, t, hz);
  else if (id === "marimba") marimba(ac, out, t, hz);
  else if (id === "shaker") shaker(ac, out, t);
  else if (id === "beep") beep(ac, out, t);
  else wood(ac, out, t);
}

// 試し聞き: 画面側でそのまま鳴らす (種類を選んだときに使う)
export function playKeySound(id: KeySoundId, laneId: string) {
  if (id === "off") return;
  prepareKeySound();
  if (!ctx || !master) return;
  build(ctx, master, ctx.currentTime, id, laneId);
}

// 16bit の波形を base64 の文字列にする (Rust へ渡すため)
function pcm16Base64(samples: Float32Array): string {
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) pcm[i] = Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767);
  const bytes = new Uint8Array(pcm.buffer);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// ---- スクラッチを動かしたときの音 ----
//
// off = 鳴らさない / clap = クラップ (音声ファイル。Rust 側が持っている) / shaker・wood・beep = 鍵盤と同じ合成の音。
// 名前が Dir で終わる種類は、押し引きで高さが変わる (押し = 高い、引き = 低い)
export const SCRATCH_SOUNDS = ["off", "clap", "clapDir", "shaker", "wood", "woodDir", "beep", "beepDir"] as const;
export type ScratchSoundId = (typeof SCRATCH_SOUNDS)[number];
export const SCRATCH_SOUND_LABELS: Record<ScratchSoundId, TextKey> = {
  off: "keySoundOff", clap: "scrSoundClap", clapDir: "scrSoundClapDir", shaker: "keySoundShaker",
  wood: "keySoundWood", woodDir: "scrSoundWoodDir", beep: "keySoundBeep", beepDir: "scrSoundBeepDir",
};
// 未設定のとき (前の版の設定ファイル) は、クラップ音の ON / OFF から決める
export const normalizeScratchSound = (raw: unknown, clapOn: unknown): ScratchSoundId =>
  SCRATCH_SOUNDS.find(id => id === raw) ?? (clapOn === false ? "off" : "clap");
// 押し引きで高さが変わる種類か
export const scratchSoundHasDir = (id: ScratchSoundId) => id.endsWith("Dir");
// 押し引きで高さを変えるときの倍率 (押し、引きの順)。
// コッ: およそ 3 半音ずつ上下。高さのはっきりしない音なので、差を大きめに取る
// ピー: 2 半音上と 1 半音下 (短 3 度の差)。高さのはっきりした音なので、速く交互に鳴らしても濁らない間隔にする
const DIR_RATIOS = { wood: [1.19, 0.84], beep: [1.122, 0.944] };

// Rust 側で鳴らすための、スクラッチの音。clap は 0 = 波形を鳴らす / 1 = クラップ / 2 = 向きで高さの変わるクラップ。
// sounds は「押し、引き」の順の波形で、押し引きで変わらない種類は 1 つだけ返す。「なし」は clap = 0 で空
export async function renderScratchSounds(id: ScratchSoundId): Promise<{ clap: number; rate: number; sounds: string[] }> {
  if (id === "off") return { clap: 0, rate: RENDER_RATE, sounds: [] };
  if (id === "clap" || id === "clapDir") return { clap: id === "clap" ? 1 : 2, rate: RENDER_RATE, sounds: [] };
  const base = id === "shaker" ? "shaker" : id === "wood" || id === "woodDir" ? "wood" : "beep";
  const ratios = scratchSoundHasDir(id) && base !== "shaker" ? DIR_RATIOS[base] : [1];
  const sounds = await Promise.all(ratios.map(async (ratio) => {
    const ac = new OfflineAudioContext(1, Math.ceil(RENDER_RATE * LENGTH_SEC[base]), RENDER_RATE);
    const out = ac.createGain();
    out.gain.value = MASTER_GAIN;
    out.connect(ac.destination);
    if (base === "shaker") shaker(ac, out, 0);
    else if (base === "wood") wood(ac, out, 0, ratio);
    else beep(ac, out, 0, ratio);
    return pcm16Base64((await ac.startRendering()).getChannelData(0));
  }));
  return { clap: 0, rate: RENDER_RATE, sounds };
}

// Rust 側で鳴らすための波形を作る。sounds は鍵盤ごと (1〜7 鍵の順) の波形で、
// どの鍵盤も同じ音の種類は 1 つだけ返す (Rust 側は、足りない鍵盤に最後の波形を使う)。「なし」は空
export async function renderKeySounds(id: KeySoundId): Promise<{ rate: number; sounds: string[] }> {
  if (id === "off") return { rate: RENDER_RATE, sounds: [] };
  const lanes = PITCHED.has(id) ? KEY_SOUND_LANES : KEY_SOUND_LANES.slice(0, 1);
  const sounds = await Promise.all(lanes.map(async (laneId) => {
    const ac = new OfflineAudioContext(1, Math.ceil(RENDER_RATE * LENGTH_SEC[id]), RENDER_RATE);
    const out = ac.createGain();
    out.gain.value = MASTER_GAIN;
    out.connect(ac.destination);
    build(ac, out, 0, id, laneId);
    return pcm16Base64((await ac.startRendering()).getChannelData(0));
  }));
  return { rate: RENDER_RATE, sounds };
}
