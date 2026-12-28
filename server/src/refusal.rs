use playback_engine::{Error, Failure};

/// The errors E1 to E10, in that order.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Word {
    Invalid,
    NotAllowed,
    TicketExpired,
    AgeRestricted,
    Unavailable,
    FileChanged,
    Live,
    Busy,
    NoPlayableStream,
    Network,
}

impl Word {
    pub const ALL: [Word; 10] = [
        Word::Invalid,
        Word::NotAllowed,
        Word::TicketExpired,
        Word::AgeRestricted,
        Word::Unavailable,
        Word::FileChanged,
        Word::Live,
        Word::Busy,
        Word::NoPlayableStream,
        Word::Network,
    ];

    pub fn name(self) -> &'static str {
        self.describe().0
    }

    /// The word, HTTP's number and a sentence for people.
    pub fn describe(self) -> (&'static str, u16, &'static str) {
        match self {
            Word::Invalid => ("INVALID", 400, "This request isn't one the server understands."),
            Word::NotAllowed => ("NOT_ALLOWED", 401, "This needs a key or ticket that the server knows."),
            Word::TicketExpired => ("TICKET_EXPIRED", 401, "This address is too old. Ask for the song again."),
            Word::AgeRestricted => ("AGE_RESTRICTED", 403, "YouTube wants proof of age for this song."),
            Word::Unavailable => ("UNAVAILABLE", 404, "YouTube doesn't offer this song here."),
            Word::FileChanged => ("FILE_CHANGED", 409, "This song now only plays from another file. Ask for it again."),
            Word::Live => ("LIVE", 422, "This is a live stream, which the server can't play."),
            Word::Busy => ("BUSY", 429, "The server is doing as much as it may. Try again shortly."),
            Word::NoPlayableStream => ("NO_PLAYABLE_STREAM", 502, "YouTube has this song, but it can't be played right now."),
            Word::Network => ("NETWORK", 503, "The server can't reach YouTube."),
        }
    }
}

/// The engine's own text stays behind, since it can hold an address (R7).
impl From<&Error> for Word {
    fn from(error: &Error) -> Word {
        match error {
            Error::InvalidId => Word::Invalid,
            Error::AgeRestricted(_) => Word::AgeRestricted,
            Error::Unavailable(_) => Word::Unavailable,
            Error::Offline(_) => Word::Network,
            // Live, and not even the engine can play this one
            Error::NoRoute(attempts) if attempts.iter().any(|attempt| attempt.failure == Some(Failure::NoLiveAudio)) => Word::Live,
            Error::NoRoute(_) => Word::NoPlayableStream,
            Error::BrokeOff | Error::OtherVersion(_) => Word::FileChanged,
        }
    }
}

/// Every way of saying no.
#[derive(Debug, PartialEq)]
pub enum Refusal {
    Word(Word),
    NotFound,
    /// Only these methods work here
    Method(&'static str),
    /// The file has only so many bytes
    NoSuchPart(u64),
}

impl From<Word> for Refusal {
    fn from(word: Word) -> Refusal {
        Refusal::Word(word)
    }
}
