import { PROVIDERS, displayPercent, formatPercent, formatReset, expired, providerStatus, unstartedSession } from "./model.mjs";
import { defaultVisibility, visibleMetrics, heightForRows, fullHeightFromRows, MIN_WINDOW_WIDTH, minimumHeightForRows } from "./visibility.mjs";

const providerElements = new Map();
const states = new Map();
const root = document.getElementById("providers");
let visibility = defaultVisibility();
let visibleRows = 3;
let fullHeight = 300;
let lastAppliedHeight = null;
let visibilityQueue = Promise.resolve();
let layoutFrame = 0;
let lastMinimumHeight = null;

function scheduleLayout() {
  if (layoutFrame) return;
  layoutFrame = requestAnimationFrame(() => {
    layoutFrame = 0;
    updateLayout();
  });
}

function updateLayout() {
  const app = document.getElementById("app");
  const providers = [...providerElements.values()].filter(view => !view.section.hidden);
  if (root.hidden || !providers.length) {
    app.classList.remove("stacked");
    return;
  }

  // Try full-width bars first, then measure their actual required height.
  // Only the outer window is observed, so trying a layout cannot resize-loop.
  app.classList.add("stacked");
  const contentStyle = getComputedStyle(root);
  let required = parseFloat(contentStyle.paddingTop) + parseFloat(contentStyle.paddingBottom)
    + parseFloat(contentStyle.rowGap) * (providers.length - 1);
  for (const view of providers) {
    const items = [...view.metrics.values()].filter(item => !item.element.hidden);
    for (const item of items) {
      item.resetLabel.classList.add("measure-reset");
      const inlineWidth = item.label.scrollWidth + item.value.parentElement.scrollWidth
        + item.resetLabel.getBoundingClientRect().width + 24;
      item.resetLabel.classList.remove("measure-reset");
      if (inlineWidth <= item.element.clientWidth) item.head.insertBefore(item.resetLabel, item.value.parentElement);
      else item.element.append(item.resetLabel);
    }
    const height = view.section.querySelector(".provider-heading").getBoundingClientRect().height
      + parseFloat(getComputedStyle(view.section).rowGap)
      + items.reduce((total, item) => total + item.element.getBoundingClientRect().height, 0)
      + parseFloat(getComputedStyle(view.section.querySelector(".metrics")).rowGap) * (items.length - 1);
    // Give each provider its intrinsic height before sharing any extra room.
    view.section.style.setProperty("--stack-min-height", `${height}px`);
    required += height;
  }
  if (required <= root.clientHeight) return;

  app.classList.remove("stacked");
  for (const view of providerElements.values()) for (const item of view.metrics.values()) item.element.append(item.resetLabel);
}

function renderVisibility() {
  document.getElementById("app").setAttribute("aria-label", `Subscription usage limits, percentages ${visibility.showUsageUsed ? "used" : "remaining"}`);
  document.getElementById("app").classList.toggle("hide-stacked-subscription-labels", visibility.hideSubscriptionLabelsWhenStacked === true);
  document.getElementById("app").classList.toggle("jolly", visibility.jollyTheme === true);
  let rows = 0;
  for (const provider of PROVIDERS) {
    const view = providerElements.get(provider.id);
    const metrics = visibleMetrics(provider, visibility);
    view.section.hidden = metrics.length === 0;
    if (metrics.length) rows++;
    for (const metric of provider.metrics) view.metrics.get(metric.key).element.hidden = !metrics.includes(metric);
    view.section.style.setProperty("--visible-limits", Math.max(1, metrics.length));
  }
  root.style.gridTemplateRows = `repeat(${Math.max(1, rows)}, minmax(0, 1fr))`;
  root.hidden = rows === 0;
  document.getElementById("empty-state").hidden = rows !== 0;
  scheduleLayout();
  return rows;
}

async function applyVisibility(next, appWindow, dpi) {
  visibility = next;
  const rows = renderVisibility();
  PROVIDERS.forEach(renderProvider);
  if (rows === visibleRows) return;
  const current = (await appWindow.innerSize()).toLogical(await appWindow.scaleFactor());
  if (visibleRows > 0 && (lastAppliedHeight === null || Math.abs(current.height - lastAppliedHeight) > 1)) {
    fullHeight = fullHeightFromRows(current.height, visibleRows);
  }
  const height = heightForRows(fullHeight, rows);
  const minimum = minimumHeightForRows(current.width, rows);
  await appWindow.setMinSize(new dpi.LogicalSize(MIN_WINDOW_WIDTH, minimum));
  lastMinimumHeight = minimum;
  const appliedHeight = Math.max(height, minimum);
  await appWindow.setSize(new dpi.LogicalSize(current.width, appliedHeight));
  lastAppliedHeight = appliedHeight;
  visibleRows = rows;
}

