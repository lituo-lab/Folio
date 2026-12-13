import { Extension, type Editor, type Range } from "@tiptap/core";
import Suggestion, { type SuggestionKeyDownProps, type SuggestionProps } from "@tiptap/suggestion";
import { PluginKey } from "@tiptap/pm/state";

export interface SlashCommandItem {
  id: string;
  title: string;
  subtitle: string;
  keywords: string[];
  badge: string;
  run: (ctx: { editor: Editor; range: Range }) => void;
}

export interface SlashCommandActions {
  onPickImage: () => void;
  onPickVideo: () => void;
  onPickFile: () => void;
  onInsertFootnote: (editor: Editor) => void;
  onInsertDrawio: (editor: Editor) => void;
}

export interface SlashMenuState {
  open: boolean;
  query: string;
  items: SlashCommandItem[];
  selectedIndex: number;
  coords: { top: number; left: number } | null;
  selectItem: (item: SlashCommandItem) => void;
}

export const SLASH_COMMAND_ITEMS: SlashCommandItem[] = [
  {
    id: "h1",
    title: "一级标题",
    subtitle: "大章节标题",
    keywords: ["h1", "heading", "title", "biaoti", "一级", "标题"],
    badge: "H1",
    run: ({ editor, range }) => {
      editor.chain().focus().deleteRange(range).setNode("heading", { level: 1 }).run();
    }
  },
  {
    id: "h2",
    title: "二级标题",
    subtitle: "主要小节标题",
    keywords: ["h2", "heading", "二级", "标题"],
    badge: "H2",
    run: ({ editor, range }) => {
      editor.chain().focus().deleteRange(range).setNode("heading", { level: 2 }).run();
    }
  },
  {
    id: "h3",
    title: "三级标题",
    subtitle: "细分子节标题",
    keywords: ["h3", "heading", "三级", "标题"],
    badge: "H3",
    run: ({ editor, range }) => {
      editor.chain().focus().deleteRange(range).setNode("heading", { level: 3 }).run();
    }
  },
  {
    id: "bulletList",
    title: "无序列表",
    subtitle: "要点清单，支持多层嵌套",
    keywords: ["ul", "bullet", "list", "列表", "无序"],
    badge: "•",
    run: ({ editor, range }) => {
      editor.chain().focus().deleteRange(range).toggleBulletList().run();
    }
  },
  {
    id: "orderedList",
    title: "有序列表",
    subtitle: "带数字序号的步骤清单",
    keywords: ["ol", "ordered", "number", "列表", "有序", "步骤"],
    badge: "1.",
    run: ({ editor, range }) => {
      editor.chain().focus().deleteRange(range).toggleOrderedList().run();
    }
  },
  {
    id: "taskList",
    title: "待办列表",
    subtitle: "可勾选的任务项",
    keywords: ["todo", "task", "check", "待办", "任务"],
    badge: "☑",
    run: ({ editor, range }) => {
      editor.chain().focus().deleteRange(range).toggleTaskList().run();
    }
  },
  {
    id: "table",
    title: "表格",
    subtitle: "插入 3×3 工程数据表（可调列宽）",
    keywords: ["table", "grid", "表格", "数据"],
    badge: "▦",
    run: ({ editor, range }) => {
      editor
        .chain()
        .focus()
        .deleteRange(range)
        .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
        .run();
    }
  },
  {
    id: "codeBlock",
    title: "代码块",
    subtitle: "等宽代码与日志片段",
    keywords: ["code", "pre", "代码", "日志"],
    badge: "</>",
    run: ({ editor, range }) => {
      editor.chain().focus().deleteRange(range).toggleCodeBlock().run();
    }
  },
  {
    id: "blockquote",
    title: "引用块",
    subtitle: "关键结论、说明或摘录",
    keywords: ["quote", "callout", "引用", "注释"],
    badge: "❝",
    run: ({ editor, range }) => {
      editor.chain().focus().deleteRange(range).toggleBlockquote().run();
    }
  },
  {
    id: "divider",
    title: "分割线",
    subtitle: "横向分隔不同段落",
    keywords: ["hr", "divider", "line", "分割线"],
    badge: "—",
    run: ({ editor, range }) => {
      editor.chain().focus().deleteRange(range).setHorizontalRule().run();
    }
  }
];

