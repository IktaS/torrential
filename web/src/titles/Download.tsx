import { ArrowDownTrayIcon, CheckIcon, ExclamationTriangleIcon } from "@heroicons/react/16/solid";
import { useEffect, useRef, useState } from "react";
import { type ApiError, asApiError, type DownloadMessage, downloadTitle, type Job, type Tried } from "../api";
import { sentence } from "../lib/format";
import { Link } from "../router";
import { Button } from "../ui/Button";
import { Spinner } from "../ui/Spinner";
import { skipText } from "./words";

type Look = "page" | "row" | "episode";

interface Props {
  /** The film or episode to keep: `tt0063350` or `tt0903747:3:5`. */
  video: string;
  /** Pin one release by its ID, as listed under Sources. */
  source?: string;
  look?: Look;
  /** The button's text on a page, or its accessible name on a row. */
  label?: string;
}

type State =
  | { kind: "idle" }
  | { kind: "working"; step: string }
  | { kind: "done"; job: Job; title: string }
  | { kind: "failed"; error: ApiError; tried: Tried[] };

function stepText(message: DownloadMessage): string | null {
  switch (message.type) {
    case "resolved":
      return "Finding sources";
    case "searched":
      return message.found > 0 ? `Found ${message.found} ${message.found === 1 ? "source" : "sources"}` : null;
    case "trying":
      return `Trying source ${message.rank} of ${message.of}`;
    case "check":
      return message.check === "file_list"
        ? "Reading the torrent"
        : message.check === "start"
          ? "Starting the download"
          : "Waiting for data";
    case "skipped":
      return null;
    default:
      return null;
  }
}

function errorText(error: ApiError): string {
  return [sentence(error.message), error.hint && sentence(error.hint)].filter(Boolean).join(" ");
}

function triedText(tried: Tried[]): string | null {
  if (tried.length === 0) return null;
  return tried.map((entry) => skipText(entry.reason)).filter(Boolean).join("; ");
}

/** Downloads a film or episode into the engine's configured downloads folder, keeping it there. */
export function DownloadButton({ video, source, look = "page", label = "Download" }: Props) {
  const [state, setState] = useState<State>({ kind: "idle" });
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  const run = () => {
    if (state.kind === "working" || state.kind === "done") return;
    const controller = new AbortController();
    abort.current = controller;
    setState({ kind: "working", step: "Finding sources" });
    void (async () => {
      try {
        for await (const message of downloadTitle(source ? { video, source } : { video }, controller.signal)) {
          if (message.type === "downloaded") {
            setState({ kind: "done", job: message.job, title: message.title });
            return;
          }
          if (message.type === "failed") {
            setState({ kind: "failed", error: message.error, tried: message.tried });
            return;
          }
          const step = stepText(message);
          if (step) setState({ kind: "working", step });
        }
        if (!controller.signal.aborted) {
          setState({
            kind: "failed",
            error: { code: "internal", message: "The engine stopped before the download started." },
            tried: [],
          });
        }
      } catch (thrown) {
        if (!controller.signal.aborted) setState({ kind: "failed", error: asApiError(thrown), tried: [] });
      }
    })();
  };

  const busy = state.kind === "working";
  const done = state.kind === "done";
  const failed = state.kind === "failed";
  const status = busy
    ? state.step
    : done
      ? `Added to Downloads in ${state.job.dir}.`
      : failed
        ? errorText(state.error)
        : "";

  if (look !== "page") {
    const Icon = done ? CheckIcon : failed ? ExclamationTriangleIcon : ArrowDownTrayIcon;
    return (
      <>
        <button
          type="button"
          aria-label={done ? `${label}: added to Downloads` : failed ? `${label}: try again` : label}
          title={busy ? status : done ? status : failed ? `${status} Click to try again.` : `${label} to this computer`}
          disabled={busy || done}
          onClick={run}
          className="flex size-10 shrink-0 items-center justify-center rounded-full text-pencil hover:bg-white/10 hover:text-ink disabled:opacity-60 pointer-coarse:size-11"
        >
          {busy ? (
            <Spinner className="size-4" />
          ) : (
            <Icon
              aria-hidden="true"
              className={`size-5 ${done ? "fill-action" : failed ? "fill-error" : "fill-current"}`}
            />
          )}
        </button>
        <span role="status" aria-live="polite" className="sr-only">
          {status}
        </span>
      </>
    );
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <Button size="large" disabled={busy || done} onClick={run} title="Download to this computer's downloads folder and keep it.">
        {busy ? (
          <Spinner className="size-4" />
        ) : (
          <ArrowDownTrayIcon aria-hidden="true" className={`size-4 ${done ? "fill-action" : "fill-soft"}`} />
        )}
        {done ? "Downloaded" : busy ? "Downloading…" : label}
      </Button>
      <div role="status" aria-live="polite" className="max-w-[52ch] text-sm text-pretty">
        {busy && <p className="text-pencil">{status}</p>}
        {done && (
          <p className="text-soft">
            {sentence(state.title)} is in Downloads, in <span className="break-all text-pencil">{state.job.dir}</span>.{" "}
            <Link href="/downloads" className="relative hit-area rounded-sm text-action hover:text-ink">
              View downloads
            </Link>
          </p>
        )}
        {failed && (
          <p className="text-error">
            {status}
            {triedText(state.tried) && <span className="text-pencil"> {triedText(state.tried)}</span>}
          </p>
        )}
      </div>
    </div>
  );
}
