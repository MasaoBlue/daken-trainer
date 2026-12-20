mod storage;

use rodio::{Decoder, OutputStream, Sink, Source};
use serde::Serialize;
use std::collections::HashMap;
use std::io::Cursor;
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU32, Ordering};
use std::sync::{mpsc, Arc, OnceLock, RwLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_opener::OpenerExt;

// clap.mp3 をコンパイル時にバイナリ埋め込み
static CLAP_MP3: &[u8] = include_bytes!("../assets/clap.mp3");

// フロントエンドから play_clap コマンド経由で使うグローバル送信端
static AUDIO_TX: OnceLock<mpsc::SyncSender<AudioMsg>> = OnceLock::new();

// 音再生スレッドへの依頼
enum AudioMsg {
    // speed: 再生の速さ (1.0 = そのまま。上げると音が高く、短くなる) / vol: 音量
    Clap { speed: f32, vol: f32 },
    // 鍵盤やスクラッチの音 (フロントエンドが作っておいた波形をそのまま鳴らす)
    Key { data: Arc<Vec<f32>>, rate: u32, vol: f32 },
}

// キー音 (スクラッチと鍵盤の音) の音量 (0〜1)。f32 のビット列で持つ。初期値は 1.0
static SOUND_VOLUME: AtomicU32 = AtomicU32::new(0x3f80_0000);

fn sound_volume() -> f32 {
    f32::from_bits(SOUND_VOLUME.load(Ordering::Relaxed))
}

// スクラッチを動かしたときの音 (set_scratch_sound で受け取る)
struct ScratchSoundState {
    // 0 = 波形 (sounds) を鳴らす / 1 = クラップ / 2 = 押し引きで高さの変わるクラップ
    clap: u8,
    rate: u32,
    // 「押し、引き」の順の波形。1 つだけなら、どちらでも同じ音。空なら鳴らさない
    sounds: Vec<Arc<Vec<f32>>>,
}

static SCRATCH_SOUND: RwLock<ScratchSoundState> =
    RwLock::new(ScratchSoundState { clap: 0, rate: 48000, sounds: Vec::new() });

// ---- 鍵盤を押したときの音 --------------------------------------------------
//
// 入力を検知した瞬間に鳴らすため、Rust 側で鳴らす (フロントエンドへ送ってから鳴らすと、
// 受け渡しの時間と、ブラウザーの音の出力の遅れが乗る)。
// そのために、フロントエンドから「どの入力がどの鍵盤か」(set_key_binds) と、
// 鍵盤ごとの波形 (set_key_sound) を受け取って持っておく。波形はフロントエンドが合成する

// 鍵盤 1 つの割り当て。dev が None なら、どの機器からの入力でもよい
struct KeyBind {
    source: String,
    dev: Option<String>,
    id: String,
    lane: usize, // 0 = 1 鍵 〜 6 = 7 鍵
}

struct KeySoundState {
    rate: u32,
    // 鍵盤ごとの波形 (1〜7 鍵の順)。空なら鳴らさない。鍵盤の数より少ないときは、最後の波形を使う
    sounds: Vec<Arc<Vec<f32>>>,
    binds: Vec<KeyBind>,
}

static KEY_SOUND: RwLock<KeySoundState> =
    RwLock::new(KeySoundState { rate: 48000, sounds: Vec::new(), binds: Vec::new() });

// アプリのウィンドウのハンドル。ウィンドウが前面にあるときだけ鍵盤の音を鳴らすのに使う (0 = 不明)
static MAIN_HWND: AtomicIsize = AtomicIsize::new(0);

fn main_window_focused() -> bool {
    let main = MAIN_HWND.load(Ordering::Relaxed);
    if main == 0 {
        return true;
    }
    #[cfg(windows)]
    {
        let fg = unsafe { windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow() };
        fg.0 as isize == main
    }
    #[cfg(not(windows))]
    {
        true
    }
}

// ボタンが押された: 鍵盤に割り当てた入力なら、その鍵盤の音を鳴らす
fn play_key_sound(source: &str, dev: &str, id: &str) {
    let Ok(st) = KEY_SOUND.read() else { return };
    if st.sounds.is_empty() {
        return;
    }
    let Some(bind) = st.binds.iter().find(|b| {
        b.source == source && b.id == id && b.dev.as_deref().map_or(true, |d| d == dev)
    }) else {
        return;
    };
    // ほかのアプリを操作している間は鳴らさない (フロントエンドも、その間の入力は受け付けない)
    if !main_window_focused() {
        return;
    }
    let data = st.sounds[bind.lane.min(st.sounds.len() - 1)].clone();
    if let Some(tx) = AUDIO_TX.get() {
        let _ = tx.try_send(AudioMsg::Key { data, rate: st.rate, vol: sound_volume() });
    }
}

// 持っている波形を、写しを作らずに鳴らすための音源
struct PcmSource {
    data: Arc<Vec<f32>>,
    pos: usize,
    rate: u32,
}

impl Iterator for PcmSource {
    type Item = f32;
    fn next(&mut self) -> Option<f32> {
        let v = self.data.get(self.pos).copied();
        self.pos += 1;
        v
    }
}

impl Source for PcmSource {
    fn current_frame_len(&self) -> Option<usize> {
        None
    }
    fn channels(&self) -> u16 {
        1
    }
    fn sample_rate(&self) -> u32 {
        self.rate
    }
    fn total_duration(&self) -> Option<Duration> {
        None
    }
}

// base64 の文字列を読む (フロントエンドから波形を受け取るのに使う)。base64 に無い文字は読み飛ばす
fn decode_base64(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let (mut acc, mut bits) = (0u32, 0u32);
    for c in s.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => continue,
        };
        acc = (acc << 6) | v as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    out
}

// 入力の時刻 (t) の基準。フロントエンドは now_ms で自分の時計とのずれを測り、t を自分の時刻に直す
static EPOCH: OnceLock<Instant> = OnceLock::new();

// 入力チェックの画面を開いている間だけ true。コントローラーのレポートの中身を、そのままフロントへ送る
static INPUT_MONITOR: AtomicBool = AtomicBool::new(false);
// 入力チェックを開くたびに増やす。機器ごとに「今回の分をもう送ったか」を見分けるのに使う
static INPUT_MONITOR_GEN: AtomicU32 = AtomicU32::new(0);

