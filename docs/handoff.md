# Continuation notes

Last updated: 2026-11-02. This is a working handoff, not a second specification. Keep it focused on facts a new session might otherwise have to rediscover.

## Where things stand

The initial Windows app is implemented and was launched successfully. All seven real quotas, native resizing, pinning, and automatic refresh while minimized were verified. See [implementation.md](implementation.md) for the dated verification record, [design-direction.md](design-direction.md) for approved appearance, and [../README.md](../README.md) for build/test commands.

The user approved Ember and asked to start with a small implementation. On 2026-11-02 they requested visibility settings: a cog left of the pushpin opens a separate settings window with subscription and individual-limit toggles. Autostart, tray behavior, an installer, and later polishing remain future work. The user explicitly accepts web runtime RAM overhead and may consider a native renderer much later. The previously discussed 100–300 MB was an estimate, **not a measured footprint of this app**.

At this handoff the directory has no `.git` repository and no commits were authored. Lockfiles for npm and Cargo are present. Do not assume the release app is stopped: an ordinary non-debugging instance was left open for the user. Discover current processes; never reuse an old PID from chat.

## Code map

| File | Responsibility |
| --- | --- |
| `ui/index.html`, `ui/styles.css` | Real window, Ember styles, eight native resize handles |
| `ui/app.js` | DOM updates, quota events, native window controls |
| `ui/model.mjs` | Seven metric definitions/order, percentages, date formatting, stale/expired states |
| `ui/visibility.mjs` | Visibility selection and automatic native height calculations |
| `ui/settings.html`, `ui/settings.js` | Separate settings window, hierarchical visibility toggles, matching main-window labels |
| `src-tauri/src/settings.rs` | Saved boolean preferences, settings commands, owned settings window |
| `src-tauri/src/collectors.rs` | Client discovery, child processes, parsers, date normalization, parser tests |
| `src-tauri/src/model.rs` | Serialized state, preserving last success, retry delays, state tests |
| `src-tauri/src/lib.rs` | `get_snapshot`, independent Rust workers, events, orderly shutdown |
| `src-tauri/src/main.rs` | Desktop entry point and `--probe-once` diagnostic |
| `src-tauri/tauri.conf.json`, `src-tauri/capabilities/*.json` | Window constraints, embedded frontend, CSP, per-window native API permissions |
| `scripts/smoke-test.mjs` | Actual release-window test via WebView2 CDP |
| `scripts/bootstrap_agy.py` | Optional portable download of Google's official CLI, manifest SHA512 verification |

`docs/mockups/ember-revised.html` records design iteration, but changes there do **not** change the app. `usage_probe.py` is the original proof; it is not called by Rust. Its Claude parser predates the inactive-session fix below. `docs/feasibility.md` is a historical research report: its early on-demand-only assessment is not the current refresh requirement. The user subsequently explicitly requested indefinite timed refresh.

## Provider gotchas

**Claude**

- Use the official `claude.exe` built-in `/usage` in print mode with JSON output. Safe mode, disabled tools, and an empty strict MCP configuration prevent loading project customizations. Helpers run in a neutral local app-data directory, not this project.
- The JSON wrapper must identify `local_command: "usage"`, zero turns, zero cost, and no error. Its `result` contains human-readable quota rows **and unrelated local-history recommendations**. Only parse/save the requested rows. Cost may be a JSON integer or floating zero; use numeric comparison.
- Crucial live case: an inactive session is exactly `Current session: 0% used` **with no reset suffix**. The parser preserves 100% remaining, null `resetsAt`, and the marker `Starts with your first message`. Only accept the reset-less case for the explicitly zero-used five-hour session. The user subsequently requested a shorter display: the UI now shows the reset time **if started now**, five elapsed hours from the current clock, using the normal local reset formatter. This rolling hypothetical is never written back as a real timestamp. Its tooltip explains `if started now`; real provider reset timestamps take precedence once the session starts.
- Dates can be `Nov 5, 10pm (Europe/Berlin)` or include minutes. Normalize hour-only clocks to `:00`; a naive datetime parser initially failed on `10pm` even while `1:10am` worked.
- Dates omit the year. The Rust parser uses the named IANA timezone and nearest occurrence within eight days, including adjacent years. Unknown date formats retain their text; do not silently assign the machine's timezone. Year rollover has a test.
- Reject `last-known` / `last known` / `rate limited` reports as fresh data. Preserve the old observation and its original age.
- The documented status-line interface can emit exact timestamps after an ordinary model response, but it is **not integrated into this app** and its live capture was not exercised. Minute precision is accepted; do not burn model usage to obtain more precision.

