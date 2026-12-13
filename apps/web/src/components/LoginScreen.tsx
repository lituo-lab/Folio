import { useState } from "react";
import { Eye, EyeOff, KeyRound, Lock, Ticket, User, UserPlus } from "lucide-react";
import type { UserProfile } from "@folio/shared";
import { loginWithPassword, registerWithInvite } from "../api";

interface LoginScreenProps {
  onLoggedIn: (user: UserProfile) => void;
}

export function LoginScreen(props: LoginScreenProps) {
  const { onLoggedIn } = props;
  const [tab, setTab] = useState<"login" | "register">("login");
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isDevHost =
    typeof window !== "undefined" &&
    (window.location.hostname === "127.0.0.1" || window.location.hostname === "localhost");

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (tab === "login") {
      if (!username.trim() || !password) {
        setError("请输入账号和密码");
        return;
      }
      setSubmitting(true);
      setError(null);
      try {
        const result = await loginWithPassword({ username: username.trim(), password });
        onLoggedIn(result.user);
      } catch (err) {
        setError(err instanceof Error ? err.message : "登录失败");
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (!username.trim() || !password || !inviteCode.trim()) {
      setError("请填写账号、密码和团队邀请码");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const result = await registerWithInvite({
        username: username.trim(),
        displayName: displayName.trim() || username.trim(),
        password,
        inviteCode: inviteCode.trim()
      });
      onLoggedIn(result.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : "注册失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="login-screen">
      <form className="login-card" onSubmit={(e) => void handleSubmit(e)}>
        <div className="login-brand">
          <div className="login-logo">F</div>
          <div>
            <div className="login-title">{tab === "login" ? "登录 Folio" : "注册 Folio 账号"}</div>
            <div className="login-subtitle">清晰记录，有序协作</div>
          </div>
        </div>

        <div className="login-tabs" role="tablist">
          <button
            type="button"
            className={`login-tab-btn ${tab === "login" ? "active" : ""}`}
            onClick={() => {
              setTab("login");
              setError(null);
            }}
          >
            账号登录
          </button>
          <button
            type="button"
            className={`login-tab-btn ${tab === "register" ? "active" : ""}`}
            onClick={() => {
              setTab("register");
              setUsername("");
              setPassword("");
              setError(null);
            }}
          >
            邀请码注册
          </button>
        </div>

        <div className="login-field">
          <label className="login-label" htmlFor="folio-login-user">
            账号 ID（英文/数字）
          </label>
          <div className="login-input-wrap">
            <User size={14} className="login-input-icon" />
            <input
              id="folio-login-user"
              className="login-input"
              value={username}
              autoFocus
              placeholder={tab === "login" ? "如 admin" : "如 zhangsan"}
              onChange={(e) => setUsername(e.target.value)}
            />
          </div>
        </div>

        {tab === "register" && (
          <div className="login-field">
            <label className="login-label" htmlFor="folio-register-name">
              显示姓名
            </label>
            <div className="login-input-wrap">
              <UserPlus size={14} className="login-input-icon" />
              <input
                id="folio-register-name"
                className="login-input"
                value={displayName}
                placeholder="如 张三"
                onChange={(e) => setDisplayName(e.target.value)}
              />
            </div>
          </div>
        )}

        <div className="login-field">
          <label className="login-label" htmlFor="folio-login-pwd">
            {tab === "login" ? "密码" : "设置密码（至少 6 位）"}
          </label>
          <div className="login-input-wrap">
            <Lock size={14} className="login-input-icon" />
            <input
              id="folio-login-pwd"
              type={showPassword ? "text" : "password"}
              className="login-input has-trailing-btn"
              value={password}
              placeholder={tab === "login" ? "输入登录密码" : "输入至少 6 位密码"}
              onChange={(e) => setPassword(e.target.value)}
            />
            <button
              type="button"
              className="login-pwd-toggle"
              aria-label={showPassword ? "隐藏密码" : "显示密码"}
              onClick={() => setShowPassword((prev) => !prev)}
            >
              {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
            </button>
          </div>
        </div>

        {tab === "register" && (
          <div className="login-field">
            <label className="login-label" htmlFor="folio-register-invite">
              团队邀请码
            </label>
            <div className="login-input-wrap">
              <Ticket size={14} className="login-input-icon" />
              <input
                id="folio-register-invite"
                className="login-input"
                value={inviteCode}
                placeholder="向管理员获取团队邀请码"
                onChange={(e) => setInviteCode(e.target.value)}
              />
            </div>
          </div>
        )}

        {error && <div className="login-error">{error}</div>}

        <button type="submit" className="login-submit-btn" disabled={submitting}>
          {tab === "login" ? <KeyRound size={14} /> : <UserPlus size={14} />}
          <span>
            {submitting
              ? tab === "login"
                ? "登录中..."
                : "注册中..."
              : tab === "login"
                ? "登录进入工作台"
                : "注册并进入工作台"}
          </span>
        </button>

        {(tab === "register" || isDevHost) && (
          <div className="login-hint">
            {tab === "login" ? (
              <>
                本地首次初始化账号 <code>admin</code>，默认密码 <code>1</code>（登录后建议立即修改）。
              </>
            ) : (
              <>自助注册为普通成员，新建文档默认私密，可访问「公共知识库」协作内容。</>
            )}
          </div>
        )}
      </form>
    </div>
  );
}