// ---- 音再生 (専用スレッド1本、スレッド増殖なし) ---------------------------

fn spawn_audio_thread() -> mpsc::SyncSender<AudioMsg> {
    let (tx, rx) = mpsc::sync_channel::<AudioMsg>(64);
    std::thread::spawn(move || {
        let Ok((_stream, handle)) = OutputStream::try_default() else {
            return;
        };
        for msg in rx {
            match msg {
                AudioMsg::Key { data, rate, vol } => {
                    // 波形の音: 出力に直接混ぜる (Sink を作る手間を省く)
                    let _ = handle.play_raw(PcmSource { data, pos: 0, rate }.amplify(vol));
                }
                AudioMsg::Clap { speed, vol } => {
                    let Ok(sink) = Sink::try_new(&handle) else {
                        continue;
                    };
                    // 静的バイト列から毎回デコードして再生（0.3秒で打ち切り）
                    if let Ok(source) = Decoder::new(Cursor::new(CLAP_MP3)) {
                        sink.set_volume(vol);
                        sink.append(source.speed(speed).take_duration(Duration::from_millis(300)));
                        sink.detach();
                    }
                }
            }
        }
    });
    tx
}

// ---- イベント型 ------------------------------------------------------------

#[derive(Clone, Serialize)]
#[serde(tag = "kind")]
enum InputEvent {
    // dev: コントローラーの機器の ID (device_key)。キーボードは空文字
    ButtonDown { source: String, dev: String, id: String, t: f64 },
    ButtonUp   { source: String, dev: String, id: String, t: f64 },
    AxisMove   { source: String, dev: String, id: String, direction: i8, value: f32, t: f64 },
}

// つながっているコントローラー 1 台 (list_controllers の結果)
#[derive(Clone, Serialize)]
pub struct ControllerInfo {
    key: String,  // 機器の ID (device_key)
    vid: u32,
    pid: u32,
    name: String, // 製品名 (取れなければ空)
}

// 入力チェック用: コントローラー 1 台の、今の状態 ("input-monitor" イベント)
#[derive(Clone, Serialize)]
struct MonitorAxis {
    name: String,
    raw: i64,  // 機器が報告した値そのまま
    min: i32,  // 機器が申告している範囲
    max: i32,
    bits: u16, // 値のビット幅
    dir: i8,   // このレポートでアプリが判定した向き (+1 / -1 / 0 = 判定なし)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct MonitorReport {
    device: String, // 機器を見分ける ID (デバイスハンドル)
    name: String,   // 製品名 (取れなければ空)
    vid: u32,
    pid: u32,
    button_max: u16,   // ボタン番号の最大
    buttons: Vec<u16>, // 押されているボタンの番号
    hat: Option<i32>,  // 十字キーの生の値 (無ければ None)
    hat_mask: u8,      // 十字キーの向き (ビットの並びは ↑ → ↓ ←)
    axes: Vec<MonitorAxis>,
    t: f64,
}

// ---- 入力リスナー (Windows Raw Input 直接実装) -----------------------------
//
// キーボードもコントローラーも、hidden window で WM_INPUT を直接受け取る。
// イベントはメッセージループで処理し、届いた瞬間に時刻 (t) を付ける。
//
// - キーボード: multiinput 0.1.0 には VecDeque の無制限成長・ハンドルリークが確認されたため、
//   windows クレートで直接受け取る方式にしている。
// - コントローラー: 以前は gilrs を使っていたが、gilrs は Windows では 8ms ごとに状態を読んで
//   差分をイベントにする方式で、入力の時刻が 8ms 刻みになり、その間の短い入力は取りこぼす。
//   Raw Input なら機器が報告した瞬間に届くので、刻みは機器の報告の周期だけになる。
//   HID のレポートは HidP_* で読む (ボタン = Button ページの usage、軸 = Generic Desktop の X〜Wheel、
//   十字キー = Hat switch)。
//
// 時刻の精度の限界: 機器 (キーボード / コントローラー) がどの周期で報告するかは機器しだい。
// アプリ側ではそれより細かくはならない。

