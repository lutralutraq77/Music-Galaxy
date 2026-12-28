use std::time::Duration;

/// What the user can set, as environment variables.
#[derive(Debug, Clone, PartialEq)]
pub struct Settings {
    pub max_finds: usize,
    pub max_waiting: usize,
    pub max_listeners: usize,
    /// Song ids in the log
    pub debug: bool,
}

impl Default for Settings {
    fn default() -> Settings {
        Settings { max_finds: 4, max_waiting: 20, max_listeners: 16, debug: false }
    }
}

impl Settings {
    /// `get` gives a variable's value. An empty one counts as not set, as compose.yaml may pass it on.
    pub fn read(get: impl Fn(&str) -> Option<String>) -> Result<Settings, String> {
        let get = |name: &str| get(name).filter(|value| !value.is_empty());
        let number = |name: &str, least: usize, usual: usize| match get(name) {
            None => Ok(usual),
            Some(value) => match value.parse() {
                Ok(number) if (least..=100).contains(&number) => Ok(number),
                _ => Err(format!("{name} must be a whole number from {least} to 100, not \"{}\"", value.escape_debug())),
            },
        };
        let usual = Settings::default();
        Ok(Settings {
            max_finds: number("MAX_FINDS", 1, usual.max_finds)?,
            max_waiting: number("MAX_WAITING", 0, usual.max_waiting)?,
            max_listeners: number("MAX_LISTENERS", 1, usual.max_listeners)?,
            debug: match get("LOG").as_deref() {
                None | Some("info") => false,
                Some("debug") => true,
                Some(value) => return Err(format!("LOG must be info or debug, not \"{}\"", value.escape_debug())),
            },
        })
    }
}

/// How long things may take. Fixed, but the tests can't wait for minutes.
#[derive(Debug, Clone)]
pub struct Times {
    /// For sending a whole request
    pub request: Duration,
    /// How long a listener may take nothing
    pub idle: Duration,
    /// Between looks at whether a listener still takes something and its key still exists
    pub look: Duration,
    /// For finishing what is under way when told to stop
    pub goodbye: Duration,
    /// How long a ticket works
    pub ticket: Duration,
}

impl Default for Times {
    fn default() -> Times {
        Times {
            request: Duration::from_secs(10),
            idle: Duration::from_secs(5 * 60),
            look: Duration::from_secs(1),
            goodbye: Duration::from_secs(3),
            ticket: Duration::from_secs(6 * 60 * 60),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(name: &'static str, value: &'static str) -> Result<Settings, String> {
        Settings::read(|asked| (asked == name).then(|| value.into()))
    }

    #[test]
    fn everything_has_a_value_already() {
        assert_eq!(Settings::read(|_| None), Ok(Settings::default()));
        assert_eq!(read("MAX_FINDS", ""), Ok(Settings::default()));
    }

    #[test]
    fn a_wrong_value_is_explained_in_one_line() {
        assert_eq!(read("MAX_FINDS", "2").unwrap().max_finds, 2);
        assert_eq!(read("MAX_WAITING", "0").unwrap().max_waiting, 0);
        assert_eq!(read("MAX_LISTENERS", "3").unwrap().max_listeners, 3);
        assert!(read("LOG", "debug").unwrap().debug);
        for (name, value) in [("MAX_FINDS", "0"), ("MAX_WAITING", "-1"), ("MAX_LISTENERS", "many\n"), ("LOG", "loud")] {
            let error = read(name, value).unwrap_err();
            assert!(error.contains(name) && error.lines().count() == 1, "{error}");
        }
    }
}
