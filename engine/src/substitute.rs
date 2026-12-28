//! Finds another upload of a song that YouTube doesn't offer here: the same recording on another
//! album, as a music video or from a listener.

use rustypipe::model::TrackItem;

/// What a player knows about the song it wants.
#[derive(Debug, Clone, Default, PartialEq, Eq, Hash)]
pub struct Song {
    pub video_id: String,
    pub title: String,
    pub artist: String,
    /// Without it, nothing counts as the same recording
    pub duration_ms: Option<u32>,
}

impl Song {
    /// What to search for, one after the other until something fits. The search doesn't give the same
    /// answer every time, and finds less with a guest or an edition in the title.
    pub(crate) fn searches(&self) -> [String; 2] {
        [&self.title, without_extras(&self.title).trim()].map(|title| format!("{} - {title}", self.artist))
    }

    /// Other words, which often bring up the artist's own upload when the ones above don't.
    pub(crate) fn search_for_official(&self) -> String {
        format!("{} {} official audio", without_extras(&self.title).trim(), self.artist)
    }
}

/// Another upload that plays instead of the one asked for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Substitute {
    /// Of the song asked for, if YouTube Music said itself where that has moved to
    pub title: String,
    /// Who uploaded it, or whose track it is
    pub artist: String,
    pub same: Sameness,
}

/// How sure it is. All but the first are judged by names and length only. Nobody has listened.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Sameness {
    /// Where YouTube Music says that the song is now
    Moved,
    /// The artist's own upload, with the same length
    Official,
    /// The artist's own video, whose length may differ by a few seconds
    OfficialVideo,
    /// Uploaded by somebody else, with the same length
    Listener,
    /// The artist's own, but another version: another length, live, or a remix if there is nothing else
    OtherVersion,
}

impl Sameness {
    pub fn name(self) -> &'static str {
        match self {
            Sameness::Moved => "moved",
            Sameness::Official => "official",
            Sameness::OfficialVideo => "official-video",
            Sameness::Listener => "listener",
            Sameness::OtherVersion => "other-version",
        }
    }
}

/// An upload that may do, with its id.
pub(crate) type Candidate = (String, Substitute);

/// Words that make it another recording, unless the wanted title has them too.
const VERSIONS: &[&str] = &[
    "live", "concert", "session", "sessions", "tour", "festival", "bbc", "remix", "remixed", "mix", "megamix", "mashup", "medley", "vs",
    "edit", "extended", "bootleg", "dub", "demo", "acoustic", "unplugged", "orchestral", "instrumental", "instrumentals", "karaoke",
    "cover", "covers", "covered", "tribute", "parody", "reaction", "reacts", "slowed", "slower", "sped", "speed", "reverb", "nightcore",
    "daycore", "8d", "pitch", "pitched", "reversed", "loop", "hour", "hours", "guitar", "bass", "drum", "drums", "piano", "tabs", "tutorial",
    "lesson", "choreography", "dance", "teaser", "trailer", "behind", "canta", "playthrough", "acapella", "cappella",
    "style", "famous", "solo", "vocals", "clean", "drummer", "midi", "tab", "fan", "vivo", "directo", "кавер", "караоке",
    // A date is mostly that of a concert
    "january", "february", "april", "june", "july", "august", "september", "october", "november", "december",
];

/// Of those, the ones that only make the recording shorter or longer.
const CUTS: &[&str] = &["edit", "extended"];

/// And the ones that say somebody made something else of it.
const REMIXES: &[&str] = &["remix", "remixed", "mix", "megamix", "mashup", "medley", "vs", "bootleg", "dub"];

/// The same in writing without spaces: karaoke, cover, sung or played by a listener, live.
const SIGNS: &[&str] = &["カラオケ", "卡拉", "カバー", "歌ってみた", "弾いてみた", "叩いてみた", "翻唱", "커버", "노래방", "ライブ", "現場", "现场"];

