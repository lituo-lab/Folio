import { generateJSON } from "@tiptap/core";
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
import type { ProseMirrorNode } from "@folio/shared";
import { CalloutBlock, InlineTag } from "./calloutAndTags";
import { FolioCodeBlock } from "./codeBlock";
import { DocLink } from "./docLink";
import { DrawioBlock } from "./drawioBlock";
import { FileAttachmentBlock } from "./fileAttachment";
import { Footnote } from "./footnote";
import { InlineImage } from "./inlineImage";
import { convertMarkdownToEditorHtml } from "./markdownPaste";
import { MathBlock, MathInline } from "./math";
import { FolioTableCell, FolioTableHeader } from "./tableExtensions";
import { ToggleBlock } from "./toggleBlock";
import { VideoBlock } from "./videoBlock";

const PARSE_EXTENSIONS = [
  StarterKit.configure({
    heading: { levels: [1, 2, 3, 4] },
    codeBlock: false
  }),
  FolioCodeBlock,
  Underline,
  TextStyle,
  Color,
  Highlight.configure({ multicolor: true }),
  TextAlign.configure({ types: ["heading", "paragraph"] }),
  Link,
  Table,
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
  DrawioBlock,
  DocLink,
  Footnote,
  MathInline,
  MathBlock
];

export function parseMarkdownFileToDocument(
  rawMarkdown: string,
  fileName: string
): { title: string; content: ProseMirrorNode } {
  const normalized = rawMarkdown.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  let extractedTitle = fileName.replace(/\.(md|markdown|txt)$/i, "").trim() || "导入文档";
  let bodyMarkdown = normalized;

  const firstNonEmptyIdx = lines.findIndex((line) => line.trim().length > 0);
  if (firstNonEmptyIdx >= 0) {
    const h1Match = lines[firstNonEmptyIdx].match(/^#\s+(.+?)\s*$/);
    if (h1Match) {
      extractedTitle = h1Match[1].trim() || extractedTitle;
      bodyMarkdown = lines.slice(firstNonEmptyIdx + 1).join("\n").trimStart();
    }
  }

  const html = convertMarkdownToEditorHtml(bodyMarkdown || " ");
  const parsed = generateJSON(html, PARSE_EXTENSIONS) as ProseMirrorNode;
  const content: ProseMirrorNode =
    parsed?.type === "doc" && Array.isArray(parsed.content) && parsed.content.length > 0
      ? parsed
      : { type: "doc", content: [{ type: "paragraph" }] };

  return { title: extractedTitle, content };
}
