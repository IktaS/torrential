import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { type ApiError, asApiError, saveSettings, type SettingsValues, type SettingsView, settings } from "../api";
import { sentence } from "../lib/format";
import { Button } from "../ui/Button";
import { Header } from "../ui/Header";
import { Spinner } from "../ui/Spinner";

const FIELD_NAMES: Record<string, string> = {
  plays_max: "play cache limit",
  subtitles_online: "online subtitles",
  catalog_online: "online title lookup",
  ffmpeg_fetch: "automatic ffmpeg download",
};

const INPUT =
  "w-full rounded-lg bg-raised px-3 py-2 text-base text-ink placeholder:text-pencil inset-ring inset-ring-white/10 hover:bg-white/10 focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-action sm:py-1.5 sm:text-sm pointer-coarse:min-h-11";

const SELECT = `${INPUT} appearance-none pr-8 [color-scheme:dark]`;

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4 border-t border-white/8 pt-6 first:border-t-0 first:pt-0">
      <h2 className="text-base font-medium text-ink">{title}</h2>
      {children}
    </section>
  );
}

function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-col gap-1.5 text-sm font-medium text-soft">
        <span>{label}</span>
        {children}
      </div>
      {hint && <p className="max-w-[64ch] text-sm text-pretty text-pencil">{hint}</p>}
    </div>
  );
}

function Toggle({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex items-start gap-3">
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} className="mt-1 size-4 accent-action" />
      <span className="flex flex-col gap-0.5">
        <span className="text-sm font-medium text-ink">{label}</span>
        <span className="max-w-[64ch] text-sm text-pretty text-pencil">{hint}</span>
      </span>
    </label>
  );
}

function errorLine(error: ApiError): string {
  return [sentence(error.message), error.hint && sentence(error.hint)].filter(Boolean).join(" ");
}

