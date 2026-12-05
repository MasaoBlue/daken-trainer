mod storage;

use rodio::{Decoder, OutputStream, Sink, Source};
use serde::Serialize;
use std::collections::HashMap;
use std::io::Cursor;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_opener::OpenerExt;

// clap.mp3 をコンパイル時にバイナリ埋め込み
static CLAP_MP3: &[u8] = include_bytes!("../assets/clap.mp3");

// フロントエンドから play_clap コマンド経由で使うグローバル送信端
static AUDIO_TX: OnceLock<mpsc::SyncSender<f32>> = OnceLock::new();

// 入力の時刻 (t) の基準。フロントエンドは now_ms で自分の時計とのずれを測り、t を自分の時刻に直す
static EPOCH: OnceLock<Instant> = OnceLock::new();

// PHOENIX WAN 等の Linear axis コントローラ向けモード。
// true のとき pyw 方式 (単純な大小比較、wrap補正・デッドゾーンなし) で axis 方向を判定する。
static PHOENIX_WAN_MODE: AtomicBool = AtomicBool::new(false);

// ---- 音再生 (専用スレッド1本、スレッド増殖なし) ---------------------------

fn spawn_audio_thread() -> mpsc::SyncSender<f32> {
    let (tx, rx) = mpsc::sync_channel::<f32>(64);
    std::thread::spawn(move || {
        let Ok((_stream, handle)) = OutputStream::try_default() else {
            return;
        };
        for _freq in rx {
            let Ok(sink) = Sink::try_new(&handle) else {
                continue;
            };
            // 静的バイト列から毎回デコードして再生（0.3秒で打ち切り）
            if let Ok(source) = Decoder::new(Cursor::new(CLAP_MP3)) {
                sink.append(source.take_duration(Duration::from_millis(300)));
                sink.detach();
            }
        }
    });
    tx
}

// ---- イベント型 ------------------------------------------------------------

