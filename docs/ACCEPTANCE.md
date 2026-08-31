# Acceptance — DSH Conversation Exporter

> **STATUS: V0.3 PRODUCT ACCEPTED — RELEASE PREPARATION**
> V0.3 baseline: released V0.2 `6487ce6af8d26687a43b7ba98a92af9fc5325122`.
>
> Accepted V0.3 implementation: `904a068bec1da3ebf0abec77726617bce5276e45`
>
> Accepted V0.2 implementation: `57571d00448f8a2bb387aa9cd3029283328eb36c`
>
> Human product acceptance covered real DSH sessions, readable title/filename behavior,
> transcript boundaries, malformed-fence protection, and Markdown/table/code/CJK export.
> V0.1 product and release accepted at `1c4c63a5823748e07ff87af71a1c16b16e1fa82b`.

## Core invariant

> Clean export contains exactly the human-authored conversation and the final assistant
> answers intended for a human-readable handoff — nothing else.

## Machine-testable criteria

All criteria are deterministic and runnable. Golden files are exact-string comparisons;
there is no tolerance for drift. `npm test` runs every case.

| # | Case | Fixture | PASS condition |
|---|---|---|---|
| A | Normal user → assistant chat (2 turns) | `test/fixtures/a-normal-chat.jsonl` | Output equals `test/golden/a-normal-chat.md` exactly |
| B | Plugin-injected / goal / skill-catalog `user/message`s mixed with a human turn; injection-only turn; header `cwd` present | `test/fixtures/b-injected.jsonl` | Only the human text and final answer render; injected texts, `cwd`, and the injection-only turn are absent |
| C | Multi-step agent turn: intermediate assistant text, tool call + result, reasoning, packed chunk row | `test/fixtures/c-multistep.jsonl` | Only the final step's text renders; intermediate text, tool name/arguments, reasoning text, and chunk fragments are absent |
| D | Markdown + fenced code blocks in both roles | `test/fixtures/d-markdown.jsonl` | Output equals `test/golden/d-markdown.md` exactly (fences preserved byte-for-byte) |
| E | Chinese / Unicode / emoji content | `test/fixtures/e-unicode.jsonl` | Output equals `test/golden/e-unicode.md` exactly |
| F | Interrupted turn (aborted, no response) + open turn at EOF (incomplete) | `test/fixtures/f-interrupted.jsonl` | Human messages render normally; NO assistant section is synthesized; the neutral marker `> Response incomplete.` follows each; equals `test/golden/f-interrupted.md` |
| G | Image block in human message; surface replacement event; unknown log-only events; unknown surface event | `test/fixtures/g-extras.jsonl` | Text-only output equals `test/golden/g-extras.md`; image counted in stats; unknown **surface** event raises `SessionFormatError` (asserted in `test/sessionlog.test.js`) |
| H | Image-only human turn (image block, no text) | `test/fixtures/h-image-only.jsonl` | A Human section renders with the neutral placeholder `[Image omitted]`; the turn never silently becomes Assistant-only; equals `test/golden/h-image-only.md` |
| I | Fallback title followed by provider title; literal `## Human` / `## Assistant`; Mermaid | `test/fixtures/i-readable-title.jsonl` | Latest valid provider title is the H1; role headings remain ordinary message content; Mermaid fence is unchanged; equals `test/golden/i-readable-title.md` |
| J | Sanitized V0.1 unclosed-fence failure followed by another turn; table/code/CJK | `test/fixtures/j-unterminated-fence.jsonl` | One matching closing fence is inserted before the next role boundary; the later turn, table, inline code, and CJK remain intact; equals `test/golden/j-unterminated-fence.md` |

V0.3 selective-turn acceptance (always on):

- Omitting `selection` produces the exact accepted full-session Markdown and keeps the
  existing client request body `{sessionId}` unchanged.
- Include/exclude selection can export one or multiple canonical turns; request order and
  duplicates cannot reorder or duplicate output; unselected turns never render.
- A selection carries the selector's turn count; the host rejects it if a newly appended
  turn makes the selector stale.
- The selected path reuses the existing title, readable filename, fence protection, and
  Markdown renderer, including Mermaid, code, table, CJK, incomplete, and image-only
  behavior.
- Zero selected turns is disabled in the client and refused with HTTP 400 by the host.
- The selector lists chronological turns with one checkbox per whole turn, defaults all
  turns selected, and provides Select all and Clear. It never offers independent role
  bubble selection or modifies the normal transcript.
- Selector responses contain only sequential opaque indexes and 180-character maximum
  previews derived from canonical Human/final-Assistant text. Tests prove injections,
  reasoning, tools/results, chunk text, paths, ids, raw logs, and runtime metadata absent.
