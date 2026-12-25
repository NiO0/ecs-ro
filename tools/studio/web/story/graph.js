/**
 * The conversation as cards with lines between them. It shows what it's given and tells what the person does; changing the
 * conversation is up to `talk.js`.
 *
 * Every card is a node, except the first: it says where the talk opens. A **way** (see `lib/storybook/edits.js`) is what a line belongs to.
 */

import { CLOSE } from "/lib/dialogue.js";
import { nodeById } from "/lib/storybook/book.js";
import { startWays, waysFrom, waysOf } from "/lib/storybook/edits.js";
import { ENTRY, backLinks, freeSpot, layout } from "/lib/storybook/layout.js";
import { START_CARD } from "/lib/storybook/notes.js";
import { EFFECT_ICONS, sayEffect, sayWhen } from "/lib/storybook/words.js";
import { drag, fill, h, icon, liveCanvas } from "/shared/ui.js";
import { speakerFace, speakerOf } from "./faces.js";
import { story } from "./state.js";

const ZOOMS = [0.1, 0.15, 0.2, 0.25, 0.33, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.15, 1.3, 1.5, 1.75, 2];
/** Below this, words are too small to read, so cards show their name big instead. */
const FAR = 0.42;
const wayKey = (way) => `${way.kind}:${way.index}`;
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

export class Graph {
  /**
   * @param {object} on what the person does
   * @param {(uids: string[], part?: {name: string, index: number}) => void} on.select @param {(uid: string, part?: object) => void} on.open double click
   * @param {(e: MouseEvent, what: {uid?: string, way?: object, point: [number, number]}) => void} on.menu
   * @param {(uid: string, way: object, to: string | null, point: [number, number]) => void} on.link a line was drawn; `to` is a card's uid, or null for empty space
   * @param {(point: [number, number]) => void} on.create @param {(places: Record<string, [number, number]>) => void} on.move by uid, of every card
   * @param {(zoom: number) => void} on.zoom
   */
  constructor(on) {
    this.on = on;
    this.view = { x: 40, y: 40, zoom: 1 };
    this.views = new Map();
    this.cards = new Map();
    this.selected = new Set();
    this.places = new Map();
    this.back = new Set();
    this.routes = new Map();
    this.tool = "move";
    this.playing = null;
    this.visited = new Set();
    this.hovered = null;

    this.svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    this.svg.classList.add("edges");
    this.world = h("div.graph-world", null, this.svg);
    this.marquee = h("div.marquee", { hidden: true });
    this.map = h("canvas.minimap", { "aria-hidden": "true" });
    this.el = h("div.graph", { tabIndex: 0, role: "application", "aria-label": "The conversation's nodes" }, this.world, this.marquee, this.map);
    this.mapLive = liveCanvas(this.map, (ctx, w, hh) => this.drawMap(ctx, w, hh));

    this.listen();
    new ResizeObserver(() => this.applyView()).observe(this.el);
  }

  // ---- What's shown -----------------------------------------------------------------------------------

  /**
   * Shows a conversation.
   * @param {string} id @param {object} talk @param {{places?: Record<string, [number, number]> | null, marks?: Map<string, {severity: string, text: string}>}} o `places`: put
   *   by hand, by node id
   */
  show(id, talk, { places = null, marks = new Map() } = {}) {
    const other = this.id !== id;
    if (other) {
      if (this.id) this.views.set(this.id, { ...this.view });
      for (const { el } of this.cards.values()) el.remove();
      this.cards.clear();
      this.selected.clear();
      this.places = new Map();
      this.hovered = null;
    }
    this.id = id;
    this.talk = talk;
    this.manual = places;
    this.marks = marks;
    this.draw();
    if (other) {
      const known = this.views.get(id);
      if (known) this.setView(known);
      else this.fit({ first: true });
    }
  }

