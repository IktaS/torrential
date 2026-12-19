//! Season and show downloads: a durable list of episodes the engine starts one at a time through
//! the same kept-download path as a single episode. The list lives in SQLite, so closing the
//! browser or restarting the engine does not forget the episodes still waiting.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use torrential_core::catalog::{Episode, Kind};
use torrential_core::time::now;
use torrential_core::{Error, ErrorCode, TitleId, TorrentId, VideoRef};

use super::ctx::Ctx;
use super::db::{Db, sql_error};
use super::titles;

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub enum BatchStatus {
    Active,
    Done,
    Cancelled,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub enum EpisodeState {
    Waiting,
    Working,
    Started,
    Failed,
    Cancelled,
}

#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct BatchEpisode {
    pub video: VideoRef,
    pub season: u32,
    pub episode: u32,
    pub name: Option<String>,
    pub state: EpisodeState,
    /// The kept download that holds this episode, once one has started.
    pub job: Option<TorrentId>,
    pub error: Option<Error>,
}

/// A season (`season: Some`) or whole-show (`season: None`) download.
#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Batch {
    pub id: String,
    pub title: TitleId,
    pub name: String,
    pub season: Option<u32>,
    pub status: BatchStatus,
    pub episodes: Vec<BatchEpisode>,
    pub created_at: i64,
}

pub struct Batches {
    conn: Mutex<Connection>,
    path: PathBuf,
    /// Batch IDs with a worker in this process.
    running: Mutex<HashSet<String>>,
}

impl Batches {
    pub fn open(db: &Db) -> Result<Self, Error> {
        Ok(Self { conn: Mutex::new(db.open()?), path: db.path().to_path_buf(), running: Mutex::default() })
    }

    fn fail(&self, error: rusqlite::Error) -> Error {
        sql_error(&self.path, error)
    }

    pub fn list(&self) -> Result<Vec<Batch>, Error> {
        let conn = self.conn.lock().unwrap_or_else(PoisonError::into_inner);
        let mut stmt = conn
            .prepare("SELECT data FROM download_batches ORDER BY created_at DESC, id DESC")
            .map_err(|e| self.fail(e))?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0)).map_err(|e| self.fail(e))?;
        let mut batches = Vec::new();
        for row in rows {
            let data = row.map_err(|e| self.fail(e))?;
            batches
                .push(serde_json::from_str(&data).map_err(|e| Error::internal(format!("cannot read a batch: {e}")))?);
        }
        Ok(batches)
    }

    pub fn get(&self, id: &str) -> Result<Option<Batch>, Error> {
        let conn = self.conn.lock().unwrap_or_else(PoisonError::into_inner);
        let data: Option<String> = conn
            .query_row("SELECT data FROM download_batches WHERE id = ?1", [id], |row| row.get(0))
            .optional()
            .map_err(|e| self.fail(e))?;
        data.map(|data| serde_json::from_str(&data).map_err(|e| Error::internal(format!("cannot read a batch: {e}"))))
            .transpose()
    }

    pub fn insert(&self, batch: &Batch) -> Result<(), Error> {
        let data = serde_json::to_string(batch).map_err(|e| Error::internal(format!("cannot write a batch: {e}")))?;
        let conn = self.conn.lock().unwrap_or_else(PoisonError::into_inner);
        conn.execute(
            "INSERT INTO download_batches (id, data, created_at) VALUES (?1, ?2, ?3)",
            params![batch.id, data, batch.created_at],
        )
        .map_err(|e| self.fail(e))?;
        Ok(())
    }

    pub fn save(&self, batch: &Batch) -> Result<(), Error> {
        let data = serde_json::to_string(batch).map_err(|e| Error::internal(format!("cannot write a batch: {e}")))?;
        let conn = self.conn.lock().unwrap_or_else(PoisonError::into_inner);
        conn.execute("UPDATE download_batches SET data = ?2 WHERE id = ?1", params![batch.id, data])
            .map_err(|e| self.fail(e))?;
        Ok(())
    }

    pub fn remove(&self, id: &str) -> Result<(), Error> {
        let conn = self.conn.lock().unwrap_or_else(PoisonError::into_inner);
        let removed = conn.execute("DELETE FROM download_batches WHERE id = ?1", [id]).map_err(|e| self.fail(e))?;
        if removed == 0 {
            return Err(not_found(id));
        }
        Ok(())
    }

    /// Claims the right to run a worker for `id`; false while one already runs.
    fn claim(&self, id: &str) -> bool {
        self.running.lock().unwrap_or_else(PoisonError::into_inner).insert(id.to_string())
    }

    fn done(&self, id: &str) {
        self.running.lock().unwrap_or_else(PoisonError::into_inner).remove(id);
    }
}

