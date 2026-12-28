//! What comes next: who is like whom (L2), and what your listening says (L3).

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::songs::plain;
use crate::Heard;

const DAY: f64 = 24.0 * 60.0 * 60.0;
/// After so many days a song counts for about a third.
const FADES: f64 = 30.0;
/// Whoever is skipped before this wasn't wanted just then.
const SKIPPED: f64 = 30.0;
/// A link as strong as this is a close match in the screens.
const CLOSE: f64 = 0.6;
const CLOSEST: f64 = 0.9;
const LOOSEST: f64 = 0.3;

/// Somebody whose listeners also listen to the artist asked for, as ListenBrainz gives them.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Near {
    pub name: String,
    pub mbid: String,
    pub score: f64,
}

/// The same, as strong as the links between artists are: up to 1.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Alike {
    pub name: String,
    pub mbid: String,
    pub like: f64,
}

/// Who an artist is for certain, and who is heard by the same people.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Company {
    pub mbid: Option<String>,
    pub near: Vec<Alike>,
}

/// The scores of a famous artist are far higher than those of a small one, so they count beside the best one.
pub(crate) fn alike(near: Vec<Near>) -> Vec<Alike> {
    let best = near.iter().map(|near| near.score).fold(0.0, f64::max);
    let like = |score: f64| (LOOSEST + (CLOSEST - LOOSEST) * (score / best).sqrt()).clamp(LOOSEST, CLOSEST);
    let mut all: Vec<Alike> = near.into_iter().filter(|near| near.score > 0.0).map(|near| Alike { like: (like(near.score) * 100.0).round() / 100.0, name: near.name, mbid: near.mbid }).collect();
    all.sort_by(|one, other| other.like.total_cmp(&one.like));
    debug_assert!(all.first().is_none_or(|first| first.like > CLOSE));
    all
}

/// What you listened to, in short. It never leaves this computer.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Taste {
    /// Songs in the last year, all artists together
    pub plays: usize,
    /// Whoever you played most comes first
    pub artists: Vec<Fan>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Fan {
    /// As it was written each time: Beyoncé, Beyonce
    pub names: Vec<String>,
    pub plays: usize,
    /// From -1, always skipped, to 1, always played to the end
    pub lean: f64,
}

pub(crate) fn taste(heard: &[Heard], now: u64) -> Taste {
    let mut all: HashMap<String, Fan> = HashMap::new();
    for song in heard {
        let days = now.saturating_sub(song.at) as f64 / DAY;
        let fan = all.entry(plain(&song.artist)).or_insert_with(|| Fan { names: Vec::new(), plays: 0, lean: 0.0 });
        if !fan.names.contains(&song.artist) {
            fan.names.push(song.artist.clone());
        }
        fan.plays += usize::from(days < 365.0 && (song.ended || song.seconds >= SKIPPED));
        fan.lean += (-days / FADES).exp() * if song.ended { 1.0 } else if song.skipped && song.seconds < SKIPPED { -1.0 } else { 0.0 };
    }
    let mut artists: Vec<Fan> = all.into_values().map(|fan| Fan { lean: ((fan.lean / 3.0).tanh() * 100.0).round() / 100.0, ..fan }).filter(|fan| fan.plays > 0 || fan.lean != 0.0).collect();
    artists.sort_by(|one, other| other.plays.cmp(&one.plays).then_with(|| one.names.cmp(&other.names)));
    Taste { plays: artists.iter().map(|fan| fan.plays).sum(), artists }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn heard(artist: &str, days: u64, seconds: f64, ended: bool) -> Heard {
        Heard { artist: artist.into(), mbid: None, title: "A".into(), seconds, ended, skipped: !ended, at: 1_798_454_400 - days * 86_400 }
    }

    #[test]
    fn songs_played_to_the_end_speak_for_an_artist_and_skips_against() {
        let lean = |songs: &[Heard]| taste(songs, 1_798_454_400).artists.first().map_or(0.0, |fan| fan.lean);
        let once = lean(&[heard("A", 0, 200.0, true)]);
        assert!(once > 0.2 && lean(&[heard("A", 0, 200.0, true), heard("a", 0, 200.0, true)]) > once);
        assert!(lean(&[heard("A", 0, 5.0, false)]) < -0.2);
        assert_eq!(lean(&[Heard { skipped: false, ..heard("A", 0, 5.0, false) }]), 0.0, "it broke off by itself");
        assert_eq!(lean(&[heard("A", 0, 100.0, false)]), 0.0, "leaving in the middle says nothing");
        let later = lean(&[heard("A", 30, 200.0, true)]);
        assert!(later > 0.05 && later < once / 2.0, "{later}");
        assert!(lean(&vec![heard("A", 0, 200.0, true); 100]) <= 1.0);
    }

    #[test]
    fn the_year_counts_what_was_really_heard() {
        let songs = [heard("A", 0, 200.0, true), heard("B", 1, 40.0, false), heard("B", 2, 200.0, true), heard("A", 400, 200.0, true), heard("C", 0, 3.0, false)];
        let taste = taste(&songs, 1_798_454_400);
        assert_eq!((taste.plays, taste.artists.iter().map(|fan| (fan.names[0].as_str(), fan.plays)).collect::<Vec<_>>()), (3, vec![("B", 2), ("A", 1), ("C", 0)]));
    }

    #[test]
    fn two_ways_to_write_a_name_are_one_artist() {
        let taste = taste(&[heard("Beyonce", 1, 200.0, true), heard("Beyoncé", 0, 200.0, true)], 1_798_454_400);
        assert_eq!((taste.artists.len(), taste.artists[0].plays, taste.artists[0].names.join(" ")), (1, 2, "Beyonce Beyoncé".into()));
    }

    #[test]
    fn the_best_is_a_close_match_and_the_last_is_not() {
        let near = |name: &str, score| Near { name: name.into(), mbid: "x".into(), score };
        let all = alike(vec![near("B", 100.0), near("A", 11156.0), near("C", 0.0)]);
        assert_eq!((all.len(), all[0].name.as_str(), all[0].like), (2, "A", 0.9));
        assert!(all[1].like < CLOSE);
        assert!(alike(Vec::new()).is_empty());
    }
}