  draw() {
    if (!this.el.isConnected) return;
    const { talk } = this;
    // The cards are measured as they are close by, however far away one looks from.
    this.el.classList.remove("far");
    // While the layout is automatic, what's looked at stays where it is on the screen.
    const anchor = this.selected.size ? [...this.selected][0] : (this.playing ?? START_CARD);
    const before = this.places.get(anchor);

    const wanted = new Map([[START_CARD, null], ...talk.nodes.map((n) => [n.uid, n])]);
    const byId = new Map(talk.nodes.map((n) => [n.id, n.uid]));
    this.uidOf = (nodeId) => byId.get(nodeId);
    for (const [uid, card] of this.cards) {
      if (wanted.has(uid)) continue;
      card.el.remove();
      this.cards.delete(uid);
      this.selected.delete(uid);
    }
    const links = [...wanted.keys()].map((uid) => ({ id: uid, links: waysFrom(talk, uid).map((w) => ({ to: byId.get(w.to), key: wayKey(w) })) }));
    this.back = new Set();
    const { back } = backLinks(links);
    for (const card of links) card.links.forEach((l, i) => back.has(`${card.id}:${i}`) && this.back.add(`${card.id} ${l.key}`));

    for (const [uid, node] of wanted) this.drawCard(uid, node);
    this.arrange();
    const after = this.places.get(anchor);
    if (before && after && !this.manual) {
      this.view.x += (before[0] - after[0]) * this.view.zoom;
      this.view.y += (before[1] - after[1]) * this.view.zoom;
    }
    this.drawEdges();
    this.applyView();
  }

  drawCard(uid, node) {
    let card = this.cards.get(uid);
    if (!card) {
      const el = h("article.node", { dataset: { uid } });
      this.world.append(el);
      this.cards.set(uid, (card = { uid, el, key: "", w: 0, h: 0, ports: new Map() }));
    }
    const mark = this.marks.get(uid);
    const parts = node ? this.nodeParts(node, mark) : this.startParts();
    if (parts.key !== card.key) {
      card.key = parts.key;
      card.el.className = `node ${parts.kind}`;
      fill(card.el, parts.content());
      card.w = card.el.offsetWidth;
      card.h = card.el.offsetHeight;
      card.el.style.setProperty("--height", `${card.h}px`);
      card.ports = new Map([...card.el.querySelectorAll("[data-way]")].map((row) => [row.dataset.way, row.offsetTop + row.offsetHeight / 2]));
    }
    card.name = node?.id ?? "Start";
    card.el.classList.toggle("selected", this.selected.has(uid));
    card.el.classList.toggle("playing", this.playing === uid);
    card.el.classList.toggle("visited", this.visited.has(uid) && this.playing !== uid);
    return card;
  }

  startParts() {
    const { talk, id } = this;
    const rows = talk.starts.map((s) => sayWhen(s.when, story.names) || "always");
    const ways = startWays(talk);
    return {
      key: JSON.stringify([rows, ways, ways.map((w) => this.isBack(START_CARD, w))]),
      kind: "start-card",
      content: () => [
        h("header", null, icon("play"), h("b", null, "The talk begins")),
        h("div.ways", null, ways.map((w, i) => this.wayRow(START_CARD, w, w.kind === "default" ? h("span.faint", null, talk.starts.length ? "Otherwise" : "Here") : h("span.when-row", { dataset: { part: `start:${i}` } }, h("span.faint", null, "When "), rows[i])))),
      ],
      id,
    };
  }

