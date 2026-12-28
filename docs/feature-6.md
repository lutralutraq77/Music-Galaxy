# Feature 6: agents

**State:** being built since 28 December 2026. The checks are Claude's own and not yet agreed with the user. The rules are A1 to A4, X9 and X11 in [`app.md`](app.md), and "An MCP server, so an agent can use the whole app" in the mock-up's spec.

It comes in four parts: the missing tools, the MCP server, the settings, and typing freely to Claude.

| No. | Check | How |
| --- | --- | --- |
| T1 | Everything a button does, a tool does too. A new button without a tool fails the test, unless it is named as an exception with its reason | test |
| T2 | An agent sees what a person sees: what plays, from where to where, what is next and why, what is open and picked, and how the switches are set | tests |
| T3 | A tool that can't do what was asked says why in plain words, and changes nothing | tests |
| E1 | The MCP server is off until it is switched on, and one switch turns it off again at once | test |
| E2 | Only this computer reaches it. Web pages are turned away, and so is every request without a valid key | tests |
| E3 | It speaks MCP version 2026-07-28, and 2025-11-25 for older agents | tests, and a real agent |
| E4 | When no page or window is open, the agent is told that | test |
| E5 | What you do wins over what an agent does at the same moment | test |
| E6 | Deleting a cluster waits for your yes in the app. The agent can't give it (with feature 8, as clusters don't work before) | test |
| E7 | Keys are made in the settings, shown once, kept only as a fingerprint, and can be taken back one by one | tests |
| X8, X9 | The settings hold the volume, who may come in, your music server and the way back to an earlier day. No key that was entered is shown again | tests |
| K1 | Once you switch it on, loose requests go to Claude Code, with the same tools. Switched off, signed out or without internet, everything else works as before | tests, and once with a real sign-in |
| K2 | Nothing is started or sent before it is switched on. Claude Code gets the app's tools for one question at a time, and no files, commands, web pages, settings or API keys | tests |
| K3 | A new request ends the one before. A song you choose meanwhile stays, and a cluster is only deleted with your yes in the app | tests |

`rename_cluster` comes with feature 8, `save_playlist` when there is a music account.

## Tried with others' programs

On 28 December 2026, with the real server and page (`app/web`):

- MCP's own client (`@modelcontextprotocol/client` 2.6.0) finds and uses the tools, with version 2026-07-28 and with 2025-11-25.
- MCP's own test program (`@modelcontextprotocol/conformance` 0.2.0): every check that fits this server passes. The others need made-up test tools, or lists of prompts and resources, which the app doesn't have. The program can't send a key, so a small go-between added it.

Claude Code 2.1.358 finds and uses the tools too (see below). Not tried yet: the window's own port (7413).

## The settings, which the mock-up doesn't show

Chosen by Claude and to be looked at by the user:

- "Settings" is the last button beside Clusters and Effects, and in the phone's menu. It opens over the galaxy like an artist's page.
- From top to bottom: volume, other agents, your music server, going back to an earlier day.
- A new key is shown until the settings are closed. The key of the music server is never shown. For another address it has to be typed again, so it can't go to a wrong server.
- Going back brings back your artists, queue, server and choices of that day, not downloads or corrections. The page or window then starts again. "undo going back" brings back what was there before.
- An agent can't use the settings, except for the volume: who comes in is yours to decide.

The speech model comes with feature 10.

## Typing freely to Claude

Asked for by the user on 28 December 2026: "make it so it can use background Claude code as designed in my feature stack repo". Claude read "it" as this app. It takes the place of a key for Claude's API and of Anthropic's Rust package.

What comes from Feature-stack: Claude's own program is started in the background for each question, with your own sign-in and with every API key taken out, so your plan is used (`subscription-chat`). It gets a small tool server and none of its own tools (`agent-runner`). As that says too, this is for your own use, not for an app that serves other people.

How it works, in `app/core/src/claude.rs`:

- The page hands in the question. A helper asks for it, starts `claude -p` in an empty folder, and gives it an MCP address with a key that works for this one question. The tools run in the page that asked.
- In the window, and in the web page without Docker, the helper is part of the program and uses the Claude Code on the computer.
- With Docker, the helper and Claude Code are in a container of their own, which can't see your files. The helper asks the app for work, so it opens no port. `docker compose --profile claude up -d --build` starts it, and the sign-in stays in the volume `claude-home`.
- It uses the newest Sonnet with little thinking, as an answer should come quickly. A question ends after two minutes, or when Claude Code counts a dollar. That count isn't what you pay.
- Claude is only asked what the app doesn't understand by itself, or what you send with "ask the agent".

Tried on 28 December 2026 with the real program (2.1.358) in its container, and a stand-in for Claude's side of the internet: it found all 29 tools, used one, and its answer was on the page about 0.4 s after the question, so the rest of the wait will be Claude's own. The helper takes 2 MB while idle, and Claude Code about 110 MB while it answers. The sign-in starts in the container and asks for the code from the browser. Not tried: a real sign-in, so also not how good the answers are, and the window on Windows.

Chosen by Claude, as the mock-up doesn't show it: "Claude" is the first part of the settings after the volume. It says what is missing, with the command to type, and notices by itself once that is done.

Since the evening of 28 December 2026, after the user wrote "can you improve the agnetic intraction it doesnt seem to be working" (Claude was switched off and not signed in, and the page didn't say so):

- You sign in on the page: "Sign in" in the settings starts Claude Code's own sign-in, links to Claude's page and takes the code it shows. The code goes to Claude Code and is kept nowhere else.
- When you ask for something that needs Claude and it isn't there, a button "Set up Claude" stands beside the answer.
- Without Claude, the app itself now understands "something like Björk", "play some jazz", "more like this", "what's playing", "tell me about Björk", "recommend something" and "help". With Claude, all but "what's playing" go to Claude, who can choose better.

Tried with the real program (2.1.358): it gives the address and turns down a made-up code. Signing in with a real account is up to the user.

The see-through box, asked for by the user the same evening ("add a little see through box that appears that isnt too invasive that shows you what the agent is thinking and what it suggests", "make it optional in settings"):

- It comes when you ask for something that has to be thought about, and says what the agent is doing. With Claude, it is Claude's own sentence on how it reads the wish, through the tool `think_aloud`, with up to three other artists who would fit. Without Claude, it shows who else was close.
- Pressing a name plays them. It goes by itself 6 seconds after the answer, or 25 when it suggests somebody, and stays while you use it. Closed, it stays away until you ask for something else.
- The settings switch it off. Then Claude isn't told about it either.

Chosen by Claude: it starts switched on, sits at the top right on a wide window and at the bottom left on a small one, and on a phone shows only names. It isn't shown over an open cluster or, on a small window, while albums, a route or a card about an artist are open.
