export function formatRelativeUpdate(isoTime: string): string {
  const ts = Date.parse(isoTime);
  if (Number.isNaN(ts)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "刚刚更新";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前更新`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前更新`;
  return `${new Date(ts).toLocaleDateString("zh-CN")} 更新`;
}

export function formatShortDate(isoTime: string): string {
  const ts = Date.parse(isoTime);
  if (Number.isNaN(ts)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  return new Date(ts).toLocaleDateString("zh-CN");
}

/**
 * 格式化本地草稿保存时间：当天仅展示 HH:mm:ss，跨天附带日期以免与陈年草稿混淆
 */
export function formatDraftSavedTime(isoTime: string, nowMs = Date.now()): string {
  const date = new Date(isoTime);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date(nowMs);
  const timeStr = date.toLocaleTimeString("zh-CN", { hour12: false });
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return timeStr;
  }
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const datePrefix =
    date.getFullYear() === now.getFullYear()
      ? `${month}/${day}`
      : `${date.getFullYear()}/${month}/${day}`;
  return `${datePrefix} ${timeStr}`;
}
