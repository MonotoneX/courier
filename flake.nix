{
  description = "Courier — Lightweight, fast Linux email client (Tauri v2 + Rust + React)";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    flake-utils.url = "github:numtide/flake-utils";
    crane.url = "github:ipetkov/crane";
  };

  outputs = { self, nixpkgs, flake-utils, crane }:
    flake-utils.lib.eachDefaultSystem (system:
      let
        pkgs = import nixpkgs { inherit system; };
        lib = pkgs.lib;
        craneLib = crane.mkLib pkgs;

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

        # Scoped sources so unrelated commits don't invalidate pnpmDeps, frontend, or cargoArtifacts.
        pnpmDepsSrc = lib.fileset.toSource {
          root = ./.;
          fileset = lib.fileset.unions [
            ./package.json
            ./pnpm-lock.yaml
            ./pnpm-workspace.yaml
          ];
        };

        frontendSrc = lib.fileset.toSource {
          root = ./.;
          fileset = lib.fileset.unions [
            ./package.json
            ./pnpm-lock.yaml
            ./pnpm-workspace.yaml
            ./index.html
            ./tsconfig.json
            ./vite.config.ts
            ./src
          ];
        };

        cargoDepsSrc = lib.fileset.toSource {
          root = ./src-tauri;
          fileset = lib.fileset.unions [
            ./src-tauri/Cargo.toml
            ./src-tauri/Cargo.lock
          ];
        };

        rustSrc = lib.fileset.toSource {
          root = ./src-tauri;
          fileset = lib.fileset.unions [
            ./src-tauri/Cargo.toml
            ./src-tauri/Cargo.lock
            ./src-tauri/build.rs
            ./src-tauri/tauri.conf.json
            ./src-tauri/capabilities
            ./src-tauri/icons
            ./src-tauri/src
          ];
        };

        frontend = pkgs.stdenv.mkDerivation (finalAttrs: {
          pname = "courier-frontend";
          version = "0.1.0";
          src = frontendSrc;

          pnpmDeps = pkgs.fetchPnpmDeps {
            inherit (finalAttrs) pname version;
            src = pnpmDepsSrc;
            pnpm = pkgs.pnpm;
            fetcherVersion = 5;
            hash = "sha256-ll1EPC1HgQ/lfojueqDLghb1cIS0EQeIjHjmZF56vWU=";
          };

          nativeBuildInputs = with pkgs; [
            nodejs_22
            pnpm
            pnpmConfigHook
          ];

          buildPhase = ''
            runHook preBuild
            pnpm run build
            runHook postBuild
          '';

          installPhase = ''
            runHook preInstall
            cp -r dist $out
            runHook postInstall
          '';
        });

        commonRustArgs = {
          pname = "courier";
          version = "0.1.0";
          strictDeps = true;

          cargoExtraArgs = "--features custom-protocol";

          nativeBuildInputs = with pkgs; [
            pkg-config
          ];

          buildInputs = runtimeLibs;
        };

        # Compiled once and cached until src-tauri/Cargo.toml or Cargo.lock changes.
        cargoArtifacts = craneLib.buildDepsOnly (commonRustArgs // {
          src = cargoDepsSrc;
        });
      in
      {
        packages.default = craneLib.buildPackage (commonRustArgs // {
          inherit cargoArtifacts;
          src = rustSrc;

          nativeBuildInputs = commonRustArgs.nativeBuildInputs ++ [
            pkgs.wrapGAppsHook3
          ];

          cargoTestExtraArgs = "--lib";

          preBuild = ''
            rm -rf ../dist
            cp -r ${frontend} ../dist
          '';

          postInstall = ''
            mkdir -p $out/share/applications $out/share/icons/hicolor/128x128/apps
            cp icons/128x128.png $out/share/icons/hicolor/128x128/apps/courier.png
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
          '';

          preFixup = ''
            gappsWrapperArgs+=(
              --argv0 courier
              --prefix LD_LIBRARY_PATH : "${pkgs.lib.makeLibraryPath runtimeLibs}"
            )
          '';

          meta = with lib; {
            description = "Lightweight, fast Linux email client with native Zoho, Google, Microsoft, and IMAP support";
            license = licenses.mit;
            platforms = platforms.linux;
            mainProgram = "courier";
          };
        });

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
            export SHELL="${pkgs.zsh}/bin/zsh"
            if [ -t 0 ] && [ -t 1 ] && [ -z "''${BASH_EXECUTION_STRING:-}" ] && [ -z "''${COURIER_IN_ZSH:-}" ]; then
              export COURIER_IN_ZSH=1
              exec "${pkgs.zsh}/bin/zsh"
            fi
          '';
        };
      });
}
