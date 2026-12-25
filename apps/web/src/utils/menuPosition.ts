export function computeMenuPosition(
  anchorX: number,
  anchorY: number,
  menuWidth: number,
  menuHeight: number,
  margin = 8
): { x: number; y: number } {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const x = Math.min(Math.max(margin, anchorX), Math.max(margin, vw - menuWidth - margin));
  let y = anchorY;
  if (anchorY + menuHeight > vh - margin) {
    // Flip above cursor when space allows, otherwise pin cleanly inside viewport bottom
    y = anchorY - menuHeight >= margin ? anchorY - menuHeight : vh - menuHeight - margin;
  }
  return { x, y: Math.max(margin, y) };
}