/// The uploads worth trying, the best first.
pub(crate) fn choose(song: &Song, found: Vec<TrackItem>) -> Vec<Candidate> {
    let mut fitting: Vec<(Sameness, u32, Candidate)> = Vec::new();
    for item in found {
        let artists: Vec<&str> = item.artists.iter().map(|artist| artist.name.as_str()).collect();
        let new = item.id != song.video_id && fitting.iter().all(|(_, _, (id, _))| *id != item.id);
        let Some((same, apart)) = new.then(|| judge(song, &item.name, &artists, item.duration, item.track_type.is_track())).flatten()
        else {
            continue;
        };
        fitting.push((same, apart, (item.id, Substitute { title: item.name, artist: artists.join(", "), same })));
    }
    fitting.sort_by_key(|(same, apart, _)| (*same, *apart));
    fitting.into_iter().map(|(_, _, candidate)| candidate).collect()
}

/// How well an upload fits, and a number that is lower for a better one: mostly the seconds its length is off.
fn judge(song: &Song, title: &str, artists: &[&str], seconds: Option<u32>, is_track: bool) -> Option<(Sameness, u32)> {
    let wanted = words(&without_extras(&song.title));
    let artist = words(&song.artist);
    if wanted.is_empty() || artist.is_empty() {
        return None;
    }
    let own = is_by(&song.artist, artists);
    let theirs = words(&without_extras(title));
    let named = contains(&words(title), &wanted);
    if parts(&song.title) != parts(title) {
        return None;
    }
    let fits = if own && is_track { theirs == wanted } else { named && (own || contains(&words(title), &artist)) };
    if !fits {
        return None;
    }
    let same_version = versions(&song.title) == versions(title);
    let apart = song.duration_ms.zip(seconds).map(|(wanted, seconds)| (wanted.div_ceil(1000)).abs_diff(seconds));
    let within = |limit: u32| same_version && apart.is_some_and(|apart| apart <= limit);
    let same = if own && within(3) {
        Sameness::Official
    } else if own && !is_track && within(8) {
        Sameness::OfficialVideo
    // Two listeners' recordings of concerts are never the same one, and "Zoom Karaoke" says enough
    } else if !own && within(3) && !versions(&song.title).contains(&"live") && artists.iter().all(|name| versions(name).is_empty()) {
        Sameness::Listener
    } else if own && (is_track || theirs == wanted && is_whole(song, seconds)) {
        Sameness::OtherVersion
    } else {
        return None;
    };
    // Every word that isn't explained makes a listener's upload a little more doubtful
    let unexplained = if same == Sameness::Listener { words(title).len().saturating_sub(wanted.len() + artist.len()) } else { 0 };
    Some((same, apart.unwrap_or(1000) + unexplained as u32 + 10_000 * strangeness(&versions(&song.title), &versions(title))))
}

/// Is it by the artist, or by the same artists? A player gives several as one text, such as "A, B" or
/// "A & B", and an upload may name them one by one or only the first.
fn is_by(wanted: &str, artists: &[&str]) -> bool {
    let first = words(wanted.split(", ").next().unwrap_or(wanted));
    let alone = |name: &str| {
        let mut words = words(name);
        words.retain(|word| word != "and");
        words.sort_unstable();
        words
    };
    artists.iter().any(|name| words(name) == words(wanted) || words(name) == first) || alone(wanted) == alone(&artists.join(" "))
}

/// A video can also be a short piece of the song, or a whole concert.
fn is_whole(song: &Song, seconds: Option<u32>) -> bool {
    let wanted = song.duration_ms.map(|wanted| wanted / 1000);
    wanted.zip(seconds).is_some_and(|(wanted, seconds)| seconds >= wanted / 2 && seconds <= wanted * 2)
}

/// Which other version goes first: one of the same kind, then a shorter or longer cut, then a concert
/// or the like, and a remix last.
fn strangeness(wanted: &[&str], found: &[&str]) -> u32 {
    let new = |list: &[&str]| found.iter().any(|word| list.contains(word) && !wanted.contains(word));
    if wanted == found {
        0
    } else if new(REMIXES) {
        3
    } else if wanted.iter().chain(found).all(|word| CUTS.contains(word)) {
        1
    } else {
        2
    }
}

