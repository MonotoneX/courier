# Courier

A lightweight, fast Linux email client built with **Tauri v2 (Rust)**, **React 19 + React Compiler**, **Zustand**, **TanStack Query**, and **Tailwind CSS** in Vercel's design language.

## Features (Milestone 1)

- **Native Zoho Mail & Contacts** via Zoho REST API + browser OAuth2 (works with free Zoho accounts — no IMAP/SMTP bridge needed)
- **Offline-first SQLite + FTS5 Search** with structured operators (`from:`, `to:`, `subject:`, `in:`, `is:unread`, `is:starred`, `has:attachment`) and toggleable **Fuzzy search** (`fts5vocab` + `strsim` Levenshtein matching)
- **Lightweight Tray & Background Sync**:
  - Start directly in the tray with `courier --minimized` (or `-m` / `--tray`)
  - Closing the window tears down the WebView (~15–25 MB idle RAM) while Rust keeps syncing in the background
  - StatusNotifierItem tray icon with unread indicator + quick menu
  - Actionable D-Bus notifications (`mako`/`dunst`/`swaync` compatible: click opens thread, `Mark as Read`, `Archive`)
- **Vercel-styled UI & Appearance Settings**:
  - Dark / Light / System themes
  - Adjustable **UI Scale** (85%–135%), **Interface Font Size** (12–20px), **Reading Pane Font Size** (12–24px), and **Density**
  - Unified Inbox + per-account folders, TipTap rich-text composer with Markdown shortcuts & Undo Send, Contacts CRUD + autocomplete, and `Ctrl+K` Command Palette
- **Privacy & Security**:
  - OAuth tokens & credentials stored strictly in the OS keyring (`org.freedesktop.secrets`)
  - Sandboxed HTML email rendering with remote images blocked by default + trusted senders list

## Wayland / Niri Autostart

Add this line to your `~/.config/niri/config.kdl`:

```kdl
spawn-at-startup "courier" "--minimized"
```

## Development

```bash
pnpm install
pnpm tauri dev
```

## NixOS Flake

```nix
# flake.nix
inputs.courier.url = "path:/path/to/courier";
```

Then enter the dev shell with `nix develop` or install `inputs.courier.packages.${system}.default`.

## Roadmap

- **Milestone 1 (Complete):** Core app, Vercel UI, Settings & Appearance scaling, SQLite + FTS5 fuzzy search, Tray/`--minimized`, D-Bus notifications, Contacts, NixOS flake, and Zoho Mail.
- **Milestone 2:** Google (Gmail REST API + People Contacts) and Microsoft 365 (Graph Mail + Contacts).
- **Milestone 3:** Generic IMAP/SMTP with IDLE (Yahoo Mail & Proton Mail Bridge presets) + On-Premise Exchange (EWS).
