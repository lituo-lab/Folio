import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { CommentThread } from "@folio/shared";

export const FolioCommentHighlightKey = new PluginKey("folioCommentHighlight");

export interface CommentHighlightOptions {
  getThreads: () => CommentThread[];
  getActiveThreadId: () => string | null;
  onSelectThread?: (threadId: string) => void;
}

export type CommentAnchorStatus = "matched" | "changed" | "ambiguous";

export interface ResolvedCommentAnchor {
  status: CommentAnchorStatus;
  from?: number;
  to?: number;
}

interface TextSegment {
  pos: number;
  text: string;
}

function collectDocText(doc: Parameters<typeof DecorationSet.create>[0]): {
  fullText: string;
  indexToPos: number[];
} {
  const segments: TextSegment[] = [];
  let prevBlockEnd = false;
  doc.descendants((node, pos) => {
    if (node.isText && node.text) {
      if (prevBlockEnd && segments.length > 0) {
        segments.push({ pos: -1, text: "\n" });
      }
      prevBlockEnd = false;
      segments.push({ pos, text: node.text });
    } else if (node.isBlock && segments.length > 0) {
      prevBlockEnd = true;
    }
  });
  let fullText = "";
  const indexToPos: number[] = [];
  for (const seg of segments) {
    for (let i = 0; i < seg.text.length; i += 1) {
      fullText += seg.text[i];
      indexToPos.push(seg.pos < 0 ? -1 : seg.pos + i);
    }
  }
  return { fullText, indexToPos };
}

function scoreContextMatch(
  fullText: string,
  hitIndex: number,
  quoteLen: number,
  prefix: string,
  suffix: string
): number {
  let score = 0;
  if (prefix) {
    const actualBefore = fullText.slice(Math.max(0, hitIndex - prefix.length), hitIndex);
    if (actualBefore === prefix) {
      score += prefix.length * 3;
    } else {
      let suffixOverlap = 0;
      for (
        let k = 1;
        k <= Math.min(actualBefore.length, prefix.length);
        k += 1
      ) {
        if (actualBefore[actualBefore.length - k] === prefix[prefix.length - k]) {
          suffixOverlap += 1;
        } else {
          break;
        }
      }
      score += suffixOverlap * 2;
    }
  }
  if (suffix) {
    const afterStart = hitIndex + quoteLen;
    const actualAfter = fullText.slice(afterStart, afterStart + suffix.length);
    if (actualAfter === suffix) {
      score += suffix.length * 3;
    } else {
      let prefixOverlap = 0;
      for (let k = 0; k < Math.min(actualAfter.length, suffix.length); k += 1) {
        if (actualAfter[k] === suffix[k]) {
          prefixOverlap += 1;
        } else {
          break;
        }
      }
      score += prefixOverlap * 2;
    }
  }
  return score;
}

export function resolveCommentAnchors(
  doc: Parameters<typeof DecorationSet.create>[0],
  threads: CommentThread[]
): Map<string, ResolvedCommentAnchor> {
  const result = new Map<string, ResolvedCommentAnchor>();
  if (threads.length === 0) return result;
  const { fullText, indexToPos } = collectDocText(doc);

  for (const thread of threads) {
    const quote = thread.anchor.quote.trim();
    if (!quote) {
      result.set(thread.id, { status: "changed" });
      continue;
    }
    const from = thread.anchor.from;
    const to = thread.anchor.to;
    if (
      typeof from === "number" &&
      typeof to === "number" &&
      from >= 1 &&
      to > from &&
      to <= doc.content.size
    ) {
      const sliceText = doc.textBetween(from, to, "\n").trim();
      if (sliceText === quote) {
        result.set(thread.id, { status: "matched", from, to });
        continue;
      }
    }

    const hits: Array<{ idx: number; from: number; to: number }> = [];
    let searchFrom = 0;
    while (searchFrom <= fullText.length - quote.length) {
      const idx = fullText.indexOf(quote, searchFrom);
      if (idx < 0) break;
      const startPos = indexToPos[idx];
      const endPos = indexToPos[idx + quote.length - 1];
      if (startPos > 0 && endPos >= startPos) {
        hits.push({ idx, from: startPos, to: endPos + 1 });
      }
      searchFrom = idx + Math.max(1, quote.length);
    }

    if (hits.length === 0) {
      result.set(thread.id, { status: "changed" });
      continue;
    }
    if (hits.length === 1) {
      result.set(thread.id, { status: "matched", from: hits[0].from, to: hits[0].to });
      continue;
    }

    const prefix = (thread.anchor.prefix ?? "").trim();
    const suffix = (thread.anchor.suffix ?? "").trim();
    if (!prefix && !suffix) {
      result.set(thread.id, { status: "ambiguous" });
      continue;
    }
    const scored = hits
      .map((hit) => ({
        ...hit,
        score: scoreContextMatch(fullText, hit.idx, quote.length, prefix, suffix)
      }))
      .sort((a, b) => b.score - a.score);

    if (scored[0].score > 0 && scored[0].score > (scored[1]?.score ?? 0)) {
      result.set(thread.id, { status: "matched", from: scored[0].from, to: scored[0].to });
    } else {
      result.set(thread.id, { status: "ambiguous" });
    }
  }
  return result;
}

function buildDecorations(
  doc: Parameters<typeof DecorationSet.create>[0],
  threads: CommentThread[],
  activeThreadId: string | null
): DecorationSet {
  const openThreads = threads.filter(
    (t) => (t.status === "open" || t.id === activeThreadId) && t.anchor.quote.trim().length > 0
  );
  if (openThreads.length === 0) {
    return DecorationSet.empty;
  }
  const resolved = resolveCommentAnchors(doc, openThreads);
  const decorations: Decoration[] = [];

  for (const thread of openThreads) {
    const hit = resolved.get(thread.id);
    if (!hit || hit.status !== "matched" || typeof hit.from !== "number" || typeof hit.to !== "number") {
      continue;
    }
    const className =
      thread.id === activeThreadId
        ? "folio-comment-anchor is-active"
        : thread.kind === "question"
          ? "folio-comment-anchor is-question"
          : "folio-comment-anchor";
    decorations.push(
      Decoration.inline(hit.from, hit.to, {
        class: className,
        "data-comment-thread-id": thread.id
      })
    );
  }

  return DecorationSet.create(doc, decorations);
}

export const FolioCommentHighlights = Extension.create<CommentHighlightOptions>({
  name: "folioCommentHighlights",

  addOptions() {
    return {
      getThreads: () => [],
      getActiveThreadId: () => null,
      onSelectThread: undefined
    };
  },

  addProseMirrorPlugins() {
    const options = this.options;
    return [
      new Plugin({
        key: FolioCommentHighlightKey,
        props: {
          decorations: (state) => {
            return buildDecorations(state.doc, options.getThreads(), options.getActiveThreadId());
          },
          handleClick: (_view, _pos, event) => {
            const target = event.target as HTMLElement | null;
            const anchorEl = target?.closest?.("[data-comment-thread-id]") as HTMLElement | null;
            const threadId = anchorEl?.getAttribute("data-comment-thread-id");
            if (threadId && options.onSelectThread) {
              options.onSelectThread(threadId);
              return true;
            }
            return false;
          }
        }
      })
    ];
  }
});
