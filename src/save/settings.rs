//! The settings file. It holds only what the player has changed, so that a better default in a
//! later version still reaches everyone who never touched that setting. A value given on the
//! command line (`--mute`, `--fps`) isn't a change by the player and doesn't go into the file.

use bevy::ecs::system::SystemParam;
use bevy::prelude::*;
use serde::{Deserialize, Serialize};

use super::store::{self, Problem};
use crate::audio::AudioSettings;
use crate::dualsense::ControllerSettings;
use crate::look::{AntiAliasing, LookSettings, Vsync};
use crate::net::CoopPanel;

/// As [`character::VERSION`](super::character::VERSION), for settings files.
pub const VERSION: u32 = 1;

/// Makes the part of the file for one settings resource, with the fields worth keeping.
macro_rules! kept_settings {
    ($name:ident of $settings:ty { $($field:ident: $kind:ty),* $(,)? }) => {
        #[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
        #[serde(default)]
        pub struct $name {
            $(#[serde(skip_serializing_if = "Option::is_none")] pub $field: Option<$kind>,)*
        }

        impl $name {
            fn apply(&self, settings: &mut $settings) {
                $(if let Some(value) = &self.$field {
                    settings.$field = value.clone();
                })*
            }

            /// What to keep now, if this is what was kept when the game started with `start`.
            fn updated(&self, start: &$settings, now: &$settings) -> Self {
                let usual = <$settings>::default();
                Self {
                    $($field: if now.$field == start.$field {
                        self.$field.clone()
                    } else {
                        (now.$field != usual.$field).then(|| now.$field.clone())
                    },)*
                }
            }
        }
    };
}

kept_settings!(Audio of AudioSettings { master: f32, music: f32, effects: f32 });
kept_settings!(Controller of ControllerSettings { haptics: f32, speaker: f32, lightbar: bool });
// Quality and frame pacing. The rest of the look is the game's art, tuned in the code.
kept_settings!(Graphics of LookSettings {
    anti_aliasing: AntiAliasing,
    shadow_map_size: usize,
    lamp_shadows: bool,
    sun_shadows: bool,
    shadow_cascades: usize,
    soft_shadows: bool,
    depth_prepass: bool,
    water_reflections: bool,
    frame_limit: u32,
    vsync: Vsync,
});
kept_settings!(Coop of CoopPanel { port: String, address: String });

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct SettingsFile {
    version: u32,
    audio: Audio,
    controller: Controller,
    graphics: Graphics,
    coop: Coop,
}

impl Default for SettingsFile {
    fn default() -> Self {
        Self {
            version: VERSION,
            audio: default(),
            controller: default(),
            graphics: default(),
            coop: default(),
        }
    }
}

pub fn parse(text: &str) -> Result<SettingsFile, Problem> {
    store::parse(text, VERSION)
}

/// The settings as they are at one moment.
#[derive(Clone, Default)]
pub struct Settings {
    pub audio: AudioSettings,
    pub controller: ControllerSettings,
    pub look: LookSettings,
    pub coop: CoopPanel,
}

/// The settings resources.
#[derive(SystemParam)]
pub struct Current<'w> {
    audio: Res<'w, AudioSettings>,
    controller: Res<'w, ControllerSettings>,
    look: Res<'w, LookSettings>,
    coop: Res<'w, CoopPanel>,
}

impl Current<'_> {
    pub fn get(&self) -> Settings {
        Settings {
            audio: *self.audio,
            controller: *self.controller,
            look: self.look.clone(),
            coop: self.coop.clone(),
        }
    }
}

impl SettingsFile {
    /// The settings to start with: the defaults with the player's changes.
    pub fn settings(&self) -> Settings {
        let mut settings = Settings::default();
        self.audio.apply(&mut settings.audio);
        self.controller.apply(&mut settings.controller);
        self.graphics.apply(&mut settings.look);
        self.coop.apply(&mut settings.coop);
        // Someone may have edited the file.
        let Settings {
            audio,
            controller,
            look,
            ..
        } = &mut settings;
        for share in [
            &mut audio.master,
            &mut audio.music,
            &mut audio.effects,
            &mut controller.haptics,
            &mut controller.speaker,
        ] {
            *share = if share.is_nan() { 0.0 } else { share.clamp(0.0, 1.0) };
        }
        look.shadow_map_size = look.shadow_map_size.clamp(256, 8192).next_power_of_two();
        look.shadow_cascades = look.shadow_cascades.clamp(1, 4);
        settings
    }

    /// What to write, if this is the file as read and the game started with `start`.
    pub fn updated(&self, start: &Settings, now: &Settings) -> Self {
        Self {
            version: VERSION,
            audio: self.audio.updated(&start.audio, &now.audio),
            controller: self.controller.updated(&start.controller, &now.controller),
            graphics: self.graphics.updated(&start.look, &now.look),
            coop: self.coop.updated(&start.coop, &now.coop),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_changes_are_kept() {
        let file = SettingsFile::default();
        let start = file.settings();
        let mut now = start.clone();
        assert_eq!(file.updated(&start, &now), file);
        now.audio.music = 0.2;
        now.look.vsync = Vsync::Off;
        now.look.bloom = 0.9;
        now.coop.address = "friend.example".into();
        let changed = file.updated(&start, &now);
        let text = store::to_text(&changed).unwrap();
        assert!(!text.contains("master") && !text.contains("shadow"), "{text}");

        let next = parse(&text).unwrap().settings();
        assert_eq!(next.audio, now.audio);
        assert_eq!(next.look.vsync, Vsync::Off);
        assert_eq!(next.coop.address, "friend.example");
        assert_eq!(
            next.look.bloom,
            LookSettings::default().bloom,
            "the art isn't a setting"
        );

        // Put back to the default, it leaves the file.
        let mut back = next.clone();
        back.audio.music = AudioSettings::default().music;
        assert_eq!(changed.updated(&next, &back).audio, Audio::default());
    }

    #[test]
    fn command_line_values_dont_go_into_the_file() {
        let mut file = SettingsFile::default();
        file.audio.master = Some(0.4);
        // Started with --mute.
        let mut start = file.settings();
        start.audio.master = 0.0;
        let mut now = start.clone();
        now.audio.effects = 0.5;
        let kept = file.updated(&start, &now);
        assert_eq!((kept.audio.master, kept.audio.effects), (Some(0.4), Some(0.5)));
        // Turned up by hand after all.
        now.audio.master = 0.9;
        assert_eq!(file.updated(&start, &now).audio.master, Some(0.9));
    }

    #[test]
    fn values_that_make_no_sense_are_put_right() {
        let text = "(version: 1, audio: (master: Some(70.0), music: Some(NaN)), graphics: (shadow_map_size: Some(0)))";
        let settings = parse(text).unwrap().settings();
        assert_eq!((settings.audio.master, settings.audio.music), (1.0, 0.0));
        assert_eq!(settings.look.shadow_map_size, 256);
    }
}