  nodeParts(node, mark) {
    const { talk, id } = this;
    const who = speakerOf(id, talk, node);
    const effects = node.effects.map((e) => sayEffect(e, story.names));
    const whens = (node.then.choices ?? []).map((c) => (c.when?.length ? sayWhen(c.when, story.names) : ""));
    const ways = waysOf(node);
    const same = (node.speaker ?? talk.speaker) === talk.speaker;
    return {
      key: JSON.stringify([node, who, effects, whens, mark, ways.map((w) => [this.isBack(node.uid, w), Boolean(nodeById(talk, w.to))])]),
      kind: `${node.speaker === "player" ? "by-player" : same ? "" : "by-other"} ${mark ? `has-${mark.severity}` : ""}`,
      content: () => [
        h(
          "header",
          null,
          !same && speakerFace(node.speaker, 20, id),
          h("b.cut", null, node.id),
          !same && h("span.speaker.cut", null, who.name),
          h("span.grow"),
          mark && h("span.mark", { class: mark.severity, tip: mark.text }, icon(mark.severity)),
        ),
        node.note && h("p.node-note", null, node.note),
        h("div.say", null, node.say.map((line, i) => h("p", { dataset: { part: `say:${i}` }, class: !line.trim() && "blank" }, line || "Nothing yet"))),
        node.effects.length > 0 &&
          h("div.does", null, node.effects.map((e, i) => h("div.does-row", { dataset: { part: `effect:${i}` } }, icon(EFFECT_ICONS[e.kind] ?? "warning"), h("span", null, effects[i])))),
        h("div.ways", null, [
          ways.filter((w) => w.kind === "effect").map((w) => this.wayRow(node.uid, w, h("span.faint", null, "If not ready"))),
          node.then.kind === "Next" && this.wayRow(node.uid, ways.find((w) => w.kind === "next"), h("span.faint", null, "Next")),
          node.then.kind === "End" && h("div.way.end", { dataset: { way: "next:0" } }, h("span.faint", null, "The talk ends"), this.port()),
          node.then.choices?.map((c, i) => this.wayRow(node.uid, { kind: "choice", index: i, to: c.to }, h("span.choice", { dataset: { part: `choice:${i}` } }, h("span", { class: !c.label && "faint" }, c.label || "No words yet"), whens[i] && h("small.when", null, icon("lock"), h("span", null, `if ${whens[i]}`))))),
          node.then.kind === "?" && h("div.way.end", null, h("span.bad-text", null, node.then.raw)),
        ]),
      ],
    };
  }

  isBack(uid, way) {
    return this.back.has(`${uid} ${wayKey(way)}`);
  }

  wayRow(uid, way, words) {
    const { talk } = this;
    const to = nodeById(talk, way.to);
    const ends = !to && way.to === CLOSE;
    const back = to && this.isBack(uid, way);
    return h(
      "div.way",
      { dataset: { way: wayKey(way) }, class: [`way-${way.kind}`, !to && !ends && "dead"] },
      words,
      ends && h("span.goal", null, "ends"),
      !to && !ends && h("span.goal.bad-text", { tip: "This leads nowhere" }, icon("warning"), way.to || "nowhere"),
      back && h("button.goal.back", { type: "button", tabIndex: -1, tip: "Goes back there. Click to look", dataset: { to: this.uidOf(way.to) } }, icon("undo"), way.to),
      this.port(),
    );
  }
  port() {
    return h("span.port", { tip: "Drag to where this leads" });
  }

  // ---- Where cards are ----------------------------------------------------------------------------------

  arrange() {
    const cards = [...this.cards.values()].map((c) => ({ id: c.uid, w: c.w, h: c.h, links: waysFrom(this.talk, c.uid).map((w) => ({ to: this.uidOf(w.to), y: c.ports.get(wayKey(w)) ?? c.h / 2 })) }));
    if (this.manual) {
      this.routes = new Map();
      const names = new Map(this.talk.nodes.map((n) => [n.uid, n.id]));
      const places = new Map();
      const missing = [];
      for (const c of cards) {
        const at = this.manual[c.id === START_CARD ? START_CARD : names.get(c.id)];
        if (at) places.set(c.id, [...at]);
        else missing.push(c);
      }
      // New ones go to the right of what leads to them, where there's room.
      for (const c of missing) {
        const known = this.places.get(c.id);
        const from = cards.find((o) => places.has(o.id) && o.links.some((l) => l.to === c.id));
        const [x, y] = from ? places.get(from.id) : [0, 0];
        const taken = cards.filter((o) => places.has(o.id)).map((o) => ({ x: places.get(o.id)[0], y: places.get(o.id)[1], w: o.w, h: o.h }));
        const wish = known ?? (from ? [x + from.w + 84, y + from.links.find((l) => l.to === c.id).y - ENTRY] : [0, 0]);
        places.set(c.id, freeSpot(taken, { x: wish[0], y: wish[1], w: c.w, h: c.h }));
      }
      this.places = places;
    } else {
      const key = JSON.stringify(cards);
      if (key !== this.layoutKey || this.layoutId !== this.id) {
        this.auto = layout(cards);
        this.layoutKey = key;
        this.layoutId = this.id;
      }
      this.places = new Map(this.auto.places);
      this.routes = this.auto.routes;
    }
    for (const card of this.cards.values()) this.put(card);
  }

  put(card) {
    const [x, y] = this.places.get(card.uid);
    card.el.style.transform = `translate(${x}px, ${y}px)`;
  }

