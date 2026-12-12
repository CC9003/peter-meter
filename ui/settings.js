import { PROVIDERS } from "./model.mjs";

const tauri = window.__TAURI__;
const root = document.getElementById("subscriptions");
const controls = new Map();
let pending = Promise.resolve();

for (const provider of PROVIDERS) {
  const group = document.createElement("div");
  group.className = `subscription-setting ${provider.id}`;
  group.innerHTML = `
    <label class="subscription-toggle"><input type="checkbox" data-provider="${provider.id}" disabled>
      <span class="provider-logo" aria-hidden="true"></span><span>${provider.name}</span></label>
    <div class="limit-toggles" role="group" aria-label="${provider.name} limits">${provider.metrics.map(metric => `
      <label><input type="checkbox" data-provider="${provider.id}" data-limit="${metric.key}" disabled>
        <span data-label="${metric.key}">${metric.label}</span></label>`).join("")}</div>`;
  root.append(group);
  controls.set(provider.id, group);
}

function render(visibility) {
  const hideLabels = document.getElementById("hide-stacked-labels");
  hideLabels.checked = visibility.hideSubscriptionLabelsWhenStacked === true;
  hideLabels.disabled = false;
  const showUsed = document.getElementById("show-usage-used");
  showUsed.checked = visibility.showUsageUsed === true;
  showUsed.disabled = false;
  const jolly = document.getElementById("jolly-theme");
  jolly.checked = visibility.jollyTheme === true;
  jolly.disabled = false;
  document.querySelector(".pm-window").classList.toggle("jolly", jolly.checked);
  for (const provider of PROVIDERS) {
    const subscription = visibility[provider.id];
    for (const input of controls.get(provider.id).querySelectorAll("input")) {
      input.checked = input.dataset.limit ? subscription.limits[input.dataset.limit] !== false : subscription.enabled;
      input.disabled = Boolean(input.dataset.limit) && !subscription.enabled;
    }
  }
}

function renderLabels(compact) {
  for (const provider of PROVIDERS) for (const metric of provider.metrics) {
    controls.get(provider.id).querySelector(`[data-label="${metric.key}"]`).textContent = compact ? metric.short : metric.label;
  }
}

function showError(error) {
  const status = document.getElementById("settings-status");
  status.textContent = "Could not save settings. Please try again.";
  status.title = String(error);
}

async function start() {
  if (!tauri) return;
  const win = tauri.window.getCurrentWindow();
  document.getElementById("close").addEventListener("click", () => win.close());
  document.addEventListener("keydown", event => { if (event.key === "Escape") win.close(); });
  document.getElementById("titlebar").addEventListener("mousedown", event => {
    if (event.button === 0 && !event.target.closest("button")) win.startDragging();
  });
  await tauri.event.listen("visibility-changed", event => render(event.payload));
  let receivedLabels = false;
  await tauri.event.listen("main-labels-changed", event => {
    receivedLabels = true;
    renderLabels(event.payload);
  });
  const settings = await tauri.core.invoke("get_settings");
  render(settings.visibility);
  if (!receivedLabels) renderLabels(settings.compactLabels);
  document.querySelector(".settings-content").addEventListener("change", event => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) return;
    let command = "set_visibility";
    let args = { provider: input.dataset.provider, limit: input.dataset.limit ?? null, enabled: input.checked };
    if (input.id === "hide-stacked-labels") {
      command = "set_stacked_labels_hidden";
      args = { hidden: input.checked };
    } else if (input.id === "show-usage-used") {
      command = "set_show_usage_used";
      args = { enabled: input.checked };
    } else if (input.id === "jolly-theme") {
      command = "set_jolly_theme";
      args = { enabled: input.checked };
    }
    // Keep rapid clicks in order; each command changes a single setting.
    pending = pending.then(async () => {
      try {
        render(await tauri.core.invoke(command, args));
        document.getElementById("settings-status").textContent = "";
      } catch (error) {
        showError(error);
        const current = await tauri.core.invoke("get_settings");
        render(current.visibility);
      }
    }).catch(showError);
  });
}

start().catch(showError);
