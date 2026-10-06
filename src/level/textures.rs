//! Procedural pixel-art textures so the M1 level needs no art files.
//! All are 32 px per world unit, tile seamlessly and repeat with nearest filtering.

use bevy::{
    asset::RenderAssetUsages,
    image::{ImageAddressMode, ImageSampler, ImageSamplerDescriptor},
    prelude::*,
    render::render_resource::{Extent3d, TextureDimension, TextureFormat},
};

type Rgb = [u8; 3];

/// Deterministic hash of a lattice point, in [0, 1).
pub fn rand01(x: i32, y: i32, seed: u32) -> f32 {
    let mut h = (x as u32).wrapping_mul(0x8da6_b343)
        ^ (y as u32).wrapping_mul(0xd816_3841)
        ^ seed.wrapping_mul(0xcb1a_b31f);
    h ^= h >> 13;
    h = h.wrapping_mul(0x5bd1_e995);
    h ^= h >> 15;
    (h & 0xffff) as f32 / 65536.0
}

/// Smooth value noise that tiles over `size` pixels, with `cells` lattice cells per side.
fn value_noise(x: u32, y: u32, size: u32, cells: u32, seed: u32) -> f32 {
    let scale = cells as f32 / size as f32;
    let (fx, fy) = (x as f32 * scale, y as f32 * scale);
    let (x0, y0) = (fx.floor() as i32, fy.floor() as i32);
    let (tx, ty) = (smoothstep(fx - x0 as f32), smoothstep(fy - y0 as f32));
    let c = cells as i32;
    let corner =
        |dx: i32, dy: i32| rand01((x0 + dx).rem_euclid(c), (y0 + dy).rem_euclid(c), seed);
    let top = corner(0, 0) + (corner(1, 0) - corner(0, 0)) * tx;
    let bottom = corner(0, 1) + (corner(1, 1) - corner(0, 1)) * tx;
    top + (bottom - top) * ty
}

fn smoothstep(t: f32) -> f32 {
    t * t * (3.0 - 2.0 * t)
}

fn pick(palette: &[Rgb], t: f32) -> Rgb {
    palette[(t.clamp(0.0, 0.999) * palette.len() as f32) as usize]
}

fn shade(c: Rgb, factor: f32) -> Rgb {
    c.map(|v| (v as f32 * factor).clamp(0.0, 255.0) as u8)
}

fn mix(a: Rgb, b: Rgb, t: f32) -> Rgb {
    [0, 1, 2].map(|i| (a[i] as f32 + (b[i] as f32 - a[i] as f32) * t) as u8)
}

struct Canvas {
    size: u32,
    pixels: Vec<Rgb>,
}

impl Canvas {
    fn new(size: u32, f: impl Fn(u32, u32) -> Rgb) -> Self {
        let pixels = (0..size * size).map(|i| f(i % size, i / size)).collect();
        Self { size, pixels }
    }

    /// Wrapping write, so decorations crossing an edge continue on the opposite side.
    fn set(&mut self, x: i32, y: i32, c: Rgb) {
        let s = self.size as i32;
        self.pixels[(y.rem_euclid(s) * s + x.rem_euclid(s)) as usize] = c;
    }

    fn scatter(&mut self, seed: u32, chance: f32, mut draw: impl FnMut(&mut Self, i32, i32)) {
        let s = self.size as i32;
        for y in 0..s {
            for x in 0..s {
                if rand01(x, y, seed) < chance {
                    draw(self, x, y);
                }
            }
        }
    }

    fn into_image(self) -> Image {
        let data = self
            .pixels
            .iter()
            .flat_map(|&[r, g, b]| [r, g, b, 255])
            .collect();
        let mut image = Image::new(
            Extent3d {
                width: self.size,
                height: self.size,
                depth_or_array_layers: 1,
            },
            TextureDimension::D2,
            data,
            TextureFormat::Rgba8UnormSrgb,
            RenderAssetUsages::RENDER_WORLD,
        );
        image.sampler = ImageSampler::Descriptor(ImageSamplerDescriptor {
            address_mode_u: ImageAddressMode::Repeat,
            address_mode_v: ImageAddressMode::Repeat,
            ..ImageSamplerDescriptor::nearest()
        });
        image
    }
}

