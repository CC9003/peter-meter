# First desktop implementation

Implemented in Tauri with Rust collectors and a plain HTML/CSS/JavaScript frontend. Settings, autostart, a tray icon, and an installer are intentionally outside this pass.

## Runtime

- Three independent Rust workers invoke the unmodified official clients. No Python subprocess, private quota HTTP client, token extraction, or model prompt is involved.
- Successful reads schedule another check 60 seconds after completion. Each worker has a 30-second timeout, bounded output, and independent error backoff up to 15 minutes.
- The frontend subscribes to quota events, then reads the initial Rust snapshot. Refresh scheduling stays in Rust when the window is minimized.
- Last successful observations remain in memory on failure. A provider-level stale/unavailable label and hover details explain failures. Expired quota windows do not imply refilled capacity.
- Shutdown cancels worker futures before process exit; owned helper processes use kill-on-drop. No service, startup task, or background process is registered.
- The only app-owned helper configuration is an empty MCP JSON file under `%LOCALAPPDATA%/PeterMeter/helpers/`. Authentication remains within the official clients.

## Design

Ember's approved layout and palette are implemented directly. The window starts at 500 × 300 logical pixels and supports normal movement, resizing from every edge/corner, minimizing, closing, and a functional always-on-top pushpin. Its minimum is 320 × 220 logical pixels. Windows display scaling applies normally.

All seven quotas remain visible. Provider logos use the same accent variables as their bars. Plan labels and reset times share the softer theme color. Weekly resets use local abbreviated weekdays and 24-hour time. Claude's explicit, inactive `0% used` session displays full remaining capacity and `Starts with first message`, without an invented reset timestamp.

## Verification on 2026-10-31

- Ten Rust tests passed, including quota identities, invalid/missing data, inactive Claude sessions, timezone/year rollover, retention on errors, and retry bounds.
- Seven frontend model tests passed. Rust formatting and Clippy with warnings denied passed.
- The release app was tested through its actual WebView2 window using Playwright CDP. This was not a separate browser rendering of the HTML.
- All seven live quota values arrived from Rust without provider errors.
- At 320 × 220, 500 × 300, and 640 × 400, all seven metric blocks fit with no detected clipping or overflowing labels; screenshots were visually inspected.
- The pushpin toggled the native always-on-top state both on and off.
- All providers produced new successful readings while the app was minimized: approximately 62 seconds for Claude, 60 seconds for Codex, and 62 seconds for Antigravity.
- The test process was closed after verification. Test screenshots and the machine-readable result are in the ignored `.local/` directory.

The Computer Use helper was unavailable, so the desktop verification used Playwright's documented WebView2 automation path. The debugging port and temporary profile apply only to the test process. Normal launches do not enable remote debugging.

The first distribution is a standalone desktop executable with external dependencies on WebView2 and signed-in official client binaries. The current workspace's verified portable `agy.exe` is supported; it is not bundled into Peter Meter.

## Visibility settings and verification on 2026-11-02

The cog left of the pushpin now opens an owned native settings window. Subscription switches preserve individual-limit selections; boolean preferences are saved between launches. Settings labels follow the main window's full/compact labels. Visible limits divide their row equally, and native window height and minimum height follow the number of visible provider rows. All-off leaves settings accessible. Collection continues independently of visibility.

- Eleven Rust tests and nine frontend tests passed. Formatting, Clippy with warnings denied, and the release build passed.
- The actual release app received all seven live quotas and retained unclipped layouts at 320 × 220, 500 × 300, and 640 × 400 logical pixels. The native pin still toggled both ways.
- The separate settings window displayed all ten switches without clipping. Full and compact labels followed the main window while settings remained open.
- Disabling Antigravity reduced the three tested window heights to 168, 220, and 288 logical pixels respectively, then restored the previous heights on re-enable (Windows scaling introduces pixel rounding). Disabling only Argon left window height unchanged and gave its two remaining bars the full content width.
- Disabling every child limit hid all provider rows and reduced height to 96 logical pixels; restoring selections recovered all rows. Reopening settings retained choices. A separate fresh-launch check loaded saved disabled subscription and individual-limit selections and automatically started at 500 × 220.
- All three providers refreshed successfully while minimized: 62 seconds for Claude, 61 seconds for Codex, and 65 seconds for Antigravity between observations in the final run. These include helper runtime after the 60-second delay.
- Closing the main window with settings still open exited the process. Shutdown now prevents repeated close requests from bypassing owned-worker cancellation.
- Test instances were closed and prior preferences restored. A single ordinary release instance was reopened for the user. Local screenshots and smoke results remain under ignored `.local/`.

