"""Pixel painting for the level textures: small colour ramps, tileable noise and PNG files.

Every texture is drawn at PX pixels per world unit, the same as the character sprites, so one
texel is the same size on a wall, on the ground and on a character. Values are painted as numbers
from 0 (deep shade) to 1 (lit) and only then turned into colour through a short ramp that shifts
in hue from shade to light, the way the sprites are shaded.
"""

from __future__ import annotations

import struct
import zlib

import numpy as np

PX = 32  # pixels per world unit, everywhere


def ramp(*colors: str) -> np.ndarray:
    """A colour ramp, dark to light, from hex colours."""
    return np.array([[int(c[i:i + 2], 16) for i in (0, 2, 4)] for c in colors], dtype=np.uint8)


# Dark to light. Shade leans to violet and blue, light to yellow.
GRASS = ramp("33503a", "3f6240", "4d7444", "5d8649", "6f9850", "83a85a", "99b768", "b2c67c")
GRASS_DRY = ramp("44542f", "546635", "66783b", "798942", "8c994b", "9fa858", "b2b768", "c5c67d")
GRASS_LUSH = ramp("2a4a3f", "345a44", "406b49", "4e7d4e", "5f8f55", "73a05f", "8ab06d", "a4c180")
DIRT = ramp("57423e", "6c5248", "826553", "977961", "aa8d71", "bca184", "ccb499", "dbc7b0")
MUD = ramp("40333a", "523f41", "654d4a", "785d54", "8a6e60", "9c806f", "ad9380", "bfa793")
COBBLE = ramp("554e5a", "696168", "7e7577", "938987", "a79d97", "b9afa6", "cac1b5", "dad3c6")
CASTLE = ramp("5a5160", "726770", "8b7f80", "a39690", "b8aca0", "cabfb0", "dad1c1", "e9e2d3")
ROCK = ramp("40394a", "544a58", "6a5d66", "807274", "968882", "aa9d92", "beb2a4", "d0c6b7")
TIMBER = ramp("33232a", "452f32", "583d3a", "6c4d44", "805e4f", "94705c", "a7846c", "b9987f")
WOOD = ramp("463236", "5c4240", "73544a", "8a6856", "a07d64", "b59375", "c8a98a", "d9bfa2")
PLASTER = ramp("8f7f85", "a89797", "bfafa9", "d2c4b9", "e1d5c7", "ece2d4", "f4ede0", "faf6ec")
ROOF_RED = ramp("52293a", "6c3341", "884046", "a3504a", "ba6552", "cd7d61", "dd9777", "eab292")
ROOF_BLUE = ramp("2d3454", "3a466c", "4a5b85", "5c729c", "728ab1", "8aa1c3", "a4b8d3", "c0cfe1")
ROOF_GREEN = ramp("2b3f46", "365351", "44685c", "557e68", "6a9477", "83a989", "9ebc9e", "bacfb5")
LEAF = ramp("26423a", "31553f", "3e6943", "4f7e48", "63924f", "7aa55a", "95b76a", "b3c881")
LEAF_OLIVE = ramp("3b4634", "4c5a38", "60703e", "768546", "8d9a50", "a4ad5f", "bbbf73", "d0cf8d")
LEAF_GOLD = ramp("5c3a35", "7a4d38", "97643c", "b27e43", "c8984f", "d9b062", "e6c67b", "f0d99a")
LEAF_ROSE = ramp("5a3350", "784262", "965575", "b26c89", "c9859c", "dba0b0", "e9bbc4", "f4d5d8")
PINE = ramp("213840", "2a4a49", "355d4f", "437155", "55855e", "6b986b", "85ab7c", "a2be92")
BARK = ramp("35282f", "463539", "594544", "6d5751", "816a60", "957f71", "a99484", "bca998")
WATER = ramp("355a78", "3e6b89", "4a7e9a", "5a92aa", "6fa6b9", "8abac7", "abced5", "d3e6e6")
WATERFALL = ramp("3f7f99", "579ab0", "74b2c4", "93c7d4", "b0d8e1", "cbe6eb", "e2f2f4", "f6fcfc")
IRON = ramp("2b2a38", "3c3c4b", "50525f", "686b76", "84878f", "a1a4a9", "bfc1c3", "dddedd")
BRASS = ramp("51343a", "70493c", "90633f", "ae7f46", "c69c55", "d9b76c", "e8cf8b", "f4e5b2")
STRAW = ramp("6b5140", "836648", "9b7d50", "b1945a", "c4aa69", "d5be7e", "e3d097", "efe0b4")
RED = ramp("4e2336", "69293c", "863443", "a2444a", "b95a55", "cc7467", "dc9080", "eaaea0")
BLUE = ramp("272c50", "323d69", "415282", "536a9a", "6a83af", "859cc2", "a2b5d2", "c1cee1")
CREAM = ramp("857470", "9f8d84", "b8a69a", "cdbdae", "dfd1c1", "ebdfd1", "f4ebdf", "fbf6ed")


def rng(seed: int) -> np.random.Generator:
    return np.random.default_rng(seed)


# ---------------------------------------------------------------- values

def value_noise(h: int, w: int, cy: int, cx: int, r) -> np.ndarray:
    """Smooth noise 0..1 with cy x cx bumps, tiling at its edges."""
    grid = r.random((cy, cx))
    y, x = np.arange(h) * cy / h, np.arange(w) * cx / w
    y0, x0 = np.floor(y).astype(int), np.floor(x).astype(int)
    fy, fx = y - y0, x - x0
    fy, fx = fy * fy * (3 - 2 * fy), fx * fx * (3 - 2 * fx)
    fy = fy[:, None]
    a = grid[y0 % cy][:, x0 % cx] * (1 - fx) + grid[y0 % cy][:, (x0 + 1) % cx] * fx
    b = grid[(y0 + 1) % cy][:, x0 % cx] * (1 - fx) + grid[(y0 + 1) % cy][:, (x0 + 1) % cx] * fx
    return a * (1 - fy) + b * fy


