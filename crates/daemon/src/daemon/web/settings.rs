//! `GET /api/settings` and `POST /api/settings`: the settings the web app can change. Network,
//! server and player settings stay in config.yaml, and only the computer running torrential may
//! read or change paths here.

use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use torrential_core::units::{parse_size, size_text};
use torrential_core::{Error, ErrorCode, Playback, Preferences, Screen};

use super::super::ctx::Ctx;
use super::super::devices::Asker;
use super::super::owner::Command;
use crate::config::{Config, PlaysMax, Policy, Settings as Values};

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub(super) enum ScreenChoice {
    Phone,
    Laptop,
    Tv,
    Tv4k,
}

impl ScreenChoice {
    fn screen(self) -> Screen {
        match self {
            Self::Phone => Screen::Phone,
            Self::Laptop => Screen::Laptop,
            Self::Tv => Screen::Tv,
            Self::Tv4k => Screen::Tv4k,
        }
    }

    fn of(screen: Screen) -> Self {
        match screen {
            Screen::Phone => Self::Phone,
            Screen::Laptop => Self::Laptop,
            Screen::Tv => Self::Tv,
            Screen::Tv4k => Self::Tv4k,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub(super) enum PlaybackChoice {
    HevcHdr,
    Hevc,
    H264,
}

impl PlaybackChoice {
    fn playback(self) -> Playback {
        match self {
            Self::HevcHdr => Playback::HevcHdr,
            Self::Hevc => Playback::Hevc,
            Self::H264 => Playback::H264,
        }
    }

    fn of(playback: Playback) -> Self {
        match playback {
            Playback::HevcHdr => Self::HevcHdr,
            Playback::Hevc => Self::Hevc,
            Playback::H264 => Self::H264,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub(super) enum UpdatesChoice {
    Auto,
    Notify,
    Off,
}

impl UpdatesChoice {
    fn policy(self) -> Policy {
        match self {
            Self::Auto => Policy::Auto,
            Self::Notify => Policy::Notify,
            Self::Off => Policy::Off,
        }
    }

    fn of(policy: Policy) -> Self {
        match policy {
            Policy::Auto => Self::Auto,
            Policy::Notify => Self::Notify,
            Policy::Off => Self::Off,
        }
    }
}

/// The settings the page edits, as the page sends them back. Sizes are text such as `20GiB` or
/// `none`; the engine parses and validates them.
#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[cfg_attr(test, derive(ts_rs::TS), ts(rename = "SettingsValues"))]
pub(super) struct ValuesWire {
    /// `None` uses the default downloads folder.
    downloads_dir: Option<String>,
    plays_max: String,
    max_download_size: String,
    screen: Option<ScreenChoice>,
    playback: Option<PlaybackChoice>,
    subtitles_online: bool,
    catalog_online: bool,
    ffmpeg_fetch: bool,
    updates: UpdatesChoice,
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(rename = "SettingsView"))]
pub(super) struct View {
    config_file: String,
    settings: ValuesWire,
    default_downloads_dir: String,
    /// Fields whose saved value waits for the engine to restart.
    restart_required: Vec<String>,
}

fn size_value(bytes: u64, none: bool) -> String {
    if none { "none".to_string() } else { size_text(bytes) }
}

fn wire(config: &Config) -> ValuesWire {
    ValuesWire {
        downloads_dir: config.downloads.as_ref().map(|path| path.display().to_string()),
        plays_max: size_value(config.plays_max.0, config.plays_max.0 == u64::MAX),
        max_download_size: config.preferences.max_size.map_or_else(|| "none".to_string(), size_text),
        screen: config.preferences.screen.map(ScreenChoice::of),
        playback: config.preferences.playback.map(PlaybackChoice::of),
        subtitles_online: config.subtitles.online,
        catalog_online: config.catalog.online,
        ffmpeg_fetch: config.ffmpeg.fetch,
        updates: UpdatesChoice::of(config.updates),
    }
}

fn view(ctx: &Ctx, config: &Config, restart_required: Vec<String>) -> Result<View, Error> {
    Ok(View {
        config_file: ctx.settings.file()?.display().to_string(),
        settings: wire(config),
        default_downloads_dir: ctx.settings.default_downloads().display().to_string(),
        restart_required,
    })
}

fn local_only(asker: &Asker) -> Result<(), Error> {
    match asker {
        Asker::Local => Ok(()),
        _ => Err(Error::new(ErrorCode::LocalOnly, "only the computer running torrential can change its settings")
            .with_hint("open torrential on that computer to do it")),
    }
}

/// `GET /api/settings`.
pub fn get(ctx: &Ctx, asker: &Asker) -> Result<Value, Error> {
    local_only(asker)?;
    let config = ctx.settings.load()?;
    super::value(view(ctx, &config, Vec::new())?)
}

fn size_field(name: &str, text: &str, allow_none: bool) -> Result<Option<u64>, Error> {
    let text = text.trim();
    if text.eq_ignore_ascii_case("none") {
        if allow_none {
            return Ok(None);
        }
        return Err(Error::new(ErrorCode::Usage, format!("{name} needs a size, such as 4GiB")));
    }
    let value = parse_size(text).filter(|size| *size > 0 && *size != u64::MAX).ok_or_else(|| {
        Error::new(ErrorCode::Usage, format!("{name} {text:?} is not a size; use a form like 4GiB, or none"))
    })?;
    Ok(Some(value))
}

/// `POST /api/settings`: saves the page's settings and applies the download folder at once.
pub async fn save(ctx: &Ctx, asker: &Asker, values: ValuesWire) -> Result<Value, Error> {
    local_only(asker)?;
    let before = ctx.settings.load()?;
    let downloads = match values.downloads_dir.as_deref().map(str::trim) {
        None | Some("") => None,
        Some(raw) => {
            let expanded = ctx_env(ctx).expand_home(Path::new(raw));
            if !expanded.is_absolute() {
                return Err(Error::new(
                    ErrorCode::Usage,
                    format!("downloads.dir {raw:?} must be an absolute path or start with ~/"),
                ));
            }
            if expanded.is_file() {
                return Err(Error::new(
                    ErrorCode::StorageError,
                    format!("{} is a file, not a folder", expanded.display()),
                ));
            }
            std::fs::create_dir_all(&expanded).map_err(|e| {
                Error::new(
                    ErrorCode::StorageError,
                    format!("cannot make the downloads folder {}: {e}", expanded.display()),
                )
            })?;
            Some(expanded)
        }
    };
    let plays_max = match values.plays_max.trim() {
        text if text.eq_ignore_ascii_case("none") => PlaysMax(u64::MAX),
        text => PlaysMax(size_field("plays.max", text, false)?.unwrap_or(PlaysMax::default().0)),
    };
    let max_size = size_field("preferences.max_size", &values.max_download_size, true)?;
    let wanted = Values {
        downloads,
        plays_max,
        preferences: Preferences {
            screen: values.screen.map(ScreenChoice::screen),
            max_size,
            playback: values.playback.map(PlaybackChoice::playback),
        },
        updates: values.updates.policy(),
        subtitles_online: values.subtitles_online,
        catalog_online: values.catalog_online,
        ffmpeg_fetch: values.ffmpeg_fetch,
    };
    let (after, changed) = ctx.settings.save(&wanted, "change settings in the web app".to_string()).await?;
    if changed {
        let old_dir = ctx.settings.default_dir(&before);
        let new_dir = ctx.settings.default_dir(&after);
        if old_dir != new_dir {
            ctx.owner.ask(|reply| Command::SetDefaultDir { dir: new_dir.clone(), reply }).await?;
            ctx.machine.set_downloads(new_dir);
        }
    }
    let mut restart = Vec::new();
    if before.plays_max != after.plays_max {
        restart.push("plays_max".to_string());
    }
    if before.subtitles.online != after.subtitles.online {
        restart.push("subtitles_online".to_string());
    }
    if before.catalog.online != after.catalog.online {
        restart.push("catalog_online".to_string());
    }
    if before.ffmpeg.fetch != after.ffmpeg.fetch {
        restart.push("ffmpeg_fetch".to_string());
    }
    super::value(view(ctx, &after, restart)?)
}

fn ctx_env(ctx: &Ctx) -> &crate::env::Env {
    ctx.settings.env()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_choices_use_the_names_the_web_app_sends() {
        assert_eq!(serde_json::to_string(&ScreenChoice::Tv4k).unwrap(), "\"tv4k\"");
        assert_eq!(serde_json::to_string(&PlaybackChoice::HevcHdr).unwrap(), "\"hevc-hdr\"");
        assert_eq!(serde_json::to_string(&UpdatesChoice::Notify).unwrap(), "\"notify\"");
        assert_eq!(serde_json::from_str::<ScreenChoice>("\"tv4k\"").unwrap(), ScreenChoice::Tv4k);
        assert_eq!(serde_json::from_str::<PlaybackChoice>("\"h264\"").unwrap(), PlaybackChoice::H264);
    }
}
