/**
 * The parts Studio's pages are made of. Import from here; `ui.css` has the looks and `demo.html` shows every part
 * in use. The full descriptions are with each function.
 *
 * | | |
 * |---|---|
 * | Elements (`ui/dom.js`) | `h` `fill` `setProps` `keepFocus` `button` `setPressed` `empty` `thumb` `loadImage` `forgetImage` `liveCanvas` `deviceBox` `drag` |
 * | Icons (`ui/icons.js`) | `icon` `addIcons` `ICONS` |
 * | Page (`ui/layout.js`) | `topbar` `statusbar` `banner` `toolbar` `toolGroup` `tabs` `split` `panel` `section` `itemList` `problemList` `remember` |
 * | Fields (`ui/fields.js`) | `fields.text` `.number` `.slider` `.numbers` `.cell` `.checkbox` `.select` `.choice` `.pick` `.colour` `.list` `.custom`, `dragRow` |
 * | Asking (`ui/dialogs.js`) | `dialog` `confirm` `ask` `fileId` `pick` `menu` `toast` |
 * | Keys (`ui/shortcuts.js`) | `shortcuts.add` `.describe` `.show`, `keyName` `takesText` `keysToElement` |
 */

export * from "./ui/dom.js";
export * from "./ui/icons.js";
export * from "./ui/dialogs.js";
export * from "./ui/shortcuts.js";
export * from "./ui/fields.js";
export * from "./ui/layout.js";