def fbm(h: int, w: int, cell: float, r, octaves: int = 3, stretch: float = 1.0) -> np.ndarray:
    """Layered noise 0..1; `cell` = the biggest bumps' size in pixels, `stretch` = taller bumps."""
    out, total, gain = np.zeros((h, w)), 0.0, 1.0
    for o in range(octaves):
        c = max(1.0, cell / 2 ** o)
        out += gain * value_noise(h, w, max(1, round(h / (c * stretch))), max(1, round(w / c)), r)
        total += gain
        gain *= 0.5
    return out / total


def cells(h: int, w: int, ny: int, nx: int, r, jitter: float = 0.8, brick: bool = False, squash: float = 1.0):
    """Tiling cells grown from a jittered grid of points: (distance to the edge, cell number,
    offset from the cell's point x, y), in pixels."""
    gy, gx = np.mgrid[0:ny, 0:nx].astype(float)
    if brick:
        gx = gx + 0.5 * (gy % 2)
    py = (gy + 0.5 + (r.random((ny, nx)) - 0.5) * jitter) * h / ny
    px = (gx + 0.5 + (r.random((ny, nx)) - 0.5) * jitter) * w / nx
    py, px = py.ravel(), px.ravel()
    yy, xx = np.mgrid[0:h, 0:w].astype(float)
    best = np.full((h, w), 1e9)
    second = np.full((h, w), 1e9)
    ident = np.zeros((h, w), dtype=int)
    ox, oy = np.zeros((h, w)), np.zeros((h, w))
    for i, (y, x) in enumerate(zip(py, px)):
        dy = (yy - y + h / 2) % h - h / 2
        dx = (xx - x + w / 2) % w - w / 2
        d = np.hypot(dx, dy * squash)
        closer = d < best
        second = np.where(closer, best, np.minimum(second, d))
        ident[closer] = i
        ox[closer], oy[closer] = dx[closer], dy[closer]
        best = np.minimum(best, d)
    return (second - best) / 2, ident, ox, oy


def relief(height: np.ndarray, strength: float = 1.0) -> np.ndarray:
    """Light from the top left on a height map: positive on faces turned to it."""
    gx = height - np.roll(height, 1, axis=1)
    gy = height - np.roll(height, 1, axis=0)
    return (gx * 0.7 + gy) * strength


def stamp(v: np.ndarray, template: list[str], xs, ys, levels: dict[str, float]) -> None:
    """Paints a little mark (rows of characters) at every (x, y); `levels` gives what each
    character adds to the value, and `.` leaves it alone."""
    h, w = v.shape
    for j, row in enumerate(template):
        for i, ch in enumerate(row):
            if ch != ".":
                v[(ys + j) % h, (xs + i) % w] += levels[ch]


def tidy(index: np.ndarray, passes: int = 1) -> np.ndarray:
    """Removes stray single pixels: any pixel unlike all four neighbours becomes their middle."""
    for _ in range(passes):
        n = np.stack([np.roll(index, s, a) for s, a in ((1, 0), (-1, 0), (1, 1), (-1, 1))])
        lone = (n != index).all(axis=0)
        index = np.where(lone, np.sort(n, axis=0)[1], index)
    return index


def pick(v: np.ndarray, colors: np.ndarray) -> np.ndarray:
    """Values 0..1 to ramp steps."""
    return np.clip((v * len(colors)).astype(int), 0, len(colors) - 1)


def shaded(v: np.ndarray, colors: np.ndarray, passes: int = 1) -> np.ndarray:
    """Values 0..1 as an RGB picture through a ramp."""
    return colors[tidy(pick(v, colors), passes)]


def opaque(rgb: np.ndarray) -> np.ndarray:
    return np.dstack([rgb, np.full(rgb.shape[:2], 255, np.uint8)])


def cut(rgb: np.ndarray, mask: np.ndarray) -> np.ndarray:
    """An RGBA picture, see-through (and dark underneath) where the mask is off."""
    out = np.dstack([rgb, np.where(mask, 255, 0).astype(np.uint8)])
    out[~mask, :3] = 0
    return out


# ---------------------------------------------------------------- files

def write_png(path, rgba: np.ndarray) -> None:
    """Writes a picture, with a palette when it has 256 colours or fewer (ours nearly always do)."""
    h, w = rgba.shape[:2]
    packed = rgba.astype(np.uint32) @ np.array([1 << 24, 1 << 16, 1 << 8, 1], dtype=np.uint32)
    values, index = np.unique(packed, return_inverse=True)

    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    head, body = b"", b""
    if len(values) <= 256:
        rows = index.reshape(h, w).astype(np.uint8)
        kind = 3
        head = chunk(b"PLTE", b"".join(struct.pack(">I", v)[:3] for v in values.tolist()))
        if (values & 255 != 255).any():
            head += chunk(b"tRNS", bytes((values & 255).astype(np.uint8)))
    else:
        rows, kind = rgba.astype(np.uint8).reshape(h, w * 4), 6
    raw = b"".join(b"\0" + rows[y].tobytes() for y in range(h))
    body = chunk(b"IDAT", zlib.compress(raw, 9))
    data = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, kind, 0, 0, 0)) + head + body + chunk(b"IEND", b"")
    if not path.is_file() or path.read_bytes() != data:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
