//! Read-only community data. mcwo.app groups jobs by their advancement path.
//! The map is matched locally. No character names, images or runs leave the app.
use reqwest::Url;
use serde::{Deserialize, Serialize};

pub struct Community(pub reqwest::Client);

fn class_path(job: &str) -> Option<(&'static str, Option<&'static str>)> {
    Some(match job {
        "Warrior" | "Swordman" => ("Warrior", None),
        "Fighter" | "Crusader" | "Hero" => ("Warrior", Some("Hero")),
        "Page" | "White Knight" | "Paladin" => ("Warrior", Some("Paladin")),
        "Spearman" | "Dragon Knight" | "Dark Knight" => ("Warrior", Some("Dark Knight")),
        "Magician" => ("Magician", None),
        "Cleric" | "Priest" | "Bishop" => ("Magician", Some("Bishop")),
        "Wizard (Fire, Poison)" | "Wizard (F/P)" | "F/P Wizard" | "Mage (Fire, Poison)" |
        "Mage (F/P)" | "F/P Mage" | "Arch Mage (Fire, Poison)" | "F/P Arch Mage" =>
            ("Magician", Some("Arch Mage (Fire, Poison)")),
        "Wizard (Ice, Lightning)" | "Wizard (I/L)" | "I/L Wizard" | "Mage (Ice, Lightning)" |
        "Mage (I/L)" | "I/L Mage" | "Arch Mage (Ice, Lightning)" | "I/L Arch Mage" =>
            ("Magician", Some("Arch Mage (Ice, Lightning)")),
        "Bowman" | "Archer" => ("Archer", None),
        "Hunter" | "Ranger" | "Bowmaster" => ("Archer", Some("Bowmaster")),
        "Crossbowman" | "Sniper" | "Marksman" => ("Archer", Some("Marksman")),
        "Thief" | "Rogue" => ("Thief", None),
        "Assassin" | "Hermit" | "Night Lord" => ("Thief", Some("Night Lord")),
        "Bandit" | "Chief Bandit" | "Shadower" => ("Thief", Some("Shadower")),
        _ => return None,
    })
}

fn mode(party: bool) -> &'static str {
    if party { "party" } else { "solo" }
}

fn endpoint(api: bool, level: Option<u32>, job: Option<&str>, party: bool) -> Url {
    let mut url = Url::parse("https://mcwo.app/").unwrap();
    if api {
        url.set_path("/api/stats");
    }
    if let Some((class, path)) = job.and_then(class_path) {
        url.query_pairs_mut().append_pair(if api { "class" } else { "job" }, class);
        if let Some(path) = path {
            url.query_pairs_mut().append_pair("path", path);
        }
    }
    if let Some(level) = level.filter(|l| (1..=250).contains(l)) {
        url.query_pairs_mut().append_pair("level", &level.to_string());
    }
    url.query_pairs_mut().append_pair("party", mode(party));
    url
}

#[tauri::command]
pub fn open_best_maps(app: tauri::AppHandle, level: Option<u32>, job: Option<String>, party: bool) {
    crate::open_in_browser(&app, endpoint(false, level, job.as_deref(), party).as_str());
}

#[derive(Deserialize)]
struct Stats {
    class: String,
    path: Option<String>,
    party: String,
    maps: Vec<MapStats>,
    #[serde(default)]
    early: Vec<MapStats>,
}

#[derive(Deserialize)]
struct MapStats {
    map: String,
    by_level: Vec<LevelStats>,
}

#[derive(Deserialize)]
struct LevelStats {
    level: u32,
    players: u32,
    exp_hr: u64,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Rate {
    map: String,
    players: u32,
    exp_hr: u64,
}

// The map-wide exp_hr can include levels up to five away. Only by_level
// gives the rounded median of player medians for this exact starting level.
fn exact_rates(body: &str, level: u32, job: &str, party: bool) -> Result<Vec<Rate>, &'static str> {
    let data: Stats = serde_json::from_str(body).map_err(|_| "Unexpected MCWO response")?;
    if class_path(job) != Some((&data.class, data.path.as_deref())) || data.party != mode(party) {
        return Err("Wrong MCWO group");
    }
    Ok(data.maps.into_iter().chain(data.early).filter_map(|m| {
        let row = m.by_level.into_iter().find(|r| r.level == level && r.players > 0 && r.exp_hr > 0)?;
        Some(Rate { map: m.map, players: row.players, exp_hr: row.exp_hr })
    }).collect())
}

#[tauri::command]
pub async fn community_rates(state: tauri::State<'_, Community>, level: u32, job: String, party: bool)
    -> Result<Vec<Rate>, &'static str>
{
    if class_path(&job).is_none() || !(1..=250).contains(&level) {
        return Ok(vec![]);
    }
    let url = endpoint(true, Some(level), Some(&job), party);
    let body = crate::http::text(&state.0, url.as_str()).await.map_err(|_| "MCWO unavailable")?;
    exact_rates(&body, level, &job, party)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn query_and_browser_use_the_same_path_and_party() {
        assert_eq!(endpoint(true, Some(48), Some("Bandit"), false).as_str(),
            "https://mcwo.app/api/stats?class=Thief&path=Shadower&level=48&party=solo");
        assert_eq!(endpoint(false, Some(48), Some("Bandit"), true).as_str(),
            "https://mcwo.app/?job=Thief&path=Shadower&level=48&party=party");
        assert_eq!(class_path("I/L Mage"), class_path("Wizard (Ice, Lightning)"));
        assert_eq!(class_path("Beginner"), None);
    }

    #[test]
    fn only_exact_level_medians_in_the_right_group_count() {
        let json = r#"{"class":"Thief","path":"Shadower","party":"solo",
            "maps":[{"map":"A","exp_hr":999,"by_level":[{"level":47,"exp_hr":500,"players":12}]},
                    {"map":"B","by_level":[{"level":48,"exp_hr":100,"players":7}]}],
            "early":[{"map":"C","by_level":[{"level":48,"exp_hr":200,"players":1}]}]}"#;
        assert_eq!(exact_rates(json, 48, "Bandit", false).unwrap(), vec![
            Rate { map: "B".into(), players: 7, exp_hr: 100 },
            Rate { map: "C".into(), players: 1, exp_hr: 200 },
        ]);
        assert!(exact_rates(json, 48, "Assassin", false).is_err());
        assert!(exact_rates(json, 48, "Bandit", true).is_err());
        assert!(exact_rates(json, 50, "Bandit", false).unwrap().is_empty());
    }
}
