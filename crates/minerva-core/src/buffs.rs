//! Read the yellow seconds in the top right buff strip. The small white minute
//! counter and the map behind an empty slot must never start a countdown.
use crate::Frame;

const REMIND_AT_SECONDS: u8 = 25;

// Row-major 7 by 10 occupancy of the yellow strokes, sampled from 10..19.
// Single digits and the tens column sit on slightly different pixel boundaries.
const DIGITS: [u128; 10] = [
    0x1e66c70e1c3878ff3c,
    0x31f3e1c3870e1c382,
    0x1f06060830c30c3f7e,
    0x1f07061cf1e0e1df3c,
    0x20e3c79b2efcf8300,
    0x1f3060c1e3e061df3c,
    0xf70c103e7ec78ff3c,
    0x3f07041860c3041820,
    0x1e66c78ff7ec78ff3c,
    0x1e66c78f3bf060df7c,
];
const VARIANTS: [u128; 10] = [
    DIGITS[0],
    0x13f7e1c3870e1c383,
    0x1f06060c30e10e3f3f,
    0x1f07060df9f060fffc,
    0xe3c79f36fcfc302,
    0x1f70c1c3e3e0e19f3c,
    0xf30c183e7ec789f1c,
    0x3f060c3860c3041820,
    0xe36c789f3ec589f1c,
    0xe36c78db9f0608f3c,
];

// Anti-aliasing changes the strokes at 1x, particularly the thin 1.
const SMALL: [u128; 10] = [
    0x63fc3870e1c3859be,
    0x3fff3e0c183060c183,
    0x1c7e0e1c30e71c3c7e,
    0x87f060cfff060c7fc,
    0x70e7cfbf7efffc306,
    0x1ffee1c3c3f02043be,
    0x73ec18387fc3879be,
    0x3fff0e1c30e10e1830,
    0xe3fc385fbfc7879be,
    0xe3fc3871bf02041be,
];

struct Slot<'a> {
    frame: &'a Frame,
    x: usize,
    y: usize,
    side: usize,
}

