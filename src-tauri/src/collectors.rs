use crate::model::{Provider, QuotaWindow, Snapshot};
use chrono::{Datelike, NaiveDateTime, TimeZone, Utc};
use regex::Regex;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    process::Stdio,
    sync::OnceLock,
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::Command,
};

const MAX_OUTPUT: u64 = 4 * 1024 * 1024;
const CLIENT_TIMEOUT: Duration = Duration::from_secs(30);

fn percentage(value: &Value) -> Option<f64> {
    value
        .as_f64()
        .filter(|n| n.is_finite() && (0.0..=100.0).contains(n))
}

fn used_window(value: &Value) -> Result<QuotaWindow, String> {
    let used = percentage(&value["usedPercent"]).ok_or("A quota percentage is unavailable.")?;
    Ok(QuotaWindow {
        remaining_percent: 100.0 - used,
        resets_at: value["resetsAt"].as_i64(),
        resets_text: None,
    })
}

pub fn parse_codex(payload: &Value, now: i64) -> Result<Snapshot, String> {
    let limits = payload
        .pointer("/rateLimitsByLimitId/codex")
        .or_else(|| {
            payload
                .get("rateLimits")
                .filter(|v| v["limitId"].is_null() || v["limitId"] == "codex")
        })
        .ok_or("Codex quota bucket is unavailable.")?;
    let mut windows = BTreeMap::new();
    for field in ["primary", "secondary"] {
        let value = &limits[field];
        let key = match value["windowDurationMins"].as_i64() {
            Some(300) => "five_hour",
            Some(10080) => "seven_day",
            _ => continue,
        };
        let window = used_window(value)?;
        if window.resets_at.is_none() {
            return Err("Codex reset time is unavailable.".into());
        }
        windows.insert(key.into(), window);
    }
    if windows.len() != 2 {
        return Err("Codex did not return both expected quota windows.".into());
    }
    Ok(Snapshot {
        provider: Provider::Codex,
        observed_at: now,
        windows,
    })
}

pub fn parse_antigravity(payload: &Value, now: i64) -> Result<Snapshot, String> {
    if payload["status"] != "SUCCESS"
        || payload.pointer("/command/name") != Some(&json!("usage"))
        || payload["num_turns"] != 0
        || payload.pointer("/usage/total_tokens") != Some(&json!(0))
    {
        return Err("Antigravity did not return a zero-token local usage report.".into());
    }
    let groups = payload
        .pointer("/command/data/groups")
        .and_then(Value::as_array)
        .ok_or("Antigravity usage format changed.")?;
    let mut windows = BTreeMap::new();
    for group in groups {
        for bucket in group["buckets"].as_array().into_iter().flatten() {
            let key = match bucket["id"].as_str() {
                Some("gemini-5h") => "five_hour",
                Some("gemini-weekly") => "seven_day",
                Some("gemini-argon-wtu-weekly") => "argon_seven_day",
                _ => continue,
            };
            let remaining = bucket["remaining_fraction"]
                .as_f64()
                .filter(|v| v.is_finite() && (0.0..=1.0).contains(v))
                .ok_or("An Antigravity quota percentage is unavailable.")?;
            let reset = bucket["reset_time"]
                .as_str()
                .and_then(|v| chrono::DateTime::parse_from_rfc3339(v).ok())
                .ok_or("An Antigravity reset time is unavailable.")?;
            windows.insert(
                key.into(),
                QuotaWindow {
                    remaining_percent: remaining * 100.0,
                    resets_at: Some(reset.timestamp()),
                    resets_text: None,
                },
            );
        }
    }
    if !windows.contains_key("five_hour") || !windows.contains_key("seven_day") {
        return Err("Antigravity did not return both Gemini quota windows.".into());
    }
    Ok(Snapshot {
        provider: Provider::Antigravity,
        observed_at: now,
        windows,
    })
}

