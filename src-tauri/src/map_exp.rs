//! The map log stays local. Only an explicit click opens community results.
use crate::files::{GuardedJsonFile, JsonShape};
use minerva_core::SavedMapExp;

pub type MapExpFile = GuardedJsonFile<SavedMapExp>;

impl JsonShape for SavedMapExp {
    const WHAT: &'static str = "map EXP";

    fn version(&self) -> u32 {
        self.version
    }

    fn in_a_known_shape(&self) -> bool {
        self.valid()
    }
}

fn best_maps(level: Option<u32>, job: Option<String>, solo: bool) -> reqwest::Url {
    let mut url = reqwest::Url::parse("https://mcwo.app/").unwrap();
    if let Some(level) = level.filter(|l| (1..=200).contains(l)) {
        url.query_pairs_mut().append_pair("level", &level.to_string());
    }
    if let Some(job) = job.filter(|j| !j.is_empty() && j.len() < 48) {
        url.query_pairs_mut().append_pair("job", &job);
    }
    // The Pickup Log identifies a party bonus without revealing the party size.
    if solo {
        url.query_pairs_mut().append_pair("party", "1");
    }
    url
}

#[tauri::command]
pub fn open_best_maps(app: tauri::AppHandle, level: Option<u32>, job: Option<String>, solo: bool) {
    crate::open_in_browser(&app, best_maps(level, job, solo).as_str());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn community_filters_are_encoded_without_guessing_party_size() {
        assert_eq!(best_maps(Some(47), Some("Bandit".into()), true).as_str(),
            "https://mcwo.app/?level=47&job=Bandit&party=1");
        assert_eq!(best_maps(None, Some("Ice & Lightning".into()), false).as_str(),
            "https://mcwo.app/?job=Ice+%26+Lightning");
    }
}