  /** Every card's place, by node id, for the layout file. */
  allPlaces() {
    const names = new Map(this.talk.nodes.map((n) => [n.uid, n.id]));
    return Object.fromEntries([...this.places].filter(([uid]) => uid === START_CARD || names.has(uid)).map(([uid, [x, y]]) => [names.get(uid) ?? START_CARD, [Math.round(x), Math.round(y)]]));
  }

  // ---- Lines --------------------------------------------------------------------------------------------

  drawEdges() {
    const out = [];
    const chosen = (uid) => this.selected.has(uid) || this.hovered === uid;
    for (const card of this.cards.values()) {
      const ways = waysFrom(this.talk, card.uid);
      ways.forEach((way, i) => {
        const to = this.uidOf(way.to);
        const target = to && this.cards.get(to);
        if (!target || !card.ports.has(wayKey(way))) return;
        const back = this.isBack(card.uid, way);
        const strong = chosen(card.uid) || chosen(to);
        // A line back across everything only while it's asked about.
        if (back && !strong) return;
        const been = this.visited.has(card.uid) && (this.visited.has(to) || this.playing === to);
        const d = this.path(card, way, target, this.routes.get(`${card.uid}:${i}`), back);
        const [hx, hy] = [this.places.get(to)[0] - 1, this.places.get(to)[1] + ENTRY];
        const head = `M${hx} ${hy} l-9 -4.5 v9z`;
        const kind = [back && "back", strong && "strong", been && "been"].filter(Boolean).join(" ");
        out.push([strong ? 1 : 0, `<g class="edge ${kind}" data-from="${card.uid}" data-way="${wayKey(way)}"><path class="hit" d="${d}"/><path class="line" d="${d}"/><path class="head" d="${head}"/></g>`]);
      });
    }
    out.sort((a, b) => a[0] - b[0]);
    this.svg.innerHTML = out.map(([, s]) => s).join("");
  }

  path(card, way, target, lanes, back) {
    const [x, y] = this.places.get(card.uid);
    const [tx, ty] = this.places.get(target.uid);
    const from = [x + card.w, y + card.ports.get(wayKey(way))];
    const to = [tx - 9, ty + ENTRY];
    if (back || to[0] < from[0] + 12) {
      // Round the outside: out to the right, over or under both, and in from the left.
      const above = Math.min(y, ty) - 26;
      const reach = 46;
      return `M${from[0]} ${from[1]} C${from[0] + reach} ${from[1]} ${from[0] + reach} ${above} ${from[0]} ${above} L${to[0]} ${above} C${to[0] - reach} ${above} ${to[0] - reach} ${to[1]} ${to[0]} ${to[1]}`;
    }
    let d = `M${from[0]} ${from[1]}`;
    let at = from;
    const bend = ([bx, by]) => {
      const half = Math.max(26, (bx - at[0]) / 2);
      d += ` C${at[0] + half} ${at[1]} ${bx - half} ${by} ${bx} ${by}`;
      at = [bx, by];
    };
    for (const [left, right, ly] of lanes ?? []) {
      bend([left, ly]);
      d += ` L${right} ${ly}`;
      at = [right, ly];
    }
    bend(to);
    return d;
  }

  // ---- Looking around ---------------------------------------------------------------------------------------

