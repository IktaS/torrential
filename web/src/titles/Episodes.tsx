import { CheckIcon } from "@heroicons/react/16/solid";
import { type MouseEvent, useEffect, useRef, useState } from "react";
import { artUrl, type EpisodeInfo, type Job, type TitlePage, type Watched } from "../api";
import { BatchButton } from "../downloads/Batches";
import { day, minutesLeft, percent, rate, sentence } from "../lib/format";
import { STATE_WORDS, useJobs, waiting } from "../lib/jobs";
import { readable } from "../lib/release";
import { holdsVideo, videoOf } from "../lib/video";
import { Link, playPath } from "../router";
import { Meter } from "../ui/Meter";
import { SHORT_ID } from "../wire";
import { DownloadButton } from "./Download";
import { Blank, Picture } from "./Picture";
import { episodeCode, episodeName, seasonName } from "./words";

/** The regular seasons in order, then the specials. */
export function seasonOrder(page: TitlePage): number[] {
  const numbers = page.seasons.map((season) => season.number);
  return [...numbers.filter((n) => n > 0), ...numbers.filter((n) => n === 0)];
}

function facts(episode: EpisodeInfo, watched: Watched | undefined, next: boolean): string {
  if (!episode.has_aired) return episode.aired === null ? "Not announced yet" : `Airs ${day(episode.aired)}`;
  const left = watched && !watched.finished && watched.duration ? minutesLeft(watched.position, watched.duration) : null;
  return [day(episode.aired!), left, next ? "Up next" : null].filter(Boolean).join(" · ");
}

const ROW = "grid grid-cols-[--spacing(32)_minmax(0,1fr)] items-start gap-x-4 gap-y-2 rounded-lg p-2 sm:grid-cols-[--spacing(44)_minmax(0,1fr)]";

function jobFraction(job: Job): number {
  if (job.state === "done") return 1;
  return job.progress.size ? job.progress.verified / job.progress.size : 0;
}

function jobSummary(job: Job): string {
  const { progress } = job;
  const share = progress.size ? percent(progress.verified / progress.size) : null;
  const waits = waiting(job);
  if (waits) return waits;
  switch (job.state) {
    case "done":
      return "Downloaded";
    case "downloading":
      return ["Downloading", share, rate(progress.down_rate)].filter(Boolean).join(" · ");
    case "paused":
      return ["Paused", share].filter(Boolean).join(" · ");
    case "error":
      return ["Failed", sentence(job.error.message)].filter(Boolean).join(" · ");
    case "metadata":
    case "checking":
    case "queued":
      return STATE_WORDS[job.state];
  }
}

function pickDownload(jobs: Job[]): Job | null {
  return (
    jobs.find((job) => job.state === "done") ??
    jobs.find((job) => job.state === "downloading") ??
    jobs.find((job) => job.state === "metadata" || job.state === "checking" || job.state === "queued") ??
    jobs[0] ??
    null
  );
}

