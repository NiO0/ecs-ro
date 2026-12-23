//! The co-op window (P): open your world to friends, join a friend's, and see who's in the party.

use std::net::UdpSocket;

use bevy::prelude::*;
use bevy_egui::{EguiContexts, EguiPrimaryContextPass, egui, input::EguiWantsInput};
use leafwing_input_manager::prelude::ActionState;

use super::guest::{Connecting, GuestSession};
use super::host::HostSession;
use super::protocol::{DEFAULT_PORT, MAX_PARTY};
use super::{NetCommand, NetRole, Party, RemotePlayer};
use crate::combat::{DisplayName, Health, Stats};
use crate::input::Action;
use crate::player::Player;
use crate::progression::Progress;

pub struct PanelPlugin;

impl Plugin for PanelPlugin {
    fn build(&self, app: &mut App) {
        app.init_resource::<CoopPanel>()
            .add_systems(Update, (toggle_panel, pause_controls_while_typing))
            .add_systems(
                EguiPrimaryContextPass,
                coop_panel.run_if(|panel: Res<CoopPanel>| panel.open),
            );
    }
}

/// The co-op window (P). The port and the friend's address last typed are kept in the settings
/// file (see `save`).
#[derive(Resource, Clone)]
pub struct CoopPanel {
    open: bool,
    pub port: String,
    pub address: String,
    /// This PC's address on its local network, looked up when the window opens.
    local_ip: Option<String>,
}

impl Default for CoopPanel {
    fn default() -> Self {
        Self {
            open: false,
            port: DEFAULT_PORT.to_string(),
            address: String::new(),
            local_ip: None,
        }
    }
}

fn toggle_panel(
    keys: Res<ButtonInput<KeyCode>>,
    egui_input: Option<Res<EguiWantsInput>>,
    mut panel: ResMut<CoopPanel>,
) {
    if keys.just_pressed(KeyCode::KeyP) && !egui_input.is_some_and(|e| e.wants_any_keyboard_input()) {
        panel.open = !panel.open;
        if panel.open && panel.local_ip.is_none() {
            panel.local_ip = local_ip();
        }
    }
}

/// Typing a name or an address shouldn't walk the character around.
fn pause_controls_while_typing(
    egui_input: Option<Res<EguiWantsInput>>,
    mut actions: Query<&mut ActionState<Action>, With<Player>>,
    mut paused: Local<bool>,
) {
    let typing = egui_input.is_some_and(|e| e.wants_any_keyboard_input());
    if typing == *paused {
        return;
    }
    *paused = typing;
    for mut action_state in &mut actions {
        if typing {
            action_state.disable();
        } else {
            action_state.enable();
        }
    }
}

/// This PC's address on its local network (what friends at home type to join). Pointing a UDP
/// socket somewhere sends nothing; it only asks the system which network it would use.
fn local_ip() -> Option<String> {
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("8.8.8.8:80").ok()?;
    Some(socket.local_addr().ok()?.ip().to_string())
}

