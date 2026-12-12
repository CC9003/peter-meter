> [!NOTE]
> this readme is pure, unreadable slop. sorry about that! i did not find the time to write it up myself yet.

# peter meter

A small Windows subscription usage widget built with Tauri, a Rust backend, and plain HTML/CSS/JavaScript. The Ember interface shows all seven requested quotas without scrolling.

For continuing development, start with [AGENTS.md](AGENTS.md) and the focused [session handoff](docs/handoff.md).

**Feasibility: all seven requested metrics were retrieved from the signed-in official clients on this machine on 2026-10-31.** See [the evidence and terms assessment](docs/feasibility.md).

## Run the desktop app

After building, open `src-tauri/target/release/peter-meter.exe`. No Python or Node runtime is needed to run the desktop executable. Microsoft WebView2 and the signed-in official Claude Code, Codex, and Antigravity (`agy`) clients must be installed.

With all subscriptions visible, the window starts at 500 × 300 logical pixels. Its minimum width is 224 logical pixels—336 physical pixels at 150% Windows scaling—in both multi-column and stacked layouts. At widths up to 280 logical pixels, the three-row minimum height is 280 to leave room for wrapped labels and reset messages; wider windows still support 320 × 220. Hiding subscriptions reduces its height and minimum height automatically. Drag the title bar to move it, drag any edge/corner to resize it, and use the pushpin to toggle always-on-top. Closing it exits the app and cancels its quota workers. Minimizing keeps automatic refresh running.

Make the window tall enough to fit the visible limits vertically and every bar switches to a single full-width column. Each stacked bar puts its reset time just left of the percentage, on the same line as the limit label. Longer reset messages stay below their bars when needed. Reducing the height restores side-by-side bars; the switch also accounts for limits hidden in settings.

Quotas refresh every 60 seconds after each successful check. Provider failures back off independently to 1, 2, 4, 8, then at most 15 minutes. Failed checks retain the previous successful values and mark that provider stale. Expired observations show `Refreshing…` until a fresh quota arrives, without assuming the quota has refilled. Hover a provider group for the last check, next check, and any error.

Percentages mean **remaining** by default. Enable **Settings → Appearance → Show usage used** to show used percentages and bar fills for every limit instead. This choice applies immediately and is saved between launches. Weekly resets use local weekday and 24-hour time. For an unstarted Claude session, the reset label shows five hours from now—the hypothetical reset if you started now, explained on hover. It advances with the clock until Claude reports an actual reset time.

The cog to the left of the pushpin opens a small settings window. Toggle entire subscriptions or individual limits; changes apply immediately and are saved between launches. Turning a subscription off preserves its individual limit choices. The window automatically shrinks or expands as provider rows disappear or return, and visible bars share their row's full width. Settings use the same full or compact limit labels currently shown in the widget. Hiding every limit leaves the cog accessible.

Under Appearance, **Hide subscription labels when stacked** is enabled by default to hide plan names such as Claude Pro only in the one-column layout. Provider names stay visible, and plan names return when the bars switch back to columns. This option is saved between launches. New settings enable every subscription and its five-hour and weekly limits, with Argon hidden by default. Existing saved choices are preserved.

**Settings → Appearance → Jolly theme** (on by default) switches between a snowy holiday look and the original Ember look.

Visibility and appearance preferences are stored in `settings.json` under the app's Windows configuration directory (`%APPDATA%/com.mircowuffwuff.peter-meter/`). Hiding limits changes their display; automatic quota collection continues for ticked subscriptions only; an unticked subscription's client is not launched at all. Autostart, tray integration, and an installer remain deferred. This project does not extract credentials, call private quota endpoints, or generate model work for its reads. Each provider's unmodified client handles its own authentication.

### Build and develop

