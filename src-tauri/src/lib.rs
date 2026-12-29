use std::path::Path;
use std::sync::atomic::AtomicU8;
use std::sync::{Arc, LazyLock};

use arc_swap::ArcSwap;

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{Emitter as _, LogicalSize, Manager as _, Size};

use tokio::sync::{mpsc, oneshot, Mutex};

use crate::config::ImapClientConfig;
use crate::handlers::{
    email_generator, inbox_email_populated, inbox_initial_email_populated, is_llm_enabled,
    refresh_emails_handler, save_email_attachment, send_email, sent_email_populated,
    sent_initial_email_populated, set_email_read, spam_email_populated,
    spam_initial_email_populated,
};
use crate::imap::ImapCommand;
use crate::workers::{worker, FetchManager};
use crate::{
    config::{AppState, StartupStatusCache},
    handlers::{
        check_app_status, config_setup, connect_chatgpt, connect_gemini, connect_ollama,
        enable_main_window_controls, fetch_emails, finish_startup, get_email_attachment,
        get_signature, login, logout_with_state, open_main_window, rater, set_signature,
    },
};

#[cfg(target_os = "macos")]
const SETTINGS_ACCELERATOR: &str = "Cmd+,";
#[cfg(not(target_os = "macos"))]
const SETTINGS_ACCELERATOR: &str = "Ctrl+,";

#[cfg(target_os = "macos")]
const LOGOUT_ACCELERATOR: &str = "Cmd+Shift+L";
#[cfg(not(target_os = "macos"))]
const LOGOUT_ACCELERATOR: &str = "Ctrl+Shift+L";

pub mod auth;
mod config;
pub mod db;
pub mod email_cache;
mod email_providers;
mod error;
mod handlers;
mod imap;
mod llm;
mod notifications;
pub mod tracing;
mod workers;

pub struct ImapClientChannelTx(pub mpsc::UnboundedSender<ImapClientConfig>);
pub struct ReturningUserImapClientChannelTx(pub mpsc::UnboundedSender<ImapClientConfig>);

#[cfg(test)]
mod tests;

#[derive(Clone)]
pub struct InboxPopulateUpdateState(pub Arc<Mutex<AtomicU8>>);

#[derive(Clone)]
pub struct SentPopulateUpdateState(pub Arc<Mutex<AtomicU8>>);

#[derive(Clone)]
pub struct SpamPopulateUpdateState(pub Arc<Mutex<AtomicU8>>);

pub static LOGGED_IN: LazyLock<Arc<Mutex<bool>>> = LazyLock::new(|| Arc::new(Mutex::new(false)));
pub static LOGGING_IN: LazyLock<Arc<Mutex<bool>>> = LazyLock::new(|| Arc::new(Mutex::new(false)));
pub static FETCH_MANAGER: LazyLock<Arc<FetchManager>> =
    LazyLock::new(|| Arc::new(FetchManager::default()));
pub static INBOX_POPULATE_UPDATE: LazyLock<InboxPopulateUpdateState> =
    LazyLock::new(|| InboxPopulateUpdateState(Arc::new(Mutex::new(AtomicU8::new(0)))));
pub static SENT_POPULATE_UPDATE: LazyLock<SentPopulateUpdateState> =
    LazyLock::new(|| SentPopulateUpdateState(Arc::new(Mutex::new(AtomicU8::new(0)))));
pub static SPAM_POPULATE_UPDATE: LazyLock<SpamPopulateUpdateState> =
    LazyLock::new(|| SpamPopulateUpdateState(Arc::new(Mutex::new(AtomicU8::new(0)))));

pub struct InitialDbPopulation {
    inbox_rx: Mutex<Option<oneshot::Receiver<()>>>,
    sent_rx: Mutex<Option<oneshot::Receiver<()>>>,
    spam_rx: Mutex<Option<oneshot::Receiver<()>>>,
}

