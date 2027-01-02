# Courier — Agent Guide

Courier is a lightweight email client (Tauri v2, Rust, React 19, SQLite). Keep every change grounded in the invariants below; leave file layouts and scripts to `package.json`, `src-tauri/Cargo.toml`, and `flake.nix`.

## IPC & State Boundary

- **Backend data**: Route Rust/SQLite reads and mutations through TanStack Query in `src/lib/queries.ts` backed by typed `invoke()` wrappers in `src/lib/ipc.ts` and shared DTOs in `src/types/courier.ts` / `src-tauri/src/models.rs`.
- **UI-only state**: Keep ephemeral workspace state (tabs, VS Code-style preview tab, selection, multi-select, search text/fuzzy toggle, modals, toasts) in Zustand (`src/store/uiStore.ts`). Undo-send and undo-archive/trash timers live in Rust (`src-tauri/src/pending.rs`) so they survive WebView destroy-on-close and flush before explicit exit. Both the shared mail workspace (`ThreadList` + `ThreadView`) and compose tabs (`ComposerTab` in `src/components/ComposerModal.tsx`) stay mounted while hidden in `src/App.tsx` so switching tabs is instant and preserves scroll, Shadow DOM, and TipTap state.
- **Backend → Frontend events**: Emit Tauri events from Rust (`mail:synced`, `sync:status`, `mail:open-thread`, `ui:compose`, `settings:updated`, `pending:updated`, `pending:completed`) and reconcile caches or UI state inside `useTauriSyncEvents` in `src/lib/queries.ts`. When the WebView is cold-starting (destroy-on-close), queue `ui:compose` / `mail:open-thread` in `AppState` and drain them via `take_pending_ui_events` once listeners attach.
- **Adding a Tauri command**: Register it in `tauri::generate_handler![]` in `src-tauri/src/lib.rs`, expose it in `src/lib/ipc.ts`, and wrap it in a hook in `src/lib/queries.ts`.

## Lifecycle & Desktop/Wayland

- **Zero-window startup**: `src-tauri/tauri.conf.json` declares `"windows": []` so `src-tauri/src/main.rs` can parse `--minimized` and `src-tauri/src/lib.rs` spawns the WebView only on interactive launches. `tauri-plugin-single-instance` focuses or recreates the window on re-launch; `tauri-plugin-mcp-bridge` is compiled in debug builds only.
- **Destroy-on-close**: Closing or tray-toggling the main window destroys the WebView (`src-tauri/src/tray.rs`) to keep idle RAM ~15–25 MB; `RunEvent::ExitRequested` (`src-tauri/src/lib.rs`) calls `api.prevent_exit()` while `close_to_tray` is active so background sync, pending undo timers, and the tray stay alive. Explicit exit (tray Quit or `close_to_tray = false`) flushes any pending undo actions via `flush_all_pending_actions` before calling `AppState::allow_exit()`.
- **Wayland/Nix packaging**: `flake.nix` sets `--argv0 courier` via `wrapGAppsHook3` so Wayland compositors match `StartupWMClass=courier`. WebKitGTK DMA-BUF rendering is enabled by default (`WEBKIT_DISABLE_DMABUF_RENDERER=1` is a user-side troubleshooting fallback only). On Linux, external links route through the `open_external_url` command (`gtk::show_uri_on_window`) so GTK3/GDK passes a Wayland `xdg-activation-v1` token to the browser, and `show_or_create_main_window` (`src-tauri/src/tray.rs`) invokes `niri msg action focus-window` when `NIRI_SOCKET` is set so notification clicks switch workspaces to Courier.

## Providers, Sync & Secrets

