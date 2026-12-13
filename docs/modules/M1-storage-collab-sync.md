# M1：存储、协同与草稿引擎

## 1. 产品死规矩（不可违背）
1. **单权威落盘**：`doc.json` 为磁盘唯一正文权威源，`doc.md` 确定性派生；协同房间落盘串行化，绝不并发覆写。
2. **建房唯一性**：同一文档并发接入 N 个 WebSocket 必须严格进入同一个 `RoomEntry`（single-flight），禁止分裂孤儿房间。
3. **首次协同不翻倍**：新建/导入文档（尚无 `collab.yjs`）被多人同时打开时，正文由服务端单次权威注入 `Y.XmlFragment("default")`，绝不因双端各自 `setContent` 导致内容翻倍。
4. **绝不拿空壳覆盖非空正文**：未完成同步的空白编辑器、无真实编辑的空同步、脏空白本地草稿均不可覆盖已有非空内容。
5. **回滚不反写**：历史版本恢复或强制覆盖（`4009`）发生时，所有在线客户端立刻丢弃旧 `ydoc` 并拉取权威版本，旧状态绝不反写冲回服务器。
6. **草稿按用户与文档严格隔离**：IndexedDB/localStorage 草稿按 `(userId, docId)` 隔离；切文档时快照待发内容，绝不把文档 B 的内容串写进文档 A。
7. **退出与崩溃零静默丢稿**：所有确认保存或协同同步的内容在 `flush / SIGTERM / kill -9` 后不丢失。

## 2. 魔鬼测试场景（固化到 `scripts/tests/m1-storage-collab.mjs`）
- [x] 3 个客户端同毫秒并发连入一篇尚无 `collab.yjs` 的有正文文档 → 服务端只建 1 个房间、正文完整且**只出现 1 次（绝不翻倍）**。
- [x] 房间里客户端 A 和 B 同时编辑不同段落 → 合并结果两者内容都在，落盘后 `doc.json / doc.md / collab.yjs` 一致。
- [x] 最后一人断开正在异步落盘瞬间，新客户端立刻重新连入 → 房间不分裂、新写入内容不丢、落盘后内容完整。
- [x] 成员 A 恢复历史版本（触发 `4009`）时，在线成员 B 的协同连接立即收到 `4009` 并保留恢复后的版本，绝不反写冲回旧内容。
- [x] 成员 A 删除文档（触发 `4004`）时，在线成员 B 立即收到 `4004` 且不残留孤儿 `collab.yjs`。
- [x] 空白草稿/未同步空白壳自动丢弃，不误弹恢复横幅，更不清空服务器正文。
- [x] 同一浏览器切换不同账号打开同一篇公共文档 → A 账号的未同步草稿不会泄漏给 B 账号。
- [x] `flushSave` 入口快照 `title / content / baseRevision`，快速切文档不把新文档内容串写进旧文档。
- [x] 额外发现并根治：Fastify WS 在异步鉴权与 `getOrCreateRoom` `await` 期间丢弃客户端首帧 `SyncStep1`（新增 0 盲区早到消息缓冲队列）。

## 3. 代码边界与本轮架构清理
- `apps/server/src/yjsToProsemirror.ts`：补齐对称转换 `proseMirrorJsonToYDoc` / `populateYXmlFragmentFromProseMirror`，让 `CollabHub` 成为首次建房注入 `doc.json` 的唯一权威。
- `apps/server/src/collabHub.ts`：加入 `pendingRooms` 单飞锁、服务端首次建房注入 `seedFromDisk`、房间销毁原子性保护与 `hasClientUpdate` 空覆盖防护。
- `apps/server/src/storagePrimitives.ts`（新抽离）：从 `workspaceStore.ts` 抽离原子文件写、按 key 串行锁与 ID/路径安全校验原语，给 `workspaceStore.ts` 减负。
- `apps/web/src/draftStore.ts` & `apps/web/src/hooks/useDocumentSync.ts`：草稿按 `userId` 隔离、`flushSave` 入口快照 `title/content` 防切文档串写、统一 `isEffectivelyEmptyDoc`。
