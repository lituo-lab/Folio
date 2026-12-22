import { useCallback, useEffect, useState } from "react";
import { Check, Copy, ExternalLink, Globe, Link2Off, Lock, MessageSquare, X } from "lucide-react";
import type { SharedDocSummary, UserProfile } from "@folio/shared";
import { fetchManagedShares, updateDocPermissions } from "../api";
import { copyTextWithFallback } from "../utils/clipboard";

interface SharesModalProps {
  open: boolean;
  currentUser: UserProfile;
  onClose: () => void;
  onSelectDoc: (docId: string) => void;
  onShareRevoked?: (docId: string) => void;
  onNotice?: (message: string) => void;
}

export function SharesModal(props: SharesModalProps) {
  const { open, currentUser, onClose, onSelectDoc, onShareRevoked, onNotice } = props;
  const isAdmin = currentUser.role === "admin";
  const [scope, setScope] = useState<"mine" | "all">("mine");
  const [items, setItems] = useState<SharedDocSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const loadShares = useCallback(async (targetScope: "mine" | "all") => {
    setLoading(true);
    setError(null);
    try {
      const list = await fetchManagedShares(targetScope);
      setItems(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载外链列表失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setScope("mine");
    void loadShares("mine");
  }, [open, loadShares]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleRevoke = async (entry: SharedDocSummary) => {
    setRevokingId(entry.docId);
    setError(null);
    try {
      await updateDocPermissions(entry.docId, {
        share: { enabled: false }
      });
      setItems((prev) => prev.filter((item) => item.docId !== entry.docId));
      onShareRevoked?.(entry.docId);
      onNotice?.(`已取消 #${entry.docNumber} 的外部分享`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "取消外链失败");
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="perm-modal shares-modal" onClick={(e) => e.stopPropagation()}>
        <div className="perm-header">
          <div className="modal-title-stack">
            <span className="perm-title">外链分享管理</span>
            <span className="modal-subtitle">
              集中查看当前已开启的免登录只读链接，随时复制或一键关闭
            </span>
          </div>
          <button type="button" className="folio-icon-btn" onClick={onClose} aria-label="关闭">
            <X size={15} />
          </button>
        </div>

        {isAdmin && (
          <div className="perm-tabs-bar" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={scope === "mine"}
              className={`perm-tab-btn ${scope === "mine" ? "active" : ""}`}
              onClick={() => {
                setScope("mine");
                void loadShares("mine");
              }}
            >
              <span>我管理的</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={scope === "all"}
              className={`perm-tab-btn ${scope === "all" ? "active" : ""}`}
              onClick={() => {
                setScope("all");
                void loadShares("all");
              }}
            >
              <span>全站全部</span>
            </button>
          </div>
        )}

        <div className="perm-body shares-modal-body">
          {loading ? (
            <div className="shares-empty">正在加载外链列表...</div>
          ) : error ? (
            <div className="login-error">{error}</div>
          ) : items.length === 0 ? (
            <div className="shares-empty">
              <Globe size={22} className="shares-empty-icon" />
              <div>当前没有开启的免登录外部只读链接</div>
            </div>
          ) : (
            <div className="shares-list">
              {items.map((entry) => {
                const shareUrl = `${window.location.origin}/share/${entry.token}`;
                const copied = copiedId === entry.docId;
                const revoking = revokingId === entry.docId;
                return (
                  <div key={entry.docId} className={`share-manage-row ${entry.isExpired ? "is-expired" : ""}`}>
                    <div className="share-manage-info">
                      <div className="share-manage-title-line">
                        <button
                          type="button"
                          className="share-manage-doc-btn"
                          onClick={() => {
                            onClose();
                            onSelectDoc(entry.docId);
                          }}
                        >
                          <span className="share-manage-num">#{entry.docNumber}</span>
                          <span>{entry.title}</span>
                        </button>
                        {entry.isExpired && <span className="share-flag expired">已过期</span>}
                        {entry.hasPassword && (
                          <span className="share-flag" title="需要提取码">
                            <Lock size={10} />
                            <span>加密</span>
                          </span>
                        )}
                        {entry.allowComment && (
                          <span className="share-flag" title="允许访客评论">
                            <MessageSquare size={10} />
                            <span>可评</span>
                          </span>
                        )}
                      </div>
                      <div className="share-manage-meta">
                        <span>{entry.spaceDisplayName}</span>
                        <span>·</span>
                        <span>所有者 {entry.ownerDisplayName}</span>
                        <span>·</span>
                        <span>
                          {entry.expiresAt
                            ? `${entry.isExpired ? "已于 " : "有效期至 "}${new Date(entry.expiresAt).toLocaleDateString("zh-CN")}`
                            : "永久有效"}
                        </span>
                      </div>
                    </div>

                    <div className="share-manage-actions">
                      <button
                        type="button"
                        className="popover-btn ghost"
                        title="复制外部分享链接"
                        onClick={() => {
                          void copyTextWithFallback(shareUrl).then((ok) => {
                            if (ok) {
                              setCopiedId(entry.docId);
                              onNotice?.(`已复制 #${entry.docNumber} 外链`);
                              window.setTimeout(() => setCopiedId(null), 1500);
                            }
                          });
                        }}
                      >
                        {copied ? <Check size={12} /> : <Copy size={12} />}
                        <span>{copied ? "已复制" : "复制"}</span>
                      </button>
                      <a
                        className="folio-icon-btn"
                        href={shareUrl}
                        target="_blank"
                        rel="noreferrer"
                        title="新标签打开外链预览"
                        aria-label="新标签打开外链预览"
                      >
                        <ExternalLink size={13} />
                      </a>
                      <button
                        type="button"
                        className="popover-btn ghost danger-soft"
                        disabled={revoking}
                        onClick={() => void handleRevoke(entry)}
                      >
                        <Link2Off size={12} />
                        <span>{revoking ? "取消中..." : "取消分享"}</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="perm-footer">
          <div className="perm-footer-status">
            <span>共 {items.length} 个外链</span>
          </div>
          <div className="perm-footer-actions">
            <button type="button" className="popover-btn ghost" onClick={onClose}>
              关闭
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
