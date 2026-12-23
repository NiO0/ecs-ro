//! Monsters (PLAN.md M4): `.mob.ron` definitions, spawners that keep their area populated,
//! and the AI brain in [`ai`]. A definition also says what a monster is weak to and how it
//! fights: its element, how fragile its back is, whether it sees through Hiding, runs with a
//! pack, hits and runs, flees when hurt, how fast it turns, and its telegraphed special attack
//! (see [`Special`]).

pub mod ai;
pub mod tells;

use bevy::{
    asset::{AssetLoader, LoadContext, io::Reader},
    ecs::error::BevyError,
    prelude::*,
};
use serde::Deserialize;
use std::path::Path;

use crate::combat::element::Element;
use crate::combat::tactics::DEFAULT_BACK;
use crate::combat::{AttackCooldown, Combatant, DisplayName, Health, HitBy, Size, Stats};
use crate::level::{
    LevelScoped, cell_center,
    walk_grid::{MonsterGrid, WalkGrid},
};
use crate::loot::{DropEntry, item_path};
use crate::movement::{Dir8, Facing, MoveIntent, Mover, SimPosition, StaysOutdoors};
use crate::net::has_authority;
use crate::rng::GameRng;
use crate::sprite3d::{BlobShadowAssets, BodySheet, LayerRole, SpriteAnimation, SpriteLayer, SpriteSheet, blob_shadow};
use ai::Brain;

pub struct MobsPlugin;

impl Plugin for MobsPlugin {
    fn build(&self, app: &mut App) {
        app.init_asset::<MobDef>()
            .init_asset_loader::<MobDefLoader>()
            // In co-op the host's spawners fill the world; a guest only shows the host's monsters.
            .add_systems(Update, (run_spawners.run_if(has_authority), finish_dying))
            .add_plugins((ai::AiPlugin, tells::TellsPlugin));
    }
}

/// A monster type, loaded from `assets/mobs/<name>.mob.ron`.
#[derive(Asset, TypePath, Debug)]
pub struct MobDef {
    pub name: String,
    pub sprite: Handle<SpriteSheet>,
    pub level: u32,
    pub hp: i32,
    /// Damage range of a normal attack.
    pub atk: (i32, i32),
    /// Percentage damage reduction.
    pub def: i32,
    pub stats: Stats,
    /// Seconds between attacks.
    pub attack_delay: f32,
    /// Cells per second.
    pub speed: f32,
    /// Collision radius in cells.
    pub radius: f32,
    pub aggro: Aggro,
    /// How far (cells) an aggressive mob notices the player.
    pub view_range: f32,
    pub shadow_radius: f32,
    pub drops: Vec<DropEntry>,
    /// EXP shared by whoever kills it (see `progression`).
    pub base_exp: u64,
    pub job_exp: u64,
    /// Small, medium or large: weapons hit some sizes harder (see `combat::formulas::WeaponKind`).
    pub size: Size,
    /// Its element: attacks of some elements hurt it more, some less (see `combat::element`).
    pub element: Element,
    /// Damage multiplier for blows from behind (see `combat::tactics`).
    pub back: f32,
    /// Sees through the Hiding skill (RO's insects and demons do).
    pub detects_hidden: bool,
    /// Joins a fight its own kind starts nearby.
    pub pack: bool,
    /// After attacking, sometimes hops back and circles before coming in again.
    pub skirmish: bool,
    /// Runs off for a moment when its HP falls below this share.
    pub flee_below: Option<f32>,
    /// Seconds to turn 45°: it only attacks what it faces, so a quick foe can get round it.
    pub turn_secs: f32,
    pub special: Option<Special>,
}

/// A telegraphed special attack: the monster stops and winds up (a warning on the ground shows
/// where it will strike), then strikes there, then is left **exposed** for a moment, taking more
/// damage and every blow critically. Getting out of the way, then punishing it, is the point.
#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Special {
    pub kind: SpecialKind,
    /// The distances (cells) it uses it from.
    pub range: (f32, f32),
    /// Seconds of warning.
    #[serde(default = "default_windup")]
    pub windup: f32,
    /// Seconds before it can use it again.
    pub cooldown: f32,
    /// Damage as a multiple of its normal attack.
    pub power: f32,
    /// Seconds it stays exposed afterwards, and its damage multiplier meanwhile.
    pub exposed: f32,
    pub exposed_bonus: f32,
}

