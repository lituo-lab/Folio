# M7：部署、运维与压测门禁

## 1. 产品死规矩（不可违背）
1. **20 人团队并发承载**：20 个独立成员账号并发登录、各自读写文档与检索，响应稳定无 5xx、无 SQLite 锁死、无文件竞态损坏。
2. **8 人同文档高频协同零丢失**：8 个 WebSocket 客户端同时连入同一篇文档并发写入 10 轮（累计 80 条独立编辑），合并结果 100% 完整落盘 `doc.json / doc.md / collab.yjs`，零丢行零分裂。
3. **优雅停机与热备恢复闭环**：`POST /api/admin/flush` + `scripts/backup-workspace.sh` 产生一致性备份包，`scripts/restore-workspace.sh` 在空目录一键还原，所有 20 人账号与 80 条协同编辑完整无损。
4. **生产部署与运维脚本就绪**：提供 Linux 服务器一键部署脚本（`scripts/deploy.sh`，支持单进程生产模式 + 可选 Docker 自托管 DrawIO + 定时备份 cron 模板）以及全模块一键总门禁 `pnpm test:all`。
5. **Cookie 与会话生命周期透明可控**：`folio_session` 为 `HttpOnly; SameSite=Lax`，前后端统一 14 天有效期（支持通过环境变量 `FOLIO_SESSION_DAYS` 调整，服务端仅存 SHA-256 摘要，改密/重置密码/停用账号即时全量吊销）。 

## 2. 魔鬼压测场景（固化到 `scripts/tests/m7-deploy-stress.mjs`）
- [x] 创建并并发登录 20 名普通成员（`u01` ~ `u20`）→ 全部 `201/200` 成功，20 并发私有创建 + 20 并发隔离检索全部通过（约 `1.3 s`）；同时修复登录限流为「按 IP+账号 20次/分 + 单 IP 120次/分」双层防误杀局域网同出口 NAT。
- [x] 8 名成员同时连入同一篇公共文档并发发送 10 轮协同编辑（共 80 条唯一标记行）→ 活跃房间 `1`、在线客户端 `8`，`flush` 后 80/80 条标记 100% 落盘零丢失（约 `1.0 s`）。
- [x] 在 20 人与 80 条协同数据状态下完成 `scripts/backup-workspace.sh` 热备与空目录 `scripts/restore-workspace.sh` 还原校验，20 账号与 80 条协同记录 100% 无损一致。
- [x] 编辑态划选文字不再自动弹出浮窗（`.selection-bubble` 为 0），右键划选可直接调用「加粗 / 斜体 / 行内代码 / 高亮标记 / 添加脚注」。

## 3. 代码边界与产出物
- `apps/server/src/authDb.ts` & `apps/server/src/httpContext.ts`：支持 `FOLIO_SESSION_DAYS` 环境变量（默认 14 天）统一控制服务端会话 TTL 与 Cookie `Max-Age`。
- `scripts/tests/m7-deploy-stress.mjs`（新增）：20 人并发 + 8 人同文档 80 轮协同 + 全量灾备恢复压测门禁。
- `scripts/deploy.sh`（新增）：面向局域网 / 云服务器的生产发布、构建与定时备份辅助脚本。
- `package.json`：新增 `test:m7` 与总门禁 `test:all`（顺序跑 `typecheck + test:unit + test:m1..m7 + test:e2e`）。
