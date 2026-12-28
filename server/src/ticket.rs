use ring::hmac;

use crate::keys::{from_hex, to_hex};

/// Lets a player fetch one file of one song without a key, for a while (R2): when it ends in seconds
/// since 1970, which key it was given to, and a signature over those two, the song and the file.
pub fn make(secret: &hmac::Key, video_id: &str, file: &str, key: &str, ends: u64) -> String {
    let ends = ends.to_string();
    let signature = hmac::sign(secret, &signed(video_id, file, key, &ends));
    format!("{ends}.{key}.{}", to_hex(signature.as_ref()))
}

/// The key it was given to and when it ends, if the server made this ticket for this file.
pub fn read<'a>(secret: &hmac::Key, video_id: &str, file: &str, ticket: &'a str) -> Option<(&'a str, u64)> {
    let mut parts = ticket.split('.');
    let (ends, key, signature) = (parts.next()?, parts.next()?, from_hex(parts.next()?)?);
    if parts.next().is_some() {
        return None;
    }
    hmac::verify(secret, &signed(video_id, file, key, ends), &signature).ok()?;
    Some((key, ends.parse().ok()?))
}

/// None of these can hold a line break in a ticket the server made.
fn signed(video_id: &str, file: &str, key: &str, ends: &str) -> Vec<u8> {
    [video_id, file, key, ends].join("\n").into_bytes()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn any_change_spoils_a_ticket() {
        let secret = hmac::Key::new(hmac::HMAC_SHA256, b"secret");
        let ticket = make(&secret, "abcdefghijk", "251-1000", "0a1b", 77);
        assert_eq!(read(&secret, "abcdefghijk", "251-1000", &ticket), Some(("0a1b", 77)));
        assert_eq!(read(&secret, "abcdefghijK", "251-1000", &ticket), None);
        assert_eq!(read(&secret, "abcdefghijk", "251-1001", &ticket), None);
        let other = hmac::Key::new(hmac::HMAC_SHA256, b"other");
        assert_eq!(read(&other, "abcdefghijk", "251-1000", &ticket), None);
        for place in 0..ticket.len() {
            for new in ["0", "1", "f", "F", ".", "", "é"] {
                let mut changed = ticket.clone();
                changed.replace_range(place..=place, new);
                if changed != ticket {
                    assert_eq!(read(&secret, "abcdefghijk", "251-1000", &changed), None, "{changed}");
                }
            }
        }
        assert_eq!(read(&secret, "abcdefghijk", "251-1000", &format!("{ticket}.")), None);
    }
}
