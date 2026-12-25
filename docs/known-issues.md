# Known Issues & Pending Investigations

## 1. Intermittent Browser Tab Freeze ("Page Unresponsive") on Document Switch

- **Status**: Open (paused per user request; capture live browser diagnostics on next occurrence)
- **Reported**: 2026-12-25
- **Symptom**:
  - When switching between documents (observed in `?mode=edit`, with no special block action), the entire browser tab becomes unresponsive: sidebar, top-right buttons, and editor cannot be clicked, page cannot scroll, and the browser shows the "Page Unresponsive" (页面无响应) prompt.
  - Closing the tab and reopening the URL immediately restores normal operation.

### Already Ruled Out
- **Server / reverse proxy outage or crash**: Production service logs showed zero 5xx responses, zero restarts/OOMs, healthy memory/CPU, and normal HTTP/WebSocket latencies (~1–30 ms reads, ~100–300 ms writes) during the exact time windows of the freezes.
- **Pure CSS pointer-events / overlay block**: Because the browser itself triggers "Page Unresponsive" and scrolling stops completely, this is a **browser main-thread hang** (synchronous JS loop, synchronous layout/React render storm, or Yjs/ProseMirror sync cycle), not merely a transparent overlay.

### Suspect Code Paths to Investigate Next
1. **`FolioEditor.tsx` delayed `collabBundle` hot-swap (`cd805b4`)**:
   - On document mount, `FolioEditor` renders a non-collab `Editor` (`collabBundle = null`), opens `WebsocketProvider`, and on initial `sync` promotes `collabBundle` -> destroys Editor #1 and creates Editor #2 with `Collaboration` + `CollaborationCursor` inside `@tiptap/react`'s `useEditor` + `useLayoutEffect`.
   - `uploadAndInsertAssets` / `editorOptions` recreate on renders when inline callbacks (e.g. `onError`) change; verify whether rapid switching + `useEditor` / `PureEditorContent` / `ReactRenderer` (`flushSync`) or `y-prosemirror` `sync-plugin` / `cursor-plugin` can enter a synchronous loop.
   - `WebsocketProvider` currently uses default `disableBc: false` (cross-tab `BroadcastChannel`); check multi-tab or rapid unmount/remount interactions on the same `docId`.
2. **Cached document background revalidation (`App.tsx` `loadDocument`)**:
   - Switching to a cached document triggers immediate `applyRecord(cachedRecord)` followed by background `fetchDoc(docId)` -> second `applyRecord(fresh)` if revision/timestamp changed.
3. **Synchronous ProseMirror / Yjs / React effects on switch**:
   - Check `useOutlineObserver`, `FolioCommentHighlights`, `EditorToolbar` `transaction` listener, and `seedIfEmpty` inside `useLayoutEffect`.

### How to Capture Exact Root Cause Next Time It Occurs
1. Open Chrome DevTools (**Performance** tab or **Sources** tab) before or right when the freeze occurs, or use Chrome's **Task Manager** (`Shift+Esc`) to confirm 100% CPU on the tab process.
2. In DevTools **Sources**, click **Pause script execution** (`F8` / `Cmd+\`) while hung to inspect the exact stuck Call Stack.
3. Alternatively, start a short **Performance** recording across document switches to capture the flamegraph of the blocking task.
4. Report the active URL (`/page/<num>?mode=...`), the previous document switched from, whether multiple tabs were open, and any Console error/warning or paused stack trace.
