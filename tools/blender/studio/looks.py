"""What a Blender material looks like in the game: one picture, maybe with holes, maybe shining by itself.

The game draws a surface as its picture times its vertex colours, evenly rough and never metal, so
everything else a material does is left out, and the person is told in plain words when that shows.
"""

from __future__ import annotations

import hashlib
import re
import unicodedata
from dataclasses import dataclass, field

import numpy as np
from mathutils import Euler, Matrix, Vector

# Characters have 32 pixels per unit. Twice that still sits well beside them; more only flickers
# from afar, since the game doesn't smooth its textures.
MAX_DENSITY = 64
MAX_SIDE = 1024
GREY = (0.8, 0.8, 0.8)


class Trouble(Exception):
    """Something the person has to put right; its text is shown to them as it is."""


def to_srgb(v):
    v = np.clip(v, 0, 1)
    return np.where(v <= 0.0031308, v * 12.92, 1.055 * np.power(v, 1 / 2.4) - 0.055)


def to_linear(v):
    return np.where(v <= 0.04045, v / 12.92, np.power((v + 0.055) / 1.055, 2.4))


def slug(text, instead="thing"):
    """A name for files and ids: small letters, digits and underscores."""
    plain = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode().lower()
    plain = re.sub(r"[^a-z0-9]+", "_", plain).strip("_")
    # Names in other scripts have no such letters: a short number stands for them.
    return plain or f"{instead}_{hashlib.sha256(text.encode()).hexdigest()[:6]}"


@dataclass
class Where:
    """Which place of the picture a point shows."""

    kind: str = "UV"  # or GENERATED (0 to 1 over the mesh), OBJECT (its own units)
    uv_map: str = ""
    box: bool = False
    matrix: Matrix = field(default_factory=lambda: Matrix.Identity(4))


@dataclass
class Paint:
    """A colour, or a picture times a colour."""

    tint: tuple = (1.0, 1.0, 1.0)
    image: object = None
    where: Where = None
    channel: str = "Color"
    shade: str = ""  # the name of the vertex colours it is multiplied with

    def times(self, other):
        if self.image is not None and other.image is not None:
            return None
        one = self if self.image is not None else other
        return Paint(tuple(a * b for a, b in zip(self.tint, other.tint)), one.image, one.where, one.channel, self.shade or other.shade)


@dataclass
class Look:
    name: str
    paint: Paint
    holes: Paint = None
    holes_inverted: bool = False
    glow: bool = False
    two_sided: bool = True
    sway: bool = False
    unseen: bool = False
    kit: str = ""  # what the kit calls it, if it's one of the kit's own, untouched
    means: str = ""  # what the game knows it by, besides the above: "leaf", "pine", "water" or "waterfall"


# ---------------------------------------------------------------- following the nodes


