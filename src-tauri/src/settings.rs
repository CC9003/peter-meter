use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, fs, path::PathBuf, sync::Mutex};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Subscription {
    pub enabled: bool,
    pub limits: BTreeMap<String, bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(default)]
pub struct Visibility {
    pub claude: Subscription,
    pub codex: Subscription,
    pub antigravity: Subscription,
    #[serde(rename = "hideSubscriptionLabelsWhenStacked")]
    pub hide_subscription_labels_when_stacked: bool,
    #[serde(rename = "showUsageUsed")]
    pub show_usage_used: bool,
    #[serde(rename = "jollyTheme")]
    pub jolly_theme: bool,
}

impl Default for Visibility {
    fn default() -> Self {
        let standard = Subscription {
            enabled: true,
            limits: [("five_hour".into(), true), ("seven_day".into(), true)].into(),
        };
        let mut antigravity = standard.clone();
        antigravity.limits.insert("argon_seven_day".into(), false);
        Self {
            claude: standard.clone(),
            codex: standard,
            antigravity,
            hide_subscription_labels_when_stacked: true,
            show_usage_used: false,
            jolly_theme: true,
        }
    }
}

impl Visibility {
    fn change(&mut self, provider: &str, limit: Option<&str>, enabled: bool) -> Result<(), String> {
        let subscription = match provider {
            "claude" => &mut self.claude,
            "codex" => &mut self.codex,
            "antigravity" => &mut self.antigravity,
            _ => return Err("Unknown subscription".into()),
        };
        if let Some(limit) = limit {
            *subscription.limits.get_mut(limit).ok_or("Unknown limit")? = enabled;
        } else {
            subscription.enabled = enabled;
        }
        Ok(())
    }

    fn subscription_enabled(&self, provider: &str) -> bool {
        match provider {
            "claude" => self.claude.enabled,
            "codex" => self.codex.enabled,
            "antigravity" => self.antigravity.enabled,
            _ => true,
        }
    }
}

pub struct SettingsStore {
    path: PathBuf,
    visibility: Mutex<Visibility>,
}

impl SettingsStore {
    pub fn load(path: PathBuf) -> Self {
        let visibility = fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        Self {
            path,
            visibility: Mutex::new(visibility),
        }
    }

    /// Unknown or poisoned state keeps polling, the conservative default.
    pub fn provider_enabled(&self, provider: &str) -> bool {
        self.visibility
            .lock()
            .map(|visibility| visibility.subscription_enabled(provider))
            .unwrap_or(true)
    }