- **Provider contract & cache**: Implement `MailProvider` (`src-tauri/src/providers/mod.rs`) for every mail backend (`Zoho`, `Google`, `Microsoft365`, `ExchangeEws`, `Imap`) and wire it into `build_provider` (`src-tauri/src/sync.rs`). Use `build_http_client` for consistent connect/request timeouts, pass `with_account_id` on OAuth providers so rotated refresh tokens persist back to the keyring, and call `evict_provider` / `evict_all_providers` whenever credentials or accounts change.
- **Secret storage**: Store OAuth client IDs/secrets, refresh tokens, and passwords exclusively in the OS keyring via `src-tauri/src/secrets.rs` (service `dev.courier.mail`). Keep `courier.db`, `settings.json`, and settings exports credential-free.
- **Zoho Mail (`src-tauri/src/providers/zoho.rs`)**: Uses Zoho's native REST API (`Zoho-oauthtoken` header), 1-indexed pagination (`start=1`), null-safe deserializers (`de_string_or_null` / `de_opt_string`), and authenticated inline `cid:` image resolution to `data:` URIs.
- **IMAP (`src-tauri/src/providers/imap.rs`)**: Encodes message `remote_id` as `folder\x1fuid` so folder moves and UID lookups stay unambiguous across mailboxes; `rename_folder` returns `Some(new_remote_id)`. `ImapProvider` pools a reusable authenticated session across `list_folders`, `folder_sync_token`, and `list_messages` (retrying once on a fresh connection if a pooled session goes stale) and exposes `folder_sync_token` (`EXAMINE` `UIDVALIDITY`/`UIDNEXT`/`EXISTS`/`HIGHESTMODSEQ`, persisted in `folder_sync_state`) so unchanged CONDSTORE folders skip envelope fetches. `ENVELOPE` subjects and address display names are unescaped from IMAP quoted strings and RFC 2047-decoded via `decode_rfc2047_header` (and `Database::repair_encoded_headers` cleans up any previously cached `=?...?=` rows on startup). `list_folders` skips virtual duplicate special-use mailboxes (`\Flagged` / `[Gmail]/Starred`, `\Important` / `[Gmail]/Important`) and synthesizes a virtual `Outbox` (`__GMAIL_SCHEDULED__`, `in:scheduled`) on `X-GM-EXT-1` servers. `list_messages` skips `\Deleted` messages and filters Gmail's `\All` (`[Gmail]/All Mail`) archive folder via `UID SEARCH X-GM-RAW` (excluding `-in:scheduled`, Inbox, Sent, Drafts, Spam, Trash, Chats) when `X-GM-EXT-1` is supported so Gmail IMAP messages are not duplicated across folders (`get_thread_messages` in `src-tauri/src/db.rs` also deduplicates cross-folder copies defensively). IMAP accounts run persistent per-account `IDLE` watchers (`spawn_imap_idle_watchers` in `src-tauri/src/sync.rs`) that keep a single connection across keepalive cycles and trigger fast INBOX-only syncs on push.
- **Concurrent & tiered sync (`src-tauri/src/sync.rs`, `src-tauri/src/commands.rs`)**: `sync_all_accounts` and `quick_sync_inboxes` run concurrently across accounts (bounded semaphore = 5). `quick_sync_inboxes` skips IMAP accounts with an active `IDLE` watcher. Background syncs use tiered cadences (hot folders `inbox`/`drafts`/`outbox` each tick; cold folders every 5 min; folder list and remote contacts every 15 min; INBOX-only when closed to tray) while manual Sync Now (`sync_all_accounts_forced`) bypasses cadence and change-detection tokens. In-flight and recent remote move/delete mutations are guarded by `RemoteMutationGuard` on `AppState` plus `pending_remote_ops` so concurrent/stale sync fetches cannot resurrect locally moved or deleted messages.
- **Exchange EWS (`src-tauri/src/providers/ews.rs`, `src-tauri/src/providers/ntlm.rs`)**: Normalizes bare domains (e.g. `https://mail.company.com`) to `/EWS/Exchange.asmx` and auto-falls back from HTTP Basic to HTTP/1.1 NTLMv2 (`http1_only`, `pool_max_idle_per_host(1)`) when the server responds `401` with `WWW-Authenticate: NTLM`.

## Database, Drafts & Search