class Reader:
    """Reads one material. Sockets are followed together with the groups they were found in."""

    def __init__(self, material, note):
        self.material = material
        self.called = f"\"{material.name}\"" if material else "The model"
        self.note = note

    def trace(self, socket, groups=()):
        """Where a socket's value comes from: (node, output, groups), or (None, socket, groups) when
        it's the number or colour written on a socket itself."""
        for _ in range(100):
            link = next((link for link in socket.links if link.is_valid and not link.is_muted), None) if socket.is_linked else None
            if link is None:
                return None, socket, groups
            node, out = link.from_node, link.from_socket
            inside = None
            if node.type == "REROUTE":
                inside = node.inputs[0]
            elif node.mute and node.inputs:
                inside = next((s for s in node.inputs if s.type == out.type), node.inputs[0])
            elif node.type == "GROUP" and node.node_tree:
                inner = next((n for n in node.node_tree.nodes if n.type == "GROUP_OUTPUT" and n.is_active_output), None)
                inside = inner and next((s for s in inner.inputs if s.identifier == out.identifier), None)
                groups = (*groups, node)
            elif node.type == "GROUP_INPUT" and groups:
                inside = next((s for s in groups[-1].inputs if s.identifier == out.identifier), None)
                groups = groups[:-1]
            if inside is None:
                return node, out, groups
            socket = inside
        return None, socket, groups

    def source(self, socket, groups=()):
        """The node and output a socket gets its value from, or None."""
        found = self.trace(socket, groups)
        return found if found[0] is not None else None

    def fixed(self, socket, groups=()):
        """The number or colour written on a socket, or None if a node makes it."""
        node, socket, _ = self.trace(socket, groups)
        return getattr(socket, "default_value", None) if node is None else None

    def number(self, socket, groups=()):
        """A number that stays the same all over, or None."""
        found = self.source(socket, groups)
        if found is None:
            value = self.fixed(socket, groups)
            if value is None:
                return None
            return float(value) if isinstance(value, (int, float)) else float(sum(value[:3]) / 3)
        node, out, _ = found
        if node.type == "VALUE":
            return float(out.default_value)
        if node.type == "LIGHT_PATH":  # how "only the camera sees it" is made
            return 1.0 if out.name == "Is Camera Ray" else None
        return None

    # ---- colours

    def paint(self, socket, groups=(), depth=0):
        found = self.source(socket, groups)
        if found is None:
            value = self.fixed(socket, groups)
            if value is None:
                return Paint(GREY)
            return Paint(tuple(value[:3]) if hasattr(value, "__len__") else (value,) * 3)
        node, out, groups = found
        if node.type == "TEX_IMAGE":
            if node.image is None:
                self.note(f"{self.called} has a picture node without a picture, so it's grey.")
                return Paint(GREY)
            return Paint(image=node.image, where=self.where(node, groups), channel=out.name)
        if node.type in ("RGB", "VALUE"):
            value = out.default_value
            return Paint(tuple(value[:3]) if hasattr(value, "__len__") else (value,) * 3)
        if node.type == "VERTEX_COLOR":
            return Paint(shade=node.layer_name or "*")
        if node.type == "ATTRIBUTE" and node.attribute_type == "GEOMETRY" and out.name == "Color":
            return Paint(shade=node.attribute_name or "*")
        mix = self.mix_of(node) if depth < 20 else None
        if mix:
            blend, factor, a, b = mix
            by = 1.0 if self.where_shaded(factor, groups) else self.number(factor, groups)
            if blend == "MIX" and by is not None and (by <= 0 or by >= 1):
                return self.paint(b if by >= 1 else a, groups, depth + 1)
            if by is not None and blend in ("MIX", "MULTIPLY"):
                a, b = self.paint(a, groups, depth + 1), self.paint(b, groups, depth + 1)
                if blend == "MULTIPLY" and by >= 0.999:
                    both = a.times(b)
                    if both:
                        return both
                elif a.image is None and b.image is None and not a.shade and not b.shade:
                    to = [x * y for x, y in zip(a.tint, b.tint)] if blend == "MULTIPLY" else b.tint
                    return Paint(tuple(x + (y - x) * by for x, y in zip(a.tint, to)))
                elif blend == "MULTIPLY" and b.image is None and not b.shade:
                    return a.times(Paint(tuple(1 + (y - 1) * by for y in b.tint)))
        return self.guess(node, groups)

    def where_shaded(self, socket, groups):
        """Whether a mix asks if there are vertex colours, as the kit's do (variant.py): shaded where a model has them,
        plain where it hasn't."""
        found = self.source(socket, groups)
        if found is None or found[0].type != "MATH" or found[0].operation != "GREATER_THAN":
            return False
        colour = self.source(found[0].inputs[0], found[2])
        return colour is not None and colour[0].type in ("VERTEX_COLOR", "ATTRIBUTE")

    @staticmethod
    def mix_of(node):
        if node.type == "MIX" and node.data_type == "RGBA":
            by = {s.identifier: s for s in node.inputs}
            return node.blend_type, by["Factor_Float"], by["A_Color"], by["B_Color"]
        if node.type == "MIX_RGB":
            return node.blend_type, node.inputs[0], node.inputs[1], node.inputs[2]
        return None

    def guess(self, node, groups):
        """For what can't be shown as it is: the first picture that goes into it, or else the
        middle of its colours."""
        seen, colors, todo = set(), [], [(node, groups)]
        while todo:
            node, groups = todo.pop(0)
            if (node.name, node.id_data.name) in seen or len(seen) > 200:
                continue
            seen.add((node.name, node.id_data.name))
            if node.type == "TEX_IMAGE" and node.image is not None:
                self.note(f"{self.called} mixes its picture \"{node.image.name}\" with other things. The game shows only the picture.")
                return Paint(image=node.image, where=self.where(node, groups))
            if node.type == "VALTORGB":
                colors += [tuple(e.color[:3]) for e in node.color_ramp.elements]
            elif node.type in ("TEX_BRICK", "TEX_CHECKER"):
                colors += [tuple(s.default_value[:3]) for s in node.inputs if s.name in ("Color1", "Color2") and not s.is_linked]
            elif self.mix_of(node):
                colors += [tuple(s.default_value[:3]) for s in self.mix_of(node)[2:] if not s.is_linked]
            for socket in node.inputs:
                found = self.source(socket, groups)
                if found:
                    todo.append((found[0], found[2]))
        plain = tuple(np.mean(colors, axis=0)) if colors else tuple(self.material.diffuse_color[:3])
        self.note(f"{self.called} is drawn by nodes (a pattern), which the game can't do. It gets one plain colour; a picture (Image Texture) would work.")
        return Paint(tuple(float(v) for v in plain))

    # ---- where the picture lies

    def where(self, node, groups):
        out = Where(box=node.projection == "BOX")
        socket = node.inputs["Vector"]
        for _ in range(50):
            found = self.source(socket, groups)
            if found is None:
                return out
            node, from_, groups = found
            if node.type == "UVMAP":
                out.uv_map = node.uv_map
                return out
            if node.type == "TEX_COORD":
                out.kind = {"Generated": "GENERATED", "Object": "OBJECT"}.get(from_.name, "UV")
                if from_.name not in ("UV", "Generated", "Object"):
                    self.note(f"{self.called} lays its picture by \"{from_.name}\", which the game can't do. It's laid by the UV map instead.")
                return out
            if node.type == "MAPPING":
                values = {s.name: self.fixed(s, groups) for s in node.inputs}
                move, turn, size = (values.get(k) for k in ("Location", "Rotation", "Scale"))
                move, turn, size = Vector(move or (0, 0, 0)), Euler(turn or (0, 0, 0)), Vector(size or (1, 1, 1))
                if node.vector_type != "POINT":
                    move = move if node.vector_type == "TEXTURE" else Vector((0, 0, 0))
                step = Matrix.LocRotScale(move, turn, size)
                if node.vector_type == "TEXTURE":
                    step.invert_safe()
                out.matrix = out.matrix @ step
                socket = node.inputs["Vector"]
                continue
            self.note(f"{self.called} bends its picture with \"{node.bl_label}\", which the game can't do. The picture lies flat.")
            return out
        return out

    # ---- the whole surface

    def surface(self):
        """(colour, holes, holes inverted, glow)"""
        tree = self.material.node_tree
        output = None
        if tree is not None:
            outputs = [n for n in tree.nodes if n.type == "OUTPUT_MATERIAL"]
            output = next((n for n in outputs if n.is_active_output), outputs[0] if outputs else None)
        found = self.source(output.inputs["Surface"]) if output else None
        if found is None:
            return Paint(tuple(self.material.diffuse_color[:3])), None, False, False
        return self.shader(*found)

    def shader(self, node, _out, groups, depth=0):
        kind = node.type
        if kind == "MIX_SHADER" and depth < 10:
            sides = [self.source(s, groups) for s in node.inputs[1:3]]
            clear = [s is not None and s[0].type == "BSDF_TRANSPARENT" for s in sides]
            if clear[0] != clear[1] and sides[clear[0]]:
                paint, holes, inverted, glow = self.shader(*sides[clear[0]], depth + 1)
                by = self.number(node.inputs[0], groups)
                if by is None:
                    holes, inverted = self.holes(node.inputs[0], groups)
                    inverted ^= clear[1]
                return paint, holes, inverted, glow
            for side in sides:
                if side and not side[0].type.startswith("BSDF_GLOSS"):
                    return self.shader(*side, depth + 1)
        if kind == "ADD_SHADER" and depth < 10:
            sides = [s for s in (self.source(s, groups) for s in node.inputs[:2]) if s]
            sides.sort(key=lambda s: s[0].type == "EMISSION")
            if sides:
                return self.shader(*sides[0], depth + 1)
        if kind == "EMISSION":
            return self.paint(node.inputs["Color"], groups), None, False, True
        if kind == "BSDF_TRANSPARENT":
            return Paint(), Paint((0, 0, 0)), False, False
        if kind == "BSDF_PRINCIPLED":
            inputs = node.inputs
            holes, inverted = self.holes(inputs["Alpha"], groups)
            strength = inputs.get("Emission Strength")
            shines = inputs.get("Emission Color") or inputs.get("Emission")
            power = self.number(strength, groups) if strength else 0.0
            if shines and (power is None or power > 0.05):
                light = self.paint(shines, groups)
                if light.image is not None or light.shade or max(light.tint) > 0.02:
                    return light, holes, inverted, True
            glass = inputs.get("Transmission Weight") or inputs.get("Transmission")
            if glass and (self.number(glass, groups) or 0) > 0.5:
                self.note(f"{self.called} is glass. The game has no see-through glass, so it's solid.")
            return self.paint(inputs["Base Color"], groups), holes, inverted, False
        color = next((s for s in node.inputs if s.name in ("Color", "Base Color")), None)
        if color:
            return self.paint(color, groups), None, False, False
        self.note(f"{self.called} uses \"{node.bl_label}\", which the game can't show. It gets its plain viewport colour.")
        return Paint(tuple(self.material.diffuse_color[:3])), None, False, False

    def holes(self, socket, groups):
        """What cuts holes: (a picture, whether it's the other way round)."""
        inverted = False
        for _ in range(20):
            found = self.source(socket, groups)
            if found is None:
                value = self.number(socket, groups)
                if value is not None and value < 0.95 and value >= 0.05:
                    self.note(f"{self.called} is half see-through. The game can't do that, so it's solid.")
                return (Paint((0, 0, 0)), False) if value is not None and value < 0.05 else (None, False)
            node, out, groups = found
            if node.type == "TEX_IMAGE":
                return (Paint(image=node.image, where=self.where(node, groups), channel=out.name), inverted) if node.image else (None, False)
            if node.type == "MATH":
                linked = [s for s in node.inputs if s.is_linked]
                if (node.operation == "LESS_THAN" and node.inputs[0].is_linked) or (node.operation == "SUBTRACT" and node.inputs[1].is_linked and not node.inputs[0].is_linked):
                    inverted = not inverted
            else:
                linked = [s for s in node.inputs if s.is_linked]
            if not linked:
                break
            socket = linked[0]
        self.note(f"{self.called} gets its holes from nodes, which the game can't do, so it's solid.")
        return None, False


