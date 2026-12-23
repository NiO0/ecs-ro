//! Frame pacing: every frame on screen for the same length of time, at any frame-rate limit
//! (`frame_limit` and `vsync` in the F3 look settings; `--fps 45`, `--vsync on|off|auto`).
//!
//! Smooth motion needs two things to agree: when frames reach the screen, and how far the game
//! moves between them.
//!
//! - **When frames reach the screen.** With vsync the display only takes a new frame on a
//!   refresh (a vblank). A frame rate that divides the refresh rate (30 or 60 on 60 Hz, 72 on
//!   144 Hz) can be perfectly even; any other rate alternates frames between one and two
//!   refreshes, which judders. So [`plan`] keeps vsync for rates that divide the refresh rate and
//!   turns it off for the rest (even timing; the picture can tear unless the display has
//!   FreeSync/G-Sync). A limiter in the render world holds each frame back until it's due, then
//!   presents it: it runs after the frame's GPU work is submitted (so the GPU finishes while it
//!   waits) and right before the present call, so frames reach the screen at exact times. OS
//!   sleeps overshoot by up to a millisecond, so it spins for the last stretch. With vsync it
//!   presents just after a vblank, read from Windows' compositor clock, so every frame catches
//!   the same refresh.
//! - **How far the game moves.** Bevy measures each frame's time when the CPU starts it, which
//!   wobbles by a millisecond or more even when the screen shows frames perfectly evenly, and
//!   motion that follows the wobble stutters. Each frame's time is snapped to what the display
//!   really does (a whole number of refreshes, or exactly 1/limit) and the leftover carried to
//!   the next frame (paid back a little each frame, so a refresh rate that's slightly off can't
//!   build up), and game time never drifts from real time. A real hitch isn't hidden: a time far
//!   from any whole number of refreshes is used as measured.
//!
//! The simulation steps at a fixed [`SIM_HZ`] and draws units between steps
//! (`movement::interpolate_transforms`), so movement is smooth at every rate.
//!
//! [`FrameStats`] keeps the last few seconds of frame times for the F3 graph and the capture log.

use std::{
    collections::VecDeque,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU32, AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};

use bevy::{
    prelude::*,
    render::{
        RenderApp,
        renderer::{RenderGraph, RenderGraphSystems},
    },
    time::{TimeSystems, TimeUpdateStrategy},
    window::{Monitor, PresentMode, PrimaryMonitor, PrimaryWindow},
};

use crate::look::{LookSettings, Vsync};

/// Simulation steps per second (`FixedUpdate`). It divides 30, 60 and 120 FPS evenly; at other
/// rates the drawing interpolates between steps.
pub const SIM_HZ: f64 = 60.0;

/// Frame-rate limits offered in F3 (0 = the display's refresh rate).
pub const LIMITS: [u32; 8] = [0, 30, 45, 60, 72, 90, 120, 144];

/// Frames kept in [`FrameStats`].
const KEEP: usize = 600;

/// The limiter wakes this long after a vblank (vsync with a limit), early in the refresh, so the
/// frame has almost a whole refresh to be drawn before the next one.
const AFTER_VBLANK: Duration = Duration::from_micros(500);

/// The OS sleep can overshoot by about this much; the limiter spins for the last stretch.
const SPIN: Duration = Duration::from_micros(1500);

pub struct PacingPlugin;

impl Plugin for PacingPlugin {
    fn build(&self, app: &mut App) {
        let limiter = Limiter::default();
        app.insert_resource(Time::<Fixed>::from_hz(SIM_HZ))
            .insert_resource(limiter.clone())
            .init_resource::<Pacing>()
            .init_resource::<FrameStats>()
            .add_systems(PreStartup, apply_pacing_flags)
            .add_systems(First, snap_frame_time.before(TimeSystems))
            .add_systems(Update, update_plan);
        if let Some(render_app) = app.get_sub_app_mut(RenderApp) {
            // The render graph's last step: after the frame's GPU work is submitted, just before
            // `render_system` presents it.
            render_app
                .insert_resource(limiter)
                .add_systems(RenderGraph, limit_frame_rate.in_set(RenderGraphSystems::Finish));
        }
    }
}

