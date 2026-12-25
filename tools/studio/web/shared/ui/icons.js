/**
 * The icons, as the inside of a 24 x 24 SVG drawn with lines in the text's colour. A tool can add its own with
 * {@link addIcons}. `demo.html` shows them all.
 */

/** @type {Record<string, string>} */
export const ICONS = {
  // Doing
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
  redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/>',
  save: '<path d="M5 3h11l5 5v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M7 3v5h8V3M7 21v-7h10v7"/>',
  play: '<path d="M7 4.5v15l12-7.5z"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="1.5"/>',
  "step-back": '<path d="M18 5v14l-9-7zM6 5v14"/>',
  "step-forward": '<path d="M6 5v14l9-7zM18 5v14"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4V6a2 2 0 0 1 2-2h9v1"/>',
  paste: '<path d="M9 4H6a1 1 0 0 0-1 1v15a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V5a1 1 0 0 0-1-1h-3"/><rect x="9" y="2.5" width="6" height="4" rx="1"/>',
  edit: '<path d="M4 20h4L19.5 8.5a2.8 2.8 0 0 0-4-4L4 16zM13.5 6.5l4 4"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m20 20-4.8-4.8"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.5-3.5L4 9M4 4v5h5M4 13a8 8 0 0 0 14.5 3.5L20 15M20 20v-5h-5"/>',
  settings: '<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.6"/><circle cx="8" cy="17" r="2.6"/>',
  download: '<path d="M12 4v11M7 10.5l5 5 5-5M4 20h16"/>',
  upload: '<path d="M12 16V5M7 9.5l5-5 5 5M4 20h16"/>',
  export: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.7l1-1"/>',
  unlink: '<path d="m14.5 14.5.7-.7M18 11.700l.7-.7a4 4 0 0 0-5.700-5.700l-1 1M9.500 9.500l-4.200 4.200A4 4 0 0 0 11 18.700l1-1M4 4l16 16"/>',
  // Saying
  warning: '<path d="M12 4 2.800 20h18.400zM12 10v4.500M12 17.300v.1"/>',
  error: '<circle cx="12" cy="12" r="9"/><path d="M12 7.500v5.500M12 16.400v.1"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.500M12 7.600v.1"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.300 9.300a2.800 2.800 0 1 1 4 2.500c-.8.4-1.300 1-1.300 1.900M12 16.700v.1"/>',
  star: '<path d="m12 3.500 2.600 5.400 5.900.8-4.300 4.100 1 5.900-5.200-2.900-5.200 2.900 1-5.900L3.500 9.700l5.900-.8z"/>',
  // Going
  home: '<path d="M4 11.500 12 4l8 7.500M6 10v10h4.500v-5.500h3V20H18V10"/>',
  "chevron-down": '<path d="m6 9.500 6 6 6-6"/>',
  "chevron-up": '<path d="m6 14.500 6-6 6 6"/>',
  "chevron-left": '<path d="m14.500 6-6 6 6 6"/>',
  "chevron-right": '<path d="m9.500 6 6 6-6 6"/>',
  "arrow-right": '<path d="M4 12h16M14 6l6 6-6 6"/>',
  more: '<path d="M5.500 12v.01M12 12v.01M18.500 12v.01" stroke-width="3"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  grip: '<path d="M9 6v.01M15 6v.01M9 12v.01M15 12v.01M9 18v.01M15 18v.01" stroke-width="2.600"/>',
  // Seeing
  eye: '<path d="M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12z"/><circle cx="12" cy="12" r="2.800"/>',
  "eye-off": '<path d="M9.500 5.900A9 9 0 0 1 12 5.500c6 0 9.500 6.500 9.500 6.500a16 16 0 0 1-3 3.700M6 7.800A15 15 0 0 0 2.500 12S6 18.500 12 18.500a9 9 0 0 0 4.200-1M4 4l16 16"/>',
  lock: '<rect x="5" y="11" width="14" height="9.500" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  unlock: '<rect x="5" y="11" width="14" height="9.500" rx="2"/><path d="M8 11V8a4 4 0 0 1 7.600-1.700"/>',
  "zoom-in": '<circle cx="10.500" cy="10.500" r="6.500"/><path d="m20 20-4.800-4.800M10.500 8v5M8 10.500h5"/>',
  "zoom-out": '<circle cx="10.500" cy="10.500" r="6.500"/><path d="m20 20-4.800-4.800M8 10.500h5"/>',
  fit: '<path d="M4 9V5a1 1 0 0 1 1-1h4M15 4h4a1 1 0 0 1 1 1v4M20 15v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4"/>',
  grid: '<path d="M4 4h16v16H4zM4 9.300h16M4 14.700h16M9.300 4v16M14.700 4v16"/>',
  layers: '<path d="m12 3.500 9 5-9 5-9-5zM3.500 13l8.500 4.700L20.500 13M3.500 17l8.500 4.700 8.500-4.700"/>',
  // Working on something
  select: '<path d="M5 3.500 19 11l-6 2-2.500 6z"/>',
  hand: '<path d="M8 12V6a1.500 1.500 0 0 1 3 0v5-6.500a1.500 1.500 0 0 1 3 0V11 6.500a1.500 1.500 0 0 1 3 0V14c0 4-2 6.500-5.500 6.500-3 0-4.200-1.500-5.500-4l-2-3.700a1.500 1.500 0 0 1 2.500-1.500z"/>',
  move: '<path d="M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>',
  rotate: '<path d="M20 12a8 8 0 1 1-2.500-5.800L20 8.500M20 3.500v5h-5"/>',
  scale: '<path d="M4 10V4h6M20 14v6h-6M4 4l16 16"/>',
  mirror: '<path d="M12 3v18M8.500 7 3 17h5.500zM15.500 7 21 17h-5.500z"/>',
  brush: '<path d="M10.500 13.500 19 5a2 2 0 0 1 2 2l-8.500 8.500zM10.500 13.500a3.500 3.500 0 0 0-5 1.500c-.7 2-1 3-2.500 4 3.500 1 9 .5 9.500-3.500"/>',
  pencil: '<path d="M4 20l1.200-4.800L16 4.500 19.500 8 8.800 18.800zM13.500 7l3.500 3.500"/>',
  eraser: '<path d="M8.500 19.500 3.800 14.800a1.500 1.500 0 0 1 0-2.100l8.400-8.400a1.500 1.500 0 0 1 2.100 0l5.400 5.400a1.500 1.500 0 0 1 0 2.100l-7.700 7.700zM8 8.500l7.500 7.500M8.500 19.500H20"/>',
  bucket: '<path d="M4.500 12 12 4.500l7.500 7.500L12 19.500zM4.800 12h14.400M9 7.500 6.500 5M21 17.500c0 1.200-.6 2-1.300 2s-1.200-.8-1.200-2 1.200-2.700 1.200-2.700S21 16.300 21 17.500z"/>',
  dropper: '<path d="M14 6.500 17.500 10M12.500 8l3.500 3.500-8 8H4.500V16zM14 6.500l2.500-2.500a2.500 2.500 0 0 1 3.500 3.500L17.500 10"/>',
  line: '<path d="M5 19 19 5"/>',
  rectangle: '<rect x="4" y="6" width="16" height="12" rx="1"/>',
  ellipse: '<ellipse cx="12" cy="12" rx="8.500" ry="6.500"/>',
  marquee: '<path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M11 4h2M11 20h2M4 11v2M20 11v2"/>',
  // The game's things
  file: '<path d="M6 3h8l5 5v13H6zM14 3v5h5"/>',
  folder: '<path d="M3 6.500a1 1 0 0 1 1-1h5l2 2.500h9a1 1 0 0 1 1 1v9.500a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/>',
  image: '<rect x="3.500" y="4.500" width="17" height="15" rx="1.500"/><circle cx="9" cy="9.500" r="1.600"/><path d="m4 17 5-4.500 3.500 3 3.500-3.500 4.500 4"/>',
  music: '<path d="M9 18V6l10-2v12"/><circle cx="6.500" cy="18" r="2.500"/><circle cx="16.500" cy="16" r="2.500"/>',
  map: '<path d="m3.500 6.500 5.500-2 6 2.500 5.500-2v12.500l-5.500 2-6-2.500-5.500 2zM9 4.500V17M15 7v12.500"/>',
  speech: '<path d="M5 4.500h14a1.500 1.500 0 0 1 1.500 1.500v9a1.500 1.500 0 0 1-1.500 1.500h-7L7 20.500v-4H5A1.500 1.500 0 0 1 3.500 15V6A1.500 1.500 0 0 1 5 4.500zM8 9h8M8 12.500h5"/>',
  person: '<circle cx="12" cy="7.500" r="3.800"/><path d="M4.500 20.500c.5-4.500 3.500-7 7.500-7s7 2.500 7.500 7"/>',
  people: '<circle cx="9" cy="8" r="3.300"/><path d="M2.800 19.500c.4-4 2.800-6 6.200-6s5.800 2 6.200 6M15.500 5a3.300 3.300 0 0 1 0 6M17.500 14c2.300.8 3.500 2.700 3.800 5.500"/>',
  monster: '<path d="M12 5c-5 0-8 4-8 8.500 0 3 1.500 5.500 3.500 5.500 1.500 0 1.500-1.500 3-1.500h3c1.500 0 1.500 1.500 3 1.500 2 0 3.500-2.500 3.500-5.500C20 9 17 5 12 5zM9 11.500v1.500M15 11.500v1.500M10 5.200 8.500 2.500M14 5.200l1.500-2.700"/>',
  quest: '<path d="M6 21V4M6 5c4-2.500 7 2.500 12 0v9c-5 2.500-8-2.500-12 0"/>',
  book: '<path d="M12 6.500C10 4.800 7 4.300 3.500 4.500v14c3.500-.2 6.500.3 8.500 2 2-1.700 5-2.200 8.500-2v-14C17 4.300 14 4.800 12 6.500zM12 6.500v14"/>',
  door: '<path d="M6 21V4.500A1.500 1.500 0 0 1 7.500 3h9A1.500 1.500 0 0 1 18 4.500V21M3.500 21h17M14.500 12v1"/>',
  lamp: '<path d="M9 5h6l2.500 11h-11zM12 2.500V5M8.500 16v3.500h7V16M12 9v3.500"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.500v2M12 19.500v2M2.500 12h2M19.500 12h2M5.300 5.300l1.400 1.400M17.300 17.300l1.400 1.400M5.300 18.700l1.400-1.400M17.300 6.700l1.400-1.400"/>',
  water: '<path d="M3 9c2-2 4-2 6 0s4 2 6 0 4-2 6 0M3 15c2-2 4-2 6 0s4 2 6 0 4-2 6 0"/>',
  mountain: '<path d="M2.500 19.500 9 7l4 7 2.500-4 6 9.500zM7 11l2 1.500 2-1.500"/>',
  tree: '<path d="M12 21.500v-7M12 17l3-2.500M12 3c3.500 0 5 2.500 4.500 4.500C19 8.500 19 14.500 14.500 14.500h-5C5 14.500 5 8.500 7.500 7.500 7 5.500 8.500 3 12 3z"/>',
  house: '<path d="M3.500 11.500 12 4.500l8.500 7M5.500 10v10h13V10M10 20v-5.500h4V20M16 5V3.500h2.500V9"/>',
  sword: '<path d="M14.500 4H20v5.500L10 17l-3-3zM5.500 12.500l6 6M8.500 15.500 4 20"/>',
  shirt: '<path d="M8.500 4 3.500 7l2 4.500L8 10.500V20h8v-9.500l2.500 1 2-4.500-5-3c-.5 2-1.800 3-3.500 3s-3-1-3.500-3z"/>',
  bag: '<path d="M5.500 8h13l1.500 12.500H4zM8.500 10.500V7a3.500 3.500 0 0 1 7 0v3.500"/>',
  target: '<circle cx="12" cy="12" r="7.500"/><circle cx="12" cy="12" r="2.500"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>',
  // Studio's own mark: a lantern
  studio: '<path d="M9 5.500a3 3 0 0 1 6 0M7 8h10l-1.500 11h-7zM6 8h12M7.500 21.500h9M12 11c1.500 1.500 2 2.500 2 3.500a2 2 0 0 1-4 0c0-1 .5-2 2-3.500z"/>',
};

/** Adds icons: `addIcons({ ramp: '<path d="M4 20 20 8v12z"/>' })`. */
export function addIcons(icons) {
  Object.assign(ICONS, icons);
}

/** An icon as an element. An unknown name gives an empty square, so it's noticed. */
export function icon(name, className = "") {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", `icon ${className}`.trim());
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = ICONS[name] ?? '<rect x="4" y="4" width="16" height="16"/>';
  if (!ICONS[name]) console.warn(`There is no icon "${name}".`);
  return svg;
}
