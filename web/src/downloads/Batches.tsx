import { useEffect, useState } from "react";
import { type ApiError, asApiError, type Batch, batches as fetchBatches, cancelBatch, removeBatch, retryBatch, startBatch } from "../api";
import { sentence } from "../lib/format";
import { STATE_WORDS, useJobs } from "../lib/jobs";
import { Button, type ButtonStyle } from "../ui/Button";
import { Meter } from "../ui/Meter";
import { Spinner } from "../ui/Spinner";

const POLL_MS = 2000;
const CHANGED = "torrential:batches";

/** Lets the lists know a batch was just created or changed, without waiting for the next poll. */
export function batchesChanged(): void {
  dispatchEvent(new Event(CHANGED));
}

export function useBatches(): { batches: Batch[]; failed: boolean } {
  const [batches, setBatches] = useState<Batch[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    const load = () => {
      fetchBatches()
        .then((list) => {
          if (!live) return;
          setBatches(list.batches);
          setFailed(false);
        })
        .catch(() => live && setFailed(true));
    };
    load();
    const timer = setInterval(load, POLL_MS);
    addEventListener(CHANGED, load);
    return () => {
      live = false;
      clearInterval(timer);
      removeEventListener(CHANGED, load);
    };
  }, []);
  return { batches, failed };
}

export function batchScope(batch: Batch): string {
  return batch.season === null ? "All seasons" : `Season ${batch.season}`;
}

function episodeLabel(season: number, episode: number, name: string | null): string {
  const code = `S${String(season).padStart(2, "0")}E${String(episode).padStart(2, "0")}`;
  return name ? `${code} · ${name}` : code;
}

function EpisodeStatus({ batch, episode }: { batch: Batch; episode: Batch["episodes"][number] }) {
  const { jobs } = useJobs();
  const job = episode.job ? jobs.find((entry) => entry.id === episode.job) : null;
  const text = (() => {
    switch (episode.state) {
      case "waiting":
        return "Waiting";
      case "working":
        return "Finding a source";
      case "cancelled":
        return "Cancelled";
      case "failed":
        return episode.error ? [sentence(episode.error.message), episode.error.hint && sentence(episode.error.hint)].filter(Boolean).join(" ") : "No source found";
      case "started":
        return job ? STATE_WORDS[job.state] : "Started";
    }
  })();
  return (
    <span className={episode.state === "failed" ? "text-error" : "text-pencil"} title={batch.name}>
      {text}
    </span>
  );
}