- **SQLite & FTS5 (`src-tauri/src/db.rs`)**: Keep WAL mode enabled and maintain `messages_fts` alongside `messages_fts_vocab` (`fts5vocab`) via SQLite triggers on `messages`. Use `upsert_message_checked` in sync loops so unchanged rows perform no writes and metadata-only updates (`folder_id`/`unread`/`starred`) avoid touching FTS5-triggered columns.
- **Fuzzy search & CTE materialization**: Expand fuzzy query terms against `messages_fts_vocab` via `strsim::levenshtein` before FTS5 `MATCH`, and keep `WITH matched AS MATERIALIZED (...)` before `GROUP BY` whenever querying FTS5 auxiliaries (`bm25()`, `snippet()`).
- **Local drafts & queues**: Auto-saved local drafts live in `local_drafts` paired with synthetic `messages` rows (`remote_id = "local-draft:{uuid}"`, fallback folder `"local-drafts"`). Handle this sentinel explicitly in thread/message mutations so local drafts stay local. Offline sends (`outbox_queue`), failed remote mutations (`pending_remote_ops`), snoozed threads (`snoozed_threads`), scheduled sends (`scheduled_sends`), and inbox filters (`mail_rules`) are persisted in SQLite and processed by `src-tauri/src/sync.rs`.

## UI, Rendering & WebKitGTK

- **Design tokens (`src/index.css`)**: Style with the monochrome CSS variables (`--bg`, `--surface`, `--surface-2`, `--border`, `--border-strong`, `--fg`, `--fg-muted`, `--accent`, `--danger`), integer-px `--radius-*` tokens (prevents WebKitGTK/Cairo subpixel border aliasing), and bundled `@fontsource-variable/geist` / `@fontsource-variable/geist-mono` (`src/main.tsx`).
- **Typography & WebKitGTK performance**: Preserve `html { font-size: calc(var(--ui-font-size) * var(--ui-scale) * 1.25); }` (125% re-baselined as 100%) and `-webkit-font-smoothing: auto` on `body`. Keep tall scrollable email containers and preview modals free of `box-shadow` and `backdrop-blur` (WebKitGTK software compositing drops to ~5 FPS). Use pointer events rather than HTML5 drag-and-drop for Wayland-reliable reordering.
- **HTML email rendering (`src/components/ThreadView.tsx`, `src/lib/emailTheme.ts`)**: Sanitize HTML with DOMPurify, block remote images unless the sender is in `trusted_senders`, apply smart dark-mode adaptation (`emailTheme.ts`, enabled by default via `emailDarkMode` with per-message light-paper toggle), and render inside isolated Shadow DOM (`ShadowEmailBody`).
- **Editor & scrolling**: Keep TipTap `shouldRerenderOnTransaction: false` (`ComposerModal.tsx`, `SignatureEditor.tsx`) with bitmask toolbar state so typing stays zero-lag. Let WebKitGTK handle scrolling natively (`HardwareAccelerationPolicy::Always`, `set_enable_smooth_scrolling(true)`, and `PreferPageRenderingUpdatesNear60FPS = false` in `src-tauri/src/tray.rs`) rather than intercepting wheel events in JS.

## Context Pointers

- **Schema, migrations, local drafts, or FTS5 search SQL**: read `src-tauri/src/db.rs`.
- **Background sync, quick inbox polling, body prefetch, or notifications**: read `src-tauri/src/sync.rs` and `src-tauri/src/notifications.rs`.
- **OAuth loopback flow or keyring keys**: read `src-tauri/src/oauth.rs` and `src-tauri/src/secrets.rs`.
- **Window creation, tray menu, or unread badge**: read `src-tauri/src/tray.rs`.
- **XDG paths or persisted app settings**: read `src-tauri/src/settings.rs`.
- **Smart email dark-mode adaptation**: read `src/lib/emailTheme.ts`.
- **TipTap inline images or signature HTML normalization**: read `src/lib/tiptapImage.ts`.

## Verification, Maintenance & Commits

Run the full check suite matching the touched layers before finishing:

- **Frontend**: `pnpm run typecheck && pnpm run build`
- **Backend**: `cd src-tauri && cargo test --lib && cargo check --bin courier`

- **Maintain `AGENTS.md`**: Whenever your work adds, changes, or retires an architectural invariant, Tauri event, provider quirk, rendering rule, or context pointer, update `AGENTS.md` in the same change so it stays accurate and free of stale details.
- **Commits**: Commit logical units incrementally with clear messages once the relevant checks pass.
