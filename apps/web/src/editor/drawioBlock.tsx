import { useEffect, useRef, useState } from "react";
import { mergeAttributes, Node } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { Code, Download, Edit3, ExternalLink, Maximize2, Upload, Workflow, X } from "lucide-react";
import { saveDrawioDiagram } from "../api";

const DEFAULT_DRAWIO_EMBED_URL =
  ((import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_DRAWIO_URL)?.trim() ||
  "https://embed.diagrams.net/?embed=1&ui=atlas&spin=1&proto=json&lang=zh&noExitBtn=0";

export const DEFAULT_DRAWIO_XML = `<mxfile host="folio" modified="2026-12-08T00:00:00.000Z" agent="Folio" version="24.0.0">
  <diagram id="folio_diagram_1" name="Page-1">
    <mxGraphModel dx="920" dy="540" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="827" pageHeight="480" math="0" shadow="0">
      <root>
        <mxCell id="0" />
        <mxCell id="1" parent="0" />
        <mxCell id="2" value="客户端请求&#xa;API Gateway" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#eff6ff;strokeColor=#2563eb;fontSize=13;" vertex="1" parent="1">
          <mxGeometry x="60" y="130" width="160" height="64" as="geometry" />
        </mxCell>
        <mxCell id="3" value="协同编辑引擎&#xa;Yjs + ProseMirror" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#ecfdf3;strokeColor=#059669;fontSize=13;" vertex="1" parent="1">
          <mxGeometry x="290" y="130" width="180" height="64" as="geometry" />
        </mxCell>
        <mxCell id="4" value="本地文件夹存储&#xa;doc.json + doc.md" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#fff7ed;strokeColor=#ea580c;fontSize=13;" vertex="1" parent="1">
          <mxGeometry x="540" y="130" width="160" height="64" as="geometry" />
        </mxCell>
        <mxCell id="5" style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor=#475467;strokeWidth=2;" edge="1" parent="1" source="2" target="3">
          <mxGeometry relative="1" as="geometry" />
        </mxCell>
        <mxCell id="6" style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor=#475467;strokeWidth=2;" edge="1" parent="1" source="3" target="4">
          <mxGeometry relative="1" as="geometry" />
        </mxCell>
      </root>
    </mxGraphModel>
  </diagram>
</mxfile>`;

export interface DrawioBlockOptions {
  getDocId: () => string;
  onPreviewImage?: (src: string, alt: string) => void;
  onError?: (message: string) => void;
}

function decodeDataUriSvg(dataUri: string): string {
  const base64Prefix = "data:image/svg+xml;base64,";
  if (dataUri.startsWith(base64Prefix)) {
    const binary = window.atob(dataUri.slice(base64Prefix.length));
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return new TextDecoder("utf-8").decode(bytes);
  }
  const utf8Prefix = "data:image/svg+xml,";
  if (dataUri.startsWith(utf8Prefix)) {
    return decodeURIComponent(dataUri.slice(utf8Prefix.length));
  }
  return dataUri;
}

function DrawioBlockView(props: NodeViewProps) {
  const { node, updateAttributes, editor, extension, selected } = props;
  const options = extension.options as DrawioBlockOptions;
  const diagramId = String(node.attrs.diagramId ?? "");
  const title = String(node.attrs.title ?? "DrawIO 流程图");
  const xml = String(node.attrs.xml ?? DEFAULT_DRAWIO_XML);
  const svgUrl = String(node.attrs.svgUrl ?? "");
  const version = Number(node.attrs.version ?? 1);

  const [modalOpen, setModalOpen] = useState(false);
  const [xmlMode, setXmlMode] = useState(false);
  const [xmlDraft, setXmlDraft] = useState(xml);
  const [saving, setSaving] = useState(false);
  const [embedReady, setEmbedReady] = useState(false);
  const [embedTimedOut, setEmbedTimedOut] = useState(false);
  const [isEditable, setIsEditable] = useState(editor.isEditable);

  useEffect(() => {
    const syncEditable = () => {
      const next = editor.isEditable;
      setIsEditable((prev) => (prev === next ? prev : next));
      if (!next) {
        setModalOpen(false);
      }
    };
    syncEditable();
    const observer = new MutationObserver(syncEditable);
    observer.observe(editor.view.dom, { attributes: true, attributeFilter: ["contenteditable"] });
    return () => {
      observer.disconnect();
    };
  }, [editor]);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const pendingXmlRef = useRef(xml);

  useEffect(() => {
    if (!modalOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setModalOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [modalOpen]);

  useEffect(() => {
    if (!modalOpen || xmlMode) {
      setEmbedReady(false);
      setEmbedTimedOut(false);
      return;
    }
    setEmbedReady(false);
    setEmbedTimedOut(false);
    const timeoutId = window.setTimeout(() => {
      setEmbedTimedOut(true);
    }, 6500);
    const handleMessage = (event: MessageEvent) => {
      if (typeof event.data !== "string" || !event.data.startsWith("{")) {
        return;
      }
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(event.data) as Record<string, unknown>;
      } catch {
        return;
      }
      const iframeWindow = iframeRef.current?.contentWindow;
      if (!iframeWindow) {
        return;
      }
      if (payload.event === "init") {
        window.clearTimeout(timeoutId);
        setEmbedReady(true);
        setEmbedTimedOut(false);
        iframeWindow.postMessage(
          JSON.stringify({
            action: "load",
            autosave: 0,
            xml: xml || DEFAULT_DRAWIO_XML
          }),
          "*"
        );
      } else if (payload.event === "load") {
        window.clearTimeout(timeoutId);
        setEmbedReady(true);
        setEmbedTimedOut(false);
      } else if (payload.event === "save") {
        pendingXmlRef.current = String(payload.xml ?? xml);
        iframeWindow.postMessage(
          JSON.stringify({
            action: "export",
            format: "xmlsvg",
            xml: pendingXmlRef.current,
            spin: "正在保存图表..."
          }),
          "*"
        );
      } else if (payload.event === "export") {
        const exportedData = String(payload.data ?? "");
        const svgText = decodeDataUriSvg(exportedData);
        const finalXml = pendingXmlRef.current || xml;
        setSaving(true);
        saveDrawioDiagram(options.getDocId(), {
          diagramId: diagramId || undefined,
          xml: finalXml,
          svg: svgText
        })
          .then((saved) => {
            updateAttributes({
              diagramId: saved.diagramId,
              xml: finalXml,
              svgUrl: saved.svgUrl ?? svgUrl,
              version: version + 1
            });
            setModalOpen(false);
          })
          .catch((error) => {
            options.onError?.(error instanceof Error ? error.message : "保存 DrawIO 失败");
          })
          .finally(() => setSaving(false));
      } else if (payload.event === "exit") {
        setModalOpen(false);
      }
    };
    window.addEventListener("message", handleMessage);
    return () => {
      window.clearTimeout(timeoutId);
      window.removeEventListener("message", handleMessage);
    };
  }, [modalOpen, xmlMode, xml, diagramId, svgUrl, version, options, updateAttributes]);

  const handleDownloadDrawio = () => {
    const blob = new Blob([xml || DEFAULT_DRAWIO_XML], { type: "application/xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(title || "diagram").replace(/[\\/:*?"<>|]+/g, "_")}.drawio`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleSaveRawXml = async () => {
    setSaving(true);
    try {
      const saved = await saveDrawioDiagram(options.getDocId(), {
        diagramId: diagramId || undefined,
        xml: xmlDraft
      });
      updateAttributes({
        diagramId: saved.diagramId,
        xml: xmlDraft,
        svgUrl: saved.svgUrl ?? svgUrl,
        version: version + 1
      });
      setXmlMode(false);
      setModalOpen(false);
    } catch (error) {
      options.onError?.(error instanceof Error ? error.message : "保存 DrawIO XML 失败");
    } finally {
      setSaving(false);
    }
  };

  const previewSrc = svgUrl
    ? `${svgUrl}${svgUrl.includes("?") ? "&" : "?"}v=${version}`
    : "";

  const handleImportDrawioFile = async (file: File) => {
    const text = await file.text();
    if (!text.includes("<mxfile") && !text.includes("<mxGraphModel")) {
      options.onError?.("所选文件不是有效的 .drawio / XML 流程图文件");
      return;
    }
    setXmlDraft(text);
    setSaving(true);
    try {
      const saved = await saveDrawioDiagram(options.getDocId(), {
        diagramId: diagramId || undefined,
        xml: text
      });
      updateAttributes({
        diagramId: saved.diagramId,
        xml: text,
        svgUrl: saved.svgUrl ?? svgUrl,
        version: version + 1
      });
      setXmlMode(false);
      setModalOpen(false);
    } catch (error) {
      options.onError?.(error instanceof Error ? error.message : "导入 .drawio 文件失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <NodeViewWrapper
      className={`folio-drawio-block ${selected ? "selected" : ""}`}
      contentEditable={false}
    >
      <div className="drawio-header">
        <span className="drawio-badge">
          <Workflow size={13} />
          DrawIO
        </span>
        {isEditable ? (
          <input
            className="drawio-title-input"
            value={title}
            onChange={(event) => updateAttributes({ title: event.target.value })}
            placeholder="图表标题..."
          />
        ) : (
          <span className="drawio-title-text">{title}</span>
        )}
        <div className="drawio-actions">
          {previewSrc && (
            <button
              type="button"
              className="drawio-btn"
              title="大图预览"
              onClick={() => options.onPreviewImage?.(previewSrc, title)}
            >
              <Maximize2 size={13} />
            </button>
          )}
          {isEditable && (
            <>
              <button
                type="button"
                className="drawio-btn"
                title="编辑原始 .drawio XML（离线可用）"
                onClick={() => {
                  setXmlDraft(xml);
                  setXmlMode(true);
                  setModalOpen(true);
                }}
              >
                <Code size={13} />
                <span>XML</span>
              </button>
              <button
                type="button"
                className="drawio-btn primary"
                title="打开 DrawIO 画板原地编辑"
                onClick={() => {
                  setXmlMode(false);
                  setModalOpen(true);
                }}
              >
                <Edit3 size={13} />
                <span>画板编辑</span>
              </button>
            </>
          )}
        </div>
      </div>

      <div
        className="drawio-canvas-preview"
        onDoubleClick={() => {
          if (isEditable) {
            setXmlMode(false);
            setModalOpen(true);
          } else if (previewSrc) {
            options.onPreviewImage?.(previewSrc, title);
          }
        }}
      >
        {previewSrc ? (
          <img src={previewSrc} alt={title} className="drawio-svg-img" />
        ) : (
          <div className="drawio-empty">
            <Workflow size={26} />
            <div>DrawIO 流程图已创建（点击「画板编辑」或双击开始绘制，保存后自动生成矢量 SVG）</div>
          </div>
        )}
      </div>

      {modalOpen && (
        <div className="drawio-modal-backdrop" onClick={() => setModalOpen(false)}>
          <div className="drawio-modal" onClick={(event) => event.stopPropagation()}>
            <div className="drawio-modal-top">
              <span>
                {title} ·{" "}
                {xmlMode
                  ? "XML 源码编辑（完全离线）"
                  : "DrawIO 交互画板（点击画板右上角「保存」回写文档）"}
              </span>
              <div className="drawio-modal-top-actions">
                <input
                  ref={importInputRef}
                  type="file"
                  accept=".drawio,.xml,application/xml,text/xml"
                  hidden
                  onChange={(event) => {
                    const f = event.target.files?.[0];
                    event.target.value = "";
                    if (f) void handleImportDrawioFile(f);
                  }}
                />
                <button
                  type="button"
                  className="drawio-btn"
                  title="从本地导入 .drawio / .xml 文件"
                  onClick={() => importInputRef.current?.click()}
                >
                  <Upload size={13} />
                  <span>导入 .drawio</span>
                </button>
                <button
                  type="button"
                  className="drawio-btn"
                  title="下载原始 .drawio 文件，可用本地桌面版编辑后导入 XML"
                  onClick={handleDownloadDrawio}
                >
                  <Download size={13} />
                  <span>导出 .drawio</span>
                </button>
                <button
                  type="button"
                  className="drawio-btn"
                  onClick={() => {
                    setXmlDraft(xml);
                    setXmlMode((prev) => !prev);
                  }}
                >
                  {xmlMode ? "切回画板" : "切换 XML 源码"}
                </button>
                <button
                  type="button"
                  className="drawio-btn"
                  onClick={() => setModalOpen(false)}
                >
                  <X size={14} />
                </button>
              </div>
            </div>

            {xmlMode ? (
              <div className="drawio-xml-editor">
                <textarea
                  className="drawio-xml-textarea"
                  value={xmlDraft}
                  onChange={(event) => setXmlDraft(event.target.value)}
                />
                <div className="drawio-xml-footer">
                  <span>已自动保存原始 .drawio 文件至当前文档 assets/ 目录</span>
                  <button
                    type="button"
                    className="popover-btn primary"
                    disabled={saving}
                    onClick={() => void handleSaveRawXml()}
                  >
                    {saving ? "保存中..." : "保存 XML"}
                  </button>
                </div>
              </div>
            ) : (
              <div className="drawio-iframe-stage">
                {!embedReady && (
                  <div className="drawio-loading-overlay">
                    {embedTimedOut ? (
                      <>
                        <div className="drawio-loading-title">DrawIO 外部画板加载超时或被内网拦截</div>
                        <div className="drawio-loading-desc">
                          当前网络可能无法直连 embed.diagrams.net。部署到内网或自建服务器后可在 docker-compose
                          开启内网自托管 drawio（配置 VITE_DRAWIO_URL）实现完全离线秒开；现在可先切换 XML
                          源码编辑或导出 .drawio 文件。
                        </div>
                        <div className="drawio-loading-actions">
                          <button
                            type="button"
                            className="popover-btn primary"
                            onClick={() => {
                              setXmlDraft(xml);
                              setXmlMode(true);
                            }}
                          >
                            切换到离线 XML 编辑
                          </button>
                          <button
                            type="button"
                            className="popover-btn ghost"
                            onClick={handleDownloadDrawio}
                          >
                            导出 .drawio 文件
                          </button>
                          <a
                            className="popover-btn ghost"
                            href="https://app.diagrams.net/"
                            target="_blank"
                            rel="noreferrer"
                          >
                            <ExternalLink size={12} /> 新标签测试连通性
                          </a>
                        </div>
                      </>
                    ) : (
                      <div className="drawio-loading-title">正在加载 DrawIO 画板...</div>
                    )}
                  </div>
                )}
                <iframe
                  ref={iframeRef}
                  title="Folio DrawIO Editor"
                  className="drawio-iframe"
                  referrerPolicy="no-referrer"
                  src={DEFAULT_DRAWIO_EMBED_URL}
                />
              </div>
            )}
          </div>
        </div>
      )}
    </NodeViewWrapper>
  );
}

export const DrawioBlock = Node.create<DrawioBlockOptions>({
  name: "drawioBlock",
  group: "block",
  atom: true,
  draggable: true,

  addOptions() {
    return {
      getDocId: () => "",
      onPreviewImage: undefined,
      onError: undefined
    };
  },

  addAttributes() {
    return {
      diagramId: { default: "" },
      title: { default: "架构 / 流程图" },
      xml: { default: DEFAULT_DRAWIO_XML },
      svgUrl: { default: "" },
      version: { default: 1 }
    };
  },

  parseHTML() {
    return [{ tag: "div[data-folio-drawio]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes, { "data-folio-drawio": "true" })];
  },

  addNodeView() {
    return ReactNodeViewRenderer(DrawioBlockView, {
      stopEvent: ({ event }) => {
        const target = event.target as HTMLElement | null;
        return Boolean(target?.closest(".drawio-header, .drawio-modal-backdrop"));
      },
      ignoreMutation: () => true
    });
  }
});
