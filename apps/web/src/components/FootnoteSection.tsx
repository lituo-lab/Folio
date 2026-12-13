import { CornerUpLeft, Trash2 } from "lucide-react";
import type { FootnoteSummary } from "../editor/footnote";

interface FootnoteSectionProps {
  footnotes: FootnoteSummary[];
  activeFootnoteId: string | null;
  readOnly?: boolean;
  onUpdateFootnote: (pos: number, nextContent: string) => void;
  onJumpToFootnote: (pos: number) => void;
  onDeleteFootnote: (pos: number) => void;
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
          urlRegex.test(part) ? (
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
          <li
            key={`${item.id}-${item.pos}`}
            id={`folio-fn-${item.id}`}
            className={`folio-footnote-row ${activeFootnoteId === item.id ? "highlighted" : ""}`}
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
                  className="folio-fn-textarea"
                  rows={Math.max(1, Math.min(6, item.content.split("\n").length))}
                  value={item.content}
                  placeholder="填写脚注说明、推导口径或参考链接..."
                  onChange={(event) => onUpdateFootnote(item.pos, event.target.value)}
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
                  onClick={() => onDeleteFootnote(item.pos)}
                >
                  <Trash2 size={12} />
                </button>
              )}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