/** The downloads that hold an episode, available from its right-click menu. */
function SourceMenu({
  video,
  downloads,
  label,
  position,
  onClose,
}: {
  video: string;
  downloads: Job[];
  label: string;
  position: { x: number; y: number };
  onClose: () => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const pointer = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) onClose();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    const dismiss = () => onClose();
    addEventListener("pointerdown", pointer);
    addEventListener("keydown", key);
    addEventListener("resize", dismiss);
    addEventListener("scroll", dismiss, true);
    return () => {
      removeEventListener("pointerdown", pointer);
      removeEventListener("keydown", key);
      removeEventListener("resize", dismiss);
      removeEventListener("scroll", dismiss, true);
    };
  }, [onClose]);

  const left = Math.max(8, Math.min(position.x, window.innerWidth - 328));
  const top = Math.max(8, Math.min(position.y, window.innerHeight - (56 + downloads.length * 76)));
  return (
    <div
      ref={menu}
      role="menu"
      aria-label={`Sources of ${label}`}
      style={{ left, top }}
      className="fixed z-50 flex w-80 max-w-[calc(100vw-1rem)] flex-col gap-1 rounded-xl bg-raised p-2 text-sm shadow-xl outline-1 -outline-offset-1 outline-white/15"
    >
      <p className="px-2 pt-1 pb-0.5 text-pencil">Sources of {label}</p>
      <ul role="list" className="flex max-h-[min(24rem,60vh)] flex-col gap-0.5 overflow-y-auto">
        {downloads.map((job) => {
          const name = readable(job.name ?? job.id.slice(0, SHORT_ID));
          const failed = job.state === "error";
          const done = job.state === "done";
          return (
            <li key={job.id} className="flex flex-col gap-0.5 rounded-lg px-2 py-1.5 hover:bg-white/5">
              <div className="flex min-w-0 items-start justify-between gap-2">
                <span className="min-w-0 truncate font-medium text-ink" title={job.name ?? job.id}>
                  {name.title} <span className="font-normal text-pencil">{name.tags}</span>
                </span>
                {done && <CheckIcon aria-label="Downloaded" className="size-3.5 shrink-0 fill-action" />}
              </div>
              <p className={`text-pretty tabular-nums ${failed ? "text-error" : "text-pencil"}`}>{jobSummary(job)}</p>
              {!done && !failed && (
                <Meter
                  fraction={jobFraction(job)}
                  label={`Download of ${name.title}`}
                  tone={job.state === "downloading" ? "action" : "muted"}
                />
              )}
              {done && (
                <Link href={playPath(video, job.id)} onClick={onClose} className="w-fit rounded-sm text-action hover:text-ink">
                  Watch
                </Link>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function EpisodeRow({
  id,
  episode,
  watched,
  next,
  downloads,
}: {
  id: string;
  episode: EpisodeInfo;
  watched: Watched | undefined;
  next: boolean;
  downloads: Job[];
}) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const aired = episode.has_aired;
  const started = watched && !watched.finished && watched.duration ? watched.position / watched.duration : null;
  const download = pickDownload(downloads);
  const downloaded = download?.state === "done";
  const failed = download?.state === "error";
  const body = (
    <>
      <div className="relative aspect-video overflow-hidden rounded-md bg-raised outline-1 -outline-offset-1 outline-white/10 sm:row-span-2">
        <Picture
          src={episode.thumbnail ? artUrl(id, episode) : null}
          alt=""
          className="absolute inset-0 size-full object-cover"
          fallback={<Blank kind="series" />}
        />
        {started !== null && (
          <div className="absolute inset-x-0 bottom-0 bg-linear-to-t from-black/70 to-transparent px-2 pt-4 pb-2">
            <Meter fraction={started} label="Watched" />
          </div>
        )}
      </div>
      <div className="flex min-w-0 flex-col gap-0.5 sm:pt-0.5">
        <div className="flex items-start gap-2">
          <p className="min-w-0 flex-1 text-base font-medium text-pretty text-ink sm:text-sm">
            <span className="text-pencil tabular-nums">{episode.episode}.</span> {episodeName(episode)}
          </p>
          {watched?.finished && <CheckIcon aria-label="Watched" className="h-lh w-4 shrink-0 fill-action" />}
        </div>
        <p className="text-sm text-pencil tabular-nums">{facts(episode, watched, next)}</p>
        {download && (
          <div className="flex flex-col gap-0.5 pt-0.5">
            <p
              className={`flex items-center gap-1.5 text-sm tabular-nums ${
                failed ? "text-error" : downloaded ? "text-action" : "text-pencil"
              }`}
            >
              {downloaded && <CheckIcon aria-hidden="true" className="size-3.5 shrink-0 fill-action" />}
              <span className="truncate">{jobSummary(download)}</span>
            </p>
            {!downloaded && (
              <Meter
                fraction={jobFraction(download)}
                label={`Download of ${episodeCode(episode)}`}
                tone={download.state === "downloading" ? "action" : "muted"}
              />
            )}
          </div>
        )}
      </div>
      {episode.overview && (
        <p className="line-clamp-2 text-base text-pretty text-soft max-sm:col-span-full sm:col-start-2 sm:text-sm">{episode.overview}</p>
      )}
    </>
  );
  const video = videoOf(id, episode);
  const onContextMenu = (event: MouseEvent<HTMLLIElement>) => {
    if (downloads.length <= 1) return;
    event.preventDefault();
    setMenu({ x: event.clientX, y: event.clientY });
  };
  return (
    <li className="flex items-center gap-1" onContextMenu={onContextMenu}>
      {aired ? (
        <>
          <Link
            href={playPath(video)}
            aria-current={next ? "true" : undefined}
            className={`${ROW} min-w-0 flex-1 hover:bg-white/5`}
          >
            {body}
          </Link>
          <DownloadButton video={video} look="episode" label={`Download ${episodeCode(episode)}`} />
        </>
      ) : (
        <div aria-disabled="true" title="This episode has not aired" className={`${ROW} opacity-50`}>
          {body}
        </div>
      )}
      {menu && (
        <SourceMenu
          video={video}
          downloads={downloads}
          label={episodeCode(episode)}
          position={menu}
          onClose={() => setMenu(null)}
        />
      )}
    </li>
  );
}

interface Props {
  page: TitlePage;
  season: number;
  onSeason: (season: number) => void;
  /** The episode Play plays. */
  next: string | null;
}

/** A series' episodes, one season at a time. */
export function Episodes({ page, season, onSeason, next }: Props) {
  const shown = page.seasons.find((s) => s.number === season) ?? page.seasons[0];
  const watched = new Map(page.watched.map((entry) => [entry.video, entry]));
  const { jobs: live, link } = useJobs();
  const jobs = link === "connecting" ? page.downloads : live;
  if (!shown) return null;
  return (
    <section aria-labelledby="episodes" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 id="episodes" className="text-lg font-medium text-ink">
          Episodes
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <BatchButton
            title={page.id}
            season={shown.number}
            label={`Download ${seasonName(shown.number)}`}
            titleText={`Download every aired episode of ${seasonName(shown.number)}.`}
          />
          <BatchButton
            title={page.id}
            season={null}
            label="Download all episodes"
            titleText="Download every aired episode of every season."
          />
          <div className="inline-grid grid-cols-[1fr_--spacing(8)] text-ink">
          <select
            name="season"
            aria-label="Season"
            value={shown.number}
            onChange={(event) => onSeason(Number(event.target.value))}
            className="col-span-full row-start-1 appearance-none rounded-lg bg-raised py-2 pr-8 pl-3 text-base font-medium [color-scheme:dark] inset-ring inset-ring-white/10 hover:bg-white/10 focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-action sm:py-1.5 sm:text-sm pointer-coarse:min-h-11 tv:focus:outline-[0.1875rem] tv:focus:outline-ink"
          >
            {seasonOrder(page).map((number) => (
              <option key={number} value={number}>
                {seasonName(number)}
              </option>
            ))}
          </select>
          <svg viewBox="0 0 8 5" width="8" height="5" fill="none" aria-hidden="true" className="pointer-events-none col-start-2 row-start-1 place-self-center">
            <path d="M.5.5 4 4 7.5.5" stroke="currentcolor" />
          </svg>
          </div>
        </div>
      </div>
      <ol role="list" aria-label={seasonName(shown.number)} className="-mx-2 flex flex-col gap-1">
        {shown.episodes.map((episode) => {
          const video = videoOf(page.id, episode);
          const downloads = jobs.filter((job) => holdsVideo(job, video));
          return (
            <EpisodeRow
              key={video}
              id={page.id}
              episode={episode}
              watched={watched.get(video)}
              next={video === next}
              downloads={downloads}
            />
          );
        })}
      </ol>
    </section>
  );
}
