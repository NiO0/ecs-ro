/** The Character Creator: the gallery, or with `?file=` the editor for one character. A `.sprite.ron` there begins a new one from that sheet. */

import { api } from "../shared/api.js";
import { button, empty, h, topbar } from "../shared/ui.js";
import "./icons.js";
import { openEditor } from "./editor.js";
import { openGallery } from "./gallery.js";

const params = new URLSearchParams(location.search);
const file = params.get("file");
try {
  if (file && !file.endsWith(".sprite.ron")) await openEditor(file, { mode: params.get("mode") ?? undefined });
  else await openGallery({ sheet: file });
} catch (e) {
  console.warn(e);
  const known = await api.studio().then(() => true, () => false);
  document.body.replaceChildren(
    topbar({ tool: "Character Creator" }).el,
    h("main.workspace", null, empty({ icon: "error", title: "This character can't be opened", text: known ? e.message : "Studio's server doesn't answer. Is its window still open?", action: button({ label: "All characters", onclick: () => (location.href = "/character/") }) })),
  );
}
document.documentElement.dataset.ready = "true"; // for the browser tests