**Codex**

- Start an owned `codex app-server` child over stdio, send `initialize`, then `initialized`, then `account/rateLimits/read`. No conversation/thread/turn is required. Parse JSON lines while ignoring unrelated notifications; terminate only this owned child afterward.
- Prefer `rateLimitsByLimitId.codex`, with the compatible single-bucket fallback. Identify five-hour and weekly windows by `windowDurationMins` **300** and **10080**, not by the names `primary` and `secondary`.
- It returns **used** percentages and Unix seconds. Convert usage once with `100 - used`.

**Antigravity**

- The required CLI is **`agy.exe`**, not the Antigravity desktop executable or IDE launcher. Use `agy -p /usage --output-format json`. Require the local usage command, zero turns, and zero total tokens.
- Structured values live in `command.data.groups[].buckets[]`; do not scrape the rounded TSV in `response`.
- Exact observed bucket IDs: `gemini-5h` → `five_hour`, `gemini-weekly` → `seven_day`, `gemini-argon-wtu-weekly` → `argon_seven_day`.
- `remaining_fraction` is already **remaining**: multiply by 100, do not invert it. Resets are ISO timestamps. Argon is a distinct quota on this paid Pro account.
- `.tools/agy.exe` is ignored and is not bundled with the app. The current build has a workspace fallback compiled from `CARGO_MANIFEST_DIR`; a relocated executable on another machine needs installed `agy` or `agy.exe` beside the app. Optional binary-path environment overrides are documented in README.
- The first parser currently requires all requested windows per provider. A future plan/model change that removes Argon may require deliberate per-metric degradation rather than treating the whole provider as failed.
- **Console flashes (2026-11-04 investigation).** agy's background updater (`agy --bg-updater`) runs `agy --version` in its own new console. That child is not under our hidden-console flag, so a black console window flashes on screen. Observed about every 15 minutes while Antigravity polls. Peter Meter's own spawns already pass `CREATE_NO_WINDOW`; the flash comes from the grandchild that agy starts.
- **Applied fix:** `client_command` sets `AGY_CLI_DISABLE_AUTO_UPDATE=1` for Antigravity only. The string is in the binary next to `failed to check for update`, and it is the only candidate found; I did not confirm it in any official documentation. The live effect is **not yet verified**: the updater is rate-limited, so confirming it needs a watched run of about 30 minutes.
- **Subscription gate (all providers):** while a subscription is unticked, its worker launches no helper at all; settings are re-checked each second and polling resumes immediately on re-tick. This is an explicit user decision, which overrides the earlier "hidden providers keep polling" design. It also limits the console-flash exposure of Antigravity, but the env-var fix above remains the real cure for the updater.
- Diagnosis method that worked: a WMI `__InstanceCreationEvent` watcher on `Win32_Process`, logging PID, parent PID, and command line. Process chains showed the parent of every console child. Note that cmd windows also appear from the Claude Code shell wrapper that runs this agent's tool calls. Those are not from Peter Meter.

## Runtime and UI contracts

