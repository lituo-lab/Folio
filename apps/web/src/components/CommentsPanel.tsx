import { useState } from "react";
import {
  CheckCircle2,
  Crosshair,
  HelpCircle,
  MessageSquare,
  RotateCcw,
  Send,
  Trash2
} from "lucide-react";
import type { CommentThread } from "@folio/shared";
import type { CommentAnchorStatus } from "../editor/commentHighlights";

export interface PendingCommentDraft {
  quote: string;
  from?: number;
  to?: number;
  prefix?: string;
  suffix?: string;
  kind: "comment" | "question";
}

interface CommentsPanelProps {
  threads: CommentThread[];
  pendingDraft: PendingCommentDraft | null;
  activeThreadId?: string | null;
  anchorStatuses?: Record<string, CommentAnchorStatus>;
  mode?: "edit" | "read";
  canComment?: boolean;
  canDeleteThread?: boolean;
  onSelectThread?: (threadId: string) => void;
  onClearDraft: () => void;
  onCreateThread: (payload: {
    quote: string;
    body: string;
    kind: "comment" | "question";
    from?: number;
    to?: number;
    prefix?: string;
    suffix?: string;
  }) => Promise<void>;
  onReplyThread: (threadId: string, body: string) => Promise<void>;
  onToggleStatus: (threadId: string, nextStatus: "open" | "resolved") => Promise<void>;
  onAcceptAnswer: (threadId: string, messageId: string) => Promise<void>;
  onDeleteThread: (threadId: string) => Promise<void>;
}

