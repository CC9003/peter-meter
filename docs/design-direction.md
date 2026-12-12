# Selected direction: Ember

The revised design study is `mockups/ember-revised.html`. The original three proposals remain in `mockups/initial-designs.html`.

- Keep Ember's grouped bars and warm theme-reference palette.
- Claude uses copper, Codex uses gold, and Antigravity uses olive.
- Replace provider dots with transparent SVG marks: Claude, ChatGPT, and Gemini respectively. Tint each mark with the exact same accent variable as its bars: copper, gold, and olive. Use no original brand colors or multicolor gradients.
- Subscription labels: Claude Pro, ChatGPT Plus, Google AI Pro.
- Reset times and subscription labels share the softer theme-reference color `#87715f`. Keep limit labels and percentage values more prominent.
- Use matching `5-hour limit` and `Weekly limit` labels for Claude, Codex, and Gemini. Place Gemini's five-hour quota before its weekly quota. Keep the separate quota labeled `Argon weekly limit`.
- Show weekly reset dates as abbreviated weekday plus 24-hour time, for example `Thu 22:00`, in both default and compact views.
- Remove the entire footer, including the remaining-percentage legend, last-checked timestamp, and refresh button.
- Show all seven limits with their reset times without scrolling. Minute precision is sufficient for Claude reset times.
- Preserve resizing and responsive spacing. Current study: 500 × 300 default, 320 × 220 compact, 640 × 400 roomy.
- Use a pushpin for the always-on-top title-bar action.
- Prioritize low idle CPU, low memory use, and efficient automatic refresh. The selected implementation is Tauri with Rust and plain HTML/CSS/JavaScript.

## Intended automatic updates

The desktop app refreshes automatically on a timer for as long as it is running, with no manual-refresh step. The historical mockup itself does not poll providers.

Refreshes are asynchronous and independent per provider, scheduled 60 seconds after completion without overlap. Failures back off up to 15 minutes. The UI indicates stale/unavailable data within the affected provider group and retains the last successful observation. Autostart remains deferred.

## Visibility settings (requested 2026-11-02)

- Place a settings cog immediately left of the pushpin. It opens a small, separate Ember settings window with visible-subscription and individual-limit toggles, plus the appearance option below.
- Use Claude, Codex, and Antigravity as the parent toggle labels. Child toggles use the main window's current full or compact metric labels, following its width even while settings stays open.
- All subscriptions and their five-hour and weekly limits start enabled; Argon starts hidden. Save choices between launches. A subscription toggle preserves its child choices and disables those controls while off.
- Hide a provider row when its subscription is off or all its limits are off. Shrink the native window height with fewer rows and expand when rows return, retaining the user's row sizing and window width.
- Divide a row equally among its visible bars. In particular, hiding Argon gives the remaining two Antigravity bars the row's full width.
- Keep settings accessible when all limits are hidden. Visibility changes do not alter Rust polling or quota freshness behavior.

## Tall-window layout (requested 2026-11-02)

- When all visible limits fit vertically, switch the entire widget to one column of full-width bars, preserving provider grouping and limit order. Return to side-by-side bars when the height is insufficient.
- Above each stacked bar, place the limit label on the left and the reset time immediately left of the percentage on the right, sharing a baseline. Keep the existing full/compact labels and softer reset color.
- For an unstarted Claude five-hour session, show the hypothetical reset five hours from now in the same short time format, with an `if started now` tooltip. Keep it beside the percentage at narrow stacked widths. Recompute this display on the existing timer; retain the provider's null reset timestamp until a session actually starts.
- Measure the actual space needed by visible labels and bars rather than use a fixed height breakpoint. Providers receive space for their own visible limit count, including Antigravity's third limit.
- Keep a longer reset message below its bar when it cannot share the header without overlap. Wrap that message and include its height when deciding whether all bars fit.
- Use stable spacing in the stacked layout so increasing height does not unexpectedly restore multiple columns at another height breakpoint. Recompute on resizing, visibility changes, and quota display changes; no rendering loop.
- Appearance settings include a saved, default-on `Hide subscription labels when stacked` toggle. It hides the small plan labels (Claude Pro, ChatGPT Plus, Google AI Pro) only in the one-column layout. Provider names, logos, and limit labels remain visible; plan labels return in horizontal layouts.

## Used/remaining display (requested 2026-11-02)

- Appearance includes a saved `Show usage used` toggle, off by default. Remaining percentages and bar fills remain the default.
- When enabled, display `100 - remaining` for every valid percentage and bar fill in all layouts. Convert before rounding. Tooltips and accessibility labels identify the selected meaning.
- Keep collector snapshots in canonical remaining-capacity form. Changing display mode renders existing data immediately and does not trigger quota reads. Unknown and expired values remain unavailable, stale values retain their last-known status, and reset labels retain their meaning.

## Jolly theme (requested 2026-12-12)

- A snowy alternative to Ember: near-black background, icy text, two layers of falling snow, a drift on the title bar, frosted bottom corners, and candy-striped bars in berry (Claude), gold (Codex), and holly (Antigravity).
- Appearance includes a saved `Jolly theme` toggle, on by default; turning it off restores Ember unchanged. Both windows follow it.
- Snow is stepped to about 15 frames a second and holds still when Windows asks for reduced motion.

## Narrow windows (requested 2026-11-02)

- Support a 224-logical-pixel minimum width in both multi-column and stacked layouts, equivalent to 336 physical pixels at 150% Windows scaling.
- At widths up to 280 logical pixels, use tighter title-bar controls, smaller column percentages, and wrapping for column labels/reset messages. Preserve every visible quota, percentage, reset time, and the existing compact label wording.
- Reserve a 280-logical-pixel minimum height for all three rows at these narrow widths. Wider windows retain the 220 minimum height. Scale either minimum with the visible-provider count, preserving the 96-pixel all-off state.
- Update native minimum constraints when width or visibility changes; neither path may restore the old 320-pixel width floor. The taller stacked layout continues to be selected by its measured content fit.