/// Claude's displayed month/day omits the year. Choose the nearest occurrence,
/// including the previous/next year, only inside a plausible reset-time range.
/// Never assign the computer's timezone to text that names a different timezone.
fn claude_reset(text: &str, now: i64) -> Option<i64> {
    let (date, zone) = text.rsplit_once(" (")?;
    let date = match date.rsplit_once(", ") {
        Some((day, clock))
            if !clock.contains(':') && (clock.ends_with("am") || clock.ends_with("pm")) =>
        {
            format!(
                "{day}, {}:00{}",
                &clock[..clock.len() - 2],
                &clock[clock.len() - 2..]
            )
        }
        _ => date.to_string(),
    };
    let zone: chrono_tz::Tz = zone.strip_suffix(')')?.parse().ok()?;
    let current = Utc.timestamp_opt(now, 0).single()?;
    let mut candidates = Vec::new();
    for year in (current.year() - 1)..=(current.year() + 1) {
        let input = format!("{year} {date}");
        for format in ["%Y %b %e, %I:%M%P", "%Y %b %e, %I%P", "%Y %b %e, %H:%M"] {
            if let Ok(naive) = NaiveDateTime::parse_from_str(&input, format) {
                let mapped = zone.from_local_datetime(&naive);
                for time in [mapped.earliest(), mapped.latest()].into_iter().flatten() {
                    if (time.timestamp() - now).abs() <= 8 * 86400 {
                        candidates.push(time.timestamp());
                    }
                }
                break;
            }
        }
    }
    candidates.into_iter().min_by_key(|v| (v - now).abs())
}

pub fn parse_claude(payload: &Value, now: i64) -> Result<Snapshot, String> {
    if payload["is_error"] != false
        || payload["local_command"] != "usage"
        || payload["num_turns"] != 0
        || payload["total_cost_usd"].as_f64() != Some(0.0)
    {
        return Err("Claude did not return a zero-cost local usage report.".into());
    }
    let text = payload["result"]
        .as_str()
        .ok_or("Claude usage format changed.")?;
    let lower = text.to_lowercase();
    if lower.contains("last-known")
        || lower.contains("last known")
        || lower.contains("rate limited")
    {
        return Err("Claude usage is throttled or cached; waiting before retrying.".into());
    }
    static ROW: OnceLock<Regex> = OnceLock::new();
    // Newer clients insert progress (e.g. "9m of 5h") before the reset field.
    // Ignore that field; only the percentage and reset belong in the snapshot.
    let regex = ROW.get_or_init(|| Regex::new(
        r"(?m)^(Current session|Current week \(all models\)):[ \t]*([\d.]+)% used(?:[ \t]*[·-][ \t]*(?:[^·\r\n]+?[ \t]*[·-][ \t]*)?resets ([^\r\n]+))?[ \t]*\r?$"
    ).expect("Static usage regex"));
    let mut windows = BTreeMap::new();
    for row in regex.captures_iter(text) {
        let used = row[2]
            .parse::<f64>()
            .ok()
            .filter(|n| n.is_finite() && (0.0..=100.0).contains(n))
            .ok_or("Claude returned an invalid percentage.")?;
        let key = if &row[1] == "Current session" {
            "five_hour"
        } else {
            "seven_day"
        };
        let label = match row.get(3) {
            Some(label) => label.as_str().trim().to_string(),
            None if key == "five_hour" && used == 0.0 => "Starts with your first message".into(),
            None => return Err("Claude did not return the quota reset time.".into()),
        };
        windows.insert(
            key.into(),
            QuotaWindow {
                remaining_percent: 100.0 - used,
                resets_at: claude_reset(&label, now),
                resets_text: Some(label),
            },
        );
    }
    if windows.len() != 2 {
        return Err("Claude usage format changed or a requested window is unavailable.".into());
    }
    Ok(Snapshot {
        provider: Provider::Claude,
        observed_at: now,
        windows,
    })
}

fn executable(provider: Provider) -> Result<PathBuf, String> {
    let name = match provider {
        Provider::Claude => "claude",
        Provider::Codex => "codex",
        Provider::Antigravity => "agy",
    };
    let file = if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.into()
    };
    let mut candidates = Vec::new();
    // Environment overrides are optional diagnostics, not stored user settings.
    if let Some(path) = std::env::var_os(format!("PETER_METER_{}", provider.id().to_uppercase())) {
        candidates.push(PathBuf::from(path));
    }
    if let Some(paths) = std::env::var_os("PATH") {
        candidates.extend(std::env::split_paths(&paths).map(|dir| dir.join(&file)));
    }
    if let Some(profile) = std::env::var_os("USERPROFILE") {
        candidates.push(PathBuf::from(profile).join(".local/bin").join(&file));
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let local = PathBuf::from(local);
        candidates.push(local.join("Programs/OpenAI/Codex/bin").join(&file));
        candidates.push(local.join("agy/bin").join(&file));
    }
    if provider == Provider::Antigravity {
        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                candidates.push(dir.join("agy.exe"));
            }
        }
        candidates.push(
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../.tools")
                .join(&file),
        );
    }
    candidates
        .into_iter()
        .find(|path| path.is_file())
        .ok_or_else(|| {
            format!("Official {name} client not found. Install it and sign in through its own app.")
        })
}

