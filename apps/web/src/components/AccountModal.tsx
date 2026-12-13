import { useEffect, useState } from "react";
import { Check, Copy, LogOut, Plus, X } from "lucide-react";
import type { UserProfile } from "@folio/shared";
import {
  changeMyPassword,
  createUser,
  fetchInviteCode,
  resetUserPassword,
  updateInviteCode,
  updateUserProfile
} from "../api";
import { copyTextWithFallback } from "../utils/clipboard";

interface AccountModalProps {
  open: boolean;
  currentUser: UserProfile;
  users: UserProfile[];
  onClose: () => void;
  onPasswordChanged: (nextUser: UserProfile) => void;
  onUsersUpdated: () => Promise<void>;
  onLogout: () => Promise<void>;
}

export function AccountModal(props: AccountModalProps) {
  const {
    open,
    currentUser,
    users,
    onClose,
    onPasswordChanged,
    onUsersUpdated,
    onLogout
  } = props;
  const [oldPwd, setOldPwd] = useState("");
  const [newPwd, setNewPwd] = useState("");
  const [pwdMsg, setPwdMsg] = useState<string | null>(null);
  const [pwdErr, setPwdErr] = useState<string | null>(null);
  const [selfDisplayName, setSelfDisplayName] = useState(currentUser.displayName);
  const [profileMsg, setProfileMsg] = useState<string | null>(null);
  const [profileErr, setProfileErr] = useState<string | null>(null);
  const [newUsername, setNewUsername] = useState("");
  const [newDisplay, setNewDisplay] = useState("");
  const [newInitPwd, setNewInitPwd] = useState("");
  const [newRole, setNewRole] = useState<"member" | "admin">("member");
  const [memberMsg, setMemberMsg] = useState<string | null>(null);
  const [memberErr, setMemberErr] = useState<string | null>(null);
  const [inviteCode, setInviteCode] = useState("");
  const [inviteMsg, setInviteMsg] = useState<string | null>(null);
  const [inviteErr, setInviteErr] = useState<string | null>(null);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [activeTab, setActiveTab] = useState<"profile" | "members" | "invite">("profile");
  const [showAddMember, setShowAddMember] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSelfDisplayName(currentUser.displayName);
    setProfileMsg(null);
    setProfileErr(null);
    setActiveTab("profile");
    setShowAddMember(false);
  }, [open, currentUser.displayName]);

  useEffect(() => {
    if (!open || currentUser.role !== "admin") return;
    setInviteMsg(null);
    setInviteErr(null);
    fetchInviteCode()
      .then(setInviteCode)
      .catch(() => {});
  }, [open, currentUser.role]);

  if (!open) {
    return null;
  }

  const handleChangePwd = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwdMsg(null);
    setPwdErr(null);
    try {
      const res = await changeMyPassword({ oldPassword: oldPwd, newPassword: newPwd });
      onPasswordChanged(res.user);
      setOldPwd("");
      setNewPwd("");
      setPwdMsg("密码已更新");
    } catch (err) {
      setPwdErr(err instanceof Error ? err.message : "修改失败");
    }
  };

  const handleUpdateSelfName = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileMsg(null);
    setProfileErr(null);
    try {
      const updated = await updateUserProfile(currentUser.id, {
        displayName: selfDisplayName.trim()
      });
      onPasswordChanged({ ...currentUser, displayName: updated.displayName });
      await onUsersUpdated();
      setProfileMsg("显示名已更新");
    } catch (err) {
      setProfileErr(err instanceof Error ? err.message : "修改失败");
    }
  };

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    setMemberMsg(null);
    setMemberErr(null);
    try {
      await createUser({
        username: newUsername.trim(),
        displayName: newDisplay.trim() || newUsername.trim(),
        role: newRole,
        password: newInitPwd.trim() || undefined
      });
      setNewUsername("");
      setNewDisplay("");
      setNewInitPwd("");
      setShowAddMember(false);
      await onUsersUpdated();
      setMemberMsg("成员账号与个人目录空间已创建");
    } catch (err) {
      setMemberErr(err instanceof Error ? err.message : "创建失败");
    }
  };

  const isAdmin = currentUser.role === "admin";

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="perm-modal account-modal" onClick={(e) => e.stopPropagation()}>
        <div className="perm-header">
          <div className="modal-title-stack">
            <span className="perm-title">{isAdmin ? "账号与团队设置" : "账号设置"}</span>
            <span className="modal-subtitle">
              {currentUser.displayName} · @{currentUser.username}
            </span>
          </div>
          <button type="button" className="folio-icon-btn" onClick={onClose} aria-label="关闭">
            <X size={15} />
          </button>
        </div>

        {isAdmin && (
          <div className="account-tabs" role="tablist" aria-label="设置分类">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "profile"}
              className={`account-tab-btn ${activeTab === "profile" ? "active" : ""}`}
              onClick={() => setActiveTab("profile")}
            >
              个人与安全
              {currentUser.mustChangePassword && <span className="account-tab-dot" />}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "members"}
              className={`account-tab-btn ${activeTab === "members" ? "active" : ""}`}
              onClick={() => setActiveTab("members")}
            >
              成员管理
              <span className="account-tab-count">{users.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "invite"}
              className={`account-tab-btn ${activeTab === "invite" ? "active" : ""}`}
              onClick={() => setActiveTab("invite")}
            >
              团队邀请码
              {inviteCode === "FOLIO-TEAM" && <span className="account-tab-dot" />}
            </button>
          </div>
        )}

        <div className="perm-body">
          {activeTab === "profile" && (
            <>
              {currentUser.mustChangePassword && (
                <div className="account-notice-bar">
                  当前正在使用初始默认密码，建议尽快完成修改以保障账号安全。
                </div>
              )}

              <section className="perm-section">
                <div className="perm-section-title">显示名称</div>
                <form className="invite-code-row" onSubmit={(e) => void handleUpdateSelfName(e)}>
                  <input
                    className="share-field-input"
                    value={selfDisplayName}
                    placeholder="输入显示名称"
                    onChange={(e) => setSelfDisplayName(e.target.value)}
                  />
                  <button type="submit" className="popover-btn ghost">
                    保存
                  </button>
                </form>
                {profileMsg && <div className="toast-inline">{profileMsg}</div>}
                {profileErr && <div className="login-error">{profileErr}</div>}
              </section>

              <div className="account-divider" />

              <section className="perm-section">
                <div className="perm-section-title">修改登录密码</div>
                <form className="pwd-form" onSubmit={(e) => void handleChangePwd(e)}>
                  <input
                    type="password"
                    className="share-field-input"
                    value={oldPwd}
                    placeholder="当前密码（初始为 1）"
                    onChange={(e) => setOldPwd(e.target.value)}
                  />
                  <input
                    type="password"
                    className="share-field-input"
                    value={newPwd}
                    placeholder="新密码（至少 6 位）"
                    onChange={(e) => setNewPwd(e.target.value)}
                  />
                  <button type="submit" className="popover-btn primary">
                    更新密码
                  </button>
                </form>
                {pwdMsg && <div className="toast-inline">{pwdMsg}</div>}
                {pwdErr && <div className="login-error">{pwdErr}</div>}
              </section>
            </>
          )}

          {isAdmin && activeTab === "invite" && (
            <>
              {inviteCode === "FOLIO-TEAM" && (
                <div className="account-notice-bar">
                  当前为默认邀请码，正式开放给团队前建议修改为专属口令。
                </div>
              )}
              <section className="perm-section">
                <div className="perm-section-title">团队自助注册邀请码</div>
                <form
                  className="invite-code-row"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setInviteMsg(null);
                    setInviteErr(null);
                    try {
                      const next = await updateInviteCode(inviteCode);
                      setInviteCode(next);
                      setInviteMsg("团队邀请码已更新");
                    } catch (err) {
                      setInviteErr(err instanceof Error ? err.message : "更新失败");
                    }
                  }}
                >
                  <input
                    className="share-field-input"
                    value={inviteCode}
                    placeholder="团队邀请码（4-64位）"
                    onChange={(e) => setInviteCode(e.target.value)}
                  />
                  <button
                    type="button"
                    className="popover-btn ghost"
                    onClick={() => {
                      if (!inviteCode) return;
                    void copyTextWithFallback(inviteCode).then((ok) => {
                      if (ok) {
                        setCopiedInvite(true);
                        window.setTimeout(() => setCopiedInvite(false), 1500);
                      }
                      });
                    }}
                  >
                    {copiedInvite ? <Check size={12} /> : <Copy size={12} />}
                    <span>{copiedInvite ? "已复制" : "复制"}</span>
                  </button>
                  <button type="submit" className="popover-btn primary">
                    保存邀请码
                  </button>
                </form>
                <div className="share-tip">
                  同事可在登录页切换到「邀请码注册」，凭此邀请码自助创建成员账号与个人空间。
                </div>
                {inviteMsg && <div className="toast-inline">{inviteMsg}</div>}
                {inviteErr && <div className="login-error">{inviteErr}</div>}
              </section>
            </>
          )}

          {isAdmin && activeTab === "members" && (
            <section className="perm-section">
              <div className="perm-section-title-row">
                <span className="perm-section-title">团队成员（{users.length}）</span>
                <button
                  type="button"
                  className="popover-btn ghost"
                  onClick={() => {
                    setShowAddMember((prev) => !prev);
                    setMemberErr(null);
                  }}
                >
                  <Plus size={13} />
                  <span>{showAddMember ? "收起" : "添加成员"}</span>
                </button>
              </div>

              {showAddMember && (
                <form className="member-create-panel" onSubmit={(e) => void handleAddMember(e)}>
                  <div className="member-create-grid">
                    <input
                      className="share-field-input"
                      value={newUsername}
                      placeholder="账号 ID（如 zhangsan）"
                      onChange={(e) => setNewUsername(e.target.value)}
                    />
                    <input
                      className="share-field-input"
                      value={newDisplay}
                      placeholder="姓名（如 张三）"
                      onChange={(e) => setNewDisplay(e.target.value)}
                    />
                    <input
                      type="password"
                      className="share-field-input"
                      value={newInitPwd}
                      placeholder="初始密码（留空默认 1）"
                      onChange={(e) => setNewInitPwd(e.target.value)}
                    />
                    <select
                      className="acl-role-select"
                      value={newRole}
                      onChange={(e) => setNewRole(e.target.value as "member" | "admin")}
                    >
                      <option value="member">普通成员</option>
                      <option value="admin">管理员</option>
                    </select>
                  </div>
                  <div className="member-create-actions">
                    <button
                      type="button"
                      className="popover-btn ghost"
                      onClick={() => setShowAddMember(false)}
                    >
                      取消
                    </button>
                    <button type="submit" className="popover-btn primary">
                      创建成员
                    </button>
                  </div>
                </form>
              )}

              {memberMsg && <div className="toast-inline">{memberMsg}</div>}
              {memberErr && <div className="login-error">{memberErr}</div>}

              <div className="member-table-list">
                {users.map((member) => (
                  <div key={member.id} className="member-table-row">
                    <div className="member-identity">
                      <span
                        className="member-avatar-dot"
                        style={{ backgroundColor: member.color || "#5b7bb2" }}
                      >
                        {member.displayName.slice(0, 1)}
                      </span>
                      <div className="member-identity-text">
                        <span className="member-identity-name">
                          {member.displayName}
                          {member.disabled && <span className="disabled-pill">已停用</span>}
                        </span>
                        <span className="member-identity-sub">
                          @{member.username} ·{" "}
                          {member.spaceType === "public"
                            ? "公共空间"
                            : member.role === "admin"
                              ? "管理员"
                              : "成员"}
                        </span>
                      </div>
                    </div>
                    {member.spaceType !== "public" && (
                      <div className="member-row-actions">
                        <select
                          className="acl-role-select member-role-select"
                          value={member.role}
                          disabled={member.id === currentUser.id}
                          onChange={async (e) => {
                            setMemberMsg(null);
                            setMemberErr(null);
                            try {
                              await updateUserProfile(member.id, {
                                role: e.target.value as "admin" | "member"
                              });
                              await onUsersUpdated();
                              setMemberMsg(`已更新 ${member.displayName} 的角色`);
                            } catch (err) {
                              setMemberErr(err instanceof Error ? err.message : "角色修改失败");
                            }
                          }}
                        >
                          <option value="member">成员</option>
                          <option value="admin">管理员</option>
                        </select>
                        <button
                          type="button"
                          className="modal-link-btn"
                          disabled={member.id === currentUser.id}
                          onClick={async () => {
                            setMemberMsg(null);
                            setMemberErr(null);
                            try {
                              await updateUserProfile(member.id, { disabled: !member.disabled });
                              await onUsersUpdated();
                              setMemberMsg(
                                member.disabled
                                  ? `已恢复启用 ${member.displayName}`
                                  : `已停用 ${member.displayName}（会话已吊销）`
                              );
                            } catch (err) {
                              setMemberErr(err instanceof Error ? err.message : "操作失败");
                            }
                          }}
                        >
                          {member.disabled ? "启用" : "停用"}
                        </button>
                        <button
                          type="button"
                          className="modal-link-btn"
                          onClick={async () => {
                            await resetUserPassword(member.id);
                            setMemberMsg(`已重置 ${member.displayName} 密码为默认密码`);
                          }}
                        >
                          重置密码
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>

        <div className="perm-footer">
          <button
            type="button"
            className="modal-link-btn is-danger"
            onClick={() => void onLogout()}
          >
            <LogOut size={13} />
            <span>退出登录</span>
          </button>
          <button type="button" className="popover-btn ghost" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
