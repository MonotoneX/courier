# Courier

A fast, lightweight email client for Linux. Courier talks to Zoho Mail, Gmail, Microsoft 365, Exchange, and IMAP servers, keeps everything searchable offline, and lives in your tray with about 15–25 MB of idle RAM.

Built with Tauri v2 (Rust), React 19, and a Vercel-style monochrome design. Developed and tested on Wayland (niri).

## Highlights

- **Zoho Mail on free accounts.** Courier uses Zoho's REST API over OAuth, so you do not need the paid IMAP/SMTP access and you do not need a bridge.
- **One inbox for every account.** Unified Inbox with per-account folders, threaded conversations, and replies sent from the account that received the message.
- **Fast offline search.** SQLite FTS5 with operators (`from:`, `to:`, `subject:`, `in:`, `is:unread`, `is:starred`, `has:attachment`) and an optional typo-tolerant **Fuzzy** mode.
- **Tray-first.** Closing the window destroys the WebView while sync keeps running. Start hidden with `courier --minimized`.
- **Desktop notifications** over D-Bus (mako, dunst, swaync) with Open, Mark as Read, and Archive actions.
- **Tabs.** Threads, compose windows, Contacts, and Settings open as tabs; compose drafts survive tab switches.
- **Privacy by default.** Remote images are blocked until you allow them (once, or always for a sender). Message HTML is sanitized with DOMPurify and rendered in an isolated Shadow DOM with no scripts.
- **Attachment preview** for images, PDF, text, audio, and video; other files open in your default app.
- **Rich composer** (TipTap with Markdown shortcuts), contact autocomplete, attachments, and Undo Send.
- **Appearance settings:** dark, light, or system theme; interface scale; interface and reading font size; list density.

## Supported providers

