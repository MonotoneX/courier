use std::fs;
use std::path::PathBuf;

use anyhow::{Context, Result};
use directories::ProjectDirs;

use crate::models::AppSettings;

pub struct AppPaths {
    pub config_dir: PathBuf,
    pub data_dir: PathBuf,
    pub cache_dir: PathBuf,
}

impl AppPaths {
    pub fn resolve() -> Result<Self> {
        let proj = ProjectDirs::from("dev", "courier", "courier")
            .context("could not resolve XDG directories")?;
        let config_dir = proj.config_dir().to_path_buf();
        let data_dir = proj.data_dir().to_path_buf();
        let cache_dir = proj.cache_dir().to_path_buf();

        fs::create_dir_all(&config_dir)?;
        fs::create_dir_all(&data_dir)?;
        fs::create_dir_all(&cache_dir)?;

        Ok(Self {
            config_dir,
            data_dir,
            cache_dir,
        })
    }

    pub fn db_path(&self) -> PathBuf {
        self.data_dir.join("courier.db")
    }

    pub fn settings_path(&self) -> PathBuf {
        self.config_dir.join("settings.json")
    }

    pub fn attachments_cache_dir(&self) -> PathBuf {
        let dir = self.cache_dir.join("attachments");
        let _ = fs::create_dir_all(&dir);
        dir
    }
}

pub fn load_settings(paths: &AppPaths) -> AppSettings {
    let path = paths.settings_path();
    match fs::read_to_string(&path) {
        Ok(raw) => match serde_json::from_str(&raw) {
            Ok(parsed) => parsed,
            Err(err) => {
                tracing::warn!("Failed to parse settings.json, falling back to defaults: {err}");
                AppSettings::default()
            }
        },
        Err(_) => AppSettings::default(),
    }
}

pub fn save_settings(paths: &AppPaths, settings: &AppSettings) -> Result<()> {
    let path = paths.settings_path();
    let json = serde_json::to_string_pretty(settings)?;
    let tmp_path = path.with_extension("json.tmp");
    fs::write(&tmp_path, json).context("failed to write temporary settings.json.tmp")?;
    fs::rename(&tmp_path, &path).context("failed to atomically replace settings.json")?;
    Ok(())
}