impl Slot<'_> {
    fn offset(&self, x: usize, y: usize) -> usize {
        ((self.y + y) * self.frame.width as usize + self.x + x) * 4
    }
    fn yellow(&self, x: usize, y: usize) -> bool {
        let p = self.offset(x, y);
        let [r, g, b, ..] = self.frame.rgba[p..] else {
            return false;
        };
        r >= 140 && g >= 115 && b < 100 && r.min(g) > b + 85
    }
    fn digit(&self, first: usize, last: usize) -> Option<u8> {
        let s = self.side;
        let (mut top, mut bottom) = (s, 0);
        for y in s * 19 / 64..s * 46 / 64 {
            if (first..=last).any(|x| self.yellow(x, y)) {
                top = top.min(y);
                bottom = y;
            }
        }
        let w = last - first + 1;
        let h = bottom + 1 - top;
        if !(15 * s..=23 * s).contains(&(h * 64)) || !(4 * s..=16 * s).contains(&(w * 64)) {
            return None;
        }
        let mut mask = 0u128;
        for j in 0..10 {
            for i in 0..7 {
                mask = (mask << 1)
                    | u128::from(
                        self.yellow(first + (2 * i + 1) * w / 14, top + (2 * j + 1) * h / 20),
                    );
            }
        }
        let (distance, digit) = (0..10)
            .filter(|&d| {
                if d == 1 {
                    w * 100 <= h * 46
                } else {
                    w * 100 >= h * 38
                }
            })
            .map(|d| {
                (
                    (mask ^ DIGITS[d])
                        .count_ones()
                        .min((mask ^ VARIANTS[d]).count_ones())
                        .min(if s <= 40 {
                            (mask ^ SMALL[d]).count_ones()
                        } else {
                            u32::MAX
                        }),
                    d as u8,
                )
            })
            .min()?;
        (distance <= 12).then_some(digit)
    }
    fn seconds(&self) -> Option<u8> {
        let s = self.side;
        let mut first = None;
        let mut value = 0;
        let mut count = 0;
        let end = s * 54 / 64;
        for x in s * 10 / 64..=end {
            if x < end
                && (s * 19 / 64..s * 46 / 64)
                    .filter(|&y| self.yellow(x, y))
                    .take(2)
                    .count()
                    >= if s >= 48 { 2 } else { 1 }
            {
                first.get_or_insert(x);
            } else if let Some(left) = first.take() {
                count += 1;
                if count > 2 {
                    return None;
                }
                value = value * 10 + self.digit(left, x - 1)?;
            }
        }
        (5..60).contains(&value).then_some(value)
    }
    // A refreshed long-duration buff has a small outlined white minute
    // numeral in the lower left instead of large yellow seconds.
    fn minute_mark(&self) -> bool {
        let s = self.side;
        // At 1x the white stroke is subpixel and blends into its outline.
        let threshold = if s <= 40 { 145 } else { 170 };
        let mut light = 0;
        let mut dark = 0;
        for y in 42 * s / 64..61 * s / 64 {
            for x in 0..10 * s / 64 {
                let p = self.offset(x, y);
                let rgb = &self.frame.rgba[p..p + 3];
                light += usize::from(rgb.iter().all(|&c| c > threshold));
                dark += usize::from(rgb.iter().all(|&c| c < 70));
            }
        }
        light * 4096 >= 8 * s * s && dark * 4096 >= 38 * s * s
    }

    fn pixels(&self) -> Vec<u8> {
        let mut rgba = Vec::with_capacity(self.side * self.side * 4);
        for y in 0..self.side {
            let p = self.offset(0, y);
            rgba.extend_from_slice(&self.frame.rgba[p..p + self.side * 4]);
        }
        for pixel in rgba.as_chunks_mut::<4>().0 {
            pixel[3] = 255;
        }
        rgba
    }
    // Ignore the changing digits. Compare the rest of the icon, allowing the
    // game's moving shade and flashes. Slot indices shift when neighbours expire.
    fn difference(&self, image: &[u8]) -> usize {
        let mut changed = 0;
        for j in 0..16 {
            for i in 0..16 {
                if (3..13).contains(&i) && (4..12).contains(&j) {
                    continue;
                }
                let x = (2 * i + 1) * self.side / 32;
                let y = (2 * j + 1) * self.side / 32;
                let p = self.offset(x, y);
                let q = (y * self.side + x) * 4;
                let diff: u32 = (0..3)
                    .map(|k| u32::from(self.frame.rgba[p + k].abs_diff(image[q + k])))
                    .sum();
                changed += usize::from(diff > 140);
            }
        }
        changed
    }
}

#[derive(Debug, PartialEq, Eq, Clone)]
pub struct Alert {
    pub rgba: Vec<u8>,
    /// None means the timer elapsed but the game is still flashing.
    pub seconds: Option<u8>,
}

struct Track {
    alert: Alert,
    last: u8,
    seen: u64,
    deadline: u64,
    confirmed: bool,
    flashing: bool,
}

#[derive(Default)]
pub struct BuffReader {
    tracks: Vec<Track>,
    side: usize,
}

