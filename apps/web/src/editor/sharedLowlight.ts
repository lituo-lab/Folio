import { common, createLowlight } from "lowlight";

export const sharedLowlight = createLowlight(common);

export const CODE_LANGUAGE_OPTIONS = [
  { value: "", label: "纯文本" },
  { value: "cpp", label: "C / C++" },
  { value: "python", label: "Python" },
  { value: "typescript", label: "TypeScript" },
  { value: "javascript", label: "JavaScript" },
  { value: "bash", label: "Bash / Shell" },
  { value: "json", label: "JSON" },
  { value: "yaml", label: "YAML" },
  { value: "xml", label: "XML / HTML" },
  { value: "sql", label: "SQL" },
  { value: "rust", label: "Rust" },
  { value: "go", label: "Go" },
  { value: "matlab", label: "MATLAB" }
];

export const EXT_TO_HIGHLIGHT_LANG: Record<string, string> = {
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hxx: "cpp",
  py: "python",
  ts: "typescript",
  tsx: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  json: "json",
  yaml: "yaml",
  yml: "yaml",
  sh: "bash",
  bash: "bash",
  sql: "sql",
  rs: "rust",
  go: "go",
  xml: "xml",
  html: "xml",
  css: "css",
  md: "markdown",
  m: "matlab"
};