#[cfg(windows)]
mod raw_input {
    use super::*;
    use std::cell::RefCell;
    use windows::Win32::Devices::HumanInterfaceDevice::{
        HidP_GetButtonCaps, HidP_GetCaps, HidP_GetUsageValue, HidP_GetUsages, HidP_GetValueCaps,
        HidD_GetProductString, HidP_Input, HIDP_BUTTON_CAPS, HIDP_CAPS, HIDP_STATUS_SUCCESS,
        HIDP_VALUE_CAPS, PHIDP_PREPARSED_DATA,
    };
    use windows::Win32::Foundation::{CloseHandle, HANDLE, HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::Storage::FileSystem::{
        CreateFileW, FILE_FLAGS_AND_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
    };
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::System::Registry::{
        RegGetValueW, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ,
    };
    use windows::Win32::UI::Input::{
        GetRawInputData, GetRawInputDeviceInfoW, GetRawInputDeviceList, RegisterRawInputDevices,
        HRAWINPUT, RAWINPUT, RAWINPUTDEVICE, RAWINPUTDEVICELIST, RAWINPUTHEADER, RIDEV_DEVNOTIFY,
        RIDEV_INPUTSINK, RIDI_DEVICEINFO, RIDI_DEVICENAME, RIDI_PREPARSEDDATA, RID_DEVICE_INFO,
        RID_INPUT, RIM_TYPEHID, RIM_TYPEKEYBOARD,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, PostQuitMessage,
        RegisterClassW, CS_HREDRAW, CS_VREDRAW, MSG, WM_DESTROY, WM_INPUT,
        WM_INPUT_DEVICE_CHANGE, WNDCLASSW,
        WS_OVERLAPPEDWINDOW,
    };

    // WM_INPUT RI_KEY flags
    const RI_KEY_MAKE:  u16 = 0x00; // key down
    const RI_KEY_BREAK: u16 = 0x01; // key up

    // HID usage
    const PAGE_GENERIC_DESKTOP: u16 = 0x01;
    const PAGE_BUTTON: u16 = 0x09;
    const USAGE_HAT: u16 = 0x39;
    // 受け取るコントローラーの種類: ジョイスティック (0x04) / ゲームパッド (0x05) / 多軸コントローラー (0x08)
    const CONTROLLER_USAGES: [u16; 3] = [0x04, 0x05, 0x08];
    // WM_INPUT_DEVICE_CHANGE の wparam: 機器が外された
    const GIDC_REMOVAL: usize = 2;
    // 十字キー (Hat switch) の向き。ビットの並びは ↑ → ↓ ←
    const HAT_NAMES: [&str; 4] = ["↑", "→", "↓", "←"];

    // コントローラーの軸 1 本
    struct HidAxis {
        usage: u16,
        min: i32,
        max: i32,
        bits: u16,
        prev: Option<f32>, // 前回の値 (-1.0〜1.0)
        raw: i64,          // 最後に読んだ生の値 (入力チェック用)
        dir: i8,           // 最後のレポートで判定した向き (入力チェック用)
    }

    // コントローラー 1 台ぶんの、レポートの読み方と前回の状態
    struct HidDevice {
        // HidP_* に渡す preparsed data (アラインメントのため u64 で確保)
        preparsed: Vec<u64>,
        has_buttons: bool,
        axes: Vec<HidAxis>,
        // Hat switch の値の範囲 (無ければ None)
        hat: Option<(i32, i32)>,
        pressed: Vec<u16>, // 押されているボタンの usage
        hat_mask: u8,      // 押されている十字キー (HAT_NAMES のビット)
        // ---- ここから下は入力チェック用 ----
        id: String,   // 機器の ID (device_key)。イベントの dev と、入力チェックの device に使う
        name: String, // 製品名 (取れなければ空)
        vid: u32,
        pid: u32,
        button_max: u16,
        hat_raw: Option<i32>,
        // 最後に送った状態と、そのときの INPUT_MONITOR_GEN。変化したときだけ送るために覚えておく
        monitor_gen: u32,
        monitor_last: Option<(Vec<u16>, Option<i32>, Vec<i64>)>,
    }

    struct Ctx {
        app: AppHandle,
        epoch: Instant,
        // デバイスハンドル → 読み方。読めなかったデバイスは None を覚えて、毎回調べ直さない
        devices: HashMap<isize, Option<HidDevice>>,
        // 押しているキーボードのキー (押し続けたときの繰り返しで、鍵盤の音を鳴らし直さないため)
        kb_down: std::collections::HashSet<u16>,
    }

    // メッセージループのスレッドだけが触る
    thread_local! {
        static CTX: RefCell<Option<Ctx>> = const { RefCell::new(None) };
    }

    // 機器の製品名 (その 1)。Windows が機器をつないだときに覚えた名前を、ジョイスティック用のレジストリから読む。
    // 機器に直接聞く方法 (product_name) には答えない機器があるので、こちらを先に試す
    // (例: beatmania IIDX controller premium model は、聞いても失敗する)
    unsafe fn registry_name(vid: u32, pid: u32) -> Option<String> {
        if vid == 0 && pid == 0 {
            return None;
        }
        let key: Vec<u16> = format!(
            "System\\CurrentControlSet\\Control\\MediaProperties\\PrivateProperties\\Joystick\\OEM\\VID_{:04X}&PID_{:04X}\0",
            vid, pid,
        ).encode_utf16().collect();
        let value: Vec<u16> = "OEMName\0".encode_utf16().collect();
        for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
            let mut buf = [0u16; 256];
            let mut size = (buf.len() * 2) as u32;
            let res = RegGetValueW(
                root,
                windows::core::PCWSTR(key.as_ptr()),
                windows::core::PCWSTR(value.as_ptr()),
                RRF_RT_REG_SZ,
                None,
                Some(buf.as_mut_ptr() as *mut _),
                Some(&mut size),
            );
            if res.is_ok() {
                let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
                let name = String::from_utf16_lossy(&buf[..end]).trim().to_string();
                if !name.is_empty() {
                    return Some(name);
                }
            }
        }
        None
    }

    // デバイスのパス (0 終端の UTF-16)。例: \\?\HID#VID_1CCF&PID_8048#8&28e9b677&0&0000#{4d1e55b2-...}
    unsafe fn device_path(h: HANDLE) -> Option<Vec<u16>> {
        let mut len: u32 = 0;
        GetRawInputDeviceInfoW(Some(h), RIDI_DEVICENAME, None, &mut len);
        if len == 0 {
            return None;
        }
        // RIDI_DEVICENAME のサイズは文字数
        let mut path = vec![0u16; len as usize + 1];
        let got = GetRawInputDeviceInfoW(Some(h), RIDI_DEVICENAME, Some(path.as_mut_ptr() as *mut _), &mut len);
        if got == 0 || got == u32::MAX {
            return None;
        }
        Some(path)
    }

    // 機器の ID。同じ機種が 2 台あっても別の値になり、アプリや PC を再起動しても変わらない。
    // デバイスのパスのうち、機種 (VID / PID) と個体の番号の部分を使う。
    //   例: VID_1CCF&PID_8048#8&28E9B677&0&0000
    // 個体の番号は、シリアル番号を持つ機器ならそれをもとに、持たない機器なら USB ポートをもとに
    // Windows が作る。なので、シリアル番号の無い機器は、差すポートを変えると別の ID になる
    // (フロント側が、同じ機種がほかに無ければ自動でつなぎ直す)
    unsafe fn device_key(h: HANDLE) -> String {
        let Some(path) = device_path(h) else {
            return format!("HANDLE_{:X}", h.0 as usize);
        };
        let end = path.iter().position(|&c| c == 0).unwrap_or(path.len());
        let s = String::from_utf16_lossy(&path[..end]).to_uppercase();
        let parts: Vec<&str> = s.trim_start_matches("\\\\?\\").split('#').collect();
        if parts.len() >= 3 {
            format!("{}#{}", parts[1], parts[2])
        } else {
            s
        }
    }