/// The words of a name, without capitals, accents and signs.
fn words(name: &str) -> Vec<String> {
    let mut plain = String::new();
    for letter in name.chars().flat_map(char::to_lowercase) {
        match letter {
            'à'..='å' | 'ā' | 'ă' | 'ą' => plain.push('a'),
            'ç' | 'ć' | 'č' => plain.push('c'),
            'è'..='ë' | 'ē' | 'ę' | 'ě' => plain.push('e'),
            'ì'..='ï' | 'ī' | 'ı' => plain.push('i'),
            'ñ' | 'ń' | 'ň' => plain.push('n'),
            'ò'..='ö' | 'ø' | 'ō' | 'ő' => plain.push('o'),
            'ś' | 'š' | 'ş' => plain.push('s'),
            'ù'..='ü' | 'ū' | 'ů' | 'ű' => plain.push('u'),
            'ý' | 'ÿ' => plain.push('y'),
            'ź' | 'ż' | 'ž' => plain.push('z'),
            'ł' => plain.push('l'),
            '&' => plain.push_str(" and "),
            // Tom's and Tom’s are one word; an accent can also be a sign by itself
            '\'' | '’' | '‘' | '`' | '´' | '\u{300}'..='\u{36f}' => {}
            letter if letter.is_alphanumeric() => plain.push(letter),
            _ => plain.push(' '),
        }
    }
    plain.split_whitespace().map(str::to_owned).collect()
}

/// A title without what is in brackets and without its guests, unless nothing else is left.
fn without_extras(title: &str) -> String {
    let (mut depth, mut rest) = (0usize, String::new());
    for letter in title.chars() {
        match letter {
            '(' | '[' => depth += 1,
            ')' | ']' => depth = depth.saturating_sub(1),
            letter if depth == 0 => rest.push(letter),
            _ => {}
        }
    }
    let lower = rest.to_ascii_lowercase();
    let end = [" feat. ", " ft. ", " featuring ", " - remaster", ", pt", ", part "].iter().filter_map(|word| lower.find(word)).min();
    rest.truncate(end.unwrap_or(rest.len()));
    if words(&rest).is_empty() { title.into() } else { rest }
}

/// The words in a title that tell versions apart, each as often as it is there.
fn versions(title: &str) -> Vec<&'static str> {
    let mut found: Vec<&str> = SIGNS.iter().copied().filter(|sign| title.contains(sign)).collect();
    found.extend(words(title).iter().filter_map(|word| VERSIONS.iter().find(|version| *version == word)));
    found.sort_unstable();
    found
}

/// Which part of a larger work it is: those are different songs, not versions of one.
fn parts(title: &str) -> Vec<String> {
    let words = words(title);
    let mut found = Vec::new();
    for (place, word) in words.iter().enumerate() {
        match word.as_str() {
            "part" | "pt" | "pts" | "parts" | "act" | "chapter" | "movement" => {
                let number = words.get(place + 1).map_or("", |next| next.as_str());
                let roman = ["i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x"].iter().position(|roman| *roman == number);
                let written = ["one", "two", "three", "four", "five"].iter().position(|name| *name == number);
                found.push(roman.or(written).map_or(number.to_owned(), |at| (at + 1).to_string()));
            }
            "reprise" | "interlude" | "intro" | "outro" | "prelude" => found.push(word.clone()),
            _ => {}
        }
    }
    found
}

