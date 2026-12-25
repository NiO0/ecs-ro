/** Fields that follow the thing they're about: when it changes elsewhere (a drag, undo), they show the new values. */

import { fields, h } from "/shared/ui.js";

export class Form {
  constructor() {
    this.rows = [];
    this.el = h("div.form");
  }

  /** @param {any} content anything that isn't a field */
  add(content) {
    this.el.append(content instanceof Node ? content : content.el);
    return this;
  }

  /**
   * @param {keyof typeof fields} kind @param {() => any} get the value now @param {(value: any, live: boolean) => void} set
   * @param {object} options as for `fields[kind]`
   */
  field(kind, get, set, options = {}) {
    const field = fields[kind]({ ...options, value: get(), onchange: set });
    this.rows.push({ field, get });
    this.el.append(field.el);
    return field;
  }

  refresh() {
    for (const { field, get } of this.rows) {
      // Not while it's being typed in.
      if (field.el.contains(document.activeElement) && document.activeElement.matches("input:not([type=checkbox], [type=range]), textarea")) continue;
      const now = get();
      if (now !== undefined && JSON.stringify(now) !== JSON.stringify(field.value)) field.value = now;
    }
  }
}
