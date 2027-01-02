mod commands;
mod db;
mod error;
mod models;
mod notifications;
mod oauth;
mod pending;
mod providers;
mod secrets;
mod settings;
mod sync;
mod tray;

use std::sync::Arc;

use tauri::RunEvent;
use tracing::{error, info};

use crate::commands::AppState;
use crate::db::Database;
use crate::settings::{AppPaths, load_settings};
use crate::sync::spawn_background_sync_loop;
use crate::tray::{setup_tray, show_or_create_main_window, update_tray_unread};

pub fn run(start_minimized: bool) {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "courier=info,courier_lib=info".into()),
        )
        .init();

    let paths = AppPaths::resolve().expect("failed to resolve XDG directories");
    let settings = load_settings(&paths);
    let db = Arc::new(Database::open(&paths.db_path()).expect("failed to initialize SQLite DB"));
    let state = Arc::new(AppState::new(db, paths, settings));

    let state_for_setup = state.clone();
    let state_for_run = state.clone();

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            let _ = show_or_create_main_window(app);
        }));

    #[cfg(debug_assertions)]
    let builder = builder.plugin(tauri_plugin_mcp_bridge::init());

    let app = builder
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            commands::get_settings,
            commands::update_settings,
            commands::export_settings,
            commands::import_settings,
            commands::list_accounts,
            commands::update_account,
            commands::reorder_accounts,
            commands::delete_account,
            commands::get_provider_credentials_status,
            commands::save_provider_credentials,
            commands::connect_zoho_account,
            commands::connect_google_account,
            commands::connect_microsoft_account,
            commands::connect_imap_account,
            commands::connect_ews_account,
            commands::get_sync_status,
            commands::trigger_sync,
            commands::list_folders,
            commands::create_folder,
            commands::rename_folder,
            commands::delete_folder,
            commands::list_threads,
            commands::load_more_messages,
            commands::search_threads,
            commands::search_remote_messages,
            commands::get_thread_messages,
            commands::set_thread_unread,
            commands::set_thread_starred,
            commands::archive_thread,
            commands::move_thread,
            commands::mark_thread_spam,
            commands::delete_thread_permanently,
            commands::empty_folder,
            commands::trash_thread,
            commands::bulk_thread_action,
            commands::send_mail,
            commands::list_outbox,
            commands::delete_outbox_item,
            commands::snooze_thread,
            commands::list_snoozed_threads,
            commands::unsnooze_thread,
            commands::schedule_send,
            commands::list_scheduled_sends,
            commands::cancel_scheduled_send,
            commands::list_mail_rules,
            commands::save_mail_rule,
            commands::delete_mail_rule,
            commands::save_local_draft,
            commands::get_local_draft,
            commands::delete_local_draft,
            commands::download_attachment,
            commands::get_attachment_preview,
            commands::read_attachment_file,
            commands::list_contacts,
            commands::save_contact,
            commands::delete_contact,
            commands::list_trusted_senders,
            commands::add_trusted_sender,
            commands::remove_trusted_sender,
            commands::open_external_url,
            commands::take_pending_ui_events,
            commands::list_pending_actions,
            commands::schedule_pending_send,
            commands::schedule_pending_thread_action,
            commands::cancel_pending_action,
        ])
        .setup(move |app| {
            if let Err(err) = setup_tray(app.handle(), state_for_setup.clone()) {
                error!("Failed to initialize system tray: {err}");
            }

            let unread = state_for_setup.db.total_unread_inbox().unwrap_or(0);
            update_tray_unread(app.handle(), unread);

            if start_minimized {
                info!("Courier started in minimized tray mode (--minimized)");
            } else {
                show_or_create_main_window(app.handle())?;
            }

            spawn_background_sync_loop(app.handle().clone(), state_for_setup.clone());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Courier");

    app.run(move |app_handle, event| {
        match event {
            RunEvent::ExitRequested { api, .. } => {
                let close_to_tray = state_for_run.settings.lock().unwrap().close_to_tray;
                if close_to_tray && !state_for_run.is_exit_allowed() {
                    // Keep Rust background sync, tray, and pending undo timers alive when main WebView is destroyed
                    api.prevent_exit();
                } else if !state_for_run.is_exit_allowed()
                    && state_for_run.pending_actions.has_pending()
                {
                    // Flush any pending undo actions before allowing explicit process exit
                    api.prevent_exit();
                    if state_for_run.try_begin_exit() {
                        let app_clone = app_handle.clone();
                        let st = state_for_run.clone();
                        tauri::async_runtime::spawn(async move {
                            crate::pending::flush_all_pending_actions(&app_clone, &st).await;
                            st.allow_exit();
                            app_clone.exit(0);
                        });
                    }
                }
            }
            #[cfg(target_os = "macos")]
            RunEvent::Reopen {
                has_visible_windows,
                ..
            } => {
                if !has_visible_windows {
                    let _ = show_or_create_main_window(app_handle);
                }
            }
            _ => {
                let _ = app_handle;
            }
        }
    });
}
