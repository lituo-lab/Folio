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
import type { Extensions } from "@tiptap/core";
import { CalloutBlock, InlineTag } from "./calloutAndTags";
import { FolioCodeBlock } from "./codeBlock";
import { DocLink } from "./docLink";
import { DrawioBlock } from "./drawioBlock";
import { FileAttachmentBlock } from "./fileAttachment";
import { Footnote } from "./footnote";
import { InlineImage } from "./inlineImage";
import { MathBlock, MathInline } from "./math";
import { FolioIndentAndTab } from "./tabIndent";
import { FolioSubscript, FolioSuperscript } from "./subSuperScript";
import { FolioTableCell, FolioTableHeader } from "./tableExtensions";
import { ToggleBlock } from "./toggleBlock";
import { VideoBlock } from "./videoBlock";

export interface ReadonlyExtensionsOptions {
  getDocId: () => string;
  onFocusFootnote?: (id: string) => void;
}

export function createReadonlyExtensions(options: ReadonlyExtensionsOptions): Extensions {
  return [
    StarterKit.configure({ heading: { levels: [1, 2, 3, 4] }, codeBlock: false }),
    FolioCodeBlock,
    Underline,
    FolioSubscript,
    FolioSuperscript,
    TextStyle,
    Color,
    Highlight.configure({ multicolor: true }),
    TextAlign.configure({ types: ["heading", "paragraph"] }),
    Link.configure({
      openOnClick: true,
      HTMLAttributes: {
        target: "_blank",
        rel: "noopener noreferrer"
      }
    }),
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
    DrawioBlock.configure({ getDocId: options.getDocId }),
    DocLink,
    Footnote.configure({
      onFocusFootnote: options.onFocusFootnote
    }),
    MathInline,
    MathBlock,
    FolioIndentAndTab
  ];
}
