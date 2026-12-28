//! Turns what you say into words (V1). The speech model is a program of its own, such as whisper.cpp's server, at an
//! address you filled in. When it is slow, crashes or isn't there, nothing else in the app notices.

use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::{listen, Sorry};

/// How many samples there are in a second of what you said.
const RATE: u32 = 16_000;
/// The page stops listening long before this.
const LONGEST: usize = RATE as usize * 30;

/// What you said.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Spoken {
    /// One channel, 16,000 a second
    pub samples: Vec<i16>,
    /// Names you may have said, as models rarely know how artists are spelled
    pub names: Vec<String>,
}

/// The way to the speech model.
pub(crate) struct Ears {
    http: reqwest::Client,
    patience: Duration,
}

impl Ears {
    pub(crate) fn new(patience: Duration) -> Result<Ears, reqwest::Error> {
        // Straight to the model: nobody in between may get the sound of your voice
        let http = reqwest::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none()).connect_timeout(Duration::from_secs(2)).build()?;
        Ok(Ears { http, patience })
    }

    /// Whether something answers at the model's address.
    pub(crate) async fn ready(&self, address: &str) -> bool {
        let Ok(mut url) = reqwest::Url::parse(address) else { return false };
        url.set_path("/");
        let answer = self.http.get(url).timeout(Duration::from_secs(3)).send().await;
        answer.is_ok_and(|answer| !answer.status().is_server_error())
    }

    /// The words, or nothing if there were none.
    pub(crate) async fn words(&self, address: &str, spoken: &Spoken) -> Result<String, Sorry> {
        #[derive(Deserialize)]
        struct Heard {
            text: String,
        }
        if spoken.samples.len() > LONGEST {
            return Err(Sorry::NotNow);
        }
        let mut url = reqwest::Url::parse(address).map_err(|_| Sorry::NotNow)?;
        if url.path() == "/" {
            // Where whisper.cpp's server listens. Others need their whole address filled in
            url.set_path("/inference");
        }
        let mark = listen::secret().map_err(|_| Sorry::NotNow)?;
        let question = self.http.post(url).header("Content-Type", format!("multipart/form-data; boundary={mark}")).body(form(spoken, &mark));
        let answer = question.timeout(self.patience).send().await.and_then(reqwest::Response::error_for_status).map_err(|_| Sorry::NotNow)?;
        let heard: Heard = answer.json().await.map_err(|_| Sorry::NotNow)?;
        Ok(only_words(&heard.text))
    }
}

/// The address without spaces around it, or nothing if it can't be one.
pub(crate) fn tidy(address: &str) -> Option<String> {
    let url = reqwest::Url::parse(address.trim()).ok()?;
    let plain = url.query().is_none() && url.fragment().is_none() && url.username().is_empty() && url.password().is_none();
    (plain && ["http", "https"].contains(&url.scheme())).then(|| url.into())
}

/// The form that whisper.cpp's server and OpenAI's way of asking have in common.
fn form(spoken: &Spoken, mark: &str) -> Vec<u8> {
    let names: Vec<String> = spoken.names.iter().take(30).map(|name| name.chars().filter(|letter| !letter.is_control()).take(60).collect()).collect();
    let mut form = Vec::new();
    for (name, value) in [("response_format", "json"), ("model", "whisper-1"), ("temperature", "0"), ("prompt", &names.join(", "))] {
        form.extend(format!("--{mark}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n").into_bytes());
    }
    form.extend(format!("--{mark}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"spoken.wav\"\r\nContent-Type: audio/wav\r\n\r\n").into_bytes());
    form.extend(wav(&spoken.samples));
    form.extend(format!("\r\n--{mark}--\r\n").into_bytes());
    form
}

fn wav(samples: &[i16]) -> Vec<u8> {
    let size = samples.len() as u32 * 2;
    let mut file = Vec::with_capacity(44 + size as usize);
    file.extend(b"RIFF");
    file.extend((36 + size).to_le_bytes());
    file.extend(b"WAVEfmt ");
    file.extend(16u32.to_le_bytes());
    // Plain samples, one channel
    file.extend(1u16.to_le_bytes());
    file.extend(1u16.to_le_bytes());
    file.extend(RATE.to_le_bytes());
    file.extend((RATE * 2).to_le_bytes());
    file.extend(2u16.to_le_bytes());
    file.extend(16u16.to_le_bytes());
    file.extend(b"data");
    file.extend(size.to_le_bytes());
    file.extend(samples.iter().flat_map(|sample| sample.to_le_bytes()));
    file
}

/// Without remarks such as "[BLANK_AUDIO]" and "(music playing)", and without the full stop of a sentence.
fn only_words(text: &str) -> String {
    let mut deep = 0u32;
    let mut words = String::new();
    for letter in text.chars() {
        match letter {
            '[' | '(' => deep += 1,
            ']' | ')' => deep = deep.saturating_sub(1),
            '♪' => {}
            _ if deep == 0 => words.push(letter),
            _ => {}
        }
    }
    let words = words.split_whitespace().collect::<Vec<_>>().join(" ");
    words.trim_end_matches(['.', ',', '…']).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remarks_are_not_words() {
        for (text, words) in [(" Play Radiohead.\n", "Play Radiohead"), ("[BLANK_AUDIO]", ""), (" (music playing)\n ♪", ""), ("What's  playing?", "What's playing?"), ("Play [Music] Poppy", "Play Poppy"), ("...", "")] {
            assert_eq!(only_words(text), words, "{text}");
        }
    }

    #[test]
    fn an_address_may_have_a_path_but_no_secrets() {
        assert_eq!(tidy(" http://localhost:8080 ").as_deref(), Some("http://localhost:8080/"));
        assert_eq!(tidy("https://ears.example/v1/audio/transcriptions").as_deref(), Some("https://ears.example/v1/audio/transcriptions"));
        for wrong in ["", "localhost:8080", "ftp://localhost", "http://me:secret@localhost/", "http://localhost/?key=1"] {
            assert_eq!(tidy(wrong), None, "{wrong}");
        }
    }
}