// ---------------------------------------------------------------- the plan

/// How frames are paced for a limit, a vsync choice and the display's refresh rate.
#[derive(Clone, Debug, PartialEq)]
pub struct Plan {
    /// Frames wait for the display's refresh (no tearing).
    pub vsync: bool,
    /// The limiter's time between frames (`None`: vsync, or nothing, sets the pace).
    pub interval: Option<Duration>,
    /// With vsync and a limit that divides the refresh rate: how many refreshes each frame is
    /// shown for; the limiter starts each frame just after a vblank (0 = not aligned).
    pub aligned_refreshes: u32,
    /// Each frame's game time is snapped to whole multiples of this (`None` = as measured).
    pub snap: Option<Duration>,
    /// The frame rate this gives (0 = uncapped).
    pub fps: f64,
    /// Whether every frame is shown for the same time.
    pub even: bool,
    /// What it does and why, for the F3 panel.
    pub note: String,
}

impl Default for Plan {
    fn default() -> Self {
        plan(0, Vsync::Auto, 60.0)
    }
}

impl Plan {
    /// The time one frame should take, if there's a target.
    pub fn frame_time(&self) -> Option<Duration> {
        (self.fps > 0.0).then(|| Duration::from_secs_f64(1.0 / self.fps))
    }
}

/// Picks the pacing for a frame-rate `limit` (0 = the display's rate) on a `refresh_hz` display.
pub fn plan(limit: u32, vsync: Vsync, refresh_hz: f64) -> Plan {
    let refresh = Duration::from_secs_f64(1.0 / refresh_hz);
    let wanted = f64::from(limit);
    // A limit at (or above) the refresh rate: one frame per refresh is the most a screen shows.
    let at_refresh = limit == 0 || wanted >= refresh_hz - 0.5;
    let refreshes = if at_refresh {
        1
    } else {
        (refresh_hz / wanted).round().max(1.0) as u32
    };
    let divides = at_refresh || (refresh_hz / f64::from(refreshes) - wanted).abs() < 0.5;
    let vsync = match vsync {
        Vsync::On => true,
        Vsync::Off => false,
        Vsync::Auto => divides,
    };

    if vsync && at_refresh {
        let note = if wanted > refresh_hz + 0.5 {
            format!("Vsync holds it to the display's {refresh_hz:.0} Hz. Vsync off allows {limit}, with tearing.")
        } else {
            "Vsync: a new frame every refresh.".into()
        };
        return Plan {
            vsync,
            interval: None,
            aligned_refreshes: 0,
            snap: Some(refresh),
            fps: refresh_hz,
            even: true,
            note,
        };
    }
    if vsync && divides {
        return Plan {
            vsync,
            interval: Some(refresh * refreshes),
            aligned_refreshes: refreshes,
            snap: Some(refresh),
            fps: refresh_hz / f64::from(refreshes),
            even: true,
            note: format!("Vsync: every frame shown for exactly {refreshes} refreshes."),
        };
    }
    if vsync {
        let per_frame = refresh_hz / wanted;
        return Plan {
            vsync,
            interval: Some(Duration::from_secs_f64(1.0 / wanted)),
            aligned_refreshes: 0,
            snap: Some(refresh),
            fps: wanted,
            even: false,
            note: format!(
                "{limit} FPS doesn't divide {refresh_hz:.0} Hz: with vsync, frames alternate between {} and {} \
                 refreshes (judder). Vsync Auto or Off keeps them even.",
                per_frame.floor(),
                per_frame.ceil()
            ),
        };
    }
    if limit == 0 {
        return Plan {
            vsync,
            interval: None,
            aligned_refreshes: 0,
            snap: None,
            fps: 0.0,
            even: false,
            note: "Uncapped without vsync: frame times follow the load. Set a limit for even pacing.".into(),
        };
    }
    let interval = Duration::from_secs_f64(1.0 / wanted);
    Plan {
        vsync,
        interval: Some(interval),
        aligned_refreshes: 0,
        snap: Some(interval),
        fps: wanted,
        even: true,
        note: format!(
            "Vsync off, a frame every {:.2} ms: even timing. Without FreeSync/G-Sync the picture can tear.",
            interval.as_secs_f64() * 1000.0
        ),
    }
}

