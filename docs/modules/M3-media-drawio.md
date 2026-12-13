# M3：媒体、附件与 DrawIO

## 1. 产品死规矩（不可违背）
1. **权限全链路一致**：私人文档资产禁止未授权访问（401/403）；免密和密码外链分享在解锁后，正文中的图片、视频、附件、DrawIO SVG 必须全部 200 正常加载，绝不出现 URL 参数拼接错误或鉴权不一致导致的裂图。
2. **上传安全与原名保真**：磁盘存储名严格过滤防路径穿越；下载时通过 `Content-Disposition` 还原原始中文文件名；HTML/JS 强制附件下载，SVG 带 CSP sandbox，全站 `X-Content-Type-Options: nosniff`。
3. **视频支持流式拖动**：`GET /api/docs/:id/assets/:fileName` 正确支持 `Range: bytes=...` 返回 `206 Partial Content`；编辑态可正常移除视频块。
4. **图片与图注交互干净**：支持上传进度、拖拽调宽、并排/对齐、灯箱缩放切图与剪贴板复制；切回浏览态自动收起图注编辑框且释放临时 Blob URL。
5. **DrawIO 在线与离线双通**：支持通过 `VITE_DRAWIO_URL` 对接内网自托管画板；画板加载超时自动提示降级；支持直接「导入本地 `.drawio` / 导出 `.drawio` / 编辑 XML」；`Esc` 或切回只读态自动关闭画板弹窗。

## 2. 魔鬼测试场景（固化到 `scripts/tests/m3-media-drawio.mjs`）
- [x] 上传 PNG 图片、中文名 PDF/TXT 附件与 MP4 视频 → 全部返回 201，磁盘落盘，下载中文名附件时响应头 `Content-Disposition` 正确还原原始中文名。
- [x] 请求视频资产携带 `Range: bytes=0-15` → 返回 `206 Partial Content` 与正确 `Content-Range`。
- [x] 开启**密码保护的外部分享链接** → 未验证密码访问图片/DrawIO SVG 返回 `401`；验证密码拿到 HMAC 签名 Cookie 后，分享页返回的正文图片 URL 和 DrawIO SVG（修复 `?share=...&v=...` 双问号 Bug）全部 `200` 正常渲染。
- [x] 保存 DrawIO XML + SVG → 磁盘生成 `.drawio` 与 `.svg`，前端支持导入本地 `.drawio`、导出 `.drawio`、切换 XML 源码与 `Esc` / 切浏览态自动关闭弹窗。
- [x] 浏览器真机验证：密码分享页图片与 DrawIO SVG 均真实加载（`naturalWidth > 0`）、图注切只读自动收起且释放 Blob URL、视频块编辑态一键删除、附件下载链接携带原始中文名参数。

## 3. 代码边界与本轮修复点
- `apps/server/src/index.ts`：统一 `isShareAuthorizedForDoc` 使用 `verifyShareUnlockCookie`（根治密码分享裂图）；`GET /api/docs/:id/assets/:fileName` 支持安全 `query.name` 还原中文下载名。
- `apps/web/src/editor/drawioBlock.tsx`：修复 `?v=${version}` 双问号拼接 Bug；新增「导入 `.drawio`」按钮、`Esc` 关闭和切回浏览态自动收起。
- `apps/web/src/editor/fileAttachment.tsx`：下载 URL 透传原始文件名 `&name=...`。
- `apps/web/src/editor/videoBlock.tsx` & `apps/web/src/editor/inlineImage.tsx`：补齐视频编辑态移除与 NodeView 隔离，修复图片 `revokeObjectURL` 与只读态自动收起图注。
