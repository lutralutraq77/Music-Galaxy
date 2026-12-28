use std::io::Write;
use std::sync::{Arc, Mutex};

use crate::{lock, now_ms};

/// One line per event. Nobody may hand it a key, a ticket, an address or the engine's error text (R7).
#[derive(Clone)]
pub struct Log(Arc<Mutex<dyn Write + Send>>);

impl Log {
    pub fn new(output: impl Write + Send + 'static) -> Log {
        Log(Arc::new(Mutex::new(output)))
    }

    pub fn say(&self, line: &str) {
        // Nobody reads it, or the disk is full: no reason to stop the music
        let _ = writeln!(lock(&self.0), "{} {line}", clock(now_ms() / 1000));
    }

    /// Notes only where the program crashed. The usual text can hold anything, an address too.
    pub fn hush_crashes(&self) {
        let log = self.clone();
        std::panic::set_hook(Box::new(move |crash| {
            let place = crash.location().map(|place| format!(" at {}:{}", place.file(), place.line()));
            log.say(&format!("something crashed{}", place.unwrap_or_default()));
        }));
    }
}

/// Seconds since 1970 as "2026-12-28T03:50:30Z".
pub fn clock(seconds: u64) -> String {
    let (days, rest) = (seconds / 86400, seconds % 86400);
    // Counted from 1 March of the year 0, so a leap day is the last day of its year
    let days = days + 719_468;
    let (era, day) = (days / 146_097, days % 146_097);
    let year = (day - day / 1460 + day / 36_524 - day / 146_096) / 365;
    let day = day - (365 * year + year / 4 - year / 100);
    let month = (5 * day + 2) / 153;
    let date = day - (153 * month + 2) / 5 + 1;
    let (month, next) = if month < 10 { (month + 3, 0) } else { (month - 9, 1) };
    let year = era * 400 + year + next;
    format!("{year:04}-{month:02}-{date:02}T{:02}:{:02}:{:02}Z", rest / 3600, rest / 60 % 60, rest % 60)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_the_time() {
        assert_eq!(clock(0), "1970-01-01T00:00:00Z");
        assert_eq!(clock(951_782_400), "2000-02-29T00:00:00Z");
        assert_eq!(clock(1_798_429_830), "2026-12-28T03:50:30Z");
        assert_eq!(clock(1_798_761_599), "2026-12-31T23:59:59Z");
    }
}
