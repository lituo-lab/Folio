const MAX_TRAIL = 45;
const HEARTBEAT_MS = 500;
const FREEZE_THRESHOLD_MS = 2500;
const LONGTASK_WARN_MS = 200;
const LONGTASK_REPORT_MS = 1500;

interface FlightStateSnapshot {
  phase: string;
  docId: string;
  mode: string;
  url: string;
  domNodes: number;
  heapUsedMB: number;
}

const bootTime = typeof performance !== "undefined" ? performance.now() : 0;
const trail: string[] = [];
const currentState: FlightStateSnapshot = {
  phase: "boot",
  docId: "",
  mode: "",
  url: "",
  domNodes: 0,
  heapUsedMB: 0
};

let initialized = false;
let watchdogWorker: Worker | null = null;
let hbSeq = 0;
let lastPerfReportAt = 0;
let workerUnavailable = false;

function clip(value: string, maxLen: number): string {
  return value.replace(/[\r\n\t]+/g, " ").trim().slice(0, maxLen);
}

function readDomAndHeap(): { domNodes: number; heapUsedMB: number } {
  let domNodes = 0;
  let heapUsedMB = 0;
  try {
    domNodes = document.getElementsByTagName("*").length;
  } catch {
    domNodes = 0;
  }
  try {
    const perf = performance as Performance & {
      memory?: { usedJSHeapSize?: number };
    };
    const bytes = perf.memory?.usedJSHeapSize;
    if (typeof bytes === "number" && Number.isFinite(bytes)) {
      heapUsedMB = Math.round((bytes / (1024 * 1024)) * 10) / 10;
    }
  } catch {
    heapUsedMB = 0;
  }
  return { domNodes, heapUsedMB };
}

function refreshLocationSnapshot(): void {
  if (typeof window === "undefined") return;
  currentState.url = clip(
    `${window.location.pathname}${window.location.search}`,
    200
  );
}

function pushWorkerHeartbeat(includeMetrics = false): void {
  if (!watchdogWorker || typeof document === "undefined") return;
  refreshLocationSnapshot();
  if (includeMetrics) {
    const metrics = readDomAndHeap();
    currentState.domNodes = metrics.domNodes;
    currentState.heapUsedMB = metrics.heapUsedMB;
  }
  hbSeq += 1;
  try {
    watchdogWorker.postMessage({
      type: "hb",
      seq: hbSeq,
      ts: Date.now(),
      visible: document.visibilityState === "visible",
      state: { ...currentState },
      trail: trail.slice(-MAX_TRAIL)
    });
  } catch {
    // ignore closed worker
  }
}

function createWatchdogWorker(): Worker | null {
  if (
    workerUnavailable ||
    typeof Worker === "undefined" ||
    typeof Blob === "undefined" ||
    typeof URL === "undefined"
  ) {
    return null;
  }
  const source = `
    let endpoint = "";
    let visible = true;
    let lastMainTs = Date.now();
    let lastWorkerTick = Date.now();
    let lastSeq = 0;
    let alertedSeq = 0;
    let hungStartedAt = 0;
    let latestState = null;
    let latestTrail = [];

    function sendReport(kind, hungMs) {
      if (!endpoint || !latestState) return;
      try {
        fetch(endpoint, {
          method: "POST",
          credentials: "include",
          keepalive: true,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            kind,
            hungMs: Math.round(hungMs),
            lastPhase: latestState.phase || "",
            docId: latestState.docId || "",
            mode: latestState.mode || "",
            url: latestState.url || "",
            domNodes: latestState.domNodes || 0,
            heapUsedMB: latestState.heapUsedMB || 0,
            trail: latestTrail
          })
        }).catch(() => {});
      } catch {}
    }

    self.onmessage = (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== "object") return;
      const now = Date.now();
      if (msg.type === "init") {
        endpoint = String(msg.endpoint || "");
        lastMainTs = now;
        lastWorkerTick = now;
        return;
      }
      if (msg.type === "vis") {
        visible = Boolean(msg.visible);
        lastMainTs = now;
        return;
      }
      if (msg.type === "hb") {
        if (hungStartedAt > 0) {
          const recoveredAfter = now - hungStartedAt;
          hungStartedAt = 0;
          sendReport("main-thread-recovered", recoveredAfter);
        }
        visible = Boolean(msg.visible);
        lastSeq = Number(msg.seq || 0);
        lastMainTs = now;
        latestState = msg.state || latestState;
        latestTrail = Array.isArray(msg.trail) ? msg.trail : latestTrail;
      }
    };

    setInterval(() => {
      const now = Date.now();
      const workerTickGap = now - lastWorkerTick;
      lastWorkerTick = now;
      if (workerTickGap > 2000) {
        // OS sleep or browser process suspension paused the worker itself
        lastMainTs = now;
        return;
      }
      if (!visible || !latestState) return;
      const delta = now - lastMainTs;
      if (delta >= ${FREEZE_THRESHOLD_MS} && alertedSeq !== lastSeq) {
        alertedSeq = lastSeq;
        hungStartedAt = lastMainTs;
        sendReport("main-thread-freeze", delta);
      }
    }, ${HEARTBEAT_MS});
  `;
  try {
    const blob = new Blob([source], { type: "application/javascript" });
    const blobUrl = URL.createObjectURL(blob);
    const worker = new Worker(blobUrl);
    URL.revokeObjectURL(blobUrl);
    worker.postMessage({
      type: "init",
      endpoint: `${window.location.origin}/api/client-diag`
    });
    return worker;
  } catch {
    workerUnavailable = true;
    return null;
  }
}

