import { PROVIDERS } from "./model.mjs";

export const MIN_WINDOW_WIDTH = 224;

// Narrow columns need more vertical room for labels and long reset messages.
// Width is the outer logical window width; CSS container queries exclude its border.
export function minimumHeightForRows(width, rows) {
  return heightForRows(width <= 280 ? 280 : 220, rows);
}

export function defaultVisibility() {
  return {
    hideSubscriptionLabelsWhenStacked: true,
    showUsageUsed: false,
    jollyTheme: true,
    ...Object.fromEntries(PROVIDERS.map(provider => [provider.id, {
      enabled: true,
      limits: Object.fromEntries(provider.metrics.map(metric => [metric.key, metric.key !== "argon_seven_day"])),
    }])),
  };
}

export function visibleMetrics(provider, visibility) {
  const subscription = visibility[provider.id];
  return subscription.enabled ? provider.metrics.filter(metric => subscription.limits[metric.key] !== false) : [];
}

// Keep the user's chosen row height, with space for chrome and content padding.
// All three rows still fit at the original 320 × 220 minimum.
export function heightForRows(fullHeight, rows) {
  return rows === 0 ? 96 : Math.round(60 + (fullHeight - 60) * rows / 3);
}

export function fullHeightFromRows(height, rows) {
  return Math.max(220, 60 + (height - 60) * 3 / rows);
}