const slashSuggestionPluginKey = new PluginKey("folioSlashSuggestion");

export function buildSlashCommandItems(actions: SlashCommandActions): SlashCommandItem[] {
  return [
    ...SLASH_COMMAND_ITEMS,
    {
      id: "footnote",
      title: "悬浮脚注",
      subtitle: "插入行内角标与悬浮注释（底部自动编号）",
      keywords: ["footnote", "note", "ref", "脚注", "注释", "角标"],
      badge: "[1]",
      run: ({ editor, range }) => {
        editor.chain().focus().deleteRange(range).run();
        actions.onInsertFootnote(editor);
      }
    },
    {
      id: "image",
      title: "图片（支持并排调宽）",
      subtitle: "选择本地图片落盘到 assets/，可拖右下角调像素宽",
      keywords: ["image", "img", "pic", "photo", "图片", "插图"],
      badge: "IMG",
      run: ({ editor, range }) => {
        editor.chain().focus().deleteRange(range).run();
        actions.onPickImage();
      }
    },
    {
      id: "mathInline",
      title: "行内公式 (LaTeX)",
      subtitle: "行内数学表达式，也可直接输入 $x^2$",
      keywords: ["math", "latex", "formula", "inline", "公式", "行内公式"],
      badge: "∑",
      run: ({ editor, range }) => {
        editor
          .chain()
          .focus()
          .deleteRange(range)
          .insertContent({ type: "mathInline", attrs: { latex: "" } })
          .run();
      }
    },
    {
      id: "mathBlock",
      title: "块级公式 (LaTeX)",
      subtitle: "独立居中展示的公式块，实时渲染预览",
      keywords: ["mathblock", "equation", "latex", "formula", "块级公式", "公式块"],
      badge: "$$",
      run: ({ editor, range }) => {
        editor
          .chain()
          .focus()
          .deleteRange(range)
          .insertContent({ type: "mathBlock", attrs: { latex: "" } })
          .run();
      }
    },
    {
      id: "drawio",
      title: "DrawIO 流程图",
      subtitle: "矢量流程图/架构图，双击画板或 XML 原地编辑",
      keywords: ["drawio", "diagram", "flow", "arch", "画图", "流程图", "架构图"],
      badge: "图",
      run: ({ editor, range }) => {
        editor.chain().focus().deleteRange(range).run();
        actions.onInsertDrawio(editor);
      }
    },
    {
      id: "printExport",
      title: "打印 / 导出 PDF",
      subtitle: "调起浏览器打印对话框，选「另存为 PDF」即可导出",
      keywords: ["print", "pdf", "export", "导出", "打印", "pdf"],
      badge: "🖨",
      run: () => {
        window.print();
      }
    },
    {
      id: "video",
      title: "本地视频 (MP4)",
      subtitle: "上传实验录像到 assets/，支持拖动进度条播放",
      keywords: ["video", "mp4", "movie", "视频", "录像"],
      badge: "▶",
      run: ({ editor, range }) => {
        editor.chain().focus().deleteRange(range).run();
        actions.onPickVideo();
      }
    },
    {
      id: "attachment",
      title: "文件附件 (PDF / ULog / ZIP 等)",
      subtitle: "支持任意格式大文件（最高 2GB），点击下载或在线预览",
      keywords: ["file", "attachment", "pdf", "ulog", "zip", "mat", "文件", "附件", "上传"],
      badge: "📎",
      run: ({ editor, range }) => {
        editor.chain().focus().deleteRange(range).run();
        actions.onPickFile();
      }
    },
    {
      id: "callout",
      title: "高亮提示卡片",
      subtitle: "信息/结论/注意/备忘卡片，点击图标切换样式",
      keywords: ["callout", "tip", "info", "warn", "卡片", "提示", "高亮"],
      badge: "!",
      run: ({ editor, range }) => {
        editor
          .chain()
          .focus()
          .deleteRange(range)
          .insertContent({
            type: "callout",
            attrs: { variant: "info" },
            content: [{ type: "paragraph", content: [{ type: "text", text: "核心结论或提示..." }] }]
          })
          .run();
      }
    },
    {
      id: "toggle",
      title: "折叠块 (Toggle)",
      subtitle: "可展开/收起的详情块，内部支持放文字、表格、代码",
      keywords: ["toggle", "collapse", "details", "fold", "折叠", "展开", "详情"],
      badge: "▸",
      run: ({ editor, range }) => {
        editor
          .chain()
          .focus()
          .deleteRange(range)
          .insertContent({
            type: "toggleBlock",
            attrs: { summary: "点击展开补充细节", open: true },
            content: [{ type: "paragraph", content: [{ type: "text", text: "在此填写补充推导、长日志或附表..." }] }]
          })
          .run();
      }
    },
    {
      id: "inlineTag",
      title: "行内状态标签",
      subtitle: "插入彩色状态胶囊（如：已验证 / 阻塞 / 高优）",
      keywords: ["tag", "badge", "status", "pill", "标签", "状态"],
      badge: "#",
      run: ({ editor, range }) => {
        editor
          .chain()
          .focus()
          .deleteRange(range)
          .insertContent([
            { type: "inlineTag", attrs: { label: "已验证", color: "green" } },
            { type: "text", text: " " }
          ])
          .run();
      }
    }
  ];
}