#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum SpecialKind {
    /// A straight dash at where the target stood, striking whoever is in the way.
    Lunge,
    /// A hop onto where the target stood, striking around where it lands.
    Leap,
}

impl SpecialKind {
    pub fn name(self) -> &'static str {
        match self {
            SpecialKind::Lunge => "Lunge",
            SpecialKind::Leap => "Leap",
        }
    }
}

fn default_windup() -> f32 {
    0.7
}

#[derive(Deserialize, Reflect, Clone, Copy, Debug, PartialEq, Eq)]
pub enum Aggro {
    /// Only fights back when attacked (RO's default).
    Passive,
    /// Chases the player on sight.
    Aggressive,
}

/// A live monster.
#[derive(Component, Debug)]
pub struct Mob {
    pub def: Handle<MobDef>,
    pub spawner: Option<Entity>,
}

/// A monster playing its death animation; it is despawned when the animation ends.
#[derive(Component, Debug)]
pub struct Dying {
    /// Despawn anyway after this long, in case the sprite has no "dead" animation.
    timeout: f32,
}

/// Starts a monster's death: it stops acting, plays "dead", then disappears.
pub fn kill(commands: &mut Commands, entity: Entity, anim: &mut SpriteAnimation) {
    anim.play("dead");
    commands
        .entity(entity)
        .insert((Dying { timeout: 3.0 }, MoveIntent::default()));
}

fn finish_dying(mut commands: Commands, time: Res<Time>, mut dying: Query<(Entity, &mut Dying, &SpriteAnimation)>) {
    for (entity, mut dying, anim) in &mut dying {
        dying.timeout -= time.delta_secs();
        if anim.finished || dying.timeout <= 0.0 {
            commands.entity(entity).despawn();
        }
    }
}

/// Keeps `count` monsters alive around `center`, replacing each one `respawn_secs` after it is gone.
#[derive(Component, Debug)]
pub struct Spawner {
    pub mob: Handle<MobDef>,
    pub count: usize,
    pub center: IVec2,
    pub radius: i32,
    pub respawn_secs: f32,
    /// Countdown for each monster waiting to (re)spawn.
    pending: Vec<f32>,
    started: bool,
}

