//! `GET /api/batches`, `POST /api/batches`, and its retry and cancel actions: whole-season and
//! whole-show downloads, made of individual kept downloads the engine starts in turn.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use torrential_core::{Error, TitleId};

use super::super::batches::{self, Batch};
use super::super::ctx::Ctx;
use super::value;

#[derive(Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(rename = "StartBatch"))]
pub(super) struct Start {
    title: TitleId,
    /// A season number for one season, or absent for every aired regular season.
    #[serde(default)]
    season: Option<u32>,
}

#[derive(Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(rename = "BatchId"))]
pub(super) struct Identify {
    id: String,
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(rename = "BatchList"))]
pub(super) struct Listed {
    batches: Vec<Batch>,
}

/// `GET /api/batches`.
pub fn list(ctx: &Ctx) -> Result<Value, Error> {
    value(Listed { batches: ctx.batches.list()? })
}

/// `POST /api/batches`.
pub async fn start(ctx: &Ctx, Start { title, season }: Start) -> Result<Value, Error> {
    value(batches::start(&ctx.shared(), title, season).await?)
}

/// `POST /api/batches/cancel`: stops episodes that have not started; downloads already started stay.
pub fn cancel(ctx: &Ctx, Identify { id }: Identify) -> Result<Value, Error> {
    value(batches::cancel(ctx, &id)?)
}

/// `POST /api/batches/retry`: queues failed episodes again.
pub fn retry(ctx: &Ctx, Identify { id }: Identify) -> Result<Value, Error> {
    value(batches::retry(&ctx.shared(), &id)?)
}

/// `POST /api/batches/remove`: takes a batch off the list, stopping episodes not started yet.
pub fn remove(ctx: &Ctx, Identify { id }: Identify) -> Result<Value, Error> {
    batches::remove(ctx, &id)?;
    value(serde_json::json!({}))
}