fn client_command(provider: Provider, work: &Path) -> Result<Command, String> {
    let mut command = Command::new(executable(provider)?);
    command
        .current_dir(work)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: never flash helper consoles.
    Ok(command)
}

async fn client_json(mut command: Command) -> Result<Value, String> {
    let mut child = command
        .spawn()
        .map_err(|_| "Could not start the official usage client.")?;
    let stdout = child.stdout.take().ok_or("Client output is unavailable.")?;
    let result = tokio::time::timeout(CLIENT_TIMEOUT, async {
        let read = async {
            let mut bytes = Vec::new();
            stdout.take(MAX_OUTPUT + 1).read_to_end(&mut bytes).await?;
            Ok::<_, std::io::Error>(bytes)
        };
        let (status, bytes) = tokio::try_join!(child.wait(), read)
            .map_err(|_| "Could not read official client output.")?;
        if !status.success() {
            return Err("Usage client failed. Check its sign-in; retrying automatically.".into());
        }
        if bytes.len() as u64 > MAX_OUTPUT {
            return Err("Usage response exceeded the size limit.".into());
        }
        serde_json::from_slice(&bytes)
            .map_err(|_| "Expected a JSON usage report. Check client version/sign-in.".into())
    })
    .await;
    if result.is_err() {
        let _ = child.kill().await;
        let _ = child.wait().await;
    }
    result.unwrap_or_else(|_| Err("Usage check timed out; retrying with backoff.".into()))
}

async fn codex(work: &Path) -> Result<Snapshot, String> {
    let mut command = client_command(Provider::Codex, work)?;
    command.arg("app-server").stdin(Stdio::piped());
    let mut child = command
        .spawn()
        .map_err(|_| "Could not start Codex app-server.")?;
    let mut stdin = child.stdin.take().ok_or("Codex input is unavailable.")?;
    let mut reader = BufReader::new(child.stdout.take().ok_or("Codex output is unavailable.")?);
    let result = tokio::time::timeout(CLIENT_TIMEOUT, async {
        let init = json!({"id":1,"method":"initialize","params":{"clientInfo":{
            "name":"peter_meter","title":"Peter Meter","version":"0.1.0"
        }}});
        stdin.write_all(format!("{init}\n").as_bytes()).await.map_err(|_| "Could not initialize Codex.")?;
        let mut total = 0;
        for id in [1, 2] {
            loop {
                let mut bytes = Vec::new();
                let count = (&mut reader).take(MAX_OUTPUT + 1).read_until(b'\n', &mut bytes).await
                    .map_err(|_| "Could not read Codex response.")?;
                total += count as u64;
                if count == 0 { return Err("Codex exited before returning quota data.".into()); }
                if total > MAX_OUTPUT { return Err("Codex response exceeded the size limit.".into()); }
                let Ok(message) = serde_json::from_slice::<Value>(&bytes) else { continue; };
                if message["id"] != id { continue; }
                if message.get("error").is_some() { return Err("Codex quota request failed. Check official CLI sign-in.".into()); }
                if id == 2 { return parse_codex(&message["result"], Utc::now().timestamp()); }
                break;
            }
            stdin.write_all(b"{\"method\":\"initialized\"}\n{\"id\":2,\"method\":\"account/rateLimits/read\"}\n")
                .await.map_err(|_| "Could not request Codex quotas.")?;
        }
        Err("Codex returned no quota data.".into())
    }).await;
    // Only kill the child owned by this read, never an existing app-server daemon.
    let _ = child.kill().await;
    let _ = child.wait().await;
    result.unwrap_or_else(|_| Err("Codex quota check timed out; retrying with backoff.".into()))
}

