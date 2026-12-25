/** `/map/?file=art/maps/x.map.json` or `...x.level.ron` opens it; without a file there are all maps to choose from. */

import { api } from "/shared/api.js";
import { button, empty, h } from "/shared/ui.js";
import { openApp } from "./app.js";
import { MapDoc } from "./document.js";

const params = new URLSearchParams(location.search);
const file = params.get("file");
const wait = h("div.loading", { role: "status" }, "Opening the map...");

async function start() {
  if (!file) return void (await (await import("./start.js")).startPage());
  document.body.replaceChildren(wait);
  const [catalog, doc] = await Promise.all([api.catalog(), MapDoc.open(file)]);
  await openApp(doc, { catalog });
}

start().catch((e) => {
  console.warn(e);
  document.body.replaceChildren(h("main", { style: { height: "100vh" } }, empty({ icon: "error", title: "This map can't be opened", text: e.message, action: button({ label: "All maps", kind: "primary", onclick: () => (location.href = location.pathname) }) })));
});