/// The pacing in effect and the display it was planned for (F3 shows it).
#[derive(Resource, Default)]
pub struct Pacing {
    pub plan: Plan,
    pub refresh_hz: f64,
    /// Where the refresh rate came from.
    pub refresh_source: &'static str,
}

/// Re-plans when the settings change, and looks at the display again every 2 s (another
/// monitor, a laptop changing its refresh rate on battery). Windows measures the refresh rate,
/// so it wobbles by a few hundredths of a hertz: only a change of more than half a hertz counts.
fn update_plan(
    look: Res<LookSettings>,
    mut pacing: ResMut<Pacing>,
    limiter: Res<Limiter>,
    mut window: Single<&mut Window, With<PrimaryWindow>>,
    monitors: Query<&Monitor, With<PrimaryMonitor>>,
    mut next_check: Local<Option<Instant>>,
) {
    let now = Instant::now();
    if !look.is_changed() && next_check.is_some_and(|at| now < at) {
        return;
    }
    *next_check = Some(now + Duration::from_secs(2));

    let (mut refresh_hz, source) = match vblank::read() {
        Some(vblank) => (vblank.hz, "Windows compositor"),
        None => match monitors.iter().find_map(|m| m.refresh_rate_millihertz) {
            Some(millihertz) => (f64::from(millihertz) / 1000.0, "monitor"),
            None => (60.0, "assumed"),
        },
    };
    if (refresh_hz - pacing.refresh_hz).abs() <= 0.5 {
        refresh_hz = pacing.refresh_hz;
    }
    let plan = plan(look.frame_limit, look.vsync, refresh_hz);
    let present_mode = if plan.vsync {
        PresentMode::AutoVsync
    } else {
        PresentMode::AutoNoVsync
    };
    if window.present_mode != present_mode {
        window.present_mode = present_mode;
    }
    if plan != pacing.plan || refresh_hz != pacing.refresh_hz {
        limiter.set(&plan);
        info!("Frame pacing on a {refresh_hz:.2} Hz display ({source}): {}", plan.note);
        *pacing = Pacing {
            plan,
            refresh_hz,
            refresh_source: source,
        };
    }
}

/// `--fps 45` sets the frame limit and `--vsync on|off|auto` the vsync choice.
fn apply_pacing_flags(mut look: ResMut<LookSettings>) {
    let arg = |flag: &str| {
        let mut args = std::env::args().skip_while(|a| a != flag);
        args.next()?;
        args.next()
    };
    if let Some(fps) = arg("--fps") {
        match fps.parse() {
            Ok(fps) => look.frame_limit = fps,
            Err(_) => warn!("Ignoring --fps {fps:?}: expected a number"),
        }
    }
    match arg("--vsync").as_deref() {
        Some("on") => look.vsync = Vsync::On,
        Some("off") => look.vsync = Vsync::Off,
        Some("auto") => look.vsync = Vsync::Auto,
        Some(other) => warn!("Ignoring --vsync {other:?}: expected on, off or auto"),
        None => {}
    }
}

// ---------------------------------------------------------------- even game time

/// The previous frame's start and the time carried over from snapping.
#[derive(Default)]
struct FrameClock {
    last: Option<Instant>,
    carry: f64,
}