    // 機器の製品名 (その 2)。デバイスのパスを開いて、機器自身に聞く。取れなければ None
    unsafe fn product_name(h: HANDLE) -> Option<String> {
        let path = device_path(h)?;
        // アクセス権 0 で開く (読み書きはせず、情報を聞くだけ)
        let file = CreateFileW(
            windows::core::PCWSTR(path.as_ptr()),
            0,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            None,
            OPEN_EXISTING,
            FILE_FLAGS_AND_ATTRIBUTES(0),
            None,
        )
        .ok()?;
        let mut buf = [0u16; 128];
        let ok = HidD_GetProductString(file, buf.as_mut_ptr() as *mut _, (buf.len() * 2) as u32);
        let _ = CloseHandle(file);
        if !ok {
            return None;
        }
        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        let name = String::from_utf16_lossy(&buf[..end]).trim().to_string();
        if name.is_empty() { None } else { Some(name) }
    }

    // 機器のベンダー ID、製品 ID と、HID の種類 (usage page, usage)。取れなければ None
    unsafe fn hid_info(h: HANDLE) -> Option<(u32, u32, u16, u16)> {
        let mut info: RID_DEVICE_INFO = std::mem::zeroed();
        let mut size = std::mem::size_of::<RID_DEVICE_INFO>() as u32;
        info.cbSize = size;
        let got = GetRawInputDeviceInfoW(Some(h), RIDI_DEVICEINFO, Some(&mut info as *mut _ as *mut _), &mut size);
        if got == 0 || got == u32::MAX || info.dwType != RIM_TYPEHID {
            return None;
        }
        let hid = info.Anonymous.hid;
        Some((hid.dwVendorId, hid.dwProductId, hid.usUsagePage, hid.usUsage))
    }

    // 機器のベンダー ID と製品 ID。取れなければ (0, 0)
    unsafe fn vendor_product(h: HANDLE) -> (u32, u32) {
        hid_info(h).map(|(vid, pid, _, _)| (vid, pid)).unwrap_or((0, 0))
    }

    // 今つながっているコントローラーの一覧 (ジョイスティック / ゲームパッド / 多軸コントローラー)。
    // 入力が届く前の機器も含む
    pub fn list_controllers() -> Vec<ControllerInfo> {
        unsafe {
            let each = std::mem::size_of::<RAWINPUTDEVICELIST>() as u32;
            let mut n: u32 = 0;
            GetRawInputDeviceList(None, &mut n, each);
            if n == 0 {
                return Vec::new();
            }
            let mut list = vec![RAWINPUTDEVICELIST::default(); n as usize];
            let got = GetRawInputDeviceList(Some(list.as_mut_ptr()), &mut n, each);
            if got == u32::MAX {
                return Vec::new();
            }
            let mut out: Vec<ControllerInfo> = Vec::new();
            for d in list.iter().take(got as usize) {
                if d.dwType != RIM_TYPEHID {
                    continue;
                }
                let Some((vid, pid, page, usage)) = hid_info(d.hDevice) else { continue };
                if page != PAGE_GENERIC_DESKTOP || !CONTROLLER_USAGES.contains(&usage) {
                    continue;
                }
                let key = device_key(d.hDevice);
                if out.iter().any(|c| c.key == key) {
                    continue;
                }
                let name = registry_name(vid, pid).or_else(|| product_name(d.hDevice)).unwrap_or_default();
                out.push(ControllerInfo { key, vid, pid, name });
            }
            out
        }
    }

    unsafe fn open_device(h: HANDLE) -> Option<HidDevice> {
        let mut size: u32 = 0;
        GetRawInputDeviceInfoW(Some(h), RIDI_PREPARSEDDATA, None, &mut size);
        if size == 0 {
            return None;
        }
        let mut preparsed = vec![0u64; (size as usize + 7) / 8];
        let got = GetRawInputDeviceInfoW(
            Some(h), RIDI_PREPARSEDDATA, Some(preparsed.as_mut_ptr() as *mut _), &mut size,
        );
        if got == 0 || got == u32::MAX {
            return None;
        }
        let pp = PHIDP_PREPARSED_DATA(preparsed.as_ptr() as isize);
        let mut caps = HIDP_CAPS::default();
        if HidP_GetCaps(pp, &mut caps) != HIDP_STATUS_SUCCESS {
            return None;
        }

        // ボタン (Button ページ) があるか
        let mut n = caps.NumberInputButtonCaps;
        let mut bcaps = vec![HIDP_BUTTON_CAPS::default(); n as usize];
        let has_buttons = n > 0
            && HidP_GetButtonCaps(HidP_Input, bcaps.as_mut_ptr(), &mut n, pp) == HIDP_STATUS_SUCCESS
            && bcaps.iter().take(n as usize).any(|c| c.UsagePage == PAGE_BUTTON);
        // ボタン番号の最大 (入力チェックで、ボタンの枠をいくつ並べるかに使う)
        let button_max = if has_buttons {
            bcaps.iter().take(n as usize)
                .filter(|c| c.UsagePage == PAGE_BUTTON)
                .map(|c| if c.IsRange { c.Anonymous.Range.UsageMax } else { c.Anonymous.NotRange.Usage })
                .max()
                .unwrap_or(0)
        } else {
            0
        };

        // 軸 (Generic Desktop の X〜Wheel) と Hat switch
        let mut n = caps.NumberInputValueCaps;
        let mut vcaps = vec![HIDP_VALUE_CAPS::default(); n as usize];
        let mut axes = Vec::new();
        let mut hat = None;
        if n > 0 && HidP_GetValueCaps(HidP_Input, vcaps.as_mut_ptr(), &mut n, pp) == HIDP_STATUS_SUCCESS {
            for c in vcaps.iter().take(n as usize) {
                if c.UsagePage != PAGE_GENERIC_DESKTOP {
                    continue;
                }
                let (umin, umax) = if c.IsRange {
                    (c.Anonymous.Range.UsageMin, c.Anonymous.Range.UsageMax)
                } else {
                    (c.Anonymous.NotRange.Usage, c.Anonymous.NotRange.Usage)
                };
                for usage in umin..=umax {
                    if usage == USAGE_HAT {
                        hat = Some((c.LogicalMin, c.LogicalMax));
                    } else if (0x30..=0x38).contains(&usage) && !axes.iter().any(|a: &HidAxis| a.usage == usage) {
                        // 範囲が不正 (符号なし 16bit の最大が -1 と報告される機器など) なら、ビット幅から決める
                        let (min, max) = if c.LogicalMax > c.LogicalMin {
                            (c.LogicalMin, c.LogicalMax)
                        } else {
                            (0, ((1u64 << c.BitSize.clamp(1, 31)) - 1) as i32)
                        };
                        axes.push(HidAxis { usage, min, max, bits: c.BitSize, prev: None, raw: 0, dir: 0 });
                    }
                }
            }
        }
        if !has_buttons && axes.is_empty() && hat.is_none() {
            return None;
        }
        let (vid, pid) = vendor_product(h);
        Some(HidDevice {
            preparsed, has_buttons, axes, hat, pressed: Vec::new(), hat_mask: 0,
            id: device_key(h),
            name: registry_name(vid, pid).or_else(|| product_name(h)).unwrap_or_default(),
            vid, pid, button_max,
            hat_raw: None,
            monitor_gen: 0,
            monitor_last: None,
        })
    }

