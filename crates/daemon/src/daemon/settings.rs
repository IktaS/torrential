//! The settings the web app reads and changes. config.yaml is still the one copy that lasts;
//! changes are serialized here so two requests cannot lose one another's edits.

use std::path::PathBuf;

use tokio::sync::Mutex;
use torrential_core::Error;

use crate::config::{self, Config, Settings as Values};
use crate::env::Env;
use crate::fsutil::Writes;
use crate::paths::Paths;

pub struct Settings {
    paths: Paths,
    env: Env,
    writing: Mutex<()>,
}

impl Settings {
    pub fn new(paths: Paths, env: Env) -> Self {
        Self { paths, env, writing: Mutex::new(()) }
    }

    pub fn load(&self) -> Result<Config, Error> {
        Config::load(&self.paths, &self.env)
    }

    pub fn default_dir(&self, config: &Config) -> PathBuf {
        config.downloads_dir(&self.paths)
    }

    pub fn default_downloads(&self) -> PathBuf {
        self.paths.downloads.clone()
    }

    pub fn file(&self) -> Result<PathBuf, Error> {
        config::file(&self.paths)
    }

    pub fn env(&self) -> &Env {
        &self.env
    }

    /// Saves the web-editable settings, returning the config as reloaded and whether the file changed.
    pub async fn save(&self, wanted: &Values, rerun: String) -> Result<(Config, bool), Error> {
        let _writing = self.writing.lock().await;
        let writes = Writes::new(&self.env, rerun);
        let (_, changed) = config::save_settings(&self.paths, &self.env, wanted, &writes)?;
        let after = self.load()?;
        Ok((after, changed))
    }
}
