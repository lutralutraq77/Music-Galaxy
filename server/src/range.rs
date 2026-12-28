use std::ops::Range;

/// What a `Range` header asks for, of a file of `size` bytes.
#[derive(Debug, PartialEq)]
pub enum Part {
    Whole,
    Some(Range<u64>),
    /// It asks for a part that doesn't exist
    Missing,
}

/// HTTP lets a server ignore what it doesn't understand, and several parts at once.
pub fn part(header: Option<&str>, size: u64) -> Part {
    let Some((unit, range)) = header.and_then(|header| header.split_once('=')) else { return Part::Whole };
    let Some((from, to)) = range.trim().split_once('-') else { return Part::Whole };
    if !unit.trim().eq_ignore_ascii_case("bytes") {
        return Part::Whole;
    }
    let (start, end) = match (number(from), number(to)) {
        (Some(from), Some(to)) if from <= to => (from, to.saturating_add(1).min(size)),
        (Some(from), None) if to.is_empty() => (from, size),
        // The last so many bytes
        (None, Some(last)) if from.is_empty() => (size - last.min(size), size),
        _ => return Part::Whole,
    };
    if start < end { Part::Some(start..end) } else { Part::Missing }
}

fn number(text: &str) -> Option<u64> {
    let digits = !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
    // More digits than fit is still a number, just past the end of any file
    digits.then(|| text.parse().unwrap_or(u64::MAX))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_players_ask() {
        let asks = |header: &str| part(Some(header), 1000);
        assert_eq!(part(None, 1000), Part::Whole);
        assert_eq!(asks("bytes=0-"), Part::Some(0..1000));
        assert_eq!(asks("bytes=10-19"), Part::Some(10..20));
        assert_eq!(asks("Bytes=990-5000"), Part::Some(990..1000));
        assert_eq!(asks("bytes=-1"), Part::Some(999..1000));
        assert_eq!(asks("bytes=-5000"), Part::Some(0..1000));
        assert_eq!(asks("bytes=0-99999999999999999999999"), Part::Some(0..1000));
    }

    #[test]
    fn a_part_that_does_not_exist_is_missing() {
        for header in ["bytes=1000-", "bytes=1000-1001", "bytes=-0", "bytes=99999999999999999999999-"] {
            assert_eq!(part(Some(header), 1000), Part::Missing, "{header}");
        }
    }

    #[test]
    fn nonsense_gives_the_whole_file() {
        for header in ["", "bytes", "bytes=", "bytes=-", "bytes=a-b", "bytes=5-4", "bytes=1-2,5-6", "bytes=+1-2", "songs=1-2"] {
            assert_eq!(part(Some(header), 1000), Part::Whole, "{header}");
        }
    }
}
