import { useEffect, useState } from "react";
import type { OutlineItem } from "../components/FolioEditor";

export function useOutlineObserver(
  paneRef: React.RefObject<HTMLElement | null>,
  outline: OutlineItem[],
  activeDocId: string | undefined
) {
  const [activeOutlineIndex, setActiveOutlineIndex] = useState(0);

  useEffect(() => {
    const pane = paneRef.current;
    if (!pane || outline.length === 0) {
      setActiveOutlineIndex(0);
      return;
    }
    const headingEls = Array.from(
      pane.querySelectorAll<HTMLElement>(
        ".folio-prosemirror .ProseMirror h1, .folio-prosemirror .ProseMirror h2, .folio-prosemirror .ProseMirror h3, .folio-prosemirror .ProseMirror h4"
      )
    );
    if (headingEls.length === 0) {
      return;
    }
    const observer = new IntersectionObserver(
      () => {
        let bestIndex = 0;
        let bestTop = -Infinity;
        const paneTop = pane.getBoundingClientRect().top;
        for (let i = 0; i < headingEls.length; i += 1) {
          const relativeTop = headingEls[i].getBoundingClientRect().top - paneTop;
          if (relativeTop <= 120 && relativeTop > bestTop) {
            bestTop = relativeTop;
            bestIndex = i;
          }
        }
        setActiveOutlineIndex(Math.min(bestIndex, outline.length - 1));
      },
      { root: pane, rootMargin: "-40px 0px -60% 0px", threshold: [0, 0.5, 1] }
    );
    headingEls.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [paneRef, outline, activeDocId]);

  return { activeOutlineIndex, setActiveOutlineIndex };
}
