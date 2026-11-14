#[path = "../../../src-tauri/src/windows_client.rs"]
mod windows_client;
use std::{path::Path, time::{Duration, SystemTime, UNIX_EPOCH}};
fn main() {
    let args: Vec<_> = std::env::args().collect();
    let env_one = args.iter().any(|a| a == "--env-one");
    if env_one { std::env::set_var("AGY_CLI_DISABLE_AUTO_UPDATE", "1"); }
    else { std::env::remove_var("AGY_CLI_DISABLE_AUTO_UPDATE"); }
    let help = args.iter().any(|a| a == "--help-client");
    let runtime = tokio::runtime::Runtime::new().unwrap();
    runtime.block_on(async {
        let exe = Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/../../.tools/agy.exe"));
        let work = std::env::var_os("LOCALAPPDATA").map(std::path::PathBuf::from).unwrap().join("PeterMeter/helpers");
        for n in 0..if help { 1 } else { 22 } {
            let command: &[&str] = if help { &["--help"] } else { &["-p", "/usage", "--output-format", "json", "--print-timeout", "20s"] };
            let result = windows_client::output(exe, command, &work, 4*1024*1024, Duration::from_secs(30)).await;
            let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs();
            match result {
                Ok(bytes) if help => println!("{}", String::from_utf8_lossy(&bytes)),
                Ok(bytes) => {
                    let p: serde_json::Value = serde_json::from_slice(&bytes).unwrap_or_default();
                    let valid = p["status"] == "SUCCESS" && p["num_turns"] == 0 && p["usage"]["total_tokens"] == 0 && p["command"]["name"] == "usage";
                    println!("{now}|poll={n}|env_one={env_one}|zero_inference_usage={valid}");
                }
                Err(e) => println!("{now}|poll={n}|env_one={env_one}|error={e}"),
            }
            if !help && n < 21 { tokio::time::sleep(Duration::from_secs(60)).await; }
        }
    });
}