fn new_id() -> String {
    let mut bytes = [0u8; 8];
    getrandom::fill(&mut bytes).expect("the system gives random bytes");
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Creates and starts a batch for the aired episodes of one season, or of every regular season
/// when `season` is `None`.
pub async fn create(ctx: &Arc<Ctx>, title: TitleId, season: Option<u32>) -> Result<Batch, Error> {
    let details = ctx.titles.catalog.title(&title).await?;
    if details.card.kind != Kind::Series {
        return Err(Error::new(ErrorCode::Usage, "a film downloads with its Download button, not as a season or show")
            .with_hint("download the film itself"));
    }
    let now = now();
    let seasons: Vec<_> = match season {
        Some(number) => details.seasons.iter().filter(|s| s.number == number).collect::<Vec<_>>(),
        None => details.seasons.iter().filter(|s| s.number > 0).collect(),
    };
    if let Some(number) = season
        && seasons.is_empty()
    {
        return Err(Error::new(ErrorCode::NotFound, format!("{} has no season {number}", details.card.name)));
    }
    let mut episodes = Vec::new();
    for season in seasons {
        for info in &season.episodes {
            if info.aired_by(now) {
                episodes.push(BatchEpisode {
                    video: VideoRef {
                        title: title.clone(),
                        episode: Some(Episode { season: season.number, episode: info.episode.episode }),
                    },
                    season: season.number,
                    episode: info.episode.episode,
                    name: info.name.clone(),
                    state: EpisodeState::Waiting,
                    job: None,
                    error: None,
                });
            }
        }
    }
    episodes.sort_by_key(|episode| (episode.season, episode.episode));
    if episodes.is_empty() {
        return Err(Error::new(ErrorCode::Usage, format!("no episode of {} has aired yet", details.card.name)));
    }
    let batch = Batch {
        id: new_id(),
        title,
        name: details.card.name.clone(),
        season,
        status: BatchStatus::Active,
        episodes,
        created_at: now,
    };
    ctx.batches.insert(&batch)?;
    spawn(ctx, batch.id.clone());
    Ok(batch)
}

/// Starts a worker for `id` unless one already runs in this process.
pub fn spawn(ctx: &Arc<Ctx>, id: String) {
    if !ctx.batches.claim(&id) {
        return;
    }
    let ctx = ctx.clone();
    tokio::spawn(async move {
        run(&ctx, &id).await;
        ctx.batches.done(&id);
    });
}

/// Picks up batches that were still active when the engine last stopped.
pub fn resume(ctx: &Arc<Ctx>) {
    let batches = ctx.batches.list().unwrap_or_default();
    for batch in batches.into_iter().filter(|batch| batch.status == BatchStatus::Active) {
        spawn(ctx, batch.id);
    }
}

async fn run(ctx: &Arc<Ctx>, id: &str) {
    loop {
        let Ok(Some(mut batch)) = ctx.batches.get(id) else { return };
        if batch.status != BatchStatus::Active {
            return;
        }
        let Some(at) = batch
            .episodes
            .iter()
            .position(|episode| matches!(episode.state, EpisodeState::Waiting | EpisodeState::Working))
        else {
            batch.status = BatchStatus::Done;
            let _ = ctx.batches.save(&batch);
            return;
        };
        let video = batch.episodes[at].video.clone();
        batch.episodes[at].state = EpisodeState::Working;
        batch.episodes[at].error = None;
        if ctx.batches.save(&batch).is_err() {
            return;
        }
        let outcome = titles::download(ctx, video.clone(), None, titles::attempt::Packs::Prefer, |_| {}).await;
        let Ok(Some(mut latest)) = ctx.batches.get(id) else { return };
        if let Some(episode) = latest.episodes.iter_mut().find(|episode| episode.video == video) {
            match outcome {
                Ok(done) => {
                    episode.state = EpisodeState::Started;
                    episode.job = Some(done.job.id);
                    episode.error = None;
                }
                Err(error) => {
                    episode.state = EpisodeState::Failed;
                    episode.error = Some(error);
                }
            }
        }
        if ctx.batches.save(&latest).is_err() {
            return;
        }
        if latest.status != BatchStatus::Active {
            return;
        }
    }
}

/// `POST /api/batches`: starts a season or show download.
pub async fn start(ctx: &Arc<Ctx>, title: TitleId, season: Option<u32>) -> Result<Batch, Error> {
    create(ctx, title, season).await
}

/// Stops episodes that have not started yet. Downloads already started keep going.
pub fn cancel(ctx: &Ctx, id: &str) -> Result<Batch, Error> {
    let mut batch = ctx.batches.get(id)?.ok_or_else(|| not_found(id))?;
    if batch.status == BatchStatus::Active {
        batch.status = BatchStatus::Cancelled;
        for episode in &mut batch.episodes {
            if matches!(episode.state, EpisodeState::Waiting | EpisodeState::Working) {
                episode.state = EpisodeState::Cancelled;
            }
        }
        ctx.batches.save(&batch)?;
    }
    Ok(batch)
}

/// Removes a batch from the list. Episodes that have not started yet do not start; downloads
/// already started stay in the engine as their own downloads.
pub fn remove(ctx: &Ctx, id: &str) -> Result<(), Error> {
    ctx.batches.remove(id)
}

/// Puts failed episodes back in the queue and starts the worker again.
pub fn retry(ctx: &Arc<Ctx>, id: &str) -> Result<Batch, Error> {
    let mut batch = ctx.batches.get(id)?.ok_or_else(|| not_found(id))?;
    if batch.status == BatchStatus::Cancelled {
        return Err(Error::new(ErrorCode::Usage, "this download was cancelled; start a new one to try again"));
    }
    for episode in &mut batch.episodes {
        if episode.state == EpisodeState::Failed {
            episode.state = EpisodeState::Waiting;
            episode.error = None;
        }
    }
    batch.status = BatchStatus::Active;
    ctx.batches.save(&batch)?;
    spawn(ctx, batch.id.clone());
    Ok(batch)
}

fn not_found(id: &str) -> Error {
    Error::new(ErrorCode::NotFound, format!("no season or show download has the ID {id}"))
}