  applyView() {
    const { x, y, zoom } = this.view;
    this.world.style.transform = `translate(${x}px, ${y}px) scale(${zoom})`;
    this.showFar();
    this.el.style.setProperty("--zoom", zoom);
    this.el.style.backgroundPosition = `${x}px ${y}px`;
    this.el.style.backgroundSize = `${24 * zoom * (zoom < 0.5 ? 2 : 1)}px ${24 * zoom * (zoom < 0.5 ? 2 : 1)}px`;
    this.on.zoom?.(zoom);
    this.mapLive.redraw();
  }
  showFar() {
    this.el.classList.toggle("far", this.view.zoom < FAR);
  }
  setView(view) {
    Object.assign(this.view, view);
    this.applyView();
  }
  /** The point of the world under a point of the window. */
  worldPoint(e) {
    const box = this.el.getBoundingClientRect();
    return [(e.clientX - box.left - this.view.x) / this.view.zoom, (e.clientY - box.top - this.view.y) / this.view.zoom];
  }
  zoomTo(zoom, at) {
    const { clientWidth, clientHeight } = this.el;
    const [cx, cy] = at ?? [clientWidth / 2, (clientHeight - this.covered) / 2];
    const by = zoom / this.view.zoom;
    this.setView({ x: cx - (cx - this.view.x) * by, y: cy - (cy - this.view.y) * by, zoom });
  }
  zoomBy(way, at) {
    const { zoom } = this.view;
    const next = way > 0 ? ZOOMS.find((z) => z > zoom + 0.001) : ZOOMS.findLast((z) => z < zoom - 0.001);
    if (next) this.zoomTo(next, at);
  }
  /** How much of the bottom something else covers, such as the box of the play test. */
  get covered() {
    return this.cover ?? 0;
  }
  bounds(uids = [...this.cards.keys()]) {
    const boxes = uids.map((uid) => ({ card: this.cards.get(uid), at: this.places.get(uid) })).filter((b) => b.card && b.at);
    return {
      left: Math.min(...boxes.map((b) => b.at[0])), top: Math.min(...boxes.map((b) => b.at[1])),
      right: Math.max(...boxes.map((b) => b.at[0] + b.card.w)), bottom: Math.max(...boxes.map((b) => b.at[1] + b.card.h)),
    };
  }
  /** Shows everything, or some cards. When a conversation is opened, only as far as it can still be read. */
  fit({ uids, first = false } = {}) {
    const { left, top, right, bottom } = this.bounds(uids);
    const [w, hh] = [this.el.clientWidth, this.el.clientHeight - this.covered];
    if (!w || !Number.isFinite(left)) return;
    const pad = 36;
    const zoom = clamp(Math.min((w - 2 * pad) / (right - left), (hh - 2 * pad) / (bottom - top)), ZOOMS[0], 1);
    if (first && zoom < 0.62) {
      const start = this.places.get(START_CARD);
      const card = this.cards.get(START_CARD);
      const near = 0.85;
      return this.setView({ zoom: near, x: pad - start[0] * near, y: clamp(hh / 2 - (start[1] + card.h / 2) * near, hh - pad - bottom * near, pad - top * near) });
    }
    this.setView({ zoom, x: (w - (right + left) * zoom) / 2, y: (hh - (bottom + top) * zoom) / 2 });
  }
  /** Moves the view as little as needed to see a card. */
  reveal(uid) {
    const card = this.cards.get(uid);
    const at = this.places.get(uid);
    if (!card || !at) return;
    if (this.view.zoom < 0.5) this.zoomTo(0.8);
    const { zoom } = this.view;
    const [w, hh] = [this.el.clientWidth, this.el.clientHeight - this.covered];
    const pad = 28;
    const move = (from, size, room, now) => {
      const a = from * zoom + now;
      const b = a + size * zoom;
      if (size * zoom + 2 * pad > room || a < pad) return now + pad - a;
      return b > room - pad ? now + room - pad - b : now;
    };
    const next = { x: move(at[0], card.w, w, this.view.x), y: move(at[1], card.h, hh, this.view.y) };
    // Not under the small map in the corner either.
    if (!this.covered && next.x + (at[0] + card.w) * zoom > w - 196 && card.h * zoom + 2 * pad + 124 < hh) next.y = Math.min(next.y, hh - 124 - pad - (at[1] + card.h) * zoom);
    if (Math.abs(next.x - this.view.x) + Math.abs(next.y - this.view.y) < 1) return;
    this.world.classList.add("gliding");
    setTimeout(() => this.world.classList.remove("gliding"), 220);
    this.setView(next);
  }

  // ---- Choosing ----------------------------------------------------------------------------------------------

