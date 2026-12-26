use std::fmt;

/// A way of asking YouTube for a song.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Route {
    /// Timbre's first choice: an early app for Apple's Vision Pro.
    VisionPro,
    /// RustyPipe's iPhone route, the only one of its routes that still works.
    RustyPipe,
    /// A newer version of the Vision Pro app.
    VisionProNew,
    /// The app for Meta's VR headsets. Often refuses everything after the first megabyte.
    AndroidVr,
    /// The YouTube Music website. Its addresses are scrambled, see `unscramble.rs`.
    WebMusic,
}

impl Route {
    /// The order in which they are tried.
    pub const ALL: [Route; 5] =
        [Route::VisionPro, Route::RustyPipe, Route::VisionProNew, Route::AndroidVr, Route::WebMusic];

    pub fn name(self) -> &'static str {
        match self {
            Route::VisionPro => "vision-pro",
            Route::RustyPipe => "rustypipe",
            Route::VisionProNew => "vision-pro-new",
            Route::AndroidVr => "android-vr",
            Route::WebMusic => "web-music",
        }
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
