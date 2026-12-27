//! Local map log, following Maple Classic Exp Overlay's 5/15 minute runs.
//! Only accepted Session changes enter it. No second OCR or network worker.
use crate::CurrentMap;
use serde::{Deserialize, Serialize};

const BLOCK: u64 = 300_000;
const IDLE: u64 = 15_000;
const DAY: u64 = 86_400_000;
const LIMIT: usize = 128;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MapRow {
    pub id: String,
    pub map: String,
    pub job: Option<String>,
    pub level: Option<u32>,
    pub party: bool,
    pub day: u64,
    pub blocks: u32,
    pub exp: u64,
    pub runs: u32,
}

impl MapRow {
    fn rate(&self) -> u64 {
        self.exp.saturating_mul(12) / u64::from(self.blocks.max(1))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SavedMapExp {
    pub version: u32,
    pub rows: Vec<MapRow>,
}

impl Default for SavedMapExp {
    fn default() -> Self {
        Self { version: 1, rows: vec![] }
    }
}

impl SavedMapExp {
    pub fn valid(&self) -> bool {
        self.version == 1 && self.rows.len() <= LIMIT && self.rows.iter().all(|r| {
            r.blocks > 0 && r.id.len() == 9 && r.id.bytes().all(|b| b.is_ascii_digit())
                && !r.map.is_empty() && r.day < 100_000
        })
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MapExpView {
    pub map: Option<String>,
    pub party: bool,
    pub seconds: u64,
    pub exp: u64,
    pub per_hour: Option<u64>,
    pub revision: u64,
    pub rows: Vec<MapRow>,
}

#[derive(Debug)]
struct Run {
    start: u64,
    last: u64,
    party: bool,
    exp: u64,
    banked: u64,
    blocks: u64,
}

#[derive(Debug, Default)]
pub(crate) struct MapLog {
    map: Option<(String, String)>,
    clock: Option<u64>,
    run: Option<Run>,
    pub saved: SavedMapExp,
    pub revision: u64,
}

impl MapLog {
    pub fn stop(&mut self) {
        self.run = None;
    }

    pub fn sync(&mut self, map: Option<&CurrentMap>, clock: Option<u64>, now: u64, party: bool, view: &mut MapExpView) {
        self.clock = clock;
        if self.map.as_ref().map(|m| &m.0) != map.map(|m| &m.id) {
            self.stop();
            self.map = map.map(|m| (m.id.clone(), m.map_name.clone()));
        }
        if self.run.as_ref().is_some_and(|r| r.party != party || now.saturating_sub(r.last) >= IDLE) {
            self.stop();
        }
        if view.revision != self.revision {
            view.rows.clone_from(&self.saved.rows);
            view.rows.sort_by_key(|r| std::cmp::Reverse(r.rate()));
            view.revision = self.revision;
        }
        view.map = self.map.as_ref().map(|m| m.1.clone());
        view.party = party;
        let (ms, exp) = self.run.as_ref().map_or((0, 0), |r| (now.saturating_sub(r.start), r.exp));
        // Keep the Tauri view and diagnostic event stream quiet between gains.
        // The log uses unrounded capture times, including at a block boundary.
        let ms = ms / 5_000 * 5_000;
        view.seconds = ms / 1000;
        view.exp = exp;
        view.per_hour = (ms >= 10_000).then(|| exp.saturating_mul(3_600_000) / ms);
    }

    pub fn change(&mut self, at: u64, gain: i64, party: bool, level: Option<u32>, job: Option<&str>) {
        if gain < 0 {
            self.stop();
            return;
        }
        let Some((id, name)) = &self.map else { return };
        // The first change is a baseline: its EXP could belong to a previous map.
        if self.run.as_ref().is_none_or(|r| r.party != party || at < r.last || at - r.last >= IDLE) {
            self.run = Some(Run { start: at, last: at, party, exp: 0, banked: 0, blocks: 0 });
            return;
        }
        let Some(r) = &mut self.run else { return };
        r.last = at;
        let blocks = (at - r.start) / BLOCK;
        r.exp += gain as u64;
        if blocks == r.blocks {
            return;
        }
        // No idle gap can span a block. A gain strictly after the boundary
        // belongs to the next block, even when this read closes the last one.
        let end = if (at - r.start).is_multiple_of(BLOCK) { r.exp } else { r.exp - gain as u64 };
        let exp = end - r.banked;
        r.banked = end;
        r.blocks = blocks;
        let Some(day) = self.clock.map(|t| t / DAY) else { return };
        let rows = &mut self.saved.rows;
        let found = rows.iter().position(|v| v.id == *id && v.party == party && v.day == day
            && v.job.as_deref() == job && v.level == level);
        let mut row = found.map(|i| rows.remove(i)).unwrap_or_else(|| MapRow {
            id: id.clone(), map: name.clone(), job: job.map(str::to_owned), level, party, day,
            exp: 0, blocks: 0, runs: 0,
        });
        row.exp = row.exp.saturating_add(exp);
        row.blocks = row.blocks.saturating_add(1);
        if blocks.is_multiple_of(3) {
            row.runs = row.runs.saturating_add(1);
        }
        rows.insert(0, row);
        rows.truncate(LIMIT);
        self.revision += 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn log() -> MapLog {
        MapLog { map: Some(("010002082".into(), "Test Map".into())), clock: Some(2 * DAY), ..Default::default() }
    }

    #[test]
    fn continuous_play_merges_blocks_and_survives_level_up() {
        let mut l = log();
        for i in 0..=90 {
            l.change(i * 10_000, 50, false, Some(if i < 60 { 47 } else { 48 }), Some("Bandit"));
        }
        let saved: SavedMapExp = serde_json::from_str(&serde_json::to_string(&l.saved).unwrap()).unwrap();
        assert!(saved.valid());
        assert_eq!(saved.rows.len(), 2);
        assert_eq!((saved.rows[0].blocks, saved.rows[0].runs, saved.rows[0].rate()), (2, 1, 18_000));
        assert_eq!(saved.rows[1].exp, 1500);
    }

    #[test]
    fn idle_party_map_and_death_do_not_leak_exp() {
        let mut l = log();
        for i in 0..30 { l.change(i * 10_000, 50, false, None, None); }
        l.change(305_000, 50, false, None, None);
        assert_eq!(l.run.as_ref().unwrap().exp, 0);
        l.change(306_000, 50, true, None, None);
        assert_eq!(l.run.as_ref().unwrap().start, 306_000);
        l.change(307_000, -10, true, None, None);
        assert!(l.run.is_none());
        l.change(308_000, 50, true, None, None);
        l.sync(None, None, 309_000, true, &mut MapExpView::default());
        assert!(l.run.is_none() && l.saved.rows.is_empty());
    }

    #[test]
    fn late_read_belongs_to_next_window() {
        let mut l = log();
        for i in 0..=60 { l.change(i * 10_001, 50, false, None, None); }
        assert_eq!(l.saved.rows[0].exp, 59 * 50);
    }
}