    fn axis_name(usage: u16) -> String {
        match usage {
            0x30 => "X".into(),
            0x31 => "Y".into(),
            0x32 => "Z".into(),
            0x33 => "Rx".into(),
            0x34 => "Ry".into(),
            0x35 => "Rz".into(),
            0x36 => "Slider".into(),
            0x37 => "Dial".into(),
            0x38 => "Wheel".into(),
            _ => format!("Axis{:02X}", usage),
        }
    }

    fn emit_button(app: &AppHandle, dev: &str, id: String, down: bool, t: f64) {
        // 鍵盤の音は、フロントエンドへ送る前にここで鳴らす (押してから鳴るまでを短くするため)
        if down {
            play_key_sound("hid", dev, &id);
        }
        let ev = if down {
            InputEvent::ButtonDown { source: "hid".into(), dev: dev.into(), id, t }
        } else {
            InputEvent::ButtonUp { source: "hid".into(), dev: dev.into(), id, t }
        };
        let _ = app.emit("input-event", ev);
    }

    // コントローラーのレポート 1 件を読み、前回との差をイベントにする
    unsafe fn handle_hid_report(app: &AppHandle, dev: &mut HidDevice, report: &mut [u8], t: f64) {
        let pp = PHIDP_PREPARSED_DATA(dev.preparsed.as_ptr() as isize);

        // ボタン: 今押されている usage の一覧を取り、前回と比べる。
        // 読めなかったとき (このレポート ID にボタンが無い等) は、前回の状態を変えない
        if dev.has_buttons {
            let mut usages = [0u16; 128];
            let mut len = usages.len() as u32;
            if HidP_GetUsages(HidP_Input, PAGE_BUTTON, None, usages.as_mut_ptr(), &mut len, pp, report)
                == HIDP_STATUS_SUCCESS
            {
                let now = &usages[..len as usize];
                for &u in now {
                    if !dev.pressed.contains(&u) {
                        emit_button(app, &dev.id, format!("Button{}", u), true, t);
                    }
                }
                for &u in &dev.pressed {
                    if !now.contains(&u) {
                        emit_button(app, &dev.id, format!("Button{}", u), false, t);
                    }
                }
                dev.pressed = now.to_vec();
            }
        }

        // 十字キー: 値 0〜7 が上から時計回りの 8 方向 (4 方向の機器は 0〜3)。範囲外は離している
        if let Some((min, max)) = dev.hat {
            let mut v: u32 = 0;
            if HidP_GetUsageValue(HidP_Input, PAGE_GENERIC_DESKTOP, None, USAGE_HAT, &mut v, pp, report)
                == HIDP_STATUS_SUCCESS
            {
                let idx = v as i32 - min;
                let steps = max - min + 1;
                let mask: u8 = if idx < 0 || idx >= steps {
                    0
                } else if steps == 8 {
                    [0b0001, 0b0011, 0b0010, 0b0110, 0b0100, 0b1100, 0b1000, 0b1001][idx as usize]
                } else if steps == 4 {
                    1 << idx
                } else {
                    0
                };
                for (bit, name) in HAT_NAMES.iter().enumerate() {
                    let was = dev.hat_mask & (1 << bit) != 0;
                    let is = mask & (1 << bit) != 0;
                    if was != is {
                        emit_button(app, &dev.id, (*name).into(), is, t);
                    }
                }
                dev.hat_mask = mask;
                dev.hat_raw = Some(v as i32);
            }
        }

        // 軸: -1.0〜1.0 に直し、前回からの向きをイベントにする
        for axis in dev.axes.iter_mut() {
            axis.dir = 0;
            let mut raw: u32 = 0;
            if HidP_GetUsageValue(HidP_Input, PAGE_GENERIC_DESKTOP, None, axis.usage, &mut raw, pp, report)
                != HIDP_STATUS_SUCCESS
            {
                continue;
            }
            // 範囲が負から始まる軸は、ビット幅で符号を戻す
            let v: i64 = if axis.min < 0 && axis.bits > 0 && axis.bits < 32 {
                let shift = 32 - axis.bits as u32;
                (((raw << shift) as i32) >> shift) as i64
            } else {
                raw as i64
            };
            axis.raw = v;
            let span = (axis.max as i64 - axis.min as i64).max(1) as f64;
            let value = (((v - axis.min as i64) as f64 / span) * 2.0 - 1.0).clamp(-1.0, 1.0) as f32;
            let Some(prev) = axis.prev.replace(value) else { continue };

            // 向きの判定: 一周して値が折り返したぶんを補正し (差が半分を超えたら折り返しとみなす)、
            // ごく小さい動きは無視する
            let raw_delta = value - prev;
            let delta = if raw_delta > 1.0 {
                raw_delta - 2.0
            } else if raw_delta < -1.0 {
                raw_delta + 2.0
            } else {
                raw_delta
            };
            let direction: i8 = if delta > 0.005 { 1 } else if delta < -0.005 { -1 } else { 0 };
            axis.dir = direction;
            if direction != 0 {
                let _ = app.emit("input-event", InputEvent::AxisMove {
                    source: "hid".into(),
                    dev: dev.id.clone(),
                    id: axis_name(axis.usage),
                    direction,
                    value,
                    t,
                });
            }
        }

        // 入力チェック: 開いている間だけ、状態が変わったときに今の状態をまるごと送る
        // (開いた直後の 1 回は、変わっていなくても送る)
        if INPUT_MONITOR.load(Ordering::Relaxed) {
            let gen = INPUT_MONITOR_GEN.load(Ordering::Relaxed);
            let state = (dev.pressed.clone(), dev.hat_raw, dev.axes.iter().map(|a| a.raw).collect::<Vec<_>>());
            if dev.monitor_gen != gen || dev.monitor_last.as_ref() != Some(&state) {
                let _ = app.emit("input-monitor", MonitorReport {
                    device: dev.id.clone(),
                    name: dev.name.clone(),
                    vid: dev.vid,
                    pid: dev.pid,
                    button_max: dev.button_max,
                    buttons: dev.pressed.clone(),
                    hat: dev.hat_raw,
                    hat_mask: dev.hat_mask,
                    axes: dev.axes.iter().map(|a| MonitorAxis {
                        name: axis_name(a.usage),
                        raw: a.raw,
                        min: a.min,
                        max: a.max,
                        bits: a.bits,
                        dir: a.dir,
                    }).collect(),
                    t,
                });
                dev.monitor_gen = gen;
                dev.monitor_last = Some(state);
            }
        }
    }

