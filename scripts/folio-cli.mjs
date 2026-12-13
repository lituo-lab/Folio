#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import path from "node:path";

const BASE_URL = process.env.FOLIO_URL || "http://127.0.0.1:4310";
const FOLIO_USER = process.env.FOLIO_USER || "admin";
const FOLIO_PASSWORD = process.env.FOLIO_PASSWORD || "1";
let cachedToken = process.env.FOLIO_TOKEN || "";

async function ensureAuthHeaders(extraHeaders = {}) {
  if (!cachedToken) {
    const loginRes = await fetch(`${BASE_URL}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: FOLIO_USER, password: FOLIO_PASSWORD })
    });
    if (loginRes.ok) {
      const data = await loginRes.json();
      cachedToken = data.token || "";
    }
  }
  return cachedToken
    ? { Authorization: `Bearer ${cachedToken}`, ...extraHeaders }
    : extraHeaders;
}

async function request(endpoint, options = {}) {
  const headers = await ensureAuthHeaders(options.headers || {});
  const res = await fetch(`${BASE_URL}${endpoint}`, { ...options, headers });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${text}`);
  }
  return text ? JSON.parse(text) : null;
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const command = positional[0];

  if (!command || command === "help" || flags.help) {
    console.log(`Folio CLI (connecting to ${BASE_URL})
Usage:
  folio users
  folio list [--owner <userId>]
  folio create --title "标题" [--owner <userId>] [--parent <docId>]
  folio get <docId|docNumber> [--md]
  folio delete <docId|docNumber>
  folio upload <docId> <filePath>
  folio drawio <docId> <file.drawio> [--title "流程图"] [--svg <file.svg>]
  folio comment <docId> --quote "引用文本" --body "评论内容" [--kind comment|question]
`);
    return;
  }

  if (command === "users") {
    const data = await request("/api/users");
    console.log(JSON.stringify(data.items, null, 2));
    return;
  }

  if (command === "list") {
    const suffix = flags.owner ? `?owner=${encodeURIComponent(String(flags.owner))}` : "";
    const data = await request(`/api/tree${suffix}`);
    console.log(JSON.stringify(data.items, null, 2));
    return;
  }

  if (command === "create") {
    const created = await request("/api/docs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: flags.title || "未命名文档",
        parentId: flags.parent || null,
        spaceOwnerId: flags.owner || undefined
      })
    });
    console.log(
      JSON.stringify(
        { id: created.meta.id, docNumber: created.meta.docNumber, title: created.meta.title },
        null,
        2
      )
    );
    return;
  }

  if (command === "delete") {
    const docRef = positional[1];
    if (!docRef) throw new Error("Missing <docId|docNumber>");
    const deleted = await request(`/api/docs/${encodeURIComponent(docRef)}`, {
      method: "DELETE"
    });
    console.log(JSON.stringify(deleted, null, 2));
    return;
  }
  if (command === "get") {
    const docId = positional[1];
    if (!docId) throw new Error("Missing <docId>");
    const doc = await request(`/api/docs/${encodeURIComponent(docId)}`);
    console.log(flags.md ? doc.markdown : JSON.stringify(doc, null, 2));
    return;
  }

  if (command === "upload") {
    const [docId, filePath] = positional.slice(1);
    if (!docId || !filePath) throw new Error("Usage: folio upload <docId> <filePath>");
    const buffer = await readFile(filePath);
    const form = new FormData();
    form.append("file", new Blob([buffer]), path.basename(filePath));
    const uploaded = await request(`/api/docs/${encodeURIComponent(docId)}/assets`, {
      method: "POST",
      body: form
    });
    console.log(JSON.stringify(uploaded, null, 2));
    return;
  }

  if (command === "drawio") {
    const [docId, xmlPath] = positional.slice(1);
    if (!docId || !xmlPath) throw new Error("Usage: folio drawio <docId> <file.drawio>");
    const xml = await readFile(xmlPath, "utf8");
    const svg = flags.svg ? await readFile(String(flags.svg), "utf8") : undefined;
    const saved = await request(`/api/docs/${encodeURIComponent(docId)}/drawio`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ xml, svg })
    });
    console.log(JSON.stringify(saved, null, 2));
    return;
  }

  if (command === "comment") {
    const docId = positional[1];
    if (!docId || !flags.body) throw new Error("Usage: folio comment <docId> --quote ... --body ...");
    const thread = await request(`/api/docs/${encodeURIComponent(docId)}/comments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        quote: String(flags.quote || ""),
        body: String(flags.body),
        kind: flags.kind === "question" ? "question" : "comment"
      })
    });
    console.log(JSON.stringify(thread, null, 2));
    return;
  }

  throw new Error(`Unknown command: ${command}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
