# Feature 10: voice

**State:** built on 28 December 2026, not yet tried by the user. The checks are Claude's own and not yet agreed with the user. The parts are H3 and V1 in [`app.md`](app.md), and "Voice control" in the mock-up's spec.

| No. | Check | How |
| --- | --- | --- |
| V1.1 | Press the microphone and talk: the words show in the search field, a short silence ends it, and it does what typing the same would | tests, computer and phone |
| V1.2 | Without a speech model there is no microphone and nothing else changes. Once there is one, it shows within ten seconds, without a restart | test |
| V1.3 | A model that fails, or needs more than 15 seconds: listening stops, the header says so, and what was heard so far stays in the field | tests |
| V1.4 | When nothing is heard the header says so, and nothing is played or changed | test |
| V1.5 | Without your yes to the microphone the app says you can still type, and doesn't ask again | test |
| V1.6 | Answers to what you say are spoken if there is a voice on this computer, and otherwise only shown. What you type is answered in writing | test |
| V1.7 | The speech model gets the sound as it expects it | tests, and tried with whisper.cpp's server |

Not tried yet: a real voice with a real model. Here whisper.cpp's server ran with its own test model, which takes sound and answers but knows no words. The app's window (Tauri) with a microphone is untried too. On Linux its browser part often has no microphone.

## The choice of model

The spec leaves this open: on your own computer, or a service. It is a program you run yourself, whose address goes into the settings, such as whisper.cpp's server. Your voice stays on your computer, it costs nothing, it can be swapped, and the app needs no new package. The other side: you start that program yourself, and it needs a model file of about 150 MB for `base`.

The page never talks to the model itself. It hands the sound to the Rust side, which passes it on. Agents only ever get words.

## Choices the mock-up doesn't show

- The settings have a section "Talking to the app" for the address.
- A silence of 0.9 seconds ends a request, six seconds without a voice count as nothing heard, and 15 seconds is the longest request.
- The music goes far down while you talk and while an answer is spoken. The volume you chose stays.
- Pressing the microphone while it listens takes what you said until then. Pressing once more, or sending something you typed, lets go of it.
- The model is told the names of your artists, because names are what it gets wrong most.
- Only voices on this computer speak. Some browsers also offer voices that send every answer to a company, and those are left out.