impl BuffReader {
    /// The crop ends at the right edge of the client and starts at its top.
    pub fn read(&mut self, frame: &Frame, side: u32) -> Vec<Alert> {
        let s = side as usize;
        let inset = (s + 4) / 8;
        if !(24..=128).contains(&s)
            || (frame.height as usize) < s + inset
            || frame.rgba.len() != frame.width as usize * frame.height as usize * 4
        {
            self.tracks.clear();
            return vec![];
        }
        if self.side != s {
            self.tracks.clear();
            self.side = s;
        }
        let now = frame.at_ms;
        let mut previous = std::mem::take(&mut self.tracks);
        previous.retain(|t| now.saturating_sub(t.seen) <= if t.last <= 6 { 10_000 } else { 850 });
        let mut slots = Vec::new();
        for i in 0..16 {
            let Some(x) = (frame.width as usize).checked_sub(inset + s + (i * s * 33 + 16) / 32)
            else {
                break;
            };
            let slot = Slot {
                frame,
                x,
                y: inset,
                side: s,
            };
            let seconds = slot.seconds();
            slots.push((slot, seconds));
        }
        // Give positive reads first choice, before testing the flashing slots.
        slots.sort_by_key(|(_, seconds)| seconds.is_none());
        for (slot, seconds) in slots {
            if seconds.is_none() && previous.is_empty() {
                break;
            }
            let matched = previous
                .iter()
                .enumerate()
                .map(|(index, t)| (slot.difference(&t.alert.rgba), index))
                .min()
                .filter(|(diff, _)| *diff <= 52)
                .map(|(_, index)| previous.swap_remove(index));
            match (seconds, matched) {
                (Some(n), _) if n > REMIND_AT_SECONDS => {}
                (Some(n), Some(mut t)) if n <= t.last && t.last - n <= 2 => {
                    // Keep the game’s own transparent timer until it disappears.
                    if t.last != n || t.flashing {
                        t.alert.rgba = slot.pixels();
                        t.flashing = false;
                        t.deadline = now + u64::from(n) * 1000;
                    }
                    t.last = n;
                    t.seen = now;
                    t.confirmed = true;
                    t.alert.seconds = Some(n);
                    self.tracks.push(t);
                }
                (Some(n), _) => self.tracks.push(Track {
                    alert: Alert {
                        rgba: slot.pixels(),
                        seconds: Some(n),
                    },
                    last: n,
                    seen: now,
                    deadline: now + u64::from(n) * 1000,
                    confirmed: false,
                    flashing: false,
                }),
                (None, Some(mut t)) if t.confirmed && !slot.minute_mark() => {
                    if t.last > 6 {
                        // Brief occlusion or an unreadable digit, not the flashing phase.
                        self.tracks.push(t);
                        continue;
                    }
                    if !t.flashing {
                        // Freeze the first unnumbered frame so the reminder stays
                        // legible while the original is flashing.
                        t.alert.rgba = slot.pixels();
                        t.flashing = true;
                    }
                    let remaining = t.deadline.saturating_sub(now).div_ceil(1000).min(4) as u8;
                    t.alert.seconds = (remaining > 0).then_some(remaining);
                    self.tracks.push(t);
                }
                _ => {}
            }
        }
        self.tracks
            .iter()
            .filter(|t| t.confirmed)
            .map(|t| t.alert.clone())
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Synthetic icons only. No game screenshots are needed by the tests.
    fn frame(at_ms: u64, slots: &[(u8, u8)]) -> Frame {
        let width = slots.len() * 66 + 6;
        let mut rgba = vec![0; width * 72 * 4];
        for (i, &(shade, n)) in slots.iter().enumerate() {
            let left = width - 72 - i * 66;
            let mut paint = |x: usize, y: usize, color: [u8; 4]| {
                let p = ((8 + y) * width + left + x) * 4;
                rgba[p..p + 4].copy_from_slice(&color);
            };
            for y in 0..64 {
                for x in 0..64 {
                    paint(x, y, [shade, shade, shade, 255]);
                }
            }
            let mut draw = |digit: usize, x0: usize| {
                let scale = if digit == 1 { 1 } else { 2 };
                // Restore the right and bottom tips lost when sampling the 4.
                let glyph = if digit == 4 {
                    DIGITS[4] | (1 << 21) | 2
                } else {
                    DIGITS[digit]
                };
                for j in 0..10 {
                    for i in 0..7 {
                        if glyph & (1 << (69 - j * 7 - i)) != 0 {
                            for x in 0..scale {
                                for y in 0..2 {
                                    paint(x0 + i * scale + x, 22 + j * 2 + y, [255, 220, 0, 255]);
                                }
                            }
                        }
                    }
                }
            };
            if n >= 10 {
                draw((n / 10) as usize, 17);
            }
            if n > 0 {
                draw((n % 10) as usize, if n >= 10 { 33 } else { 25 });
            }
        }
        Frame {
            width: width as u32,
            height: 72,
            rgba,
            at_ms,
        }
    }

    #[test]
    fn starts_at_twenty_five_after_two_reads_and_cancels_on_refresh() {
        let mut reader = BuffReader::default();
        for (time, n) in [(0, 26), (250, 26), (500, 25)] {
            assert!(reader.read(&frame(time, &[(60, n)]), 64).is_empty());
        }
        for n in (5..=25).rev() {
            let time = 750 + u64::from(25 - n) * 500;
            let alerts = reader.read(&frame(time, &[(60, n)]), 64);
            assert_eq!(alerts.len(), 1, "at {n} seconds");
            assert_eq!(alerts[0].seconds, Some(n));
        }
        assert!(reader.read(&frame(11000, &[(60, 26)]), 64).is_empty());
    }

    #[test]
    fn counts_down_through_flashes_then_clears_on_replacement() {
        let mut reader = BuffReader::default();
        reader.read(&frame(0, &[(60, 5)]), 64);
        reader.read(&frame(250, &[(60, 5)]), 64);
        for (time, n) in [(1000, Some(4)), (4200, Some(1)), (5400, None)] {
            let alerts = reader.read(&frame(time, &[(80, 0)]), 64);
            assert_eq!(alerts.len(), 1);
            assert_eq!(alerts[0].seconds, n);
        }
        assert!(reader.read(&frame(5650, &[(180, 0)]), 64).is_empty());
    }

    #[test]
    fn tracks_two_icons_when_an_expiry_shifts_the_remaining_slot() {
        let mut reader = BuffReader::default();
        let slots = [(50, 9), (190, 5)];
        reader.read(&frame(0, &slots), 64);
        assert_eq!(reader.read(&frame(250, &slots), 64).len(), 2);
        let moved = reader.read(&frame(1100, &[(190, 0)]), 64);
        assert_eq!(moved.len(), 1);
        assert_eq!(moved[0].seconds, Some(4));
        assert_eq!(moved[0].rgba[0], 190);
        assert!(reader.read(&frame(11000, &[(190, 0)]), 64).is_empty());
    }

    #[test]
    fn minute_marker_cancels_a_flashing_icon_immediately() {
        let mut reader = BuffReader::default();
        reader.read(&frame(0, &[(90, 5)]), 64);
        reader.read(&frame(250, &[(90, 5)]), 64);
        assert_eq!(reader.read(&frame(1250, &[(90, 0)]), 64).len(), 1);
        let mut renewed = frame(1500, &[(90, 0)]);
        for y in 42..61 {
            for x in 2..9 {
                let p = ((8 + y) * 72 + x) * 4;
                renewed.rgba[p..p + 3].fill(if x == 5 { 255 } else { 0 });
            }
        }
        assert!(reader.read(&renewed, 64).is_empty());
    }

    #[test]
    fn minute_stroke_is_dim_at_small_scale() {
        let mut small = Frame {
            width: 36,
            height: 36,
            rgba: vec![0; 36 * 36 * 4],
            at_ms: 0,
        };
        let marked = |f: &Frame| {
            Slot {
                frame: f,
                side: 32,
                x: 0,
                y: 4,
            }
            .minute_mark()
        };
        assert!(!marked(&small));
        for y in 25..30 {
            let p = (y * 36 + 2) * 4;
            small.rgba[p..p + 3].fill(154);
        }
        assert!(marked(&small));
    }
}
