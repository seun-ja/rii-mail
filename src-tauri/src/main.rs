// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::{Path, PathBuf};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    if std::env::args().any(|argument| argument == "--self-test-local-inference") {
        let executable = std::env::current_exe()?;
        let executable_dir = executable
            .parent()
            .ok_or("executable does not have a parent directory")?;
        let resource_root = local_inference_resource_root(executable_dir);
        let result = riimail_lib::self_test_bundled_inference(&resource_root)
            .await
            .map_err(|error| format!("bundled inference self-test failed: {error}"))?;
        println!("bundled inference self-test passed: {result}");
        return Ok(());
    }

    dotenv::dotenv().ok();

    let otlp_collector_endpoint =
        std::env::var("OTLP_COLLECTOR_ENDPOINT").unwrap_or("http://0.0.0.0:4317".to_string());

    let rust_log = std::env::var("RUST_LOG").unwrap_or("info".to_string());

    riimail_lib::tracing::init_subscriber(&rust_log, &otlp_collector_endpoint)?;

    riimail_lib::run().await;

    Ok(())
}

fn local_inference_resource_root(executable_dir: &Path) -> PathBuf {
    #[cfg(target_os = "linux")]
    {
        if let Some(app_dir) = std::env::var_os("APPDIR") {
            return PathBuf::from(app_dir).join("usr/lib/RiiMail");
        }
        if executable_dir.join("python").is_dir() {
            return executable_dir.to_path_buf();
        }
        let installed_resources = PathBuf::from("/usr/lib/RiiMail");
        if installed_resources.join("python").is_dir() {
            return installed_resources;
        }
        return executable_dir.join("../lib/RiiMail");
    }

    #[cfg(not(target_os = "linux"))]
    {
        let packaged_resources = executable_dir
            .parent()
            .map(|contents| contents.join("Resources"));
        packaged_resources
            .filter(|resources| resources.join("python").is_dir())
            .unwrap_or_else(|| executable_dir.to_path_buf())
    }
}
