import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CornerUpLeft, Trash2 } from "lucide-react";
import type { FootnoteSummary } from "../editor/footnote";

interface FootnoteSectionProps {
  footnotes: FootnoteSummary[];
  activeFootnoteId: string | null;
  readOnly?: boolean;
  onUpdateFootnote: (id: string, nextContent: string) => void;
  onJumpToFootnote: (pos: number) => void;
  onDeleteFootnote: (id: string) => void;
}

function renderRichFootnoteText(text: string): React.ReactNode {
  if (!text.trim()) {
    return <span className="folio-fn-empty">（空脚注）</span>;
  }
  const urlRegex = /(https?:\/\/[^\s)）]+)/g;
  return text.split("\n").map((line, lineIndex) => {
    const parts = line.split(urlRegex);
    return (
      <p key={lineIndex} className="folio-fn-line">
        {parts.map((part, partIndex) =>
          /^https?:\/\//.test(part) ? (
            <a
              key={partIndex}
              href={part}
              target="_blank"
              rel="noreferrer"
              className="folio-fn-link"
            >
              {part}
            </a>
          ) : (
            <span key={partIndex}>{part}</span>
          )
        )}
      </p>
    );
  });
}

function FootnoteRow(props: {
  item: FootnoteSummary;
  isHighlighted: boolean;
  readOnly: boolean;
  onUpdateFootnote: (id: string, nextContent: string) => void;
  onJumpToFootnote: (pos: number) => void;
  onDeleteFootnote: (id: string) => void;
}) {
  const { item, isHighlighted, readOnly, onUpdateFootnote, onJumpToFootnote, onDeleteFootnote } =
    props;
  const [draft, setDraft] = useState(item.content);
  const focusedRef = useRef(false);
  const composingRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!focusedRef.current && !composingRef.current) {
      setDraft(item.content);
    }
  }, [item.content]);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [draft, readOnly]);

  return (
    <li
      id={`folio-fn-${item.id}`}
      className={`folio-footnote-row ${isHighlighted ? "highlighted" : ""}`}
    >
      <button
        type="button"
        className="folio-fn-num"
        title="跳回正文角标处"
        onClick={() => onJumpToFootnote(item.pos)}
      >
        [{item.index}]
      </button>

      <div className="folio-fn-body">
        {readOnly ? (
          <div className="folio-fn-readonly">{renderRichFootnoteText(item.content)}</div>
        ) : (
          <textarea
            ref={textareaRef}
            className="folio-fn-textarea"
            rows={1}
            value={draft}
            placeholder="填写脚注说明或参考链接..."
            onFocus={() => {
              focusedRef.current = true;
            }}
            onBlur={() => {
              focusedRef.current = false;
              if (draft !== item.content) {
                onUpdateFootnote(item.id, draft);
              }
            }}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={(event) => {
              composingRef.current = false;
              const nextValue = event.currentTarget.value;
              setDraft(nextValue);
              onUpdateFootnote(item.id, nextValue);
            }}
            onChange={(event) => {
              const nextValue = event.target.value;
              setDraft(nextValue);
              if (!composingRef.current) {
                onUpdateFootnote(item.id, nextValue);
              }
            }}
          />
        )}
      </div>

      <div className="folio-fn-actions">
        <button
          type="button"
          className="folio-fn-action-btn"
          title="返回正文引用位置"
          onClick={() => onJumpToFootnote(item.pos)}
        >
          <CornerUpLeft size={12} />
        </button>
        {!readOnly && (
          <button
            type="button"
            className="folio-fn-action-btn danger"
            title="删除此脚注"
            onClick={() => onDeleteFootnote(item.id)}
          >
            <Trash2 size={12} />
          </button>
        )}
      </div>
    </li>
  );
}

export function FootnoteSection(props: FootnoteSectionProps) {
  const {
    footnotes,
    activeFootnoteId,
    readOnly = false,
    onUpdateFootnote,
    onJumpToFootnote,
    onDeleteFootnote
  } = props;

  if (footnotes.length === 0) {
    return null;
  }

  return (
    <section className="folio-footnote-footer" aria-label="文档脚注">
      <div className="folio-footnote-divider" />
      <div className="folio-footnote-heading">脚注</div>
      <ol className="folio-footnote-list">
        {footnotes.map((item) => (
          <FootnoteRow
            key={item.id}
            item={item}
            isHighlighted={activeFootnoteId === item.id}
            readOnly={readOnly}
            onUpdateFootnote={onUpdateFootnote}
            onJumpToFootnote={onJumpToFootnote}
            onDeleteFootnote={onDeleteFootnote}
          />
        ))}
      </ol>
    </section>
  );
}