export function filterSlashItems(items: SlashCommandItem[], query: string): SlashCommandItem[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) {
    return items;
  }
  return items.filter((item) => {
    return (
      item.title.toLowerCase().includes(normalized) ||
      item.subtitle.toLowerCase().includes(normalized) ||
      item.keywords.some((keyword) => keyword.toLowerCase().includes(normalized))
    );
  });
}

export function createSlashCommandExtension(
  onStateChange: (state: SlashMenuState) => void,
  actions: SlashCommandActions
) {
  const allItems = buildSlashCommandItems(actions);
  let activeProps: SuggestionProps<SlashCommandItem> | null = null;
  let selectedIndex = 0;

  const emitState = (open: boolean) => {
    if (!open || !activeProps) {
      onStateChange({
        open: false,
        query: "",
        items: [],
        selectedIndex: 0,
        coords: null,
        selectItem: () => {}
      });
      return;
    }
    const rect = activeProps.clientRect?.();
    const currentProps = activeProps;
    onStateChange({
      open: true,
      query: currentProps.query,
      items: currentProps.items,
      selectedIndex,
      coords: rect ? { top: rect.bottom + 6, left: rect.left } : null,
      selectItem: (item) => {
        currentProps.command(item);
      }
    });
  };

  return Extension.create({
    name: "folioSlashCommand",
    addProseMirrorPlugins() {
      return [
        Suggestion<SlashCommandItem>({
          editor: this.editor,
          pluginKey: slashSuggestionPluginKey,
          char: "/",
          startOfLine: false,
          items: ({ query }) => filterSlashItems(allItems, query),
          command: ({ editor, range, props }) => {
            props.run({ editor, range });
          },
          render: () => ({
            onStart: (props) => {
              activeProps = props;
              selectedIndex = 0;
              emitState(true);
            },
            onUpdate: (props) => {
              activeProps = props;
              if (selectedIndex >= props.items.length) {
                selectedIndex = 0;
              }
              emitState(true);
            },
            onKeyDown: ({ event }: SuggestionKeyDownProps) => {
              if (!activeProps || activeProps.items.length === 0) {
                return false;
              }
              if (event.key === "ArrowDown") {
                event.preventDefault();
                selectedIndex = (selectedIndex + 1) % activeProps.items.length;
                emitState(true);
                return true;
              }
              if (event.key === "ArrowUp") {
                event.preventDefault();
                selectedIndex =
                  (selectedIndex - 1 + activeProps.items.length) % activeProps.items.length;
                emitState(true);
                return true;
              }
              if (event.key === "Enter") {
                event.preventDefault();
                const target = activeProps.items[selectedIndex];
                if (target) {
                  activeProps.command(target);
                }
                return true;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                activeProps = null;
                emitState(false);
                return true;
              }
              return false;
            },
            onExit: () => {
              activeProps = null;
              selectedIndex = 0;
              emitState(false);
            }
          })
        })
      ];
    }
  });
}
