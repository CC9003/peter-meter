# Peter Meter — agent instructions

Read [docs/handoff.md](docs/handoff.md) before changing the app. It captures the non-obvious provider behavior, test pitfalls, and remaining limitations. Use [README.md](README.md) for commands and [docs/design-direction.md](docs/design-direction.md) for the approved UI.

## Scope and product decisions

- This is a small Windows desktop widget: Tauri, Rust backend, plain HTML/CSS/JavaScript. Keep additions proportional to the task.
- The running app is `ui/` plus `src-tauri/`. `docs/mockups/` and `usage_probe.py` are historical design/proof artifacts, not the production implementation.
- All enabled quotas must remain visible without scrolling, including all seven at 320 × 220 logical pixels when enabled. The minimum width is 224 logical pixels (336 physical pixels at 150% scaling); at widths up to 280, the three-row minimum height rises to 280. Both column and stacked layouts support the lower width. Visibility settings can reduce the minimum height with fewer provider rows. Percentages mean **remaining** by default; the optional used mode inverts displayed percentages and bars.
- Automatic refresh for as long as the app is running is explicitly authorized and required. Keep scheduling in Rust, including while minimized. Subscriptions that are unticked in settings are not polled at all (explicit user request, 2026-11-04); re-ticking resumes collection immediately. The user removed the manual refresh button and entire footer deliberately.
- Visibility settings are requested and implemented; autostart, tray integration, and an installer remain deferred until requested. The user accepted web runtime RAM overhead for rapid HTML/CSS iteration; no native-rendering rewrite is currently requested.

## Provider and implementation boundaries

- Use the unmodified official local clients and their usage-report interfaces. Never extract subscription tokens/cookies, replace these with private HTTP endpoints, or generate model turns to fetch usage.
- Preserve the zero-inference checks, per-provider backoff, bounded output, timeouts, stale-data handling, and cancellation of owned helpers on exit. Never kill an existing provider app or daemon to clean up our own worker.
- Preserve the approved labels, order, palette, and transparent accent-tinted logos. Full design decisions are in the linked design document.
- Keep production code independent of Python, Node, a frontend framework, and a production web server. Node and Playwright are development/test dependencies.
- Do not store whole provider payloads, session histories, or credentials in fixtures, logs, or handoff notes. `.local/` and `.tools/` are intentionally ignored.

## Verification and handoff

Run checks appropriate to the change; commands and the real-desktop test are in README. Documentation-only changes do not need a build. A release executable can be locked by a running instance; do not leave duplicate pollers running after tests.

When behavior, requirements, or a hard-won gotcha changes, update the existing relevant document rather than creating another overlapping report. Distinguish historical verification and estimates from fresh measurements.

## Commit attribution

For every commit authored, the exact attribution trailer below must be the **last line** of the commit message, with the actual model name and version substituted. Preserve the lowercase key, `Codex/` prefix, and email. Nothing may follow it.

```plaintext
co-authored-by: Codex/{model with version} <gpt@mircowuffwuff.com>
```

For example, only for that model: `co-authored-by: Codex/GPT 6.1 Sol <gpt@mircowuffwuff.com>`.