def read_look(material, note):
    if material is None:
        note("Part of the model has no material, so it's grey.")
        return Look("plain", Paint(GREY))
    # Words in a material's name tell the game what steps on it sound like, and "mat" is a cloth.
    words = re.sub(r"material|(?<![a-z])mat(te?)?(?![a-z])", " ", material.name, flags=re.I).strip(" ._-0123456789")
    name = slug(words, "plain")[:28].strip("_") if words else "plain"
    # A variant of a piece of the kit: its materials say which of the kit's they were.
    kit = material.get("ro_kit")
    kit = kit if isinstance(kit, str) and KIT_NAME.fullmatch(kit) else ""
    means = next((m for m in ("waterfall", "water", "leaf", "pine") if kit.startswith(m)), "")
    sway = kit.startswith("sway_") or bool(re.match(r"sway(s|ing)?\b|sway_", material.name, re.I))
    if sway:
        name = re.sub(r"^sway(s|ing)?_?", "", name) or "plant"
    paint, holes, inverted, glow = Reader(material, note).surface()
    unseen = holes is not None and holes.image is None
    look = Look(name, paint, None if unseen else holes, inverted, glow, not material.use_backface_culling, sway, unseen, means=means)
    look.kit = untouched(look) if kit else ""
    return look


# ---------------------------------------------------------------- the kit's own