  select(uids) {
    this.selected = new Set(uids);
    for (const [uid, card] of this.cards) card.el.classList.toggle("selected", this.selected.has(uid));
    this.drawEdges();
    this.mapLive.redraw();
  }
  hover(uid) {
    if (this.hovered === uid) return;
    this.hovered = uid;
    this.drawEdges();
  }
  play(uid, visited = new Set()) {
    this.playing = uid;
    this.visited = visited;
    for (const [id, card] of this.cards) {
      card.el.classList.toggle("playing", uid === id);
      card.el.classList.toggle("visited", visited.has(id) && uid !== id);
    }
    this.drawEdges();
    if (uid) this.reveal(uid);
  }
  /** The next card in a direction, for the arrow keys. */
  neighbour(uid, key) {
    const { talk } = this;
    if (key === "ArrowRight") return waysFrom(talk, uid).map((w) => this.uidOf(w.to)).find(Boolean);
    const at = this.places.get(uid);
    const card = this.cards.get(uid);
    if (!at) return START_CARD;
    if (key === "ArrowLeft") {
      const id = talk.nodes.find((n) => n.uid === uid)?.id;
      const from = [...this.cards.keys()].filter((c) => waysFrom(talk, c).some((w) => w.to === id));
      // The way the talk came, rather than one that comes back.
      return from.sort((a, b) => this.places.get(a)[0] - this.places.get(b)[0]).find((c) => this.places.get(c)[0] < at[0]) ?? from[0];
    }
    const sign = key === "ArrowDown" ? 1 : -1;
    const middle = at[0] + card.w / 2;
    const others = [...this.cards.values()].filter((c) => c.uid !== uid && sign * (this.places.get(c.uid)[1] - at[1]) > 4);
    const far = (c) => Math.abs(this.places.get(c.uid)[0] + c.w / 2 - middle) * 3 + Math.abs(this.places.get(c.uid)[1] - at[1]);
    return others.sort((a, b) => far(a) - far(b))[0]?.uid;
  }

  cardAt([x, y]) {
    return [...this.cards.values()].reverse().find((c) => {
      const [cx, cy] = this.places.get(c.uid);
      return x >= cx && x <= cx + c.w && y >= cy && y <= cy + c.h;
    });
  }

  // ---- Mouse ---------------------------------------------------------------------------------------------------