// These definitions are local constants. Provider output is only assigned through textContent.
for (const definition of PROVIDERS) {
  const section = document.createElement("section");
  section.className = `provider-block ${definition.id}`;
  section.style.setProperty("--visible-limits", definition.metrics.length);
  section.setAttribute("aria-label", `${definition.name} subscription limits`);
  section.innerHTML = `
    <div class="provider-heading">
      <span class="provider-logo" aria-hidden="true"></span>
      <span class="provider-name">${definition.name}</span>
      <span class="provider-status" role="status">Connecting…</span>
      <span class="plan"><span class="long">${definition.plan}</span><span class="short">${definition.shortPlan}</span></span>
    </div>
    <div class="metrics">${definition.metrics.map(metric => `
      <div class="metric" data-key="${metric.key}">
        <div class="metric-head">
          <span class="metric-label"><span class="long">${metric.label}</span><span class="short">${metric.short}</span></span>
          <span class="metric-value num"><span class="value">—</span><small hidden>%</small></span>
        </div>
        <div class="bar" role="meter" aria-label="${definition.name}, ${metric.label}, remaining" aria-valuemin="0" aria-valuemax="100"><i></i></div>
        <div class="reset-label num"><span class="reset-prefix" hidden>Resets </span><span class="reset-time">Waiting for usage…</span></div>
      </div>`).join("")}</div>`;
  root.append(section);
  const metrics = new Map([...section.querySelectorAll(".metric")].map(element => [element.dataset.key, {
    element, value: element.querySelector(".value"), unit: element.querySelector("small"),
    bar: element.querySelector(".bar"), fill: element.querySelector(".bar i"),
    reset: element.querySelector(".reset-time"), prefix: element.querySelector(".reset-prefix"),
    head: element.querySelector(".metric-head"), label: element.querySelector(".metric-label"), resetLabel: element.querySelector(".reset-label"),
  }]));
  providerElements.set(definition.id, { section, status: section.querySelector(".provider-status"), metrics });
}

function renderProvider(definition) {
  const mode = visibility.showUsageUsed ? "used" : "remaining";
  const state = states.get(definition.id);
  const view = providerElements.get(definition.id);
  const status = providerStatus(state);
  view.status.textContent = status;
  view.status.hidden = !status;
  view.section.classList.toggle("has-status", Boolean(status));
  const observed = state?.snapshot?.observedAt;
  view.section.title = [state?.error, observed ? `Last checked ${new Date(observed * 1000).toLocaleTimeString()}` : "", state?.nextRefreshAt ? `Next automatic check ${new Date(state.nextRefreshAt * 1000).toLocaleTimeString()}` : ""].filter(Boolean).join("\n");
  for (const metric of definition.metrics) {
    const quota = state?.snapshot?.windows[metric.key];
    const item = view.metrics.get(metric.key);
    const isExpired = expired(quota);
    const amount = !isExpired ? displayPercent(quota?.remainingPercent, visibility.showUsageUsed) : null;
    const percent = formatPercent(amount);
    item.value.textContent = percent ?? "—";
    item.unit.hidden = percent === null;
    item.fill.style.width = `${amount ?? 0}%`;
    item.element.classList.toggle("expired", isExpired);
    if (percent === null) item.bar.removeAttribute("aria-valuenow");
    else item.bar.setAttribute("aria-valuenow", String(amount));
    item.bar.setAttribute("aria-label", `${definition.name}, ${metric.label}, ${mode}`);
    const reset = state?.snapshot && !quota ? "Unavailable" : formatReset(quota, metric.weekly);
    item.reset.textContent = reset;
    item.prefix.hidden = !quota || isExpired;
    item.resetLabel.title = !metric.weekly && unstartedSession(quota) ? "Reset time if started now (5-hour session)." : "";
    item.element.title = percent === null ? reset : `${percent}% ${mode}${status === "Stale" ? " (last known)" : ""}`;
  }
  scheduleLayout();
}

