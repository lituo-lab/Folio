import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Clock, Columns2, Eye, RotateCcw, X } from "lucide-react";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Table from "@tiptap/extension-table";
import TableRow from "@tiptap/extension-table-row";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import Highlight from "@tiptap/extension-highlight";
import TextStyle from "@tiptap/extension-text-style";
import Color from "@tiptap/extension-color";
import Underline from "@tiptap/extension-underline";
import TextAlign from "@tiptap/extension-text-align";
import Link from "@tiptap/extension-link";
import type { DocumentRevisionDetail } from "@folio/shared";
import { CalloutBlock, InlineTag } from "../editor/calloutAndTags";
import { FolioCodeBlock } from "../editor/codeBlock";
import { DocLink } from "../editor/docLink";
import { DrawioBlock } from "../editor/drawioBlock";
import { Footnote } from "../editor/footnote";
import { InlineImage } from "../editor/inlineImage";
import { MathBlock, MathInline } from "../editor/math";
import { FolioIndentAndTab } from "../editor/tabIndent";
import { FolioSubscript, FolioSuperscript } from "../editor/subSuperScript";
import { FolioTableCell, FolioTableHeader } from "../editor/tableExtensions";
import { ToggleBlock } from "../editor/toggleBlock";
import { FileAttachmentBlock } from "../editor/fileAttachment";
import { VideoBlock } from "../editor/videoBlock";

interface SnapshotPreviewModalProps {
  docId: string;
  revision: DocumentRevisionDetail | null;
  currentMarkdown?: string;
  restoring: boolean;
  canEdit?: boolean;
  onClose: () => void;
  onRestore: (hash: string, shortHash: string) => Promise<void>;
}

interface DiffRow {
  leftLine: number | null;
  leftText: string;
  rightLine: number | null;
  rightText: string;
  kind: "same" | "del" | "add" | "change";
  hunkIndex?: number;
}

interface RawDiffOp {
  type: "same" | "del" | "add";
  text: string;
}

function diffSliceMyers(a: string[], aStart: number, aEnd: number, b: string[], bStart: number, bEnd: number): RawDiffOp[] {
  const m = aEnd - aStart;
  const n = bEnd - bStart;
  if (m === 0) {
    return b.slice(bStart, bEnd).map((text) => ({ type: "add", text }));
  }
  if (n === 0) {
    return a.slice(aStart, aEnd).map((text) => ({ type: "del", text }));
  }
  const maxD = m + n;
  if (maxD > 6000) {
    const fallback: RawDiffOp[] = [];
    for (let k = aStart; k < aEnd; k += 1) fallback.push({ type: "del", text: a[k] });
    for (let k = bStart; k < bEnd; k += 1) fallback.push({ type: "add", text: b[k] });
    return fallback;
  }
  const offset = maxD;
  const v = new Int32Array(2 * maxD + 1);
  const trace: Int32Array[] = [];
  let foundD = -1;
  for (let d = 0; d <= maxD; d += 1) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
        x = v[offset + k + 1];
      } else {
        x = v[offset + k - 1] + 1;
      }
      let y = x - k;
      while (x < m && y < n && a[aStart + x] === b[bStart + y]) {
        x += 1;
        y += 1;
      }
      v[offset + k] = x;
      if (x >= m && y >= n) {
        foundD = d;
        break;
      }
    }
    if (foundD >= 0) break;
  }
  if (foundD < 0) {
    return [
      ...a.slice(aStart, aEnd).map((text) => ({ type: "del" as const, text })),
      ...b.slice(bStart, bEnd).map((text) => ({ type: "add" as const, text }))
    ];
  }

  const opsReversed: RawDiffOp[] = [];
  let x = m;
  let y = n;
  for (let d = foundD; d > 0; d -= 1) {
    const prevV = trace[d];
    const k = x - y;
    const prevK =
      k === -d || (k !== d && prevV[offset + k - 1] < prevV[offset + k + 1]) ? k + 1 : k - 1;
    const prevX = prevV[offset + prevK];
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      opsReversed.push({ type: "same", text: a[aStart + x - 1] });
      x -= 1;
      y -= 1;
    }
    if (x === prevX) {
      opsReversed.push({ type: "add", text: b[bStart + y - 1] });
      y -= 1;
    } else {
      opsReversed.push({ type: "del", text: a[aStart + x - 1] });
      x -= 1;
    }
  }
  while (x > 0 && y > 0) {
    opsReversed.push({ type: "same", text: a[aStart + x - 1] });
    x -= 1;
    y -= 1;
  }
  opsReversed.reverse();
  return opsReversed;
}

