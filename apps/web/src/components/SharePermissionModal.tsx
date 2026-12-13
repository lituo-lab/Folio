import { useEffect, useMemo, useState } from "react";
import { Check, Copy, Globe, Lock, Trash2, Users, X } from "lucide-react";
import type { DocumentAclEntry, DocumentMeta, UserProfile } from "@folio/shared";
import { updateDocPermissions } from "../api";
import { copyTextWithFallback } from "../utils/clipboard";

interface SharePermissionModalProps {
  open: boolean;
  meta: DocumentMeta;
  users: UserProfile[];
  canManage: boolean;
  onClose: () => void;
  onUpdated: (nextMeta: DocumentMeta) => void;
}

const ROLE_LABELS: Record<DocumentAclEntry["role"], string> = {
  admin: "管理员（可改权限）",
  editor: "可编辑",
  commenter: "仅评论",
  viewer: "仅阅读"
};

export function SharePermissionModal(props: SharePermissionModalProps) {
  const { open, meta, users, canManage, onClose, onUpdated } = props;
  const [visibility, setVisibility] = useState<DocumentMeta["visibility"]>(meta.visibility);
  const [acl, setAcl] = useState<DocumentAclEntry[]>(meta.acl ?? []);
  const [shareEnabled, setShareEnabled] = useState(Boolean(meta.share?.enabled));
  const [allowComment, setAllowComment] = useState(Boolean(meta.share?.allowComment));
  const [expiresAt, setExpiresAt] = useState(
    meta.share?.expiresAt ? meta.share.expiresAt.slice(0, 10) : ""
  );
  const [sharePassword, setSharePassword] = useState("");
  const [clearPassword, setClearPassword] = useState(false);
  const [newPrincipal, setNewPrincipal] = useState("");
  const [newRole, setNewRole] = useState<DocumentAclEntry["role"]>("editor");
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const summaryText = (() => {
    const visLabel =
      visibility === "workspace"
        ? "工作区所有登录成员可编辑"
        : visibility === "public"
          ? "工作区登录成员可读，未登录也可访问"
          : acl.length > 0
            ? `仅创建者、管理员与 ${acl.length} 位指定协作者可见`
            : "仅创建者与管理员可见";
    const shareLabel = !shareEnabled
      ? "外部分享链接已关闭"
      : sharePassword.trim() || (meta.share?.hasPassword && !clearPassword)
        ? `已开启密码分享链接${allowComment ? "（允许访客评论）" : "（只读）"}`
        : `已开启免密外部分享链接${allowComment ? "（允许访客评论）" : "（只读）"}`;
    return `当前生效范围：${visLabel}；${shareLabel}。`;
  })();

  useEffect(() => {
    if (!open) return;
    setVisibility(meta.visibility);
    setAcl(meta.acl ?? []);
    setShareEnabled(Boolean(meta.share?.enabled));
    setAllowComment(Boolean(meta.share?.allowComment));
    setExpiresAt(meta.share?.expiresAt ? meta.share.expiresAt.slice(0, 10) : "");
    setSharePassword("");
    setClearPassword(false);
    setSavedNotice(null);
    setError(null);
  }, [open, meta]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const hasChanges = useMemo(() => {
    const origExpires = meta.share?.expiresAt ? meta.share.expiresAt.slice(0, 10) : "";
    if (visibility !== meta.visibility) return true;
    if (shareEnabled !== Boolean(meta.share?.enabled)) return true;
    if (allowComment !== Boolean(meta.share?.allowComment)) return true;
    if (expiresAt !== origExpires) return true;
    if (sharePassword.trim().length > 0 || clearPassword) return true;
    const origAcl = meta.acl ?? [];
    if (acl.length !== origAcl.length) return true;
    return acl.some(
      (entry, idx) =>
        entry.principalId !== origAcl[idx]?.principalId || entry.role !== origAcl[idx]?.role
    );
  }, [visibility, acl, shareEnabled, allowComment, expiresAt, sharePassword, clearPassword, meta]);

  const ownerUser = users.find((u) => u.id === meta.ownerId);
  const ownerLabel = ownerUser ? ownerUser.displayName : meta.ownerId;

  if (!open) {
    return null;
  }

  const shareUrl = meta.share?.token
    ? `${window.location.origin}/share/${meta.share.token}`
    : "";

  const availableUsers = users.filter(
    (u) =>
      u.id !== meta.ownerId &&
      u.id !== meta.spaceOwnerId &&
      !acl.some((entry) => entry.principalId === u.id)
  );

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    setSavedNotice(null);
    try {
      const sharePayload: {
        enabled: boolean;
        allowComment: boolean;
        expiresAt?: string;
        password?: string | null;
      } = {
        enabled: shareEnabled,
        allowComment,
        expiresAt: expiresAt ? new Date(`${expiresAt}T23:59:59.000Z`).toISOString() : ""
      };
      if (clearPassword) {
        sharePayload.password = null;
      } else if (sharePassword.trim()) {
        sharePayload.password = sharePassword.trim();
      }
      const res = await updateDocPermissions(meta.id, {
        visibility,
        acl,
        share: sharePayload
      });
      onUpdated(res.meta);
      setSharePassword("");
      setClearPassword(false);
      setSavedNotice("已保存分享与权限设置");
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const handleCopyShare = () => {
    if (!shareUrl) return;
    void copyTextWithFallback(shareUrl).then((ok) => {
      if (ok) {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      }
    });
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="perm-modal" onClick={(e) => e.stopPropagation()}>
        <div className="perm-header">
          <div className="modal-title-stack">
            <span className="perm-title">分享与权限</span>
            <span className="modal-subtitle">
              #{meta.docNumber} {meta.title}
            </span>
          </div>
          <button type="button" className="folio-icon-btn" onClick={onClose} aria-label="关闭">
            <X size={15} />
          </button>
        </div>

        <div className="perm-body">
          <section className="perm-section">
            <div className="perm-section-title">文档可见范围</div>
            <div className="visibility-options">
              <button
                type="button"
                disabled={!canManage}
                className={`visibility-card ${visibility === "private" ? "active" : ""}`}
                onClick={() => setVisibility("private")}
              >
                <Lock size={14} />
                <div>
                  <div className="vis-name">仅协作者 / 私密</div>
                  <div className="vis-desc">仅本人、管理员与下方指定成员可访问</div>
                </div>
              </button>
              <button
                type="button"
                disabled={!canManage}
                className={`visibility-card ${visibility === "workspace" ? "active" : ""}`}
                onClick={() => setVisibility("workspace")}
              >
                <Users size={14} />
                <div>
                  <div className="vis-name">工作区成员可编辑</div>
                  <div className="vis-desc">所有已登录团队账号均可阅读与协同编辑</div>
                </div>
              </button>
              <button
                type="button"
                disabled={!canManage}
                className={`visibility-card ${visibility === "public" ? "active" : ""}`}
                onClick={() => setVisibility("public")}
              >
                <Globe size={14} />
                <div>
                  <div className="vis-name">全员只读</div>
                  <div className="vis-desc">所有登录成员可阅读，编辑需在下方单独授权</div>
                </div>
              </button>
            </div>
          </section>

          <section className="perm-section">
            <div className="perm-section-title">协作成员权限</div>
            {canManage && availableUsers.length > 0 && (
              <div className="acl-add-row">
                <select
                  className="acl-select"
                  value={newPrincipal}
                  onChange={(e) => setNewPrincipal(e.target.value)}
                >
                  <option value="">选择成员加入协作者列表...</option>
                  {availableUsers.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.displayName} (@{u.username})
                    </option>
                  ))}
                </select>
                <select
                  className="acl-role-select"
                  value={newRole}
                  onChange={(e) => setNewRole(e.target.value as DocumentAclEntry["role"])}
                >
                  {Object.entries(ROLE_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="popover-btn ghost"
                  disabled={!newPrincipal}
                  onClick={() => {
                    if (!newPrincipal) return;
                    setAcl((prev) => [...prev, { principalId: newPrincipal, role: newRole }]);
                    setNewPrincipal("");
                  }}
                >
                  添加
                </button>
              </div>
            )}

            <div className="acl-list">
              <div className="acl-row muted">
                <span>文档所有者 · {ownerLabel}</span>
                <span>全部权限</span>
              </div>
              {acl.map((entry) => {
                const u = users.find((x) => x.id === entry.principalId);
                return (
                  <div key={entry.principalId} className="acl-row">
                    <span>
                      {u ? `${u.displayName} (@${u.username})` : entry.principalId}
                    </span>
                    <div className="acl-row-controls">
                      <select
                        disabled={!canManage}
                        className="acl-role-select"
                        value={entry.role}
                        onChange={(e) =>
                          setAcl((prev) =>
                            prev.map((item) =>
                              item.principalId === entry.principalId
                                ? { ...item, role: e.target.value as DocumentAclEntry["role"] }
                                : item
                            )
                          )
                        }
                      >
                        {Object.entries(ROLE_LABELS).map(([k, label]) => (
                          <option key={k} value={k}>
                            {label}
                          </option>
                        ))}
                      </select>
                      {canManage && (
                        <button
                          type="button"
                          className="folio-icon-btn danger"
                          onClick={() =>
                            setAcl((prev) =>
                              prev.filter((item) => item.principalId !== entry.principalId)
                            )
                          }
                          title="移除"
                        >
                          <Trash2 size={12} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="perm-section">
            <div className="perm-section-title-row">
              <span className="perm-section-title" style={{ marginBottom: 0 }}>
                外部只读链接（免登录访问）
              </span>
              <label className="folio-switch-label">
                <input
                  type="checkbox"
                  className="folio-switch-input"
                  disabled={!canManage}
                  checked={shareEnabled}
                  onChange={(e) => setShareEnabled(e.target.checked)}
                />
                <span className="folio-switch-track" aria-hidden="true" />
                <span>{shareEnabled ? "已开启" : "未开启"}</span>
              </label>
            </div>

            {shareEnabled && (
              <div className="share-config-box">
                {shareUrl ? (
                  <div className="share-url-row">
                    <input className="share-url-input" value={shareUrl} readOnly />
                    <button type="button" className="popover-btn ghost" onClick={handleCopyShare}>
                      {copied ? <Check size={12} /> : <Copy size={12} />}
                      <span>{copied ? "已复制" : "复制链接"}</span>
                    </button>
                  </div>
                ) : (
                  <div className="share-tip">点击下方「保存设置」后自动生成安全分享链接</div>
                )}

                <div className="share-options-grid">
                  <label className="share-checkbox-row">
                    <input
                      type="checkbox"
                      disabled={!canManage}
                      checked={allowComment}
                      onChange={(e) => setAllowComment(e.target.checked)}
                    />
                    <span>允许获得链接的访客在底部/划词发表评论</span>
                  </label>

                  <div className="share-field-row">
                    <span>访问密码</span>
                    <input
                      type="password"
                      disabled={!canManage || clearPassword}
                      className="share-field-input"
                      value={sharePassword}
                      placeholder={
                        meta.share?.hasPassword && !clearPassword
                          ? "已设置密码（留空不改）"
                          : "可选：留空表示免密访问"
                      }
                      onChange={(e) => setSharePassword(e.target.value)}
                    />
                    {meta.share?.hasPassword && canManage && (
                      <button
                        type="button"
                        className="popover-btn ghost"
                        onClick={() => {
                          setClearPassword((prev) => !prev);
                          setSharePassword("");
                        }}
                      >
                        {clearPassword ? "保留原密码" : "取消密码"}
                      </button>
                    )}
                  </div>

                  <div className="share-field-row">
                    <span>过期日期</span>
                    <input
                      type="date"
                      disabled={!canManage}
                      className="share-field-input"
                      value={expiresAt}
                      onChange={(e) => setExpiresAt(e.target.value)}
                    />
                    {expiresAt && canManage && (
                      <button
                        type="button"
                        className="popover-btn ghost"
                        onClick={() => setExpiresAt("")}
                      >
                        设为永不过期
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </section>

          {error && <div className="login-error">{error}</div>}
          {savedNotice && <div className="toast-inline">{savedNotice}</div>}
          <div className="perm-summary-line">{summaryText}</div>
        </div>

        <div className="perm-footer">
          <button type="button" className="popover-btn ghost" onClick={onClose}>
            关闭
          </button>
          {canManage && (
            <button
              type="button"
              className="popover-btn primary"
              disabled={saving || !hasChanges}
              onClick={() => void handleSave()}
            >
              {saving ? "保存中..." : "保存设置"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
