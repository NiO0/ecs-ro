/** Ready outfits to begin a costume with: parts of the rig that go together. */
export const OUTFITS = [
  { id: "traveller", name: "Traveller", icon: "bag", text: "Shirt, tunic, belt with a pouch, boots, short cape", parts: [
    { type: "trousers", colors: { main: "#6a5a4a" } },
    { type: "shirt" },
    { type: "boots" },
    { type: "tunic", params: { length: 0.42 }, colors: { main: "#3f7a5a", trim: "#d8b060" } },
    { type: "belt", params: { pouch: "yes" } },
    { type: "cape", params: { length: 0.55 }, colors: { main: "#8a4a3a" } },
  ] },
  { id: "mage", name: "Mage robe", icon: "star", text: "A long robe with trims, a sash and a pointed hat", parts: [
    { type: "shoes" },
    { type: "robe", colors: { main: "#4a4a9a", trim: "#e0b850" } },
    { type: "belt", colors: { main: "#8a3a5a" } },
    { type: "hat", params: { style: "wizard" }, colors: { main: "#3a3a80", trim: "#e0b850" } },
  ] },
  { id: "plate", name: "Plate armour", icon: "sword", text: "Breastplate, pauldrons, gauntlets, greaves, helmet", parts: [
    { type: "trousers", colors: { main: "#4a4658" } },
    { type: "chainmail" },
    { type: "greaves" },
    { type: "breastplate" },
    { type: "pauldrons" },
    { type: "gauntlets" },
    { type: "helmet", params: { style: "winged" } },
    { type: "cape", colors: { main: "#9a2f36" } },
  ] },
  { id: "scout", name: "Leather scout", icon: "tree", text: "Leather armour, trousers, gloves and a hood", parts: [
    { type: "trousers", colors: { main: "#5f5133" } },
    { type: "shirt", colors: { main: "#8a9a6a" } },
    { type: "boots" },
    { type: "leather" },
    { type: "gloves" },
    { type: "hood", colors: { main: "#4a6a42" } },
  ] },
  { id: "dress", name: "Festive dress", icon: "sun", text: "A dress with a sash, shoes and socks", parts: [{ type: "shoes" }, { type: "dress" }] },
  { id: "simple", name: "Villager", icon: "house", text: "Trousers, shirt and shoes", parts: [{ type: "trousers" }, { type: "shirt" }, { type: "shoes" }] },
  { id: "none", name: "Nothing yet", icon: "plus", text: "Choose every part yourself", parts: [] },
];