function diffPatience(a: string[], aStart: number, aEnd: number, b: string[], bStart: number, bEnd: number): RawDiffOp[] {
  const prefixOps: RawDiffOp[] = [];
  const suffixOps: RawDiffOp[] = [];
  while (aStart < aEnd && bStart < bEnd && a[aStart] === b[bStart]) {
    prefixOps.push({ type: "same", text: a[aStart] });
    aStart += 1;
    bStart += 1;
  }
  while (aStart < aEnd && bStart < bEnd && a[aEnd - 1] === b[bEnd - 1]) {
    suffixOps.push({ type: "same", text: a[aEnd - 1] });
    aEnd -= 1;
    bEnd -= 1;
  }
  suffixOps.reverse();

  if (aStart === aEnd || bStart === bEnd) {
    return [
      ...prefixOps,
      ...diffSliceMyers(a, aStart, aEnd, b, bStart, bEnd),
      ...suffixOps
    ];
  }

  // Find unique common lines (Patience anchors) so large insertions never desync the rest of the doc
  const countA = new Map<string, number>();
  const posA = new Map<string, number>();
  for (let i = aStart; i < aEnd; i += 1) {
    const line = a[i];
    countA.set(line, (countA.get(line) ?? 0) + 1);
    posA.set(line, i);
  }
  const countB = new Map<string, number>();
  const posB = new Map<string, number>();
  for (let j = bStart; j < bEnd; j += 1) {
    const line = b[j];
    countB.set(line, (countB.get(line) ?? 0) + 1);
    posB.set(line, j);
  }
  const pairs: Array<{ ai: number; bi: number }> = [];
  for (let i = aStart; i < aEnd; i += 1) {
    const line = a[i];
    if (countA.get(line) === 1 && countB.get(line) === 1) {
      pairs.push({ ai: posA.get(line)!, bi: posB.get(line)! });
    }
  }
  if (pairs.length === 0) {
    return [
      ...prefixOps,
      ...diffSliceMyers(a, aStart, aEnd, b, bStart, bEnd),
      ...suffixOps
    ];
  }
  // Longest increasing subsequence on bi
  const tails: number[] = [];
  const prevIdx = new Int32Array(pairs.length).fill(-1);
  for (let idx = 0; idx < pairs.length; idx += 1) {
    const bi = pairs[idx].bi;
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairs[tails[mid]].bi < bi) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prevIdx[idx] = tails[lo - 1];
    tails[lo] = idx;
  }
  const anchors: Array<{ ai: number; bi: number }> = [];
  let cursor = tails.length > 0 ? tails[tails.length - 1] : -1;
  while (cursor >= 0) {
    anchors.push(pairs[cursor]);
    cursor = prevIdx[cursor];
  }
  anchors.reverse();

  const midOps: RawDiffOp[] = [];
  let curA = aStart;
  let curB = bStart;
  for (const anchor of anchors) {
    if (curA < anchor.ai || curB < anchor.bi) {
      midOps.push(...diffSliceMyers(a, curA, anchor.ai, b, curB, anchor.bi));
    }
    midOps.push({ type: "same", text: a[anchor.ai] });
    curA = anchor.ai + 1;
    curB = anchor.bi + 1;
  }
  if (curA < aEnd || curB < bEnd) {
    midOps.push(...diffSliceMyers(a, curA, aEnd, b, curB, bEnd));
  }
  return [...prefixOps, ...midOps, ...suffixOps];
}

