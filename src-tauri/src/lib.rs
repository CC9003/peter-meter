mod collectors;
mod model;
mod settings;
#[cfg(windows)]
mod windows_client;

use chrono::Utc;
use model::{retry_delay, Provider, ProviderState};
use std::{
    collections::BTreeMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::{Emitter, Manager, State};
use tokio::sync::{watch, RwLock};

type Quotas = Arc<RwLock<BTreeMap<String, ProviderState>>>;

#[tauri::command]
async fn get_snapshot(state: State<'_, Quotas>) -> Result<Vec<ProviderState>, String> {
    Ok(state.read().await.values().cloned().collect())
}

pub async fn probe_once() -> bool {
    let work = match collectors::prepare_work_dir() {
        Ok(work) => work,
        Err(error) => {
            eprintln!("{error}");
            return false;
        }
    };
    let mut success = true;
    for provider in Provider::ALL {
        let result = collectors::collect(provider, &work).await;
        let mut state = ProviderState::pending(provider);
        if result.is_err() {
            success = false;
        }
        state.apply(result, Utc::now().timestamp() + 60);
        println!(
            "{}",
            serde_json::to_string(&state).expect("Quota serialization")
        );
    }
    success
}

pub fn run() {
    let state: Quotas = Arc::new(RwLock::new(
        Provider::ALL
            .into_iter()
            .map(|provider| (provider.id().into(), ProviderState::pending(provider)))
            .collect(),
    ));
    let (shutdown, _) = watch::channel(false);
    let tasks = Arc::new(Mutex::new(Vec::new()));
    let worker_shutdown = shutdown.clone();
    let worker_tasks = tasks.clone();
    let shutdown_complete = Arc::new(AtomicBool::new(false));
    let app = tauri::Builder::default()
        .manage(state.clone())
        .invoke_handler(tauri::generate_handler![
            get_snapshot,
            settings::get_settings,
            settings::set_visibility,
            settings::set_stacked_labels_hidden,
            settings::set_show_usage_used,
            settings::set_jolly_theme,
            settings::open_settings
        ])
        .setup(move |app| {
            app.manage(settings::SettingsStore::load(
                app.path().app_config_dir()?.join("settings.json"),
            ));
            let work = collectors::prepare_work_dir().map_err(std::io::Error::other)?;
            for (index, provider) in Provider::ALL.into_iter().enumerate() {
                let work = work.clone();
                let state = state.clone();
                let handle = app.handle().clone();
                let mut stop = worker_shutdown.subscribe();
                let task = tauri::async_runtime::spawn(async move {
                    // Stagger helper launches so the widget doesn't create three startup peaks at once.
                    tokio::select! {
                        _ = stop.changed() => return,
                        _ = tokio::time::sleep(Duration::from_millis(index as u64 * 1500)) => {}
                    }
                    let mut failures = 0_u32;
                    loop {
                        // An unticked subscription launches no helper at all; settings are re-checked each second.
                        if !handle
                            .state::<settings::SettingsStore>()
                            .provider_enabled(provider.id())
                        {
                            tokio::select! {
                                _ = stop.changed() => return,
                                _ = tokio::time::sleep(Duration::from_secs(1)) => {}
                            }
                            continue;
                        }
                        let result = tokio::select! {
                            _ = stop.changed() => return,
                            result = collectors::collect(provider, &work) => result,
                        };
                        failures = if result.is_ok() {
                            0
                        } else {
                            failures.saturating_add(1)
                        };
                        let delay = retry_delay(failures);
                        let next = Utc::now().timestamp() + delay as i64;
                        let value = {
                            let mut lock = state.write().await;
                            let value = lock.get_mut(provider.id()).expect("Known provider");
                            value.apply(result, next);
                            value.clone()
                        };
                        let _ = handle.emit("quota-updated", &value);
                        tokio::select! {
                            _ = stop.changed() => return,
                            _ = tokio::time::sleep(Duration::from_secs(delay)) => {}
                        }
                    }
                });
                worker_tasks.lock().expect("Worker list").push(task);
            }
            // A bad frontend should never leave an invisible process with no window to close.
            let window = app
                .get_webview_window("main")
                .expect("Configured main window");
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_secs(3)).await;
                let _ = window.show();
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the widget exits even while its settings window is open.
            if window.label() == "main"
                && matches!(event, tauri::WindowEvent::CloseRequested { .. })
            {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    // Keep the windows alive until owned helpers have stopped.
                    api.prevent_close();
                }
                window.app_handle().exit(0);
            }
        })
        .build(tauri::generate_context!())
        .expect("Could not run Peter Meter");
    app.run(move |app, event| {
        if let tauri::RunEvent::ExitRequested { api, .. } = event {
            if !*shutdown.borrow() {
                // Cancel in-flight helper commands before the parent exits. No orphan pollers.
                api.prevent_exit();
                shutdown.send_replace(true);
                let pending = std::mem::take(&mut *tasks.lock().expect("Worker list"));
                let handle = app.clone();
                let complete = shutdown_complete.clone();
                tauri::async_runtime::spawn(async move {
                    for task in pending {
                        let _ = task.await;
                    }
                    complete.store(true, Ordering::Release);
                    handle.exit(0);
                });
            } else if !shutdown_complete.load(Ordering::Acquire) {
                // Repeated close requests must not bypass worker cancellation.
                api.prevent_exit();
            }
        }
    });
}
