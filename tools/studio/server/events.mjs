/**
 * `/api/events`: tells open pages what happens (server-sent events).
 *
 * The last events are kept, so a page that was away (a browser allows only six connections to one server, so
 * hidden tabs let go of theirs) can ask for what it missed. If that's too long ago it's told to `reset`:
 * to look at everything again.
 */

const KEEP = 1000;

export class Events {
  constructor() {
    /** Event numbers of an earlier server mean nothing to this one. */
    this.run = Date.now().toString(36);
    this.next = 1;
    this.past = [];
    this.pages = new Set();
    this.heart = setInterval(() => this.pages.forEach((page) => page.write(": still here\n\n")), 25_000).unref();
  }

  /** @param {{type: string}} event */
  tell(event) {
    const text = `id: ${this.run}-${this.next}\ndata: ${JSON.stringify(event)}\n\n`;
    // How a game is doing is only news while it's new; a page asks for it when it returns.
    if (event.type !== "play") this.past.push({ number: this.next, text });
    if (this.past.length > KEEP) this.past.shift();
    this.next++;
    for (const page of this.pages) page.write(text);
  }

  /** @param {string} [since] the id of the last event the page saw */
  connect(req, res, since) {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
    res.write("retry: 1000\n");
    const [run, number] = (since || "").split("-");
    if (since) {
      const from = Number(number) + 1;
      const complete = run === this.run && (this.past.length < KEEP || this.past[0].number <= from);
      if (complete) for (const event of this.past) if (event.number >= from) res.write(event.text);
      if (!complete) res.write(`data: {"type":"reset"}\n\n`);
    }
    res.write(`id: ${this.run}-${this.next - 1}\ndata: {"type":"hello"}\n\n`);
    this.pages.add(res);
    req.on("close", () => this.pages.delete(res));
  }

  close() {
    clearInterval(this.heart);
    for (const page of this.pages) page.end();
  }
}