Requires Node.js, Rust with the MSVC toolchain, and Microsoft C++ Build Tools. See [Tauri's Windows prerequisites](https://v2.tauri.app/start/prerequisites/).

```powershell
npm ci
npm run dev
npm run build
```

The frontend is in `ui/`; there is no frontend framework, bundler, or production web server. The executable embeds these files. Quota collection and scheduling live in `src-tauri/src/`.

The Rust backend finds native `.exe` clients on PATH and checks standard per-user install locations. For the current workspace, it also finds the verified portable Antigravity CLI in `.tools/agy.exe`. You can reproduce that download with `python scripts/bootstrap_agy.py`, or install `agy` normally. A portable `agy.exe` alongside Peter Meter is also supported. The clients are not bundled into the app.

For diagnostic launches, `PETER_METER_CLAUDE`, `PETER_METER_CODEX`, and `PETER_METER_ANTIGRAVITY` can optionally name full paths to the official binaries. No credential values are needed. The only helper file written by the app is an empty MCP configuration under `%LOCALAPPDATA%/PeterMeter/helpers/`.

### Checks

```powershell
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
npm test
```

Rust tests cover parsing, zero-inference reports, inactive sessions, timezone/year rollover, preserving last-known values, backoff, and settings choices. Frontend tests cover metric identity/order, percentages, weekday formatting, expiry, stale states, visibility, and automatic height calculations.

After building, test the actual Windows WebView2 app with:

```powershell
npm run test:desktop
```

This test uses a temporary app-specific WebView2 profile and debugging port for the test process only. It checks live quota collection, compact/default/roomy and tall stacked layouts, reset placement and long-message wrapping, pinning, the native settings window and visibility layout, and a complete automatic refresh while minimized. It restores prior visibility preferences and closes its test instance afterward, including checking shutdown with settings still open. Screenshots and results stay under the ignored `.local/` directory. Normal app launches do not enable remote debugging.

The collector can also run once without opening a window:

```powershell
cargo run --manifest-path src-tauri/Cargo.toml -- --probe-once
```

## Original Python data-access proof

This historical helper is retained for reference. The production Rust parser also handles Claude's inactive session with no reset date and the progress annotations added to usage rows in December 2026; the Python proof predates those cases. After a collection error, the Python report prints saved observations, which may be old. Prefer the Rust `--probe-once` command above for current app diagnostics.

Requires Python 3.10+, the official Codex and Claude Code CLIs, and the official Antigravity CLI (`agy`). Sign in through each provider's own client. This project never reads authentication files or asks for subscription tokens.

```powershell
python usage_probe.py all
```

This runs one usage read per provider, prints percentages and reset times, and writes quota-only snapshots under `.local/`. It does not start a model turn. It does not install a service, change your global settings, or keep polling.

Individual reads and the saved report:

```powershell
python usage_probe.py claude
python usage_probe.py codex
python usage_probe.py antigravity
python usage_probe.py report
```

If `agy` is not on PATH, the probe also checks `.tools/agy.exe`. A portable copy was downloaded here for the proof. To reproduce that download on Windows:

```powershell
python scripts/bootstrap_agy.py
```

The downloader uses the release manifest referenced by [Google's official installer](https://antigravity.google/cli/install.ps1), verifies its SHA512, and saves the unmodified executable locally. It makes no PATH or global installation changes. You can instead use [Google's standard installation](https://antigravity.google/docs/getting-started/).

## Interfaces

| Provider | Official-client interface | Requested data |
| --- | --- | --- |
| Claude | `claude --safe-mode … -p /usage --output-format json` | Current session and all-model weekly usage; reset labels |
| Codex | `codex app-server` → `account/rateLimits/read` | Five-hour and weekly percentages; Unix reset timestamps |
| Antigravity | `agy -p /usage --output-format json` | Gemini weekly, Gemini five-hour, separate Argon weekly; fractions and ISO reset timestamps |

Claude's local `/usage` result contains human-readable reset labels inside JSON. The original Python proof preserves those labels. The desktop app resolves supported labels using their explicit timezone and nearest plausible year, then formats them locally to the minute; unknown formats retain their text. Codex and Antigravity provide machine-readable reset timestamps.

For future event-driven updates, optional status-line receivers are included for Claude and Antigravity. Generate settings for an explicitly selected session:

```powershell
python usage_probe.py settings claude
claude --settings '.local/claude-settings.json'

python usage_probe.py settings antigravity
& '.\.tools\agy.exe' --settings '.local/antigravity-settings.json'
```

Those commands configure the status line for that session only. They replace its displayed status-line content for that session. The receiver saves only quota fields. Claude's `rate_limits` fields appear after an ordinary model response, so an idle session may initially have no quota data. Exact Claude timestamps through this hook are documented but were not live-tested with a generated model response during this proof.

## Verification

```powershell
python -m unittest discover -s tests -v
```

Eight tests cover quota identities, duration-based Codex mapping, missing versus zero values, expired observations, reset timezone preservation, zero-inference command validation, and removal of unrelated identity/session data. The complete live `all` command also passed.

The `.local/` directory contains personal usage observations and is ignored by Git, along with downloaded executables. API billing dashboards are not used as substitutes for subscription quotas.