pub async fn collect(provider: Provider, work: &Path) -> Result<Snapshot, String> {
    match provider {
        Provider::Codex => codex(work).await,
        Provider::Claude => {
            let mut command = client_command(provider, work)?;
            command
                .args(["--safe-mode", "--strict-mcp-config", "--mcp-config"])
                .arg(work.join("empty-mcp.json"))
                .args(["--tools", "", "-p", "/usage", "--output-format", "json"]);
            parse_claude(&client_json(command).await?, Utc::now().timestamp())
        }
        Provider::Antigravity => {
            let args = [
                "-p",
                "/usage",
                "--output-format",
                "json",
                "--print-timeout",
                "20s",
            ];
            // CREATE_NO_WINDOW only covers our direct child. agy's updater can
            // create consoles of its own, so give the whole family a private desktop.
            #[cfg(windows)]
            let payload = {
                let bytes = crate::windows_client::output(
                    &executable(provider)?,
                    &args,
                    work,
                    MAX_OUTPUT,
                    CLIENT_TIMEOUT,
                )
                .await?;
                serde_json::from_slice(&bytes)
                    .map_err(|_| "Expected a JSON usage report. Check client version/sign-in.")?
            };
            #[cfg(not(windows))]
            let payload = {
                let mut command = client_command(provider, work)?;
                command.args(args);
                client_json(command).await?
            };
            parse_antigravity(&payload, Utc::now().timestamp())
        }
    }
}

