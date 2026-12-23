"""Find the frames in a ripped sprite sheet (frames packed irregularly on a transparent background).

Usage:
    python tools/sprite_slicer.py <sheet.png> [--gap 3] [--min-pixels 30] [--min-line 100]

Writes next to the sheet:
    <sheet>.frames.ron   every detected frame as (row, col, x, y, w, h, cx), rows top-to-bottom;
                         cx is the horizontal centre of mass of the frame's opaque pixels
                         (relative to x), used as a stable pivot so frames don't jitter sideways
    <sheet>.preview.png  the sheet with each frame boxed and labelled "row.col"

Frames are connected groups of opaque pixels. Groups closer than --gap pixels are merged so
detached bits (hands, hair strands) stay with their frame. Frames whose vertical extents overlap
form one row; a row is ordered left to right.

Straight lines at least --min-line pixels long (boxes drawn around parts of a sheet) are ignored.
With --drop-ink, pieces drawn almost entirely in black or dark grey (labels like "Female" and
weapon names, short divider lines) are dropped too.

Optional hand-written fixes go in <sheet>.slice.json next to the sheet:
    {"ignore": [[x, y, w, h], ...], "merge": [[x, y, w, h], ...]}
Pieces whose centre lies inside an "ignore" rectangle are dropped (labels, credits, logos).
Pieces whose centre lies inside the same "merge" rectangle become one frame, e.g. a death
frame made of scattered gibs. Read coordinates off the ruler in the preview image.
"""

import json

import argparse
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw


def find_boxes(alpha: np.ndarray, gap: int, min_pixels: int) -> list[tuple[int, int, int, int]]:
    """Bounding boxes (x0, y0, x1, y1), exclusive max, of opaque groups."""
    opaque = alpha > 0
    h, w = opaque.shape
    labels = np.zeros((h, w), dtype=np.int32)
    boxes = []
    counts = []
    next_label = 0
    for y in range(h):
        row = opaque[y]
        for x in np.flatnonzero(row & (labels[y] == 0)):
            if labels[y, x]:
                continue
            next_label += 1
            stack = [(y, x)]
            labels[y, x] = next_label
            x0, y0, x1, y1, n = x, y, x, y, 0
            while stack:
                cy, cx = stack.pop()
                n += 1
                x0, y0, x1, y1 = min(x0, cx), min(y0, cy), max(x1, cx), max(y1, cy)
                for ny in (cy - 1, cy, cy + 1):
                    if ny < 0 or ny >= h:
                        continue
                    for nx in (cx - 1, cx, cx + 1):
                        if 0 <= nx < w and opaque[ny, nx] and not labels[ny, nx]:
                            labels[ny, nx] = next_label
                            stack.append((ny, nx))
            boxes.append([int(x0), int(y0), int(x1) + 1, int(y1) + 1])
            counts.append(n)

    # Merge boxes that touch or nearly touch, until stable.
    merged = True
    while merged:
        merged = False
        out, out_counts = [], []
        for box, count in zip(boxes, counts):
            for i, other in enumerate(out):
                if (box[0] - gap < other[2] and other[0] - gap < box[2]
                        and box[1] - gap < other[3] and other[1] - gap < box[3]):
                    out[i] = [min(box[0], other[0]), min(box[1], other[1]),
                              max(box[2], other[2]), max(box[3], other[3])]
                    out_counts[i] += count
                    merged = True
                    break
            else:
                out.append(box)
                out_counts.append(count)
        boxes, counts = out, out_counts

    return [tuple(b) for b, c in zip(boxes, counts) if c >= min_pixels]


def remove_long_lines(opaque: np.ndarray, min_line: int) -> np.ndarray:
    """Clears horizontal and vertical runs of opaque pixels at least `min_line` long."""
    cleared = opaque.copy()
    for mask, out in ((opaque, cleared), (opaque.T, cleared.T)):
        for y, row in enumerate(mask):
            padded = np.concatenate(([False], row, [False]))
            edges = np.flatnonzero(padded[1:] != padded[:-1])
            for start, end in zip(edges[::2], edges[1::2]):
                if end - start >= min_line:
                    out[y, start:end] = False
    return cleared


def centre_in(box, rect):
    x, y, w, h = rect
    cx, cy = (box[0] + box[2]) / 2, (box[1] + box[3]) / 2
    return x <= cx < x + w and y <= cy < y + h


def apply_merges(boxes, rects):
    """Combines every box whose centre is inside one rectangle into a single box."""
    out = []
    groups = [[] for _ in rects]
    for box in boxes:
        for group, rect in zip(groups, rects):
            if centre_in(box, rect):
                group.append(box)
                break
        else:
            out.append(box)
    for group in groups:
        if group:
            out.append((min(b[0] for b in group), min(b[1] for b in group),
                        max(b[2] for b in group), max(b[3] for b in group)))
    return out


