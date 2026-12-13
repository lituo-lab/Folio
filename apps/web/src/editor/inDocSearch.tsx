import { useCallback, useEffect, useRef, useState } from "react";
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Editor } from "@tiptap/react";
import { Search, X, ChevronUp, ChevronDown } from "lucide-react";

const inDocSearchKey = new PluginKey("folioInDocSearch");

let currentSearchTerm = "";
let currentActiveMatch: { from: number; to: number } | null = null;

function findTextblockMatches(
  doc: EditorState["doc"],
  needleLower: string
): Array<{ from: number; to: number }> {
  const matches: Array<{ from: number; to: number }> = [];
  if (!needleLower) return matches;
  doc.descendants((node, pos) => {
    if (!node.isTextblock || node.childCount === 0) return;
    // 逐字符映射真实 ProseMirror 位置，避免行内公式/脚注/标签等 atom 节点导致高亮偏移或越界
    let text = "";
    const charPos: number[] = [];
    node.forEach((child, offset) => {
      const childStart = pos + 1 + offset;
      if (child.isText && child.text) {
        for (let i = 0; i < child.text.length; i += 1) {
          text += child.text[i];
          charPos.push(childStart + i);
        }
      } else {
        // 非文本行内 atom（如 mathInline / footnote / inlineTag）插入占位分隔符，不跨公式误拼词
        text += "\u0000";
        charPos.push(-1);
      }
    });
    const lower = text.toLowerCase();
    let idx = lower.indexOf(needleLower);
    while (idx !== -1) {
      const from = charPos[idx];
      const lastCharPos = charPos[idx + needleLower.length - 1];
      if (from > 0 && lastCharPos >= from) {
        matches.push({ from, to: lastCharPos + 1 });
      }
      idx = lower.indexOf(needleLower, idx + Math.max(1, needleLower.length));
    }
    return false;
  });
  return matches;
}

export const FolioInDocSearch = Extension.create({
  name: "folioInDocSearch",

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: inDocSearchKey,
        state: {
          init: () => DecorationSet.empty,
          apply: (tr) => {
            if (!currentSearchTerm || currentSearchTerm.length < 1) {
              return DecorationSet.empty;
            }
            const decorations: Decoration[] = [];
            const searchText = currentSearchTerm.toLowerCase();
            for (const { from, to } of findTextblockMatches(tr.doc, searchText)) {
              const isCurrent =
                currentActiveMatch &&
                currentActiveMatch.from === from &&
                currentActiveMatch.to === to;
              decorations.push(
                Decoration.inline(from, to, {
                  class: isCurrent ? "in-doc-search-hit current-hit" : "in-doc-search-hit"
                })
              );
            }
            return DecorationSet.create(tr.doc, decorations);
          }
        },
        props: {
          decorations: (state: EditorState) => {
            return inDocSearchKey.getState(state);
          }
        }
      })
    ];
  }
});

function updateInDocSearchTerm(term: string) {
  currentSearchTerm = term;
}

function clearInDocSearch() {
  currentSearchTerm = "";
  currentActiveMatch = null;
}

export function highlightSearchMatchOnce(editor: Editor, term: string): boolean {
  const needle = term.trim().replace(/^#/, "").toLowerCase();
  if (!needle || editor.isDestroyed) return false;
  const matches = findTextblockMatches(editor.state.doc, needle);
  const firstMatch = matches[0] ?? null;
  if (!firstMatch) return false;
  currentSearchTerm = needle;
  currentActiveMatch = firstMatch;
  editor.view.dispatch(editor.state.tr.setMeta("inDocSearch", true));
  window.requestAnimationFrame(() => {
    if (editor.isDestroyed) return;
    const hitEl = editor.view.dom.querySelector<HTMLElement>(".in-doc-search-hit.current-hit");
    if (hitEl) {
      hitEl.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  });
  window.setTimeout(() => {
    if (currentSearchTerm === needle && !editor.isDestroyed) {
      clearInDocSearch();
      editor.view.dispatch(editor.state.tr.setMeta("inDocSearch", true));
    }
  }, 4200);
  return true;
}

interface InDocSearchPanelProps {
  editor: Editor | null;
  open: boolean;
  onClose: () => void;
}

export function InDocSearchPanel(props: InDocSearchPanelProps) {
  const { open, onClose } = props;
  const [query, setQuery] = useState("");
  const [matchCount, setMatchCount] = useState(0);
  const [currentMatch, setCurrentMatch] = useState(0);
  const matchPositionsRef = useRef<Array<{ from: number; to: number }>>([]);

  useEffect(() => {
    if (!open) {
      clearInDocSearch();
      setQuery("");
      setMatchCount(0);
      setCurrentMatch(0);
      matchPositionsRef.current = [];
      if (props.editor && !props.editor.isDestroyed) {
        props.editor.view.dispatch(props.editor.state.tr);
      }
    }
  }, [open, props.editor]);

  useEffect(() => {
    if (!open || !query) return;
    updateInDocSearchTerm(query);
    if (props.editor && !props.editor.isDestroyed) {
      props.editor.view.dispatch(props.editor.state.tr);
    }

    // Count matches
    const timer = setTimeout(() => {
      if (!props.editor?.state?.doc) return;
      const positions = findTextblockMatches(props.editor.state.doc, query.toLowerCase());
      setMatchCount(positions.length);
      setCurrentMatch(0);
      matchPositionsRef.current = positions;
      currentActiveMatch = positions[0] ?? null;
      if (props.editor && !props.editor.isDestroyed) {
        props.editor.view.dispatch(props.editor.state.tr);
      }
    }, 200);

    return () => clearTimeout(timer);
  }, [query, open, props.editor]);

  const goToMatch = useCallback(
    (index: number) => {
      const positions = matchPositionsRef.current;
      if (positions.length === 0) return;
      const wrappedIndex = ((index % positions.length) + positions.length) % positions.length;
      const match = positions[wrappedIndex];
      currentActiveMatch = match;
      props.editor?.chain().focus().setTextSelection({ from: match.from, to: match.to }).scrollIntoView().run();
      setCurrentMatch(wrappedIndex);
    },
    [props.editor]
  );

  if (!open) return null;

  return (
    <div className="in-doc-search-panel">
      <Search size={13} className="in-doc-search-icon" />
      <input
        className="in-doc-search-input"
        value={query}
        autoFocus
        placeholder="在当前文档中搜索..."
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            goToMatch(currentMatch + 1);
          } else if (e.key === "Escape") {
            onClose();
          }
        }}
      />
      <span className="in-doc-search-count">
        {matchCount > 0 ? `${currentMatch + 1}/${matchCount}` : query ? "0/0" : ""}
      </span>
      <button type="button" className="in-doc-search-nav" onClick={() => goToMatch(currentMatch - 1)} title="上一个">
        <ChevronUp size={13} />
      </button>
      <button type="button" className="in-doc-search-nav" onClick={() => goToMatch(currentMatch + 1)} title="下一个">
        <ChevronDown size={13} />
      </button>
      <button type="button" className="in-doc-search-close" onClick={onClose} title="关闭">
        <X size={13} />
      </button>
    </div>
  );
}