pub fn prepare_work_dir() -> Result<PathBuf, String> {
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    let path = base.join("PeterMeter/helpers");
    std::fs::create_dir_all(&path).map_err(|_| "Could not create local helper directory.")?;
    std::fs::write(path.join("empty-mcp.json"), "{\"mcpServers\":{}}\n")
        .map_err(|_| "Could not write empty helper configuration.")?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codex_durations_identify_swapped_windows_and_zero_is_valid() {
        let result = parse_codex(
            &json!({"accountId":"private", "rateLimitsByLimitId":{"codex":{
                "primary":{"windowDurationMins":10080,"usedPercent":25,"resetsAt":1800000000},
                "secondary":{"windowDurationMins":300,"usedPercent":0,"resetsAt":1800000001}
            }}}),
            1,
        )
        .unwrap();
        assert_eq!(result.windows["five_hour"].remaining_percent, 100.0);
        assert_eq!(result.windows["seven_day"].remaining_percent, 75.0);
        assert!(!serde_json::to_string(&result).unwrap().contains("private"));
    }

    #[test]
    fn unknown_codex_durations_are_not_mislabelled() {
        assert!(parse_codex(
            &json!({"rateLimits":{"primary":{"windowDurationMins":15,"usedPercent":1}}}),
            1
        )
        .is_err());
    }

    fn claude_payload(text: &str) -> Value {
        json!({"is_error":false,"local_command":"usage","num_turns":0,"total_cost_usd":0,"result":text})
    }

    #[test]
    fn claude_timezone_year_boundary_and_privacy() {
        let now = Utc
            .with_ymd_and_hms(2026, 12, 31, 22, 0, 0)
            .unwrap()
            .timestamp();
        let payload = claude_payload("Current session: 0% used · resets Jan 1, 1:10am (Europe/Berlin)\nCurrent week (all models): 28% used · resets Jan 5, 10pm (Europe/Berlin)\nPrivate session history");
        let result = parse_claude(&payload, now).unwrap();
        assert_eq!(
            result.windows["five_hour"].resets_at,
            Some(
                Utc.with_ymd_and_hms(2027, 1, 1, 0, 10, 0)
                    .unwrap()
                    .timestamp()
            )
        );
        assert_eq!(result.windows["seven_day"].remaining_percent, 72.0);
        assert_eq!(
            result.windows["seven_day"].resets_at,
            Some(
                Utc.with_ymd_and_hms(2027, 1, 5, 21, 0, 0)
                    .unwrap()
                    .timestamp()
            )
        );
        assert!(!serde_json::to_string(&result)
            .unwrap()
            .contains("Private session history"));
    }

    #[test]
    fn claude_progress_annotations_do_not_hide_quota_rows() {
        let now = Utc
            .with_ymd_and_hms(2027, 1, 11, 17, 0, 0)
            .unwrap()
            .timestamp();
        let payload = claude_payload("Current session: 20% used · 1h of 5h · resets Jan 11, 11pm (Europe/Berlin)\r\nCurrent week (all models): 40% used · day 2 of 7 · resets Jan 17, 10pm (Europe/Berlin)\r\nPrivate recommendations");
        let result = parse_claude(&payload, now).unwrap();
        assert_eq!(result.windows["five_hour"].remaining_percent, 80.0);
        assert_eq!(result.windows["seven_day"].remaining_percent, 60.0);
        assert_eq!(
            result.windows["five_hour"].resets_at,
            Some(
                Utc.with_ymd_and_hms(2027, 1, 11, 22, 0, 0)
                    .unwrap()
                    .timestamp()
            )
        );
        assert_eq!(
            result.windows["seven_day"].resets_at,
            Some(
                Utc.with_ymd_and_hms(2027, 1, 17, 21, 0, 0)
                    .unwrap()
                    .timestamp()
            )
        );
        let serialized = serde_json::to_string(&result).unwrap();
        for unrelated in ["1h of 5h", "day 2 of 7", "Private recommendations"] {
            assert!(!serialized.contains(unrelated));
        }
        for invalid in [
            "Current session: 20% used · 1h of 5h",
            "Current session: 20% used · 1h of 5h · resets ",
            "Current session: 120% used · 1h of 5h · resets Jan 11, 11pm (Europe/Berlin)",
        ] {
            let text = format!("{invalid}\nCurrent week (all models): 40% used · day 2 of 7 · resets Jan 17, 10pm (Europe/Berlin)");
            assert!(parse_claude(&claude_payload(&text), now).is_err());
        }
        for (field, value) in [
            ("num_turns", json!(1)),
            ("total_cost_usd", json!(0.01)),
            ("local_command", json!("other")),
            ("is_error", json!(true)),
        ] {
            let mut unsafe_payload = payload.clone();
            unsafe_payload[field] = value;
            assert!(parse_claude(&unsafe_payload, now).is_err());
        }
    }

    #[test]
    fn claude_cached_data_is_not_relabeled_fresh() {
        assert!(parse_claude(&claude_payload("Showing last-known usage"), 1).is_err());
        assert!(parse_claude(&claude_payload("rate limited until 3:14am"), 1).is_err());
        let mut payload = claude_payload("");
        payload["num_turns"] = json!(1);
        assert!(parse_claude(&payload, 1).is_err());
    }

    #[test]
    fn claude_inactive_session_has_capacity_but_no_invented_reset() {
        let payload = claude_payload("Current session: 0% used\nCurrent week (all models): 28% used · resets Nov 5, 10pm (Europe/Berlin)");
        let result = parse_claude(&payload, 1793417762).unwrap();
        assert_eq!(result.windows["five_hour"].remaining_percent, 100.0);
        assert_eq!(result.windows["five_hour"].resets_at, None);
        assert_eq!(
            result.windows["five_hour"].resets_text.as_deref(),
            Some("Starts with your first message")
        );
        assert!(parse_claude(&claude_payload("Current session: 25% used\nCurrent week (all models): 28% used · resets Nov 5, 10pm (Europe/Berlin)"), 1793417762).is_err());
    }

    #[test]
    fn claude_preserves_unknown_reset_format_instead_of_inventing_a_timestamp() {
        let payload = claude_payload("Current session: 5% used · resets tomorrow (Unknown/Zone)\nCurrent week (all models): 10% used · resets soon (Unknown/Zone)");
        let result = parse_claude(&payload, 1).unwrap();
        assert_eq!(result.windows["five_hour"].resets_at, None);
        assert_eq!(
            result.windows["five_hour"].resets_text.as_deref(),
            Some("tomorrow (Unknown/Zone)")
        );
    }

    #[test]
    fn antigravity_accepts_optional_argon_and_requires_zero_inference() {
        let buckets = [
            "gemini-5h",
            "gemini-weekly",
            "3p-weekly",
            "3p-5h",
            "gemini-argon-wtu-weekly",
        ]
        .map(|id| {
            json!({
                "id":id,"remaining_fraction":0.25,"reset_time":"2026-11-01T12:00:00Z"
            })
        });
        let mut value = json!({"status":"SUCCESS","num_turns":0,"usage":{"total_tokens":0},"command":{"name":"usage","data":{"groups":[{"buckets":buckets}]}}});
        let result = parse_antigravity(&value, 1).unwrap();
        assert_eq!(result.windows["argon_seven_day"].remaining_percent, 25.0);
        value["command"]["data"]["groups"][0]["buckets"]
            .as_array_mut()
            .unwrap()
            .pop();
        let result = parse_antigravity(&value, 1).unwrap();
        assert_eq!(result.windows.len(), 2);
        assert!(!result.windows.contains_key("argon_seven_day"));
        value["num_turns"] = json!(1);
        assert!(parse_antigravity(&value, 1).is_err());
        value["num_turns"] = json!(0);
        value["command"]["data"]["groups"][0]["buckets"]
            .as_array_mut()
            .unwrap()
            .remove(0);
        assert!(parse_antigravity(&value, 1).is_err());
    }

    #[test]
    fn invalid_percentages_are_not_zero() {
        for value in [json!(true), json!(-1), json!(101), json!("5"), Value::Null] {
            assert!(percentage(&value).is_none());
        }
    }
}
