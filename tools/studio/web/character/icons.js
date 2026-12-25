/** Icons only this tool has. */
import { addIcons } from "../shared/ui.js";

addIcons({
  lasso: '<path d="M12 4c5 0 9 2.6 9 6s-4 6-9 6c-1.6 0-3-.2-4.300-.7"/><path d="M12 4c-5 0-9 2.600-9 6 0 1.900 1.300 3.500 3.300 4.600"/><circle cx="6.500" cy="16.500" r="2"/><path d="M6 18.500c0 1.500-.8 2.500-2 3"/>',
  wand: '<path d="m4 20 10-10"/><path d="M15 3v4M13 5h4M19 9v3M17.500 10.500h3M9 3v2M8 4h2"/>',
  shade: '<rect x="3" y="8" width="4.500" height="8"/><rect x="9.700" y="8" width="4.500" height="8" fill="currentColor" fill-opacity=".4"/><rect x="16.500" y="8" width="4.500" height="8" fill="currentColor"/>',
  dither: '<path fill="currentColor" stroke="none" d="M4 4h4v4H4zM12 4h4v4h-4zM8 8h4v4H8zM16 8h4v4h-4zM4 12h4v4H4zM12 12h4v4h-4zM8 16h4v4H8zM16 16h4v4h-4z"/>',
  replace: '<rect x="3" y="3" width="8" height="8" rx="1.500"/><rect x="13" y="13" width="8" height="8" rx="1.500" fill="currentColor"/><path d="M15 5h2a2 2 0 0 1 2 2v2M9 19H7a2 2 0 0 1-2-2v-2"/>',
  onion: '<circle cx="9" cy="12" r="6"/><circle cx="15" cy="12" r="6" stroke-dasharray="2.500 2.500"/>',
  stamp: '<path d="M9 13c0-2-1.500-3-1.500-5.500a4.500 4.500 0 0 1 9 0C16.500 10 15 11 15 13"/><path d="M5 13h14v4H5zM6 21h12"/>',
  "flip-x": '<path d="M12 3v18" stroke-dasharray="2.500 2.500"/><path d="M9 7v10H3zM15 7v10h6z"/>',
  "flip-y": '<path d="M3 12h18" stroke-dasharray="2.500 2.500"/><path d="M7 9h10V3zM7 15h10v6z"/>',
  outline: '<path d="M8 4h8v4h4v8h-4v4H8v-4H4V8h4z"/>',
  pose: '<circle cx="12" cy="4.500" r="2"/><path d="M12 7v7M12 9 6.500 7M12 9l5-3.500M12 14l-4 6.500M12 14l4.500 6.500"/>',
  anchor: '<circle cx="12" cy="5" r="2"/><path d="M12 7v14M8 11h8M4 14c0 4 3.500 7 8 7s8-3 8-7"/>',
});