  listen() {
    const partOf = (target) => {
      const part = target.closest?.("[data-part]")?.dataset.part;
      if (!part) return undefined;
      const [name, index] = part.split(":");
      return { name, index: Number(index) };
    };
    const wayAt = (target) => {
      const row = target.closest?.("[data-way]");
      if (!row) return null;
      const [kind, index] = row.dataset.way.split(":");
      return { kind, index: Number(index) };
    };
    drag(this.el, {
      threshold: 4,
      buttons: [0, 1, 2],
      start: (e) => {
        const { target } = e;
        if (target === this.map || target.closest("button")) return false;
        this.el.focus({ preventScroll: true });
        const uid = target.closest(".node")?.dataset.uid;
        const base = { x: this.view.x, y: this.view.y };
        if (e.button) return { type: "pan", base, right: e.button === 2, uid };
        if (target.closest(".port")) return { type: "link", uid, way: wayAt(target) };
        const edge = target.closest(".edge");
        if (edge) return { type: "edge", uid: edge.dataset.from, way: wayAt(target) };
        if (uid) {
          const add = e.ctrlKey || e.shiftKey || e.metaKey;
          const was = this.selected.has(uid);
          if (add) this.on.select(was ? [...this.selected].filter((u) => u !== uid) : [...this.selected, uid]);
          else if (!was) this.on.select([uid], partOf(target));
          return { type: "node", uid, was: was && !add, part: partOf(target), from: new Map([...this.selected].map((u) => [u, this.places.get(u)])) };
        }
        return e.shiftKey || this.tool === "select" ? { type: "box", from: this.worldPoint(e), add: e.ctrlKey ? [...this.selected] : [] } : { type: "pan", base };
      },
      move: (e, { dx, dy, data }) => {
        const { zoom } = this.view;
        if (data.type === "pan") {
          this.el.classList.add("panning");
          this.setView({ x: data.base.x + dx, y: data.base.y + dy });
        } else if (data.type === "node") {
          this.el.classList.add("moving");
          for (const [uid, [x, y]] of data.from) {
            this.places.set(uid, [Math.round(x + dx / zoom), Math.round(y + dy / zoom)]);
            this.put(this.cards.get(uid));
          }
          if (!this.manual) this.routes = new Map();
          this.drawEdges();
          this.mapLive.redraw();
        } else if (data.type === "link") this.dragLink(data, this.worldPoint(e));
        else if (data.type === "box") {
          const to = this.worldPoint(e);
          const [a, b] = [data.from, to];
          const box = { left: Math.min(a[0], b[0]), top: Math.min(a[1], b[1]), right: Math.max(a[0], b[0]), bottom: Math.max(a[1], b[1]) };
          Object.assign(this.marquee.style, { left: `${box.left * zoom + this.view.x}px`, top: `${box.top * zoom + this.view.y}px`, width: `${(box.right - box.left) * zoom}px`, height: `${(box.bottom - box.top) * zoom}px` });
          this.marquee.hidden = false;
          const inside = [...this.cards.values()].filter((c) => {
            const [x, y] = this.places.get(c.uid);
            return x < box.right && x + c.w > box.left && y < box.bottom && y + c.h > box.top;
          });
          data.found = [...new Set([...data.add, ...inside.map((c) => c.uid)])];
          this.select(data.found);
        }
      },
      end: (e, { moved, cancelled, data }) => {
        this.el.classList.remove("panning", "moving", "linking");
        this.marquee.hidden = true;
        this.ghost?.remove();
        this.ghost = null;
        for (const c of this.cards.values()) c.el.classList.remove("target");
        if (data.type === "link") {
          if (cancelled) return;
          if (!moved) return this.on.select([data.uid], data.way.kind === "choice" ? { name: "choice", index: data.way.index } : undefined);
          const point = this.worldPoint(e);
          const card = this.cardAt(point);
          if (card?.uid !== START_CARD) this.on.link(data.uid, data.way, card?.uid ?? null, point);
        } else if (data.type === "node") {
          if (cancelled && moved) for (const [uid, at] of data.from) this.places.set(uid, at), this.put(this.cards.get(uid));
          if (cancelled) return this.drawEdges();
          if (moved) this.on.move(this.allPlaces());
          else if (data.was) this.on.select([data.uid], data.part);
        } else if (data.type === "box" && moved && !cancelled) this.on.select(data.found ?? []);
        else if (data.type === "edge" && !moved) this.on.select([data.uid], data.way.kind === "choice" ? { name: "choice", index: data.way.index } : undefined);
        else if (data.type === "pan" && !moved && !data.right) this.on.select([]);
      },
    });
    this.el.addEventListener("click", (e) => {
      const to = e.target.closest(".back")?.dataset.to;
      if (to) this.on.select([to]), this.reveal(to);
    });
    this.el.addEventListener("dblclick", (e) => {
      // While the graph follows the pointer, it's the target of everything.
      const target = document.elementFromPoint(e.clientX, e.clientY);
      if (!target || target.closest("button, .port") || target === this.map) return;
      const uid = target.closest(".node")?.dataset.uid;
      if (uid) this.on.open(uid, partOf(target));
      else if (!target.closest(".edge")) this.on.create(this.worldPoint(e));
    });
    let menuAt = null;
    this.el.addEventListener("pointerdown", (e) => e.button === 2 && (menuAt = [e.clientX, e.clientY]), true);
    this.el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      // Dragging with the right button moves the view.
      if (menuAt && Math.hypot(e.clientX - menuAt[0], e.clientY - menuAt[1]) > 4) return;
      const under = document.elementFromPoint(e.clientX, e.clientY);
      const uid = under?.closest(".node")?.dataset.uid;
      const edge = under?.closest(".edge");
      const what = { point: this.worldPoint(e) };
      if (uid) Object.assign(what, { uid, way: wayAt(under) });
      else if (edge) Object.assign(what, { uid: edge.dataset.from, way: wayAt(under), edge: true });
      if (uid && !this.selected.has(uid)) this.on.select([uid]);
      this.on.menu(e, what);
    });
    this.el.addEventListener("wheel", (e) => {
      e.preventDefault();
      const box = this.el.getBoundingClientRect();
      const at = [e.clientX - box.left, e.clientY - box.top];
      // A mouse wheel turns in big steps and zooms; two fingers on a touchpad move, and pinch with Ctrl.
      const wheel = e.deltaMode !== 0 || (!e.deltaX && Math.abs(e.deltaY) >= 80);
      if (e.shiftKey) this.setView({ x: this.view.x - (e.deltaY || e.deltaX) });
      else if (e.ctrlKey && !wheel) this.zoomTo(clamp(this.view.zoom * Math.exp(-e.deltaY / 120), ZOOMS[0], ZOOMS.at(-1)), at);
      else if (wheel || e.ctrlKey) this.zoomBy(-Math.sign(e.deltaY), at);
      else this.setView({ x: this.view.x - e.deltaX, y: this.view.y - e.deltaY });
    }, { passive: false });
    this.el.addEventListener("pointerover", (e) => {
      if (e.buttons) return;
      this.hover(e.target.closest?.(".back")?.dataset.to ?? null);
      if (this.hovered) this.cards.get(this.hovered)?.el.classList.add("target");
    });
    this.el.addEventListener("pointerout", (e) => e.target.closest?.(".back") && this.cards.get(e.target.closest(".back").dataset.to)?.el.classList.remove("target"));
    drag(this.map, { start: (e) => this.lookAt(e), move: (e) => this.lookAt(e) });
  }

  dragLink({ uid, way }, to) {
    this.el.classList.add("linking");
    if (!this.ghost) {
      this.ghost = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      this.ghost.setAttribute("class", "edges ghost");
      this.world.append(this.ghost);
    }
    const card = this.cards.get(uid);
    const [x, y] = this.places.get(uid);
    const from = [x + card.w, y + (card.ports.get(wayKey(way)) ?? card.h / 2)];
    const target = this.cardAt(to);
    for (const c of this.cards.values()) c.el.classList.toggle("target", c === target && c.uid !== START_CARD);
    const half = Math.max(30, Math.abs(to[0] - from[0]) / 2);
    this.ghost.innerHTML = `<path class="line" d="M${from[0]} ${from[1]} C${from[0] + half} ${from[1]} ${to[0] - half} ${to[1]} ${to[0]} ${to[1]}"/>${target ? "" : `<rect x="${to[0]}" y="${to[1] - ENTRY}" width="200" height="54" rx="8"/><text x="${to[0] + 14}" y="${to[1] + 14}">New node</text>`}`;
  }

  // ---- The small map -----------------------------------------------------------------------------------------------

  mapScale(w, hh) {
    const all = this.bounds();
    const view = { left: -this.view.x / this.view.zoom, top: -this.view.y / this.view.zoom };
    Object.assign(view, { right: view.left + this.el.clientWidth / this.view.zoom, bottom: view.top + this.el.clientHeight / this.view.zoom });
    const box = { left: all.left - 60, top: all.top - 60, right: all.right + 60, bottom: all.bottom + 60 };
    const scale = Math.min(w / (box.right - box.left), hh / (box.bottom - box.top));
    return { scale, x: (w - (box.right - box.left) * scale) / 2 - box.left * scale, y: (hh - (box.bottom - box.top) * scale) / 2 - box.top * scale, view, all };
  }
  drawMap(ctx, w, hh) {
    if (!this.talk || !this.places.size) return;
    const { scale, x, y, view, all } = this.mapScale(w, hh);
    // Not needed while everything can be seen.
    const seen = view.left <= all.left + 4 && view.top <= all.top + 4 && view.right >= all.right - 4 && view.bottom >= all.bottom - 4;
    this.map.classList.toggle("off", seen);
    if (seen) return;
    const colour = (name) => getComputedStyle(this.el).getPropertyValue(name);
    for (const card of this.cards.values()) {
      const [cx, cy] = this.places.get(card.uid);
      ctx.fillStyle = colour(this.playing === card.uid ? "--info" : this.selected.has(card.uid) ? "--accent" : card.uid === START_CARD ? "--good" : "--line-strong");
      ctx.fillRect(cx * scale + x, cy * scale + y, Math.max(2, card.w * scale), Math.max(2, card.h * scale));
    }
    ctx.strokeStyle = colour("--text");
    ctx.lineWidth = 1;
    ctx.strokeRect(view.left * scale + x, view.top * scale + y, (view.right - view.left) * scale, (view.bottom - view.top) * scale);
  }
  lookAt(e) {
    const box = this.map.getBoundingClientRect();
    const { scale, x, y } = this.mapScale(box.width, box.height);
    const at = [(e.clientX - box.left - x) / scale, (e.clientY - box.top - y) / scale];
    this.setView({ x: this.el.clientWidth / 2 - at[0] * this.view.zoom, y: this.el.clientHeight / 2 - at[1] * this.view.zoom });
  }
}

export { START_CARD };