- One worker per provider; initial starts staggered 1.5 seconds. Next successful check is **60 seconds after completion**, not fixed wall-clock cadence. Failures back off 60/120/240/480/900 seconds. No overlap within a provider. Helpers time out after 30 seconds and output is capped at 4 MiB.
- Last successful quota observations live in memory only. Visibility and appearance preferences alone are saved to `settings.json` in Tauri's `app_config_dir` (`%APPDATA%/com.mircowuffwuff.peter-meter/` on Windows). No quota payloads or credentials are persisted by settings. WebView2 still has its normal local runtime profile/cache.
- The saved visibility object also contains booleans `hideSubscriptionLabelsWhenStacked` and `showUsageUsed`, both defaulting to false when loading older files. Iterate the three known provider IDs when handling subscriptions; not every top-level settings field is a provider. Appearance uses `set_stacked_labels_hidden` and `set_show_usage_used`, with the same locked/atomic save path and `visibility-changed` event as quota visibility. CSS hides `.plan` only when both `.stacked` and `.hide-stacked-subscription-labels` apply, retaining provider headings and all metrics. The owned settings window is now 320 × 500 logical pixels to fit both options.
- Used mode is display-only: all Rust snapshots still hold `remainingPercent`. `displayPercent` validates the raw number before computing its complement; `renderProvider` uses that same result for percentage text, bar fill, and accessible meter value. Tooltips/meter/app labels say used or remaining. Preference changes rerender every metric immediately, including hidden ones, with no new collection. Preserve the expiry check before conversion so unknown/expired values never become invented 100% usage.
- The settings window is owned by the main window and uses a separate capability file. `open_settings` must stay asynchronous: creating WebView2 in a synchronous Windows UI-thread command can deadlock. Reopening focuses the existing settings window. Main-window close explicitly requests application exit, even with settings open, through the existing worker cancellation path.
- Provider switches preserve child selections. A provider row vanishes when disabled or when all its child limits are off. Bars use equal columns for visible limits; native height and minimum height follow visible row count. All-off leaves a 96-pixel window with the cog accessible. Unticked subscriptions are not polled (see the subscription gate under Antigravity); their collection resumes as soon as they are ticked again.
- A tall enough window switches to `.stacked`: one full-width bar per visible limit. `updateLayout` briefly tries that layout, places reset nodes in metric headers when their text fits, then sums actual intrinsic heights, padding, and gaps. If the column will not fit, it restores side-by-side bars and reset text below them. Stack spacing is independent of the existing 255/350-pixel height rules to prevent layout reversal while growing the window. Provider flex bases include headings and all visible metrics before distributing extra height.
- Reset nodes can move between `.metric-head` and `.metric` without duplicating text or breaking the existing quota element references. A long reset message wraps below its bar and contributes to the required stacked height. Layout runs via one queued animation frame after actual window-size, visibility, font readiness, or display-data changes, with no continuous rendering loop.
- Settings labels share `PROVIDERS` definitions; initial label mode comes from main logical width and subsequent mode changes arrive via `main-labels-changed`. The CSS compact threshold is the 390-pixel container content width (392-pixel outer logical width including borders).
- Subscribe to `quota-updated` before reading the initial snapshot, to avoid losing a fast first response. Canonical provider IDs identify state; do not rely on the alphabetical order of Rust's map. Payloads use camelCase and Unix **seconds**; JavaScript dates require milliseconds.
- Backend scheduling is independent of the frontend's 30-second stale/expiry display check. Keep it that way when minimizing or changing rendering.
- An expired observation is not evidence of a refill. The UI shows a dash and `Refreshing…` until a fresh response. Errors retain old values and mark the provider stale; do not relabel old data as freshly fetched.
- Closing triggers cancellation and joins the quota workers before exit. Owned helpers use `kill_on_drop`; preserve this when refactoring.
- The UI uses `window.__TAURI__` and local embedded files, with no bundler. Window APIs also require permissions in `capabilities/main.json`. A missing permission can look like a broken button despite correct frontend code.
- Logos are SVG **alpha masks** colored by the same CSS variable as the bars: Claude copper, Codex gold, Antigravity olive. Do not restore original brand green or Gemini's rainbow gradient. Asset provenance/licenses are recorded and embedded.
- Dimensions are logical pixels. At the tested Windows 150% scaling, a 500 × 300 window screenshot is 750 × 450 physical pixels. That is expected, not a layout defect.
- The main minimum width is now **224 logical pixels** (336 physical at 150%), in both layouts. It must agree in `tauri.conf.json` and `MIN_WINDOW_WIDTH` in `ui/visibility.mjs`; a test checks that contract. Do not restore the former 320 floor inside `applyVisibility`.
- `minimumHeightForRows` reserves a 280-pixel full-row height when outer width is ≤280, otherwise 220; existing visible-row scaling still applies. The corresponding CSS query is ≤278 because the window border consumes two pixels. Width-driven native constraints are serialized on `visibilityQueue` with visibility changes, and cache the last minimum to avoid repeated native IPC. Narrow columns wrap labels/reset text and reduce percentage/control widths; stacked fit measurement remains unchanged. The native test checks 224 × 280 columns, 224 × 600 stacked, and width preservation across provider toggles.