    fn update(
        &self,
        app: &AppHandle,
        change: impl FnOnce(&mut Visibility) -> Result<(), String>,
    ) -> Result<Visibility, String> {
        let mut current = self.visibility.lock().map_err(|error| error.to_string())?;
        let mut next = current.clone();
        change(&mut next)?;
        let bytes = serde_json::to_vec_pretty(&next).map_err(|error| error.to_string())?;
        let parent = self.path.parent().ok_or("Settings directory unavailable")?;
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        let temporary = self.path.with_extension("json.tmp");
        fs::write(&temporary, bytes).map_err(|error| error.to_string())?;
        fs::rename(temporary, &self.path).map_err(|error| error.to_string())?;
        *current = next.clone();
        app.emit("visibility-changed", &next)
            .map_err(|error| error.to_string())?;
        Ok(next)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsView {
    visibility: Visibility,
    compact_labels: bool,
}

#[tauri::command]
pub fn get_settings(
    app: AppHandle,
    store: State<'_, SettingsStore>,
) -> Result<SettingsView, String> {
    let main = app
        .get_webview_window("main")
        .ok_or("Main window unavailable")?;
    let scale = main.scale_factor().map_err(|error| error.to_string())?;
    let width = main.inner_size().map_err(|error| error.to_string())?.width as f64 / scale;
    Ok(SettingsView {
        visibility: store
            .visibility
            .lock()
            .map_err(|error| error.to_string())?
            .clone(),
        // The main container excludes its two one-pixel borders.
        compact_labels: width - 2.0 <= 390.0,
    })
}

#[tauri::command]
pub fn set_visibility(
    app: AppHandle,
    store: State<'_, SettingsStore>,
    provider: String,
    limit: Option<String>,
    enabled: bool,
) -> Result<Visibility, String> {
    store.update(&app, |next| {
        next.change(&provider, limit.as_deref(), enabled)
    })
}

#[tauri::command]
pub fn set_stacked_labels_hidden(
    app: AppHandle,
    store: State<'_, SettingsStore>,
    hidden: bool,
) -> Result<Visibility, String> {
    store.update(&app, |next| {
        next.hide_subscription_labels_when_stacked = hidden;
        Ok(())
    })
}

#[tauri::command]
pub fn set_show_usage_used(
    app: AppHandle,
    store: State<'_, SettingsStore>,
    enabled: bool,
) -> Result<Visibility, String> {
    store.update(&app, |next| {
        next.show_usage_used = enabled;
        Ok(())
    })
}

#[tauri::command]
pub fn set_jolly_theme(
    app: AppHandle,
    store: State<'_, SettingsStore>,
    enabled: bool,
) -> Result<Visibility, String> {
    store.update(&app, |next| {
        next.jolly_theme = enabled;
        Ok(())
    })
}

// Create WebView2 off the Windows UI thread to avoid a synchronous IPC deadlock.
#[tauri::command]
pub async fn open_settings(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("settings") {
        window.show().map_err(|error| error.to_string())?;
        return window.set_focus().map_err(|error| error.to_string());
    }
    let main = app
        .get_webview_window("main")
        .ok_or("Main window unavailable")?;
    WebviewWindowBuilder::new(&app, "settings", WebviewUrl::App("settings.html".into()))
        .title("Peter Meter settings")
        .inner_size(320.0, 525.0)
        .resizable(false)
        .decorations(false)
        .background_color(tauri::webview::Color(18, 10, 6, 255))
        .skip_taskbar(true)
        .parent(&main)
        .map_err(|error| error.to_string())?
        .center()
        .build()
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn older_settings_keep_choices_and_use_current_appearance_defaults() {
        let mut saved = serde_json::to_value(Visibility::default()).unwrap();
        assert_eq!(saved["antigravity"]["limits"]["argon_seven_day"], false);
        for provider in ["claude", "codex", "antigravity"] {
            assert_eq!(saved[provider]["enabled"], true);
            assert_eq!(saved[provider]["limits"]["five_hour"], true);
            assert_eq!(saved[provider]["limits"]["seven_day"], true);
        }
        saved
            .as_object_mut()
            .unwrap()
            .remove("hideSubscriptionLabelsWhenStacked");
        saved.as_object_mut().unwrap().remove("showUsageUsed");
        saved.as_object_mut().unwrap().remove("jollyTheme");
        saved["claude"]["enabled"] = serde_json::Value::Bool(false);
        saved["antigravity"]["limits"]["argon_seven_day"] = serde_json::Value::Bool(true);
        let restored: Visibility = serde_json::from_value(saved).unwrap();
        assert!(!restored.claude.enabled);
        assert!(restored.antigravity.limits["argon_seven_day"]);
        assert!(restored.hide_subscription_labels_when_stacked);
        assert!(!restored.show_usage_used);
        assert!(restored.jolly_theme);
    }

    #[test]
    fn subscription_switch_preserves_individual_choices_and_round_trips() {
        let mut visibility = Visibility::default();
        visibility
            .change("antigravity", Some("argon_seven_day"), false)
            .unwrap();
        visibility.change("antigravity", None, false).unwrap();
        visibility.change("antigravity", None, true).unwrap();
        visibility.hide_subscription_labels_when_stacked = false;
        visibility.show_usage_used = true;
        let restored: Visibility =
            serde_json::from_slice(&serde_json::to_vec(&visibility).unwrap()).unwrap();
        assert!(restored.antigravity.enabled);
        assert!(restored.antigravity.limits["five_hour"]);
        assert!(!restored.antigravity.limits["argon_seven_day"]);
        assert!(restored.claude.enabled);
        assert!(!restored.hide_subscription_labels_when_stacked);
        assert!(restored.show_usage_used);
        assert!(visibility
            .change("claude", Some("argon_seven_day"), false)
            .is_err());
        assert!(visibility.change("unknown", None, false).is_err());
    }

    #[test]
    fn unticked_subscription_is_reported_disabled_only_for_that_provider() {
        let mut visibility = Visibility::default();
        assert!(visibility.subscription_enabled("antigravity"));
        visibility.change("antigravity", None, false).unwrap();
        assert!(!visibility.subscription_enabled("antigravity"));
        assert!(visibility.subscription_enabled("claude"));
        assert!(visibility.subscription_enabled("codex"));
    }
}