## Tall-window layout and verification on 2026-11-02

The widget now measures whether all visible limits fit as one full-width column. When they do, each bar shares a header line with its limit label, reset time, and percentage; reset text sits immediately left of the percentage. If a reset message is too wide, it wraps below its bar and its height counts toward the fit calculation. Shortening the window restores the horizontal groups. Provider grouping, palette, labels, visibility preferences, native height adjustment, and Rust scheduling are preserved.

- Nine frontend tests, JavaScript syntax checks, and the release build passed. This change did not modify Rust.
- The real release window showed seven full-width bars in one vertical column at 320 × 500, 500 × 500, and 640 × 600, with every reset header correctly positioned and no clipping. The existing compact/default/roomy horizontal checks also passed.
- Hiding Argon at 500 × 400 let the remaining six limits fit in one column without resizing; restoring Argon switched back. Growing through the compact and roomy height boundaries with three or six visible limits never reverted a fitting column to multiple columns.
- A synthetic long reset message wrapped below its bar without clipping. The normal text was restored afterward.
- Settings, automatic provider hide/show resizing, pinning, empty state, and shutdown with settings open passed again. All providers refreshed while minimized: Claude 62 seconds, Codex 61 seconds, Antigravity 64 seconds between observations in the final run.
- The test closed its instance and restored prior visibility preferences; the updated ordinary release app was reopened for the user.

## Stacked subscription-label option and verification on 2026-11-02

Appearance now includes **Hide subscription labels when stacked**, saved alongside visibility preferences and off by default. It hides only the plan names in the stacked layout. Provider headings and all limits stay visible, and plan names return in horizontal layouts. Older settings files retain their choices and default to showing plan names.

Twelve Rust tests, nine frontend tests, formatting, Clippy, syntax checks, and the release build passed. The real desktop test verified all eleven settings controls fit, toggling both ways, switching layouts while enabled, and retaining the choice when reopening settings. Existing visibility, stacked geometry, and shutdown checks passed. All providers refreshed while minimized (Claude 61 seconds, Codex 61 seconds, Antigravity 65 seconds). The test restored prior preferences and closed; one ordinary updated app instance was reopened.

## Used quota mode and verification on 2026-11-02

Appearance now includes **Show usage used**, saved and off by default. It complements every valid remaining-capacity value before formatting and uses the same numeric result for the bar fill and accessible meter value. Tooltips and accessibility labels follow the chosen mode. Collector data stays canonical, reset labels retain their meaning, and expired/unknown values stay unavailable. Switching modes immediately rerenders the existing observations.

Twelve Rust tests, ten frontend tests, formatting, Clippy, syntax checks, and the release build passed. Unit coverage includes zero/full capacity, fractional percentages, invalid/missing values, defaults for older settings, and saved option round trips. The real desktop test verified all twelve settings controls fit, all seven percentages and fill targets complement their remaining values, tooltips and meter labels update, reset labels stay the same, both compact and stacked layouts fit, and the choice survives reopening settings. Disabling the option restored the original values. Existing checks and minimized refresh passed (Claude 62 seconds, Codex 61 seconds, Antigravity 66 seconds). Prior preferences were restored and the single ordinary updated app instance was reopened.

## Unstarted Claude reset display and verification on 2026-11-02

At the user's request, an unstarted Claude session now displays the hypothetical reset five hours from the current clock, using the usual short local time label. The hover text explains `if started now`. This rolling display updates on the existing timer; the backend retains the original null reset timestamp and inactive-session marker until Claude reports a real reset.

Twelve frontend tests, syntax checks, and the release build passed. New coverage verifies the moving clock, midnight rollover, unchanged data, and precedence of actual reset timestamps. The real-window test injected a quota-only inactive-session event and verified inline placement without overlap at 224, 320, and 500 logical pixels in both remaining and used modes. It also confirmed Rust's original quota data was unchanged. All existing native checks passed, including the narrow layouts and minimized refresh (Claude 61 seconds, Codex 61 seconds, Antigravity 63 seconds). Test preferences were restored and the ordinary release app was reopened. Rust code was unchanged in this adjustment.
