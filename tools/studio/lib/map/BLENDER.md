# Blender and the Map Builder

For whoever builds the buttons. Three things, all by the server; the page only asks and shows.

1. **Own pieces.** A Blender file saved in `art/pieces/` is a piece in the palette about 7 seconds later, by itself.
2. **Variants.** Any piece, of the kit or an own one, taken apart in Blender for the person to change. It's an own piece from the start.
3. **A map in Blender.** A copy of a saved map, opened in Blender. Nothing leads back from it.

The rule for the person, in two sentences: **Every Blender file you save in `art/pieces` is a piece in the Map Builder, with the
file's name. To make several in one file, put each into its own collection and give the collection a name: then each piece has its
collection's name.**

| File | |
|---|---|
| `art/pieces/*.blend` | the person's models (folders in it work too) |
| `art/pieces/built/` | made by Studio: `<id>.glb`, `thumbs/<id>.png`, and `pieces.json`, the list. Part of the project, so maps can be built without Blender |
| `art/maps/blender/<map>_copy.blend` | copies of maps, `_copy_2`, `_copy_3`...: never written over |
| `art/pieces/.blender_project/` | shows the kit's parts in Blender's Asset Browser while a piece is open (`blender/parts`). Changes no setting of the person's |
| `.studio/blender-kit/` | those parts; can be made again at any time |
| `.studio/blender.json` | `{"path": "C:\\...\\blender.exe"}`, only if the person chose one |

## The calls

All answers are JSON. A refusal is `{error: "in plain words, to be shown as it is", ...}`, thrown by `api.js` as an `ApiError` with
`details`. **409 with `needsBlender: true`** means there's no Blender: show the message and offer to choose the place (`PUT blender`).

**`GET /api/blender`**: everything there is to show. Cheap; nothing is started.
```json
{"blender": {"found": true, "path": "C:\\Program Files\\Blender Foundation\\Blender 5.3\\blender.exe", "version": "5.3.1", "chosen": null, "message": ""},
 "busy": {"doing": "making a piece", "what": "art/pieces/well.blend", "seconds": 3, "waiting": 1},
 "folder": "art/pieces",
 "files": [{"path": "art/pieces/well.blend", "name": "well", "state": "failed", "pieces": ["my_well"],
            "problems": ["The picture \"wood\" can't be found (C:\\...\\wood.png). Is it still there? ..."], "notes": []}],
 "parts": {"state": "none", "done": 0, "of": 11, "problem": ""},
 "pieces": [{"id": "my_well", "name": "Well", "thumb": "/kit/own/thumbs/my_well.png", "source": "art/pieces/well.blend", "gone": false, "maps": ["greenhollow"]}]}
```
- `blender.message`: what's wrong, empty if nothing is. It can be there with `found: true` too (the chosen one is gone, another is used).
- `busy`: null, or what Blender is doing in the background: `making a piece`, `making a new file`, `making a variant`,
  `getting the kit's parts ready` or `opening a map`. One thing at a time.
- `state`: `waiting`, `making`, `ready`, `empty` (nothing in it yet) or `failed`. **`failed` doesn't mean the piece is missing**: it keeps
  the last version that worked, and `problems` says what's wrong with the new one. `notes`: what was left out or made simpler. Not errors.
- `gone`: its file was deleted. It stays on the maps in `maps`, and shouldn't be offered for new places.

| Call | Gives | |
|---|---|---|
| `PUT /api/blender` `{path}` | `{blender}` | chooses the program (its folder will do); `{path: null}` goes back to finding it. 400 says what's wrong with the place |
| `POST /api/blender/new` `{name: "Old Tower"}` | `{file: "art/pieces/old_tower.blend", opened: true}` | a file with cells and a person to build beside, opened in Blender. Takes about 3 s. 409 with `file` if it's there already: offer to open it |
| `POST /api/blender/new` `{name: "Red house 2", from: "house_red"}` | `{file: "art/pieces/red_house_2.blend", opened: true}` | a **variant**, see below. `from`: any piece's id. About 6 s, the inn 12 s |
| `POST /api/blender/parts` | `{parts: {state, done, of}}` | puts the kit's parts into Blender's Asset Browser, see below. Answers at once, goes on in the background |
| `POST /api/blender/open` `{file}` | `{file, opened}` | opens one of `art/pieces` or `art/maps/blender` |
| `POST /api/blender/map` `{map: "greenhollow"}` | `{file, name, opened, note}` | a copy of the **saved** map, so save first if it's changed. 3 to 8 s. **Show `note`**: it says that it's a copy and changes in it don't change the map |
| `POST /api/blender/again` `{file?}` | `{files, pieces}` | makes a file's pieces once more; without `file` all that failed |
| `POST /api/blender/remove` `{piece}` | `{removed}` | takes a `gone` piece out of the palette. 409 with `maps` while one has it |
| `POST /api/blender/levels` `{maps?: ["greenhollow"]}` | `{levels: [{map, done, why?}]}` | builds these maps' levels again after a piece changed; without `maps` all that have own pieces. `why`: to be shown |

`opened: false` means it was opened a moment ago already (a double click). Blender's window belongs to the person: Studio never closes it.
`web/shared/api.js` has none of these yet.

## Make a variant in Blender

One button on any piece, own ones too:

```js
const info = kit.piece(id);
const { file } = await api.post("blender/new", { name, from: info.id }); // name: what the person wrote, up to 40 letters
```
**The name to suggest** is the piece's with the next free number: "Red house 2". It is checked as for a new piece: 400 says what's wrong with
it, 409 with `file` means it's there already (nothing is ever written over). For a line keep the length at the end ("Mossy fence, 2 long"),
see below. Other refusals: 404 (no such piece), 409 (the Blender file of an own piece is gone), 422 (that file can't be taken apart).

The file opens in Blender with the model in it, part by part: `Roof`, `Walls`, `Door`, `Window 1`, `Chimney`... each an object held where one
would hold it, with pictures of its own inside the file. A few seconds later the variant is in the palette, still looking like the original,
and changes with each save. Its entry in the catalog:

| | |
|---|---|
| `variantOf` | the id it was made from, to show it beside the original. That piece may be gone by now, and may be a variant itself |
| `kind` | the original's category in the kit ("Walls and fences"). `category` is "My pieces" for all own ones, so code that asks what sort of thing a piece is should ask `info.kind ?? info.category` |
| `cells`, `blocks`, `floor`, `lights`, `lay`, `interior`, `tags` | the original's as long as the shape says so, worked out anew once it doesn't |
| `family` | if the original goes into lines: a family of its own, from the name without its length. "Mossy fence, 2 long" and "Mossy fence, 4 long" are one line, and never mix with the kit's fence |

- A line needs its shortest part to end anywhere: for a fence or a wall suggest the variant of the **2 long** one, or a line of it grows in steps.
- Corners go by the family's name in `web/map/lines.js`, so a variant's line has none yet. The original's would do: look it up by `variantOf`.
- An original that people can go into (the inn) stays one: what is in the collections "Front..." and "Roof..." is hidden while somebody is inside.
  The room keeps the original's size and camera.

**The kit's parts in Blender.** `POST blender/parts` once, about 4 minutes in the background (`parts` in `GET blender`: `none`, `making` with `done`
`of`, `ready`, or `old` when the kit has changed). From then on the person has them in every piece: in Blender turn any area into an **Asset
Browser**, choose the library **The kit** at its top left, and drag a door, a barrel or a sign into the model.

## Hearing about it

There's no new kind of event. `/api/events` tells `changed` as for any file:
- `art/pieces/<name>.blend`: saved or deleted. Ask `GET /api/blender` and show it as being made (once a second while `busy`, for the seconds).
- `art/pieces/built/pieces.json`: something is ready, failed or gone. Ask again, and bring the kit up to date.

## Bringing an open page up to date

`loadKit(fetchFile)` has the own pieces already: they're in `/kit/catalog.json`, in the category `My pieces`, which comes first. Each has
`own: true`, `source`, `made` (another one whenever the model changes) and maybe `gone: true`. While a page is open:

```js
import { refreshKit } from "/lib/map/ownpieces.js";

const { added, changed, removed } = await refreshKit(doc.kit, fetchFile); // the same kit, pieces and categories, with new content
for (const id of [...changed, ...removed]) {
  view.models.models.delete(id);                    // PieceModels: the model as it's drawn
  for (const mesh of view.things.kinds.get(id)?.meshes ?? []) (mesh.removeFromParent(), mesh.dispose());
  view.things.kinds.delete(id);                     // Things: where it stands. (Ghosts keep theirs in `pool`, by `"<id> <n>"`.)
}
const here = changed.filter((id) => doc.map.pieces.some((p) => p.piece === id));
if (here.length) {
  await doc.kit.need(here);
  doc.built = false;                                // the level in the game still has the old one: Play and Save build it
  const { min: [x, z], size: [w, d] } = doc.map.grid;
  doc.show({ x0: x, z0: z, x1: x + w, z1: z + d, pieces: true }); // where people walk, lights and shade, which may be others now
}
```
This was tried in the real page: about 0.3 s. Also to be forgotten or drawn again:
- the palette's cards (`cardsMade`), its number of pieces and its list of kinds;
- the browser keeps a picture it has: ask for `` `${thumb}?${piece.made}` ``;
- `buildworker.js` keeps a kit of its own (`kit = null` when a list has changed), or Save builds the level with the old model;
- `map.built...` in `localStorage` only compares files. Remember the `made` of the map's own pieces there too, or a map that was closed when
  its piece changed opens as "Saved and built".

**Other maps** with a changed piece: `POST blender/levels` with the piece's `maps`, without those that are open here (the page would think
somebody else changed its level). Best just before Play, since a warp can lead there.

A piece that is on a map but not in the catalog at all (`kit.piece(id)` is undefined) can only come from a missing `art/pieces/built`.
`POST blender/again` makes it anew if its Blender file is there.

## Words that worked

- No Blender: the `message`, with **Choose where it is...** and a link to blender.org.
- The palette's empty "My pieces" (show the category even without pieces): "Your own models. Press **New piece**, build it in Blender and save: it
  appears here by itself."
- On a card whose file failed: a warning sign with `problems[0]`, and **Open in Blender**.
- Beside **Open in Blender** on a map: "Opens a copy. What you change there doesn't change this map."

## In Node

`loadKit(readingOwn(readFile))` (`ownpieces.js`) has the own pieces; pass the wrapped reader to `exportMap` too if it has to load the kit
itself. `bin/build-map.mjs` needs this, or a map with own pieces can't be built from the command line.

Tests: `node --test tools/studio/tests/blender.test.mjs`, `blender -b --factory-startup --python tools/blender/tests/pieces_test.py`.