- A 5,000-turn all-selected request stays constant-size; a 2,000-turn alternating
  selection uses a validated compact bitset and stays inside the unchanged 4 KiB request
  boundary; the selector body is scrollable.

Structural acceptance (always on):

- Header line with `version !== 0` → `SessionFormatError` (no partial output).
- Non-contiguous `seq` (including across packed chunk rows) → `SessionFormatError`.
- Append-origin surface event outside any turn bracket → `SessionFormatError`.
- Output contains no `usage`, `cwd`, ids, timestamps, or block vocabulary other than text.
- Canonical export data carries `sessionId`, nullable `title`, and conversation `entries`.
- English, Chinese, unsafe-character, empty-title, and no-title filenames follow
  `<sanitized-title>--<short-session-id>.md` with deterministic collision resistance.
- The Markdown H1 is the final usable `session/title`, or `DSH Conversation` when absent;
  no other provenance/session metadata is emitted.
- Balanced backtick/tilde fences, including a longer outer fence around nested backticks,
  remain byte-for-byte unchanged inside the message.

Production integration acceptance (always on):

- Package declares one DSH bundle patch and one Web client entry; installing the bundle
  composes one `conversation-exporter` row without editing DSH or global configuration.
- Host registers strict `conversationExporter/export` and `conversationExporter/turns`
  Remote methods whose receiver is DSH's authoritative `agent` Context. Neither method
  has a caller-supplied session-identity parameter.
- Before reading, the Host requires the Context's exact Agent object to remain the live
  `agents.get(agent.id)` entry, then snapshots only `agent.session.header/events` into the
  accepted `extract → render` core (no JSONL production hop).
- A different, missing, or stale Agent Context returns no previews, Markdown, identity,
  conversation content, or operational detail. Business rejections expose only stable
  safe codes; client carrier failures become generic copy.
- Client registers one additive contribution containing **Export Chat** and
  **Select turns…** in `conversation.session.header.utilities`; it does not replace or
  intercept **Session log**.
- Client binds each slot contribution through `ctx.sessions.scope(sessionId)` and calls the
  resulting scoped Remote with `{}` or the compact selection model only. The session id is
  carried by DSH's Context binding, not plugin request data. Both paths create a Markdown
  Blob, download the Host-validated filename, and revoke the object URL.
- Concurrent views bind independent scoped Remotes, and a reply from a view that has
  navigated to another session cannot start a download.
- Production tests re-run the accepted normal, image-only, and incomplete-turn behavior
  against an Agent-Session-shaped snapshot, plus host/client selection and isolation tests.

## Verification commands

```bash
npm test                    # A–J + production + structural cases: node --test test/
npm run check               # syntax-check every JS file (node --check)
npm pack --dry-run          # installable artifact contains host, client, and bundle patch
node src/cli.js test/fixtures/a-normal-chat.jsonl   # smoke: CLI round-trip
```

Optional isolated live check (privacy-preserving, disposable DSH home):

```bash
DSH_V03_HOME="$(mktemp -d)"
DSH_HOME="$DSH_V03_HOME" dsh plugin --profile web add .
DSH_HOME="$DSH_V03_HOME" dsh web
```

## Exact-SHA acceptance

V0.3 product acceptance applies to implementation commit
`904a068bec1da3ebf0abec77726617bce5276e45`. On a separate MacBook with real DSH
sessions, human acceptance passed the existing full export, the Select turns UI,
non-adjacent whole-turn selection, chronological selected output with unselected turns
omitted, the accepted title/filename/Markdown behavior, and confirmation that the
official Session Log remained unchanged. A later commit that changes only documentation
and release metadata may prepare that implementation for publication, but any code,
fixture, golden, or client artifact change invalidates acceptance and requires the full
suite and manual product checks to be repeated.

V0.2 product acceptance applies to implementation commit
`57571d00448f8a2bb387aa9cd3029283328eb36c`. It passed deterministic acceptance and real
DSH manual testing of the readable heading and filename, distinct transcript boundaries,
unterminated-fence protection, and Markdown/table/code/CJK content. A later commit that
changes only documentation and release metadata may prepare that implementation for
publication, but any later code, fixture, or golden change invalidates acceptance and
requires the full suite and human product checks to be repeated.

V0.1 product and release acceptance applies to implementation commit
`1c4c63a5823748e07ff87af71a1c16b16e1fa82b`. It passed automated acceptance, real DSH
manual smoke testing, and independent release review (`V0_1_RELEASE_ACCEPTED`). Any later
code, fixture, or golden change invalidates that acceptance; the full verification suite
must be re-run and the new SHA recorded. A failing test may never be weakened or deleted
to obtain PASS (see `docs/AI_OPERATING_CONTRACT.md`).
