//! Click-through buff reminders. Capture and recognition run off the game
//! tracking loop, and only a changed countdown is sent to the page.
use crate::panel_window::{Heights, PanelWindow, Shows, WindowSpec};
use crate::{Command, capture, gamewin};
use base64::{Engine, engine::general_purpose::STANDARD};
use minerva_core::{Foreground, ScreenRect, buffs::BuffReader};
use serde::Serialize;
use std::sync::mpsc::{self, Sender};
use std::time::{Duration, Instant};
use tauri::AppHandle;

const SPEC: WindowSpec = WindowSpec {
    label: "buff-alerts",
    event: "buff-alerts-state",
    watcher: "on-top-buff-alerts",
    width: 48.0,
    height: Heights {
        default: 0.0,
        min: 0.0,
        max: 0.0,
    },
    sized: |m, _| m.panel_state(),
    moved: None,
    beneath: &[],
};

#[derive(Serialize)]
struct Icon {
    rgba: String,
    seconds: Option<u8>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct Target {
    game: gamewin::Game,
    side: u32,
}

fn icon_size(client: ScreenRect, bar: Option<u32>) -> u32 {
    // 32 logical pixels per icon. Prefer the measured HUD scale, snapping
    // away the small variation at the edge of its character info box.
    let fallback = (client.width / 40).min(client.height / 25);
    let measured = bar.map_or(fallback, |h| (h * 48 + 27) / 55);
    let side = if measured.abs_diff(fallback) <= 2 {
        fallback
    } else {
        measured
    };
    ((side + 2) / 4 * 4).clamp(24, 128)
}

fn placement(c: ScreenRect, side: u32, count: usize) -> Option<ScreenRect> {
    if count == 0 {
        return None;
    }
    let height = side * 3 / 2;
    let width = (height + side / 8) * count as u32 - side / 8;
    // In the standard bottom-centred HUD the chat tabs start 122 logical
    // pixels above the bottom. Leave a further 6 pixels clear.
    Some(ScreenRect {
        x: c.x + (c.width as i32 - width as i32) / 2,
        y: c.y + c.height.saturating_sub(4 * side + height) as i32,
        width,
        height,
    })
}

pub struct Reminders {
    send: Sender<Option<Target>>,
    current: Option<Target>,
}

impl Reminders {
    pub fn follow(&mut self, game: Option<gamewin::Game>, bar: Option<u32>) {
        let target = game.map(|g| Target {
            game: g,
            side: icon_size(g.client, bar),
        });
        if self.current != target {
            self.current = target;
            let _ = self.send.send(target);
        }
    }

    pub fn start(app: &AppHandle, commands: &Sender<Command>) -> std::io::Result<Self> {
        let mut window = PanelWindow::new(app, &SPEC, commands.clone());
        let (send, updates) = mpsc::channel::<Option<Target>>();
        std::thread::Builder::new()
            .name("buff-reminders".into())
            .spawn(move || {
                let start = Instant::now();
                let mut target = None;
                let mut reader = BuffReader::default();
                let mut displayed = Vec::new();
                loop {
                    let wait = if target.is_some() {
                        Duration::from_millis(230)
                    } else {
                        Duration::from_secs(60)
                    };
                    match updates.recv_timeout(wait) {
                        Ok(change) => {
                            target = updates.try_iter().last().unwrap_or(change);
                            reader = BuffReader::default();
                        }
                        Err(mpsc::RecvTimeoutError::Disconnected) => break,
                        Err(mpsc::RecvTimeoutError::Timeout) => {}
                    }
                    let sample = target.and_then(|t| {
                        let c = t.game.client;
                        let front = || gamewin::foreground(Some(t.game.handle)) == Foreground::Game;
                        if !front() {
                            return None;
                        }
                        let width = c.width.min(t.side * 17);
                        let rect = ScreenRect {
                            x: c.x + (c.width - width) as i32,
                            y: c.y,
                            width,
                            height: c.height.min(t.side + t.side.div_ceil(8)),
                        };
                        let frame =
                            capture::frame(rect, || start.elapsed().as_millis() as u64).ok()?;
                        front().then(|| reader.read(&frame, t.side))
                    });
                    let alerts = sample.unwrap_or_else(|| {
                        reader = BuffReader::default();
                        Vec::new()
                    });
                    if displayed == alerts {
                        continue;
                    }
                    let icons: Vec<_> = alerts
                        .iter()
                        .map(|a| Icon {
                            rgba: STANDARD.encode(&a.rgba),
                            seconds: a.seconds,
                        })
                        .collect();
                    let placement =
                        target.and_then(|t| placement(t.game.client, t.side, icons.len()));
                    window.sync(
                        &icons,
                        Shows {
                            placement,
                            clickable: false,
                            takes_keyboard: false,
                        },
                    );
                    displayed = alerts;
                }
            })?;
        Ok(Self {
            send,
            current: None,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn centres_physical_icons_above_chat_at_game_scale() {
        let c = ScreenRect {
            x: 725,
            y: 347,
            width: 2560,
            height: 1600,
        };
        assert_eq!(icon_size(c, Some(73)), 64);
        assert_eq!(icon_size(c, None), 64);
        assert_eq!(placement(c, 64, 0), None);
        assert_eq!(
            placement(c, 64, 1),
            Some(ScreenRect {
                x: 1957,
                y: 1595,
                width: 96,
                height: 96
            })
        );
        assert_eq!(
            placement(c, 64, 2),
            Some(ScreenRect {
                x: 1905,
                y: 1595,
                width: 200,
                height: 96
            })
        );
    }
}