    unsafe fn handle_raw_input(ctx: &mut Ctx, lparam: LPARAM) {
        // 時刻は、メッセージを受け取った時点で最初に取る
        let t = ctx.epoch.elapsed().as_secs_f64() * 1000.0;
        let header_size = std::mem::size_of::<RAWINPUTHEADER>() as u32;
        let mut size: u32 = 0;
        GetRawInputData(HRAWINPUT(lparam.0 as *mut _), RID_INPUT, None, &mut size, header_size);
        if size == 0 {
            return;
        }
        // RAWINPUT として読むので、アラインメントのため u64 で確保する
        let mut buf = vec![0u64; (size as usize + 7) / 8];
        let read = GetRawInputData(
            HRAWINPUT(lparam.0 as *mut _), RID_INPUT, Some(buf.as_mut_ptr() as *mut _), &mut size, header_size,
        );
        if read != size {
            return;
        }
        let raw = &*(buf.as_ptr() as *const RAWINPUT);
        if raw.header.dwType == RIM_TYPEKEYBOARD.0 {
            let kb = &raw.data.keyboard;
            let is_down = (kb.Flags & RI_KEY_BREAK) == RI_KEY_MAKE;
            let id = vkey_name(kb.VKey);
            // キーボードは、キーを押し続けると「押した」が繰り返し届く。押しているキーの繰り返しは、
            // 入力として扱わない (フロントエンドにも送らない。送ると、1 回の長押しが連打として数えられる)。
            // 鍵盤の音は、フロントエンドへ送る前にここで鳴らす
            if is_down {
                if !ctx.kb_down.insert(kb.VKey) {
                    return;
                }
                play_key_sound("keyboard", "", &id);
            } else {
                ctx.kb_down.remove(&kb.VKey);
            }
            let ev = if is_down {
                InputEvent::ButtonDown { source: "keyboard".into(), dev: String::new(), id, t }
            } else {
                InputEvent::ButtonUp { source: "keyboard".into(), dev: String::new(), id, t }
            };
            let _ = ctx.app.emit("input-event", ev);
        } else if raw.header.dwType == RIM_TYPEHID.0 {
            let h = raw.header.hDevice;
            let dev = ctx.devices.entry(h.0 as isize).or_insert_with(|| open_device(h));
            let Some(dev) = dev.as_mut() else { return };
            // 1 回のメッセージに複数のレポートが入っていることがある
            let hid = &raw.data.hid;
            let each = hid.dwSizeHid as usize;
            let count = hid.dwCount as usize;
            let base = std::ptr::addr_of!(hid.bRawData) as *const u8;
            let offset = base as usize - buf.as_ptr() as usize;
            if each == 0 || offset + each * count > size as usize {
                return;
            }
            for i in 0..count {
                let mut report = std::slice::from_raw_parts(base.add(i * each), each).to_vec();
                handle_hid_report(&ctx.app, dev, &mut report, t);
            }
        }
    }

