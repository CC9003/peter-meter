#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if std::env::args().any(|arg| arg == "--probe-once") {
        let runtime = tokio::runtime::Runtime::new().expect("Could not start quota runtime");
        let success = runtime.block_on(peter_meter_lib::probe_once());
        std::process::exit(if success { 0 } else { 1 });
    }
    peter_meter_lib::run();
}