#[derive(Clone, Serialize)]
#[serde(tag = "kind")]
enum InputEvent {
    ButtonDown { source: String, id: String, t: f64 },
    ButtonUp   { source: String, id: String, t: f64 },
    AxisMove   { source: String, id: String, direction: i8, value: f32, t: f64 },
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
        HidP_Input, HIDP_BUTTON_CAPS, HIDP_CAPS, HIDP_STATUS_SUCCESS, HIDP_VALUE_CAPS,
        PHIDP_PREPARSED_DATA,
    };
    use windows::Win32::Foundation::{HANDLE, HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::Input::{
        GetRawInputData, GetRawInputDeviceInfoW, RegisterRawInputDevices, HRAWINPUT, RAWINPUT,
        RAWINPUTDEVICE, RAWINPUTHEADER, RIDEV_INPUTSINK, RIDI_PREPARSEDDATA, RID_INPUT,
        RIM_TYPEHID, RIM_TYPEKEYBOARD,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, PostQuitMessage,
        RegisterClassW, CS_HREDRAW, CS_VREDRAW, MSG, WM_DESTROY, WM_INPUT, WNDCLASSW,
        WS_OVERLAPPEDWINDOW,
    };

    // WM_INPUT RI_KEY flags
    const RI_KEY_MAKE:  u16 = 0x00; // key down
    const RI_KEY_BREAK: u16 = 0x01; // key up

    // HID usage
    const PAGE_GENERIC_DESKTOP: u16 = 0x01;
    const PAGE_BUTTON: u16 = 0x09;
    const USAGE_HAT: u16 = 0x39;
    // 十字キー (Hat switch) の向き。ビットの並びは ↑ → ↓ ←
    const HAT_NAMES: [&str; 4] = ["↑", "→", "↓", "←"];

    // コントローラーの軸 1 本
    struct HidAxis {
        usage: u16,
        min: i32,
        max: i32,
        bits: u16,
        prev: Option<f32>, // 前回の値 (-1.0〜1.0)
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
    }

    struct Ctx {
        app: AppHandle,
        epoch: Instant,
        // デバイスハンドル → 読み方。読めなかったデバイスは None を覚えて、毎回調べ直さない
        devices: HashMap<isize, Option<HidDevice>>,
    }

    // メッセージループのスレッドだけが触る
    thread_local! {
        static CTX: RefCell<Option<Ctx>> = const { RefCell::new(None) };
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
                        axes.push(HidAxis { usage, min, max, bits: c.BitSize, prev: None });
                    }
                }
            }
        }
        if !has_buttons && axes.is_empty() && hat.is_none() {
            return None;
        }
        Some(HidDevice { preparsed, has_buttons, axes, hat, pressed: Vec::new(), hat_mask: 0 })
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

    fn emit_button(app: &AppHandle, id: String, down: bool, t: f64) {
        let ev = if down {
            InputEvent::ButtonDown { source: "hid".into(), id, t }
        } else {
            InputEvent::ButtonUp { source: "hid".into(), id, t }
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
                        emit_button(app, format!("Button{}", u), true, t);
                    }
                }
                for &u in &dev.pressed {
                    if !now.contains(&u) {
                        emit_button(app, format!("Button{}", u), false, t);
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
                        emit_button(app, (*name).into(), is, t);
                    }
                }
                dev.hat_mask = mask;
            }
        }

        // 軸: -1.0〜1.0 に直し、前回からの向きをイベントにする
        for axis in dev.axes.iter_mut() {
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
            let span = (axis.max as i64 - axis.min as i64).max(1) as f64;
            let value = (((v - axis.min as i64) as f64 / span) * 2.0 - 1.0).clamp(-1.0, 1.0) as f32;
            let Some(prev) = axis.prev.replace(value) else { continue };

            // モードに応じて axis 方向を決定。
            // PHOENIX WAN モード: pyw 方式。単純な大小比較のみ。
            // 通常モード: wrap補正 + デッドゾーン (リング型 axis 向け)。
            let direction: i8 = if PHOENIX_WAN_MODE.load(Ordering::Relaxed) {
                if value > prev { 1 } else if value < prev { -1 } else { 0 }
            } else {
                let raw_delta = value - prev;
                let delta = if raw_delta > 1.0 {
                    raw_delta - 2.0
                } else if raw_delta < -1.0 {
                    raw_delta + 2.0
                } else {
                    raw_delta
                };
                if delta > 0.005 { 1 } else if delta < -0.005 { -1 } else { 0 }
            };
            if direction != 0 {
                let _ = app.emit("input-event", InputEvent::AxisMove {
                    source: "hid".into(),
                    id: axis_name(axis.usage),
                    direction,
                    value,
                    t,
                });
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
            let ev = if is_down {
                InputEvent::ButtonDown { source: "keyboard".into(), id, t }
            } else {
                InputEvent::ButtonUp { source: "keyboard".into(), id, t }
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
            CTX.with(|c| *c.borrow_mut() = Some(Ctx { app, epoch, devices: HashMap::new() }));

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
            // Generic Desktop ページの キーボード (0x06) / ジョイスティック (0x04) /
            // ゲームパッド (0x05) / 多軸コントローラー (0x08)
            let rids: Vec<RAWINPUTDEVICE> = [0x06u16, 0x04, 0x05, 0x08]
                .iter()
                .map(|&usage| RAWINPUTDEVICE {
                    usUsagePage: PAGE_GENERIC_DESKTOP,
                    usUsage:     usage,
                    dwFlags:     RIDEV_INPUTSINK,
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
        let _ = tx.try_send(1.0);
    }
}

// 入力イベントの t と同じ基準の現在時刻 (ms)。フロントエンドが時計のずれを測るのに使う
#[tauri::command]
fn now_ms() -> f64 {
    EPOCH.get().map(|e| e.elapsed().as_secs_f64() * 1000.0).unwrap_or(0.0)
}

// フロントエンドから axis 判定モードを切り替えるコマンド。
#[tauri::command]
fn set_phoenix_wan_mode(enabled: bool) {
    PHOENIX_WAN_MODE.store(enabled, Ordering::Relaxed);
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
            greet, play_clap, now_ms, set_phoenix_wan_mode,
            read_config, write_config,
            read_records, write_records,
            export_records, get_app_data_dir, open_app_data_dir,
        ])
        .setup(move |app| {
            #[cfg(windows)]
            raw_input::start(app.handle().clone(), epoch);
            #[cfg(not(windows))]
            let _ = (app, epoch);
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
