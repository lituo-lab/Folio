import { useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import { Check, Copy, ExternalLink, Globe, Pencil, Unlink } from "lucide-react";
import { copyTextWithFallback } from "../utils/clipboard";

interface LinkHoverPopoverProps {
  editor: Editor | null;
  mode: "edit" | "read";
}

export const FOLIO_OPEN_LINK_EDITOR_EVENT = "folio:open-link-editor";

export function LinkHoverPopover(props: LinkHoverPopoverProps) {
  const { editor, mode } = props;
  const [activeLink, setActiveLink] = useState<{
    href: string;
    text: string;
    from?: number;
    to?: number;
    top: number;
    left: number;
    anchorEl: HTMLAnchorElement;
  } | null>(null);
  const [editing, setEditing] = useState(false);
  const [draftText, setDraftText] = useState("");
  const [draftUrl, setDraftUrl] = useState("");
  const [copied, setCopied] = useState(false);
  const hideTimerRef = useRef<number | null>(null);

  const formatLinkPreviewHost = (href: string): string => {
    try {
      const parsed = new URL(href);
      const pathPart = parsed.pathname === "/" ? "" : parsed.pathname;
      const shortPath = pathPart.length > 26 ? `${pathPart.slice(0, 24)}…` : pathPart;
      return `${parsed.host}${shortPath}`;
    } catch {
      return href;
    }
  };

  const clearHideTimer = () => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  };

  const scheduleHide = () => {
    clearHideTimer();
    hideTimerRef.current = window.setTimeout(() => {
      setActiveLink(null);
      setEditing(false);
    }, 240);
  };

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const root = editor.view.dom;

    const onMouseOver = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      const anchor = target?.closest("a[href]") as HTMLAnchorElement | null;
      if (!anchor || anchor.closest(".doc-link-chip")) return;
      const href = anchor.getAttribute("href") || "";
      if (!href) return;
      clearHideTimer();
      const rect = anchor.getBoundingClientRect();
      setActiveLink({
        href,
        text: (anchor.textContent || "").trim() || href,
        top: Math.min(window.innerHeight - 54, rect.bottom + 6),
        left: Math.min(Math.max(16, rect.left), Math.max(16, window.innerWidth - 320)),
        anchorEl: anchor
      });
    };

    const onMouseOut = (event: MouseEvent) => {
      const related = event.relatedTarget as HTMLElement | null;
      if (related?.closest(".link-hover-popover")) return;
      scheduleHide();
    };

    root.addEventListener("mouseover", onMouseOver);
    root.addEventListener("mouseout", onMouseOut);
    const onOpenLinkEditor = (rawEvent: Event) => {
      const detail = (rawEvent as CustomEvent<{ href?: string; from?: number; to?: number }>).detail;
      if (!detail?.href || !editor || editor.isDestroyed) return;
      window.requestAnimationFrame(() => {
        let matched: HTMLAnchorElement | null = null;
        if (typeof detail.from === "number" && detail.from >= 1 && detail.from <= editor.state.doc.content.size) {
          try {
            const domAt = editor.view.domAtPos(Math.min(detail.from + 1, editor.state.doc.content.size));
            const el = domAt.node instanceof HTMLElement ? domAt.node : domAt.node.parentElement;
            const exactAnchor = el?.closest("a[href]") as HTMLAnchorElement | null;
            if (exactAnchor && exactAnchor.getAttribute("href") === detail.href) {
              matched = exactAnchor;
            }
          } catch {
            // fallback below
          }
        }
        if (!matched) {
          const anchors = Array.from(editor.view.dom.querySelectorAll<HTMLAnchorElement>("a[href]"));
          matched =
            [...anchors]
              .reverse()
              .find((a) => a.getAttribute("href") === detail.href) ?? null;
        }
        if (!matched) return;
        clearHideTimer();
        const rect = matched.getBoundingClientRect();
        setActiveLink({
          href: detail.href!,
          text: (matched.textContent || "").trim() || detail.href!,
          from: detail.from,
          to: detail.to,
          top: Math.min(window.innerHeight - 140, rect.bottom + 6),
          left: Math.min(Math.max(16, rect.left), Math.max(16, window.innerWidth - 320)),
          anchorEl: matched
        });
        setDraftText((matched.textContent || "").trim() || detail.href!);
        setDraftUrl(detail.href!);
        setEditing(true);
      });
    };
    window.addEventListener(FOLIO_OPEN_LINK_EDITOR_EVENT, onOpenLinkEditor);
    return () => {
      clearHideTimer();
      root.removeEventListener("mouseover", onMouseOver);
      root.removeEventListener("mouseout", onMouseOut);
      window.removeEventListener(FOLIO_OPEN_LINK_EDITOR_EVENT, onOpenLinkEditor);
    };
  }, [editor]);

  if (!activeLink) {
    return null;
  }

  const selectAnchorInEditor = () => {
    if (!editor || editor.isDestroyed) return false;
    try {
      if (
        typeof activeLink.from === "number" &&
        typeof activeLink.to === "number" &&
        activeLink.from >= 1 &&
        activeLink.to > activeLink.from &&
        activeLink.to <= editor.state.doc.content.size
      ) {
        editor.chain().focus().setTextSelection({ from: activeLink.from, to: activeLink.to }).run();
        return true;
      }
      const pos = editor.view.posAtDOM(activeLink.anchorEl, 0);
      editor.chain().focus().setTextSelection(pos + 1).extendMarkRange("link").run();
      return true;
    } catch {
      return false;
    }
  };

  const applyLinkUpdate = () => {
    if (!editor) return;
    const cleaned = draftUrl.trim();
    const nextLabel = draftText.trim();
    if (!selectAnchorInEditor()) return;
    if (!cleaned) {
      editor.chain().focus().unsetLink().run();
      setActiveLink(null);
      setEditing(false);
      return;
    }
    const normalized = /^https?:\/\/|^mailto:|^\/|^#/i.test(cleaned)
      ? cleaned
      : `https://${cleaned}`;
    const { from, to } = editor.state.selection;
    const existingText = editor.state.doc.textBetween(from, to, "");
    const finalLabel = nextLabel || existingText || normalized;
    const preservedMarks: ReturnType<typeof editor.schema.marks.link.create>[] = [];
    editor.state.doc.nodesBetween(from, to, (node) => {
      if (node.isText && preservedMarks.length === 0) {
        for (const m of node.marks) {
          if (m.type.name !== "link") {
            preservedMarks.push(m);
          }
        }
      }
    });
    const linkMark = editor.schema.marks.link.create({ href: normalized });
    const tr = editor.state.tr.replaceWith(
      from,
      to,
      editor.schema.text(finalLabel, [...preservedMarks, linkMark])
    );
    editor.view.dispatch(tr);
    editor.commands.focus();
    setActiveLink((prev) =>
      prev ? { ...prev, href: normalized, text: finalLabel, from, to: from + finalLabel.length } : null
    );
    setEditing(false);
  };

  return (
    <div
      className="link-hover-popover"
      style={{ top: `${activeLink.top}px`, left: `${activeLink.left}px` }}
      onMouseEnter={clearHideTimer}
      onMouseLeave={scheduleHide}
    >
      {editing ? (
        <form
          className="link-edit-stack"
          onSubmit={(e) => {
            e.preventDefault();
            applyLinkUpdate();
          }}
        >
          <label className="link-edit-field">
            <span>显示名称</span>
            <input
              className="link-edit-input"
              value={draftText}
              autoFocus
              placeholder="给链接起一个易读的名称"
              onChange={(e) => setDraftText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setEditing(false);
                }
              }}
            />
          </label>
          <label className="link-edit-field">
            <span>链接地址</span>
            <input
              className="link-edit-input"
              value={draftUrl}
              placeholder="https://..."
              onChange={(e) => setDraftUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setEditing(false);
                }
              }}
            />
          </label>
          <div className="link-edit-actions">
            <button type="button" className="popover-btn ghost" onClick={() => setEditing(false)}>
              取消
            </button>
            <button type="submit" className="popover-btn primary">
              保存
            </button>
          </div>
        </form>
      ) : (
        <div className="link-hover-bar">
          <a
            href={activeLink.href}
            target="_blank"
            rel="noopener noreferrer"
            className="link-hover-url"
            title={activeLink.href}
          >
            <Globe size={13} className="link-hover-globe" />
            <span className="link-hover-host">{formatLinkPreviewHost(activeLink.href)}</span>
            <ExternalLink size={11} className="link-hover-ext" />
          </a>
          <span className="link-hover-sep" />
          <div className="link-hover-actions">
            <button
              type="button"
              className="link-hover-btn"
              title="复制链接"
              aria-label="复制链接"
              onClick={() => {
                void copyTextWithFallback(activeLink.href).then((ok) => {
                  if (ok) {
                    setCopied(true);
                    window.setTimeout(() => setCopied(false), 1400);
                  }
                });
              }}
            >
              {copied ? <Check size={13} /> : <Copy size={13} />}
            </button>
            {mode === "edit" && editor && (
              <>
                <button
                  type="button"
                  className="link-hover-btn"
                  title="编辑名称与地址"
                  aria-label="编辑链接"
                  onClick={() => {
                    setDraftText(activeLink.text);
                    setDraftUrl(activeLink.href);
                    setEditing(true);
                  }}
                >
                  <Pencil size={13} />
                </button>
                <button
                  type="button"
                  className="link-hover-btn danger"
                  title="取消链接"
                  aria-label="取消链接"
                  onClick={() => {
                    if (selectAnchorInEditor()) {
                      editor.chain().focus().unsetLink().run();
                    }
                    setActiveLink(null);
                  }}
                >
                  <Unlink size={13} />
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
