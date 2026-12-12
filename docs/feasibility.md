# Subscription quota feasibility

Verified on Windows, 2026-10-31. Installed client versions: Claude Code 2.1.314, Codex CLI 0.166.0, Antigravity CLI 1.4.12. The Antigravity CLI was downloaded unmodified from the release manifest linked by Google's official installer and SHA512-verified.

## Illustrative quota output

Live collection was verified on the date above. The values below are **synthetic examples**, not personal subscription readings. Percentages mean **remaining**. Claude and Codex return usage consumed, which the probe converts with `100 - used`; Antigravity returns remaining fractions.

| Requested metric | Example remaining | Example reset (UTC) |
| --- | ---: | --- |
| Claude - Current session | 80% | Jan 10, 14:00 |
| Claude - This week | 60% | Jan 15, 09:00 |
| Codex - 5-hour limit | 90% | Jan 10, 15:00 |
| Codex - Weekly limit | 70% | Jan 16, 10:00 |
| Antigravity - Gemini Models weekly | 85% | Jan 16, 11:00 |
| Antigravity - Gemini Models five-hour | 75% | Jan 10, 16:00 |
| Antigravity - Gemini 4 Argon weekly | 65% | Jan 16, 12:00 |

Quota-only snapshots remain local under the ignored `.local/` directory. Prefer the production Rust `--probe-once` command in the README for current diagnostics; the historical Python proof can reject newer client formats and print saved observations after a failed read.

## What was proved

**Claude:** The installed official binary handles `/usage` in print mode as a local command. Its JSON response reported `local_command: "usage"`, `num_turns: 0`, and `total_cost_usd: 0`. Both requested percentages and timezone-bearing reset labels were present. The probe runs in safe mode, with tools disabled and an empty strict MCP configuration, so custom agents and integrations are unnecessary. [Anthropic documents `/usage` for plan usage](https://code.claude.com/docs/en/costs#using-the-usage-command) and the [CLI flags](https://code.claude.com/docs/en/cli-reference). Headless local-command behavior is an observed feature of this installed version, not a guaranteed permanent JSON quota schema.

Anthropic also documents `rate_limits.five_hour` and `rate_limits.seven_day`, each with `used_percentage` and Unix `resets_at`, in its [custom status-line interface](https://code.claude.com/docs/en/statusline). Those fields may be absent and appear after a model response. The receiver is implemented and tested with fixtures; the precise-timestamp hook path was not live-tested. The already-proven on-demand command supplies the requested reset labels.

**Codex:** The probe initializes an official local app-server over stdin/stdout and calls `account/rateLimits/read`. It does not create a thread or invoke `turn/start`. The response identified the plan as `plus` and supplied a 300-minute window and a 10,080-minute window, each with `usedPercent` and Unix `resetsAt`. The parser identifies windows by duration rather than assuming primary and secondary always mean five-hour and weekly. This is a [documented OpenAI app-server method](https://learn.chatgpt.com/docs/app-server), which also offers rate-limit update notifications. The widget does not need to read or copy Codex's stored credentials.

**Antigravity:** The official CLI's JSON local-command response reported `command.name: "usage"`, `num_turns: 0`, and `usage.total_tokens: 0`. Structured `command.data.groups[].buckets[]` contained these exact identities:

| Requested metric | Observed bucket ID | Value field | Reset field |
| --- | --- | --- | --- |
| Gemini Models weekly | `gemini-weekly` | `remaining_fraction` | `reset_time` |
| Gemini Models five-hour | `gemini-5h` | `remaining_fraction` | `reset_time` |
| Gemini 4 Argon weekly | `gemini-argon-wtu-weekly` | `remaining_fraction` | `reset_time` |

The JSON describes Argon as a separate quota for paid Pro plans. These IDs and the structured local-command envelope were verified live; the parser fails if a requested bucket disappears. Google documents the [quota command](https://antigravity.google/docs/cli/commands/usage/) and explains that directly handled commands such as `/usage` produce local reports in [headless mode](https://antigravity.google/docs/cli/headless/). Its [status-line interface](https://antigravity.google/docs/cli/statusline/) additionally exposes a quota map for event-driven local updates.

## Terms and account-safety boundary

The approach is deliberately limited to published features of the providers' unmodified local clients and reading their output. The project does not extract OAuth tokens, browser cookies, or credentials; call private subscription endpoints; impersonate official clients; reverse-engineer the apps; generate model work to obtain counters; or bypass limits.

[Anthropic's credential rules](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use) restrict use of subscription authentication and forbid third-party credential collection/intermediation. The clients keep ownership of authentication here. [Google's Antigravity terms, clause 6](https://antigravity.google/terms) prohibit third-party software access to the service, explicitly including OAuth reuse. Accordingly, a widget that extracts tokens and queries Google's backend is excluded. Receiving locally emitted data through the documented status-line extension is the clearest supported integration path; headless `/usage` is also a published official-client feature.

This establishes technical feasibility through official interfaces. It is not a provider-issued compliance approval or a guarantee against account enforcement. In particular, none of the reviewed pages explicitly approves a perpetual third-party quota-polling frequency. The current proof performs on-demand reads only. For the widget, prefer event-driven status-line snapshots, a visible last-updated time, and manual refresh. Any periodic refresh should be conservative, avoid retries on throttling, and be assessed separately before enabling it.

## Remaining work before a reliable widget

1. Choose the update behavior: event-driven observations, explicit refresh, or a separately assessed slow polling option. No scheduler or background poller exists yet.
2. Verify Claude's status-line capture during normal use if precise reset countdowns are required. The command already returns the reset time as displayed by Claude; its text omits year and seconds. Preserve the label until a precise timestamp is received.
3. Handle idle, missing, throttled, signed-out, and stale data visibly. The probe preserves previous successful snapshots after command failures and returns a failing exit code; their old observation times remain visible. It rejects Claude's reported last-known/rate-limited fallback rather than relabelling it fresh. A numeric reset in the past is marked expired, without inventing a quota refill. Claude text-only observations need an age-based stale policy in the widget.
4. Package the official-client dependencies and local data storage for Windows. The current proof needs Python and signed-in clients; it is not a standalone widget installer.

The data-access gate is passed for all seven on-demand readings. UI work can proceed with these explicit update and precision constraints.