#[allow(clippy::too_many_arguments, clippy::type_complexity)]
fn coop_panel(
    mut contexts: EguiContexts,
    mut panel: ResMut<CoopPanel>,
    role: Res<NetRole>,
    party: Res<Party>,
    (host, guest, connecting): (
        Option<Res<HostSession>>,
        Option<Res<GuestSession>>,
        Option<Res<Connecting>>,
    ),
    me: Single<(&mut DisplayName, &Health, &Stats, &Progress), With<Player>>,
    members: Query<(&Health, &RemotePlayer)>,
    mut requests: MessageWriter<NetCommand>,
) -> Result {
    let panel = &mut *panel;
    let (mut my_name, my_health, my_stats, my_progress) = me.into_inner();
    let offline = *role == NetRole::Offline && connecting.is_none() && guest.is_none();
    let status = match (&host, &guest, &connecting) {
        (Some(host), ..) => format!(
            "Your world is open on port {} ({}/{MAX_PARTY} players)",
            host.port,
            party.others.len() + 1
        ),
        (_, Some(guest), _) if guest.welcomed => format!("In a friend's world ({})", guest.address),
        (_, Some(guest), _) => format!("Waiting for {} to let you in...", guest.address),
        (.., Some(connecting)) => format!("Connecting to {}...", connecting.address),
        _ => "Playing alone".to_string(),
    };

    egui::Window::new("Co-op (P)")
        .default_pos([12.0, 140.0])
        .default_width(310.0)
        .resizable(false)
        .show(contexts.ctx_mut()?, |ui| {
            ui.label(egui::RichText::new(status).strong());
            ui.separator();
            ui.horizontal(|ui| {
                ui.label("Your name");
                let mut name = my_name.0.clone();
                ui.add_enabled(offline, egui::TextEdit::singleline(&mut name).char_limit(24).desired_width(170.0));
                if name != my_name.0 {
                    my_name.0 = name;
                }
            });

            if offline {
                ui.add_space(6.0);
                ui.horizontal(|ui| {
                    ui.label("Port");
                    ui.add(egui::TextEdit::singleline(&mut panel.port).desired_width(56.0));
                    let port = panel.port.trim().parse::<u16>();
                    if ui.add_enabled(port.is_ok(), egui::Button::new("Open my world")).clicked()
                        && let Ok(port) = port
                    {
                        requests.write(NetCommand::Host { port });
                    }
                });
                ui.horizontal(|ui| {
                    ui.label("Friend");
                    ui.add(
                        egui::TextEdit::singleline(&mut panel.address)
                            .hint_text("address[:port]")
                            .desired_width(150.0),
                    );
                    let address = panel.address.trim();
                    if ui.add_enabled(!address.is_empty(), egui::Button::new("Join")).clicked() {
                        requests.write(NetCommand::Join {
                            address: address.to_string(),
                        });
                    }
                });
                ui.add_space(4.0);
                ui.small(format!(
                    "Up to {MAX_PARTY} players. On the same network, friends join with this PC's address ({}). \
                     Over the internet, use a VPN such as Tailscale or ZeroTier, or forward TCP port {} on the host's router.",
                    panel.local_ip.as_deref().unwrap_or("unknown"),
                    panel.port.trim(),
                ));
                return;
            }

            if let Some(host) = &host {
                ui.label(format!(
                    "Friends join with {}:{}",
                    panel.local_ip.as_deref().unwrap_or("this PC's address"),
                    host.port
                ));
            }
            ui.add_space(4.0);
            let hp_bar = |ui: &mut egui::Ui, health: &Health| {
                let fraction = (health.current.max(0) as f32 / health.max.max(1) as f32).clamp(0.0, 1.0);
                ui.add(
                    egui::ProgressBar::new(fraction)
                        .desired_width(120.0)
                        .text(format!("{}/{}", health.current.max(0), health.max)),
                );
            };
            egui::Grid::new("party").num_columns(3).spacing([12.0, 4.0]).show(ui, |ui| {
                let host_tag = |peer: u8| if peer == 0 { " (host)" } else { "" };
                ui.label(format!("{} (you){}", my_name.0, host_tag(party.me)));
                ui.label(format!("Lv {} / {}", my_stats.level, my_progress.job_level));
                hp_bar(ui, my_health);
                ui.end_row();
                for member in &party.others {
                    ui.label(format!("{}{}", member.info.name, host_tag(member.info.peer)));
                    match members.get(member.entity) {
                        Ok((health, remote)) => {
                            ui.label(remote.levels.map_or("Lv ?".into(), |(base, job)| format!("Lv {base} / {job}")));
                            hp_bar(ui, health);
                        }
                        Err(_) => {
                            ui.label("-");
                            ui.label("-");
                        }
                    }
                    ui.end_row();
                }
            });
            ui.add_space(6.0);
            let leave = match (&host, &connecting) {
                (Some(_), _) => "Close my world",
                (_, Some(_)) => "Cancel",
                _ => "Leave",
            };
            if ui.button(leave).clicked() {
                requests.write(NetCommand::Leave);
            }
        });
    Ok(())
}
