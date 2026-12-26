//! Remembers which routes let us down, so the next song doesn't wait for them again.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use crate::Route;

/// As long as Timbre remembers a failed route.
const MEMORY: Duration = Duration::from_secs(5 * 60);
/// So many failures in a row, and a route goes to the back of the line.
const TOO_MANY: u32 = 3;

#[derive(Default)]
pub(crate) struct Health {
    /// Routes whose audio broke for one song
    rejected: HashMap<(String, Route), Instant>,
    /// Failures in a row over all songs, and when the last one was
    failures: HashMap<Route, (u32, Instant)>,
}

impl Health {
    /// The routes to try for a song, best first. A struggling route is tried last, never dropped:
    /// it may be the only one that knows this song.
    pub fn order(&mut self, video_id: &str, routes: &[Route], now: Instant) -> Vec<Route> {
        self.rejected.retain(|_, since| now.duration_since(*since) < MEMORY);
        self.failures.retain(|_, (_, last)| now.duration_since(*last) < MEMORY);
        let mut order: Vec<Route> =
            routes.iter().copied().filter(|route| !self.rejected.contains_key(&(video_id.to_owned(), *route))).collect();
        order.sort_by_key(|route| self.failures.get(route).is_some_and(|(count, _)| *count >= TOO_MANY));
        order
    }

    pub fn reject(&mut self, video_id: &str, route: Route, now: Instant) {
        self.rejected.insert((video_id.to_owned(), route), now);
    }

    pub fn failed(&mut self, route: Route, now: Instant) {
        let entry = self.failures.entry(route).or_insert((0, now));
        *entry = (entry.0 + 1, now);
    }

    pub fn worked(&mut self, route: Route) {
        self.failures.remove(&route);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ROUTES: [Route; 3] = [Route::VisionPro, Route::RustyPipe, Route::AndroidVr];

    #[test]
    fn a_rejected_route_is_skipped_for_that_song_only_and_for_five_minutes() {
        let mut health = Health::default();
        let start = Instant::now();
        health.reject("song1", Route::VisionPro, start);
        assert_eq!(health.order("song1", &ROUTES, start), [Route::RustyPipe, Route::AndroidVr]);
        assert_eq!(health.order("song2", &ROUTES, start), ROUTES);
        assert_eq!(health.order("song1", &ROUTES, start + MEMORY), ROUTES);
    }

    #[test]
    fn a_route_that_keeps_failing_goes_last_until_it_works_again() {
        let mut health = Health::default();
        let start = Instant::now();
        health.failed(Route::VisionPro, start);
        health.failed(Route::VisionPro, start);
        assert_eq!(health.order("song", &ROUTES, start), ROUTES);
        health.failed(Route::VisionPro, start);
        assert_eq!(health.order("song", &ROUTES, start), [Route::RustyPipe, Route::AndroidVr, Route::VisionPro]);
        health.worked(Route::VisionPro);
        assert_eq!(health.order("song", &ROUTES, start), ROUTES);
    }
}
