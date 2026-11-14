export const PROVIDERS = [
  { id: "claude", name: "Claude", plan: "Claude Pro", shortPlan: "Claude Pro", metrics: [
    { key: "five_hour", label: "5-hour limit", short: "5-hour", weekly: false },
    { key: "seven_day", label: "Weekly limit", short: "Week", weekly: true },
  ] },
  { id: "codex", name: "Codex", plan: "ChatGPT Plus", shortPlan: "ChatGPT Plus", metrics: [
    { key: "five_hour", label: "5-hour limit", short: "5-hour", weekly: false },
    { key: "seven_day", label: "Weekly limit", short: "Week", weekly: true },
  ] },
  { id: "antigravity", name: "Antigravity", plan: "Google AI Pro", shortPlan: "AI Pro", metrics: [
    { key: "five_hour", label: "5-hour limit", short: "5-hour", weekly: false },
    { key: "seven_day", label: "Weekly limit", short: "Week", weekly: true },
    { key: "argon_seven_day", label: "Argon weekly limit", short: "Argon 7d", weekly: true },
  ] },
];

export function formatPercent(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) return null;
  return value > 0 && value < 1 ? value.toFixed(1) : String(Math.round(value));
}

// Collectors always keep remaining capacity. Only the display mode inverts it.
export function displayPercent(remaining, showUsed = false) {
  if (formatPercent(remaining) === null) return null;
  return showUsed ? 100 - remaining : remaining;
}

export function expired(window, now = Date.now()) {
  return typeof window?.resetsAt === "number" && window.resetsAt * 1000 <= now;
}

export function unstartedSession(window) {
  return window?.remainingPercent === 100 && window.resetsAt == null
    && window.resetsText === "Starts with your first message";
}

export function formatReset(window, weekly, now = Date.now(), timeZone) {
  if (!window) return "Waiting for usage…";
  if (expired(window, now)) return "Refreshing…";
  const hypothetical = !weekly && unstartedSession(window);
  if (typeof window.resetsAt !== "number" && !hypothetical) return window.resetsText || "Reset time unavailable";
  // This is a rolling "if started now" display, never a stored reset timestamp.
  const date = new Date(hypothetical ? now + 5 * 60 * 60 * 1000 : window.resetsAt * 1000);
  if (!Number.isFinite(date.getTime())) return "Reset time unavailable";
  const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(date);
  const sameDay = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone });
  if (!weekly && sameDay.format(date) === sameDay.format(new Date(now))) return `Today ${time}`;
  const day = new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone }).format(date);
  return `${day} ${time}`;
}

export function providerStatus(state, now = Date.now()) {
  if (!state?.snapshot) return state?.error ? "Unavailable" : "Connecting…";
  if (state.error || now / 1000 - state.snapshot.observedAt > 180) return "Stale";
  return "";
}
