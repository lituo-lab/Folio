import { Extension } from "@tiptap/core";

const INDENTABLE_TYPES = ["paragraph", "heading", "blockquote"];
const MAX_INDENT = 6;

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    folioIndent: {
      increaseIndent: () => ReturnType;
      decreaseIndent: () => ReturnType;
    };
  }
}

export const FolioIndentAndTab = Extension.create({
  name: "folioIndent",

  addGlobalAttributes() {
    return [
      {
        types: INDENTABLE_TYPES,
        attributes: {
          indent: {
            default: 0,
            parseHTML: (element) => {
              const raw = Number(element.getAttribute("data-indent") ?? "0");
              return Number.isFinite(raw) && raw > 0 ? Math.min(raw, MAX_INDENT) : 0;
            },
            renderHTML: (attrs) => {
              const level = Number(attrs.indent ?? 0);
              if (!level || level <= 0) {
                return {};
              }
              return {
                "data-indent": String(level),
                style: `margin-left: ${level * 24}px;`
              };
            }
          }
        }
      }
    ];
  },

  addCommands() {
    return {
      increaseIndent:
        () =>
        ({ state, tr, dispatch }) => {
          const { from, to } = state.selection;
          let changed = false;
          state.doc.nodesBetween(from, to, (node, pos) => {
            if (INDENTABLE_TYPES.includes(node.type.name)) {
              const current = Number(node.attrs.indent ?? 0);
              if (current < MAX_INDENT) {
                tr.setNodeMarkup(pos, undefined, { ...node.attrs, indent: current + 1 });
                changed = true;
              }
              return false;
            }
            return true;
          });
          if (changed && dispatch) {
            dispatch(tr);
          }
          return changed;
        },
      decreaseIndent:
        () =>
        ({ state, tr, dispatch }) => {
          const { from, to } = state.selection;
          let changed = false;
          state.doc.nodesBetween(from, to, (node, pos) => {
            if (INDENTABLE_TYPES.includes(node.type.name)) {
              const current = Number(node.attrs.indent ?? 0);
              if (current > 0) {
                tr.setNodeMarkup(pos, undefined, { ...node.attrs, indent: current - 1 });
                changed = true;
              }
              return false;
            }
            return true;
          });
          if (changed && dispatch) {
            dispatch(tr);
          }
          return changed;
        }
    };
  },

  addKeyboardShortcuts() {
    return {
      Backspace: () => {
        const { state } = this.editor;
        const { $from, empty } = state.selection;
        if (!empty || $from.parentOffset !== 0) {
          return false;
        }
        if (this.editor.isActive("listItem") || this.editor.isActive("taskItem") || this.editor.isActive("codeBlock")) {
          return false;
        }
        const parentIndent = Number($from.parent.attrs?.indent ?? 0);
        if (parentIndent > 0 && INDENTABLE_TYPES.includes($from.parent.type.name)) {
          return this.editor.commands.decreaseIndent();
        }
        return false;
      },
      Tab: () => {
        if (this.editor.isActive("table")) {
          return this.editor.commands.goToNextCell();
        }
        if (this.editor.isActive("codeBlock")) {
          return this.editor.commands.insertContent("  ");
        }
        if (this.editor.isActive("taskItem")) {
          if (this.editor.commands.sinkListItem("taskItem")) {
            return true;
          }
          return true;
        }
        if (this.editor.isActive("listItem")) {
          if (this.editor.commands.sinkListItem("listItem")) {
            return true;
          }
          return true;
        }
        this.editor.commands.increaseIndent();
        return true;
      },
      "Shift-Tab": () => {
        if (this.editor.isActive("table")) {
          return this.editor.commands.goToPreviousCell();
        }
        if (this.editor.isActive("codeBlock")) {
          const { from } = this.editor.state.selection;
          const before = this.editor.state.doc.textBetween(Math.max(1, from - 2), from);
          if (before === "  ") {
            return this.editor.commands.deleteRange({ from: from - 2, to: from });
          }
          return true;
        }
        if (this.editor.isActive("taskItem")) {
          this.editor.commands.liftListItem("taskItem");
          return true;
        }
        if (this.editor.isActive("listItem")) {
          this.editor.commands.liftListItem("listItem");
          return true;
        }
        this.editor.commands.decreaseIndent();
        return true;
      }
    };
  }
});
