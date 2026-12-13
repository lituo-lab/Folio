# M2：富文本编辑器核心与基础块

## 1. 产品死规矩（不可违背）
1. **粘贴保真**：粘贴 Markdown（标题/列表/表格/代码块/公式/脚注/Callout）、电子表格（Excel/TSV）、含 KaTeX 的网页富文本，以及纯 URL（即使剪贴板附带简单 HTML 包装）都能准确还原为 Folio 原生块，且开头不凭空多空段。
2. **公式零锁死、零背景、可无损复制**：输入 `$$` 回车或双击编辑公式焦点清晰；末尾块级公式后始终保留可续写段落；切回浏览态自动收起公式编辑框；框选路过公式复制自动输出 `$...$` / `$$...$$`。
3. **表格可控不漂移**：支持任意拖拽列宽（不被 `width: 100%` 强行拉回均分）、增删行列、合并拆分、单元格填色、富文本/TSV/Markdown 多格式复制；长表滚动表头不悬空。
4. **代码块零卡顿与反馈清晰**：行号与自动折行均为纯本地视图状态（零 ProseMirror/Yjs 事务），复制兼容局域网 HTTP 并弹出「已复制代码」轻提示。
5. **键盘肌肉记忆一致**：`⌘E` 进编辑、双 `Esc` 退编辑、`Tab` / `Shift+Tab` 智能缩进/跳格、段首 `Backspace` 自动退缩进、`⌘F` 文档内搜索高亮跳转。
6. **打印完整非空白**：打印/导出 PDF 解除全屏滚动容器裁切，隐藏侧栏与浮层，长文多页完整输出。

## 2. 魔鬼测试场景（固化到 `scripts/tests/m2-editor-blocks.mjs`）
- [x] 粘贴含标题 + 列表 + 块级/行内公式 + 金额 `$100-$200` + 代码块 + 表格的 Markdown → 全部正确生成对应节点，金额不误判为公式，无多余首行空段。
- [x] 粘贴来自网页/ChatGPT 的 KaTeX 富文本 HTML（含 `<annotation encoding="application/x-tex">`）→ 自动还原为原生 `mathBlock` / `mathInline`，无重复乱码。
- [x] 粘贴纯 URL（含单标签 `<span>` HTML 包装、光标位于块级节点或代码块内的边界保护）→ 正确转为超链接并弹出精确重命名浮层，代码块内保留原文本不吞粘贴。
- [x] 输入 `$$` 回车创建末尾块级公式时自动补后续段落防光标锁死；切回浏览态时公式编辑框自动收起。
- [x] 代码块与折叠块根治 `ignoreMutation` 误伤导致每次点击工具栏按钮触发 ProseMirror 销毁重建组件的卡顿与状态丢失；切换「行号 / 自动折行」瞬时生效、点击「复制」弹「已复制代码」轻提示。
- [x] 段落按 `Tab` 缩进后在段首按 `Backspace` 自动退回缩进层级。
- [x] 表格 `.tableWrapper`、非 sticky 表头、悬浮操作条与编辑态场景化右键菜单全部通过。
- [x] 打印 PDF 输出非空白完整多页文档（实测 184 KB，0 page errors）。

## 3. 代码边界与本轮架构清理
- `apps/web/src/editor/editorHelpers.ts`（新抽离）：从 `FolioEditor.tsx` 抽离 `extractDocMetadata`、KaTeX 富文本 HTML 还原函数与剪贴板 URL 检测工具，降低 `FolioEditor.tsx` 体积。
- `apps/web/src/editor/math.tsx`：修复 `MathInlineView` / `MathBlockView` 切回只读态自动关闭编辑框，以及末尾插入 `mathBlock` 自动补后续段落。
- `apps/web/src/editor/richPaste.ts` & `apps/web/src/editor/markdownPaste.ts`：补强 KaTeX HTML 还原、纯 URL（含单标签 HTML 包装）检测与金额 `$100` 防误判。
- `apps/web/src/editor/tabIndent.ts`：补齐段首 `Backspace` 退缩进。