## Build and test pitfalls

- Run `npm run build` to refresh the embedded frontend in the release executable. Opening an old executable after editing CSS will show old assets. `npm run dev` watches `ui/` via `additionalWatchFolders`.
- The release executable is `src-tauri/target/release/peter-meter.exe`. Windows locks a running executable; close the relevant instance before replacing it. Never kill all Claude/Codex/Antigravity processes as a shortcut.
- Release optimization/LTO took about a minute for incremental builds here; an initial release build took about two minutes. Lack of new log lines during linking was normal. Preserve both lockfiles; Tauri CLI 2.12.4 and Rust crate 2.12.5 were tested together and need not have identical patch numbers.
- Standard checks: `cargo test --manifest-path src-tauri/Cargo.toml`, `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check`, `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`, and `npm test`. Initial implementation: ten Rust and seven frontend tests passed.
- `npm run test:desktop` launches **a real release app**, uses installed WebView2 through `playwright-core` (no browser download), and reads real quotas. Allow roughly 70 seconds for a complete minimized refresh cycle. Avoid needless repeated live reads or leaving duplicate test instances polling.
- Important test trap: an async `waitForFunction` predicate gave a premature success in this setup. The current test listens for events, waits on a **synchronous** predicate, and separately checks newer Rust observation timestamps. Preserve that verification; a quick apparent pass is not evidence of a 60-second cycle.
- Likewise, a Playwright `click()` does not await the async pin handler. Wait for `aria-pressed` to settle before checking the native always-on-top state.
- WebView2's debugging endpoint may become ready before the main page navigates to `tauri.localhost`; wait for the page too. Closing the main window can destroy its IPC context before `page.evaluate(close)` resolves; only tolerate the specific closed-context error, then verify that the process actually exits.
- Responsive layout now settles in a queued animation frame after the resize observer. Geometry assertions must wait for that pass after native dimensions change. At 150% Windows scaling, odd logical sizes can round to a neighboring physical pixel, so boundary-size checks allow one logical pixel instead of waiting forever for an unrepresentable exact size.
- The Computer Use native pipe was unavailable after retries/reset. The project CDP smoke test was the working verification route. Its debugging port/profile are process-local test settings; do not enable debugging globally or in normal launches.
- Screenshots, `smoke-results.json`, and accumulated `smoke-profile-*` directories are under ignored `.local/`. They are local test artifacts, not fixtures or guaranteed available in a fresh checkout.
- Windows PowerShell's defaults can mangle non-ASCII text in piped inline Python or console output. Prefer literal UTF-8 patches/files. A corrupted middle dot in displayed CLI output does not prove the actual UTF-8 JSON/parser is broken.

## Known limits; do not accidentally promise more

Only the explicit provider output formats above have live coverage. There is no provider-issued guarantee for perpetual polling or general ToS certification; the implementation uses the authorized official-client route with backoff. Existing account sign-in is a dependency, not an app login flow. No installer, universal portable client bundle, multi-hour soak test, or measured RAM budget has been delivered. The minimized refresh cycle was tested; physical sleep/resume was not separately exercised. Follow the next user request rather than expanding scope to fill this list.
