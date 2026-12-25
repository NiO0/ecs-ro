/** Making elements, buttons, thumbnails and canvases, and following drags. */

import { icon } from "./icons.js";

/**
 * Makes an element: `h("div.card#first", { title: "x", onclick: go }, "text", child, [more])`.
 *
 * Properties: `class` (string or list), `style` (object, custom properties too), `dataset`, `on...` functions as
 * listeners, `tip` and `keys` for a tooltip; a property the element has is set, anything else becomes an
 * attribute (`true` an empty one; `false`, `null` and `undefined` leave it out). Children that are `null`, `undefined` or
 * `false` are left out. Text is always text: nothing is read as HTML.
 * @param {string} spec @param {object | null} [props] @returns {HTMLElement}
 */
export function h(spec, props, ...children) {
  const [, tag, rest] = /^([\w-]*)(.*)$/.exec(spec);
  const el = document.createElement(tag || "div");
  for (const [, kind, name] of rest.matchAll(/([.#])([\w-]+)/g)) {
    if (kind === ".") el.classList.add(name);
    else el.id = name;
  }
  setProps(el, props);
  add(el, children);
  return el;
}

/** Sets properties as {@link h} does. */
export function setProps(el, props) {
  for (const [name, value] of Object.entries(props ?? {})) {
    if (name.startsWith("on") && typeof value === "function") el.addEventListener(name.slice(2).toLowerCase(), value);
    else if (name === "class") el.classList.add(...[value].flat().filter(Boolean).flatMap((c) => c.split(/\s+/)).filter(Boolean));
    else if (name === "style" && typeof value === "object") for (const [k, v] of Object.entries(value ?? {})) k.startsWith("--") ? el.style.setProperty(k, v) : (el.style[k] = v);
    else if (name === "dataset") Object.assign(el.dataset, value);
    else if (name === "tip") value && (el.dataset.tip = value);
    else if (name === "keys") value && (el.dataset.keys = value);
    else if (value === undefined || value === null) continue;
    else if (name in el && !name.includes("-") && !["list", "form", "width", "height"].includes(name)) el[name] = value;
    else if (value !== false) el.setAttribute(name, value === true ? "" : value);
  }
}

function add(el, children) {
  for (const child of children) {
    if (Array.isArray(child)) add(el, child);
    else if (child !== null && child !== undefined && child !== false) el.append(child.el instanceof Node ? child.el : child);
  }
}

/** Puts new children in place of an element's old ones. */
export function fill(el, ...children) {
  el.replaceChildren();
  add(el, children);
  return el;
}

/** Draws something anew that the keyboard may be in, and puts it back into the same field or button: the one at the same place. */
export function keepFocus(box, draw) {
  const controls = () => [...box.querySelectorAll("button, input, select, textarea")];
  const at = controls().indexOf(document.activeElement);
  draw();
  if (at < 0) return;
  const now = controls();
  (now[at] ?? now.at(-1))?.focus({ preventScroll: true });
}

/**
 * A button.
 * @param {object} o
 * @param {string} [o.label] @param {string} [o.icon]
 * @param {string} [o.title] the tooltip, and the name of a button without a label
 * @param {string} [o.keys] its shortcut, shown in the tooltip ("Ctrl+S"); register it with `shortcuts.add`
 * @param {"" | "primary" | "quiet" | "danger" | "quiet danger" | "big" | "primary big"} [o.kind]
 * @param {boolean} [o.pressed] makes it a switch, which looks chosen while true
 * @param {boolean} [o.disabled] @param {string} [o.badge]
 * @param {(event: Event) => any} [o.onclick] while a promise it gives is pending, the button can't be pressed again
 * @returns {HTMLButtonElement}
 */
export function button({ label, icon: iconName, title, keys, kind = "", pressed, disabled, badge, onclick, ...props }) {
  const el = h("button.button", { type: "button", class: [kind, label === undefined && "icon-only"], tip: title ?? (keys ? label : undefined), keys, disabled, ...props });
  if (label === undefined && title) el.setAttribute("aria-label", title);
  if (pressed !== undefined) el.setAttribute("aria-pressed", pressed);
  if (iconName) el.append(icon(iconName));
  if (label !== undefined) el.append(h("span", null, label));
  if (badge) el.append(h("span.badge", null, badge));
  if (onclick) {
    el.addEventListener("click", (e) => {
      const result = onclick(e);
      if (!(result instanceof Promise)) return;
      const focused = document.activeElement === el;
      el.disabled = true;
      el.classList.add("busy");
      result
        .catch((error) => setTimeout(() => { throw error; }))
        .finally(() => {
          el.disabled = false;
          el.classList.remove("busy");
          if (focused && document.activeElement === document.body) el.focus();
        });
    });
  }
  return el;
}

/** Shows whether a switch or tool button is on. */
export const setPressed = (el, on) => el.setAttribute("aria-pressed", Boolean(on));

/** Looks like nothing's there: an icon, a line, an explanation and a way on. */
export function empty({ icon: iconName, title, text, action }) {
  return h("div.empty", null, iconName && icon(iconName), title && h("b", null, title), text && h("p", null, text), action);
}

/**
 * Follows a pointer from its press on `el` until it's let go, also outside the element. Works with mouse, pen
 * and touch; Escape or a lost pointer cancels.
 * @param {HTMLElement} el
 * @param {object} o
 * @param {(e: PointerEvent) => any} [o.start] give `false` to not follow this one; anything else is passed on as `data`
 * @param {(e: PointerEvent, move: {dx: number, dy: number, data: any}) => void} [o.move] `dx` and `dy` count from the press
 * @param {(e: PointerEvent | KeyboardEvent, end: {dx: number, dy: number, moved: boolean, cancelled: boolean, data: any}) => void} [o.end]
 * @param {number} [o.threshold] pixels before it counts as a move, so a click stays a click
 * @param {number[]} [o.buttons] which mouse buttons (0 left, 1 middle, 2 right)
 * @returns {() => void} stops listening
 */
export function drag(el, { start, move, end, threshold = 0, buttons = [0] }) {
  const down = (e) => {
    if (!buttons.includes(e.button)) return;
    const data = start?.(e);
    if (data === false) return;
    const from = { x: e.clientX, y: e.clientY };
    let last = { dx: 0, dy: 0 };
    let moved = threshold === 0;
    el.setPointerCapture(e.pointerId);
    const stop = new AbortController();
    const on = (target, type, listener) => target.addEventListener(type, listener, { signal: stop.signal, capture: target === window });
    const finish = (event, cancelled) => {
      stop.abort();
      if (el.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId);
      end?.(event, { ...last, moved, cancelled, data });
    };
    on(el, "pointermove", (event) => {
      if (event.pointerId !== e.pointerId) return;
      last = { dx: event.clientX - from.x, dy: event.clientY - from.y };
      moved ||= Math.hypot(last.dx, last.dy) >= threshold;
      if (moved) move?.(event, { ...last, data });
    });
    on(el, "pointerup", (event) => event.pointerId === e.pointerId && finish(event, false));
    on(el, "pointercancel", (event) => event.pointerId === e.pointerId && finish(event, true));
    on(window, "keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      finish(event, true);
    });
  };
  el.addEventListener("pointerdown", down);
  return () => el.removeEventListener("pointerdown", down);
}

/**
 * Where something is in whole device pixels, as the browser paints a canvas: with Windows at 125% or 150% a box begins and ends between two
 * of them. A canvas of exactly this size is shown as it is, without being blurred.
 * @param {HTMLElement} el @returns {{left: number, top: number, width: number, height: number, ratio: number}}
 */
export function deviceBox(el) {
  const ratio = devicePixelRatio || 1;
  const box = el.getBoundingClientRect();
  // While it's scaled, as a dialog that opens, only the size it has in the layout counts.
  const scaled = Math.abs(box.width - el.offsetWidth) > 1 || Math.abs(box.height - el.offsetHeight) > 1;
  const [x, y] = [box.left + el.clientLeft, box.top + el.clientTop];
  const [left, top] = [Math.round(x * ratio), Math.round(y * ratio)];
  if (scaled) return { left, top, width: Math.round(el.clientWidth * ratio), height: Math.round(el.clientHeight * ratio), ratio };
  const right = x + box.width - (el.offsetWidth - el.clientWidth);
  const bottom = y + box.height - (el.offsetHeight - el.clientHeight);
  return { left, top, width: Math.round(right * ratio) - left, height: Math.round(bottom * ratio) - top, ratio };
}

/**
 * Keeps a canvas as many real pixels big as it's shown, and draws again when that changes.
 * @param {HTMLCanvasElement} canvas sized by CSS
 * @param {(ctx: CanvasRenderingContext2D, width: number, height: number, ratio: number) => void} draw in CSS pixels:
 *   the context is already scaled by `ratio`
 * @returns {{redraw: () => void, stop: () => void}} `redraw` draws on the next frame, once however often it's called
 */
export function liveCanvas(canvas, draw) {
  const ctx = canvas.getContext("2d");
  let asked = 0;
  const paint = () => {
    asked = 0;
    const { clientWidth: width, clientHeight: height } = canvas;
    if (!width || !height) return;
    const { width: w, height: h, ratio } = deviceBox(canvas);
    if (canvas.width !== w || canvas.height !== h) [canvas.width, canvas.height] = [w, h];
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width + 1, height + 1);
    draw(ctx, width, height, ratio);
  };
  const redraw = () => (asked ||= requestAnimationFrame(paint));
  const observer = new ResizeObserver(redraw);
  observer.observe(canvas);
  return { redraw, stop: () => (observer.disconnect(), cancelAnimationFrame(asked)) };
}

// ------------------------------------------------------------------------------------------------
// Thumbnails
// ------------------------------------------------------------------------------------------------

const images = new Map();

/** Loads a picture once for everyone who asks. @returns {Promise<HTMLImageElement>} */
export function loadImage(src) {
  if (!images.has(src)) {
    const image = new Image();
    image.src = src;
    const loading = image.decode().then(() => image, () => {
      images.delete(src);
      throw new Error(`The picture ${decodeURIComponent(src)} can't be shown.`);
    });
    loading.catch(() => {});
    images.set(src, loading);
  }
  return images.get(src);
}

/** Forgets a picture, so it's loaded again; without `src`, all of them. */
export const forgetImage = (src) => (src === undefined ? images.clear() : images.delete(src));

/**
 * What a thumbnail shows: a picture's address, a part of one (`rect` in pixels: x, y, width, height), or an icon.
 * A catalog entry works as it is, and so does anything with one of these as its `thumb`.
 * @typedef {string | {src?: string, rect?: [number, number, number, number], icon?: string} | HTMLElement | null} ThumbSource
 */

const toUrl = (path) => (path.startsWith("/") || path.includes(":") ? path : `/files/${path.split("/").map(encodeURIComponent).join("/")}`);

/** Finds the picture in a catalog entry, or in something to pick. */
function thumbSource(source) {
  if (!source || typeof source === "string") return { src: source || undefined };
  if (source.src || !(source.path || source.id !== undefined)) return source;
  if (typeof source.thumb === "string") return { src: source.thumb };
  if (source.thumb?.image) return { src: source.thumb.image, rect: source.thumb.rect };
  if (source.thumb) return source.thumb;
  if (typeof source.icon === "string" && source.icon.includes("/")) return { src: source.icon };
  if (source.portrait) return { src: source.portrait };
  if (source.path?.endsWith(".png")) return { src: source.path };
  if (source.path?.endsWith(".wav")) return { icon: "music" };
  return { icon: source.error ? "warning" : "file" };
}

/**
 * A small picture. Pixel art stays sharp: it grows by whole steps only, and only big pictures are shrunk.
 * @param {ThumbSource} source @param {{size?: number}} [options] in CSS pixels; by default the place decides
 */
export function thumb(source, { size } = {}) {
  const el = h("span.thumb", { "aria-hidden": "true" });
  if (size) el.style.setProperty("--size", `${size}px`);
  if (source?.thumb instanceof HTMLElement) source = source.thumb;
  if (source instanceof HTMLElement) return fill(el, source);
  const { src, rect, icon: name } = thumbSource(source);
  if (!src) return fill(el, icon(name ?? "image"));
  loadImage(toUrl(src)).then(
    (image) => {
      const [x, y, w, hh] = rect ?? [0, 0, image.naturalWidth, image.naturalHeight];
      const canvas = h("canvas", { class: "pixelated" });
      const show = () => {
        const room = (el.clientWidth || size || 48) * (devicePixelRatio || 1);
        const fit = room / Math.max(w, hh);
        const by = fit >= 1 ? Math.max(1, Math.floor(fit)) : fit;
        canvas.width = Math.max(1, Math.round(w * by));
        canvas.height = Math.max(1, Math.round(hh * by));
        canvas.style.width = `${canvas.width / (devicePixelRatio || 1)}px`;
        const ctx = canvas.getContext("2d");
        ctx.imageSmoothingEnabled = by < 1;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(image, x, y, w, hh, 0, 0, canvas.width, canvas.height);
      };
      fill(el, canvas);
      show();
      if (!el.isConnected) requestAnimationFrame(show); // its size is known once it's in the page
    },
    () => {
      el.classList.add("broken");
      fill(el, icon("image"));
    },
  );
  return el;
}
