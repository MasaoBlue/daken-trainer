use serde::Serialize;
use serde_json::{json, Map, Value};
use std::fs;
use std::path::PathBuf;

pub fn ensure_dir(dir: &PathBuf) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())
}

pub fn read_json(path: &PathBuf) -> Result<Value, String> {
    if !path.exists() {
        return Err("not_found".to_string());
    }
    let content = fs::read_to_string(path).map_err(|e| e.to_string())?;
    serde_json::from_str(&content).map_err(|e| e.to_string())
}

// ファイルに書くときのキーの順番: "version" を一番上に、残りはアルファベット順
// (serde_json の Map はキーの順に並ぶので、入れ子の中もアルファベット順になる)
#[derive(Serialize)]
struct VersionFirst<'a> {
    version: &'a Value,
    #[serde(flatten)]
    rest: Map<String, Value>,
}

pub fn write_json(path: &PathBuf, value: &Value) -> Result<(), String> {
    let content = match value.as_object() {
        Some(obj) if obj.contains_key("version") => {
            let mut rest = obj.clone();
            let version = rest.remove("version").unwrap_or(Value::Null);
            serde_json::to_string_pretty(&VersionFirst { version: &version, rest })
        }
        _ => serde_json::to_string_pretty(value),
    }
    .map_err(|e| e.to_string())?;
    fs::write(path, content).map_err(|e| e.to_string())
}

pub fn default_config() -> Value {
    json!({
        "version": 1,
        "input": {
            "keyConfig": { "1P": {}, "2P": {} },
            "controllers": []
        },
        "display": {
            "side": "1P",
            "greenNum": 1000,
            "gridMode": "scr",
            "gridSubdivision": 4,
            "chartScale": "linear",
            "chartMaxMs": "auto",
            "chartLine": "raw",
            "chartOverflow": "fit"
        },
        "tempo": {
            "bpm": 150,
            "metronome": {
                "on": false,
                "div": 4,
                "vol": 0.5
            }
        },
        "sound": {
            "keySound": "off",
            "scratchSound": "clap",
            "volume": 1.0
        },
        "scratch": {
            "clapOn": true,
            "guideClapOn": false,
            "resetMs": 300
        },
        "modes": {
            "current": "free",
            "free": { "targetNoteDiv": null },
            "challenge": {},
            "constant": { "thresholdRatio": 0.20, "toleranceBy": "ratio", "toleranceMs": 10, "noteDivision": 16, "targetCount": 10 },
            "sustain": { "limitBy": "ms", "noteDivision": 16, "limitMs": 150, "targetCount": null },
            "pattern": { "kind": "jari", "sightCount": 7, "sightSets": 0, "jariCount": 7, "jariLimit": 0, "jariLimitBy": "note", "jariNoteDiv": 8, "jariView": "scroll", "jariLink": false, "jariFocus": false, "jariStartLimit": 0, "jariRetryMs": 0, "streamCount": 20, "visible": 3, "pitch": 20, "noteH": 8, "chordGap": 0, "chordRepeat": true, "missEnds": false, "includeScr": false, "chordSizes": [2], "classic": "stairs", "classicDir": "up", "adjacentCount": 2, "trillA": [1], "trillB": [1], "trillRepeat": 4, "trillAdjacent": true },
            "video": { "on": false, "url": "", "startSec": 0, "endSec": 30, "offsetMs": 0 },
            "drill": {}
        }
    })
}

pub fn default_records() -> Value {
    json!({
        "version": 1,
        "challengeRecords": [],
        "drillRecords": [],
        "rapidPressRecords": [],
        "constantRecords": [],
        "dailyCounts": {}
    })
}

/// 設定ファイルのマイグレーションを行う。
/// 正式リリース前なので現状は no-op。将来 v1 → v2 等が必要になったら
/// `if version < 2 { ... }` ブロックをここに追加する。
pub fn migrate_config(value: Value) -> Value {
    value
}

/// 記録ファイルのマイグレーションを行う。現状は no-op。
pub fn migrate_records(value: Value) -> Value {
    value
}