/// Measures the time since the last frame, snaps it to the display's rhythm and hands it to
/// Bevy's clock (before `TimeSystems` updates `Time` for the frame).
fn snap_frame_time(
    mut clock: Local<FrameClock>,
    pacing: Res<Pacing>,
    limiter: Res<Limiter>,
    mut strategy: ResMut<TimeUpdateStrategy>,
    mut stats: ResMut<FrameStats>,
) {
    if let Ok(mut presented) = limiter.0.presented.lock() {
        for ms in presented.drain(..) {
            stats.presented(ms);
        }
    }
    let now = Instant::now();
    let Some(last) = clock.last.replace(now) else {
        *strategy = TimeUpdateStrategy::ManualDuration(Duration::ZERO);
        return;
    };
    let measured = (now - last).as_secs_f64();
    let shown = match pacing.plan.snap {
        Some(unit) => snap(measured, unit.as_secs_f64(), &mut clock.carry),
        None => measured,
    };
    *strategy = TimeUpdateStrategy::ManualDuration(Duration::from_secs_f64(shown));
    stats.record(shown, pacing.plan.frame_time());
}

/// Snaps a measured frame time to a whole number of `unit`s (refreshes, or the limiter's
/// interval) when it's within a quarter unit of one, carrying the difference into the next frame
/// so the total stays true. A tenth of what's carried is paid back each frame: if `unit` is a
/// little off (the display runs at 59.94 Hz, not 60) the frames absorb it a hair at a time
/// instead of the difference piling up into a hitch. Anything further off is a real hitch, used
/// as measured.
pub fn snap(measured: f64, unit: f64, carry: &mut f64) -> f64 {
    let wanted = measured + *carry;
    let snapped = (wanted / unit).round().max(1.0) * unit;
    let rest = wanted - snapped;
    if rest.abs() <= unit * 0.25 {
        let paid = rest * 0.1;
        *carry = rest - paid;
        snapped + paid
    } else {
        *carry = 0.0;
        measured
    }
}

/// The last [`KEEP`] frames, in milliseconds: the time between present calls (when frames were
/// handed to the screen) and the time the game moved on each frame.
#[derive(Resource, Default)]
pub struct FrameStats {
    pub measured: VecDeque<f32>,
    pub shown: VecDeque<f32>,
    /// Frames that took exactly the planned time.
    on_time: VecDeque<bool>,
    /// The planned frame time (0 = no target).
    pub target_ms: f32,
}

impl FrameStats {
    fn record(&mut self, shown: f64, target: Option<Duration>) {
        if self.shown.len() == KEEP {
            self.shown.pop_front();
            self.on_time.pop_front();
        }
        let target = target.map_or(0.0, |t| t.as_secs_f64());
        self.shown.push_back((shown * 1000.0) as f32);
        self.on_time.push_back(target > 0.0 && (shown - target).abs() < 0.0005);
        self.target_ms = (target * 1000.0) as f32;
    }

    fn presented(&mut self, ms: f32) {
        if self.measured.len() == KEEP {
            self.measured.pop_front();
        }
        self.measured.push_back(ms);
    }

    pub fn average(&self) -> f32 {
        self.measured.iter().sum::<f32>() / self.measured.len().max(1) as f32
    }

    /// The measured frame time that only the slowest `share` of frames exceed.
    pub fn slowest(&self, share: f32) -> f32 {
        let mut sorted: Vec<f32> = self.measured.iter().copied().collect();
        sorted.sort_by(f32::total_cmp);
        let index = ((sorted.len() as f32 - 1.0) * (1.0 - share)).round().max(0.0) as usize;
        sorted.get(index).copied().unwrap_or(0.0)
    }

    pub fn worst(&self) -> f32 {
        self.measured.iter().copied().fold(0.0, f32::max)
    }

    /// Share of frames that took exactly the planned time.
    pub fn on_time(&self) -> f32 {
        self.on_time.iter().filter(|&&on| on).count() as f32 / self.on_time.len().max(1) as f32
    }

