import { useState } from "react";
import { CheckCircle2, Home, Lock, RefreshCw, Send } from "lucide-react";
import type { DocAccessDeniedInfo, PermissionRequestRole } from "@folio/shared";
import { submitPermissionRequest } from "../api";

export interface DeniedStateInfo {
  ref: string;
  message: string;
  denied?: DocAccessDeniedInfo | null;
}

interface AccessDeniedCardProps {
  deniedInfo: DeniedStateInfo | null;
  onUpdateDenied: (next: DeniedStateInfo) => void;
  onRecheck: (docId: string) => void;
  onGoHome: () => void;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
}

export function AccessDeniedCard(props: AccessDeniedCardProps) {
  const { deniedInfo, onUpdateDenied, onRecheck, onGoHome, onNotice, onError } = props;
  const [reqRole, setReqRole] = useState<PermissionRequestRole>("viewer");
  const [reqReason, setReqReason] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const denied = deniedInfo?.denied;

  return (
    <div className="denied-stage">
      <div className="denied-card">
        <Lock size={24} className="denied-icon" />
        <h2>
          {denied ? `无权访问 #${denied.docNumber}` : `无法访问 ${deniedInfo?.ref || "该页面"}`}
        </h2>
        <p>
          {denied
            ? `该文档由 ${denied.ownerDisplayName} 管理。你可以向文档所有者发送权限申请，审批通过后即可查看。`
            : deniedInfo?.message || "你当前没有权限查看该内容，请联系文档或空间所有者开启权限。"}
        </p>

        {denied ? (
          <div className="denied-req-form">
            {denied.myRequest ? (
              <div className="denied-req-status">
                <CheckCircle2 size={15} />
                <span>
                  已向 {denied.ownerDisplayName} 提交「
                  {denied.myRequest.requestedRole === "editor"
                    ? "可编辑"
                    : denied.myRequest.requestedRole === "commenter"
                      ? "可评论"
                      : "仅阅读"}
                  」权限申请，等待审批中
                </span>
              </div>
            ) : (
              <div className="denied-req-controls">
                <select
                  className="acl-role-select"
                  value={reqRole}
                  disabled={submitting}
                  onChange={(e) => setReqRole(e.target.value as PermissionRequestRole)}
                >
                  <option value="viewer">申请仅阅读</option>
                  <option value="commenter">申请可评论</option>
                  <option value="editor">申请可编辑</option>
                </select>
                <input
                  className="share-field-input"
                  value={reqReason}
                  disabled={submitting}
                  placeholder="说明申请理由（可选）"
                  onChange={(e) => setReqReason(e.target.value)}
                />
              </div>
            )}

            <div className="denied-actions">
              {denied.myRequest ? (
                <button
                  type="button"
                  className="popover-btn primary"
                  onClick={() => onRecheck(denied.docId)}
                >
                  <RefreshCw size={13} />
                  <span>重新检查权限</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="popover-btn primary"
                  disabled={submitting}
                  onClick={async () => {
                    setSubmitting(true);
                    try {
                      const res = await submitPermissionRequest(denied.docId, {
                        requestedRole: reqRole,
                        reason: reqReason.trim() || undefined
                      });
                      if (res.alreadyGranted) {
                        onNotice("你已拥有访问权限，正在打开文档...");
                        onRecheck(denied.docId);
                      } else {
                        onUpdateDenied({
                          ...deniedInfo!,
                          denied: {
                            ...denied,
                            myRequest: res.request ?? denied.myRequest
                          }
                        });
                        onNotice("权限申请已发送");
                      }
                    } catch (err) {
                      onError(err instanceof Error ? err.message : "提交权限申请失败");
                    } finally {
                      setSubmitting(false);
                    }
                  }}
                >
                  <Send size={13} />
                  <span>{submitting ? "发送中..." : "申请访问权限"}</span>
                </button>
              )}
              <button type="button" className="popover-btn ghost" onClick={onGoHome}>
                <Home size={13} />
                <span>回到我的主页</span>
              </button>
            </div>
          </div>
        ) : (
          <button type="button" className="popover-btn primary" onClick={onGoHome}>
            <Home size={14} />
            <span>回到我的空间主页</span>
          </button>
        )}
      </div>
    </div>
  );
}
