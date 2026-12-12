import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PROVIDERS, displayPercent, expired, formatPercent, formatReset, providerStatus, unstartedSession } from "../ui/model.mjs";
import { defaultVisibility, visibleMetrics, heightForRows, fullHeightFromRows, MIN_WINDOW_WIDTH, minimumHeightForRows } from "../ui/visibility.mjs";

test("narrow native windows keep the lower width and reserve height for each visible row", () => {
  const config = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
  assert.equal(config.app.windows.find(window => window.label === "main").minWidth, MIN_WINDOW_WIDTH);
  assert.ok(MIN_WINDOW_WIDTH * 1.5 <= 340);
  for (const rows of [0, 1, 2, 3]) {
    assert.equal(minimumHeightForRows(224, rows), heightForRows(280, rows));
    assert.equal(minimumHeightForRows(280, rows), heightForRows(280, rows));
    assert.equal(minimumHeightForRows(281, rows), heightForRows(220, rows));
    assert.equal(minimumHeightForRows(320, rows), heightForRows(220, rows));
  }
  assert.equal(minimumHeightForRows(224, 0), 96);
});

test("provider visibility preserves limit choices and permits an empty widget", () => {
  const visibility = defaultVisibility();
  const antigravity = PROVIDERS[2];
  assert.equal(visibility.hideSubscriptionLabelsWhenStacked, true);
  assert.equal(visibility.showUsageUsed, false);
  for (const provider of PROVIDERS) {
    assert.equal(visibility[provider.id].enabled, true);
    assert.deepEqual(visibleMetrics(provider, visibility).map(metric => metric.key), ["five_hour", "seven_day"]);
  }
  assert.equal(visibility.antigravity.limits.argon_seven_day, false);
  assert.deepEqual(visibleMetrics(antigravity, visibility).map(metric => metric.key), ["five_hour", "seven_day"]);
  visibility.antigravity.enabled = false;
  assert.deepEqual(visibleMetrics(antigravity, visibility), []);
  visibility.antigravity.enabled = true;
  assert.equal(visibleMetrics(antigravity, visibility).length, 2);
  for (const limit of Object.keys(visibility.antigravity.limits)) visibility.antigravity.limits[limit] = false;
  assert.deepEqual(visibleMetrics(antigravity, visibility), []);
});

test("hiding subscriptions shrinks height and restores the user's row size", () => {
  for (const height of [220, 300, 400]) {
    for (const rows of [1, 2, 3]) {
      const reduced = heightForRows(height, rows);
      assert.ok(reduced <= height);
      assert.ok(reduced >= heightForRows(220, rows));
      assert.ok(Math.abs(fullHeightFromRows(reduced, rows) - height) <= 1);
    }
  }
  assert.equal(heightForRows(300, 2), 220);
  assert.equal(heightForRows(300, 0), 96);
});

test("seven quotas retain their provider identities and requested order", () => {
  assert.equal(PROVIDERS.flatMap(p => p.metrics).length, 7);
  assert.deepEqual(PROVIDERS[2].metrics.map(m => m.key), ["five_hour", "seven_day", "argon_seven_day"]);
});

test("a missing percentage is distinct from zero and 100", () => {
  assert.equal(formatPercent(0), "0");
  assert.equal(formatPercent(100), "100");
  assert.equal(formatPercent(0.4), "0.4");
  for (const value of [null, undefined, NaN, Infinity, -1, 101, "5"]) assert.equal(formatPercent(value), null);
});

test("used mode complements valid capacity before rounding and leaves unknown values unknown", () => {
  assert.equal(defaultVisibility().showUsageUsed, false);
  for (const remaining of [0, 0.4, 25, 50, 99.6, 100]) {
    assert.equal(displayPercent(remaining), remaining);
    assert.ok(Math.abs(displayPercent(remaining, true) + remaining - 100) < 1e-10);
  }
  assert.equal(displayPercent(0, true), 100);
  assert.equal(displayPercent(100, true), 0);
  assert.equal(formatPercent(displayPercent(99.6, true)), "0.4");
  for (const invalid of [null, undefined, NaN, Infinity, -1, 101, "50"]) {
    assert.equal(displayPercent(invalid), null);
    assert.equal(displayPercent(invalid, true), null);
  }
});

test("weekly reset labels use the local weekday and 24-hour clock", () => {
  const now = Date.parse("2026-10-31T02:00:00Z");
  const quota = { resetsAt: Date.parse("2026-11-05T21:00:00Z") / 1000 };
  assert.equal(formatReset(quota, true, now, "Europe/Berlin"), "Thu 22:00");
});

test("five-hour reset labels show Today in the local timezone", () => {
  const now = Date.parse("2026-10-31T02:00:00Z");
  const quota = { resetsAt: Date.parse("2026-10-31T03:10:00Z") / 1000 };
  assert.equal(formatReset(quota, false, now, "Europe/Berlin"), "Today 04:10");
});

test("an unstarted session shows a rolling reset five hours from now without changing its data", () => {
  const now = Date.parse("2026-11-02T12:15:00Z");
  const quota = Object.freeze({ remainingPercent: 100, resetsAt: null, resetsText: "Starts with your first message" });
  assert.equal(unstartedSession(quota), true);
  assert.equal(formatReset(quota, false, now, "Europe/Berlin"), "Today 18:15");
  assert.equal(formatReset(quota, false, now + 60_000, "Europe/Berlin"), "Today 18:16");
  assert.equal(formatReset(quota, false, Date.parse("2026-11-02T21:10:00Z"), "Europe/Berlin"), "Tue 03:10");
  assert.equal(expired(quota, now), false);
  assert.equal(quota.resetsAt, null);
  assert.equal(formatReset({ ...quota, resetsAt: (now + 60 * 60 * 1000) / 1000 }, false, now, "Europe/Berlin"), "Today 14:15");
  assert.equal(unstartedSession({ ...quota, remainingPercent: 90 }), false);
  assert.equal(unstartedSession(null), false);
});

test("expired limits wait for fresh data without inventing refilled capacity", () => {
  const quota = { remainingPercent: 10, resetsAt: 100 };
  assert.ok(expired(quota, 200_000));
  assert.equal(formatReset(quota, true, 200_000), "Refreshing…");
});

test("unknown Claude date syntax remains readable", () => {
  assert.equal(formatReset({ resetsText: "tomorrow (Europe/Berlin)" }, false), "tomorrow (Europe/Berlin)");
});

test("initial, unavailable and stale observations have distinct states", () => {
  assert.equal(providerStatus(null, 1_000_000), "Connecting…");
  assert.equal(providerStatus({ error: "Signed out" }, 1_000_000), "Unavailable");
  assert.equal(providerStatus({ snapshot: { observedAt: 990 } }, 1_000_000), "");
  assert.equal(providerStatus({ snapshot: { observedAt: 100 } }, 1_000_000), "Stale");
  assert.equal(providerStatus({ error: "Throttled", snapshot: { observedAt: 990 } }, 1_000_000), "Stale");
});