impl InitialDbPopulation {
    fn new(
        inbox_initial_email_populated_rx: oneshot::Receiver<()>,
        sent_initial_email_populated_rx: oneshot::Receiver<()>,
        spam_initial_email_populated_rx: oneshot::Receiver<()>,
    ) -> Self {
        Self {
            inbox_rx: Mutex::new(Some(inbox_initial_email_populated_rx)),
            sent_rx: Mutex::new(Some(sent_initial_email_populated_rx)),
            spam_rx: Mutex::new(Some(spam_initial_email_populated_rx)),
        }
    }
}

pub async fn self_test_bundled_inference(resource_root: &Path) -> Result<String, String> {
    let agent = llm::initialize_local_inference(resource_root)
        .await
        .map_err(|error| error.to_string())?;
    agent
        .agent()
        .chat("RiiMail bundled runtime self-test", None)
        .await
        .map_err(|error| error.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub async fn run() {
    let (imap_client_channel_tx, imap_client_channel_rx) =
        mpsc::unbounded_channel::<ImapClientConfig>();

    let (imap_client_returning_user_channel_tx, imap_client_returning_user_channel_rx) =
        mpsc::unbounded_channel::<ImapClientConfig>();

    let (imap_cmd_channel_tx, imap_cmd_channel_rx) = mpsc::unbounded_channel::<ImapCommand>();

    let (inbox_initial_email_populated_tx, inbox_initial_email_populated_rx) =
        oneshot::channel::<()>();

    let (sent_initial_email_populated_tx, sent_initial_email_populated_rx) =
        oneshot::channel::<()>();

    let (spam_initial_email_populated_tx, spam_initial_email_populated_rx) =
        oneshot::channel::<()>();

    tauri::Builder::default()
        .manage(ArcSwap::from_pointee(AppState::Fresh))
        .manage(StartupStatusCache::default())
                .manage(notifications::NotificationClicks::default())
        .manage(ImapClientChannelTx(imap_client_channel_tx))
        .manage(ReturningUserImapClientChannelTx(
            imap_client_returning_user_channel_tx,
        ))
        .manage(imap_cmd_channel_tx)
        .manage(FETCH_MANAGER.clone())
        .manage(INBOX_POPULATE_UPDATE.clone())
        .manage(SENT_POPULATE_UPDATE.clone())
        .manage(SPAM_POPULATE_UPDATE.clone())
        .manage(InitialDbPopulation::new(inbox_initial_email_populated_rx, sent_initial_email_populated_rx, spam_initial_email_populated_rx))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_notification::init())
        .on_window_event(|window, event| {
            #[cfg(not(target_os = "macos"))]
            let _ = (window, event);

            #[cfg(target_os = "macos")]
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    if let Err(error) = window.hide() {
                        ::tracing::warn!(?error, "Failed to hide the main window");
                    }
                }
            }
        })
        .setup(|app| {
            let app_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                worker(
                    app_handle,
                    imap_client_channel_rx,
                    imap_client_returning_user_channel_rx,
                    imap_cmd_channel_rx,
                    Arc::new(Mutex::new(Some(inbox_initial_email_populated_tx))),
                    Arc::new(Mutex::new(Some(sent_initial_email_populated_tx))),
                    Arc::new(Mutex::new(Some(spam_initial_email_populated_tx)))
                )
                .await;
            });

            let app_about = PredefinedMenuItem::about(app, None, None)?;
            let app_quit = PredefinedMenuItem::quit(app, None)?;
            let app_separator_1 = PredefinedMenuItem::separator(app)?;
            let app_separator_2 = PredefinedMenuItem::separator(app)?;
            let settings_item =
                MenuItem::with_id(app, "settings", "Settings…", true, Some(SETTINGS_ACCELERATOR))?;
            let app_submenu = Submenu::with_items(
                app,
                "RiiMail",
                true,
                &[
                    &app_about,
                    &app_separator_1,
                    &settings_item,
                    &app_separator_2,
                    &app_quit,
                ],
            )?;

            let edit_undo = PredefinedMenuItem::undo(app, None)?;
            let edit_redo = PredefinedMenuItem::redo(app, None)?;
            let edit_separator_1 = PredefinedMenuItem::separator(app)?;
            let edit_cut = PredefinedMenuItem::cut(app, None)?;
            let edit_copy = PredefinedMenuItem::copy(app, None)?;
            let edit_paste = PredefinedMenuItem::paste(app, None)?;
            let edit_select_all = PredefinedMenuItem::select_all(app, None)?;
            let edit_submenu = Submenu::with_items(
                app,
                "Edit",
                true,
                &[
                    &edit_undo,
                    &edit_redo,
                    &edit_separator_1,
                    &edit_cut,
                    &edit_copy,
                    &edit_paste,
                    &edit_select_all,
                ],
            )?;

            let logout_item =
                MenuItem::with_id(app, "logout", "Logout", true, Some(LOGOUT_ACCELERATOR))?;
            let account_submenu = Submenu::with_items(app, "Account", true, &[&logout_item])?;

            let menu = Menu::with_items(app, &[&app_submenu, &edit_submenu, &account_submenu])?;

            app.set_menu(menu)?;



            Ok(())
        })
        .on_menu_event(|app, event| {
            if event.id().as_ref() == "settings" {
                let target_window = app
                    .get_webview_window("main-app")
                    .or_else(|| app.get_webview_window("main"));

                if let Some(window) = target_window {
                    if let Err(err) = window.show().and_then(|_| window.set_focus()) {
                        ::tracing::warn!(error = ?err, "Failed to focus main window for settings");
                    }
                }

                if let Err(err) = app.emit("app://open-settings", ()) {
                    ::tracing::warn!(error = ?err, "Failed to open settings");
                }
                return;
            }

            if event.id().as_ref() != "logout" {
                return;
            }

            let app_handle = app.clone();

            tauri::async_runtime::spawn(async move {
                logout_with_state(app_handle.clone()).await;
                ::tracing::info!("Logout succeeded");


                let target_window = app_handle
                    .get_webview_window("main-app")
                    .or_else(|| app_handle.get_webview_window("main"));

                if let Some(window) = target_window {
                    let compact_size = Size::Logical(LogicalSize::new(600.0, 640.0));

                    if let Err(err) = window.set_min_size(Some(compact_size)) {
                        ::tracing::warn!(error = ?err, "Failed to set compact window min size");
                    }

                    if let Err(err) = window.set_max_size(Some(compact_size)) {
                        ::tracing::warn!(error = ?err, "Failed to set compact window max size");
                    }

                    if let Err(err) = window.set_size(compact_size) {
                        ::tracing::warn!(error = ?err, "Failed to set compact window size");
                    }

                    if let Err(err) = window.set_resizable(false) {
                        ::tracing::warn!(error = ?err, "Failed to set compact window resizable state");
                    }

                    if let Err(err) = window.set_maximizable(false) {
                        ::tracing::warn!(error = ?err, "Failed to set compact window maximizable state");
                    }

                    if let Err(err) = window.eval("window.location.replace('/setup.html')") {
                        ::tracing::warn!(error = ?err, "Failed to redirect main window after logout");
                    }
                }

                if let Err(err) = app_handle.emit("app://logged-out", ()) {
                    ::tracing::warn!(error = ?err, "Failed to notify frontend after logout");
                }
            });
        })
        .invoke_handler(tauri::generate_handler![
            check_app_status,
            notifications::take_notification_email,
            email_generator,
            enable_main_window_controls,
            inbox_email_populated,
            inbox_initial_email_populated,
            is_llm_enabled,
            config_setup,
            connect_chatgpt,
            connect_gemini,
            connect_ollama,
            fetch_emails,
            finish_startup,
            get_email_attachment,
            get_signature,
            login,
            open_main_window,
            rater,
            refresh_emails_handler,
            save_email_attachment,
            send_email,
            set_email_read,
            set_signature,
            sent_email_populated,
            sent_initial_email_populated,
            spam_email_populated,
            spam_initial_email_populated,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);

            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } = event
            {
                if let Some(window) = app.get_webview_window("main") {
                    if let Err(error) = window
                        .show()
                        .and_then(|_| window.unminimize())
                        .and_then(|_| window.set_focus())
                    {
                        ::tracing::warn!(?error, "Failed to restore the main window");
                    }
                }
            }
        });
}
