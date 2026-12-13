import { Extension, mergeAttributes, Node, type Editor, type Range } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import Suggestion, { type SuggestionKeyDownProps, type SuggestionProps } from "@tiptap/suggestion";
import { PluginKey } from "@tiptap/pm/state";
import { FileText } from "lucide-react";

export interface DocTitleEntry {
  id: string;
  title: string;
  docNumber?: number;
}

export interface DocLinkOptions {
  getTitleById: (docId: string) => string | undefined;
  onNavigateDoc: (docId: string) => void;
}

function DocLinkView(props: NodeViewProps) {
  const { node, extension } = props;
  const options = extension.options as DocLinkOptions;
  const docId = String(node.attrs.docId ?? "");
  const fallbackTitle = String(node.attrs.title ?? docId);
  const liveTitle = options.getTitleById(docId) ?? fallbackTitle;

  return (
    <NodeViewWrapper as="span" className="folio-doc-link" contentEditable={false}>
      <button
        type="button"
        className="doc-link-chip"
        title={`打开文档：${liveTitle}`}
        onClick={() => options.onNavigateDoc(docId)}
      >
        <FileText size={12} />
        <span>{liveTitle}</span>
      </button>
    </NodeViewWrapper>
  );
}

export const DocLink = Node.create<DocLinkOptions>({
  name: "docLink",
  inline: true,
  group: "inline",
  atom: true,

  addOptions() {
    return {
      getTitleById: () => undefined,
      onNavigateDoc: () => {}
    };
  },

  addAttributes() {
    return {
      docId: { default: "" },
      title: { default: "" }
    };
  },

  parseHTML() {
    return [{ tag: "span[data-folio-doc-link]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "span",
      mergeAttributes(HTMLAttributes, { "data-folio-doc-link": "true" }),
      `[[${HTMLAttributes.title ?? HTMLAttributes.docId ?? ""}]]`
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(DocLinkView);
  }
});

export interface DocLinkMenuState {
  open: boolean;
  query: string;
  items: DocTitleEntry[];
  selectedIndex: number;
  coords: { top: number; left: number } | null;
  selectItem: (item: DocTitleEntry) => void;
}

const docLinkSuggestionPluginKey = new PluginKey("folioDocLinkSuggestion");

export function createDocLinkSuggestionExtension(
  getAllDocs: () => DocTitleEntry[],
  onStateChange: (state: DocLinkMenuState) => void
) {
  let activeProps: SuggestionProps<DocTitleEntry> | null = null;
  let selectedIndex = 0;

  const emitState = (open: boolean) => {
    if (!open || !activeProps) {
      onStateChange({
        open: false,
        query: "",
        items: [],
        selectedIndex: 0,
        coords: null,
        selectItem: () => {}
      });
      return;
    }
    const rect = activeProps.clientRect?.();
    const currentProps = activeProps;
    onStateChange({
      open: true,
      query: currentProps.query,
      items: currentProps.items,
      selectedIndex,
      coords: rect ? { top: rect.bottom + 6, left: rect.left } : null,
      selectItem: (item) => currentProps.command(item)
    });
  };

  return Extension.create({
    name: "folioDocLinkSuggestion",
    addProseMirrorPlugins() {
      return [
        Suggestion<DocTitleEntry>({
          editor: this.editor,
          pluginKey: docLinkSuggestionPluginKey,
          char: "[[",
          allowSpaces: true,
          items: ({ query }) => {
            const normalized = query.trim().toLowerCase();
            const docs = getAllDocs();
            if (!normalized) {
              return docs.slice(0, 12);
            }
            return docs
              .filter((doc) => doc.title.toLowerCase().includes(normalized))
              .slice(0, 12);
          },
          command: ({ editor, range, props }: { editor: Editor; range: Range; props: DocTitleEntry }) => {
            editor
              .chain()
              .focus()
              .deleteRange(range)
              .insertContent([
                {
                  type: "docLink",
                  attrs: { docId: props.id, title: props.title }
                },
                { type: "text", text: " " }
              ])
              .run();
          },
          render: () => ({
            onStart: (props) => {
              activeProps = props;
              selectedIndex = 0;
              emitState(true);
            },
            onUpdate: (props) => {
              activeProps = props;
              if (selectedIndex >= props.items.length) {
                selectedIndex = 0;
              }
              emitState(true);
            },
            onKeyDown: ({ event }: SuggestionKeyDownProps) => {
              if (!activeProps || activeProps.items.length === 0) {
                return false;
              }
              if (event.key === "ArrowDown") {
                event.preventDefault();
                selectedIndex = (selectedIndex + 1) % activeProps.items.length;
                emitState(true);
                return true;
              }
              if (event.key === "ArrowUp") {
                event.preventDefault();
                selectedIndex =
                  (selectedIndex - 1 + activeProps.items.length) % activeProps.items.length;
                emitState(true);
                return true;
              }
              if (event.key === "Enter") {
                event.preventDefault();
                const target = activeProps.items[selectedIndex];
                if (target) {
                  activeProps.command(target);
                }
                return true;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                activeProps = null;
                emitState(false);
                return true;
              }
              return false;
            },
            onExit: () => {
              activeProps = null;
              selectedIndex = 0;
              emitState(false);
            }
          })
        })
      ];
    }
  });
}
