import type { Editor } from "@tiptap/react";
import { useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRightSquare,
  FileCode2,
  Film,
  ImagePlus,
  Info,
  Minus,
  PaintBucket,
  Paperclip,
  Plus,
  Sigma,
  StickyNote,
  Table2,
  Tag,
  Trash2,
  Workflow
} from "lucide-react";
import {
  FormatAlignCenterIcon,
  FormatAlignLeftIcon,
  FormatAlignRightIcon,
  FormatBoldIcon,
  FormatBulletListIcon,
  FormatClearIcon,
  FormatHighlightIcon,
  FormatInlineCodeIcon,
  FormatItalicIcon,
  FormatOrderedListIcon,
  FormatQuoteIcon,
  FormatRedoIcon,
  FormatStrikeIcon,
  FormatSubscriptIcon,
  FormatSuperscriptIcon,
  FormatTableGridIcon,
  FormatTaskListIcon,
  FormatTextColorIcon,
  FormatUnderlineIcon,
  FormatUndoIcon,
  TableAddColAfterIcon,
  TableAddColBeforeIcon,
  TableAddRowAfterIcon,
  TableAddRowBeforeIcon,
  TableDeleteColIcon,
  TableDeleteRowIcon,
  TableHeaderColIcon,
  TableHeaderRowIcon,
  TableMergeCellsIcon,
  TableSplitCellIcon,
  TableVAlignBottomIcon,
  TableVAlignMiddleIcon,
  TableVAlignTopIcon
} from "./ToolbarIcons";
import type { CellVerticalAlign } from "../editor/tableExtensions";

interface EditorToolbarProps {
  editor: Editor;
  uploadingAsset: boolean;
  onPickImage: () => void;
  onPickVideo: () => void;
  onPickFile: () => void;
  onInsertFootnote: () => void;
  onInsertDrawio: () => void;
}

const TEXT_COLOR_ROWS = [
  // 中性灰阶 + 经典主色（纯黑 / 灰阶 / 纯红 / 橙 / 绿 / 蓝 / 紫 / 玫红）
  [
    { value: "#111827", label: "纯黑", hex: "#111827" },
    { value: "#4b5563", label: "深灰", hex: "#4b5563" },
    { value: "#8c959f", label: "中灰", hex: "#8c959f" },
    { value: "#dc2626", label: "纯红", hex: "#dc2626" },
    { value: "#ea580c", label: "橙红", hex: "#ea580c" },
    { value: "#d97706", label: "琥珀", hex: "#d97706" },
    { value: "#059669", label: "翠绿", hex: "#059669" },
    { value: "#0d9488", label: "青绿", hex: "#0d9488" },
    { value: "#2563eb", label: "宝蓝", hex: "#2563eb" },
    { value: "#7c3aed", label: "紫罗兰", hex: "#7c3aed" }
  ],
  // 柔和浅色与沉稳深色补充
  [
    { value: "#991b1b", label: "暗红", hex: "#991b1b" },
    { value: "#9a3412", label: "深棕", hex: "#9a3412" },
    { value: "#a16207", label: "深黄", hex: "#a16207" },
    { value: "#166534", label: "深绿", hex: "#166534" },
    { value: "#115e59", label: "深青", hex: "#115e59" },
    { value: "#1d4ed8", label: "深蓝", hex: "#1d4ed8" },
    { value: "#4338ca", label: "靛蓝", hex: "#4338ca" },
    { value: "#6d28d9", label: "深紫", hex: "#6d28d9" },
    { value: "#be185d", label: "玫红", hex: "#be185d" },
    { value: "#64748b", label: "石板灰", hex: "#64748b" }
  ]
];