function accept(state) {
  const definition = PROVIDERS.find(provider => provider.id === state.provider);
  if (!definition) return;
  const existing = states.get(state.provider);
  if ((existing?.nextRefreshAt ?? 0) > (state.nextRefreshAt ?? 0)) return;
  states.set(state.provider, state);
  renderProvider(definition);
}

function showWindowError(error) {
  const status = document.getElementById("window-status");
  status.textContent = "Window action failed";
  status.title = String(error);
}

async function start() {
  const tauri = window.__TAURI__;
  if (!tauri) {
    for (const definition of PROVIDERS) accept({ provider: definition.id, snapshot: null, error: "Open Peter Meter as a desktop app." });
    return;
  }
  const appWindow = tauri.window.getCurrentWindow();
  document.getElementById("settings").addEventListener("click", async event => {
    const button = event.currentTarget;
    button.disabled = true;
    try { await tauri.core.invoke("open_settings"); }
    catch (error) { showWindowError(error); }
    finally { button.disabled = false; }
  });
  document.getElementById("pin").addEventListener("click", async event => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const pinned = !(await appWindow.isAlwaysOnTop());
      await appWindow.setAlwaysOnTop(pinned);
      button.setAttribute("aria-pressed", String(pinned));
      button.title = pinned ? "Always on top: on" : "Always on top: off";
    } catch (error) { showWindowError(error); }
    finally { button.disabled = false; }
  });
  document.getElementById("minimize").addEventListener("click", () => appWindow.minimize().catch(showWindowError));
  document.getElementById("close").addEventListener("click", () => appWindow.close().catch(showWindowError));
  document.getElementById("titlebar").addEventListener("mousedown", event => {
    if (event.button === 0 && !event.target.closest("button")) appWindow.startDragging().catch(showWindowError);
  });
  for (const edge of document.querySelectorAll("[data-edge]")) edge.addEventListener("mousedown", event => {
    if (event.button !== 0) return;
    event.preventDefault();
    appWindow.startResizeDragging(edge.dataset.edge).catch(showWindowError);
  });
  try {
    let receivedVisibility = false;
    const queueVisibility = next => {
      visibilityQueue = visibilityQueue.then(() => applyVisibility(next, appWindow, tauri.dpi)).catch(showWindowError);
      return visibilityQueue;
    };
    await tauri.event.listen("visibility-changed", event => {
      receivedVisibility = true;
      queueVisibility(event.payload);
    });
    const settings = await tauri.core.invoke("get_settings");
    if (!receivedVisibility) await queueVisibility(settings.visibility);
    let compactLabels;
    new ResizeObserver(() => {
      // Serialize native constraints with visibility changes. A resize must not
      // restore the old 320px minimum or use an obsolete visible-row count.
      visibilityQueue = visibilityQueue.then(async () => {
        const minimum = minimumHeightForRows(innerWidth, visibleRows);
        if (minimum === lastMinimumHeight) return;
        await appWindow.setMinSize(new tauri.dpi.LogicalSize(MIN_WINDOW_WIDTH, minimum));
        lastMinimumHeight = minimum;
        if (innerHeight < minimum) await appWindow.setSize(new tauri.dpi.LogicalSize(innerWidth, minimum));
      }).catch(showWindowError);
      const compact = document.getElementById("app").clientWidth <= 390;
      if (compact === compactLabels) return;
      compactLabels = compact;
      tauri.event.emit("main-labels-changed", compact).catch(showWindowError);
    }).observe(document.getElementById("app"));
    // Subscribe first to avoid missing the first fast collector response.
    await tauri.event.listen("quota-updated", event => accept(event.payload));
    for (const state of await tauri.core.invoke("get_snapshot")) accept(state);
  } catch {
    for (const definition of PROVIDERS) accept({ provider: definition.id, snapshot: null, error: "Could not connect to the local quota collector." });
  }
  await appWindow.show().catch(showWindowError);
  // Re-evaluate expired/stale observations after sleep, without a rendering loop.
  setInterval(() => PROVIDERS.forEach(renderProvider), 30_000);
  window.addEventListener("pageshow", () => PROVIDERS.forEach(renderProvider));
}

PROVIDERS.forEach(renderProvider);
new ResizeObserver(scheduleLayout).observe(document.getElementById("app"));
document.fonts.ready.then(scheduleLayout);
start();