/// White disc with a solid core and a short soft edge in alpha, e.g. for blob shadows.
pub fn radial_gradient(size: u32) -> Image {
    let center = (size as f32 - 1.0) / 2.0;
    let data = (0..size * size)
        .flat_map(|i| {
            let offset = Vec2::new((i % size) as f32 - center, (i / size) as f32 - center);
            let edge = 1.0 - offset.length() / (center + 0.5);
            let a = smoothstep((edge / 0.4).clamp(0.0, 1.0));
            [255, 255, 255, (a * 255.0) as u8]
        })
        .collect();
    Image::new(
        Extent3d {
            width: size,
            height: size,
            depth_or_array_layers: 1,
        },
        TextureDimension::D2,
        data,
        TextureFormat::Rgba8UnormSrgb,
        RenderAssetUsages::RENDER_WORLD,
    )
}

const GRASS: [Rgb; 5] = [
    [0x2e, 0x57, 0x24],
    [0x3b, 0x6c, 0x2b],
    [0x4a, 0x82, 0x32],
    [0x5b, 0x96, 0x3a],
    [0x73, 0xae, 0x46],
];

/// 64 px (2 units). Clumpy grass with light blades; optionally sprinkled with flowers.
pub fn grass(seed: u32, flowers: bool) -> Image {
    let size = 64;
    let mut canvas = Canvas::new(size, |x, y| {
        let n = value_noise(x, y, size, 4, seed) * 0.7
            + rand01(x as i32, y as i32, seed ^ 0x51) * 0.3;
        pick(&GRASS[..4], n)
    });
    canvas.scatter(seed ^ 0xb1, 0.035, |c, x, y| {
        c.set(x, y, GRASS[4]);
        c.set(x, y + 1, GRASS[3]);
    });
    if flowers {
        const PETALS: [Rgb; 3] = [[0xf2, 0xd8, 0x5c], [0xf4, 0xf1, 0xe6], [0xe8, 0x8f, 0xb4]];
        canvas.scatter(seed ^ 0xf1, 0.004, |c, x, y| {
            let petal = PETALS[(rand01(y, x, seed ^ 0x77) * 3.0) as usize];
            for (dx, dy) in [(-1, 0), (1, 0), (0, -1), (0, 1)] {
                c.set(x + dx, y + dy, petal);
            }
            c.set(x, y, [0xf0, 0xa0, 0x30]);
        });
    }
    canvas.into_image()
}

/// 64 px (2 units). Packed earth with small pebbles.
pub fn dirt(seed: u32) -> Image {
    const DIRT: [Rgb; 4] = [
        [0x5e, 0x44, 0x2c],
        [0x70, 0x53, 0x36],
        [0x83, 0x63, 0x41],
        [0x96, 0x76, 0x4f],
    ];
    let size = 64;
    let mut canvas = Canvas::new(size, |x, y| {
        let n = value_noise(x, y, size, 4, seed) * 0.6
            + rand01(x as i32, y as i32, seed ^ 0x33) * 0.4;
        pick(&DIRT, n)
    });
    canvas.scatter(seed ^ 0x9e, 0.012, |c, x, y| {
        c.set(x, y, [0xa8, 0x9f, 0x92]);
        c.set(x, y + 1, [0x4a, 0x38, 0x26]);
    });
    canvas.into_image()
}

pub struct StonePalette {
    pub shades: [Rgb; 3],
    pub mortar: Rgb,
}

pub const PLAZA_STONE: StonePalette = StonePalette {
    shades: [[0x8e, 0x8a, 0x80], [0x9c, 0x97, 0x8b], [0xa9, 0xa3, 0x95]],
    mortar: [0x5c, 0x58, 0x52],
};

pub const SLAB_STONE: StonePalette = StonePalette {
    shades: [[0x7c, 0x84, 0x8c], [0x88, 0x90, 0x98], [0x94, 0x9c, 0xa4]],
    mortar: [0x4a, 0x50, 0x58],
};

