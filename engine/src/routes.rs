use std::fmt;

/// A way of asking YouTube for a song.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Route {
    /// Timbre's first choice: an early app for Apple's Vision Pro.
    VisionPro,
    /// A newer version of the Vision Pro app.
    VisionProNew,
    /// YouTube Create, an app for making videos. Plain addresses, but only AAC files, no Opus.
    YoutubeCreate,
    /// YouTube on a Samsung TV. Its addresses are scrambled, like the website's.
    SamsungTv,
    /// RustyPipe's iPhone route, the only one of its routes that still gives addresses.
    RustyPipe,
    /// The app for Meta's VR headsets. Often refuses everything after the first megabyte.
    AndroidVr,
    /// The YouTube Music website. Its addresses are scrambled, see `unscramble.rs`.
    WebMusic,
}

impl Route {
    /// The order in which they are tried: first those whose audio came quickly on a home connection.
    pub const ALL: [Route; 7] = [
        Route::VisionPro,
        Route::VisionProNew,
        Route::YoutubeCreate,
        Route::SamsungTv,
        Route::RustyPipe,
        Route::AndroidVr,
        Route::WebMusic,
    ];

    pub fn name(self) -> &'static str {
        match self {
            Route::VisionPro => "vision-pro",
            Route::YoutubeCreate => "youtube-create",
            Route::SamsungTv => "samsung-tv",
            Route::RustyPipe => "rustypipe",
            Route::VisionProNew => "vision-pro-new",
            Route::AndroidVr => "android-vr",
            Route::WebMusic => "web-music",
        }
    }

    /// Did its audio come quickly for nearly every song on a home connection? The Samsung TV's comes
    /// too, but takes seconds. The others were refused for every song but one or two.
    pub(crate) fn is_dependable(self) -> bool {
        matches!(self, Route::VisionPro | Route::VisionProNew | Route::YoutubeCreate)
    }

    pub fn from_name(name: &str) -> Option<Route> {
        Route::ALL.into_iter().find(|route| route.name() == name)
    }
}

impl fmt::Display for Route {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.name())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_routes_that_play_at_home_come_first() {
        assert_eq!(Route::ALL[..2], [Route::VisionPro, Route::VisionProNew]);
    }
}