export function setFlightContext(patch: {
  docId?: string;
  mode?: string;
}): void {
  if (patch.docId !== undefined) {
    currentState.docId = clip(patch.docId, 80);
  }
  if (patch.mode !== undefined) {
    currentState.mode = clip(patch.mode, 16);
  }
}

export function recordFlightEvent(
  phase: string,
  detail?: Record<string, string | number | boolean | null | undefined>
): void {
  if (typeof window === "undefined") return;
  const elapsed = Math.round((performance.now() - bootTime));
  const detailParts: string[] = [];
  if (detail) {
    for (const [k, v] of Object.entries(detail)) {
      if (v === undefined || v === null || v === "") continue;
      detailParts.push(`${k}=${clip(String(v), 48)}`);
    }
  }
  const line = clip(
    `+${elapsed}ms ${phase}${detailParts.length > 0 ? ` ${detailParts.join(" ")}` : ""}`,
    180
  );
  trail.push(line);
  if (trail.length > MAX_TRAIL) {
    trail.splice(0, trail.length - MAX_TRAIL);
  }
  currentState.phase = clip(phase, 120);
  if (detail?.docId && typeof detail.docId === "string") {
    currentState.docId = clip(detail.docId, 80);
  }
  if (detail?.mode && typeof detail.mode === "string") {
    currentState.mode = clip(detail.mode, 16);
  }
  pushWorkerHeartbeat(phase.startsWith("doc:") || phase.startsWith("editor:"));
}

function sendImmediateDiag(kind: "main-thread-longtask" | "client-error", hungMs: number): void {
  if (typeof window === "undefined") return;
  refreshLocationSnapshot();
  const metrics = readDomAndHeap();
  currentState.domNodes = metrics.domNodes;
  currentState.heapUsedMB = metrics.heapUsedMB;
  void fetch(`${window.location.origin}/api/client-diag`, {
    method: "POST",
    credentials: "include",
    keepalive: true,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      kind,
      hungMs,
      lastPhase: currentState.phase,
      docId: currentState.docId,
      mode: currentState.mode,
      url: currentState.url,
      domNodes: currentState.domNodes,
      heapUsedMB: currentState.heapUsedMB,
      trail: trail.slice(-MAX_TRAIL)
    })
  }).catch(() => {});
}

export function initFlightRecorder(): void {
  if (initialized || typeof window === "undefined") return;
  initialized = true;
  refreshLocationSnapshot();
  watchdogWorker = createWatchdogWorker();
  pushWorkerHeartbeat(true);

  window.setInterval(() => {
    pushWorkerHeartbeat(false);
  }, HEARTBEAT_MS);

  const syncVisibility = (visible: boolean) => {
    if (!watchdogWorker) return;
    try {
      watchdogWorker.postMessage({ type: "vis", visible, ts: Date.now() });
    } catch {
      // ignore
    }
    if (visible) {
      pushWorkerHeartbeat(false);
    }
  };

  document.addEventListener("visibilitychange", () => {
    syncVisibility(document.visibilityState === "visible");
  });
  window.addEventListener("pagehide", () => syncVisibility(false));
  window.addEventListener("beforeunload", () => syncVisibility(false));

  if (typeof PerformanceObserver !== "undefined") {
    try {
      const perfObs = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (entry.duration >= LONGTASK_WARN_MS) {
            recordFlightEvent("perf:longtask", {
              ms: Math.round(entry.duration),
              name: entry.name
            });
            const now = Date.now();
            if (entry.duration >= LONGTASK_REPORT_MS && now - lastPerfReportAt > 5000) {
              lastPerfReportAt = now;
              sendImmediateDiag("main-thread-longtask", Math.round(entry.duration));
            }
          }
        }
      });
      perfObs.observe({ type: "longtask", buffered: false });
    } catch {
      // longtask observer unsupported in some contexts
    }
  }

  window.addEventListener("error", (event) => {
    recordFlightEvent("win:error", { msg: event.message || "error" });
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason instanceof Error ? event.reason.message : String(event.reason || "rejected");
    recordFlightEvent("win:unhandledrejection", { msg: reason });
  });

  const w = window as unknown as {
    __folioDiag?: {
      getTrail: () => string[];
      getState: () => FlightStateSnapshot;
    };
  };
  w.__folioDiag = {
    getTrail: () => [...trail],
    getState: () => ({ ...currentState })
  };
}