/// 64 px (2 units). Square bevelled floor tiles `tile` px wide.
pub fn stone_tiles(seed: u32, tile: u32, palette: &StonePalette) -> Image {
    let size = 64;
    Canvas::new(size, |x, y| {
        let (lx, ly) = (x % tile, y % tile);
        if lx == 0 || ly == 0 {
            return palette.mortar;
        }
        let base = pick(&palette.shades, rand01((x / tile) as i32, (y / tile) as i32, seed));
        let mut c = if lx == 1 || ly == 1 {
            shade(base, 1.12)
        } else if lx == tile - 1 || ly == tile - 1 {
            shade(base, 0.85)
        } else {
            base
        };
        if rand01(x as i32, y as i32, seed ^ 0x5a) > 0.9 {
            c = shade(c, 0.92);
        }
        c
    })
    .into_image()
}

pub struct BrickPalette {
    pub shades: [Rgb; 3],
    pub mortar: Rgb,
    pub moss: bool,
}

pub const CASTLE_BRICK: BrickPalette = BrickPalette {
    shades: [[0x9a, 0x8c, 0x76], [0xa8, 0x9a, 0x82], [0xb6, 0xa8, 0x8f]],
    mortar: [0x5e, 0x55, 0x4a],
    moss: false,
};

pub const MOSSY_BRICK: BrickPalette = BrickPalette {
    shades: [[0x76, 0x78, 0x70], [0x84, 0x86, 0x7d], [0x92, 0x94, 0x8a]],
    mortar: [0x4a, 0x4c, 0x46],
    moss: true,
};

/// 64 px (2 units). Running-bond 16×8 px bricks.
pub fn bricks(seed: u32, palette: &BrickPalette) -> Image {
    let size = 64;
    Canvas::new(size, |x, y| {
        let row = y / 8;
        let bx = (x + if row % 2 == 1 { 8 } else { 0 }) % size;
        let (lx, ly) = (bx % 16, y % 8);
        if lx == 0 || ly == 0 {
            return palette.mortar;
        }
        let base = pick(&palette.shades, rand01((bx / 16) as i32, row as i32, seed));
        let mut c = if ly == 1 {
            shade(base, 1.12)
        } else if ly == 7 || lx == 15 {
            shade(base, 0.82)
        } else {
            base
        };
        if rand01(x as i32, y as i32, seed ^ 0x3c) > 0.92 {
            c = shade(c, 0.9);
        }
        if palette.moss
            && value_noise(x, y, size, 4, seed ^ 0x99) > 0.6
            && rand01(x as i32, y as i32, seed ^ 0x5) > 0.35
        {
            c = mix(c, [0x4f, 0x74, 0x34], 0.6);
        }
        c
    })
    .into_image()
}

/// 32 px (1 unit). A framed plank crate face with a diagonal brace and corner nails.
pub fn crate_wood(seed: u32) -> Image {
    const WOOD: [Rgb; 4] = [
        [0x5a, 0x3b, 0x22],
        [0x74, 0x4f, 0x2d],
        [0x8c, 0x63, 0x3a],
        [0xa6, 0x7a, 0x4a],
    ];
    let size = 32;
    let grain = |x: u32, y: u32| {
        rand01(0, y as i32, seed) * 0.6 + rand01(x as i32 / 4, y as i32, seed ^ 0x1) * 0.4
    };
    let mut canvas = Canvas::new(size, |x, y| {
        let edge = x == 0 || y == 0 || x == size - 1 || y == size - 1;
        let frame = x < 3 || y < 3 || x > size - 4 || y > size - 4;
        if edge {
            WOOD[0]
        } else if frame {
            pick(&WOOD[2..], grain(x, y))
        } else if (x as i32 - y as i32).abs() <= 1 {
            if x == y { WOOD[3] } else { WOOD[2] }
        } else if (y - 3) % 6 == 0 {
            WOOD[0]
        } else {
            pick(&WOOD[1..3], grain(x, y))
        }
    });
    for (x, y) in [(1, 1), (30, 1), (1, 30), (30, 30)] {
        canvas.set(x, y, [0xc8, 0xc0, 0xb0]);
    }
    canvas.into_image()
}
