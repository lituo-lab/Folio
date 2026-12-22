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
      onNotice?.(`已取消 #${entry.docNumber} 外链`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "关闭外链失败");
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="perm-modal shares-modal-v2" onClick={(e) => e.stopPropagation()}>
        <div className="shares-v2-head">
          <div className="shares-v2-title-group">
            <span className="shares-v2-title">外链分享</span>
            <span className="shares-v2-count">{items.length}</span>
          </div>
          <div className="shares-v2-head-right">
            {isAdmin && (
              <div className="shares-v2-segment" role="tablist" aria-label="筛选范围">
                <button
                  type="button"
                  role="tab"
                  aria-selected={scope === "mine"}
                  className={scope === "mine" ? "active" : ""}
                  onClick={() => {
                    setScope("mine");
                    void loadShares("mine");
                  }}
                >
                  我的
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={scope === "all"}
                  className={scope === "all" ? "active" : ""}
                  onClick={() => {
                    setScope("all");
                    void loadShares("all");
                  }}
                >
                  全站
                </button>
              </div>
            )}
            <button type="button" className="folio-icon-btn" onClick={onClose} aria-label="关闭">
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="shares-v2-body folio-overlay-scroll">
          {loading ? (
            <div className="shares-v2-empty">加载中...</div>
          ) : error ? (
            <div className="login-error" style={{ margin: "12px 20px" }}>
              {error}
            </div>
          ) : items.length === 0 ? (
            <div className="shares-v2-empty">
              <Globe size={20} className="shares-v2-empty-icon" />
              <span>暂无开启的外链分享</span>
              <span className="shares-v2-empty-sub">在任意文档右上角「分享」中开启外部只读链接</span>
            </div>
          ) : (
            <div className="shares-v2-list">
              {items.map((entry) => {
                const shareUrl = `${window.location.origin}/share/${entry.token}`;
                const copied = copiedId === entry.docId;
                const revoking = revokingId === entry.docId;
                const expiryText = entry.expiresAt
                  ? `${entry.isExpired ? "已过期 " : "至 "}${new Date(entry.expiresAt).toLocaleDateString("zh-CN")}`
                  : "永久";
                return (
                  <div
                    key={entry.docId}
                    className={`shares-v2-row share-manage-row ${entry.isExpired ? "is-expired" : ""}`}
                  >
                    <span
                      className={`shares-v2-dot ${entry.isExpired ? "expired" : "live"}`}
                      title={entry.isExpired ? "已过期" : "生效中"}
                    />
                    <div className="shares-v2-info">
                      <div className="shares-v2-title-line">
                        <button
                          type="button"
                          className="shares-v2-doc-link"
                          onClick={() => {
                            onClose();
                            onSelectDoc(entry.docId);
                          }}
                        >
                          <span className="shares-v2-doc-name">{entry.title}</span>
                          <span className="shares-v2-num">#{entry.docNumber}</span>
                        </button>
                      </div>
                      <div className="shares-v2-meta">
                        <span>{entry.spaceDisplayName}</span>
                        <span>·</span>
                        <span>{expiryText}</span>
                        {entry.hasPassword && (
                          <span className="shares-v2-icon-flag" title="需要访问密码">
                            <Lock size={10} />
                          </span>
                        )}
                        {entry.allowComment && (
                          <span className="shares-v2-icon-flag" title="允许访客评论">
                            <MessageSquare size={10} />
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="shares-v2-actions share-manage-actions">
                      <button
                        type="button"
                        className="shares-v2-action-btn"
                        title="复制外链"
                        aria-label="复制外链"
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
                        {copied ? <Check size={13} /> : <Copy size={13} />}
                      </button>
                      <a
                        className="shares-v2-action-btn"
                        href={shareUrl}
                        target="_blank"
                        rel="noreferrer"
                        title="新标签打开外链"
                        aria-label="新标签打开外链"
                      >
                        <ExternalLink size={13} />
                      </a>
                      <button
                        type="button"
                        className="shares-v2-revoke-btn danger-soft"
                        disabled={revoking}
                        onClick={() => void handleRevoke(entry)}
                        title="关闭该外部只读链接"
                      >
                        <Link2Off size={12} />
                        <span>{revoking ? "关闭中" : "关闭"}</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