    /// Frames that took at least half a frame longer than planned (each one shows as a hitch).
    pub fn late(&self) -> usize {
        if self.target_ms <= 0.0 {
            return 0;
        }
        self.shown.iter().filter(|&&ms| ms > self.target_ms * 1.5).count()
    }

    pub fn summary(&self) -> String {
        let on_time = if self.target_ms > 0.0 {
            format!(", {:.1}% on time, {} late", self.on_time() * 100.0, self.late())
        } else {
            String::new()
        };
        format!(
            "{} frames: average {:.2} ms, slowest 1% {:.2} ms, worst {:.2} ms{on_time}",
            self.measured.len(),
            self.average(),
            self.slowest(0.01),
            self.worst()
        )
    }
}

// ---------------------------------------------------------------- the limiter (render world)

/// What the render world's limiter does, set from the main world whenever the plan changes.
#[derive(Resource, Clone, Default)]
struct Limiter(Arc<LimiterState>);

#[derive(Default)]
struct LimiterState {
    /// Time between frames in nanoseconds (0 = no limit).
    interval_ns: AtomicU64,
    /// With vsync: present each frame just after a vblank (see [`Plan::aligned_refreshes`]).
    aligned_refreshes: AtomicU32,
    /// Milliseconds between present calls since the main world last collected them.
    presented: Mutex<Vec<f32>>,
}

impl Limiter {
    fn set(&self, plan: &Plan) {
        let interval = plan.interval.map_or(0, |d| d.as_nanos() as u64);
        self.0.interval_ns.store(interval, Ordering::Relaxed);
        self.0
            .aligned_refreshes
            .store(plan.aligned_refreshes, Ordering::Relaxed);
    }
}

/// Runs just before the frame is presented: waits until it's due, and notes when it went out.
fn limit_frame_rate(limiter: Res<Limiter>, mut due: Local<Option<Instant>>, mut last_present: Local<Option<Instant>>) {
    let interval = Duration::from_nanos(limiter.0.interval_ns.load(Ordering::Relaxed));
    *due = (!interval.is_zero()).then(|| wait_for_slot(&limiter, interval, *due));
    let now = Instant::now();
    if let Some(last) = last_present.replace(now)
        && let Ok(mut presented) = limiter.0.presented.lock()
        && presented.len() < KEEP
    {
        presented.push((now - last).as_secs_f32() * 1000.0);
    }
}

/// Sleeps until the frame after the one due at `due` is due, and returns when that is.
fn wait_for_slot(limiter: &Limiter, interval: Duration, due: Option<Instant>) -> Instant {
    let now = Instant::now();
    let mut next = due.map_or(now, |due| due + interval);
    // Behind by more than a frame (a hitch, a level load): start a fresh schedule instead of
    // rushing frames out to catch up.
    if next + interval < now {
        next = now;
    }
    if limiter.0.aligned_refreshes.load(Ordering::Relaxed) > 0
        && let Some(vblank) = vblank::read()
    {
        next = vblank.nearest(next) + AFTER_VBLANK;
    }
    sleep_until(next);
    next
}

/// Sleeps until `deadline`: an OS sleep for all but the last stretch, then a spin.
fn sleep_until(deadline: Instant) {
    loop {
        let Some(left) = deadline.checked_duration_since(Instant::now()) else {
            return;
        };
        if left > SPIN {
            std::thread::sleep(left - SPIN);
        } else if left.is_zero() {
            return;
        } else {
            std::hint::spin_loop();
        }
    }
}

// ---------------------------------------------------------------- the display's refresh clock

/// When the display refreshes: one recent vblank and the time between them.
#[derive(Clone, Copy, Debug)]
pub struct VBlank {
    pub last: Instant,
    pub period: Duration,
    pub hz: f64,
}

