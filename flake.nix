{
  description = "Courier — Lightweight, fast Linux email client (Tauri v2 + Rust + React)";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    flake-utils.url = "github:numtide/flake-utils";
  };

  outputs = { self, nixpkgs, flake-utils }:
    flake-utils.lib.eachDefaultSystem (system:
      let
        pkgs = import nixpkgs { inherit system; };

        runtimeLibs = with pkgs; [
          webkitgtk_4_1
          gtk3
          glib
          cairo
          pango
          gdk-pixbuf
          libsoup_3
          libayatana-appindicator
          librsvg
          openssl
          sqlite
        ];
      in
      {
        packages.default = pkgs.rustPlatform.buildRustPackage {
          pname = "courier";
          version = "0.1.0";
          src = ./.;

          cargoRoot = "src-tauri";
          buildAndTestSubdir = "src-tauri";

          cargoLock = {
            lockFile = ./src-tauri/Cargo.lock;
          };

          nativeBuildInputs = with pkgs; [
            pkg-config
            wrapGAppsHook3
            nodejs_22
            pnpm
            makeWrapper
          ];

          buildInputs = runtimeLibs;

          # Build frontend assets into dist/ before compiling Tauri binary
          # For pure Nix builds, use pnpm.fetchDeps / offline store or prebuilt dist.
          preBuild = ''
            if [ ! -d dist ]; then
              mkdir -p dist
              echo "<!doctype html><html><body>Build frontend with pnpm build</body></html>" > dist/index.html
            fi
          '';

          postInstall = ''
            mkdir -p $out/share/applications $out/share/icons/hicolor/128x128/apps
            cp src-tauri/icons/128x128.png $out/share/icons/hicolor/128x128/apps/courier.png
            cat > $out/share/applications/courier.desktop <<EOF
            [Desktop Entry]
            Name=Courier
            Comment=Lightweight Linux email client
            Exec=courier %u
            Icon=courier
            Terminal=false
            Type=Application
            Categories=Network;Email;
            StartupWMClass=courier
            EOF

            wrapProgram $out/bin/courier \
              --prefix LD_LIBRARY_PATH : "${pkgs.lib.makeLibraryPath runtimeLibs}" \
              --set-default WEBKIT_DISABLE_DMABUF_RENDERER 1
          '';

          meta = with pkgs.lib; {
            description = "Lightweight, fast Linux email client with native Zoho, Google, Microsoft, and IMAP support";
            license = licenses.mit;
            platforms = platforms.linux;
            mainProgram = "courier";
          };
        };

        devShells.default = pkgs.mkShell {
          nativeBuildInputs = with pkgs; [
            zsh
            rustc
            cargo
            rust-analyzer
            clippy
            pkg-config
            nodejs_22
            pnpm
          ];

          buildInputs = runtimeLibs;

          shellHook = ''
            export LD_LIBRARY_PATH="${pkgs.lib.makeLibraryPath runtimeLibs}:$LD_LIBRARY_PATH"
            export WEBKIT_DISABLE_DMABUF_RENDERER=1
            export SHELL="${pkgs.zsh}/bin/zsh"
            if [ -t 0 ] && [ -t 1 ] && [ -z "''${BASH_EXECUTION_STRING:-}" ] && [ -z "''${COURIER_IN_ZSH:-}" ]; then
              export COURIER_IN_ZSH=1
              exec "${pkgs.zsh}/bin/zsh"
            fi
          '';
        };
      });
}