    unsafe extern "system" fn wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        if msg == WM_DESTROY {
            PostQuitMessage(0);
            return LRESULT(0);
        }
        if msg == WM_INPUT_DEVICE_CHANGE {
            // コントローラーが差された / 外された。外された機器の読み方は捨てる
            // (同じハンドルが別の機器に使い回されても、古い読み方で読まないように)
            CTX.with(|c| {
                if let Some(ctx) = c.borrow_mut().as_mut() {
                    if wparam.0 == GIDC_REMOVAL {
                        ctx.devices.remove(&lparam.0);
                    }
                    let _ = ctx.app.emit("input-devices-changed", ());
                }
            });
            return LRESULT(0);
        }
        if msg == WM_INPUT {
            CTX.with(|c| {
                if let Some(ctx) = c.borrow_mut().as_mut() {
                    handle_raw_input(ctx, lparam);
                }
            });
            // RIDEV_INPUTSINK で受けた入力も、後始末のために DefWindowProc に渡す
            return DefWindowProcW(hwnd, msg, wparam, lparam);
        }
        DefWindowProcW(hwnd, msg, wparam, lparam)
    }

    pub fn start(app: AppHandle, epoch: Instant) {
        std::thread::spawn(move || unsafe {
            CTX.with(|c| *c.borrow_mut() = Some(Ctx { app, epoch, devices: HashMap::new(), kb_down: std::collections::HashSet::new() }));

            let hinstance = GetModuleHandleW(None).unwrap();
            let hinstance_opt: windows::Win32::Foundation::HINSTANCE = hinstance.into();
            let class_name: Vec<u16> = "RawInputWindow\0".encode_utf16().collect();

            let wc = WNDCLASSW {
                style: CS_HREDRAW | CS_VREDRAW,
                lpfnWndProc: Some(wnd_proc),
                hInstance: hinstance_opt,
                lpszClassName: windows::core::PCWSTR(class_name.as_ptr()),
                ..Default::default()
            };
            RegisterClassW(&wc);

            let win_title: Vec<u16> = "RawInput\0".encode_utf16().collect();
            let hwnd = CreateWindowExW(
                Default::default(),
                windows::core::PCWSTR(class_name.as_ptr()),
                windows::core::PCWSTR(win_title.as_ptr()),
                WS_OVERLAPPEDWINDOW,
                0, 0, 0, 0,
                None, None,
                Some(hinstance_opt),
                None,
            ).unwrap();

            // 受け取るデバイスを登録 (RIDEV_INPUTSINK = フォーカス不要)。
            // Generic Desktop ページの キーボード (0x06) と、コントローラー (CONTROLLER_USAGES)。
            // コントローラーは、差された / 外されたときの通知 (RIDEV_DEVNOTIFY) も受け取る
            let rids: Vec<RAWINPUTDEVICE> = std::iter::once((0x06u16, RIDEV_INPUTSINK))
                .chain(CONTROLLER_USAGES.iter().map(|&u| (u, RIDEV_INPUTSINK | RIDEV_DEVNOTIFY)))
                .map(|(usage, flags)| RAWINPUTDEVICE {
                    usUsagePage: PAGE_GENERIC_DESKTOP,
                    usUsage:     usage,
                    dwFlags:     flags,
                    hwndTarget:  hwnd,
                })
                .collect();
            RegisterRawInputDevices(&rids, std::mem::size_of::<RAWINPUTDEVICE>() as u32).unwrap();

            // メッセージループ (ブロッキング、イベントが来たときだけ処理)
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                DispatchMessageW(&msg);
            }
        });
    }

    fn vkey_name(vkey: u16) -> String {
        match vkey {
            0x08 => "BS".into(),
            0x09 => "Tab".into(),
            0x0D => "Enter".into(),
            0x10 => "Shift".into(),
            0x11 => "Ctrl".into(),
            0x12 => "Alt".into(),
            0x1B => "Esc".into(),
            0x20 => "Space".into(),
            0x21 => "PgUp".into(),
            0x22 => "PgDn".into(),
            0x23 => "End".into(),
            0x24 => "Home".into(),
            0x25 => "←".into(),
            0x26 => "↑".into(),
            0x27 => "→".into(),
            0x28 => "↓".into(),
            0x2E => "Del".into(),
            0x30..=0x39 => ((b'0' + (vkey - 0x30) as u8) as char).to_string(),
            0x41..=0x5A => ((b'A' + (vkey - 0x41) as u8) as char).to_string(),
            0x60..=0x69 => format!("Num{}", vkey - 0x60),
            0x70..=0x87 => format!("F{}", vkey - 0x6F),
            0xBA => ";".into(),
            0xBB => "=".into(),
            0xBC => ",".into(),
            0xBD => "-".into(),
            0xBE => ".".into(),
            0xBF => "/".into(),
            0xC0 => "`".into(),
            0xDB => "[".into(),
            0xDC => "\\".into(),
            0xDD => "]".into(),
            0xDE => "'".into(),
            _ => format!("VK_{:02X}", vkey),
        }
    }
}

// ---- Tauri エントリポイント ------------------------------------------------

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}!", name)
}

// フロントエンドから SCR 方向変化時に呼ぶ: clap 音を再生
#[tauri::command]
fn play_clap() {
    if let Some(tx) = AUDIO_TX.get() {
        // お手本のクラップなど。キー音の音量は掛けない
        let _ = tx.try_send(AudioMsg::Clap { speed: 1.0, vol: 1.0 });
    }
}

// フロントエンドから受け取った波形 (16bit・モノラル、base64) を読む
fn decode_pcm(sounds: &[String]) -> Vec<Arc<Vec<f32>>> {
    sounds
        .iter()
        .map(|s| {
            let bytes = decode_base64(s);
            Arc::new(
                bytes
                    .chunks_exact(2)
                    .map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0)
                    .collect(),
            )
        })
        .collect()
}

// 鍵盤を押したときの音の波形を受け取る。sounds は鍵盤ごと (1〜7 鍵の順) の、16bit・モノラルの波形 (base64)。
// 空なら鳴らさない
#[tauri::command]
fn set_key_sound(rate: u32, sounds: Vec<String>) {
    let decoded = decode_pcm(&sounds);
    if let Ok(mut st) = KEY_SOUND.write() {
        st.rate = rate.clamp(8000, 192000);
        st.sounds = decoded;
    }
}

// スクラッチを動かしたときの音を受け取る。clap は 0 = 波形 (sounds) / 1 = クラップ / 2 = 押し引きで高さの変わるクラップ。
// sounds は「押し、引き」の順の波形 (1 つだけなら、どちらでも同じ音)
#[tauri::command]
fn set_scratch_sound(clap: u8, rate: u32, sounds: Vec<String>) {
    let decoded = decode_pcm(&sounds);
    if let Ok(mut st) = SCRATCH_SOUND.write() {
        st.clap = clap;
        st.rate = rate.clamp(8000, 192000);
        st.sounds = decoded;
    }
}

// スクラッチの入力があったときにフロントエンドから呼ぶ: 選んである音を鳴らす。
// dir は押し引き (正 = 押し、負 = 引き。1P / 2P で回す向きが逆になるので、フロントエンドが決める)
#[tauri::command]
fn play_scratch_sound(dir: i8) {
    let Ok(st) = SCRATCH_SOUND.read() else { return };
    let Some(tx) = AUDIO_TX.get() else { return };
    let vol = sound_volume();
    let msg = match st.clap {
        1 => AudioMsg::Clap { speed: 1.0, vol },
        // 押しは元のクラップのまま。引きだけ、再生の速さを上げて高くする (1.2 = およそ 3 半音上)
        2 => AudioMsg::Clap { speed: if dir > 0 { 1.0 } else { 1.2 }, vol },
        _ => {
            if st.sounds.is_empty() {
                return;
            }
            let i = if dir > 0 { 0 } else { st.sounds.len() - 1 };
            AudioMsg::Key { data: st.sounds[i].clone(), rate: st.rate, vol }
        }
    };
    let _ = tx.try_send(msg);
}

