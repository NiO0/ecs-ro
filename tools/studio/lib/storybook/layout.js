/**
 * Puts the nodes of a conversation where they can be read: from left to right as the talk goes, answers under each other in the
 * order they're offered, nothing on top of something else.
 *
 *     const { places, back, routes } = layout(cards);
 *
 * A card is `{id, w, h, links: [{to, y}]}`: its size and, for each way out, which card it leads to and how far down the card it starts. The
 * first card is where the talk opens. The way: links back to an earlier card are set aside ({@link backLinks}); every card gets the column
 * after the last card leading to it, or a later one where a column would get very tall ({@link columnsOf}); within a column, cards are
 * ordered to cross as few lines as possible, and then pulled towards what they're connected to.
 */

const COLUMN_GAP = 84;
const ROW_GAP = 26;
const PART_GAP = 70;
/** What keeps a way free for a line that passes a column. */
const STAND = { h: 8, gap: 12 };
/** The window a conversation is looked at in, about; from how near its words can be read; and how tall columns may be, to try. */
const WINDOW = [1080, 780];
const READABLE = 0.6;
const TALLEST = [4000, 3200, 2600, 2100, 1700, 1400, 1150, 950];
/** How far down a card a line enters it. */
export const ENTRY = 18;

/**
 * Which links go back to a card the talk has come through (or to another, unconnected part), so they're drawn as a small sign rather than a
 * line across everything. Also splits the cards into parts, each reachable from its first.
 * @returns {{back: Set<string>, parts: string[][]}} `back` holds `"<card id>:<link number>"`
 */
export function backLinks(cards) {
  const byId = new Map(cards.map((c) => [c.id, c]));
  const back = new Set();
  const state = new Map(); // 1: the way leads through it now, 2: done
  const partOf = new Map();
  const parts = [];
  const visit = (first) => {
    const part = [];
    const stack = [{ card: byId.get(first), next: 0 }];
    state.set(first, 1);
    partOf.set(first, parts.length);
    part.push(first);
    while (stack.length) {
      const top = stack.at(-1);
      const link = top.card.links[top.next];
      if (!link) {
        state.set(top.card.id, 2);
        stack.pop();
        continue;
      }
      const key = `${top.card.id}:${top.next++}`;
      if (!byId.has(link.to)) continue;
      if (state.get(link.to) === 1 || (state.get(link.to) === 2 && partOf.get(link.to) !== parts.length)) back.add(key);
      else if (!state.has(link.to)) {
        state.set(link.to, 1);
        partOf.set(link.to, parts.length);
        part.push(link.to);
        stack.push({ card: byId.get(link.to), next: 0 });
      }
    }
    parts.push(part);
  };
  if (cards.length) visit(cards[0].id);
  const led = new Set(cards.flatMap((c) => c.links.map((l) => l.to)));
  for (const c of cards) if (!state.has(c.id) && !led.has(c.id)) visit(c.id);
  for (const c of cards) if (!state.has(c.id)) visit(c.id);
  return { back, parts };
}

/**
 * @param {{id: string, w: number, h: number, links: {to: string, y: number}[]}[]} cards the first is where the talk opens
 * @returns {{places: Map<string, [number, number]>, back: Set<string>, routes: Map<string, [number, number, number][]>}} the top left corners, whole
 *   numbers from (0, 0); and for a link (`"<card id>:<link number>"`) that passes whole columns, where there's room for its line in each: left, right, height
 */
export function layout(cards) {
  const { back, parts } = backLinks(cards);
  const byId = new Map(cards.map((c) => [c.id, c]));
  const places = new Map();
  const routes = new Map();
  let top = 0;
  for (const part of parts) {
    const { placed, ways } = layoutPart(part.map((id) => byId.get(id)), back);
    const least = Math.min(...[...placed.values()].map(([, y]) => y));
    let bottom = top;
    for (const [id, [x, y]] of placed) {
      places.set(id, [Math.round(x), Math.round(y - least + top)]);
      bottom = Math.max(bottom, y - least + top + byId.get(id).h);
    }
    for (const [key, lanes] of ways) routes.set(key, lanes.map(([left, right, y]) => [Math.round(left), Math.round(right), Math.round(y - least + top)]));
    top = bottom + PART_GAP;
  }
  return { places, back, routes };
}

