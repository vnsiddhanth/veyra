/**
 * Transcript in the clip inspector: recognise the clip's speech on the device, then edit by text —
 * click a word to jump there, select words and delete them to cut that moment from the video, or
 * remove long pauses. Each cut is one undo step. The transcript is saved with the project.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { SectionTitle } from '@/components/ui/primitives';
import { MediaError } from '@/media-engine';
import type { Asset, Clip } from '@/project/schema/types';
import { useLibraryStore } from '@/state/library-store';
import { clipWords, cutSourceRanges, pauseRanges, rangesForSelection } from '@/timeline/model/text-edit';
import { engineCached, modelCached, speechAudio, transcribe } from '@/transcribe/transcribe';
import { ENGINE_BYTES, LANGUAGES, MODELS } from '@/transcribe/words';
import { formatBytes } from '@/utils/format';
import { cn } from '@/utils/id';
import { useEditorUi } from '../editor-ui-store';
import { useThrottledPlayhead } from '../use-playhead';
import { tryEdit } from '../timeline/commands';

const small = 'h-7 rounded-sm border border-line bg-surface-2 px-1.5 text-xs';

export function TranscriptSection({ clip, asset }: { clip: Clip; asset: Asset }) {
  return (
    <>
      <SectionTitle>Transcript</SectionTitle>
      <div className="space-y-2 px-3 pb-3 text-xs">{asset.transcript ? <WordEditor clip={clip} asset={asset} /> : <Transcribe asset={asset} />}</div>
    </>
  );
}

function Transcribe({ asset }: { asset: Asset }) {
  const file = useLibraryStore((s) => s.files[asset.id]);
  const [language, setLanguage] = useState('auto');
  const [model, setModel] = useState('base');
  const [state, setState] = useState<{ label: string; value: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [needs, setNeeds] = useState<{ model: boolean; engine: boolean } | null>(null);
  const cancel = useRef<() => void>(() => undefined);
  const chosen = MODELS.find((m) => m.id === model)!;
  useEffect(() => {
    let live = true;
    void Promise.all([modelCached(chosen.repo), engineCached()]).then(([m, e]) => live && setNeeds({ model: !m, engine: !e }));
    return () => {
      live = false;
    };
  }, [chosen.repo]);
  useEffect(() => () => cancel.current(), []);

  const run = async () => {
    if (!file) return;
    setError(null);
    let stopped = false;
    cancel.current = () => {
      stopped = true;
    };
    try {
      setState({ label: 'Reading the sound', value: 0 });
      const samples = await speechAudio(file, (p) => setState({ label: 'Reading the sound', value: p }));
      if (stopped) throw new MediaError('cancelled', 'Cancelled.');
      const job = transcribe(samples, {
        repo: chosen.repo,
        language: language === 'auto' ? null : language,
        task: 'transcribe',
        onDownload: (l, t) => setState({ label: `Downloading the speech model (${formatBytes(l)} of ${formatBytes(t)})`, value: t ? l / t : 0 }),
        onReady: () => setState({ label: 'Listening', value: 0 }),
        onProgress: (d) => setState({ label: 'Listening', value: d }),
      });
      cancel.current = job.cancel;
      const words = await job.result;
      tryEdit((p) => ({ ...p, assets: p.assets.map((a) => (a.id === asset.id ? { ...a, transcript: { model, language: language === 'auto' ? null : language, words, createdAt: Date.now() } } : a)) }));
      useEditorUi.getState().notify(words.length ? `Transcribed ${words.length} words.` : 'No speech was found in this clip.');
    } catch (e) {
      const err = MediaError.from(e);
      if (err.code !== 'cancelled') setError(err.message);
    } finally {
      setState(null);
    }
  };

  if (!file) return <p className="text-muted">Reconnect this clip’s file to transcribe it.</p>;
  if (state)
    return (
      <div className="space-y-1.5" aria-live="polite">
        <div className="flex items-center gap-2">
          <span className="flex-1 truncate">{state.label}</span>
          <button type="button" className="text-faint hover:text-fg" onClick={() => cancel.current()}>
            Cancel
          </button>
        </div>
        <div className="h-1 overflow-hidden rounded bg-surface-3">
          <div className="h-full bg-accent" style={{ width: `${Math.round(state.value * 100)}%` }} />
        </div>
      </div>
    );
  return (
    <div className="space-y-2">
      <p className="text-muted">Turn the speech into text, then cut the video by deleting words.</p>
      <div className="grid grid-cols-2 gap-1.5">
        <select className={small} value={language} onChange={(e) => setLanguage(e.target.value)} aria-label="Spoken language">
          {LANGUAGES.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
        <select className={small} value={model} onChange={(e) => setModel(e.target.value)} aria-label="Speech model">
          {MODELS.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label} ({formatBytes(m.bytes)})
            </option>
          ))}
        </select>
      </div>
      {needs && (needs.model || needs.engine) && (
        <p role="note" className="rounded-sm border border-line bg-surface-2 p-2 text-muted">
          Downloads once: the {chosen.label} model ({formatBytes(chosen.bytes)}, huggingface.co){needs.engine ? ` and the speech engine (${formatBytes(ENGINE_BYTES)}, cdn.jsdelivr.net)` : ''}. Your audio never leaves this device.
        </p>
      )}
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      <button type="button" className="h-7 rounded-sm bg-accent px-3 font-medium text-accent-fg hover:brightness-110" onClick={() => void run()}>
        {needs?.model || needs?.engine ? 'Download and transcribe' : 'Transcribe'}
      </button>
    </div>
  );
}

function WordEditor({ clip, asset }: { clip: Clip; asset: Asset }) {
  const words = asset.transcript!.words;
  const visible = useMemo(() => clipWords(clip, words), [clip, words]);
  const playhead = useThrottledPlayhead();
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const anchor = useRef<number | null>(null);
  const [pauseSec, setPauseSec] = useState(1);
  useEffect(() => setSelected(new Set()), [clip.id, clip.start, clip.duration, clip.sourceIn]);

  const current = useMemo(() => {
    let hit = -1;
    for (const v of visible) if (v.at <= playhead) hit = v.index;
    return hit;
  }, [visible, playhead]);

  const pick = (index: number, extend: boolean, toggle: boolean) => {
    if (extend && anchor.current != null) {
      const [a, b] = [Math.min(anchor.current, index), Math.max(anchor.current, index)];
      setSelected(new Set(visible.filter((v) => v.index >= a && v.index <= b).map((v) => v.index)));
      return;
    }
    anchor.current = index;
    if (toggle)
      setSelected((s) => {
        const n = new Set(s);
        if (n.has(index)) n.delete(index);
        else n.add(index);
        return n;
      });
    else setSelected(new Set([index]));
  };

  const cut = (ranges: [number, number][], what: string) => {
    let removed = 0;
    if (
      tryEdit((p) => {
        const [q, sec] = cutSourceRanges(p, clip.id, ranges);
        removed = sec;
        return q;
      })
    ) {
      setSelected(new Set());
      useEditorUi.getState().notify(removed > 0 ? `${what}: ${removed.toFixed(1)} s removed. Undo with Ctrl+Z.` : 'Nothing to remove in this clip.');
    }
  };

  const pauses = pauseRanges(
    visible.map((v) => v.word),
    pauseSec,
  );

  if (!visible.length) return <p className="text-muted">No words in this part of the clip.</p>;
  return (
    <div className="space-y-2">
      <div
        className="max-h-64 overflow-auto rounded-sm border border-line bg-surface-2 p-2 leading-6"
        role="listbox"
        aria-label="Transcript words"
        aria-multiselectable="true"
        onKeyDown={(e) => {
          if ((e.key === 'Delete' || e.key === 'Backspace') && selected.size) {
            e.preventDefault();
            e.stopPropagation();
            cut(rangesForSelection(words, selected), 'Cut');
          }
        }}
      >
        {visible.map((v) => (
          <span
            key={v.index}
            role="option"
            aria-selected={selected.has(v.index)}
            tabIndex={0}
            className={cn(
              'cursor-pointer rounded-sm px-0.5',
              selected.has(v.index) ? 'bg-accent text-accent-fg' : v.index === current ? 'bg-accent-soft text-fg' : 'hover:bg-surface-3',
            )}
            onClick={(e) => {
              pick(v.index, e.shiftKey, e.ctrlKey || e.metaKey);
              useEditorUi.getState().setPlayhead(v.at);
            }}
          >
            {v.word.text}{' '}
          </span>
        ))}
      </div>
      <p className="text-faint">Click a word to jump there. Shift-click to select a stretch, Ctrl-click to add words, then press Delete.</p>
      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" className="h-7 rounded-sm bg-accent px-2.5 font-medium text-accent-fg disabled:opacity-40" disabled={!selected.size} onClick={() => cut(rangesForSelection(words, selected), 'Cut')}>
          Cut {selected.size || ''} selected word{selected.size === 1 ? '' : 's'}
        </button>
        <button type="button" className={cn(small, 'disabled:opacity-40')} disabled={!pauses.length} onClick={() => cut(pauses, 'Pauses removed')}>
          Remove {pauses.length} pause{pauses.length === 1 ? '' : 's'} over
        </button>
        <select className={small} value={pauseSec} onChange={(e) => setPauseSec(Number(e.target.value))} aria-label="Shortest pause to remove">
          {[0.5, 0.75, 1, 1.5, 2].map((s) => (
            <option key={s} value={s}>
              {s} s
            </option>
          ))}
        </select>
      </div>
      <button
        type="button"
        className="text-faint hover:text-fg"
        onClick={() => tryEdit((p) => ({ ...p, assets: p.assets.map((a) => (a.id === asset.id ? { ...a, transcript: null } : a)) }))}
      >
        Remove transcript
      </button>
    </div>
  );
}