fn contains(long: &[String], short: &[String]) -> bool {
    long.windows(short.len()).any(|part| part == short)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn song(artist: &str, title: &str, seconds: u32) -> Song {
        Song { video_id: "original123".into(), title: title.into(), artist: artist.into(), duration_ms: Some(seconds * 1000) }
    }

    /// What a track of the artist's, or a video, is taken for.
    fn track(song: &Song, artist: &str, title: &str, seconds: u32) -> Option<Sameness> {
        judge(song, title, &[artist], Some(seconds), true).map(|(same, _)| same)
    }

    fn video(song: &Song, artist: &str, title: &str, seconds: u32) -> Option<Sameness> {
        judge(song, title, &[artist], Some(seconds), false).map(|(same, _)| same)
    }

    #[test]
    fn takes_the_same_recording_from_another_album() {
        let go = song("The Chemical Brothers", "Go (feat. Q-Tip)", 261);
        assert_eq!(track(&go, "The Chemical Brothers", "Go (feat. Q-Tip)", 261), Some(Sameness::Official));
        assert_eq!(track(&go, "The Chemical Brothers", "Go", 262), Some(Sameness::Official));
        assert_eq!(track(&go, "The Chemical Brothers", "Got To Keep On", 261), None);
        assert_eq!(track(&go, "Somebody Else", "Go", 261), None);
        let deliver = song("José González", "All You Deliver (Remastered 2023)", 142);
        assert_eq!(video(&deliver, "José González", "All You Deliver", 140), Some(Sameness::Official));
    }

    #[test]
    fn several_artists_are_the_same_ones_in_any_form() {
        let of = |artist: &str, artists: &[&str]| {
            judge(&song(artist, "lovely", 201), "lovely", artists, Some(201), true).map(|(same, _)| same)
        };
        for artist in ["Billie Eilish, Khalid", "Billie Eilish & Khalid", "Khalid and Billie Eilish"] {
            assert_eq!(of(artist, &["Billie Eilish", "Khalid"]), Some(Sameness::Official), "{artist}");
        }
        assert_eq!(of("Billie Eilish, Khalid", &["Billie Eilish"]), Some(Sameness::Official));
        assert_eq!(of("Billie Eilish, Khalid", &["Somebody Else"]), None);
        assert_eq!(of("Billie Eilish & Khalid", &["Billie", "Somebody Else"]), None);
    }

    #[test]
    fn searches_again_without_guests_and_editions() {
        let lane = song("John Tejada", "In a Free Lane (feat. Arian Leviste)", 296);
        assert_eq!(lane.searches(), ["John Tejada - In a Free Lane (feat. Arian Leviste)", "John Tejada - In a Free Lane"]);
    }

    #[test]
    fn takes_videos_with_the_same_length() {
        let happy = song("Garbage", "Only Happy When It Rains", 237);
        assert_eq!(video(&happy, "Garbage", "Only Happy When It Rains", 242), Some(Sameness::OfficialVideo));
        assert_eq!(video(&happy, "A listener", "Only Happy When It Rains - Garbage | lyrics", 236), Some(Sameness::Listener));
        assert_eq!(video(&happy, "A listener", "Only Happy When It Rains - Garbage | lyrics", 245), None);
        assert_eq!(video(&happy, "A listener", "Only Happy When It Rains", 237), None);
        let deliver = song("José González", "All You Deliver", 142);
        assert_eq!(video(&deliver, "A listener", "All You Deliver - Jose Gonzalez", 143), Some(Sameness::Listener));
    }

    #[test]
    fn leaves_covers_and_changed_versions_alone() {
        let rapture = song("HIM", "Our Diabolikal Rapture", 321);
        for title in ["Our Diabolikal Rapture (HIM Cover)", "HIM - Our Diabolikal Rapture (Live)", "HIM - Our Diabolikal Rapture (slowed + reverb)"] {
            assert_eq!(video(&rapture, "A listener", title, 321), None, "{title}");
        }
        let fire = song("Kings of Leon", "Sex on Fire", 204);
        assert_eq!(video(&fire, "Zoom Karaoke", "Kings Of Leon - Sex On Fire", 204), None);
        assert_eq!(video(&fire, "A listener", "Sex On Fire (Made Famous by Kings Of Leon)", 205), None);
        // A word from the song's own title doesn't count against it
        let forever = song("Oasis", "Live Forever", 276);
        assert_eq!(track(&forever, "Oasis", "Live Forever (Remastered)", 276), Some(Sameness::Official));
        assert_eq!(track(&forever, "Oasis", "Live Forever (Live)", 276), Some(Sameness::OtherVersion));
    }

    #[test]
    fn the_plainest_upload_goes_first() {
        let sign = song("浜崎あゆみ", "monochrome", 269);
        assert_eq!(video(&sign, "A listener", "monochrome／浜崎あゆみ《男が原曲キーで歌ってみた》", 269), None);
        let failure = song("Ulcerate", "Failure", 174);
        let score = |title, seconds| judge(&failure, title, &["A listener"], Some(seconds), false).unwrap();
        assert!(score("Ulcerate - Failure", 175) < score("Ulcerate - Failure, my favourite one of theirs", 174));
    }

    #[test]
    fn another_part_is_another_song() {
        let wall = song("Pink Floyd", "Another Brick in the Wall (Part 1)", 191);
        assert_eq!(track(&wall, "Pink Floyd", "Another Brick in the Wall, Pt. 1", 191), Some(Sameness::Official));
        assert_eq!(track(&wall, "Pink Floyd", "Another Brick in the Wall (Pt. I)", 191), Some(Sameness::Official));
        assert_eq!(track(&wall, "Pink Floyd", "Another Brick in the Wall (Part 2)", 191), None);
        assert_eq!(track(&wall, "Pink Floyd", "Another Brick in the Wall (Reprise)", 191), None);
    }

    #[test]
    fn another_concert_is_another_version() {
        let live = song("Erasure", "Push Me Shove Me (Live)", 184);
        assert_eq!(video(&live, "A listener", "Erasure live at the O2 arena - Push me, shove me", 186), None);
        assert_eq!(track(&live, "Erasure", "Push Me Shove Me (Live in Milton Keynes, 1990)", 322), Some(Sameness::OtherVersion));
    }

    #[test]
    fn a_changed_pitch_is_not_the_same_recording() {
        let house = song("Madness", "Our House", 202);
        assert_eq!(video(&house, "A listener", "Madness - Our House (pitch -1)", 199), None);
        assert_eq!(video(&house, "A listener", "Madness - Our House", 199), Some(Sameness::Listener));
    }

    #[test]
    fn a_remix_goes_last() {
        let praise = song("Fatboy Slim", "Praise You", 324);
        let score = |title, seconds, is_track| judge(&praise, title, &["Fatboy Slim"], Some(seconds), is_track).unwrap();
        let radio = score("Praise You (Radio Edit)", 227, false);
        assert_eq!(radio.0, Sameness::OtherVersion);
        let concert = score("Praise You (Live)", 330, true);
        let remix = score("Praise You (Purple Disco Machine Remix)", 324, true);
        let short_remix = score("Praise You (Purple Disco Machine Remix - Radio Edit)", 200, true);
        assert!(score("Praise You", 227, true) < radio && radio < concert && concert < remix && concert < short_remix);
    }

    #[test]
    fn a_piece_of_the_song_is_no_version_of_it() {
        let praise = song("Fatboy Slim", "Praise You", 324);
        assert_eq!(video(&praise, "Fatboy Slim", "Praise You", 60), None);
        assert_eq!(video(&praise, "Fatboy Slim", "Praise You (Live)", 5369), None);
    }

    #[test]
    fn without_a_length_nothing_is_the_same_recording() {
        let wheel = Song { duration_ms: None, ..song("King Gizzard & the Lizard Wizard", "The Wheel", 0) };
        assert_eq!(track(&wheel, "King Gizzard and The Lizard Wizard", "The Wheel", 338), Some(Sameness::OtherVersion));
        assert_eq!(video(&wheel, "A listener", "King Gizzard & the Lizard Wizard - The Wheel", 338), None);
        assert_eq!(judge(&Song::default(), "The Wheel", &["King Gizzard"], Some(338), true), None);
    }
}
