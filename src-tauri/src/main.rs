#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use clap::Parser;

#[derive(Parser, Debug)]
#[command(name = "courier", version, about = "Lightweight Linux email client")]
struct Cli {
    /// Start Courier directly in the system tray without opening a window
    #[arg(long, short = 'm', alias = "tray")]
    minimized: bool,
}

fn main() {
    let cli = Cli::parse();
    courier_lib::run(cli.minimized);
}
