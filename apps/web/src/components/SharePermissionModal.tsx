import { useEffect, useMemo, useState } from "react";
import {
  Bell,
  Check,
  Copy,
  Eye,
  Globe,
  KeyRound,
  Link2,
  Lock,
  Search,
  Trash2,
  UserPlus,
  Users,
  X
} from "lucide-react";
import type {
  DocumentAclEntry,
  DocumentMeta,
  DocumentVisibility,
  PermissionRequestItem,
  PermissionRequestRole,
  UserProfile
} from "@folio/shared";
import {
  fetchDocPermissionRequests,
  resolvePermissionRequest,
  updateDocPermissions
} from "../api";
import { copyTextWithFallback } from "../utils/clipboard";

interface SharePermissionModalProps {
  open: boolean;
  meta: DocumentMeta;
  users: UserProfile[];
  canManage: boolean;
  childDocCount?: number;
  onClose: () => void;
  onUpdated: (nextMeta: DocumentMeta, updatedChildrenCount?: number) => void;
  onApprovalsChanged?: () => void;
}

const ROLE_LABELS: Record<DocumentAclEntry["role"], string> = {
  viewer: "仅阅读",
  commenter: "可评论",
  editor: "可编辑",
  admin: "可管理"
};

const VISIBILITY_OPTIONS: Array<{
  value: DocumentVisibility;
  label: string;
  desc: string;
}> = [
  {
    value: "private",
    label: "仅以上协作者",
    desc: "仅文档所有者、管理员与下方指定成员可访问"
  },
  {
    value: "workspace-read",
    label: "团队内全员只读",
    desc: "所有已登录团队成员均可阅读，不可编辑（需登录）"
  },
  {
    value: "workspace",
    label: "团队内全员可编辑",
    desc: "所有已登录团队成员均可阅读与协同编辑"
  },
  {
    value: "public",
    label: "公开可读",
    desc: "全员可阅读（含未登录只读），编辑需单独授权"
  }
];

