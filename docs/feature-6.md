# Feature 6: agents

**State:** being built since 28 December 2026. The checks are Claude's own and not yet agreed with the user. The rules are A1 to A4, X9 and X11 in [`app.md`](app.md), and "An MCP server, so an agent can use the whole app" in the mock-up's spec.

It comes in three parts: the missing tools, the MCP server, and the settings with Claude.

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
| K1 | With your key for Claude, loose requests go to Claude, with the same tools. Without one, or without internet, everything else works as before | tests, and once with a real key |
| K2 | The key for Claude never reaches the page and is never shown again | test |

`rename_cluster` comes with feature 8, `save_playlist` when there is a music account.

## Tried with others' programs

On 28 December 2026, with the real server and page (`app/web`):

- MCP's own client (`@modelcontextprotocol/client` 2.6.0) finds and uses the tools, with version 2026-07-28 and with 2025-11-25.
- MCP's own test program (`@modelcontextprotocol/conformance` 0.2.0): every check that fits this server passes. The others need made-up test tools, or lists of prompts and resources, which the app doesn't have. The program can't send a key, so a small go-between added it.

Not tried yet: an agent such as Claude Code using it, and the window's own port (7413).

## The settings, which the mock-up doesn't show

Chosen by Claude and to be looked at by the user:

- "Settings" is the last button beside Clusters and Effects, and in the phone's menu. It opens over the galaxy like an artist's page.
- From top to bottom: volume, other agents, your music server, going back to an earlier day.
- A new key is shown until the settings are closed. The key of the music server is never shown. For another address it has to be typed again, so it can't go to a wrong server.
- Going back brings back your artists, queue, server and choices of that day, not downloads or corrections. The page or window then starts again. "undo going back" brings back what was there before.
- An agent can't use the settings, except for the volume: who comes in is yours to decide.

The speech model comes with feature 10.
