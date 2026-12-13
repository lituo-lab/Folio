# Folio 产品化模块打磨总表（M1 – M7）

本目录以「1 页规格卡 + 魔鬼场景清单 + 自动化验收脚本」的方式，逐个把 Folio 从功能完整的试用版打磨为可对外稳定提供服务的产品。

| 模块 | 名称 | 状态 | 规格卡 | 专属验收脚本 |
|------|------|------|--------|--------------|
| **M1** | 存储、协同与草稿引擎 | 已通过 (`pnpm test:m1`) | `M1-storage-collab-sync.md` | `scripts/tests/m1-storage-collab.mjs` |
| **M2** | 富文本编辑器核心与基础块 | 已通过 (`pnpm test:m2`) | `M2-editor-blocks.md` | `scripts/tests/m2-editor-blocks.mjs` |
| **M3** | 媒体、附件与 DrawIO | 已通过 (`pnpm test:m3`) | `M3-media-drawio.md` | `scripts/tests/m3-media-drawio.mjs` |
| **M4** | 账号、空间、目录树与权限 | 已通过 (`pnpm test:m4`) | `M4-auth-spaces-acl.md` | `scripts/tests/m4-auth-spaces-acl.mjs` |
| **M5** | 导航、搜索、评论与历史 | 已通过 (`pnpm test:m5`) | `M5-nav-search-comments-history.md` | `scripts/tests/m5-nav-search-comments.mjs` |
| **M6** | CSS 架构与全站一致性 | 已通过 (`pnpm test:m6`) | `M6-css-consistency.md` | `scripts/tests/m6-css-consistency.mjs` |
| **M7** | 部署、运维与压测门禁 | 已通过 (`pnpm test:m7` / `pnpm test:all`) | `M7-deploy-ops-stress.md` | `scripts/tests/m7-deploy-stress.mjs` |

## 推进纪律
1. 每次只专注 1 个模块：先实测挖雷 → 根治缺陷 + 轻量架构清理 → 固化自动化验收 → 全量回归通过后再进下一模块。
2. 每个模块规格卡控制在 1 页以内（产品死规矩 / 魔鬼测试场景 / 代码边界），随代码同步演进。