function computeSideBySideDiff(oldText: string, newText: string): {
  rows: DiffRow[];
  addedCount: number;
  removedCount: number;
  hunkCount: number;
} {
  const a = oldText.replace(/\r\n/g, "\n").split("\n");
  const b = newText.replace(/\r\n/g, "\n").split("\n");
  const rows: DiffRow[] = [];
  let addedCount = 0;
  let removedCount = 0;
  let hunkCount = 0;
  const ops = diffPatience(a, 0, a.length, b, 0, b.length);

  let leftCursor = 0;
  let rightCursor = 0;
  let idx = 0;
  while (idx < ops.length) {
    const op = ops[idx];
    if (op.type === "same") {
      leftCursor += 1;
      rightCursor += 1;
      rows.push({
        leftLine: leftCursor,
        leftText: op.text,
        rightLine: rightCursor,
        rightText: op.text,
        kind: "same"
      });
      idx += 1;
      continue;
    }
    const currentHunk = hunkCount;
    hunkCount += 1;
    const dels: string[] = [];
    const adds: string[] = [];
    while (idx < ops.length && ops[idx].type !== "same") {
      if (ops[idx].type === "del") dels.push(ops[idx].text);
      else adds.push(ops[idx].text);
      idx += 1;
    }
    const pairCount = Math.max(dels.length, adds.length);
    for (let k = 0; k < pairCount; k += 1) {
      const hasDel = k < dels.length;
      const hasAdd = k < adds.length;
      if (hasDel) {
        leftCursor += 1;
        removedCount += 1;
      }
      if (hasAdd) {
        rightCursor += 1;
        addedCount += 1;
      }
      rows.push({
        leftLine: hasDel ? leftCursor : null,
        leftText: hasDel ? dels[k] : "",
        rightLine: hasAdd ? rightCursor : null,
        rightText: hasAdd ? adds[k] : "",
        kind: hasDel && hasAdd ? "change" : hasDel ? "del" : "add",
        hunkIndex: k === 0 ? currentHunk : undefined
      });
    }
  }
  return { rows, addedCount, removedCount, hunkCount };
}

function formatFullTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString("zh-CN");
  } catch {
    return iso;
  }
}