KIT_NAME = re.compile(r"[a-z][a-z0-9_]{0,40}")


def print_of(image):
    """Tells whether somebody has painted on a picture."""
    return hashlib.sha256((pixels_of(image) * 255).round().astype(np.uint8).tobytes()).hexdigest()


def stamp(image, name):
    """Marks a picture as one of the kit's."""
    image["ro_kit"], image["ro_kit_print"] = name, print_of(image)


def untouched(look):
    """The kit's name for a look that is one of the kit's as it was, or "". Then the game and Studio share it with all
    the kit's pieces: nothing new to load, and leaves, water and flames do what they do."""
    paint, holes = look.paint, look.holes
    if paint.image is None or paint.channel != "Color" or max(abs(t - 1) for t in paint.tint) > 1e-3:
        return ""
    name = paint.image.get("ro_kit")
    if not isinstance(name, str) or not KIT_NAME.fullmatch(name):
        return ""
    glows, sways = name.startswith(("glow_", "fire")), name.startswith("sway_")
    cut = holes is not None
    if cut and (holes.image != paint.image or holes.channel != "Alpha" or look.holes_inverted):
        return ""
    means = next((m for m in ("waterfall", "water", "leaf", "pine") if name.startswith(m)), "")
    if (glows, sways, cut, means) != (look.glow, look.sway, name.endswith("_cut") or sways, look.means):
        return ""
    return name if print_of(paint.image) == paint.image.get("ro_kit_print") else ""