const HIGHLIGHT_COLOR_ROWS = [
  // 第一排：极淡柔和系（低饱和浅色系，长文阅读最舒服）
  [
    { value: "#f3f4f6", label: "极浅灰", hex: "#e5e7eb" },
    { value: "#fef2f2", label: "极浅红", hex: "#fee2e2" },
    { value: "#fff7ed", label: "极浅橙", hex: "#ffedd5" },
    { value: "#fefce8", label: "极浅黄", hex: "#fef9c3" },
    { value: "#ecfdf5", label: "极浅绿", hex: "#d1fae5" },
    { value: "#f0fdfa", label: "极浅青", hex: "#ccfbf1" },
    { value: "#eff6ff", label: "极浅蓝", hex: "#dbeafe" },
    { value: "#eef2ff", label: "极浅靛", hex: "#e0e7ff" },
    { value: "#f5f3ff", label: "极浅紫", hex: "#ede9fe" },
    { value: "#fdf2f8", label: "极浅粉", hex: "#fce7f3" }
  ],
  // 第二排：明快浅色系（重点标注最常用）
  [
    { value: "#e5e7eb", label: "浅灰", hex: "#d1d5db" },
    { value: "#fecaca", label: "浅红", hex: "#fecaca" },
    { value: "#fed7aa", label: "浅橙", hex: "#fed7aa" },
    { value: "#fef08a", label: "浅黄", hex: "#fef08a" },
    { value: "#bbf7d0", label: "浅绿", hex: "#bbf7d0" },
    { value: "#99f6e4", label: "浅青", hex: "#99f6e4" },
    { value: "#bfdbfe", label: "浅蓝", hex: "#bfdbfe" },
    { value: "#c7d2fe", label: "浅靛", hex: "#c7d2fe" },
    { value: "#ddd6fe", label: "浅紫", hex: "#ddd6fe" },
    { value: "#fbcfe8", label: "浅粉", hex: "#fbcfe8" }
  ],
  // 第三排：鲜明提醒 + 常用纯深强调（纯黑 / 纯红）
  [
    { value: "#111827", label: "纯黑底", hex: "#111827" },
    { value: "#dc2626", label: "纯红底", hex: "#dc2626" },
    { value: "#fb923c", label: "亮橙", hex: "#fb923c" },
    { value: "#fde047", label: "亮黄", hex: "#fde047" },
    { value: "#4ade80", label: "亮绿", hex: "#4ade80" },
    { value: "#2dd4bf", label: "亮青", hex: "#2dd4bf" },
    { value: "#60a5fa", label: "亮蓝", hex: "#60a5fa" },
    { value: "#818cf8", label: "亮靛", hex: "#818cf8" },
    { value: "#c084fc", label: "亮紫", hex: "#c084fc" },
    { value: "#f472b6", label: "亮粉", hex: "#f472b6" }
  ]
];

const TABLE_CELL_COLOR_ROWS = [
  // 极浅底色（表格大面积填色最协调）
  [
    { value: "#f3f4f6", label: "浅灰", hex: "#e5e7eb" },
    { value: "#fef2f2", label: "浅红", hex: "#fee2e2" },
    { value: "#fff7ed", label: "浅橙", hex: "#ffedd5" },
    { value: "#fefce8", label: "浅黄", hex: "#fef9c3" },
    { value: "#ecfdf5", label: "浅绿", hex: "#d1fae5" },
    { value: "#f0fdfa", label: "浅青", hex: "#ccfbf1" },
    { value: "#eff6ff", label: "浅蓝", hex: "#bfdbfe" },
    { value: "#f5f3ff", label: "浅紫", hex: "#ede9fe" }
  ],
  // 进阶柔和底色 + 强调底色
  [
    { value: "#e5e7eb", label: "中浅灰", hex: "#d1d5db" },
    { value: "#fee2e2", label: "柔红", hex: "#fecaca" },
    { value: "#ffedd5", label: "柔橙", hex: "#fed7aa" },
    { value: "#fef3c7", label: "柔黄", hex: "#fde68a" },
    { value: "#d1fae5", label: "柔绿", hex: "#a7f3d0" },
    { value: "#dbeafe", label: "柔蓝", hex: "#93c5fd" },
    { value: "#ede9fe", label: "柔紫", hex: "#c4b5fd" },
    { value: "#fce7f3", label: "柔粉", hex: "#f9a8d4" }
  ]
];

type OpenMenu =
  | null
  | "magic"
  | "heading"
  | "table"
  | "color"
  | "highlight"
  | "script"
  | "align"
  | "valign"
  | "tableBg";

