import { useEffect, useState } from "react";
import type { Editor } from "@tiptap/react";

interface EditableObserverEntry {
  dom: Element;
  observer: MutationObserver;
  listeners: Set<(editable: boolean) => void>;
}

const editableObservers = new WeakMap<Editor, EditableObserverEntry>();

function getEditorDom(editor: Editor): Element | null {
  if (editor.isDestroyed) return null;
  try {
    return editor.view?.dom ?? null;
  } catch {
    return null;
  }
}

function subscribeEditorEditable(
  editor: Editor,
  listener: (editable: boolean) => void
): () => void {
  const dom = getEditorDom(editor);
  if (!dom) {
    return () => {};
  }
  let entry = editableObservers.get(editor);
  if (entry && entry.dom !== dom) {
    entry.observer.disconnect();
    editableObservers.delete(editor);
    entry = undefined;
  }
  if (!entry) {
    const listeners = new Set<(editable: boolean) => void>();
    const notify = () => {
      const next = editor.isEditable;
      for (const callback of listeners) {
        callback(next);
      }
    };
    const observer = new MutationObserver(notify);
    observer.observe(dom, {
      attributes: true,
      attributeFilter: ["contenteditable"]
    });
    entry = { dom, observer, listeners };
    editableObservers.set(editor, entry);
  }
  entry.listeners.add(listener);
  return () => {
    const current = editableObservers.get(editor);
    if (!current) return;
    current.listeners.delete(listener);
    if (current.listeners.size === 0) {
      current.observer.disconnect();
      editableObservers.delete(editor);
    }
  };
}

/**
 * Tracks `editor.isEditable` for custom NodeViews using one shared
 * `MutationObserver` per `editor.view.dom` rather than one observer per block.
 */
export function useEditorEditable(editor: Editor): boolean {
  const [isEditable, setIsEditable] = useState(() => editor.isEditable);

  useEffect(() => {
    const sync = (next = editor.isEditable) => {
      setIsEditable((prev) => (prev === next ? prev : next));
    };
    sync(editor.isEditable);
    return subscribeEditorEditable(editor, sync);
  }, [editor]);

  return isEditable;
}