# ---------------------------------------------------------------- pictures


_pixels: dict = {}


def pixels_of(image):
    """A picture as rows of RGBA from the top, sRGB, 0 to 1."""
    if image.name_full in _pixels:
        return _pixels[image.name_full]
    path = image.filepath
    # `\\server\share` would make this computer sign in at another one.
    away = path.startswith("\\\\")
    if not away and not image.has_data:
        try:
            image.pixels[0]  # reads the file
        except (IndexError, RuntimeError):
            pass
    w, h = image.size
    if away or not image.has_data or w == 0 or h == 0:
        shown = path or image.name
        raise Trouble(f"The picture \"{image.name}\" can't be found ({shown}). Is it still there? In Blender, File > External Data > Pack Resources puts pictures into the file itself.")
    rgba = np.empty(w * h * image.channels, np.float32)
    image.pixels.foreach_get(rgba)
    rgba = rgba.reshape(h, w, image.channels)[::-1]
    if image.channels < 3:
        rgba = np.dstack([rgba[..., :1]] * 3 + ([rgba[..., 1:2]] if image.channels == 2 else []))
    if rgba.shape[2] == 3:
        rgba = np.dstack([rgba, np.ones((h, w), np.float32)])
    rgba = rgba.copy()
    if image.is_float:  # these hold light, not screen colours
        rgba[..., :3] = to_srgb(rgba[..., :3])
    rgba = np.clip(np.nan_to_num(rgba), 0, 1)
    _pixels[image.name_full] = rgba
    return rgba


def shrink(rgba, w, h):
    """Smaller, each new pixel the mean of those it covers; what's see-through doesn't count."""
    H, W = rgba.shape[:2]
    if (W, H) == (w, h):
        return rgba
    weighted = np.dstack([rgba[..., :3] * (rgba[..., 3:] + 1e-4), rgba[..., 3:] + 1e-4, np.ones((H, W, 1), np.float32)])
    ys, xs = np.linspace(0, H, h + 1).astype(int)[:-1], np.linspace(0, W, w + 1).astype(int)[:-1]
    total = np.add.reduceat(np.add.reduceat(weighted, ys, axis=0), xs, axis=1)
    return np.dstack([total[..., :3] / total[..., 3:4], total[..., 3:4] / total[..., 4:5] - 1e-4]).clip(0, 1)


def spread_into_holes(rgba):
    """Gives see-through pixels the colour beside them, or a dark edge shows from afar."""
    solid = rgba[..., 3] > 0.5
    if solid.all() or not solid.any():
        return rgba
    out = rgba.copy()
    known = solid.copy()
    for _ in range(8):
        total, count = np.zeros_like(out[..., :3]), np.zeros(known.shape, np.float32)
        for shift, axis in ((1, 0), (-1, 0), (1, 1), (-1, 1)):
            k = np.roll(known, shift, axis)
            total += np.roll(out[..., :3], shift, axis) * k[..., None]
            count += k
        new = ~known & (count > 0)
        if not new.any():
            break
        out[new, :3] = total[new] / count[new][:, None]
        known |= new
    out[~known, :3] = rgba[solid, :3].mean(0)
    return out