function BatchRow({ batch, detailed }: { batch: Batch; detailed: boolean }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ApiError | null>(null);
  const { jobs } = useJobs();
  const total = batch.episodes.length;
  const started = batch.episodes.filter((episode) => episode.state === "started").length;
  const failed = batch.episodes.filter((episode) => episode.state === "failed");
  const cancelled = batch.status === "cancelled";
  const done = batch.status === "done";
  const active = batch.status === "active";
  const jobsById = new Map(jobs.map((job) => [job.id, job]));
  const downloaded = batch.episodes.filter((episode) => {
    const job = episode.job ? jobsById.get(episode.job) : null;
    return episode.state === "started" && job?.state === "done";
  }).length;
  // A batch counts as complete once every started job is done too, so the summary does not say active while all bytes are here.
  const allDone =
    done &&
    failed.length === 0 &&
    batch.episodes.every((episode) => {
      const job = episode.job ? jobsById.get(episode.job) : null;
      return episode.state === "started" && job?.state === "done";
    });

  const act = (request: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(null);
    request()
      .then(() => batchesChanged())
      .catch((thrown) => setProblem(asApiError(thrown)))
      .finally(() => setBusy(false));
  };

  const label = `${batch.name} · ${batchScope(batch)}`;
  const summary = cancelled
    ? `Cancelled · ${started} of ${total} episodes started`
    : failed.length > 0
      ? `${started} of ${total} episodes started · ${failed.length} failed`
      : active
        ? `${started} of ${total} episodes started`
        : allDone
          ? `${total} episodes downloaded`
          : `${started} of ${total} episodes started`;

  return (
    <li className="flex flex-col gap-2 py-3">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="truncate text-base font-medium text-ink sm:text-sm">{label}</p>
          <p className="text-sm text-pencil tabular-nums">{summary}</p>
        </div>
        <div className="flex items-center gap-1 whitespace-nowrap">
          {!cancelled && failed.length > 0 && (
            <Button variant="quiet" disabled={busy} onClick={() => act(() => retryBatch(batch.id))}>
              Retry failed
            </Button>
          )}
          {!cancelled && !done && (
            <Button
              variant="quiet"
              disabled={busy}
              title="Stops episodes that have not started yet. Downloads already started keep going."
              onClick={() => act(() => cancelBatch(batch.id))}
            >
              Cancel remaining
            </Button>
          )}
          <Button
            variant="quiet"
            disabled={busy}
            title="Stops episodes that have not started yet and takes this download off the list. Downloads already started keep going."
            onClick={() => act(() => removeBatch(batch.id))}
          >
            Remove
          </Button>
        </div>
      </div>
      <Meter fraction={total === 0 ? 0 : downloaded / total} label="Episodes downloaded" tone={cancelled ? "muted" : "action"} />
      {problem && (
        <p role="alert" className="text-sm text-pretty text-error">
          {sentence(problem.message)}
          {problem.hint && <span className="text-pencil"> {sentence(problem.hint)}</span>}
        </p>
      )}
      {failed.length > 0 && (
        <ul role="list" className="flex flex-col gap-0.5 text-sm">
          {failed.map((episode) => (
            <li key={episode.video} className="flex flex-wrap gap-x-2 text-pretty">
              <span className="text-soft">{episodeLabel(episode.season, episode.episode, episode.name)}</span>
              <EpisodeStatus batch={batch} episode={episode} />
            </li>
          ))}
        </ul>
      )}
      {detailed && (
        <details className="text-sm">
          <summary className="cursor-pointer text-pencil hover:text-soft">Episodes</summary>
          <ul role="list" className="mt-1.5 grid gap-x-6 gap-y-1 sm:grid-cols-2">
            {batch.episodes.map((episode) => (
              <li key={episode.video} className="flex min-w-0 justify-between gap-2">
                <span className="truncate text-soft">{episodeLabel(episode.season, episode.episode, episode.name)}</span>
                <EpisodeStatus batch={batch} episode={episode} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </li>
  );
}

interface Props {
  /** Only the batches of this series. */
  title?: string;
  detailed?: boolean;
  heading?: string | null;
}

interface BatchButtonProps extends ButtonStyle {
  title: string;
  /** A season number, or null for every aired regular season. */
  season: number | null;
  label: string;
  doneLabel?: string;
  titleText?: string;
}

/** Starts a whole-season or whole-show download in the engine. */
export function BatchButton({ title, season, label, doneLabel = "Queued", titleText, ...style }: BatchButtonProps) {
  const [state, setState] = useState<"idle" | "working" | "done" | "failed">("idle");
  const [problem, setProblem] = useState<ApiError | null>(null);
  const run = () => {
    if (state === "working" || state === "done") return;
    setState("working");
    setProblem(null);
    startBatch(title, season)
      .then(() => {
        setState("done");
        batchesChanged();
      })
      .catch((thrown) => {
        setState("failed");
        setProblem(asApiError(thrown));
      });
  };
  return (
    <div className="flex flex-col items-start gap-1">
      <Button {...style} disabled={state === "working" || state === "done"} onClick={run} title={titleText}>
        {state === "working" && <Spinner className="size-4" />}
        {state === "done" ? doneLabel : state === "working" ? "Starting…" : label}
      </Button>
      {problem && (
        <p role="alert" className="max-w-[48ch] text-sm text-pretty text-error">
          {sentence(problem.message)}
          {problem.hint && <span className="text-pencil"> {sentence(problem.hint)}</span>}
        </p>
      )}
    </div>
  );
}

/** The season and show downloads, with what each is doing and what can be retried or cancelled. */
export function BatchList({ title, detailed = false, heading = "Season and show downloads" }: Props) {
  const { batches } = useBatches();
  const shown = title
    ? batches.filter(
        (batch) =>
          batch.title === title &&
          (batch.status === "active" || batch.episodes.some((episode) => episode.state === "failed")),
      )
    : batches;
  if (shown.length === 0) return null;
  return (
    <section aria-label={heading ?? "Season and show downloads"} className="flex flex-col gap-1">
      {heading && <h2 className="text-sm font-medium text-soft">{heading}</h2>}
      <ul role="list" className="divide-y divide-white/8">
        {shown.map((batch) => (
          <BatchRow key={batch.id} batch={batch} detailed={detailed} />
        ))}
      </ul>
    </section>
  );
}
