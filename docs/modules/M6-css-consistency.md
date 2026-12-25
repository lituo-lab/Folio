# M6：CSS 架构与全站一致性

## 1. 产品死规矩（不可违背）
1. **六条布局铁律永不回归**：
   - 外壳无双滚动条（`html / body` 不溢出，仅 `.editor-pane` 8px 与 `.right-rail` 6px 细滚动条）；
   - `.doc-title-input` 严格保留 `margin-bottom: 24px`；
   - `.paper-container` 保持标准 `960px` / 宽屏 `1180px` 两档；
   - `.ProseMirror` 保持 `min-height: 0`（短文底部无大块空白）；
   - 公式无底色背景（含 hover/selected），脚注无外框；
   - 侧栏 `#fefefe` / 正文 `#ffffff` / 分隔线 `#e9ebef` 低饱和中性配色，主按钮统一柔和企业蓝 `#467cf3`。
2. **移除干扰悬停元素**：彻底移除无法稳定选中的段落左侧 `+ ⋮⋮` 块级拖拽手柄（`dragHandle.tsx` 及对应死样式）。
3. **样式分层可维护**：将 7300+ 行单文件 `app.css` 拆分为清晰的语义模块，经由 `app.css` 统一按层叠顺序导入，零视觉漂移、便于长期维护。
4. **窄屏触控友好**：900px 以下窄屏模式顶栏主操作按钮与目录行具备至少 `36px` 触控高度，水平零溢出，抽屉点击遮罩自动关闭。
5. **键盘焦点与打印统一收口**：统一 `:focus-visible` 柔和淡蓝焦点环；`@media print` 集中管理，不再散落多处。

## 2. 魔鬼测试场景（固化到 `scripts/tests/m6-css-consistency.mjs`）
- [x] 桌面端（1440×900）浏览态与编辑态：无 `+ ⋮⋮` 拖拽手柄 DOM；6 条布局铁律实测计算值 100% 达标（无双滚动条、`titleMb=24px`、`paperMaxW=1180px` 默认宽屏、`pmMinH=0px`、`sidebar=#fefefe`、`border=#e9ebef`、`titleWeight=600`、`15px/25.5px`）。
- [x] 页宽开关切换 → 默认 `.paper-container.wide-mode` 为 `1180px`，切回标准精确切换为 `960px`，再切回宽屏恢复 `1180px`（并持久化至 `localStorage`）。
- [x] 全站主按钮一致性：账号与新建弹窗主按钮背景均为 `rgb(70, 124, 243)`（`#467cf3`）。
- [x] 移动端窄屏（390×844）：水平零溢出（`scrollWidth <= innerWidth`），顶栏触控按钮高度 `>= 36px`。
- [x] 打印媒体（`emulateMedia("print")`）：`html/body` 为 `overflow: visible` 且隐藏全部非正文侧栏/顶栏。

## 3. 代码边界与本轮架构清理
- 删除 `apps/web/src/editor/dragHandle.tsx` 与所有 `.folio-drag-handle-*` / `.folio-block-menu*` 死样式。
- 拆分 `apps/web/src/styles/app.css` 为 6 个分层子文件：
  - `styles/01-base-layout.css`
  - `styles/02-editor-blocks.css`
  - `styles/03-rails-sidebar.css`
  - `styles/04-modals-auth.css`
  - `styles/05-polish-overlays.css`
  - `styles/06-responsive-print.css`
- `styles/app.css` 作为轻量总入口 `@import`（保证层叠优先级与原版完全一致，并把散落各处的 `@media print` 与 `@media (max-width: 900px)` 收口到 `06-responsive-print.css`）。