function layoutPart(cards, back) {
  const own = new Map(cards.map((c) => [c.id, c]));
  const edges = [];
  for (const c of cards) c.links.forEach((l, i) => own.has(l.to) && !back.has(`${c.id}:${i}`) && edges.push({ key: `${c.id}:${i}`, from: c.id, to: l.to, y: l.y }));

  const column = columnsOf(cards, edges);

  // Lines over several columns keep a way free with small stand-ins.
  const items = new Map(cards.map((c) => [c.id, { id: c.id, h: c.h, gap: ROW_GAP, in: [], out: [] }]));
  const columns = [];
  const put = (item, at) => (columns[at] ??= []).push(item);
  for (const c of cards) put(items.get(c.id), column.get(c.id));
  let extra = 0;
  const stands = new Map();
  for (const e of edges) {
    let from = items.get(e.from);
    let y = e.y;
    for (let at = column.get(e.from) + 1; at < column.get(e.to); at++) {
      const stand = { id: `~${extra++}`, ...STAND, in: [], out: [] };
      put(stand, at);
      stands.set(e.key, [...(stands.get(e.key) ?? []), { stand, at }]);
      connect(from, stand, y, 4);
      from = stand;
      y = 4;
    }
    connect(from, items.get(e.to), y, ENTRY);
  }

  order(columns);
  const y = spread(columns);
  const widths = columns.map((items_) => Math.max(...items_.map((i) => own.get(i.id)?.w ?? 0)));
  const placed = new Map();
  const lefts = [];
  let x = 0;
  columns.forEach((items_, at) => {
    lefts.push(x);
    for (const i of items_) if (own.has(i.id)) placed.set(i.id, [x, y.get(i)]);
    x += widths[at] + COLUMN_GAP;
  });
  const ways = new Map([...stands].map(([key, list]) => [key, list.map(({ stand, at }) => [lefts[at], lefts[at] + widths[at], y.get(stand) + 4])]));
  return { placed, ways };
}

/**
 * The column of each card: one after the last card that leads to it. Where that makes something much taller than the window it's looked at
 * in, such as a teacher with twenty answers, the cards of a tall column take turns over a few columns: they still read from left to right and down.
 * @returns {Map<string, number>}
 */
function columnsOf(cards, edges) {
  let best = deal(cards, edges, Infinity);
  for (const tallest of TALLEST) {
    if (best.zoom >= READABLE) break;
    const next = deal(cards, edges, tallest);
    if (next.zoom > best.zoom * 1.08) best = next;
  }
  return best.column;
}

/** The columns when none should be much taller than `tallest`, and how near one can be, about, and still see everything. */
function deal(cards, edges, tallest) {
  const own = new Map(cards.map((c) => [c.id, c]));
  const out = new Map(cards.map((c) => [c.id, []]));
  const waiting = new Map(cards.map((c) => [c.id, 0]));
  for (const e of edges) {
    out.get(e.from).push(e.to);
    waiting.set(e.to, waiting.get(e.to) + 1);
  }
  const height = (ids) => ids.reduce((sum, id) => sum + own.get(id).h + ROW_GAP, 0);
  const column = new Map();
  const columns = [cards.filter((c) => !waiting.get(c.id)).map((c) => c.id)];
  const moved = new Set();
  for (let at = 0; at < columns.length; at++) {
    const here = columns[at] ?? [];
    const turns = Math.min(5, Math.ceil(height(here) / tallest));
    const stay = here.filter((id) => moved.has(id));
    here.filter((id) => !moved.has(id)).forEach((id, i) => {
      if (!(i % turns)) return stay.push(id);
      moved.add(id);
      (columns[at + (i % turns)] ??= []).push(id);
    });
    columns[at] = stay;
    for (const id of stay) {
      column.set(id, at);
      for (const to of out.get(id)) {
        waiting.set(to, waiting.get(to) - 1);
        if (!waiting.get(to)) (columns[at + 1] ??= []).push(to);
      }
    }
  }
  const passing = columns.map(() => 0);
  for (const e of edges) for (let at = column.get(e.from) + 1; at < column.get(e.to); at++) passing[at]++;
  const wide = columns.reduce((sum, ids) => sum + Math.max(0, ...ids.map((id) => own.get(id).w)) + COLUMN_GAP, 0);
  const high = Math.max(...columns.map((ids, at) => height(ids) + passing[at] * (STAND.h + STAND.gap)));
  return { column, zoom: Math.min(WINDOW[0] / wide, WINDOW[1] / high) };
}