impl VBlank {
    /// The vblank nearest to `at`.
    pub fn nearest(&self, at: Instant) -> Instant {
        let period = self.period.as_secs_f64();
        let offset = match at.checked_duration_since(self.last) {
            Some(after) => after.as_secs_f64(),
            None => -(self.last - at).as_secs_f64(),
        };
        let refreshes = (offset / period).round();
        if refreshes >= 0.0 {
            self.last + Duration::from_secs_f64(refreshes * period)
        } else {
            self.last - Duration::from_secs_f64(-refreshes * period)
        }
    }
}

/// Windows' compositor (DWM) reports the display's exact refresh period and its latest vblank.
/// Declared by hand rather than through a crate: three functions, linked straight from the DLLs.
#[cfg(windows)]
mod vblank {
    use std::{
        ffi::c_void,
        time::{Duration, Instant},
    };

    use super::VBlank;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Ratio {
        numerator: u32,
        denominator: u32,
    }

    /// `DWM_TIMING_INFO` (dwmapi.h, byte-packed): the fields used here, then the rest unread.
    #[repr(C, packed(1))]
    #[derive(Clone, Copy)]
    struct TimingInfo {
        size: u32,
        rate_refresh: Ratio,
        qpc_refresh_period: u64,
        rate_compose: Ratio,
        qpc_vblank: u64,
        rest: [u8; 256],
    }

    const _: () = assert!(size_of::<TimingInfo>() == 292);

    #[link(name = "dwmapi", kind = "raw-dylib")]
    unsafe extern "system" {
        fn DwmGetCompositionTimingInfo(hwnd: *mut c_void, info: *mut TimingInfo) -> i32;
    }

    #[link(name = "kernel32", kind = "raw-dylib")]
    unsafe extern "system" {
        fn QueryPerformanceCounter(count: *mut i64) -> i32;
        fn QueryPerformanceFrequency(frequency: *mut i64) -> i32;
    }

    pub fn read() -> Option<VBlank> {
        let mut info = TimingInfo {
            size: size_of::<TimingInfo>() as u32,
            rate_refresh: Ratio {
                numerator: 0,
                denominator: 0,
            },
            qpc_refresh_period: 0,
            rate_compose: Ratio {
                numerator: 0,
                denominator: 0,
            },
            qpc_vblank: 0,
            rest: [0; 256],
        };
        let (mut counter, mut frequency) = (0i64, 0i64);
        // SAFETY: both calls only write into the structs passed, which live on this stack frame
        // and have the sizes the functions expect; a null window asks about the whole display.
        let ok = unsafe {
            DwmGetCompositionTimingInfo(std::ptr::null_mut(), &mut info) >= 0
                && QueryPerformanceCounter(&mut counter) != 0
                && QueryPerformanceFrequency(&mut frequency) != 0
        };
        let now = Instant::now();
        let (period_ticks, vblank_ticks, rate) = (info.qpc_refresh_period, info.qpc_vblank, info.rate_refresh);
        if !ok || period_ticks == 0 || frequency <= 0 {
            return None;
        }
        let ticks = frequency as f64;
        let period = Duration::from_secs_f64(period_ticks as f64 / ticks);
        // The vblank is in performance-counter ticks; place it relative to `now`.
        let since = (counter - vblank_ticks as i64) as f64 / ticks;
        let last = if since >= 0.0 {
            now.checked_sub(Duration::from_secs_f64(since))?
        } else {
            now + Duration::from_secs_f64(-since)
        };
        let hz = if rate.denominator > 0 && rate.numerator > 0 {
            f64::from(rate.numerator) / f64::from(rate.denominator)
        } else {
            1.0 / period.as_secs_f64()
        };
        Some(VBlank { last, period, hz })
    }
}

