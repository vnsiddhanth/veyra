/**
 * Automatic subtitles, made on the device: Whisper listens to the file's speech and writes timed
 * subtitles you can correct, then save as SRT/VTT or add to the video as a switchable track. The model
 * is downloaded once, only after the person agrees, and the audio never leaves the browser.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Progress } from '@/components/ui/primitives';
import { IconDownload } from '@/components/ui/icons';
import { mediaEngine, MediaError, type ConvertResult } from '@/media-engine';
import { toSrt, toVtt, type SubtitleCue } from '@/media-engine/subtitles/parse';
import { countExport } from '@/telemetry/count';
import { engineCached, modelCached, speechAudio, transcribe } from '@/transcribe/transcribe';
import { ENGINE_BYTES, LANGUAGES, MODELS, wordsToCues, type Word } from '@/transcribe/words';
import { formatBytes, formatDuration } from '@/utils/format';
import type { ToolDef } from '../registry';
import { ChoiceGroup, Panel, SelectField } from '../shared/controls';
import { AUDIO_ACCEPT, baseName, ConvertResultCard, ErrorBox, JobArea, SourceGate, SourceHeader, useObjectUrl } from '../shared/ToolParts';
import { useMediaJob } from '../shared/useMediaJob';
import { useSource } from '../shared/useSource';

const ISO3: Record<string, string> = { en: 'eng', hi: 'hin', te: 'tel', ta: 'tam', kn: 'kan', ml: 'mal', bn: 'ben', mr: 'mar', gu: 'guj', pa: 'pan', ur: 'urd', es: 'spa', fr: 'fra', de: 'deu', pt: 'por', it: 'ita', ar: 'ara', ja: 'jpn', ko: 'kor', zh: 'zho', ru: 'rus' };

type Phase =
  | { kind: 'idle' }
  | { kind: 'audio'; progress: number }
  | { kind: 'download'; loaded: number; total: number }
  | { kind: 'listening'; done: number; words: Word[]; startedAt: number }
  | { kind: 'done'; words: Word[]; seconds: number }
  | { kind: 'error'; error: MediaError };

export function AutoSubtitlesTool({ tool }: { tool: ToolDef }) {
  void tool;
  const { source, open, clear } = useSource('audio');
  const [model, setModel] = useState('base');
  const [language, setLanguage] = useState('auto');
  const [task, setTask] = useState<'transcribe' | 'translate'>('transcribe');
  const [cached, setCached] = useState<Record<string, boolean>>({});
  const [engineReady, setEngineReady] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [cues, setCues] = useState<SubtitleCue[]>([]);
  const cancelRef = useRef<() => void>(() => undefined);
  const mux = useMediaJob<ConvertResult>((r) => void mediaEngine.releaseOutput(r));

  useEffect(() => {
    let live = true;
    void Promise.all(MODELS.map(async (m) => [m.id, await modelCached(m.repo)] as const)).then((pairs) => live && setCached(Object.fromEntries(pairs)));
    void engineCached().then((ok) => live && setEngineReady(ok));
    return () => {
      live = false;
    };
  }, [phase.kind]);
  useEffect(() => () => cancelRef.current(), []);

  const chosen = MODELS.find((m) => m.id === model)!;
  const needsDownload = cached[model] === false;

  const start = async () => {
    if (source.status !== 'ready') return;
    const t0 = performance.now();
    let cancelled = false;
    cancelRef.current = () => {
      cancelled = true;
    };
    try {
      setPhase({ kind: 'audio', progress: 0 });
      const samples = await speechAudio(source.file, (p) => setPhase({ kind: 'audio', progress: p }));
      if (cancelled) throw new MediaError('cancelled', 'Cancelled.');
      const run = transcribe(samples, {
        repo: chosen.repo,
        language: language === 'auto' ? null : language,
        task,
        onDownload: (loaded, total) => setPhase({ kind: 'download', loaded, total }),
        onReady: () => setPhase({ kind: 'listening', done: 0, words: [], startedAt: performance.now() }),
        onProgress: (done, words) => setPhase((p) => ({ kind: 'listening', done, words, startedAt: p.kind === 'listening' ? p.startedAt : performance.now() })),
      });
      cancelRef.current = run.cancel;
      const words = await run.result;
      setCues(wordsToCues(words));
      setPhase({ kind: 'done', words, seconds: (performance.now() - t0) / 1000 });
      countExport('ok');
    } catch (e) {
      const err = MediaError.from(e);
      if (err.code === 'cancelled') setPhase({ kind: 'idle' });
      else {
        setPhase({ kind: 'error', error: err });
        countExport('failed', err.code);
      }
    }
  };

  if (source.status !== 'ready') return <SourceGate source={source} open={open} clear={clear} accept={AUDIO_ACCEPT} label="Drop a video or audio file with speech" />;
  const info = source.info;
  const busy = phase.kind === 'audio' || phase.kind === 'download' || phase.kind === 'listening';
  const hasVideo = info.video.length > 0;

  return (
    <div className="space-y-4">
      <SourceHeader file={source.file} info={info} onChange={() => (cancelRef.current(), setPhase({ kind: 'idle' }), setCues([]), mux.reset(), clear())} disabled={busy} />
      {phase.kind !== 'done' && (
        <>
          <Panel>
            <SelectField label="Spoken language" value={language} onChange={setLanguage} options={LANGUAGES} hint="Choosing it helps with short clips and mixed languages." />
            <SelectField
              label="Subtitles in"
              value={task}
              onChange={setTask}
              options={[
                ['transcribe', 'The language that is spoken'],
                ['translate', 'English (translate)'],
              ]}
            />
            <ChoiceGroup
              name="speech-model"
              label="Model"
              value={model}
              onChange={setModel}
              options={MODELS.map((m) => [m.id, `${m.label}${cached[m.id] ? ' · downloaded' : ` · ${formatBytes(m.bytes)}`}`, m.hint] as const)}
            />
          </Panel>
          {needsDownload && !busy && (
            <div role="note" className="space-y-1 rounded-md border border-line bg-surface-2 p-3 text-sm">
              <p className="font-medium text-fg">One-time download</p>
              <p className="text-muted">
                To recognise speech, this browser downloads the {chosen.label} speech model ({formatBytes(chosen.bytes)} from huggingface.co)
                {engineReady ? '' : ` and the speech engine (${formatBytes(ENGINE_BYTES)} from cdn.jsdelivr.net)`}. They are kept in this browser, so next time it starts
                straight away and works offline. <strong className="text-fg">Your audio is never sent anywhere.</strong>
              </p>
            </div>
          )}
          {phase.kind === 'error' && <ErrorBox error={phase.error} fileName={source.file.name} />}
          {busy ? (
            <RunProgress phase={phase} duration={info.duration} onCancel={() => cancelRef.current()} />
          ) : (
            <div className="flex items-center gap-3">
              <Button variant="primary" size="lg" onClick={() => void start()} data-run="">
                {needsDownload ? `Download and make subtitles` : 'Make subtitles'}
              </Button>
              <span className="text-xs text-muted">Runs on this device. A minute of speech takes about {model === 'tiny' ? '10–30 s' : model === 'base' ? '20–60 s' : '1–3 min'} on a typical laptop.</span>
            </div>
          )}
        </>
      )}

      {phase.kind === 'done' && (
        <>
          <p className="text-sm text-muted" aria-live="polite">
            {cues.length ? `${cues.length} subtitles from ${phase.words.length} words in ${formatDuration(phase.seconds, 0)}.` : 'No speech was found in this file.'} Check them below; click a line to correct it.
          </p>
          <CueList cues={cues} onChange={setCues} />
          {cues.length > 0 && (
            <div className="flex flex-wrap items-center gap-3">
              <SubtitleDownload cues={cues} name={baseName(source.file.name)} kind="srt" />
              <SubtitleDownload cues={cues} name={baseName(source.file.name)} kind="vtt" />
              <Button
                onClick={() => {
                  setPhase({ kind: 'idle' });
                  setCues([]);
                  mux.reset();
                }}
              >
                Start again
              </Button>
            </div>
          )}
          {cues.length > 0 && hasVideo && (
            <JobArea
              state={mux.state}
              onCancel={mux.cancel}
              label="Adding the subtitle track"
              action="Add to the video as a subtitle track"
              onRun={() =>
                mux.run(() =>
                  mediaEngine.softSubtitles(source.file, {
                    vtt: toVtt(cues),
                    container: info.mimeType.includes('webm') ? 'webm' : info.mimeType.includes('matroska') ? 'mkv' : 'mp4',
                    languageCode: task === 'translate' ? 'eng' : (ISO3[language] ?? 'und'),
                    label: task === 'translate' ? 'English' : (LANGUAGES.find(([c]) => c === language)?.[1] ?? 'Subtitles'),
                    fileName: `${baseName(source.file.name)}-subtitled`,
                  }),
                )
              }
              done={(r) => <ConvertResultCard result={r} onReset={mux.reset} resetLabel="Done" />}
            />
          )}
        </>
      )}
    </div>
  );
}

function RunProgress({ phase, duration, onCancel }: { phase: Phase; duration: number; onCancel(): void }) {
  const [label, value, detail] =
    phase.kind === 'audio'
      ? ['Reading the sound', phase.progress, '']
      : phase.kind === 'download'
        ? ['Downloading the speech model', phase.total ? phase.loaded / phase.total : null, phase.total ? `${formatBytes(phase.loaded)} of ${formatBytes(phase.total)}` : '']
        : phase.kind === 'listening'
          ? ['Listening', phase.done, `${formatDuration(phase.done * duration, 0)} of ${formatDuration(duration, 0)}`]
          : ['', 0, ''];
  const words = phase.kind === 'listening' ? phase.words : [];
  return (
    <div className="space-y-2 rounded-md border border-line bg-surface p-3" aria-live="polite">
      <div className="flex items-center gap-3 text-sm">
        <span className="font-medium">{label}</span>
        <span className="text-xs text-muted">{detail}</span>
        <Button size="sm" className="ml-auto" onClick={onCancel}>
          Cancel
        </Button>
      </div>
      <Progress value={value} label={label} />
      {words.length > 0 && <p className="line-clamp-2 text-sm text-muted">…{words.slice(-24).map((w) => w.text).join(' ')}</p>}
    </div>
  );
}

const clock = (s: number) => {
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(1).padStart(4, '0')}`;
};

function CueList({ cues, onChange }: { cues: SubtitleCue[]; onChange(c: SubtitleCue[]): void }) {
  if (!cues.length) return null;
  return (
    <ol className="max-h-[420px] divide-y divide-line overflow-auto rounded-lg border border-line bg-surface" aria-label="Subtitles">
      {cues.map((c, i) => (
        <li key={`${c.start}-${i}`} className="grid gap-2 px-3 py-2 sm:grid-cols-[7.5rem_1fr]">
          <span className="font-mono text-xs text-faint tabular">
            {clock(c.start)} → {clock(c.end)}
          </span>
          <textarea
            aria-label={`Subtitle ${i + 1}`}
            value={c.text}
            rows={Math.min(3, c.text.split('\n').length)}
            onChange={(e) => onChange(cues.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))}
            className="w-full resize-y rounded border border-transparent bg-transparent px-1 text-sm hover:border-line focus:border-accent focus:outline-none"
          />
        </li>
      ))}
    </ol>
  );
}

function SubtitleDownload({ cues, name, kind }: { cues: SubtitleCue[]; name: string; kind: 'srt' | 'vtt' }) {
  const file = useMemo(() => new File([kind === 'srt' ? toSrt(cues) : toVtt(cues)], `${name}.${kind}`, { type: kind === 'srt' ? 'application/x-subrip' : 'text/vtt' }), [cues, name, kind]);
  const url = useObjectUrl(file);
  return (
    <a href={url ?? undefined} download={file.name} className="inline-flex h-9 items-center gap-2 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg hover:brightness-110">
      <IconDownload /> Download .{kind}
    </a>
  );
}
