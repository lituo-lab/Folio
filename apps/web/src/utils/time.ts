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