export function SettingsPage() {
  const [view, setView] = useState<SettingsView | null>(null);
  const [draft, setDraft] = useState<SettingsValues | null>(null);
  const [loadError, setLoadError] = useState<ApiError | null>(null);
  const [saveError, setSaveError] = useState<ApiError | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    document.title = "Settings · torrential";
    const abort = new AbortController();
    settings(abort.signal).then(
      (loaded) => {
        setView(loaded);
        setDraft(loaded.settings);
      },
      (thrown: unknown) => {
        if (!abort.signal.aborted) setLoadError(asApiError(thrown));
      },
    );
    return () => abort.abort();
  }, []);

  const set = <K extends keyof SettingsValues>(key: K, value: SettingsValues[K]) => {
    if (draft) setDraft({ ...draft, [key]: value });
    setNotice(null);
  };

  const dirty = view !== null && draft !== null && JSON.stringify(view.settings) !== JSON.stringify(draft);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    setSaving(true);
    setSaveError(null);
    setNotice(null);
    saveSettings(draft)
      .then((next) => {
        setView(next);
        setDraft(next.settings);
        const waiting = next.restart_required.map((field) => FIELD_NAMES[field] ?? field);
        setNotice(
          waiting.length > 0
            ? `Saved. Restart torrential to apply the ${waiting.join(", ")}.`
            : "Saved. Your changes are active.",
        );
      })
      .catch((thrown) => setSaveError(asApiError(thrown)))
      .finally(() => setSaving(false));
  };

  return (
    <div className="mx-auto flex min-h-dvh max-w-4xl flex-col px-page pb-16">
      <Header current="settings" />
      <main className="flex max-w-2xl flex-col gap-6 pt-[min(8vh,--spacing(16))]">
        <div className="flex flex-col gap-1">
          <h1 className="text-lg font-medium text-ink">Settings</h1>
          <p className="max-w-[64ch] text-base text-pretty text-pencil sm:text-sm">
            These settings belong to torrential on this computer. Network and server options stay in the config file.
          </p>
        </div>

        {loadError && (
          <p role="alert" className="max-w-[64ch] text-base text-pretty text-error sm:text-sm">
            {loadError.code === "local_only"
              ? "Settings are only available on the computer running torrential."
              : errorLine(loadError)}
          </p>
        )}

        {!view && !loadError && (
          <div className="flex justify-center py-12">
            <Spinner className="size-5 text-soft" />
          </div>
        )}

        {view && draft && (
          <form onSubmit={submit} className="flex flex-col gap-6">
            <Section title="Downloads">
              <Field
                label="Downloads folder"
                hint={
                  <>
                    Films and episodes you download are kept here on this computer. Leave empty for the default.{" "}
                    {draft.downloads_dir === null && (
                      <span className="break-all text-soft">Default: {view.default_downloads_dir}</span>
                    )}
                  </>
                }
              >
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    aria-label="Downloads folder"
                    value={draft.downloads_dir ?? ""}
                    placeholder={view.default_downloads_dir}
                    spellCheck={false}
                    autoCapitalize="off"
                    className={`${INPUT} min-w-0 flex-1 font-mono`}
                    onChange={(event) => set("downloads_dir", event.target.value.trim() === "" ? null : event.target.value)}
                  />
                  {draft.downloads_dir !== null && (
                    <Button variant="quiet" onClick={() => set("downloads_dir", null)}>
                      Use default
                    </Button>
                  )}
                </div>
              </Field>
              <Field
                label="Maximum download size"
                hint="Downloads larger than this are refused. Use a form like 4GiB, or none for no limit."
              >
                <input
                  type="text"
                  aria-label="Maximum download size"
                  value={draft.max_download_size}
                  spellCheck={false}
                  className={`${INPUT} max-w-56 font-mono`}
                  onChange={(event) => set("max_download_size", event.target.value)}
                />
              </Field>
              <Field
                label="Play cache limit"
                hint="What plays you have not downloaded may take up. The plays watched longest ago are removed first when it fills. Use a form like 20GiB, or none."
              >
                <input
                  type="text"
                  aria-label="Play cache limit"
                  value={draft.plays_max}
                  spellCheck={false}
                  className={`${INPUT} max-w-56 font-mono`}
                  onChange={(event) => set("plays_max", event.target.value)}
                />
              </Field>
            </Section>

            <Section title="Playback">
              <Field label="Screen" hint="Ranks releases for the screen you watch on. Automatic uses what torrential finds on this computer.">
                <select
                  aria-label="Screen"
                  value={draft.screen ?? ""}
                  className={SELECT}
                  onChange={(event) => set("screen", (event.target.value || null) as SettingsValues["screen"])}
                >
                  <option value="">Automatic</option>
                  <option value="phone">Phone</option>
                  <option value="laptop">Laptop</option>
                  <option value="tv">TV</option>
                  <option value="tv4k">TV 4K</option>
                </select>
              </Field>
              <Field label="Codec" hint="Limits which releases the player tries. Automatic adapts to the device.">
                <select
                  aria-label="Codec"
                  value={draft.playback ?? ""}
                  className={SELECT}
                  onChange={(event) => set("playback", (event.target.value || null) as SettingsValues["playback"])}
                >
                  <option value="">Automatic</option>
                  <option value="hevc-hdr">HEVC with HDR</option>
                  <option value="hevc">HEVC</option>
                  <option value="h264">H.264</option>
                </select>
              </Field>
              <Toggle
                label="Look for subtitles online"
                hint="When the file has no subtitles in your language, the web player can ask online subtitle sources."
                checked={draft.subtitles_online}
                onChange={(checked) => set("subtitles_online", checked)}
              />
            </Section>

            <Section title="Lookup and automation">
              <Toggle
                label="Look up films and shows online"
                hint="Uses Cinemeta and IMDb for titles, episodes, pictures and ratings. Turning this off keeps the web app to downloads you already have."
                checked={draft.catalog_online}
                onChange={(checked) => set("catalog_online", checked)}
              />
              <Toggle
                label="Fetch ffmpeg automatically"
                hint="When a file needs converting for the browser and ffmpeg is not installed, torrential fetches a copy of its own."
                checked={draft.ffmpeg_fetch}
                onChange={(checked) => set("ffmpeg_fetch", checked)}
              />
              <Field label="Updates" hint="Install new versions when nothing is playing, only show a notice, or never check.">
                <select
                  aria-label="Updates"
                  value={draft.updates}
                  className={SELECT}
                  onChange={(event) => set("updates", event.target.value as SettingsValues["updates"])}
                >
                  <option value="auto">Install automatically</option>
                  <option value="notify">Notify me</option>
                  <option value="off">Off</option>
                </select>
              </Field>
            </Section>

            {saveError && (
              <p role="alert" className="max-w-[64ch] text-sm text-pretty text-error">
                {errorLine(saveError)}
              </p>
            )}
            {notice && (
              <p role="status" className="max-w-[64ch] text-sm text-pretty text-action">
                {notice}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" variant="primary" size="large" disabled={!dirty || saving}>
                {saving ? "Saving…" : "Save changes"}
              </Button>
              {dirty && (
                <Button
                  size="large"
                  disabled={saving}
                  onClick={() => {
                    setDraft(view.settings);
                    setSaveError(null);
                    setNotice(null);
                  }}
                >
                  Discard changes
                </Button>
              )}
            </div>
            <p className="break-all text-sm text-pencil">
              Config file: <span className="font-mono">{view.config_file}</span>
            </p>
          </form>
        )}
      </main>
    </div>
  );
}
