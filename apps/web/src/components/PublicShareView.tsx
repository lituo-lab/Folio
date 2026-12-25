import { useCallback, useEffect, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import { Lock, MessageSquare, Send, Share2 } from "lucide-react";
import type { PublicSharePayload } from "@folio/shared";
import {
  fetchPublicShare,
  postPublicShareComment,
  verifyPublicSharePassword
} from "../api";
import { createReadonlyExtensions } from "../editor/createBaseExtensions";
import { FootnoteSection } from "./FootnoteSection";

interface PublicShareViewProps {
  token: string;
}

export function PublicShareView(props: PublicShareViewProps) {
  const { token } = props;
  const [data, setData] = useState<PublicSharePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pwd, setPwd] = useState("");
  const [pwdError, setPwdError] = useState<string | null>(null);
  const [guestName, setGuestName] = useState("");
  const [commentBody, setCommentBody] = useState("");
  const [posting, setPosting] = useState(false);
  const [activeFootnoteId, setActiveFootnoteId] = useState<string | null>(null);

  const footnotes = (() => {
    if (!data?.document?.content) return [];
    const list: Array<{ id: string; index: number; pos: number; content: string }> = [];
    let idx = 0;
    const walk = (node: import("@folio/shared").ProseMirrorNode) => {
      if (node.type === "footnote") {
        idx += 1;
        const id = String(node.attrs?.id ?? "");
        if (id && !list.some((item) => item.id === id)) {
          list.push({
            id,
            index: idx,
            pos: idx,
            content: String(node.attrs?.content ?? "")
          });
        }
      }
      for (const child of node.content ?? []) {
        walk(child);
      }
    };
    walk(data.document.content);
    return list;
  })();

  const loadShare = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchPublicShare(token);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "分享链接无法访问");
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadShare();
  }, [loadShare]);

  useEffect(() => {
    const cleanTitle = (data?.share?.title || "").trim();
    document.title = cleanTitle ? `${cleanTitle} - Folio` : "Folio — 团队知识库";
  }, [data?.share?.title]);

  const editor = useEditor(
    {
      editable: false,
      extensions: createReadonlyExtensions({
        getDocId: () => data?.document?.meta.id || "",
        onFocusFootnote: (id) => {
          setActiveFootnoteId(id);
          document.getElementById(`folio-fn-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      }),
      content: data?.document?.content ?? { type: "doc", content: [{ type: "paragraph" }] }
    },
    [data?.document?.meta.id, data?.share.unlocked]
  );

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwdError(null);
    try {
      await verifyPublicSharePassword(token, pwd);
      await loadShare();
    } catch (err) {
      setPwdError(err instanceof Error ? err.message : "密码错误");
    }
  };

  const handlePostComment = async () => {
    if (!commentBody.trim()) return;
    setPosting(true);
    try {
      await postPublicShareComment(token, {
        body: commentBody.trim(),
        authorName: guestName.trim() || "访客"
      });
      setCommentBody("");
      await loadShare();
    } finally {
      setPosting(false);
    }
  };

  if (loading && !data) {
    return <div className="login-screen"><div className="rail-empty">加载分享文档...</div></div>;
  }

  if (error || !data) {
    return (
      <div className="login-screen">
        <div className="login-card">
          <div className="login-title">无法访问分享页面</div>
          <div className="login-error">{error || "链接已失效"}</div>
          <a href="/" className="popover-btn ghost" style={{ textAlign: "center", textDecoration: "none" }}>
            返回 Folio 登录页
          </a>
        </div>
      </div>
    );
  }

  if (!data.share.unlocked) {
    return (
      <div className="login-screen">
        <form className="login-card" onSubmit={(e) => void handleUnlock(e)}>
          <div className="login-brand">
            <div className="login-logo"><Lock size={16} /></div>
            <div>
              <div className="login-title">{data.share.title}</div>
              <div className="login-subtitle">此分享文档受密码保护</div>
            </div>
          </div>
          <input
            type="password"
            className="login-input standalone"
            value={pwd}
            autoFocus
            placeholder="输入分享访问密码..."
            onChange={(e) => setPwd(e.target.value)}
          />
          {pwdError && <div className="login-error">{pwdError}</div>}
          <button type="submit" className="login-submit-btn">
            验证并阅读
          </button>
        </form>
      </div>
    );
  }

  const doc = data.document!;
  return (
    <div className="public-share-shell">
      <header className="public-share-topbar">
        <div className="public-share-brand">
          <Share2 size={14} />
          <span>Folio 只读分享</span>
          <span className="doc-num-pill">#{doc.meta.docNumber}</span>
        </div>
        <a href={`/page/${doc.meta.docNumber}`} className="popover-btn ghost" style={{ textDecoration: "none" }}>
          登录工作台打开
        </a>
      </header>

      <main className="public-share-main">
        <div className="paper-container">
          <h1 className="snapshot-doc-title">{doc.meta.title}</h1>
          <EditorContent editor={editor} className="folio-prosemirror" />

          <FootnoteSection
            footnotes={footnotes}
            activeFootnoteId={activeFootnoteId}
            readOnly
            onUpdateFootnote={() => {}}
            onJumpToFootnote={() => {}}
            onDeleteFootnote={() => {}}
          />

          {data.share.allowComment && (
            <section className="share-comments-section">
              <div className="rail-title">
                <MessageSquare size={13} style={{ verticalAlign: "middle", marginRight: 5 }} />
                访客评论（{doc.comments.length}）
              </div>
              <div className="share-comment-form">
                <input
                  className="share-field-input"
                  value={guestName}
                  placeholder="你的称呼（默认：访客）"
                  onChange={(e) => setGuestName(e.target.value)}
                />
                <textarea
                  className="comment-textarea"
                  rows={2}
                  value={commentBody}
                  placeholder="输入评论或问题..."
                  onChange={(e) => setCommentBody(e.target.value)}
                />
                <div style={{ display: "flex", justifyContent: "flex-end" }}>
                  <button
                    type="button"
                    className="popover-btn primary"
                    disabled={posting || !commentBody.trim()}
                    onClick={() => void handlePostComment()}
                  >
                    <Send size={12} /> <span>{posting ? "发送中..." : "提交评论"}</span>
                  </button>
                </div>
              </div>
              <div className="comment-thread-list" style={{ marginTop: 12 }}>
                {doc.comments.map((thread) => (
                  <div key={thread.id} className="comment-thread-card">
                    {thread.anchor.quote && <div className="comment-quote">“{thread.anchor.quote}”</div>}
                    {thread.messages.map((m) => (
                      <div key={m.id} className="comment-msg">
                        <div className="comment-msg-meta"><strong>{m.authorName}</strong></div>
                        <div className="comment-msg-body">{m.body}</div>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </main>
    </div>
  );
}