| Provider | Protocol | Sign-in |
|---|---|---|
| Zoho Mail | Zoho REST API | Browser OAuth |
| Google (Gmail, Contacts) | Gmail and People REST APIs | Browser OAuth |
| Microsoft 365 / Outlook.com | Microsoft Graph | Browser OAuth |
| Exchange on-premises | EWS (SOAP) | Username and password |
| Yahoo Mail | IMAP/SMTP | App password |
| Proton Mail | IMAP/SMTP via [Proton Mail Bridge](https://proton.me/mail/bridge) | Bridge password |
| Any other server | IMAP/SMTP | Username and password |

> **Status:** Zoho Mail is the most thoroughly exercised provider. The others are fully implemented but have had less real-world testing, so please open an issue if one misbehaves.

## Install

Courier has no prebuilt releases yet, so build it from source.

### Requirements

- Rust (stable), Node.js 22+, and pnpm
- WebKitGTK 4.1, GTK 3, AppIndicator, librsvg, and OpenSSL development headers
- A Secret Service provider (GNOME Keyring, KeePassXC, KWallet) for credential storage

On Debian/Ubuntu:

```bash
sudo apt install build-essential pkg-config libwebkit2gtk-4.1-dev libgtk-3-dev \
  libayatana-appindicator3-dev librsvg2-dev libssl-dev
```

On Nix, `nix develop` provides everything (and starts `zsh`).

### NixOS

To add Courier to a NixOS system using flakes, add the repository as an input
in your system flake:

```nix
{
  inputs.courier.url = "github:MonotoneX/courier";

  outputs = { nixpkgs, courier, ... }: {
    nixosConfigurations.my-host = nixpkgs.lib.nixosSystem {
      # Keep your existing system configuration here.
      modules = [
        ./configuration.nix
        { environment.systemPackages = [ courier.packages.x86_64-linux.default ]; }
      ];
    };
  };
}
```

Replace `my-host` and `x86_64-linux` with your hostname and system platform.
Then rebuild with `sudo nixos-rebuild switch --flake .#my-host`. The flake's
default package is experimental and does not currently build the frontend
assets, so a complete installable Nix package is still on the roadmap.

### Build

```bash
git clone <repo-url> courier
cd courier
pnpm install
pnpm tauri build
```

The binary lands in `src-tauri/target/release/courier`, with `.deb` and AppImage bundles under `src-tauri/target/release/bundle/`.

> **Wayland:** if WebKitGTK crashes or renders blank, launch with `WEBKIT_DISABLE_DMABUF_RENDERER=1 courier`. The Nix dev shell sets this for you.

## Run

```bash
courier                # open the window
courier --minimized    # start in the tray only (-m, --tray)
```

Launching `courier` again while it runs brings the existing window forward.

### Autostart on niri

```kdl
// ~/.config/niri/config.kdl
spawn-at-startup "courier" "--minimized"
```

## Add an account

Open **Add Account** and pick a provider. OAuth providers need a client ID and secret from your own app registration. Courier stores them in the OS keyring and reuses them for every account on that provider. Use this redirect URI for all of them:

```
http://127.0.0.1:8765/callback
```

**Zoho** — In the [Zoho API Console](https://api-console.zoho.com) (use your data center's domain, such as `.eu` or `.in`), create a **Server-based Application**. Courier requests the scopes `ZohoMail.accounts.READ`, `ZohoMail.folders.ALL`, and `ZohoMail.messages.ALL`. Pick the matching data center in Courier's wizard. A Self Client code also works as a fallback.

**Google** — In Google Cloud Console, create an OAuth client (Desktop or Web), enable the **Gmail API** and **People API**, and add the redirect URI. While the OAuth consent screen is in *Testing*, Google expires refresh tokens after 7 days; publish the app to avoid that.

**Microsoft 365** — In Microsoft Entra, register an application, add the redirect URI, and grant `Mail.ReadWrite`, `Mail.Send`, `Contacts.Read`, `User.Read`, and `offline_access`. The tenant defaults to `common`.

**Yahoo / Proton / custom IMAP** — Choose the preset (or enter your server details). Yahoo needs an [app password](https://help.yahoo.com/kb/generate-manage-third-party-passwords-sln15241.html). Proton Mail Bridge listens on `127.0.0.1` with a self-signed certificate, which the preset accepts.

**Exchange (EWS)** — Enter your EWS endpoint (for example `https://mail.example.com/EWS/Exchange.asmx`) and credentials.

## Keyboard shortcuts

| Key | Action |
|---|---|
| `Ctrl+K` | Command palette |
| `Ctrl+,` | Settings |
| `C` | Compose |
| `J` / `K` | Next / previous thread |
| `E` | Archive |
| `#` | Move to Trash |
| `S` | Star |
| `U` | Toggle unread |
| `/` | Focus search |
| `Ctrl+Enter` | Send |
| `Ctrl+W` / `Ctrl+Tab` | Close / cycle tabs |
| Double-click, middle-click, or `Ctrl`+click a thread | Open in a new tab |

## Your data

- **Credentials** (OAuth tokens, client secrets, passwords) live only in the OS keyring under the service `dev.courier.mail`. They are never written to the database or settings file.
- **Mail cache:** `~/.local/share/courier/courier.db` (SQLite). Attachment previews are cached under `~/.cache/courier/`.
- **Settings:** `~/.config/courier/settings.json`.

Courier talks only to your mail providers. There is no telemetry.

## Development

```bash
pnpm install
pnpm tauri dev
```

Checks to run before sending a change:

```bash
pnpm run typecheck && pnpm run build
cd src-tauri && cargo test --lib && cargo check --bin courier
```

[AGENTS.md](AGENTS.md) documents the architecture invariants (IPC and state boundaries, provider contract, search, rendering) for contributors and coding agents.

Debug builds include `tauri-plugin-mcp-bridge` on port 9223 so tooling can attach to a running dev instance. It is compiled out of release builds.

## Roadmap

- Prebuilt releases (AppImage and `.deb`) and a complete Nix package
- IMAP IDLE for push updates (polling today)
- CardDAV and local-only contacts for IMAP accounts

## License

[MIT](LICENSE)
