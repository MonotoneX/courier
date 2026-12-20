# Courier — Agent Guide

Courier is a lightweight Linux email client (Tauri v2, Rust, React, SQLite). Keep every change grounded in the invariants below; leave file layouts and scripts to `package.json`, `src-tauri/Cargo.toml`, and `flake.nix`.

## IPC & State Boundary

- **Backend data**: Route all Rust/SQLite reads and mutations through TanStack Query in `src/lib/queries.ts` backed by typed `invoke()` wrappers in `src/lib/ipc.ts` and shared DTOs in `src/types/courier.ts` / `src-tauri/src/models.rs`.
- **UI-only state**: Keep ephemeral view state (active tab, selection, search text, composer, modals, toasts, undo-send timer) strictly in Zustand (`src/store/uiStore.ts`).
- **Backend → Frontend events**: Emit Tauri events from Rust (`mail:synced`, `sync:status`, `mail:open-thread`, `ui:compose`, `settings:updated`) and reconcile caches or UI state inside `useTauriSyncEvents` in `src/lib/queries.ts`.
- **When adding a Tauri command**: Register it in `tauri::generate_handler![]` in `src-tauri/src/lib.rs`, expose it in `src/lib/ipc.ts`, and wrap it in a hook in `src/lib/queries.ts`.

## Lifecycle & Wayland/Niri

- **Zero-window startup**: `src-tauri/tauri.conf.json` declares `"windows": []` intentionally so `src-tauri/src/main.rs` can parse `--minimized` and `src-tauri/src/lib.rs` only spawns the WebView when launching interactively.
- **Destroy-on-close**: Closing or tray-toggling the main window destroys the WebView (`src-tauri/src/tray.rs`) to keep idle RAM ~15–25 MB; `RunEvent::ExitRequested` in `src-tauri/src/lib.rs` calls `api.prevent_exit()` while `close_to_tray` is active so background sync and the tray stay alive. Explicit exit must go through `AppState::allow_exit()`.
- **Wayland/Niri rendering**: Keep `WEBKIT_DISABLE_DMABUF_RENDERER=1` in `flake.nix` (`devShells.default` and `wrapProgram`) to avoid WebKitGTK DMA-BUF crashes on Wayland compositors.

## Providers & Secrets

- **Provider contract**: Implement `MailProvider` in `src-tauri/src/providers/mod.rs` for every mail backend and wire it into `build_provider` in `src-tauri/src/sync.rs`.
- **Secret storage**: Store OAuth client secrets, refresh tokens, and passwords exclusively in the OS keyring via `src-tauri/src/secrets.rs` (service `dev.courier.mail`). Keep SQLite (`courier.db`) and `settings.json` credential-free.
- **Zoho Mail (`src-tauri/src/providers/zoho.rs`)**: Use Zoho's native REST API directly. Respect 1-indexed pagination (`start=1`), use the null-safe deserializers (`de_string_or_null` / `de_opt_string`) for Zoho's inconsistent JSON fields, and fetch/embed inline `cid:` images with authenticated requests as `data:` URIs.
- **IMAP `remote_id` encoding**: Encode IMAP message identifiers as `folder\x1fuid` so folder moves and UID lookups stay unambiguous across mailboxes.

## Database & Search

- **SQLite & FTS5 (`src-tauri/src/db.rs`)**: Keep WAL mode enabled and maintain the content-storing `messages_fts` virtual table alongside `messages_fts_vocab` (`fts5vocab`) via SQLite triggers on `messages`.
- **Fuzzy search**: Expand query terms against `messages_fts_vocab` using `strsim::levenshtein` before executing the FTS5 `MATCH`.
- **CTE materialization**: Keep `WITH matched AS MATERIALIZED (...)` before `GROUP BY` whenever a query uses FTS5 auxiliary functions (`bm25()`, `snippet()`), as SQLite rejects unmaterialized FTS5 auxiliaries across aggregation.

## UI & Visual Language

- **Design tokens (`src/index.css`)**: Style with the Vercel monochrome CSS variables (`--bg`, `--surface`, `--surface-2`, `--border`, `--fg`, `--fg-muted`, `--accent`, `--danger`) and bundled `@fontsource-variable/geist` / `@fontsource-variable/geist-mono` imported in `src/main.tsx`.
- **Typography & Linux WebKitGTK**: Preserve `html { font-size: calc(var(--ui-font-size) * var(--ui-scale) * 1.25); }` (125% re-baselined as 100%) and `-webkit-font-smoothing: auto` on `body` for crisp Linux WebKitGTK text rendering.
- **HTML email rendering (`src/components/ThreadView.tsx`)**: Sanitize message HTML with DOMPurify and render it inside an isolated Shadow DOM (`ShadowEmailBody`; avoid `box-shadow` on the tall email container, it drops WebKitGTK software-composited scrolling to ~5 FPS). Respect remote-image blocking (bypassed only for senders in `trusted_senders`) and keep light-paper auto-detection active for styled newsletters in dark mode.

## Context Pointers

- **Schema, migrations, or search SQL**: read `src-tauri/src/db.rs` before editing queries or tables.
- **Background sync, concurrency limits, or notification triggers**: read `src-tauri/src/sync.rs` and `src-tauri/src/notifications.rs`.
- **OAuth loopback flow or keyring keys**: read `src-tauri/src/oauth.rs` and `src-tauri/src/secrets.rs`.
- **Window creation, tray menu, or unread badge**: read `src-tauri/src/tray.rs`.
- **XDG paths or persisted app settings**: read `src-tauri/src/settings.rs`.

## Verification & Commits

Run the full check suite matching the touched layers before finishing:

- **Frontend**: `pnpm run typecheck && pnpm run build`
- **Backend**: `cd src-tauri && cargo test --lib && cargo check --bin courier`

Commit logical units incrementally with clear messages once the relevant checks pass.
