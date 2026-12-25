/** Brushes that work on whole cells. */

/**
 * Puts such a brush where it covers as many cells as it says: over the middle of a cell if that's an odd number, over a corner if
 * it's even. Else a brush of three cells would change two or four, depending on where in a cell the pointer is.
 * @param {{x: number, z: number, radius: number, shape?: "round" | "square"}} brush
 */
export function onCells({ x, z, radius, ...more }) {
  const across = Math.max(1, Math.round(radius * 2));
  const middle = (v) => (across % 2 ? Math.floor(v) + 0.5 : Math.round(v));
  return { ...more, x: middle(x), z: middle(z), radius: across / 2 };
}