export function CommentsPanel(props: CommentsPanelProps) {
  const {
    threads,
    pendingDraft,
    activeThreadId,
    anchorStatuses = {},
    mode = "read",
    canComment = true,
    canDeleteThread = true,
    onSelectThread,
    onClearDraft,
    onCreateThread,
    onReplyThread,
    onToggleStatus,
    onAcceptAnswer,
    onDeleteThread
  } = props;
  const [newBody, setNewBody] = useState("");
  const [newKind, setNewKind] = useState<"comment" | "question">(pendingDraft?.kind ?? "comment");
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState<"open" | "all">("open");
  const [submitting, setSubmitting] = useState(false);

  const effectiveKind = pendingDraft?.kind ?? newKind;
  const visibleThreads =
    filter === "open" ? threads.filter((item) => item.status === "open") : threads;

  const submitNewThread = async () => {
    const body = newBody.trim();
    if (!body) {
      return;
    }
    setSubmitting(true);
    try {
      await onCreateThread({
        quote: pendingDraft?.quote ?? "",
        from: pendingDraft?.from,
        to: pendingDraft?.to,
        prefix: pendingDraft?.prefix,
        suffix: pendingDraft?.suffix,
        kind: effectiveKind,
        body
      });
      setNewBody("");
      onClearDraft();
    } finally {
      setSubmitting(false);
    }
  };

  const submitReply = async (threadId: string) => {
    const body = (replyDrafts[threadId] ?? "").trim();
    if (!body) {
      return;
    }
    setSubmitting(true);
    try {
      await onReplyThread(threadId, body);
      setReplyDrafts((prev) => ({ ...prev, [threadId]: "" }));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="comments-panel">
      <div className="comments-top-row">
        <div className="rail-subtitle">
          {threads.filter((item) => item.status === "open").length} 条未解决
        </div>
        <div className="comments-filter">
          <button
            type="button"
            className={filter === "open" ? "active" : ""}
            onClick={() => setFilter("open")}
          >
            进行中
          </button>
          <button
            type="button"
            className={filter === "all" ? "active" : ""}
            onClick={() => setFilter("all")}
          >
            全部
          </button>
        </div>
      </div>

      {pendingDraft && canComment && (
        <div className="comment-composer">
          <div className="comment-quote">“{pendingDraft.quote}”</div>
          <div className="comment-kind-tabs">
            <button
              type="button"
              className={effectiveKind === "comment" ? "active" : ""}
              onClick={() => setNewKind("comment")}
            >
              <MessageSquare size={12} /> 评论
            </button>
            <button
              type="button"
              className={effectiveKind === "question" ? "active" : ""}
              onClick={() => setNewKind("question")}
            >
              <HelpCircle size={12} /> 提问
            </button>
          </div>
          <textarea
            className="comment-textarea"
            rows={3}
            value={newBody}
            autoFocus
            placeholder={effectiveKind === "question" ? "写下你的疑问，团队成员可直接回复并采纳答案..." : "写下评论或修改建议..."}
            onChange={(event) => setNewBody(event.target.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                void submitNewThread();
              }
            }}
          />
          <div className="comment-composer-actions">
            <button type="button" className="popover-btn ghost" onClick={onClearDraft}>
              取消
            </button>
            <button
              type="button"
              className="popover-btn primary"
              disabled={submitting || !newBody.trim()}
              onClick={() => void submitNewThread()}
            >
              发布 (⌘↵)
            </button>
          </div>
        </div>
      )}

      {!pendingDraft && visibleThreads.length === 0 && (
        <div className="rail-empty-card">
          <MessageSquare size={18} className="rail-empty-icon" />
          <div className="rail-empty-title">暂无评论</div>
          <div className="rail-empty-desc">
            {!canComment
              ? "当前文档仅开放只读权限"
              : mode === "edit"
                ? "切至浏览模式，划选正文右键即可发起评论"
                : "划选正文文字，右键即可发起评论或提问"}
          </div>
        </div>
      )}

      <div className="comment-thread-list">
        {visibleThreads.map((thread) => {
          const anchorStatus = anchorStatuses[thread.id];
          const isBrokenAnchor = anchorStatus === "changed" || anchorStatus === "ambiguous";
          return (
          <div
            key={thread.id}
            id={`folio-thread-${thread.id}`}
            className={`comment-thread-card ${thread.status === "resolved" ? "resolved" : ""} ${activeThreadId === thread.id ? "is-focused" : ""}`}
            onClick={() => {
              if (!isBrokenAnchor) onSelectThread?.(thread.id);
            }}
          >
            <div className="comment-thread-head">
              <span className={`thread-kind-badge ${thread.kind}`}>
                {thread.kind === "question" ? "问答" : "评论"}
              </span>
              <span className="thread-status-text">
                {thread.status === "resolved" ? "已解决" : "讨论中"}
              </span>
              {isBrokenAnchor && (
                <span
                  className="thread-changed-pill"
                  title={
                    anchorStatus === "ambiguous"
                      ? "正文存在多处相同引用且上下文已变化，无法唯一定位"
                      : "原引用内容已被修改或删除"
                  }
                >
                  原引用已变更
                </span>
              )}
              <div className="thread-head-actions">
                {canComment && (
                <button
                  type="button"
                  title={thread.status === "resolved" ? "重新打开" : "标记已解决"}
                  onClick={() =>
                    void onToggleStatus(
                      thread.id,
                      thread.status === "resolved" ? "open" : "resolved"
                    )
                  }
                >
                  {thread.status === "resolved" ? <RotateCcw size={12} /> : <CheckCircle2 size={12} />}
                </button>
                )}
                {canDeleteThread && (
                <button
                  type="button"
                  title="删除讨论"
                  className="danger"
                  onClick={() => void onDeleteThread(thread.id)}
                >
                  <Trash2 size={12} />
                </button>
                )}
              </div>
            </div>

            {thread.anchor.quote && (
              <button
                type="button"
                className={`comment-quote comment-quote-jump ${isBrokenAnchor ? "is-orphaned" : ""}`}
                disabled={isBrokenAnchor}
                title={
                  isBrokenAnchor
                    ? "原引用已变更，无法自动跳转（仍保留当时引用原文）"
                    : "点击定位到正文对应位置"
                }
                onClick={(event) => {
                  event.stopPropagation();
                  if (!isBrokenAnchor) onSelectThread?.(thread.id);
                }}
              >
                <Crosshair size={11} className="comment-quote-icon" />
                <span>“{thread.anchor.quote}”</span>
              </button>
            )}

            <div className="comment-messages">
              {thread.messages.map((message, index) => (
                <div
                  key={message.id}
                  className={`comment-msg ${message.acceptedAnswer ? "accepted" : ""}`}
                >
                  <div className="comment-msg-meta">
                    <strong>{message.authorName}</strong>
                    {message.acceptedAnswer && <span className="accepted-pill">已采纳回答</span>}
                    {canComment && thread.kind === "question" && index > 0 && !message.acceptedAnswer && (
                      <button
                        type="button"
                        className="accept-btn"
                        onClick={() => void onAcceptAnswer(thread.id, message.id)}
                      >
                        采纳
                      </button>
                    )}
                  </div>
                  <div className="comment-msg-body">{message.body}</div>
                </div>
              ))}
            </div>

            {canComment && (
            <div className="comment-reply-row">
              <input
                className="comment-reply-input"
                value={replyDrafts[thread.id] ?? ""}
                placeholder="回复或回答..."
                onChange={(event) =>
                  setReplyDrafts((prev) => ({ ...prev, [thread.id]: event.target.value }))
                }
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void submitReply(thread.id);
                  }
                }}
              />
              <button
                type="button"
                className="comment-reply-send"
                title="发送回复"
                disabled={submitting || !(replyDrafts[thread.id] ?? "").trim()}
                onClick={() => void submitReply(thread.id)}
              >
                <Send size={12} />
              </button>
            </div>
            )}
          </div>
          );
        })}
      </div>
    </div>
  );
}