export function SnapshotPreviewModal(props: SnapshotPreviewModalProps) {
  const { docId, revision, currentMarkdown = "", restoring, canEdit = true, onClose, onRestore } = props;
  const [viewMode, setViewMode] = useState<"preview" | "diff">("preview");
  const [onlyChanges, setOnlyChanges] = useState(false);
  const [activeHunk, setActiveHunk] = useState(0);
  const diffTableRef = useRef<HTMLDivElement | null>(null);

  const diffResult = useMemo(() => {
    if (!revision) return { rows: [], addedCount: 0, removedCount: 0, hunkCount: 0 };
    return computeSideBySideDiff(revision.markdown || "", currentMarkdown || "");
  }, [revision, currentMarkdown]);

  const visibleDiffRows = useMemo(() => {
    if (!onlyChanges) return diffResult.rows;
    return diffResult.rows.filter((r) => r.kind !== "same");
  }, [diffResult.rows, onlyChanges]);

  useEffect(() => {
    setActiveHunk(0);
  }, [revision?.hash, viewMode, onlyChanges]);

  useEffect(() => {
    if (!revision) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [revision, onClose]);

  const jumpToHunk = (nextHunk: number) => {
    if (diffResult.hunkCount === 0) return;
    const wrapped = (nextHunk + diffResult.hunkCount) % diffResult.hunkCount;
    setActiveHunk(wrapped);
    const el = diffTableRef.current?.querySelector<HTMLElement>(`[data-diff-hunk="${wrapped}"]`);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const previewEditor = useEditor(
    {
      editable: false,
      extensions: [
        StarterKit.configure({
          heading: { levels: [1, 2, 3, 4] },
          codeBlock: false
        }),
        FolioCodeBlock,
        Underline,
        FolioSubscript,
        FolioSuperscript,
        TextStyle,
        Color,
        Highlight.configure({ multicolor: true }),
        TextAlign.configure({ types: ["heading", "paragraph"] }),
        Link.configure({ openOnClick: true }),
        Table.configure({ resizable: false }),
        TableRow,
        FolioTableHeader,
        FolioTableCell,
        TaskList,
        TaskItem.configure({ nested: true }),
        CalloutBlock,
        ToggleBlock,
        InlineTag,
        InlineImage,
        VideoBlock,
        FileAttachmentBlock,
        DrawioBlock.configure({ getDocId: () => docId }),
        DocLink,
        Footnote,
        MathInline,
        MathBlock,
        FolioIndentAndTab
      ],
      content: revision?.content ?? { type: "doc", content: [{ type: "paragraph" }] }
    },
    [revision?.hash]
  );

  if (!revision) {
    return null;
  }

  return (
    <div className="modal-backdrop snapshot-backdrop" onClick={onClose}>
      <div className="snapshot-modal" onClick={(event) => event.stopPropagation()}>
        <div className="snapshot-modal-header">
          <div className="snapshot-header-meta">
            <span className="snapshot-badge">
              <Clock size={12} />
              历史快照 · {revision.shortHash}
            </span>
            {revision.label && <span className="snapshot-label-pill">🏷️ {revision.label}</span>}
            <span className="snapshot-time-text">
              {formatFullTime(revision.date)} · 作者：{revision.author}
            </span>
          </div>
          <div className="snapshot-header-actions">
            <div className="snapshot-view-switch" role="tablist" aria-label="快照视图切换">
              <button
                type="button"
                className={viewMode === "preview" ? "active" : ""}
                onClick={() => setViewMode("preview")}
              >
                <Eye size={12} />
                <span>完整预览</span>
              </button>
              <button
                type="button"
                className={viewMode === "diff" ? "active" : ""}
                onClick={() => setViewMode("diff")}
              >
                <Columns2 size={12} />
                <span>并排对比 ({diffResult.addedCount + diffResult.removedCount})</span>
              </button>
            </div>
            {canEdit && (
            <button
              type="button"
              className="popover-btn primary"
              disabled={restoring}
              onClick={() => void onRestore(revision.hash, revision.shortHash)}
            >
              <RotateCcw size={12} />
              <span>{restoring ? "回滚中..." : "恢复为此版本"}</span>
            </button>
            )}
            <button type="button" className="folio-icon-btn" onClick={onClose} aria-label="关闭快照预览">
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="snapshot-modal-subbar">
          <span>
            提交说明：{revision.message}
            {viewMode === "diff"
              ? ` · 相对当前版本：+${diffResult.addedCount} 行 / -${diffResult.removedCount} 行`
              : "（只读模式预览当时完整排版，不影响当前正在编辑的内容）"}
          </span>
          {viewMode === "diff" && (
            <div className="snapshot-diff-controls">
              {diffResult.hunkCount > 0 && (
                <div className="snapshot-hunk-nav">
                  <button
                    type="button"
                    className="snapshot-hunk-btn"
                    title="上一处差异"
                    onClick={() => jumpToHunk(activeHunk - 1)}
                  >
                    <ChevronUp size={13} />
                    <span>上一处</span>
                  </button>
                  <span className="snapshot-hunk-count">
                    {activeHunk + 1} / {diffResult.hunkCount}
                  </span>
                  <button
                    type="button"
                    className="snapshot-hunk-btn"
                    title="下一处差异"
                    onClick={() => jumpToHunk(activeHunk + 1)}
                  >
                    <span>下一处</span>
                    <ChevronDown size={13} />
                  </button>
                </div>
              )}
              <label className="snapshot-diff-filter">
                <input
                  type="checkbox"
                  checked={onlyChanges}
                  onChange={(e) => setOnlyChanges(e.target.checked)}
                />
                <span>仅看差异行</span>
              </label>
            </div>
          )}
        </div>

        <div className="snapshot-modal-body">
          {viewMode === "diff" ? (
            <div className="snapshot-diff-wrap">
              <div className="snapshot-diff-head">
                <span>历史快照 ({revision.shortHash})</span>
                <span>当前最新版本</span>
              </div>
              {visibleDiffRows.length === 0 ? (
                <div className="rail-empty" style={{ padding: 24, textAlign: "center" }}>
                  该快照与当前版本内容完全一致
                </div>
              ) : (
                <div className="snapshot-diff-table" ref={diffTableRef}>
                  {visibleDiffRows.map((row, idx) => (
                    <div
                      key={idx}
                      data-diff-hunk={row.hunkIndex}
                      className={`diff-row kind-${row.kind} ${row.hunkIndex === activeHunk ? "is-active-hunk" : ""}`}
                    >
                      <div className={`diff-cell left ${row.kind === "del" || row.kind === "change" ? "is-del" : ""}`}>
                        <span className="diff-ln">{row.leftLine ?? ""}</span>
                        <span className="diff-code">{row.leftText || " "}</span>
                      </div>
                      <div className={`diff-cell right ${row.kind === "add" || row.kind === "change" ? "is-add" : ""}`}>
                        <span className="diff-ln">{row.rightLine ?? ""}</span>
                        <span className="diff-code">{row.rightText || " "}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="paper-container snapshot-paper">
              <h1 className="snapshot-doc-title">{revision.title || "未命名文档"}</h1>
              {revision.content ? (
                <EditorContent editor={previewEditor} className="folio-prosemirror" />
              ) : (
                <pre className="markdown-preview">{revision.markdown}</pre>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
