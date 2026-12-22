import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Clock, FileText, Search, X } from "lucide-react";
import type { SearchResultItem, UserProfile } from "@folio/shared";
import { searchDocs } from "../api";

export interface FavoriteDocEntry {
  id: string;
  docNumber: number;
  title: string;
  spaceOwnerId: string;
}

interface SearchModalProps {
  open: boolean;
  users: UserProfile[];
  activeSpaceId: string;
  recentDocs?: FavoriteDocEntry[];
  onClose: () => void;
  onSelectDoc: (docId: string, searchQuery?: string) => void;
}

function highlightMatches(text: string, query: string): ReactNode {
  const needle = query.trim().replace(/^#/, "");
  if (!needle) return text;
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = text.split(new RegExp(`(${escaped})`, "gi"));
  if (parts.length <= 1) return text;
  return parts.map((part, idx) =>
    part.toLowerCase() === needle.toLowerCase() ? (
      <mark key={idx} className="search-hit-mark">
        {part}
      </mark>
    ) : (
      <span key={idx}>{part}</span>
    )
  );
}

function cleanSnippetText(raw: string): string {
  return raw
    .replace(/\$\$([\s\S]*?)\$\$/g, " [公式] ")
    .replace(/\$([^$\n]+?)\$/g, (_m, inner: string) =>
      inner
        .replace(/\\[a-zA-Z]+/g, " ")
        .replace(/[{}^_\\]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
    )
    .replace(/\$[^$\n]*$/g, " [公式]...")
    .replace(/\\[a-zA-Z]+\{([^}]*)\}/g, "$1")
    .replace(/\\[a-zA-Z]+/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/```[\s\S]*?```/g, " [代码] ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/(^|\s)#{1,6}\s+/g, " ")
    .replace(/\[\^[^\]]+\]:?/g, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/(^|\s)>\s+/g, " ")
    .replace(/(^|\s)[*_]([^*_\s][^*_]*?)[*_](?=\s|$)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
}

export function SearchModal(props: SearchModalProps) {
  const { open, users, activeSpaceId, recentDocs = [], onClose, onSelectDoc } = props;
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<"all" | "space">("all");
  const [results, setResults] = useState<SearchResultItem[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [loading, setLoading] = useState(false);

  const spaceNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const u of users) {
      map.set(u.id, u.spaceType === "public" ? u.displayName : `${u.displayName}的空间`);
    }
    return map;
  }, [users]);

  const trimmedQuery = query.trim();

  const quickRecents = useMemo<SearchResultItem[]>(() => {
    const base =
      scope === "space" && activeSpaceId !== "__shared__"
        ? recentDocs.filter((d) => d.spaceOwnerId === activeSpaceId)
        : recentDocs;
    return base.slice(0, 5).map((d) => ({
      id: d.id,
      docNumber: d.docNumber,
      title: d.title,
      spaceOwnerId: d.spaceOwnerId,
      snippet: "",
      updatedAt: ""
    }));
  }, [recentDocs, scope, activeSpaceId]);

  useEffect(() => {
    if (!open) return;
    setSelectedIndex(0);
    if (!trimmedQuery) {
      setResults([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(() => {
      searchDocs(trimmedQuery, scope === "space" ? activeSpaceId : undefined)
        .then((items) => {
          if (!cancelled) {
            setResults(items);
            setSelectedIndex(0);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setResults([]);
          }
        })
        .finally(() => {
          if (!cancelled) {
            setLoading(false);
          }
        });
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, trimmedQuery, scope, activeSpaceId]);

  const displayItems = trimmedQuery ? results : quickRecents;

  if (!open) {
    return null;
  }

  const chooseResult = (item: SearchResultItem) => {
    onSelectDoc(item.id, trimmedQuery || undefined);
    onClose();
    setQuery("");
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="search-modal" onClick={(event) => event.stopPropagation()}>
        <div className="search-input-row">
          <Search size={16} className="search-icon" />
          <input
            className="search-input"
            value={query}
            autoFocus
            placeholder="按编号（如 1001）、标题、标签、正文或脚注搜索..."
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                onClose();
              } else if (event.key === "ArrowDown" && displayItems.length > 0) {
                event.preventDefault();
                setSelectedIndex((prev) => (prev + 1) % displayItems.length);
              } else if (event.key === "ArrowUp" && displayItems.length > 0) {
                event.preventDefault();
                setSelectedIndex((prev) => (prev - 1 + displayItems.length) % displayItems.length);
              } else if (event.key === "Enter" && displayItems[selectedIndex]) {
                event.preventDefault();
                chooseResult(displayItems[selectedIndex]);
              }
            }}
          />
          {query && (
            <button
              type="button"
              className="search-close-btn"
              onClick={() => setQuery("")}
              aria-label="清空"
            >
              <X size={14} />
            </button>
          )}
          <button type="button" className="search-close-btn" onClick={onClose} aria-label="关闭">
            <X size={15} />
          </button>
        </div>

        <div className="search-scope-bar">
          <button
            type="button"
            className={`search-scope-tab ${scope === "all" ? "active" : ""}`}
            onClick={() => setScope("all")}
          >
            全部空间
          </button>
          <button
            type="button"
            className={`search-scope-tab ${scope === "space" ? "active" : ""}`}
            onClick={() => setScope("space")}
          >
            当前空间
          </button>
        </div>

        <div className="search-results folio-overlay-scroll">
          {!trimmedQuery ? (
            quickRecents.length > 0 ? (
              <>
                <div className="search-group-label">
                  <Clock size={11} />
                  <span>最近访问</span>
                </div>
                {quickRecents.map((item, index) => (
                  <button
                    key={item.id}
                    type="button"
                    className={`search-result-item compact ${index === selectedIndex ? "selected" : ""}`}
                    onMouseEnter={() => setSelectedIndex(index)}
                    onClick={() => chooseResult(item)}
                  >
                    <div className="search-result-head">
                      <FileText size={14} />
                      <span className="doc-num-badge">#{item.docNumber}</span>
                      <span className="search-result-title">{item.title}</span>
                      <span className="search-owner-tag">
                        {spaceNameMap.get(item.spaceOwnerId) || `@${item.spaceOwnerId}`}
                      </span>
                    </div>
                  </button>
                ))}
              </>
            ) : (
              <div className="search-empty">
                输入编号（如 1001）、标题或关键词开始搜索
              </div>
            )
          ) : loading && results.length === 0 ? (
            <div className="search-empty">检索中...</div>
          ) : results.length === 0 ? (
            <div className="search-empty">没有匹配到相关文档</div>
          ) : (
            results.map((item, index) => (
              <button
                key={item.id}
                type="button"
                className={`search-result-item ${index === selectedIndex ? "selected" : ""}`}
                onMouseEnter={() => setSelectedIndex(index)}
                onClick={() => chooseResult(item)}
              >
                <div className="search-result-head">
                  <FileText size={14} />
                  <span className="doc-num-badge">#{item.docNumber}</span>
                  <span className="search-result-title">{highlightMatches(item.title, query)}</span>
                  <span className="search-owner-tag">
                    {spaceNameMap.get(item.spaceOwnerId) || `@${item.spaceOwnerId}`}
                  </span>
                </div>
                {item.snippet && (
                  <div className="search-result-snippet">
                    {highlightMatches(cleanSnippetText(item.snippet), query)}
                  </div>
                )}
              </button>
            ))
          )}
        </div>

        <div className="search-footer">
          <span>↑↓ 选择</span>
          <span>↵ 打开</span>
          <span>Esc 关闭</span>
        </div>
      </div>
    </div>
  );
}