def is_ink(rgba: np.ndarray, box, share: float = 0.8) -> bool:
    """Whether a piece is (nearly) all black or dark grey: text and rules, not art."""
    x0, y0, x1, y1 = box
    piece = rgba[y0:y1, x0:x1]
    opaque = piece[:, :, 3] > 0
    if not opaque.any():
        return False
    rgb = piece[:, :, :3][opaque].astype(int)
    dark = (rgb.max(axis=1) < 80) & (rgb.max(axis=1) - rgb.min(axis=1) < 30)
    return dark.mean() >= share


def draw_ruler(draw, width, height, step=50):
    for x in range(0, width, step):
        draw.line([x, 0, x, 6], fill=(120, 200, 255, 255))
        draw.text((x + 2, 6), str(x), fill=(120, 200, 255, 255))
    for y in range(step, height, step):
        draw.line([0, y, 6, y], fill=(120, 200, 255, 255))
        draw.text((8, y - 5), str(y), fill=(120, 200, 255, 255))


def group_rows(boxes):
    """Rows of boxes whose vertical extents overlap, top to bottom, each left to right."""
    rows = []
    for box in sorted(boxes, key=lambda b: b[1]):
        for row in rows:
            top, bottom = row["top"], row["bottom"]
            if box[1] < bottom and top < box[3]:
                row["boxes"].append(box)
                row["top"], row["bottom"] = min(top, box[1]), max(bottom, box[3])
                break
        else:
            rows.append({"top": box[1], "bottom": box[3], "boxes": [box]})
    rows.sort(key=lambda r: r["top"])
    return [sorted(r["boxes"], key=lambda b: b[0]) for r in rows]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("sheet", type=Path)
    parser.add_argument("--gap", type=int, default=3)
    parser.add_argument("--min-pixels", type=int, default=30)
    parser.add_argument("--min-line", type=int, default=100)
    parser.add_argument("--drop-ink", action="store_true")
    args = parser.parse_args()

    image = Image.open(args.sheet).convert("RGBA")
    alpha = np.array(image)[:, :, 3]
    alpha = np.where(remove_long_lines(alpha > 0, args.min_line), alpha, 0)
    boxes = find_boxes(alpha, args.gap, args.min_pixels)
    if args.drop_ink:
        rgba = np.array(image)
        boxes = [b for b in boxes if not is_ink(rgba, b)]
    fixes = args.sheet.with_suffix(".slice.json")
    if fixes.exists():
        config = json.loads(fixes.read_text(encoding="utf-8"))
        ignore = config.get("ignore", [])
        boxes = [b for b in boxes if not any(centre_in(b, r) for r in ignore)]
        boxes = apply_merges(boxes, config.get("merge", []))
    rows = group_rows(boxes)

    stem = args.sheet.with_suffix("")
    lines = [
        "// Generated by tools/sprite_slicer.py; frames are (row, col, x, y, w, h, cx).",
        "(",
        f"    size: ({image.width}, {image.height}),",
        "    frames: [",
    ]
    preview = image.copy()
    background = Image.new("RGBA", preview.size, (40, 40, 48, 255))
    background.alpha_composite(preview)
    draw = ImageDraw.Draw(background)
    for r, row in enumerate(rows):
        for c, (x0, y0, x1, y1) in enumerate(row):
            columns = np.nonzero(alpha[y0:y1, x0:x1] > 0)[1]
            cx = float(columns.mean()) + 0.5 if columns.size else (x1 - x0) / 2
            lines.append(f"        ({r}, {c}, {x0}, {y0}, {x1 - x0}, {y1 - y0}, {cx:.1f}),")
            draw.rectangle([x0, y0, x1 - 1, y1 - 1], outline=(255, 80, 80, 255))
            draw.text((x0 + 1, y1), f"{r}.{c}", fill=(255, 255, 120, 255))
    lines += ["    ],", ")"]
    draw_ruler(draw, image.width, image.height)

    Path(f"{stem}.frames.ron").write_text("\n".join(lines) + "\n", encoding="utf-8")
    preview_path = Path(f"{stem}.preview.png")
    try:
        background.save(preview_path)
    except OSError:
        # Usually the old preview is open in an image viewer, which blocks overwriting it.
        preview_path = Path(f"{stem}.preview.new.png")
        background.save(preview_path)
        print(f"warning: could not overwrite the preview (open in another program?); wrote {preview_path.name}")
    sizes = [len(r) for r in rows]
    print(f"{args.sheet.name}: {sum(sizes)} frames in {len(rows)} rows {sizes}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