export function EditorToolbar(props: EditorToolbarProps) {
  const {
    editor,
    uploadingAsset,
    onPickImage,
    onPickVideo,
    onPickFile,
    onInsertFootnote,
    onInsertDrawio
  } = props;
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);
  const [hoverTable, setHoverTable] = useState<{ rows: number; cols: number }>({ rows: 3, cols: 3 });
  const [, setSelectionTick] = useState(0);
  const barRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let rafId: number | null = null;
    const bump = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        setSelectionTick((tick) => tick + 1);
      });
    };
    editor.on("selectionUpdate", bump);
    editor.on("transaction", bump);
    return () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      editor.off("selectionUpdate", bump);
      editor.off("transaction", bump);
    };
  }, [editor]);

  useEffect(() => {
    if (!openMenu) {
      return;
    }
    const handleClickOutside = (event: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(event.target as Node)) {
        setOpenMenu(null);
      }
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpenMenu(null);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKey);
    };
  }, [openMenu]);

  const toggleMenu = (target: OpenMenu) => {
    setOpenMenu((prev) => (prev === target ? null : target));
  };

  const btn = (
    tip: string,
    onClick: () => void,
    icon: React.ReactNode,
    active = false,
    disabled = false
  ) => (
    <button
      type="button"
      className={`folio-mini-btn ${active ? "active" : ""}`}
      data-tip={tip}
      aria-label={tip}
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {icon}
    </button>
  );

  const currentColor = String(editor.getAttributes("textStyle").color ?? "");
  const isHighlightActive = editor.isActive("highlight");
  const currentHighlight = isHighlightActive ? String(editor.getAttributes("highlight").color ?? "") : "";
  const selectedInlineImage =
    editor.isActive("inlineImage")
      ? (editor.getAttributes("inlineImage") as { align?: "inline" | "left" | "center" | "right" })
      : null;
  const currentAlign: "left" | "center" | "right" = selectedInlineImage
    ? selectedInlineImage.align === "center"
      ? "center"
      : selectedInlineImage.align === "right"
        ? "right"
        : "left"
    : editor.isActive({ textAlign: "center" })
      ? "center"
      : editor.isActive({ textAlign: "right" })
        ? "right"
        : "left";

  const applyAlignment = (nextAlign: "left" | "center" | "right") => {
    if (editor.isActive("inlineImage")) {
      editor
        .chain()
        .focus()
        .updateAttributes("inlineImage", { align: nextAlign })
        .setTextAlign(nextAlign)
        .run();
    } else {
      editor.chain().focus().setTextAlign(nextAlign).run();
    }
    setOpenMenu(null);
  };

  const currentHeadingLabel = editor.isActive("heading", { level: 1 })
    ? "标题 1"
    : editor.isActive("heading", { level: 2 })
      ? "标题 2"
      : editor.isActive("heading", { level: 3 })
        ? "标题 3"
        : editor.isActive("heading", { level: 4 })
          ? "标题 4"
          : "正文";

  const insertTableGrid = (rows: number, cols: number) => {
    editor.chain().focus().insertTable({ rows, cols, withHeaderRow: true }).run();
    setOpenMenu(null);
  };

  const runMagic = (fn: () => void) => {
    setOpenMenu(null);
    fn();
  };

  return (
    <div className="folio-top-formatbar" ref={barRef}>
      <div className="folio-formatbar-inner">
        <div className="folio-formatbar-center">
        {btn("撤销", () => editor.chain().focus().undo().run(), <FormatUndoIcon />, false, !editor.can().undo())}
        {btn("重做", () => editor.chain().focus().redo().run(), <FormatRedoIcon />, false, !editor.can().redo())}
        {btn(
          "清除格式",
          () => editor.chain().focus().unsetAllMarks().clearNodes().run(),
          <FormatClearIcon />
        )}

        <span className="folio-toolbar-sep" />

        {/* 正文/标题级联下拉 */}
        <div className="folio-dropdown-anchor">
          <button
            type="button"
            className={`folio-compact-select ${openMenu === "heading" ? "active" : ""}`}
            data-tip="标题层级"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => toggleMenu("heading")}
          >
            <span>{currentHeadingLabel}</span>
            <ChevronDown size={12} />
          </button>
          {openMenu === "heading" && (
            <div className="folio-simple-menu">
              <button
                type="button"
                className={!editor.isActive("heading") ? "active" : ""}
                onClick={() => {
                  editor.chain().focus().setParagraph().run();
                  setOpenMenu(null);
                }}
              >
                <span>正文</span>
                <small>⌥⌘0</small>
              </button>
              {([1, 2, 3, 4] as const).map((level) => (
                <button
                  key={level}
                  type="button"
                  className={editor.isActive("heading", { level }) ? "active" : ""}
                  onClick={() => {
                    editor.chain().focus().toggleHeading({ level }).run();
                    setOpenMenu(null);
                  }}
                >
                  <span className={`menu-h${level}`}>标题 {level}</span>
                  <small>H{level}</small>
                </button>
              ))}
            </div>
          )}
        </div>

        <span className="folio-toolbar-sep" />

        {btn("加粗", () => editor.chain().focus().toggleBold().run(), <FormatBoldIcon />, editor.isActive("bold"))}
        {btn("斜体", () => editor.chain().focus().toggleItalic().run(), <FormatItalicIcon />, editor.isActive("italic"))}
        {btn("下划线", () => editor.chain().focus().toggleUnderline().run(), <FormatUnderlineIcon />, editor.isActive("underline"))}
        {btn("删除线", () => editor.chain().focus().toggleStrike().run(), <FormatStrikeIcon />, editor.isActive("strike"))}
        {btn("行内代码", () => editor.chain().focus().toggleCode().run(), <FormatInlineCodeIcon />, editor.isActive("code"))}

        {/* 上标 / 下标合并下拉 */}
        <div className="folio-dropdown-anchor">
          <button
            type="button"
            className={`folio-mini-btn folio-split-btn ${
              openMenu === "script" || editor.isActive("superscript") || editor.isActive("subscript")
                ? "active"
                : ""
            }`}
            data-tip="上标 / 下标"
            aria-label="上标 / 下标"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => toggleMenu("script")}
          >
            {editor.isActive("subscript") ? (
              <FormatSubscriptIcon />
            ) : (
              <FormatSuperscriptIcon />
            )}
            <ChevronDown size={10} />
          </button>
          {openMenu === "script" && (
            <div className="folio-simple-menu">
              <button
                type="button"
                className={editor.isActive("superscript") ? "active" : ""}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  editor.chain().focus().toggleSuperscript().run();
                  setOpenMenu(null);
                }}
              >
                <span>上标</span>
                <FormatSuperscriptIcon />
              </button>
              <button
                type="button"
                className={editor.isActive("subscript") ? "active" : ""}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  editor.chain().focus().toggleSubscript().run();
                  setOpenMenu(null);
                }}
              >
                <span>下标</span>
                <FormatSubscriptIcon />
              </button>
            </div>
          )}
        </div>

        {/* 文字颜色下拉 */}
        <div className="folio-dropdown-anchor">
          <button
            type="button"
            className={`folio-mini-btn folio-split-btn ${openMenu === "color" || Boolean(currentColor) ? "active" : ""}`}
            data-tip="文字颜色"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => toggleMenu("color")}
          >
            <FormatTextColorIcon color={currentColor || "rgba(17, 25, 37, 0.78)"} />
            <ChevronDown size={10} />
          </button>
          {openMenu === "color" && (
            <div className="folio-color-popover folio-palette-popover">
              <div className="color-pop-title">文字颜色</div>
              <div className="folio-palette-rows">
                {TEXT_COLOR_ROWS.map((row, rowIndex) => (
                  <div key={rowIndex} className="color-swatch-grid">
                    {row.map((item) => (
                      <button
                        key={item.label}
                        type="button"
                        className={`color-swatch-item ${currentColor === item.value ? "active" : ""}`}
                        title={item.label}
                        style={{ backgroundColor: item.hex }}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          editor.chain().focus().setColor(item.value).run();
                          setOpenMenu(null);
                        }}
                      />
                    ))}
                  </div>
                ))}
              </div>
              <button
                type="button"
                className="folio-palette-reset-btn"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  editor.chain().focus().unsetColor().run();
                  setOpenMenu(null);
                }}
              >
                <span className="folio-palette-reset-box" />
                <span>恢复默认</span>
              </button>
            </div>
          )}
        </div>

        {/* 背景高亮下拉 */}
        <div className="folio-dropdown-anchor">
          <button
            type="button"
            className={`folio-mini-btn folio-split-btn ${openMenu === "highlight" || isHighlightActive ? "active" : ""}`}
            data-tip="背景高亮"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => toggleMenu("highlight")}
          >
            <FormatHighlightIcon color={currentHighlight || "rgba(17, 25, 37, 0.26)"} />
            <ChevronDown size={10} />
          </button>
          {openMenu === "highlight" && (
            <div className="folio-color-popover folio-palette-popover">
              <div className="color-pop-title">背景高亮</div>
              <div className="folio-palette-rows">
                {HIGHLIGHT_COLOR_ROWS.map((row, rowIndex) => (
                  <div key={rowIndex} className="color-swatch-grid">
                    {row.map((item) => (
                      <button
                        key={item.label}
                        type="button"
                        className={`color-swatch-item ${currentHighlight === item.value ? "active" : ""}`}
                        title={item.label}
                        style={{ backgroundColor: item.hex }}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          editor.chain().focus().setHighlight({ color: item.value }).run();
                          setOpenMenu(null);
                        }}
                      />
                    ))}
                  </div>
                ))}
              </div>
              <button
                type="button"
                className="folio-palette-reset-btn"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  editor.chain().focus().unsetHighlight().run();
                  setOpenMenu(null);
                }}
              >
                <span className="folio-palette-reset-box" />
                <span>恢复默认</span>
              </button>
            </div>
          )}
        </div>

        {/* 对齐方式（紧跟上下标/高亮后，同时作用于段落与图片） */}
        <div className="folio-dropdown-anchor">
          <button
            type="button"
            className={`folio-mini-btn folio-split-btn ${
              openMenu === "align" || currentAlign !== "left" ? "active" : ""
            }`}
            data-tip="对齐方式"
            aria-label="对齐方式"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => toggleMenu("align")}
          >
            {currentAlign === "center" ? (
              <FormatAlignCenterIcon />
            ) : currentAlign === "right" ? (
              <FormatAlignRightIcon />
            ) : (
              <FormatAlignLeftIcon />
            )}
            <ChevronDown size={10} />
          </button>
          {openMenu === "align" && (
            <div className="folio-simple-menu">
              <button
                type="button"
                className={currentAlign === "left" ? "active" : ""}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => applyAlignment("left")}
              >
                <span>左对齐</span>
                <FormatAlignLeftIcon />
              </button>
              <button
                type="button"
                className={currentAlign === "center" ? "active" : ""}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => applyAlignment("center")}
              >
                <span>居中对齐</span>
                <FormatAlignCenterIcon />
              </button>
              <button
                type="button"
                className={currentAlign === "right" ? "active" : ""}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => applyAlignment("right")}
              >
                <span>右对齐</span>
                <FormatAlignRightIcon />
              </button>
            </div>
          )}
        </div>

        <span className="folio-toolbar-sep" />

        {/* 无序列表 / 有序列表 / 待办清单（18px 满幅清晰图标，大热区） */}
        {btn("无序列表", () => editor.chain().focus().toggleBulletList().run(), <FormatBulletListIcon />, editor.isActive("bulletList"))}
        {btn("有序列表", () => editor.chain().focus().toggleOrderedList().run(), <FormatOrderedListIcon />, editor.isActive("orderedList"))}
        {btn("待办清单", () => editor.chain().focus().toggleTaskList().run(), <FormatTaskListIcon />, editor.isActive("taskList"))}

        {/* 网格选行列插入表格 */}
        <div className="folio-dropdown-anchor">
          <button
            type="button"
            className={`folio-mini-btn folio-split-btn ${openMenu === "table" || editor.isActive("table") ? "active" : ""}`}
            data-tip="表格"
            aria-label="表格"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => toggleMenu("table")}
          >
            <FormatTableGridIcon />
            <ChevronDown size={10} />
          </button>
          {openMenu === "table" && (
            <div className="folio-table-picker">
              <div className="table-picker-title">
                插入 {hoverTable.rows} × {hoverTable.cols} 表格
              </div>
              <div className="table-picker-grid">
                {Array.from({ length: 6 }, (_, rIndex) =>
                  Array.from({ length: 6 }, (_, cIndex) => {
                    const r = rIndex + 1;
                    const c = cIndex + 1;
                    const active = r <= hoverTable.rows && c <= hoverTable.cols;
                    return (
                      <button
                        key={`${r}-${c}`}
                        type="button"
                        className={`table-picker-cell ${active ? "active" : ""}`}
                        onMouseEnter={() => setHoverTable({ rows: r, cols: c })}
                        onClick={() => insertTableGrid(r, c)}
                        aria-label={`${r}行${c}列`}
                      />
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>

        {btn("引用", () => editor.chain().focus().toggleBlockquote().run(), <FormatQuoteIcon />, editor.isActive("blockquote"))}

        <span className="folio-toolbar-sep" />

        {/* 插入菜单紧跟工具组收拢居中 */}
        <div className="folio-dropdown-anchor folio-magic-right">
          <button
            type="button"
            className={`folio-magic-btn ${openMenu === "magic" ? "active" : ""}`}
            data-tip="插入"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => toggleMenu("magic")}
          >
            <Plus size={14.5} strokeWidth={1.6} />
            <span>插入</span>
            <ChevronDown size={11} />
          </button>

          {openMenu === "magic" && (
            <div className="folio-insert-menu folio-magic-popover-right" role="menu" aria-label="插入菜单">
              <div className="folio-insert-group-label">常用</div>
              <button type="button" className="folio-insert-row" onClick={() => runMagic(onPickImage)}>
                <ImagePlus size={15} strokeWidth={1.6} />
                <span className="folio-insert-row-label">{uploadingAsset ? "上传中..." : "图片"}</span>
              </button>
              <button type="button" className="folio-insert-row" onClick={() => insertTableGrid(3, 3)}>
                <Table2 size={15} strokeWidth={1.6} />
                <span className="folio-insert-row-label">表格</span>
              </button>
              <button
                type="button"
                className="folio-insert-row"
                onClick={() => runMagic(() => editor.chain().focus().toggleCodeBlock().run())}
              >
                <FileCode2 size={15} strokeWidth={1.6} />
                <span className="folio-insert-row-label">代码块</span>
                <span className="folio-insert-row-hint">```</span>
              </button>
              <button
                type="button"
                className="folio-insert-row"
                onClick={() =>
                  runMagic(() =>
                    editor.chain().focus().insertContent({ type: "mathBlock", attrs: { latex: "" } }).run()
                  )
                }
              >
                <Sigma size={15} strokeWidth={1.6} />
                <span className="folio-insert-row-label">公式块</span>
                <span className="folio-insert-row-hint">$$</span>
              </button>
              <button type="button" className="folio-insert-row" onClick={() => runMagic(onInsertDrawio)}>
                <Workflow size={15} strokeWidth={1.6} />
                <span className="folio-insert-row-label">流程图（DrawIO）</span>
              </button>

              <div className="folio-insert-divider" />
              <div className="folio-insert-group-label">媒体与附件</div>
              <button type="button" className="folio-insert-row" onClick={() => runMagic(onPickFile)}>
                <Paperclip size={15} strokeWidth={1.6} />
                <span className="folio-insert-row-label">文件附件</span>
              </button>
              <button type="button" className="folio-insert-row" onClick={() => runMagic(onPickVideo)}>
                <Film size={15} strokeWidth={1.6} />
                <span className="folio-insert-row-label">视频</span>
              </button>

              <div className="folio-insert-divider" />
              <div className="folio-insert-group-label">布局与注释</div>
              <button
                type="button"
                className="folio-insert-row"
                onClick={() =>
                  runMagic(() =>
                    editor
                      .chain()
                      .focus()
                      .insertContent({
                        type: "callout",
                        attrs: { variant: "info" },
                        content: [{ type: "paragraph", content: [{ type: "text", text: "输入提示内容..." }] }]
                      })
                      .run()
                  )
                }
              >
                <Info size={15} strokeWidth={1.6} />
                <span className="folio-insert-row-label">高亮提示块</span>
              </button>
              <button
                type="button"
                className="folio-insert-row"
                onClick={() =>
                  runMagic(() =>
                    editor
                      .chain()
                      .focus()
                      .insertContent({
                        type: "toggleBlock",
                        attrs: { summary: "折叠标题", open: true },
                        content: [{ type: "paragraph", content: [{ type: "text", text: "补充详情..." }] }]
                      })
                      .run()
                  )
                }
              >
                <ChevronRightSquare size={15} strokeWidth={1.6} />
                <span className="folio-insert-row-label">折叠块</span>
              </button>
              <button type="button" className="folio-insert-row" onClick={() => runMagic(onInsertFootnote)}>
                <StickyNote size={15} strokeWidth={1.6} />
                <span className="folio-insert-row-label">脚注</span>
              </button>
              <button
                type="button"
                className="folio-insert-row"
                onClick={() =>
                  runMagic(() =>
                    editor
                      .chain()
                      .focus()
                      .insertContent([
                        { type: "inlineTag", attrs: { label: "已验证", color: "green" } },
                        { type: "text", text: " " }
                      ])
                      .run()
                  )
                }
              >
                <Tag size={15} strokeWidth={1.6} />
                <span className="folio-insert-row-label">状态标签</span>
              </button>
              <button
                type="button"
                className="folio-insert-row"
                onClick={() => runMagic(() => editor.chain().focus().setHorizontalRule().run())}
              >
                <Minus size={15} strokeWidth={1.6} />
                <span className="folio-insert-row-label">分割线</span>
                <span className="folio-insert-row-hint">---</span>
              </button>
            </div>
          )}
        </div>
        </div>
      </div>

      {/* 进入表格时在主格式条下方丝滑展开第二行「表格专属工具栏」（纯白同色一体化抽屉） */}
      {(() => {
        const inTable = editor.isActive("table");
        const currentVAlign = (editor.getAttributes("tableCell").verticalAlign ||
          editor.getAttributes("tableHeader").verticalAlign ||
          "top") as CellVerticalAlign;
        const currentCellBg =
          (editor.getAttributes("tableCell").backgroundColor as string | null) ||
          (editor.getAttributes("tableHeader").backgroundColor as string | null) ||
          null;
        const applyVAlign = (valign: CellVerticalAlign) => {
          editor.chain().focus().setCellAttribute("verticalAlign", valign).run();
          setOpenMenu(null);
        };
        const applyTableBg = (hex: string | null) => {
          editor.chain().focus().setCellAttribute("backgroundColor", hex).run();
          setOpenMenu(null);
        };

        return (
          <div
            className={`folio-table-subbar-drawer ${inTable ? "is-open" : ""}`}
            aria-hidden={!inTable}
          >
            <div
              className="folio-table-subbar table-floating-bar"
              role="toolbar"
              aria-label="表格工具栏"
            >
              <div className="folio-table-subbar-inner">
              {btn("上方插行", () => editor.chain().focus().addRowBefore().run(), <TableAddRowBeforeIcon />)}
              {btn("下方插行", () => editor.chain().focus().addRowAfter().run(), <TableAddRowAfterIcon />)}
              {btn("删除当前行", () => editor.chain().focus().deleteRow().run(), <TableDeleteRowIcon />)}

              <span className="folio-toolbar-sep" />

              {btn("左侧插列", () => editor.chain().focus().addColumnBefore().run(), <TableAddColBeforeIcon />)}
              {btn("右侧插列", () => editor.chain().focus().addColumnAfter().run(), <TableAddColAfterIcon />)}
              {btn("删除当前列", () => editor.chain().focus().deleteColumn().run(), <TableDeleteColIcon />)}

              <span className="folio-toolbar-sep" />

              {btn("合并单元格", () => editor.chain().focus().mergeCells().run(), <TableMergeCellsIcon />, false, !editor.can().mergeCells())}
              {btn("拆分单元格", () => editor.chain().focus().splitCell().run(), <TableSplitCellIcon />, false, !editor.can().splitCell())}

              <span className="folio-toolbar-sep" />

              {/* 垂直对齐（整合为一个下拉按钮） */}
              <div className="folio-dropdown-anchor">
                <button
                  type="button"
                  className={`folio-mini-btn folio-split-btn folio-dropdown-btn ${openMenu === "valign" ? "active" : ""}`}
                  data-tip="垂直对齐"
                  aria-label="垂直对齐"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => toggleMenu("valign")}
                >
                  <TableVAlignMiddleIcon />
                  <ChevronDown size={10} />
                </button>
                {openMenu === "valign" && (
                  <div className="folio-simple-menu folio-valign-menu" role="menu">
                    <button
                      type="button"
                      className={currentVAlign === "top" ? "active" : ""}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => applyVAlign("top")}
                    >
                      <TableVAlignTopIcon />
                      <span>顶部对齐</span>
                    </button>
                    <button
                      type="button"
                      className={currentVAlign === "middle" ? "active" : ""}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => applyVAlign("middle")}
                    >
                      <TableVAlignMiddleIcon />
                      <span>居中对齐</span>
                    </button>
                    <button
                      type="button"
                      className={currentVAlign === "bottom" ? "active" : ""}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => applyVAlign("bottom")}
                    >
                      <TableVAlignBottomIcon />
                      <span>底部对齐</span>
                    </button>
                  </div>
                )}
              </div>

              <span className="folio-toolbar-sep" />

              {/* 标题行 / 标题列开关 */}
              {btn("切换标题行", () => editor.chain().focus().toggleHeaderRow().run(), <TableHeaderRowIcon />)}
              {btn("切换标题列", () => editor.chain().focus().toggleHeaderColumn().run(), <TableHeaderColIcon />)}

              <span className="folio-toolbar-sep" />

              {/* 底色（给当前选中单元格涂色，多选一整行/列直接整片涂色） */}
              <div className="folio-dropdown-anchor">
                <button
                  type="button"
                  className={`folio-mini-btn folio-split-btn folio-dropdown-btn folio-paint-btn ${openMenu === "tableBg" ? "active" : ""}`}
                  data-tip="填充底色（可拖选多格或整行）"
                  aria-label="表格底色"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => toggleMenu("tableBg")}
                >
                  <span className="folio-paint-icon-wrap">
                    <PaintBucket size={14} strokeWidth={1.5} />
                    <span
                      className="folio-paint-bar"
                      style={{ backgroundColor: currentCellBg || "#262b33" }}
                    />
                  </span>
                  <ChevronDown size={10} />
                </button>
                {openMenu === "tableBg" && (
                  <div className="folio-color-popover folio-palette-popover folio-table-bg-popover">
                    <div className="color-pop-title">背景填充色</div>
                    <div className="folio-palette-rows">
                      {TABLE_CELL_COLOR_ROWS.map((row, rowIndex) => (
                        <div key={rowIndex} className="color-swatch-grid">
                          {row.map((item) => (
                            <button
                              key={item.label}
                              type="button"
                              className={`color-swatch-item ${currentCellBg === item.value ? "active" : ""}`}
                              title={item.label}
                              style={{ backgroundColor: item.hex }}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => applyTableBg(item.value)}
                            />
                          ))}
                        </div>
                      ))}
                    </div>
                    <button
                      type="button"
                      className="folio-palette-reset-btn"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => applyTableBg(null)}
                    >
                      <span className="folio-palette-reset-box" />
                      <span>恢复默认</span>
                    </button>
                  </div>
                )}
              </div>

              <span className="folio-toolbar-sep" />

              <button
                type="button"
                className="folio-mini-btn danger"
                data-tip="删除整个表格"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().deleteTable().run()}
              >
                <Trash2 size={14} strokeWidth={1.5} />
              </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
