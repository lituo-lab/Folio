import { useEffect, useRef, useState } from "react";
import { ListTree, Pin, X } from "lucide-react";
import type { OutlineItem } from "./FolioEditor";

interface DocumentOutlineRailProps {
  outline: OutlineItem[];
  activeIndex: number;
  pinned: boolean;
  onTogglePinned: () => void;
  onSelectHeading: (index: number, pos: number) => void;
}

export function DocumentOutlineRail(props: DocumentOutlineRailProps) {
  const { outline, activeIndex, pinned, onTogglePinned, onSelectHeading } = props;
  const [hoverOpen, setHoverOpen] = useState(false);
  const [tocScrolling, setTocScrolling] = useState(false);
  const closeTimerRef = useRef<number | null>(null);
  const scrollTimerRef = useRef<number | null>(null);

  const handleTocScroll = () => {
    setTocScrolling(true);
    if (scrollTimerRef.current !== null) window.clearTimeout(scrollTimerRef.current);
    scrollTimerRef.current = window.setTimeout(() => {
      setTocScrolling(false);
    }, 650);
  };

  const clearCloseTimer = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const scheduleClose = () => {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      setHoverOpen(false);
    }, 180);
  };

  useEffect(
    () => () => {
      clearCloseTimer();
      if (scrollTimerRef.current !== null) window.clearTimeout(scrollTimerRef.current);
    },
    []
  );

  const renderOutlineItems = (closeHoverOnPick: boolean) =>
    outline.length === 0 ? (
      <div className="left-toc-empty">输入 # 标题或 /h2 自动生成目录</div>
    ) : (
      <ul className="left-toc-list">
        {outline.map((heading, index) => (
          <li
            key={`${heading.pos}-${index}`}
            className={`left-toc-item level-${Math.min(4, Math.max(1, heading.level))} ${index === activeIndex ? "is-active" : ""}`}
            title={heading.text}
            onClick={() => {
              onSelectHeading(index, heading.pos);
              if (closeHoverOnPick) {
                setHoverOpen(false);
              }
            }}
          >
            <span className="left-toc-text">{heading.text}</span>
          </li>
        ))}
      </ul>
    );

  if (pinned) {
    return (
      <aside className="left-toc-rail" aria-label="文档目录大纲">
        <div className="left-toc-header">
          <span className="left-toc-title">
            <ListTree size={13} />
            <span>目录</span>
          </span>
          <button
            type="button"
            className="folio-mini-btn"
            data-tip="关闭目录"
            aria-label="关闭文档大纲"
            onClick={onTogglePinned}
          >
            <X size={13} />
          </button>
        </div>
        <div
          className={`left-toc-scroll ${tocScrolling ? "is-scrolling" : ""}`}
          onScroll={handleTocScroll}
        >
          {renderOutlineItems(false)}
        </div>
      </aside>
    );
  }

  return (
    <div
      className="left-toc-floating"
      onMouseEnter={() => {
        clearCloseTimer();
        setHoverOpen(true);
      }}
      onMouseLeave={scheduleClose}
    >
      <button
        type="button"
        className="left-toc-minibar"
        aria-label="展开文档大纲"
        title="悬停快速跳转 · 点击固定目录"
        onClick={() => {
          clearCloseTimer();
          setHoverOpen(false);
          onTogglePinned();
        }}
      >
        {outline.length > 0 ? (
          <span className="left-toc-bars" aria-hidden="true">
            {outline.slice(0, 14).map((heading, index) => (
              <span
                key={`${heading.pos}-${index}`}
                className={`left-toc-bar level-${Math.min(4, Math.max(1, heading.level))} ${index === activeIndex ? "is-active" : ""}`}
              />
            ))}
          </span>
        ) : (
          <ListTree size={13} />
        )}
      </button>

      {hoverOpen && (
        <div
          className="left-toc-popover"
          role="dialog"
          aria-label="文档目录快捷预览"
          onMouseEnter={clearCloseTimer}
          onMouseLeave={scheduleClose}
        >
          <div className="left-toc-header">
            <button
              type="button"
              className="left-toc-title-btn"
              title="点击固定在正文左侧"
              onClick={() => {
                clearCloseTimer();
                setHoverOpen(false);
                onTogglePinned();
              }}
            >
              <ListTree size={13} />
              <span>目录</span>
            </button>
            <button
              type="button"
              className="folio-mini-btn"
              data-tip="固定在正文左侧"
              aria-label="固定文档大纲"
              onClick={() => {
                clearCloseTimer();
                setHoverOpen(false);
                onTogglePinned();
              }}
            >
              <Pin size={12} />
            </button>
          </div>
          <div className="left-toc-scroll">{renderOutlineItems(true)}</div>
        </div>
      )}
    </div>
  );
}