def picture_of(look, density, note):
    """The picture of a look, as rows of RGBA bytes. `density`: how many of its pixels lie along one unit."""
    paint = look.paint
    if paint.image is None:
        rgba = np.ones((4, 4, 4), np.float32)
        rgba[..., :3] = to_srgb(np.array(paint.tint))
    else:
        rgba = pixels_of(paint.image)
        if paint.channel == "Alpha":
            rgba = np.dstack([rgba[..., 3]] * 3 + [np.ones(rgba.shape[:2])])
        if max(abs(t - 1) for t in paint.tint) > 1e-3:
            rgba = np.dstack([to_srgb(to_linear(rgba[..., :3]) * np.array(paint.tint)), rgba[..., 3:]])
    if look.holes is not None:
        mask = pixels_of(look.holes.image)
        mask = mask[..., 3] if look.holes.channel == "Alpha" else mask[..., :3].mean(-1)
        if look.holes_inverted:
            mask = 1 - mask
        if mask.shape != rgba.shape[:2]:
            h, w = max(mask.shape[0], rgba.shape[0]), max(mask.shape[1], rgba.shape[1])
            pick = lambda a: a[np.arange(h) * a.shape[0] // h][:, np.arange(w) * a.shape[1] // w]  # noqa: E731
            mask, rgba = pick(mask), pick(rgba)
        rgba = np.dstack([rgba[..., :3], mask])
    else:
        rgba = np.dstack([rgba[..., :3], np.ones(rgba.shape[:2], np.float32)])
    H, W = rgba.shape[:2]
    by = 1
    while density / by > MAX_DENSITY * 1.25 and min(W, H) / by >= 16:
        by *= 2
    while max(W, H) / by > MAX_SIDE:
        by *= 2
    if by > 1:
        w, h = max(1, round(W / by)), max(1, round(H / by))
        rgba = shrink(rgba, w, h)
        note(f"The picture \"{paint.image.name if paint.image else look.name}\" was made smaller for the game: {W} x {H} became {w} x {h} pixels.")
    if look.holes is not None:
        rgba = spread_into_holes(rgba)
        rgba = np.dstack([rgba[..., :3], (rgba[..., 3] > 0.5).astype(np.float32)])
    return (rgba * 255).round().astype(np.uint8)


def game_name(look, rgba):
    """What the game and Studio go by (PLAN.md 6.1). The number at the end is made from the picture: a
    changed picture gets a new name, so nobody shows the old one by mistake."""
    cut = look.holes is not None
    number = hashlib.sha256(rgba.tobytes() + repr((rgba.shape, cut, look.glow, look.sway)).encode()).hexdigest()[:8]
    # Only what comes from the kit's leaves and water starts with a word that means something: a "Water tower" isn't water.
    return ("sway_" if look.sway else "glow_" if look.glow else f"{look.means}_" if look.means else "") + f"own_{look.name}_{number}" + ("_cut" if cut and not look.sway else "")


def place_uvs(where, image, local, normals, uv_layers, active, low, size, world, note, called):
    """UVs for every corner. `local`: its place in the mesh's own space; `world`: where it stands, for
    pictures that nobody laid out."""
    box = where.box
    if where.kind == "UV":
        uvs = uv_layers.get(where.uv_map) if where.uv_map else active
        if uvs is None:
            uvs = active
        if uvs is None:
            note(f"{called} has a picture but no UV map, so the picture was laid around it by itself, 32 pixels to a cell.")
            w, h = (image.size[0] or 32, image.size[1] or 32) if image else (32, 32)
            return flat(world[0], world[1]) * (32 / w, 32 / h)
        p = np.column_stack([uvs, np.zeros(len(uvs))])
        box = False
    elif where.kind == "GENERATED":
        p = (local - low) / np.where(size > 1e-6, size, 1)
    else:
        p = local
    m = np.array(where.matrix)
    p = p @ m[:3, :3].T + m[:3, 3]
    return flat(p, normals) if box else p[:, :2]


def flat(p, normals):
    """Lays points out from the side they face, whole triangles at a time."""
    n = np.abs(normals.reshape(-1, 3, 3).mean(1)).repeat(3, axis=0)
    side = n.argmax(1)
    return np.where((side == 0)[:, None], p[:, [1, 2]], np.where((side == 1)[:, None], p[:, [0, 2]], p[:, [0, 1]]))