#[cfg(not(windows))]
mod vblank {
    /// No compositor clock: the limiter keeps its own schedule and the monitor's refresh rate is
    /// used for planning.
    pub fn read() -> Option<super::VBlank> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn divisors_of_the_refresh_rate_keep_vsync_and_align_to_refreshes() {
        let p = plan(30, Vsync::Auto, 60.0);
        assert!(p.vsync && p.even);
        assert_eq!(p.aligned_refreshes, 2);
        assert!((p.fps - 30.0).abs() < 1e-9);
        // 72 on a 144 Hz screen: every second refresh.
        assert_eq!(plan(72, Vsync::Auto, 144.0).aligned_refreshes, 2);
        // The display's own rate (or no limit): vsync alone, no limiter.
        for limit in [0, 60] {
            let p = plan(limit, Vsync::Auto, 60.0);
            assert!(p.vsync && p.even && p.interval.is_none());
        }
        // A 59.94 Hz screen still counts 30 as half its rate.
        assert_eq!(plan(30, Vsync::Auto, 59.94).aligned_refreshes, 2);
    }

    #[test]
    fn other_rates_turn_vsync_off_for_even_timing() {
        for (limit, hz) in [(45, 60.0), (72, 120.0), (90, 144.0)] {
            let p = plan(limit, Vsync::Auto, hz);
            assert!(!p.vsync && p.even, "{limit} on {hz} Hz");
            assert_eq!(p.interval, Some(Duration::from_secs_f64(1.0 / f64::from(limit))));
            assert_eq!(p.snap, p.interval);
        }
        // Forcing vsync on there can't be even.
        assert!(!plan(45, Vsync::On, 60.0).even);
        // Above the refresh rate, vsync caps it at the refresh rate.
        let p = plan(120, Vsync::Auto, 60.0);
        assert!(p.vsync && (p.fps - 60.0).abs() < 1e-9);
        // No limit and no vsync: nothing to pace by.
        assert!(!plan(0, Vsync::Off, 60.0).even);
    }

    #[test]
    fn snapping_follows_the_display_without_drifting() {
        let unit = 1.0 / 60.0;
        let mut carry = 0.0;
        // CPU-side jitter around one refresh: every frame counts as one refresh (give or take the
        // tenth of the carry paid back, a fraction of a millisecond).
        let measured = [0.0160, 0.0173, 0.0162, 0.0171, 0.0167, 0.0158];
        let shown: Vec<f64> = measured.iter().map(|&m| snap(m, unit, &mut carry)).collect();
        assert!(shown.iter().all(|&s| (s - unit).abs() < 0.0002), "{shown:?}");
        // Nothing is lost: what's shown plus what's carried adds up to what was measured.
        let total: f64 = measured.iter().sum();
        assert!((shown.iter().sum::<f64>() + carry - total).abs() < 1e-9);
        // A frame held for two refreshes is two refreshes, not hidden.
        assert!((snap(0.0335, unit, &mut carry) - 2.0 * unit).abs() < 0.0002);
        // A display slightly slower than planned (59.94 Hz frames snapped to 60 Hz): the
        // difference is absorbed every frame and never builds up into a fallback.
        let mut carry = 0.0;
        for _ in 0..10_000 {
            let shown = snap(1.0 / 59.94, unit, &mut carry);
            assert!((shown - unit).abs() < 0.0002);
        }
        assert!(carry.abs() < 0.001);
        // Halfway between refreshes isn't a whole number of them: used as measured.
        let mut carry = 0.0;
        assert_eq!(snap(0.025, unit, &mut carry), 0.025);
        assert_eq!(carry, 0.0);
    }

    #[test]
    fn the_nearest_vblank_is_on_the_grid() {
        let start = Instant::now();
        let vblank = VBlank {
            last: start + Duration::from_millis(100),
            period: Duration::from_micros(16_667),
            hz: 60.0,
        };
        let near = vblank.nearest(start + Duration::from_millis(100 + 34));
        assert!(((near - vblank.last).as_secs_f64() - 0.033_334).abs() < 1e-6);
        let before = vblank.nearest(start + Duration::from_millis(100 - 15));
        assert!(((vblank.last - before).as_secs_f64() - 0.016_667).abs() < 1e-6);
    }
}