function formatFutureDate(days: number): string {
  const d = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

export function SharePermissionModal(props: SharePermissionModalProps) {
  const {
    open,
    meta,
    users,
    canManage,
    childDocCount = 0,
    onClose,
    onUpdated,
    onApprovalsChanged
  } = props;

  const [activeTab, setActiveTab] = useState<"team" | "external" | "requests">("team");
  const [visibility, setVisibility] = useState<DocumentVisibility>(meta.visibility);
  const [acl, setAcl] = useState<DocumentAclEntry[]>(meta.acl ?? []);
  const [memberQuery, setMemberQuery] = useState("");
  const [memberDropdownOpen, setMemberDropdownOpen] = useState(false);
  const [selectedUserId, setSelectedUserId] = useState("");
  const [newRole, setNewRole] = useState<DocumentAclEntry["role"]>("editor");

  const [shareEnabled, setShareEnabled] = useState(Boolean(meta.share?.enabled));
  const [allowComment, setAllowComment] = useState(Boolean(meta.share?.allowComment));
  const [expiresAt, setExpiresAt] = useState(
    meta.share?.expiresAt ? meta.share.expiresAt.slice(0, 10) : ""
  );
  const [sharePassword, setSharePassword] = useState("");
  const [generatedPinHint, setGeneratedPinHint] = useState<string | null>(null);

  const [docRequests, setDocRequests] = useState<PermissionRequestItem[]>([]);
  const [reqRoleMap, setReqRoleMap] = useState<Record<string, PermissionRequestRole>>({});

  const [saving, setSaving] = useState(false);
  const [copiedInternal, setCopiedInternal] = useState(false);
  const [copiedExternal, setCopiedExternal] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setActiveTab("team");
    setMemberQuery("");
    setSelectedUserId("");
    setMemberDropdownOpen(false);
    setSharePassword("");
    setGeneratedPinHint(null);
    setStatusMessage(null);
    setError(null);
    if (canManage) {
      void fetchDocPermissionRequests(meta.id)
        .then(setDocRequests)
        .catch(() => setDocRequests([]));
    } else {
      setDocRequests([]);
    }
  }, [open, meta.id, canManage]);

  useEffect(() => {
    if (!open) return;
    setVisibility(meta.visibility);
    setAcl(meta.acl ?? []);
    setShareEnabled(Boolean(meta.share?.enabled));
    setAllowComment(Boolean(meta.share?.allowComment));
    setExpiresAt(meta.share?.expiresAt ? meta.share.expiresAt.slice(0, 10) : "");
  }, [open, meta]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const availableUsers = useMemo(
    () =>
      users.filter(
        (u) =>
          u.spaceType !== "public" &&
          !u.disabled &&
          u.id !== meta.ownerId &&
          u.id !== meta.spaceOwnerId &&
          !acl.some((entry) => entry.principalId === u.id)
      ),
    [users, meta.ownerId, meta.spaceOwnerId, acl]
  );

  const filteredCandidates = useMemo(() => {
    const q = memberQuery.trim().toLowerCase();
    if (!q) return availableUsers;
    return availableUsers.filter(
      (u) =>
        u.displayName.toLowerCase().includes(q) ||
        u.username.toLowerCase().includes(q)
    );
  }, [availableUsers, memberQuery]);

  if (!open) {
    return null;
  }

  const ownerUser = users.find((u) => u.id === meta.ownerId);
  const ownerLabel = ownerUser ? ownerUser.displayName : meta.ownerId;
  const internalUrl = `${window.location.origin}/page/${meta.docNumber}`;
  const shareUrl = meta.share?.token
    ? `${window.location.origin}/share/${meta.share.token}`
    : "";

  const persistTeamChanges = async (
    nextVisibility: DocumentVisibility,
    nextAcl: DocumentAclEntry[],
    options?: { applyToChildren?: boolean; feedback?: string }
  ) => {
    setSaving(true);
    setError(null);
    setStatusMessage(null);
    try {
      const res = await updateDocPermissions(meta.id, {
        visibility: nextVisibility,
        acl: nextAcl,
        applyToChildren: options?.applyToChildren
      });
      onUpdated(res.meta, res.updatedChildrenCount);
      setStatusMessage(
        options?.applyToChildren
          ? `已同步应用到 ${res.updatedChildrenCount ?? 0} 篇子文档`
          : options?.feedback || "已自动保存"
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
      setVisibility(meta.visibility);
      setAcl(meta.acl ?? []);
    } finally {
      setSaving(false);
    }
  };

  const persistExternalChanges = async (patch: {
    enabled?: boolean;
    allowComment?: boolean;
    expiresAt?: string;
    password?: string | null;
  }, feedback?: string) => {
    setSaving(true);
    setError(null);
    setStatusMessage(null);
    try {
      const nextEnabled = patch.enabled !== undefined ? patch.enabled : shareEnabled;
      const nextAllowComment =
        patch.allowComment !== undefined ? patch.allowComment : allowComment;
      const nextExpiresRaw =
        patch.expiresAt !== undefined ? patch.expiresAt : expiresAt;
      const res = await updateDocPermissions(meta.id, {
        share: {
          enabled: nextEnabled,
          allowComment: nextAllowComment,
          expiresAt: nextExpiresRaw ? new Date(`${nextExpiresRaw}T23:59:59.000Z`).toISOString() : "",
          ...(patch.password !== undefined ? { password: patch.password } : {})
        }
      });
      onUpdated(res.meta);
      setStatusMessage(feedback || "外部分享设置已更新");
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const handleAddMember = async (targetUser?: UserProfile) => {
    const chosen =
      targetUser ??
      availableUsers.find((u) => u.id === selectedUserId) ??
      (filteredCandidates.length === 1 ? filteredCandidates[0] : undefined);
    if (!chosen) return;
    const nextAcl = [...acl, { principalId: chosen.id, role: newRole }];
    setAcl(nextAcl);
    setMemberQuery("");
    setSelectedUserId("");
    setMemberDropdownOpen(false);
    await persistTeamChanges(visibility, nextAcl, {
      feedback: `已添加 ${chosen.displayName}`
    });
  };

  const currentVisInfo =
    VISIBILITY_OPTIONS.find((item) => item.value === visibility) ?? VISIBILITY_OPTIONS[0];
  const VisIcon =
    visibility === "private"
      ? Lock
      : visibility === "workspace-read"
        ? Eye
        : visibility === "workspace"
          ? Users
          : Globe;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="perm-modal perm-modal-v2" onClick={(e) => e.stopPropagation()}>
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

        <div className="perm-tabs-bar" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "team"}
            className={`perm-tab-btn ${activeTab === "team" ? "active" : ""}`}
            onClick={() => setActiveTab("team")}
          >
            <Users size={13} />
            <span>团队协作</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "external"}
            className={`perm-tab-btn ${activeTab === "external" ? "active" : ""}`}
            onClick={() => setActiveTab("external")}
          >
            <Globe size={13} />
            <span>外部分享</span>
            {shareEnabled && <span className="perm-tab-dot" title="已开启外链" />}
          </button>
          {docRequests.length > 0 && (
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "requests"}
              className={`perm-tab-btn ${activeTab === "requests" ? "active" : ""}`}
              onClick={() => setActiveTab("requests")}
            >
              <Bell size={13} />
              <span>权限申请</span>
              <span className="perm-tab-count">{docRequests.length}</span>
            </button>
          )}
        </div>

        <div className="perm-body">
          {activeTab === "team" && (
            <>
              <section className="perm-section">
                <div className="perm-vis-row">
                  <div className="perm-vis-left">
                    <span className="perm-vis-icon">
                      <VisIcon size={15} />
                    </span>
                    <div>
                      <div className="perm-vis-label">团队内访问权限</div>
                      <div className="perm-vis-desc">{currentVisInfo.desc}</div>
                    </div>
                  </div>
                  <select
                    className="perm-vis-select"
                    disabled={!canManage || saving}
                    value={visibility}
                    onChange={(e) => {
                      const nextVis = e.target.value as DocumentVisibility;
                      setVisibility(nextVis);
                      void persistTeamChanges(nextVis, acl);
                    }}
                  >
                    {VISIBILITY_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                {canManage && childDocCount > 0 && (
                  <div className="perm-cascade-bar">
                    <span>当前文档下共有 {childDocCount} 篇子文档</span>
                    <button
                      type="button"
                      className="popover-btn ghost"
                      disabled={saving}
                      onClick={() =>
                        void persistTeamChanges(visibility, acl, { applyToChildren: true })
                      }
                    >
                      同步应用到全部子文档
                    </button>
                  </div>
                )}
              </section>

              <section className="perm-section">
                <div className="perm-section-title">协作成员（修改后即刻生效）</div>
                {canManage && availableUsers.length > 0 && (
                  <div className="acl-search-add-row">
                    <div className="acl-search-wrap">
                      <Search size={13} className="acl-search-icon" />
                      <input
                        className="acl-search-input"
                        value={memberQuery}
                        placeholder="搜索姓名或 @用户名 添加协作者..."
                        onFocus={() => setMemberDropdownOpen(true)}
                        onChange={(e) => {
                          setMemberQuery(e.target.value);
                          setSelectedUserId("");
                          setMemberDropdownOpen(true);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && filteredCandidates.length > 0) {
                            e.preventDefault();
                            void handleAddMember(filteredCandidates[0]);
                          } else if (e.key === "Escape") {
                            setMemberDropdownOpen(false);
                          }
                        }}
                      />
                      {memberDropdownOpen && filteredCandidates.length > 0 && (
                        <div className="acl-candidate-menu">
                          {filteredCandidates.slice(0, 8).map((u) => (
                            <button
                              key={u.id}
                              type="button"
                              className="acl-candidate-item"
                              onMouseDown={(e) => {
                                e.preventDefault();
                                void handleAddMember(u);
                              }}
                            >
                              <span
                                className="acl-avatar-dot"
                                style={{ backgroundColor: u.color || "#467cf3" }}
                              >
                                {u.displayName.slice(0, 1)}
                              </span>
                              <span className="acl-candidate-name">{u.displayName}</span>
                              <span className="acl-candidate-username">@{u.username}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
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
                      disabled={saving || filteredCandidates.length === 0}
                      onClick={() => void handleAddMember()}
                    >
                      <UserPlus size={13} />
                      <span>添加</span>
                    </button>
                  </div>
                )}

                <div className="acl-list">
                  <div className="acl-row muted">
                    <div className="acl-user-info">
                      <span
                        className="acl-avatar-dot"
                        style={{ backgroundColor: ownerUser?.color || "#467cf3" }}
                      >
                        {ownerLabel.slice(0, 1)}
                      </span>
                      <span>{ownerLabel}（所有者）</span>
                    </div>
                    <span className="acl-owner-badge">全部权限</span>
                  </div>
                  {acl.map((entry) => {
                    const u = users.find((x) => x.id === entry.principalId);
                    const display = u ? u.displayName : entry.principalId;
                    return (
                      <div key={entry.principalId} className="acl-row">
                        <div className="acl-user-info">
                          <span
                            className="acl-avatar-dot"
                            style={{ backgroundColor: u?.color || "#64748b" }}
                          >
                            {display.slice(0, 1)}
                          </span>
                          <span>{display}</span>
                          {u && <span className="acl-candidate-username">@{u.username}</span>}
                        </div>
                        <div className="acl-row-controls">
                          <select
                            disabled={!canManage || saving}
                            className="acl-role-select compact"
                            value={entry.role}
                            onChange={(e) => {
                              const nextRole = e.target.value as DocumentAclEntry["role"];
                              const nextAcl = acl.map((item) =>
                                item.principalId === entry.principalId
                                  ? { ...item, role: nextRole }
                                  : item
                              );
                              setAcl(nextAcl);
                              void persistTeamChanges(visibility, nextAcl);
                            }}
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
                              disabled={saving}
                              onClick={() => {
                                const nextAcl = acl.filter(
                                  (item) => item.principalId !== entry.principalId
                                );
                                setAcl(nextAcl);
                                void persistTeamChanges(visibility, nextAcl, {
                                  feedback: `已移除 ${display}`
                                });
                              }}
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
            </>
          )}

          {activeTab === "external" && (
            <section className="perm-section">
              <div className="perm-section-title-row">
                <div>
                  <div className="perm-vis-label">免登录外部只读链接</div>
                  <div className="perm-vis-desc">获得链接的外部访客无需登录即可只读查看当前文档</div>
                </div>
                <label className="folio-switch-label">
                  <input
                    type="checkbox"
                    className="folio-switch-input"
                    disabled={!canManage || saving}
                    checked={shareEnabled}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setShareEnabled(next);
                      void persistExternalChanges(
                        { enabled: next },
                        next ? "已开启外部只读链接" : "已关闭外部分享链接"
                      );
                    }}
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
                      <button
                        type="button"
                        className="popover-btn primary"
                        onClick={() => {
                          void copyTextWithFallback(shareUrl).then((ok) => {
                            if (ok) {
                              setCopiedExternal(true);
                              window.setTimeout(() => setCopiedExternal(false), 1600);
                            }
                          });
                        }}
                      >
                        {copiedExternal ? <Check size={12} /> : <Copy size={12} />}
                        <span>{copiedExternal ? "已复制" : "复制外链"}</span>
                      </button>
                    </div>
                  ) : (
                    <div className="share-tip">正在生成分享链接...</div>
                  )}

                  <div className="share-options-grid">
                    <label className="share-checkbox-row">
                      <input
                        type="checkbox"
                        disabled={!canManage || saving}
                        checked={allowComment}
                        onChange={(e) => {
                          const next = e.target.checked;
                          setAllowComment(next);
                          void persistExternalChanges({ allowComment: next });
                        }}
                      />
                      <span>允许访客发表评论</span>
                    </label>

                    <div className="share-field-row">
                      <span>访问密码</span>
                      <input
                        type="text"
                        disabled={!canManage || saving}
                        className="share-field-input"
                        value={sharePassword}
                        placeholder={
                          meta.share?.hasPassword
                            ? "已设密码（输入新密码可替换）"
                            : "留空表示免密访问"
                        }
                        onChange={(e) => setSharePassword(e.target.value)}
                      />
                      {canManage && (
                        <>
                          <button
                            type="button"
                            className="popover-btn ghost"
                            disabled={saving}
                            title="随机生成 4 位数字/字母提取码并保存"
                            onClick={() => {
                              const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
                              let code = "";
                              for (let i = 0; i < 4; i += 1) {
                                code += chars[Math.floor(Math.random() * chars.length)];
                              }
                              setSharePassword(code);
                              setGeneratedPinHint(code);
                              void persistExternalChanges(
                                { password: code },
                                `已设置提取码：${code}`
                              );
                            }}
                          >
                            <KeyRound size={12} />
                            <span>随机密码</span>
                          </button>
                          {sharePassword.trim() && (
                            <button
                              type="button"
                              className="popover-btn primary"
                              disabled={saving}
                              onClick={() => {
                                const val = sharePassword.trim();
                                setGeneratedPinHint(val);
                                void persistExternalChanges(
                                  { password: val },
                                  "访问密码已保存"
                                );
                                setSharePassword("");
                              }}
                            >
                              保存密码
                            </button>
                          )}
                          {meta.share?.hasPassword && (
                            <button
                              type="button"
                              className="popover-btn ghost"
                              disabled={saving}
                              onClick={() => {
                                setSharePassword("");
                                setGeneratedPinHint(null);
                                void persistExternalChanges(
                                  { password: null },
                                  "已取消访问密码"
                                );
                              }}
                            >
                              取消密码
                            </button>
                          )}
                        </>
                      )}
                    </div>
                    {generatedPinHint && (
                      <div className="share-tip">
                        当前提取码：<strong>{generatedPinHint}</strong>（建议随外链一并发送给访客）
                      </div>
                    )}

                    <div className="share-field-row">
                      <span>有效期限</span>
                      <div className="share-expiry-presets">
                        <button
                          type="button"
                          className={`share-preset-btn ${!expiresAt ? "active" : ""}`}
                          disabled={!canManage || saving}
                          onClick={() => {
                            setExpiresAt("");
                            void persistExternalChanges({ expiresAt: "" }, "已设为永久有效");
                          }}
                        >
                          永久
                        </button>
                        <button
                          type="button"
                          className="share-preset-btn"
                          disabled={!canManage || saving}
                          onClick={() => {
                            const next = formatFutureDate(7);
                            setExpiresAt(next);
                            void persistExternalChanges({ expiresAt: next }, "已设为 7 天有效");
                          }}
                        >
                          7 天
                        </button>
                        <button
                          type="button"
                          className="share-preset-btn"
                          disabled={!canManage || saving}
                          onClick={() => {
                            const next = formatFutureDate(30);
                            setExpiresAt(next);
                            void persistExternalChanges({ expiresAt: next }, "已设为 30 天有效");
                          }}
                        >
                          30 天
                        </button>
                        <input
                          type="date"
                          disabled={!canManage || saving}
                          className="share-field-input compact-date"
                          value={expiresAt}
                          onChange={(e) => {
                            const next = e.target.value;
                            setExpiresAt(next);
                            void persistExternalChanges({ expiresAt: next });
                          }}
                        />
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </section>
          )}

          {activeTab === "requests" && (
            <section className="perm-section">
              <div className="perm-section-title">待审批的访问申请 ({docRequests.length})</div>
              <div className="acl-list">
                {docRequests.map((req) => {
                  const chosenRole = reqRoleMap[req.id] ?? req.requestedRole;
                  return (
                    <div key={req.id} className="approval-item modal-variant">
                      <div className="approval-item-top">
                        <span
                          className="approval-avatar"
                          style={{ backgroundColor: req.requesterColor || "#467cf3" }}
                        >
                          {req.requesterName.slice(0, 1)}
                        </span>
                        <div className="approval-meta">
                          <div className="approval-title-line">
                            <strong>{req.requesterName}</strong> 申请「{ROLE_LABELS[req.requestedRole]}」权限
                          </div>
                          {req.reason && <div className="approval-reason">「{req.reason}」</div>}
                        </div>
                      </div>
                      <div className="approval-actions">
                        <select
                          className="approval-role-select"
                          value={chosenRole}
                          disabled={saving}
                          onChange={(e) =>
                            setReqRoleMap((prev) => ({
                              ...prev,
                              [req.id]: e.target.value as PermissionRequestRole
                            }))
                          }
                        >
                          <option value="viewer">仅阅读</option>
                          <option value="commenter">可评论</option>
                          <option value="editor">可编辑</option>
                        </select>
                        <button
                          type="button"
                          className="popover-btn ghost"
                          disabled={saving}
                          onClick={async () => {
                            setSaving(true);
                            try {
                              await resolvePermissionRequest(req.id, { action: "reject" });
                              setDocRequests((prev) => prev.filter((item) => item.id !== req.id));
                              onApprovalsChanged?.();
                              setStatusMessage(`已拒绝 ${req.requesterName} 的申请`);
                            } finally {
                              setSaving(false);
                            }
                          }}
                        >
                          拒绝
                        </button>
                        <button
                          type="button"
                          className="popover-btn primary"
                          disabled={saving}
                          onClick={async () => {
                            setSaving(true);
                            try {
                              const res = await resolvePermissionRequest(req.id, {
                                action: "approve",
                                role: chosenRole
                              });
                              setDocRequests((prev) => prev.filter((item) => item.id !== req.id));
                              if (res.meta) {
                                setAcl(res.meta.acl ?? []);
                                onUpdated(res.meta);
                              }
                              onApprovalsChanged?.();
                              setStatusMessage(`已同意 ${req.requesterName} 的申请`);
                            } finally {
                              setSaving(false);
                            }
                          }}
                        >
                          <Check size={12} />
                          <span>同意</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {error && <div className="login-error">{error}</div>}
        </div>

        <div className="perm-footer">
          <div className="perm-footer-status">
            {saving ? (
              <span>正在保存...</span>
            ) : statusMessage ? (
              <span className="perm-status-ok">{statusMessage}</span>
            ) : (
              <span>{currentVisInfo.label} · {acl.length} 位协作者</span>
            )}
          </div>
          <div className="perm-footer-actions">
            <button type="button" className="popover-btn ghost" onClick={onClose}>
              关闭
            </button>
            <button
              type="button"
              className="popover-btn primary"
              onClick={() => {
                void copyTextWithFallback(internalUrl).then((ok) => {
                  if (ok) {
                    setCopiedInternal(true);
                    window.setTimeout(() => setCopiedInternal(false), 1600);
                  }
                });
              }}
            >
              {copiedInternal ? <Check size={13} /> : <Link2 size={13} />}
              <span>{copiedInternal ? "已复制内部链接" : `复制内部链接 (/page/${meta.docNumber})`}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