function connect(from, to, out, into) {
  const link = { from, to, out, into };
  from.out.push(link);
  to.in.push(link);
}

/** Orders each column to cross few lines, starting from the order the talk is read in. */
function order(columns) {
  const place = new Map();
  const number = () => columns.forEach((c) => c.forEach((item, i) => place.set(item, i)));
  number();
  const crossings = () => {
    let sum = 0;
    for (const c of columns) {
      const lines = c.flatMap((item) => item.out.map((l) => [place.get(item) + l.out / 1e4, place.get(l.to)])).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) if (lines[j][1] < lines[i][1]) sum++;
    }
    return sum;
  };
  const sort = (c, wish) => {
    const wishes = new Map(c.map((item) => [item, wish(item) ?? place.get(item)]));
    c.sort((a, b) => wishes.get(a) - wishes.get(b) || place.get(a) - place.get(b));
    c.forEach((item, i) => place.set(item, i));
  };
  const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);
  const before = (item) => mean(item.in.map((l) => place.get(l.from) + l.out / 1e4));
  const after = (item) => mean(item.out.map((l) => place.get(l.to)));
  let best = columns.map((c) => [...c]);
  let least = crossings();
  for (let round = 0; round < 6 && least; round++) {
    for (const c of columns.slice(1)) sort(c, before);
    let now = crossings();
    if (now < least) [best, least] = [columns.map((c) => [...c]), now];
    if (!least) break;
    for (const c of columns.slice(0, -1).reverse()) sort(c, after);
    now = crossings();
    if (now < least) [best, least] = [columns.map((c) => [...c]), now];
  }
  best.forEach((c, i) => (columns[i] = c));
}

/** How far down each item goes: near what it's connected to, but clear of its neighbours. */
function spread(columns) {
  const y = new Map();
  for (const c of columns) {
    let at = 0;
    for (const item of c) {
      y.set(item, at);
      at += item.h + item.gap;
    }
  }
  const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);
  const before = (item) => mean(item.in.map((l) => y.get(l.from) + l.out - l.into));
  const after = (item) => mean(item.out.map((l) => y.get(l.to) + l.into - l.out));
  const both = (item) => mean([before(item), after(item)].filter((v) => v !== null));
  const pass = (list, wish) => {
    for (const c of list) {
      const wished = c.map((item) => wish(item) ?? y.get(item));
      nearest(c, wished).forEach((v, i) => y.set(c[i], v));
    }
  };
  const back = [...columns].reverse();
  for (let round = 0; round < 6; round++) {
    pass(columns, before);
    pass(back, after);
  }
  pass(columns, both);
  pass(back, after);
  pass(columns, (item) => before(item));
  return y;
}

/** The places nearest to the wishes (by least squares) that keep the order and the gaps: runs that would overlap share their mean. */
function nearest(items, wishes) {
  const offsets = [];
  let sum = 0;
  for (const item of items) {
    offsets.push(sum);
    sum += item.h + item.gap;
  }
  const runs = [];
  wishes.forEach((wish, i) => {
    runs.push({ mean: wish - offsets[i], n: 1 });
    while (runs.length > 1 && runs.at(-2).mean > runs.at(-1).mean) {
      const b = runs.pop();
      const a = runs.pop();
      runs.push({ mean: (a.mean * a.n + b.mean * b.n) / (a.n + b.n), n: a.n + b.n });
    }
  });
  return runs.flatMap((r) => Array(r.n).fill(r.mean)).map((m, i) => m + offsets[i]);
}

/**
 * A free spot for a new card near a wished one, in a conversation whose cards were placed by hand.
 * @param {{x: number, y: number, w: number, h: number}[]} taken @param {{x: number, y: number, w: number, h: number}} wished
 * @returns {[number, number]}
 */
export function freeSpot(taken, { x, y, w, h }) {
  const hits = (at) => taken.find((t) => x < t.x + t.w + 20 && x + w + 20 > t.x && at < t.y + t.h + 16 && at + h + 16 > t.y);
  let down = y;
  for (let hit; (hit = hits(down)); ) down = hit.y + hit.h + 18;
  let up = y;
  for (let hit; (hit = hits(up)); ) up = hit.y - h - 18;
  return [Math.round(x), Math.round(down - y <= y - up ? down : up)];
}
