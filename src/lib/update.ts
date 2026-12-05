// ---- 更新の確認 -------------------------------------------------------------
//
// 起動時に GitHub の最新リリースを見て、今のバージョンより新しければその情報を返す。
// 通信できない、リリースが無い、形式が想定と違う、といった場合は何も出さない (null)。

export const REPO_URL = "https://github.com/MasaoBlue/daken-trainer";
const LATEST_RELEASE_API = "https://api.github.com/repos/MasaoBlue/daken-trainer/releases/latest";

export interface UpdateInfo {
  version: string; // 新しいバージョン (先頭の v は付けない。例: "1.1.0")
  url: string;     // そのリリースのページ
}

// "v1.2.3" / "1.2.3" → [1, 2, 3]。読めなければ null
function parseVersion(v: string): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function isNewer(latest: [number, number, number], current: [number, number, number]): boolean {
  for (let i = 0; i < 3; i++) {
    if (latest[i] !== current[i]) return latest[i] > current[i];
  }
  return false;
}

export async function checkUpdate(currentVersion: string): Promise<UpdateInfo | null> {
  const current = parseVersion(currentVersion);
  if (!current) return null;
  try {
    const res = await fetch(LATEST_RELEASE_API, { headers: { Accept: "application/vnd.github+json" } });
    if (!res.ok) return null;
    const data: unknown = await res.json();
    if (typeof data !== "object" || data === null) return null;
    const { tag_name: tag, html_url: htmlUrl } = data as { tag_name?: unknown; html_url?: unknown };
    if (typeof tag !== "string") return null;
    const latest = parseVersion(tag);
    if (!latest || !isNewer(latest, current)) return null;
    // 開く先はこのリポジトリのリリースページに限る
    const url = typeof htmlUrl === "string" && htmlUrl.startsWith(`${REPO_URL}/releases/`)
      ? htmlUrl
      : `${REPO_URL}/releases/tag/${encodeURIComponent(tag)}`;
    return { version: latest.join("."), url };
  } catch {
    return null;
  }
}
