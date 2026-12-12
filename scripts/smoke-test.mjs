// Tests the real packaged WebView2 window, not a browser recreation of the UI.
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";

const executable = path.resolve(process.argv[2] || "src-tauri/target/release/peter-meter.exe");
const port = 24000 + Math.floor(Math.random() * 10000);
const artifacts = path.resolve(".local");
await mkdir(artifacts, { recursive: true });
const child = spawn(executable, [], {
  windowsHide: true,
  stdio: ["ignore", "pipe", "pipe"],
  env: {
    ...process.env,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
    WEBVIEW2_USER_DATA_FOLDER: path.join(artifacts, `smoke-profile-${Date.now()}`),
  },
});
let browser;
let page;
let originalVisibility;
const subscriptionEntries = visibility => ["claude", "codex", "antigravity"].map(provider => [provider, visibility[provider]]);
const errors = [];
child.on("error", error => errors.push(String(error)));
child.stderr.on("data", data => { if (String(data).includes("panicked")) errors.push(String(data)); });
try {
  const deadline = Date.now() + 25_000;
  let ready = false;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      ready = response.ok;
    } catch { /* WebView2 is still starting. */ }
    if (ready) break;
    if (child.exitCode !== null) throw new Error(`App exited ${child.exitCode}: ${errors.join("\n")}`);
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  assert.ok(ready, "WebView2 debugging endpoint did not start");
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const pageDeadline = Date.now() + 10_000;
  while (Date.now() < pageDeadline) {
    page = browser.contexts().flatMap(context => context.pages()).find(candidate => candidate.url().includes("tauri.localhost"));
    if (page) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(page, "Native app page was not found");
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  originalVisibility = (await page.evaluate(() => window.__TAURI__.core.invoke("get_settings"))).visibility;
  await page.evaluate(() => window.__TAURI__.core.invoke("set_stacked_labels_hidden", { hidden: false }));
  await page.evaluate(() => window.__TAURI__.core.invoke("set_show_usage_used", { enabled: false }));
  const settleLayout = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const setVisibility = async (provider, limit, enabled) => page.evaluate(args => window.__TAURI__.core.invoke("set_visibility", args), { provider, limit, enabled });
  for (const [provider, subscription] of subscriptionEntries(originalVisibility)) {
    await setVisibility(provider, null, true);
    for (const limit of Object.keys(subscription.limits)) await setVisibility(provider, limit, true);
  }
  await page.waitForFunction(() => {
    const metrics = [...document.querySelectorAll(".metric")];
    return metrics.length === 7 && metrics.every(metric =>
      metric.querySelector(".value").textContent !== "—" ||
      (metric.dataset.key === "argon_seven_day" && metric.querySelector(".reset-time").textContent === "Unavailable")
    );
  }, null, { timeout: 40_000 });
  const initial = await page.evaluate(() => window.__TAURI__.core.invoke("get_snapshot"));
  assert.ok(initial.every(state => state.snapshot && !state.error), JSON.stringify(initial));
  for (const state of initial) {
    assert.ok(state.snapshot.windows.five_hour && state.snapshot.windows.seven_day, state.provider);
  }
  console.log("Live Rust collectors: required quotas received for all providers.");

  // Exercise the reset-less local-command report without starting a session.
  const originalClaude = initial.find(state => state.provider === "claude");
  await page.evaluate(async prior => {
    const fixture = structuredClone(prior);
    fixture.snapshot.windows.five_hour = { remainingPercent: 100, resetsAt: null, resetsText: "Starts with your first message" };
    await window.__TAURI__.event.emit("quota-updated", fixture);
  }, originalClaude);
  await page.waitForFunction(() => document.querySelector(".claude [data-key='five_hour'] .reset-label").title.includes("if started now"));
  for (const width of [224, 320, 500]) {
    await page.evaluate(width => window.__TAURI__.window.getCurrentWindow().setSize(new window.__TAURI__.dpi.LogicalSize(width, 600)), width);
    await page.waitForFunction(width => innerWidth === width && innerHeight === 600 && document.getElementById("app").classList.contains("stacked"), width);
    for (const used of [false, true]) {
      await page.evaluate(enabled => window.__TAURI__.core.invoke("set_show_usage_used", { enabled }), used);
      await page.waitForFunction(used => document.querySelector(".claude [data-key='five_hour'] .value").textContent === (used ? "0" : "100"), used);
      await settleLayout();
      const resetLayout = await page.evaluate(() => {
        const item = document.querySelector(".claude [data-key='five_hour']");
        const reset = item.querySelector(".reset-label");
        const value = item.querySelector(".metric-value").getBoundingClientRect();
        return {
          inline: item.querySelector(".metric-head").contains(reset),
          text: item.querySelector(".reset-time").textContent,
          overlaps: reset.getBoundingClientRect().right > value.left,
          clipped: item.scrollWidth > item.clientWidth + 1,
        };
      });
      assert.equal(resetLayout.inline, true, JSON.stringify({ width, used, ...resetLayout }));
      assert.match(resetLayout.text, /^(Today|Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d{2}:\d{2}$/);
      assert.equal(resetLayout.overlaps, false);
      assert.equal(resetLayout.clipped, false);
    }
    await page.screenshot({ path: path.join(artifacts, `app-unstarted-claude-${width}.png`), animations: "disabled" });
  }
  const canonicalClaude = (await page.evaluate(() => window.__TAURI__.core.invoke("get_snapshot"))).find(state => state.provider === "claude");
  assert.deepEqual(canonicalClaude.snapshot.windows.five_hour, originalClaude.snapshot.windows.five_hour);
  await page.evaluate(async original => {
    await window.__TAURI__.event.emit("quota-updated", original);
    await window.__TAURI__.core.invoke("set_show_usage_used", { enabled: false });
  }, canonicalClaude);
  console.log("Unstarted Claude session: five-hour hypothetical reset fits beside percentage at 224/320/500px in both usage modes; Rust data unchanged.");

  const layouts = [];
  for (const [width, height] of [[320, 220], [500, 300], [640, 400]]) {
    await page.evaluate(async ({ width, height }) => {
      await window.__TAURI__.window.getCurrentWindow().setSize(new window.__TAURI__.dpi.LogicalSize(width, height));
    }, { width, height });
    await page.waitForFunction(({ width, height }) => innerWidth === width && innerHeight === height, { width, height });
    await settleLayout();
    const layout = await page.evaluate(() => {
      const bounds = document.getElementById("providers").getBoundingClientRect();
      const clipped = [...document.querySelectorAll(".metric")].filter(element => {
        const rect = element.getBoundingClientRect();
        return rect.bottom > bounds.bottom + 1 || rect.right > innerWidth || rect.left < 0 || rect.top < bounds.top;
      }).length;
      const overflowing = [...document.querySelectorAll(".metric-head,.reset-label,.provider-heading")].filter(element => element.scrollWidth > element.clientWidth + 1).length;
      return { width: innerWidth, height: innerHeight, clipped, overflowing, metrics: document.querySelectorAll(".metric").length };
    });
    layouts.push(layout);
    assert.equal(layout.clipped, 0, JSON.stringify(layout));
    assert.equal(layout.overflowing, 0, JSON.stringify(layout));
    assert.equal(layout.metrics, 7);
    await page.screenshot({ path: path.join(artifacts, `app-${width}x${height}.png`) });
  }
  console.log("Native resize layouts:", JSON.stringify(layouts));
  const narrowLayouts = [];
  for (const [width, height, stacked] of [[224, 280, false], [224, 600, true], [280, 280, false]]) {
    await page.evaluate(async ({ width, height }) => {
      await window.__TAURI__.window.getCurrentWindow().setSize(new window.__TAURI__.dpi.LogicalSize(width, height));
    }, { width, height });
    await page.waitForFunction(({ width, height, stacked }) => Math.abs(innerWidth - width) <= 1 && Math.abs(innerHeight - height) <= 1 && document.getElementById("app").classList.contains("stacked") === stacked, { width, height, stacked });
    await settleLayout();
    const layout = await page.evaluate(() => {
      const elements = [...document.querySelectorAll(".metric")];
      const bounds = document.getElementById("providers").getBoundingClientRect();
      const clipped = elements.filter(element => {
        const rect = element.getBoundingClientRect();
        return rect.left < bounds.left - 1 || rect.right > bounds.right + 1 || rect.bottom > bounds.bottom + 1;
      }).length;
      const overflowing = [...document.querySelectorAll(".metric-head,.metric-label,.reset-label,.provider-heading,.pm-titlebar")].filter(element => element.scrollWidth > element.clientWidth + 1).length;
      const overlapping = elements.filter(element => {
        const label = element.querySelector(".metric-label").getBoundingClientRect();
        const value = element.querySelector(".metric-value").getBoundingClientRect();
        return label.right > value.left + 1 && label.bottom > value.top + 1 && value.bottom > label.top + 1;
      }).length;
      return { width: innerWidth, height: innerHeight, stacked: document.getElementById("app").classList.contains("stacked"), metrics: elements.length, clipped, overflowing, overlapping };
    });
    assert.equal(layout.metrics, 7);
    assert.equal(layout.clipped, 0, JSON.stringify(layout));
    assert.equal(layout.overflowing, 0, JSON.stringify(layout));
    assert.equal(layout.overlapping, 0, JSON.stringify(layout));
    narrowLayouts.push(layout);
    await page.screenshot({ path: path.join(artifacts, `app-narrow-${width}x${height}.png`) });
  }
  // Visibility changes must preserve the lower native width constraint too.
  await page.evaluate(() => window.__TAURI__.window.getCurrentWindow().setSize(new window.__TAURI__.dpi.LogicalSize(224, 280)));
  await page.waitForFunction(() => Math.abs(innerWidth - 224) <= 1 && Math.abs(innerHeight - 280) <= 1);
  await setVisibility("claude", null, false);
  await page.waitForFunction(() => document.querySelector(".claude").hidden && Math.abs(innerWidth - 224) <= 1 && Math.abs(innerHeight - 207) <= 1);
  await setVisibility("claude", null, true);
  await page.waitForFunction(() => !document.querySelector(".claude").hidden && Math.abs(innerWidth - 224) <= 1 && Math.abs(innerHeight - 280) <= 1);
  await page.evaluate(() => window.__TAURI__.window.getCurrentWindow().setSize(new window.__TAURI__.dpi.LogicalSize(500, 300)));
  await settleLayout();
  console.log("Narrow native columns and stacked layouts:", JSON.stringify(narrowLayouts));
  await page.getByRole("button", { name: "Keep window on top" }).click();
  await page.waitForFunction(() => document.getElementById("pin").getAttribute("aria-pressed") === "true");
  assert.equal(await page.evaluate(() => window.__TAURI__.window.getCurrentWindow().isAlwaysOnTop()), true);
  await page.getByRole("button", { name: "Keep window on top" }).click();
  await page.waitForFunction(() => document.getElementById("pin").getAttribute("aria-pressed") === "false");
  assert.equal(await page.evaluate(() => window.__TAURI__.window.getCurrentWindow().isAlwaysOnTop()), false);
  console.log("Always-on-top pin toggles the native window correctly.");

  async function openSettings() {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const deadline = Date.now() + 10_000;
    let settings;
    while (Date.now() < deadline) {
      settings = browser.contexts().flatMap(context => context.pages()).find(candidate => candidate.url().includes("settings.html"));
      if (settings) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(settings, "Settings did not open as a native WebView2 window");
    await settings.waitForFunction(() => document.querySelector("input[data-provider='claude']")?.disabled === false);
    settings.on("pageerror", error => errors.push(error.message));
    return settings;
  }

  const settings = await openSettings();
  const visibilityLayouts = [];
  assert.equal(await settings.getByRole("checkbox").count(), 13);
  assert.equal(await settings.evaluate(() => document.querySelector(".settings-content").getBoundingClientRect().bottom <= innerHeight), true);
  const argon = settings.locator("input[data-provider='antigravity'][data-limit='argon_seven_day']");
  const antigravity = settings.getByRole("checkbox", { name: "Antigravity", exact: true });
  const toggle = async (control, enabled) => {
    await control.setChecked(enabled);
    await settings.waitForFunction(({ provider, limit, enabled }) => {
      const input = document.querySelector(`input[data-provider="${provider}"]${limit ? `[data-limit="${limit}"]` : ":not([data-limit])"}`);
      return input.checked === enabled;
    }, { ...await control.evaluate(input => ({ provider: input.dataset.provider, limit: input.dataset.limit })), enabled });
    // The checkbox changes immediately; wait for the persisted Rust state too.
    const identity = await control.evaluate(input => ({ provider: input.dataset.provider, limit: input.dataset.limit }));
    await page.evaluate(async ({ provider, limit, enabled }) => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const { visibility } = await window.__TAURI__.core.invoke("get_settings");
        const state = visibility[provider];
        if ((limit ? state.limits[limit] : state.enabled) === enabled) return;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      throw new Error("Setting was not persisted");
    }, { ...identity, enabled });
  };

  for (const [width, height] of [[320, 220], [500, 300], [640, 400]]) {
    await page.evaluate(async ({ width, height }) => {
      await window.__TAURI__.window.getCurrentWindow().setSize(new window.__TAURI__.dpi.LogicalSize(width, height));
    }, { width, height });
    await page.waitForFunction(({ width, height }) => innerWidth === width && innerHeight === height, { width, height });
    const label = width === 320 ? "Argon 7d" : "Argon weekly limit";
    await settings.getByRole("checkbox", { name: label, exact: true }).waitFor();
    await toggle(argon, false);
    await page.waitForFunction(() => document.querySelector(".antigravity [data-key='argon_seven_day']").hidden);
    await settleLayout();
    const bars = await page.evaluate(() => {
      const container = document.querySelector(".antigravity .metrics").getBoundingClientRect();
      const metrics = [...document.querySelectorAll(".antigravity .metric:not([hidden])")].map(element => element.getBoundingClientRect());
      return { count: metrics.length, first: metrics[0].left, last: metrics.at(-1).right, left: container.left, right: container.right, height: innerHeight };
    });
    assert.equal(bars.count, 2);
    assert.ok(Math.abs(bars.first - bars.left) <= 1 && Math.abs(bars.last - bars.right) <= 1, JSON.stringify(bars));
    assert.equal(bars.height, height);
    await toggle(antigravity, false);
    await page.waitForFunction(height => innerHeight < height && document.querySelector(".antigravity").hidden, height);
    await settleLayout();
    const reducedHeight = await page.evaluate(() => innerHeight);
    const clippedVisible = await page.evaluate(() => [...document.querySelectorAll(".provider-block:not([hidden]) .metric:not([hidden])")].filter(element => {
      const bounds = element.getBoundingClientRect();
      return bounds.top < document.getElementById("providers").getBoundingClientRect().top || bounds.bottom > innerHeight - 1 || element.scrollWidth > element.clientWidth + 1;
    }).length);
    assert.equal(clippedVisible, 0);
    visibilityLayouts.push({ width, height, reducedHeight, visibleAntigravityBarsWithoutArgon: bars.count, clippedVisible });
    if (width === 500) await page.screenshot({ path: path.join(artifacts, "app-without-antigravity.png") });
    assert.equal(await argon.isDisabled(), true);
    await toggle(antigravity, true);
    await page.waitForFunction(height => Math.abs(innerHeight - height) <= 1 && !document.querySelector(".antigravity").hidden, height);
    await settleLayout();
    assert.equal(await argon.isChecked(), false, "Provider re-enable should preserve individual limits");
    if (width === 500) await page.screenshot({ path: path.join(artifacts, "app-antigravity-two-bars.png") });
    await toggle(argon, true);
    await page.waitForFunction(() => !document.querySelector(".antigravity [data-key='argon_seven_day']").hidden);
    console.log(`Visibility at ${width}×${height}: Antigravity off shrank height to ${reducedHeight}; on restored height; Argon off filled the row.`);
  }
  await settings.screenshot({ path: path.join(artifacts, "app-settings.png") });
  // Hiding all child limits removes that provider's row, and all-off stays recoverable.
  for (const provider of ["claude", "codex", "antigravity"]) {
    for (const input of await settings.locator(`input[data-provider='${provider}'][data-limit]`).all()) await toggle(input, false);
  }
  await page.waitForFunction(() => !document.getElementById("empty-state").hidden && innerHeight === 96);
  await page.screenshot({ path: path.join(artifacts, "app-empty.png") });
  assert.equal(await page.getByRole("button", { name: "Settings", exact: true }).isVisible(), true);
  for (const input of await settings.locator("input[data-limit]").all()) await toggle(input, true);
  await page.waitForFunction(() => document.querySelectorAll(".provider-block:not([hidden])").length === 3 && Math.abs(innerHeight - 400) <= 1);
  await Promise.all([settings.waitForEvent("close"), settings.getByRole("button", { name: "Close settings" }).click()]);
  const reopened = await openSettings();
  assert.equal(await reopened.getByRole("checkbox", { checked: true }).count(), originalVisibility.jollyTheme ? 11 : 10);
  await reopened.getByRole("button", { name: "Close settings" }).click();
  console.log("Native settings toggles, responsive labels, empty state, and reopening passed.");

  const stackedLayouts = [];
  for (const [width, height, stacked] of [[500, 400, false], [320, 500, true], [500, 500, true], [640, 600, true], [500, 300, false]]) {
    await page.evaluate(async ({ width, height }) => {
      await window.__TAURI__.window.getCurrentWindow().setSize(new window.__TAURI__.dpi.LogicalSize(width, height));
    }, { width, height });
    await page.waitForFunction(({ width, height, stacked }) => innerWidth === width && innerHeight === height && document.getElementById("app").classList.contains("stacked") === stacked, { width, height, stacked });
    await settleLayout();
    const layout = await page.evaluate(() => {
      const items = [...document.querySelectorAll(".provider-block:not([hidden]) .metric:not([hidden])")];
      const bars = items.map(item => item.querySelector(".bar").getBoundingClientRect());
      return {
        width: innerWidth, height: innerHeight,
        stacked: document.getElementById("app").classList.contains("stacked"),
        singleColumn: bars.every((bar, index) => Math.abs(bar.left - bars[0].left) < 1 && Math.abs(bar.right - bars[0].right) < 1 && (!index || bar.top > bars[index - 1].bottom)),
        inlineResets: items.every(item => {
          const reset = item.querySelector(".reset-label");
          const value = item.querySelector(".metric-value").getBoundingClientRect();
          return item.querySelector(".metric-head").contains(reset) && reset.getBoundingClientRect().right <= value.left && reset.getBoundingClientRect().bottom <= item.querySelector(".bar").getBoundingClientRect().top;
        }),
        clipped: items.filter(item => {
          const bounds = item.getBoundingClientRect();
          const provider = item.closest(".provider-block").getBoundingClientRect();
          return bounds.bottom > provider.bottom + 1 || bounds.top < provider.top || bounds.right > innerWidth || item.scrollWidth > item.clientWidth + 1;
        }).length,
      };
    });
    assert.equal(layout.clipped, 0, JSON.stringify(layout));
    if (stacked) {
      assert.equal(layout.singleColumn, true, JSON.stringify(layout));
      assert.equal(layout.inlineResets, true, JSON.stringify(layout));
    }
    stackedLayouts.push(layout);
    if (stacked) await page.screenshot({ path: path.join(artifacts, `app-stacked-${width}x${height}.png`) });
  }
  // Visibility can make the stacked layout fit without resizing the window.
  await page.evaluate(() => window.__TAURI__.window.getCurrentWindow().setSize(new window.__TAURI__.dpi.LogicalSize(500, 400)));
  await page.waitForFunction(() => innerHeight === 400 && !document.getElementById("app").classList.contains("stacked"));
  await setVisibility("antigravity", "argon_seven_day", false);
  await page.waitForFunction(() => document.getElementById("app").classList.contains("stacked"));
  await setVisibility("antigravity", "argon_seven_day", true);
  await page.waitForFunction(() => !document.getElementById("app").classList.contains("stacked"));
  // Growing the window must never switch a fitting column back to multiple
  // columns at the compact/roomy height style boundaries.
  const stackedThresholds = [];
  for (const [width, hiddenLimits, heights] of [
    [500, [["claude", "seven_day"], ["codex", "seven_day"], ["antigravity", "seven_day"], ["antigravity", "argon_seven_day"]], [220, 240, 250, 255, 257, 260, 300, 349, 350, 352, 354, 360, 400]],
    [320, [["antigravity", "argon_seven_day"]], [300, 320, 330, 349, 350, 352, 354, 360, 400]],
  ]) {
    for (const [provider, limit] of hiddenLimits) await setVisibility(provider, limit, false);
    let alreadyStacked = false;
    const modes = [];
    for (const height of heights) {
      await page.evaluate(async ({ width, height }) => {
        await window.__TAURI__.window.getCurrentWindow().setSize(new window.__TAURI__.dpi.LogicalSize(width, height));
      }, { width, height });
      await page.waitForFunction(({ width, height }) => innerWidth === width && Math.abs(innerHeight - height) <= 1, { width, height });
      await settleLayout();
      const stacked = await page.evaluate(() => document.getElementById("app").classList.contains("stacked"));
      assert.ok(!alreadyStacked || stacked, `Column layout reverted while growing to ${width}×${height}`);
      alreadyStacked ||= stacked;
      modes.push({ height, stacked });
    }
    assert.equal(alreadyStacked, true);
    stackedThresholds.push({ width, modes });
    for (const [provider, limit] of hiddenLimits) await setVisibility(provider, limit, true);
  }
  await page.evaluate(() => window.__TAURI__.window.getCurrentWindow().setSize(new window.__TAURI__.dpi.LogicalSize(320, 600)));
  await page.waitForFunction(() => innerWidth === 320 && innerHeight === 600 && document.getElementById("app").classList.contains("stacked"));
  const priorResetText = await page.evaluate(() => {
    const reset = document.querySelector(".claude [data-key='five_hour'] .reset-time");
    const prior = reset.textContent;
    reset.textContent = "Reset time unavailable until the provider reports the next subscription window";
    return prior;
  });
  await page.evaluate(() => window.__TAURI__.window.getCurrentWindow().setSize(new window.__TAURI__.dpi.LogicalSize(321, 600)));
  await page.waitForFunction(() => Boolean(document.querySelector(".claude [data-key='five_hour'] > .reset-label")));
  assert.equal(await page.evaluate(() => {
    const reset = document.querySelector(".claude [data-key='five_hour'] > .reset-label");
    return reset.scrollWidth <= reset.clientWidth + 1 && reset.getBoundingClientRect().bottom < innerHeight;
  }), true, "Long reset messages should wrap below the bar without clipping");
  await page.evaluate(text => { document.querySelector(".claude [data-key='five_hour'] .reset-time").textContent = text; }, priorResetText);
  console.log("Stacked bars and reset/percentage header alignment:", JSON.stringify(stackedLayouts));

  await page.evaluate(() => window.__TAURI__.window.getCurrentWindow().setSize(new window.__TAURI__.dpi.LogicalSize(500, 500)));
  await page.waitForFunction(() => innerHeight === 500 && document.getElementById("app").classList.contains("stacked"));
  const appearanceSettings = await openSettings();
  const hideLabels = appearanceSettings.getByRole("checkbox", { name: "Hide subscription labels when stacked", exact: true });
  assert.equal(await hideLabels.isChecked(), false);
  await hideLabels.check();
  await page.waitForFunction(() => document.getElementById("app").classList.contains("hide-stacked-subscription-labels") && [...document.querySelectorAll(".plan")].every(element => getComputedStyle(element).display === "none"));
  assert.equal(await page.locator(".provider-name:visible").count(), 3);
  assert.equal(await page.locator(".metric:visible").count(), 7);
  assert.equal((await page.evaluate(() => window.__TAURI__.core.invoke("get_settings"))).visibility.hideSubscriptionLabelsWhenStacked, true);
  await appearanceSettings.screenshot({ path: path.join(artifacts, "app-settings-appearance.png") });
  await page.screenshot({ path: path.join(artifacts, "app-stacked-hidden-plans.png") });
  await page.evaluate(() => window.__TAURI__.window.getCurrentWindow().setSize(new window.__TAURI__.dpi.LogicalSize(500, 300)));
  await page.waitForFunction(() => innerHeight === 300 && !document.getElementById("app").classList.contains("stacked") && [...document.querySelectorAll(".plan")].every(element => getComputedStyle(element).display !== "none"));
  await page.evaluate(() => window.__TAURI__.window.getCurrentWindow().setSize(new window.__TAURI__.dpi.LogicalSize(500, 500)));
  await page.waitForFunction(() => document.getElementById("app").classList.contains("stacked") && [...document.querySelectorAll(".plan")].every(element => getComputedStyle(element).display === "none"));
  await Promise.all([appearanceSettings.waitForEvent("close"), appearanceSettings.getByRole("button", { name: "Close settings" }).click()]);
  const savedAppearance = await openSettings();
  assert.equal(await savedAppearance.getByRole("checkbox", { name: "Hide subscription labels when stacked", exact: true }).isChecked(), true);
  await savedAppearance.getByRole("checkbox", { name: "Hide subscription labels when stacked", exact: true }).uncheck();
  await page.waitForFunction(() => !document.getElementById("app").classList.contains("hide-stacked-subscription-labels") && [...document.querySelectorAll(".plan")].every(element => getComputedStyle(element).display !== "none"));
  await savedAppearance.getByRole("button", { name: "Close settings" }).click();
  console.log("Saved appearance toggle hides plan labels only while stacked; provider names and all limits stay visible.");

  const remainingValues = await page.evaluate(() => [...document.querySelectorAll(".metric")].map(item => ({
    amount: item.querySelector(".bar").getAttribute("aria-valuenow"),
    reset: item.querySelector(".reset-label").textContent,
    hypothetical: item.querySelector(".reset-label").title.includes("if started now"),
  })));
  const usageSettings = await openSettings();
  const usedToggle = usageSettings.getByRole("checkbox", { name: "Show usage used", exact: true });
  assert.equal(await usedToggle.isChecked(), false, "Remaining capacity stays the default");
  await usedToggle.check();
  await page.waitForFunction(() => document.getElementById("app").getAttribute("aria-label").endsWith("percentages used"));
  const usedValues = await page.evaluate(() => [...document.querySelectorAll(".metric")].map(item => ({
    amount: item.querySelector(".bar").getAttribute("aria-valuenow"),
    fill: parseFloat(item.querySelector(".bar i").style.width),
    label: item.querySelector(".bar").getAttribute("aria-label"),
    title: item.title,
    reset: item.querySelector(".reset-label").textContent,
    value: item.querySelector(".value").textContent,
  })));
  for (const [index, used] of usedValues.entries()) {
    assert.ok(used.label.endsWith(", used"));
    if (remainingValues[index].amount === null) {
      assert.equal(used.amount, null);
      assert.equal(used.value, "—");
      assert.equal(used.fill, 0);
      assert.equal(used.reset, remainingValues[index].reset);
      continue;
    }
    const amount = Number(used.amount);
    assert.notEqual(used.amount, null);
    assert.ok(Math.abs(Number(remainingValues[index].amount) + amount - 100) < 1e-8);
    // CSS serializes percentage widths with fewer digits than JSON numbers.
    assert.ok(Math.abs(used.fill - amount) < 1e-4, JSON.stringify(used));
    assert.ok(used.title.includes("% used"));
    // A hypothetical reset rolls with the clock and may cross a minute here.
    if (!remainingValues[index].hypothetical) assert.equal(used.reset, remainingValues[index].reset);
    assert.equal(used.value, amount > 0 && amount < 1 ? amount.toFixed(1) : String(Math.round(amount)));
  }
  assert.equal((await page.evaluate(() => window.__TAURI__.core.invoke("get_settings"))).visibility.showUsageUsed, true);
  for (const [width, height] of [[320, 220], [500, 500]]) {
    await page.evaluate(({ width, height }) => window.__TAURI__.window.getCurrentWindow().setSize(new window.__TAURI__.dpi.LogicalSize(width, height)), { width, height });
    await page.waitForFunction(({ width, height }) => innerWidth === width && innerHeight === height, { width, height });
    await settleLayout();
    assert.equal(await page.evaluate(() => [...document.querySelectorAll(".metric-head,.reset-label")].filter(item => item.scrollWidth > item.clientWidth + 1).length), 0);
    await page.screenshot({ path: path.join(artifacts, `app-used-${width}x${height}.png`), animations: "disabled" });
  }
  await usageSettings.screenshot({ path: path.join(artifacts, "app-settings-used.png") });
  await Promise.all([usageSettings.waitForEvent("close"), usageSettings.getByRole("button", { name: "Close settings" }).click()]);
  const savedUsageSettings = await openSettings();
  assert.equal(await savedUsageSettings.getByRole("checkbox", { name: "Show usage used", exact: true }).isChecked(), true);
  await savedUsageSettings.getByRole("checkbox", { name: "Show usage used", exact: true }).uncheck();
  await page.waitForFunction(() => document.getElementById("app").getAttribute("aria-label").endsWith("percentages remaining"));
  const restoredValues = await page.evaluate(() => [...document.querySelectorAll(".bar")].map(bar => bar.getAttribute("aria-valuenow")));
  assert.deepEqual(restoredValues, remainingValues.map(item => item.amount));
  await savedUsageSettings.getByRole("button", { name: "Close settings" }).click();
  console.log("Used mode complements available values and fills, updates labels/tooltips, fits compact/stacked views, and saves its choice.");

  await page.evaluate(() => window.__TAURI__.window.getCurrentWindow().setSize(new window.__TAURI__.dpi.LogicalSize(500, 300)));
  const before = await page.evaluate(() => window.__TAURI__.core.invoke("get_snapshot"));
  await page.evaluate(async prior => {
    window.__peterMeterSmokeBefore = prior;
    window.__peterMeterSmokeLatest = Object.fromEntries(prior.map(state => [state.provider, state]));
    window.__peterMeterSmokeStop = await window.__TAURI__.event.listen("quota-updated", event => {
      window.__peterMeterSmokeLatest[event.payload.provider] = event.payload;
    });
  }, before);
  await page.getByRole("button", { name: "Minimize", exact: true }).click();
  assert.equal(await page.evaluate(() => window.__TAURI__.window.getCurrentWindow().isMinimized()), true);
  console.log("Window minimized; waiting for a complete automatic refresh cycle…");
  await page.waitForFunction(() => window.__peterMeterSmokeBefore.every(prior => {
    const current = window.__peterMeterSmokeLatest[prior.provider];
    return !current.error && current.snapshot?.observedAt > prior.snapshot.observedAt;
  }), null, { timeout: 90_000, polling: 1000 });
  const after = await page.evaluate(() => window.__TAURI__.core.invoke("get_snapshot"));
  assert.ok(after.every(state => !state.error && state.snapshot.observedAt > before.find(prior => prior.provider === state.provider).snapshot.observedAt));
  const refreshIntervals = after.map(state => ({ provider: state.provider, seconds: state.snapshot.observedAt - before.find(prior => prior.provider === state.provider).snapshot.observedAt }));
  await page.evaluate(async () => {
    const win = window.__TAURI__.window.getCurrentWindow();
    await win.unminimize();
    await win.show();
  });
  console.log("All three providers refreshed automatically while minimized:", JSON.stringify(refreshIntervals));
  assert.deepEqual(errors, []);
  const results = { checkedAt: new Date().toISOString(), layouts, narrowLayouts, visibilityLayouts, stackedLayouts, stackedThresholds, refreshIntervals, providers: initial.map(state => ({ provider: state.provider, windows: Object.keys(state.snapshot.windows) })), errors };
  await writeFile(path.join(artifacts, "smoke-results.json"), JSON.stringify(results, null, 2));
  await page.evaluate(hidden => window.__TAURI__.core.invoke("set_stacked_labels_hidden", { hidden }), originalVisibility.hideSubscriptionLabelsWhenStacked ?? false);
  await page.evaluate(enabled => window.__TAURI__.core.invoke("set_show_usage_used", { enabled }), originalVisibility.showUsageUsed ?? false);
  for (const [provider, subscription] of subscriptionEntries(originalVisibility)) {
    for (const [limit, enabled] of Object.entries(subscription.limits)) await setVisibility(provider, limit, enabled);
    await setVisibility(provider, null, subscription.enabled);
  }
  // Exercise shutdown with a second native window still open.
  await openSettings();
  await page.evaluate(() => window.__TAURI__.window.getCurrentWindow().close()).catch(error => {
    if (!String(error).includes("Target page, context or browser has been closed")) throw error;
  });
  await Promise.race([
    new Promise(resolve => child.exitCode !== null ? resolve() : child.once("exit", resolve)),
    new Promise((_, reject) => setTimeout(() => reject(new Error("App stayed running with settings open")), 5000)),
  ]);
  console.log("Desktop smoke test passed.");
} catch (error) {
  if (page) await page.screenshot({ path: path.join(artifacts, "smoke-failure.png") }).catch(() => {});
  throw error;
} finally {
  if (page && !page.isClosed() && originalVisibility) {
    await page.evaluate(hidden => window.__TAURI__.core.invoke("set_stacked_labels_hidden", { hidden }), originalVisibility.hideSubscriptionLabelsWhenStacked ?? false).catch(() => {});
    await page.evaluate(enabled => window.__TAURI__.core.invoke("set_show_usage_used", { enabled }), originalVisibility.showUsageUsed ?? false).catch(() => {});
    for (const [provider, subscription] of subscriptionEntries(originalVisibility)) {
      for (const [limit, enabled] of Object.entries(subscription.limits)) await page.evaluate(args => window.__TAURI__.core.invoke("set_visibility", args), { provider, limit, enabled }).catch(() => {});
      await page.evaluate(args => window.__TAURI__.core.invoke("set_visibility", args), { provider, limit: null, enabled: subscription.enabled }).catch(() => {});
    }
  }
  if (page) await page.evaluate(() => window.__TAURI__.window.getCurrentWindow().close()).catch(() => {});
  if (browser) await browser.close().catch(() => {});
  if (child.exitCode === null) {
    await Promise.race([new Promise(resolve => child.once("exit", resolve)), new Promise(resolve => setTimeout(resolve, 3000))]);
    if (child.exitCode === null) child.kill();
  }
}