impl Spawner {
    pub fn new(mob: Handle<MobDef>, count: usize, center: IVec2, radius: i32, respawn_secs: f32) -> Self {
        Self {
            mob,
            count,
            center,
            radius,
            respawn_secs,
            pending: Vec::new(),
            started: false,
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn run_spawners(
    mut commands: Commands,
    time: Res<Time>,
    grid: MonsterGrid,
    defs: Res<Assets<MobDef>>,
    mut rng: ResMut<GameRng>,
    mut meshes: ResMut<Assets<Mesh>>,
    shadow: Res<BlobShadowAssets>,
    mut spawners: Query<(Entity, &mut Spawner)>,
    mobs: Query<&Mob>,
) {
    let Some(grid) = grid.get() else {
        return;
    };
    for (spawner_entity, mut spawner) in &mut spawners {
        let Some(def) = defs.get(&spawner.mob) else {
            continue;
        };
        let alive = mobs.iter().filter(|m| m.spawner == Some(spawner_entity)).count();
        let missing = spawner.count.saturating_sub(alive + spawner.pending.len());
        // The first batch appears at once; later losses wait for the respawn delay.
        let delay = if spawner.started { spawner.respawn_secs } else { 0.0 };
        spawner.pending.extend(std::iter::repeat_n(delay, missing));
        spawner.started = true;

        let dt = time.delta_secs();
        spawner.pending.iter_mut().for_each(|t| *t -= dt);
        let ready = spawner.pending.iter().filter(|t| **t <= 0.0).count();
        spawner.pending.retain(|t| *t > 0.0);
        for _ in 0..ready {
            let Some(cell) = random_walkable_cell(grid, &mut rng, spawner.center, spawner.radius) else {
                continue;
            };
            spawn_mob(
                &mut commands,
                &mut meshes,
                &shadow,
                &mut rng,
                spawner.mob.clone(),
                def,
                cell,
                Some((spawner_entity, spawner.center, spawner.radius)),
            );
        }
    }
}

/// A random walkable cell within `radius` of `center`, if one turns up in a few tries.
pub fn random_walkable_cell(grid: &WalkGrid, rng: &mut GameRng, center: IVec2, radius: i32) -> Option<IVec2> {
    (0..30)
        .map(|_| center + IVec2::new(rng.range_i32(-radius, radius), rng.range_i32(-radius, radius)))
        .find(|&cell| grid.is_walkable(cell))
}

/// Spawns a monster standing on `cell`. `home` is (spawner, centre, wander radius); without a
/// spawner the monster wanders around where it was spawned.
#[allow(clippy::too_many_arguments)]
pub fn spawn_mob(
    commands: &mut Commands,
    meshes: &mut Assets<Mesh>,
    shadow: &BlobShadowAssets,
    rng: &mut GameRng,
    handle: Handle<MobDef>,
    def: &MobDef,
    cell: IVec2,
    home: Option<(Entity, IVec2, i32)>,
) -> Entity {
    let pos = cell_center(cell);
    let (spawner, home_cell, wander_radius) = home.map_or((None, cell, 3), |(e, c, r)| (Some(e), c, r));
    let facing = Dir8::ALL[rng.range_i32(0, 7) as usize];
    commands
        .spawn((
            Name::new(format!("{} (Lv {})", def.name, def.level)),
            DisplayName(def.name.clone()),
            Mob { def: handle, spawner },
            LevelScoped,
            (Health::full(def.hp), HitBy::default()),
            Combatant::for_monster(&def.stats, def.atk, def.def, def.attack_delay, def.size),
            AttackCooldown::default(),
            BodySheet(def.sprite.clone()),
            Brain::new(home_cell, wander_radius, rng.range_f32(0.5, 3.0)),
            (
                Mover {
                    speed: def.speed,
                    radius: def.radius,
                },
                StaysOutdoors,
            ),
            Facing(facing),
            SimPosition::at(Vec2::new(pos.x, pos.z)),
            SpriteAnimation::new("idle"),
            Transform::from_translation(pos),
            Visibility::default(),
        ))
        .with_children(|mob| {
            mob.spawn((
                Name::new("Body"),
                SpriteLayer {
                    sheet: def.sprite.clone(),
                    role: LayerRole::Body,
                    row_offset: 0,
                }
                .bundle(meshes),
            ));
            mob.spawn(blob_shadow(shadow, def.shadow_radius));
        })
        .id()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MobDefFile {
    name: String,
    /// Asset path of the `.sprite.ron`, from the assets folder.
    sprite: String,
    level: u32,
    hp: i32,
    atk: (i32, i32),
    #[serde(default)]
    def: i32,
    stats: Stats,
    attack_delay: f32,
    speed: f32,
    #[serde(default = "default_radius")]
    radius: f32,
    aggro: Aggro,
    #[serde(default = "default_view_range")]
    view_range: f32,
    #[serde(default = "default_shadow_radius")]
    shadow_radius: f32,
    /// `(item: "<id>", chance: <out of 10000>)`; the item is `assets/items/<id>.item.ron`.
    #[serde(default)]
    drops: Vec<DropFile>,
    /// `(base, job)` EXP.
    #[serde(default)]
    exp: (u64, u64),
    #[serde(default)]
    size: Size,
    #[serde(default)]
    element: Element,
    #[serde(default = "default_back")]
    back: f32,
    #[serde(default)]
    detects_hidden: bool,
    #[serde(default)]
    pack: bool,
    #[serde(default)]
    skirmish: bool,
    #[serde(default)]
    flee_below: Option<f32>,
    #[serde(default = "default_turn_secs")]
    turn_secs: f32,
    #[serde(default)]
    special: Option<Special>,
}

fn default_back() -> f32 {
    DEFAULT_BACK
}

fn default_turn_secs() -> f32 {
    0.15
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DropFile {
    item: String,
    chance: u32,
}

fn default_radius() -> f32 {
    0.4
}

fn default_view_range() -> f32 {
    8.0
}

fn default_shadow_radius() -> f32 {
    0.45
}

#[derive(Default, TypePath)]
pub struct MobDefLoader;

impl AssetLoader for MobDefLoader {
    type Asset = MobDef;
    type Settings = ();
    type Error = BevyError;

    async fn load(
        &self,
        reader: &mut dyn Reader,
        _settings: &(),
        load_context: &mut LoadContext<'_>,
    ) -> Result<MobDef, BevyError> {
        let mut bytes = Vec::new();
        reader.read_to_end(&mut bytes).await?;
        let file: MobDefFile = ron::de::from_bytes(&bytes)?;
        Ok(MobDef {
            sprite: load_context.load(file.sprite),
            name: file.name,
            level: file.level,
            hp: file.hp,
            atk: file.atk,
            def: file.def,
            stats: file.stats,
            attack_delay: file.attack_delay,
            speed: file.speed,
            radius: file.radius,
            aggro: file.aggro,
            view_range: file.view_range,
            shadow_radius: file.shadow_radius,
            drops: file
                .drops
                .into_iter()
                .map(|d| DropEntry {
                    item: load_context.load(item_path(&d.item)),
                    chance: d.chance.min(10_000),
                })
                .collect(),
            base_exp: file.exp.0,
            job_exp: file.exp.1,
            size: file.size,
            element: file.element,
            back: file.back,
            detects_hidden: file.detects_hidden,
            pack: file.pack,
            skirmish: file.skirmish,
            flee_below: file.flee_below,
            turn_secs: file.turn_secs,
            special: file.special,
        })
    }

    fn extensions(&self) -> &[&str] {
        &["mob.ron"]
    }
}

/// Checks a `.mob.ron` and the sprite and items it refers to (see `crate::validate`).
pub fn validate(_path: &Path, text: &str, assets: &Path) -> Vec<String> {
    let file: MobDefFile = match ron::from_str(text) {
        Ok(file) => file,
        Err(e) => return vec![format!("does not parse: {e}")],
    };
    let mut problems = Vec::new();
    if !assets.join(&file.sprite).is_file() {
        problems.push(format!("sprite {:?} not found", file.sprite));
    }
    if file.hp <= 0 {
        problems.push(format!("hp {} must be positive", file.hp));
    }
    if file.atk.0 > file.atk.1 {
        problems.push(format!("atk range {:?} is backwards", file.atk));
    }
    if file.speed <= 0.0 || file.attack_delay <= 0.0 {
        problems.push("speed and attack_delay must be positive".into());
    }
    if file.back <= 0.0 {
        problems.push(format!("back {} must be positive", file.back));
    }
    if file.flee_below.is_some_and(|f| !(0.0..1.0).contains(&f)) {
        problems.push("flee_below must be a share of HP between 0 and 1".into());
    }
    if let Some(special) = file.special {
        if special.range.0 < 0.0 || special.range.0 > special.range.1 {
            problems.push(format!("special range {:?} must be (near, far)", special.range));
        }
        if special.windup <= 0.0 || special.cooldown <= 0.0 || special.exposed < 0.0 || special.power <= 0.0 {
            problems.push("special windup, cooldown and power must be positive".into());
        }
    }
    for drop in &file.drops {
        if !assets.join(item_path(&drop.item)).is_file() {
            problems.push(format!(
                "drop {:?} not found (assets/{})",
                drop.item,
                item_path(&drop.item)
            ));
        }
        if drop.chance > 10_000 {
            problems.push(format!(
                "drop {:?}: chance {} is over 10000 (100%)",
                drop.item, drop.chance
            ));
        }
    }
    problems
}
