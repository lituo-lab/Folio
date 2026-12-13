import { Keyboard, X } from "lucide-react";

interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

interface ShortcutEntry {
  keys: string[];
  desc: string;
}

interface ShortcutGroup {
  title: string;
  items: ShortcutEntry[];
}

const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: "导航与视图",
    items: [
      { keys: ["⌘", "K"], desc: "全局搜索文档（支持标题 / #编号 / 正文 / 脚注）" },
      { keys: ["⌘", "F"], desc: "当前文档内高亮搜索并跳转" },
      { keys: ["⌘", "\\"], desc: "隐藏 / 展开左侧目录树" },
      { keys: ["⌘ / Ctrl", "E"], desc: "进入编辑模式" },
      { keys: ["Esc", "Esc"], desc: "编辑模式下快速连按两次 Esc 退出编辑" },
      { keys: ["⌘", "/"], desc: "打开 / 关闭快捷键速查面板" }
    ]
  },
  {
    title: "保存与版本快照",
    items: [
      { keys: ["⌘", "S"], desc: "立即保存同步至 doc.json & doc.md" },
      { keys: ["⌘", "S", "S"], desc: "800ms 内连按两次，创建独立 Git 历史快照" },
      { keys: ["⌘", "Z"], desc: "撤销" },
      { keys: ["⇧", "⌘", "Z"], desc: "重做" }
    ]
  },
  {
    title: "快速插入与斜杠命令",
    items: [
      { keys: ["/"], desc: "呼出斜杠命令菜单（表格 / DrawIO / 代码框 / 脚注 / 公式等）" },
      { keys: ["[["], desc: "双链引用站内文档（目标改名后自动同步）" },
      { keys: ["$…$"], desc: "输入行内 LaTeX 公式" },
      { keys: ["$$", "↵"], desc: "空行输入 $$ 回车创建无框块级公式" },
      { keys: ["---", "↵"], desc: "空行输入 --- 回车插入分割线" },
      { keys: ["⌘", "V"], desc: "直接粘贴截图 / 整篇 Markdown / Excel & 飞书表格" }
    ]
  },
  {
    title: "排版、缩进与交互",
    items: [
      { keys: ["Tab"], desc: "列表降级 / 段落缩进 / 代码块插空格 / 表格跳下一格" },
      { keys: ["⇧", "Tab"], desc: "列表升级 / 减少缩进 / 表格跳上一格" },
      { keys: ["⌘", "B / I / U"], desc: "加粗 / 斜体 / 下划线" },
      { keys: ["划词"], desc: "编辑态快速加脚注；浏览态划词后右键可复制或发起评论" },
      { keys: ["右键"], desc: "编辑态对表格/公式/图片/链接/代码块/选区弹出专属菜单（Shift+右键呼出原生菜单）" },
      { keys: ["⋮⋮"], desc: "悬停块左侧：点击打开块级转换/复制/删除菜单，按住拖拽排序" }
    ]
  }
];

export function ShortcutsModal(props: ShortcutsModalProps) {
  const { open, onClose } = props;
  if (!open) {
    return null;
  }

  return (
    <div className="modal-backdrop shortcuts-backdrop" onClick={onClose}>
      <div className="shortcuts-modal" onClick={(event) => event.stopPropagation()}>
        <div className="shortcuts-header">
          <span className="shortcuts-title">
            <Keyboard size={15} />
            快捷键与效率手势
          </span>
          <button type="button" className="folio-icon-btn" onClick={onClose} aria-label="关闭">
            <X size={15} />
          </button>
        </div>

        <div className="shortcuts-body">
          {SHORTCUT_GROUPS.map((group) => (
            <section key={group.title} className="shortcuts-group">
              <div className="shortcuts-group-title">{group.title}</div>
              <div className="shortcuts-list">
                {group.items.map((item) => (
                  <div key={item.desc} className="shortcut-row">
                    <span className="shortcut-desc">{item.desc}</span>
                    <span className="shortcut-keys">
                      {item.keys.map((key, idx) => (
                        <kbd key={`${key}-${idx}`} className="shortcut-kbd">
                          {key}
                        </kbd>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
