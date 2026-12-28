# Decisions and their reasons

- 25 December 2026: the real app is built in **Rust**. The user's choice. The earlier idea, a view inside Timbre, is dropped, because Timbre isn't a Rust app.
- 25 December 2026: it is for **listening, exploring and asking** alike, so it is a player of its own. The user's choice.
- 26 December 2026: no date as a time budget, but a stop to decide after feature 3. The user's choice.
- 26 December 2026: playback gets **an engine of its own in Rust, combining RustyPipe with parts of Timbre's engine**. The user's choice. RustyPipe alone found streams through only 1 of its 6 routes to YouTube, and its last release was in April 2025. Both are GPL-3.0, which matters if the app is shared.
- 26 December 2026: **downloads** of songs and albums, to play without internet, are a must-have and feature 5. The user's choice.
- 28 December 2026: the playback engine also becomes **a small program on the user's own server**, in Rust and in Docker, "for generalisation purposes". The user's choice. Several apps can then share one engine, and a change at YouTube is repaired in one place. Music Galaxy keeps the engine inside too, so a server that is off never stops the music; that was Claude's proposal, approved with `spec.md` the same day. The brief is unchanged.
- 28 December 2026: the engine server runs **on the user's Windows PC, in WSL's Ubuntu**. The user's choice. It works only while that PC is on; what else that means is in `spec.md`, under "In Docker".
- 28 December 2026: the user asked for the full app, matching the mock-up exactly. That approves the mock-up in this repository as the design; the gaps it leaves are listed in `app.md`.
- 28 December 2026: the app is built with **Tauri**, with the mock-up's own screens, **for Windows and Linux**. The user's choice. The same code draws the app and the mock-up, so they can match.
- 28 December 2026: the app can also be opened **as a web page**, served from Docker in Ubuntu on the user's PC (`app/web`). The user's wish: "just have it as a web server". It has the same screens and the same Rust code as the window, so nothing is built twice. Whether the window stays is not decided; it is still there. Only that PC can open the page, because there is no sign-in.
- 28 December 2026: free conversation goes to **Claude Code in the background**, as designed in the user's Feature-stack, and not to Claude's API with a key. The user's choice. It uses their own sign-in and needs no new package. In Docker it has a container of its own, so it sees none of their files; that was Claude's choice.
- 28 December 2026: the **Artists / Whole sky button** is back. The mock-up shows it, but its list said to remove it. The user missed it in the app.
