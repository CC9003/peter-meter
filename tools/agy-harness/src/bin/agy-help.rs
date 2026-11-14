#[path = "../../../../src-tauri/src/windows_client.rs"]
mod help_client;
fn main() {
    let rt = tokio::runtime::Runtime::new().unwrap();
    rt.block_on(async {
        let bytes = help_client::output(
            std::path::Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/../../.tools/agy.exe")),
            &["--help"], &std::env::temp_dir(), 1024*1024,
            std::time::Duration::from_secs(30)).await.unwrap();
        println!("{}", String::from_utf8_lossy(&bytes));
    });
}
