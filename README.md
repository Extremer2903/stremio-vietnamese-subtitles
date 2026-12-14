# stremio-vietnamese-subtitles

A [Stremio](https://www.stremio.com) subtitles addon that runs on the **Cloudflare Workers free plan** and returns
only Vietnamese subtitles whose timing has been cross-checked against the release that is actually playing.

> Built by a non-programmer. The owner (an ex-HR lead in Ho Chi Minh City) described the problem and acceptance
> criteria; a team of Grok Bots wrote, tested and reviewed the code. See [How it was built](#how-it-was-built).

## Why this exists

I want to help Vietnamese people access art-house and independent films more easily. This addon is free for
everyone and serves subtitles only, never video. Next on the roadmap is a free real-time subtitle app that
listens to the film's audio and translates it into Vietnamese as the film plays, targeting at least 80% of the
quality of human-translated subtitles.

## Problem

Free subtitle addons return many Vietnamese files for one title, but most are cut for a different release
(different edit, frame rate, or episode) and drift out of sync. Picking one blindly means subtitles that are
seconds late or early. Without listening to the audio, the best available evidence is agreement between
independent subtitle files.

## How it works

```mermaid
flowchart TD
  S[Stremio] -->|/subtitles/type/id/filename...| W[Worker]
  W --> A[4 free subtitle sources in parallel, 4 s timeout, KV cache 6 h]
  A --> F[Filter: wrong episode, machine-translated, rank by release-name match]
  F --> D[Download + parse each file in its own Worker invocation via service binding]
  D --> R[Rank: align cue-start sequences, find the consensus cut and timing class]
  R --> V[/s/token.vtt: UTF-8 WebVTT, shifted if needed, ads removed/]
  V --> S
```

1. Candidate discovery from public Stremio subtitle addons (OpenSubtitles v3 PRO, SubSense, VipTorrent,
   OpenSubtitles v3), cached in KV.
2. Files that name another episode or come from machine-translation sites are dropped; the top 12 Vietnamese and
   5 English files are kept, ordered by release-name match.
3. Each file is downloaded and parsed in its own invocation (each gets its own CPU budget on the free plan).
4. Ranking (`src/rank.js`, no audio): align every pair of cue-start sequences with a histogram of start-time
   differences, measured in 3 windows to detect drift. Files agreeing on the same cut form a consensus; a cut is
   trusted only with at least 2 independent subtitles or a hash match. Inside it, timing classes (±0.2 s) are voted
   and Vietnamese files are shifted to the winning class. Larger constant offsets are corrected and labelled as
   shifted.
5. `/s/<token>.vtt` serves the result as UTF-8 WebVTT with ad/watermark lines removed. Tokens are HMAC-signed, so the
   Worker is not an open proxy.

## Limits

- Consensus, not audio: if most files share one wrong timing, that timing wins.
- At least 2 usable files are needed for a title; a single file is never returned because it cannot be checked.
- Some subtitle hosts refuse requests from Workers; those files are skipped.
- Free-plan limits apply (10 ms CPU per invocation, KV write quota).

## Setup

1. `npm ci`
2. Copy `wrangler.toml.example` to `wrangler.toml`; create a KV namespace and put its id in (placeholder
   `<YOUR_KV_NAMESPACE_ID>`).
3. `npx wrangler secret put SECRET` (any long random string; used to sign subtitle tokens).
4. `npx wrangler deploy`, then add `https://<your-worker>.workers.dev/manifest.json` in Stremio.
5. Check `https://<your-worker>.workers.dev/health`: it answers `{"ok":true,...}`, or `503 SECRET not set` if step 3 was
   skipped.

Optional: `npx wrangler secret put DEBUG_KEY` (another random string) lets you add `?debug=<DEBUG_KEY>` to a
`/subtitles/...json` request to see which files were found, dropped and why. The signing `SECRET` is never used in
URLs.

## Tests

```bash
npm test        # release-name and subtitle parsing, Worker routes, and the whole pipeline on generated subtitles
npm run lint
```

`npm run test:full` also runs the ranking and end-to-end Worker tests. Those depend on real subtitle files with
audio-measured ground truth, which are not published here for copyright reasons, so you must supply your own
fixtures under `test/fixtures/`.

## How it was built

The owner does not write code. He directed Grok Bots in plain language: what the symptom is (subtitles out of
sync), the free-only hosting constraint, and what counts as correct. The bots built the pipeline, measured
subtitle timing against audio to calibrate the thresholds, wrote the tests, and reviewed each other's work.

## License

MIT. Subtitle files are served from third-party sources and remain the property of their authors.