// キー音 (スクラッチと鍵盤の音) の音量を受け取る (0〜1)
#[tauri::command]
fn set_sound_volume(volume: f32) {
    let v = if volume.is_finite() { volume.clamp(0.0, 1.0) } else { 1.0 };
    SOUND_VOLUME.store(v.to_bits(), Ordering::Relaxed);
}

#[derive(serde::Deserialize)]
struct KeyBindArg {
    source: String,
    dev: Option<String>,
    id: String,
    lane: usize,
}

// 鍵盤の割り当てを受け取る (キー設定、1P / 2P、つながっている機器が変わるたびに呼ばれる)
#[tauri::command]
fn set_key_binds(binds: Vec<KeyBindArg>) {
    if let Ok(mut st) = KEY_SOUND.write() {
        st.binds = binds
            .into_iter()
            .map(|b| KeyBind { source: b.source, dev: b.dev, id: b.id, lane: b.lane })
            .collect();
    }
}

// 入力イベントの t と同じ基準の現在時刻 (ms)。フロントエンドが時計のずれを測るのに使う
#[tauri::command]
fn now_ms() -> f64 {
    EPOCH.get().map(|e| e.elapsed().as_secs_f64() * 1000.0).unwrap_or(0.0)
}

// 入力チェックの画面を開いたとき / 閉じたときに呼ぶ。
// 開いている間だけ、コントローラーの状態を "input-monitor" イベントで送る
// 今つながっているコントローラーの一覧。キー設定の「コントローラーの枠」を実際の機器に結び付けるのに使う
#[tauri::command]
fn list_controllers() -> Vec<ControllerInfo> {
    #[cfg(windows)]
    {
        raw_input::list_controllers()
    }
    #[cfg(not(windows))]
    {
        Vec::new()
    }
}

#[tauri::command]
fn set_input_monitor(enabled: bool) {
    if enabled {
        INPUT_MONITOR_GEN.fetch_add(1, Ordering::Relaxed);
    }
    INPUT_MONITOR.store(enabled, Ordering::Relaxed);
}

// ---- ストレージコマンド -------------------------------------------------------

fn data_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    storage::ensure_dir(&dir)?;
    Ok(dir)
}

#[tauri::command]
fn read_config(app: AppHandle) -> Result<String, String> {
    let dir = data_dir(&app)?;
    let path = dir.join("config.json");
    match storage::read_json(&path) {
        Ok(value) => {
            let migrated = storage::migrate_config(value);
            serde_json::to_string(&migrated).map_err(|e| e.to_string())
        }
        Err(e) if e == "not_found" => {
            let default = storage::default_config();
            serde_json::to_string(&default).map_err(|e| e.to_string())
        }
        Err(e) => Err(e),
    }
}

#[tauri::command]
fn write_config(app: AppHandle, json: String) -> Result<(), String> {
    let value: serde_json::Value = serde_json::from_str(&json).map_err(|e| e.to_string())?;
    let dir = data_dir(&app)?;
    storage::write_json(&dir.join("config.json"), &value)
}

#[tauri::command]
fn read_records(app: AppHandle) -> Result<String, String> {
    let dir = data_dir(&app)?;
    let path = dir.join("records.json");
    match storage::read_json(&path) {
        Ok(value) => {
            let migrated = storage::migrate_records(value);
            serde_json::to_string(&migrated).map_err(|e| e.to_string())
        }
        Err(e) if e == "not_found" => {
            let default = storage::default_records();
            serde_json::to_string(&default).map_err(|e| e.to_string())
        }
        Err(e) => Err(e),
    }
}

#[tauri::command]
fn write_records(app: AppHandle, json: String) -> Result<(), String> {
    let value: serde_json::Value = serde_json::from_str(&json).map_err(|e| e.to_string())?;
    let dir = data_dir(&app)?;
    storage::write_json(&dir.join("records.json"), &value)
}

#[tauri::command]
fn export_records(app: AppHandle, path: String) -> Result<(), String> {
    let dir = data_dir(&app)?;
    let src = dir.join("records.json");
    if !src.exists() {
        // Export default empty records if no file exists yet
        let default = storage::default_records();
        storage::write_json(&std::path::PathBuf::from(&path), &default)
    } else {
        std::fs::copy(&src, &path).map_err(|e| e.to_string())?;
        Ok(())
    }
}

#[tauri::command]
fn get_app_data_dir(app: AppHandle) -> Result<String, String> {
    let dir = data_dir(&app)?;
    Ok(dir.to_string_lossy().to_string())
}

// 設定ファイル (config.json) のあるフォルダーを、エクスプローラーで開く
#[tauri::command]
fn open_app_data_dir(app: AppHandle) -> Result<(), String> {
    let dir = data_dir(&app)?;
    app.opener()
        .open_path(dir.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let epoch    = *EPOCH.get_or_init(Instant::now);
    let audio_tx = spawn_audio_thread();
    // グローバル送信端に登録
    let _ = AUDIO_TX.set(audio_tx.clone());

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            greet, play_clap, set_key_sound, set_scratch_sound, play_scratch_sound, set_sound_volume, set_key_binds, now_ms, set_input_monitor, list_controllers,
            read_config, write_config,
            read_records, write_records,
            export_records, get_app_data_dir, open_app_data_dir,
        ])
        .setup(move |app| {
            // 鍵盤の音を、ウィンドウが前面にあるときだけ鳴らすために、ウィンドウのハンドルを覚えておく
            #[cfg(windows)]
            if let Some(w) = app.get_webview_window("main") {
                if let Ok(h) = w.hwnd() {
                    MAIN_HWND.store(h.0 as isize, Ordering::Relaxed);
                }
            }
            #[cfg(windows)]
            raw_input::start(app.handle().clone(), epoch);
            #[cfg(not(windows))]
            let _ = (app, epoch);
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
