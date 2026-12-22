import type { ReactElement } from "react";

const ICON_PROPS = {
  width: 16,
  height: 16,
  viewBox: "0 0 16 16",
  fill: "none",
  "aria-hidden": true as const
};

/** 主工具栏：18×18 满幅纤细线性图标（与 B/I/U 视觉等大，干净利落） */
const MAIN_ICON_PROPS = {
  width: 16,
  height: 16,
  viewBox: "0 0 18 18",
  fill: "none",
  "aria-hidden": true as const
};

/** 撤销 */
export function FormatUndoIcon(): ReactElement {
  return (
    <svg {...MAIN_ICON_PROPS}>
      <path d="M5.6 5.4L2.6 8.2L5.6 11" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3.1 8.2H11.2C13.6 8.2 15.2 9.7 15.2 11.7C15.2 13.5 13.7 14.8 11.5 14.8H8.4" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  );
}

/** 重做 */
export function FormatRedoIcon(): ReactElement {
  return (
    <svg {...MAIN_ICON_PROPS}>
      <path d="M12.4 5.4L15.4 8.2L12.4 11" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M14.9 8.2H6.8C4.4 8.2 2.8 9.7 2.8 11.7C2.8 13.5 4.3 14.8 6.5 14.8H9.6" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  );
}

/** 清除文字样式（倾斜橡皮擦 + 底线） */
export function FormatClearIcon(): ReactElement {
  return (
    <svg {...MAIN_ICON_PROPS}>
      <path d="M9.6 3.2L15.1 8.7C15.6 9.2 15.6 10 15.1 10.5L10.9 14.7H6.2L2.9 11.4C2.4 10.9 2.4 10.1 2.9 9.6L8 4.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M8.8 3.7L14.6 9.5M6.1 6.4L11.9 12.2M5.5 14.7H15.4" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  );
}

/** 加粗 B */
export function FormatBoldIcon(): ReactElement {
  return (
    <svg {...MAIN_ICON_PROPS}>
      <path d="M5.4 3.8H10C11.6 3.8 12.7 4.8 12.7 6.2C12.7 7.3 12 8.1 10.9 8.5C12.3 8.9 13.2 9.9 13.2 11.3C13.2 13 11.8 14.2 9.9 14.2H5.4V3.8Z" stroke="currentColor" strokeWidth="1.38" strokeLinejoin="round" />
      <path d="M5.8 8.8H10.3" stroke="currentColor" strokeWidth="1.38" strokeLinecap="round" />
    </svg>
  );
}

/** 斜体 I */
export function FormatItalicIcon(): ReactElement {
  return (
    <svg {...MAIN_ICON_PROPS}>
      <path d="M7.8 3.9H12.8M5.2 14.1H10.2M10.4 4.1L7.6 13.9" stroke="currentColor" strokeWidth="1.28" strokeLinecap="round" />
    </svg>
  );
}

/** 下划线 U */
export function FormatUnderlineIcon(): ReactElement {
  return (
    <svg {...MAIN_ICON_PROPS}>
      <path d="M5.4 3.8V8.6C5.4 10.6 7 12 9 12C11 12 12.6 10.6 12.6 8.6V3.8" stroke="currentColor" strokeWidth="1.28" strokeLinecap="round" />
      <path d="M4.6 14.5H13.4" stroke="currentColor" strokeWidth="1.28" strokeLinecap="round" />
    </svg>
  );
}

/** 删除线 S */
export function FormatStrikeIcon(): ReactElement {
  return (
    <svg {...MAIN_ICON_PROPS}>
      <path d="M12.3 6C12 4.6 10.7 3.8 9 3.8C7.1 3.8 5.8 4.8 5.8 6.2C5.8 7.5 6.9 8.2 9 8.7C11.2 9.2 12.4 10 12.4 11.6C12.4 13.2 11 14.2 8.9 14.2C7 14.2 5.7 13.3 5.4 12" stroke="currentColor" strokeWidth="1.28" strokeLinecap="round" />
      <path d="M3.6 9H14.4" stroke="currentColor" strokeWidth="1.28" strokeLinecap="round" />
    </svg>
  );
}

/** 行内代码 <> */
export function FormatInlineCodeIcon(): ReactElement {
  return (
    <svg {...MAIN_ICON_PROPS}>
      <path d="M6.6 5.2L2.8 9L6.6 12.8M11.4 5.2L15.2 9L11.4 12.8" stroke="currentColor" strokeWidth="1.28" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** 上标 X² */
export function FormatSuperscriptIcon(): ReactElement {
  return (
    <svg {...MAIN_ICON_PROPS}>
      <path d="M3.2 5.4L9.8 14.4M9.8 5.4L3.2 14.4" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
      <text x="11.2" y="8.2" fill="currentColor" fontSize="6.6" fontWeight="500" fontFamily="-apple-system, BlinkMacSystemFont, sans-serif">2</text>
    </svg>
  );
}

/** 下标 X₂ */
export function FormatSubscriptIcon(): ReactElement {
  return (
    <svg {...MAIN_ICON_PROPS}>
      <path d="M3.2 4.2L9.8 13.2M9.8 4.2L3.2 13.2" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
      <text x="11.2" y="15.4" fill="currentColor" fontSize="6.6" fontWeight="500" fontFamily="-apple-system, BlinkMacSystemFont, sans-serif">2</text>
    </svg>
  );
}

/** 文字颜色 A + 底部色条 */
export function FormatTextColorIcon({ color }: { color: string }): ReactElement {
  return (
    <svg {...MAIN_ICON_PROPS}>
      <path d="M4.6 12.6L9 3L13.4 12.6M6 9.8H12" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="3.2" y="14.6" width="11.6" height="1.9" rx="0.6" fill={color} />
    </svg>
  );
}

/** 背景高亮荧光笔 + 底部色条 */
export function FormatHighlightIcon({ color }: { color: string }): ReactElement {
  return (
    <svg {...MAIN_ICON_PROPS}>
      <path d="M10.4 2.8L14.4 6.8L8.4 12.8L4.4 8.8L10.4 2.8Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
      <path d="M4.4 8.8L3.2 12.6L6.8 11.4" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="3.2" y="14.6" width="11.6" height="1.9" rx="0.6" fill={color} />
    </svg>
  );
}

/** 左对齐（四条长短交错水平线） */
export function FormatAlignLeftIcon(): ReactElement {
  return (
    <svg {...MAIN_ICON_PROPS}>
      <path d="M2.5 4H15.5M2.5 7.3H11.5M2.5 10.6H15.5M2.5 13.9H11.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  );
}

/** 居中对齐 */
export function FormatAlignCenterIcon(): ReactElement {
  return (
    <svg {...MAIN_ICON_PROPS}>
      <path d="M2.5 4H15.5M4.5 7.3H13.5M2.5 10.6H15.5M4.5 13.9H13.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  );
}

/** 右对齐 */
export function FormatAlignRightIcon(): ReactElement {
  return (
    <svg {...MAIN_ICON_PROPS}>
      <path d="M2.5 4H15.5M6.5 7.3H15.5M2.5 10.6H15.5M6.5 13.9H15.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  );
}

/** 无序列表（三个实心圆点 + 三条长横线） */
export function FormatBulletListIcon(): ReactElement {
  return (
    <svg {...MAIN_ICON_PROPS}>
      <circle cx="3.4" cy="3.2" r="1.15" fill="currentColor" />
      <circle cx="3.4" cy="9" r="1.15" fill="currentColor" />
      <circle cx="3.4" cy="14.8" r="1.15" fill="currentColor" />
      <path d="M6.8 3.2H15.5M6.8 9H15.5M6.8 14.8H15.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  );
}

/** 有序列表（1 / 2 / 3 清晰数字 + 三条长横线） */
export function FormatOrderedListIcon(): ReactElement {
  return (
    <svg {...MAIN_ICON_PROPS}>
      <text x="1.7" y="4.9" fill="currentColor" fontSize="5.5" fontWeight="600" fontFamily="-apple-system, BlinkMacSystemFont, sans-serif">1</text>
      <text x="1.7" y="10.7" fill="currentColor" fontSize="5.5" fontWeight="600" fontFamily="-apple-system, BlinkMacSystemFont, sans-serif">2</text>
      <text x="1.7" y="16.5" fill="currentColor" fontSize="5.5" fontWeight="600" fontFamily="-apple-system, BlinkMacSystemFont, sans-serif">3</text>
      <path d="M6.8 3.2H15.5M6.8 9H15.5M6.8 14.8H15.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  );
}

/** 待办清单（圆角方框 + 清晰对勾） */
export function FormatTaskListIcon(): ReactElement {
  return (
    <svg {...MAIN_ICON_PROPS}>
      <rect x="2.5" y="2.5" width="13" height="13" rx="2.4" stroke="currentColor" strokeWidth="1.35" />
      <path d="M5.6 9.1L8 11.4L12.5 6.7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** 表格（3×3 圆角细格，极简表格入口） */
export function FormatTableGridIcon(): ReactElement {
  return (
    <svg {...MAIN_ICON_PROPS}>
      <rect x="2.4" y="2.6" width="13.2" height="12.8" rx="2.2" stroke="currentColor" strokeWidth="1.35" />
      <path d="M2.6 6.9H15.4M2.6 11.1H15.4M6.9 2.8V15.2M11.1 2.8V15.2" stroke="currentColor" strokeWidth="1.15" />
    </svg>
  );
}

/** 引用块（轻盈双引号/竖线横线组合） */
export function FormatQuoteIcon(): ReactElement {
  return (
    <svg {...MAIN_ICON_PROPS}>
      <path d="M3.2 4.2V13.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M6.8 5.2H15M6.8 9H15M6.8 12.8H12.2" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  );
}

/** 上方插入行（纤细线性风格） */
export function TableAddRowBeforeIcon(): ReactElement {
  return (
    <svg {...ICON_PROPS}>
      <rect x="7.2" y="2.6" width="6.2" height="2" rx="0.5" fill="currentColor" />
      <path d="M5.4 3.6H2.5M2.5 3.6L3.9 2.3M2.5 3.6L3.9 4.9" stroke="currentColor" strokeWidth="1.05" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M2.8 8H12.2V12.8H2.8" stroke="currentColor" strokeWidth="1.05" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M2.8 10.4H12.2" stroke="currentColor" strokeWidth="1.0" strokeLinecap="round" />
    </svg>
  );
}

/** 下方插入行 */
export function TableAddRowAfterIcon(): ReactElement {
  return (
    <svg {...ICON_PROPS}>
      <path d="M2.8 3.2H12.2V8H2.8" stroke="currentColor" strokeWidth="1.05" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M2.8 5.6H12.2" stroke="currentColor" strokeWidth="1.0" strokeLinecap="round" />
      <rect x="7.2" y="11.4" width="6.2" height="2" rx="0.5" fill="currentColor" />
      <path d="M5.4 12.4H2.5M2.5 12.4L3.9 11.1M2.5 12.4L3.9 13.7" stroke="currentColor" strokeWidth="1.05" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** 删除当前行 */
export function TableDeleteRowIcon(): ReactElement {
  return (
    <svg {...ICON_PROPS}>
      <path d="M2.8 3.1H8.4V5.5" stroke="currentColor" strokeWidth="1.05" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="2.5" y="7" width="6.6" height="2" rx="0.5" fill="currentColor" />
      <path d="M2.8 12.9H8.4V10.5" stroke="currentColor" strokeWidth="1.05" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M11.3 6.7L13.9 9.3M13.9 6.7L11.3 9.3" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" />
    </svg>
  );
}

/** 左侧插入列 */
export function TableAddColBeforeIcon(): ReactElement {
  return (
    <svg {...ICON_PROPS}>
      <rect x="2.6" y="7.2" width="2" height="6.2" rx="0.5" fill="currentColor" />
      <path d="M3.6 5.4V2.5M3.6 2.5L2.3 3.9M3.6 2.5L4.9 3.9" stroke="currentColor" strokeWidth="1.05" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M8 2.8V12.2H12.8V2.8" stroke="currentColor" strokeWidth="1.05" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M10.4 2.8V12.2" stroke="currentColor" strokeWidth="1.0" strokeLinecap="round" />
    </svg>
  );
}

/** 右侧插入列 */
export function TableAddColAfterIcon(): ReactElement {
  return (
    <svg {...ICON_PROPS}>
      <path d="M3.2 2.8V12.2H8V2.8" stroke="currentColor" strokeWidth="1.05" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M5.6 2.8V12.2" stroke="currentColor" strokeWidth="1.0" strokeLinecap="round" />
      <rect x="11.4" y="7.2" width="2" height="6.2" rx="0.5" fill="currentColor" />
      <path d="M12.4 5.4V2.5M12.4 2.5L11.1 3.9M12.4 2.5L13.7 3.9" stroke="currentColor" strokeWidth="1.05" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** 删除当前列 */
export function TableDeleteColIcon(): ReactElement {
  return (
    <svg {...ICON_PROPS}>
      <path d="M3.1 2.8V8.4H5.5" stroke="currentColor" strokeWidth="1.05" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="7" y="2.5" width="2" height="6.6" rx="0.5" fill="currentColor" />
      <path d="M12.9 2.8V8.4H10.5" stroke="currentColor" strokeWidth="1.05" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M6.7 11.3L9.3 13.9M9.3 11.3L6.7 13.9" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" />
    </svg>
  );
}

/** 合并单元格 */
export function TableMergeCellsIcon(): ReactElement {
  return (
    <svg {...ICON_PROPS}>
      <path d="M5.4 2.8H3.4C2.9 2.8 2.5 3.2 2.5 3.7V12.3C2.5 12.8 2.9 13.2 3.4 13.2H5.4" stroke="currentColor" strokeWidth="1.05" strokeLinecap="round" />
      <path d="M10.6 2.8H12.6C13.1 2.8 13.5 3.2 13.5 3.7V12.3C13.5 12.8 13.1 13.2 12.6 13.2H10.6" stroke="currentColor" strokeWidth="1.05" strokeLinecap="round" />
      <path d="M4.3 8H6.9M6.9 8L5.6 6.7M6.9 8L5.6 9.3" stroke="currentColor" strokeWidth="1.05" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M11.7 8H9.1M9.1 8L10.4 6.7M9.1 8L10.4 9.3" stroke="currentColor" strokeWidth="1.05" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** 拆分单元格 */
export function TableSplitCellIcon(): ReactElement {
  return (
    <svg {...ICON_PROPS}>
      <path d="M5.3 2.8H6.2C6.7 2.8 7.1 3.2 7.1 3.7V12.3C7.1 12.8 6.7 13.2 6.2 13.2H5.3" stroke="currentColor" strokeWidth="1.05" strokeLinecap="round" />
      <path d="M10.7 2.8H9.8C9.3 2.8 8.9 3.2 8.9 3.7V12.3C8.9 12.8 9.3 13.2 9.8 13.2H10.7" stroke="currentColor" strokeWidth="1.05" strokeLinecap="round" />
      <path d="M5.2 8H2.4M2.4 8L3.7 6.7M2.4 8L3.7 9.3" stroke="currentColor" strokeWidth="1.05" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M10.8 8H13.6M13.6 8L12.3 6.7M13.6 8L12.3 9.3" stroke="currentColor" strokeWidth="1.05" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** 顶部对齐 */
export function TableVAlignTopIcon(): ReactElement {
  return (
    <svg {...ICON_PROPS}>
      <path d="M2.8 3.2H13.2" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" />
      <path d="M8 13.2V5.8M8 5.8L5.9 7.9M8 5.8L10.1 7.9" stroke="currentColor" strokeWidth="1.05" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** 垂直居中对齐（固定作为对齐入口图标） */
export function TableVAlignMiddleIcon(): ReactElement {
  return (
    <svg {...ICON_PROPS}>
      <path d="M2.8 8H13.2" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" />
      <path d="M8 2.4V5.9M8 5.9L6.3 4.3M8 5.9L9.7 4.3" stroke="currentColor" strokeWidth="1.05" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M8 13.6V10.1M8 10.1L6.3 11.7M8 10.1L9.7 11.7" stroke="currentColor" strokeWidth="1.05" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** 底部对齐 */
export function TableVAlignBottomIcon(): ReactElement {
  return (
    <svg {...ICON_PROPS}>
      <path d="M8 2.8V10.2M8 10.2L5.9 8.1M8 10.2L10.1 8.1" stroke="currentColor" strokeWidth="1.05" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M2.8 12.8H13.2" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" />
    </svg>
  );
}

/** 标题行开关 */
export function TableHeaderRowIcon(): ReactElement {
  return (
    <svg {...ICON_PROPS}>
      <rect x="2.4" y="2.6" width="11.2" height="10.8" rx="1.4" stroke="currentColor" strokeWidth="1.05" />
      <path d="M2.7 3.7C2.7 3.2 3.1 2.8 3.6 2.8H12.4C12.9 2.8 13.3 3.2 13.3 3.7V5.7H2.7V3.7Z" fill="currentColor" />
      <path d="M2.6 9.6H13.4M6.2 5.7V13.2M9.8 5.7V13.2" stroke="currentColor" strokeWidth="0.95" />
    </svg>
  );
}

/** 标题列开关 */
export function TableHeaderColIcon(): ReactElement {
  return (
    <svg {...ICON_PROPS}>
      <rect x="2.4" y="2.6" width="11.2" height="10.8" rx="1.4" stroke="currentColor" strokeWidth="1.05" />
      <path d="M3.6 2.8H5.7V13.2H3.6C3.1 13.2 2.7 12.8 2.7 12.3V3.7C2.7 3.2 3.1 2.8 3.6 2.8Z" fill="currentColor" />
      <path d="M9.6 2.6V13.4M5.7 6.2H13.2M5.7 9.8H13.2" stroke="currentColor" strokeWidth="0.95" />
    </svg>
  );
}
