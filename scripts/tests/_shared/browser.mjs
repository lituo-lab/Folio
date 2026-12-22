import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const req = createRequire(import.meta.url);

export async function sleep(ms) {
  await new Promise((r) => setTimeout(r, ms));
}

export function assert(cond, msg) {
  if (!cond) throw new Error(`TEST ASSERT FAILED: ${msg}`);
}

export async function waitHealth(baseUrl, retries = 40) {
  for (let i = 0; i < retries; i += 1) {
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.ok) return;
    } catch {}
    await sleep(200);
  }
  throw new Error(`server failed to start at ${baseUrl}`);
}

export async function api(baseUrl, urlPath, opts = {}, token = "") {
  const headers = { ...(opts.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (opts.body && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch(`${baseUrl}${urlPath}`, { ...opts, headers });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, headers: res.headers, json, text };
}

export function loadPlaywright() {
  for (const candidate of [
    "/opt/homebrew/lib/node_modules/@playwright/mcp/node_modules/playwright",
    "playwright"
  ]) {
    try {
      return req(candidate);
    } catch {}
  }
  return null;
}

export class CdpSession {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method) {
        this.events.push(msg);
      }
    });
  }
  async send(method, params = {}) {
    await this.ready;
    const id = this.nextId++;
    const p = new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
    this.ws.send(JSON.stringify({ id, method, params }));
    return p;
  }
  async eval(expr) {
    const res = await this.send("Runtime.evaluate", {
      expression: `(async () => (${expr}))()`,
      returnByValue: true,
      awaitPromise: true
    });
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ||
          res.exceptionDetails.text ||
          JSON.stringify(res.exceptionDetails)
      );
    }
    return res.result?.value;
  }
  close() {
    this.ws.close();
  }
}

export async function launchChromeTab(port, userDataDir, url, width = 1440, height = 900) {
  const proc = spawn(
    CHROME,
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      `--window-size=${width},${height}`,
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      url
    ],
    { stdio: "pipe" }
  );
  let target = null;
  for (let i = 0; i < 40; i += 1) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (r.ok) {
        const list = await r.json();
        const page = list.find((t) => t.type === "page");
        if (page?.webSocketDebuggerUrl) {
          target = page;
          break;
        }
      }
    } catch {}
    await sleep(200);
  }
  if (!target) {
    proc.kill("SIGKILL");
    throw new Error("Chrome CDP failed to start");
  }
  const cdp = new CdpSession(target.webSocketDebuggerUrl);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Network.enable");
  for (let i = 0; i < 40; i += 1) {
    try {
      const ready = await cdp.eval(`location.href.startsWith("http") && document.readyState !== "loading"`);
      if (ready) break;
    } catch {}
    await sleep(150);
  }
  return { proc, cdp };
}

export async function waitForSelector(cdp, selector, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = await cdp.eval(`Boolean(document.querySelector(${JSON.stringify(selector)}))`);
    if (found) return;
    await sleep(100);
  }
  throw new Error(`Timeout waiting for selector: ${selector}`);
}
