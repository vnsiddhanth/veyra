/**
 * Batch processing: drop many videos or images, choose one set of settings, and each file is processed
 * in turn with the same validated pipeline as the single-file tools. Files run one at a time so memory
 * stays bounded; one failure never stops the rest.
 */
import { useEffect, useRef, useState } from 'react';
import { FileDrop } from '@/components/ui/FileDrop';
import { IconDownload, IconUpload } from '@/components/ui/icons';
import { Button, Progress } from '@/components/ui/primitives';
import { mediaEngine, MediaError, type ConvertOptions, type ConvertResult, type Job, type OutputContainer, type QualityLevel } from '@/media-engine';
import { ZipWriter } from '@/media-engine/encode/zip';
import type { ImportEntry } from '@/state/media-actions';
import type { ToolDef } from '@/tools/registry';
import { formatBytes } from '@/utils/format';
import { cn } from '@/utils/id';
import { CheckField, Panel, RangeField, SelectField } from '../shared/controls';
import { baseName, IMAGE_ACCEPT, useObjectUrl, VIDEO_ACCEPT } from '../shared/ToolParts';
import { DEFAULT_SETTINGS, fitInside, FORMAT_LABEL, outputName, type ImageFormat } from '../image/image-ops';
import { decodeImage, encodeImage, renderImage, validateImage } from '../image/image-render';
import { countExport } from '@/telemetry/count';
import { addToQueue, batchProgress, MAX_BATCH_FILES, summarize, uniqueNames, zipProblem, type BatchItem } from './batch-plan';

type Kind = 'video' | 'image';
type Output = { file: File; release?: () => void };

const QUALITY: readonly (readonly [QualityLevel, string])[] = [
  ['very-low', 'Strongest (smallest files)'],
  ['low', 'Strong'],
  ['medium', 'Balanced'],
  ['high', 'Light (best quality)'],
];
const MAX_P: readonly (readonly [string, string])[] = [
  ['0', 'Keep original'],
  ['1080', '1080p'],
  ['720', '720p'],
  ['480', '480p'],
];
const LARGEST_SIDE: readonly (readonly [string, string])[] = [
  ['0', 'Keep original size'],
  ['3840', '3840 px'],
  ['2560', '2560 px'],
  ['1920', '1920 px'],
  ['1280', '1280 px'],
  ['1080', '1080 px'],
];

let seq = 0;
const newId = () => `b${++seq}`;
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

export function BatchTool({ tool }: { tool: ToolDef }) {
  const kind: Kind = tool.mode === 'image' ? 'image' : 'video';
  const [items, setItems] = useState<BatchItem<Output>[]>([]);
  const [rejected, setRejected] = useState(0);
  const [running, setRunning] = useState(false);
  const stop = useRef(false);
  const current = useRef<Job<ConvertResult> | null>(null);

  // Video settings.
  const [action, setAction] = useState<'compress' | 'convert'>('compress');
  const [quality, setQuality] = useState<QualityLevel>('low');
  const [maxP, setMaxP] = useState('0');
  const [container, setContainer] = useState<OutputContainer>('mp4');
  const [keepAudio, setKeepAudio] = useState(true);
  // Image settings.
  const [format, setFormat] = useState<ImageFormat>('jpeg');
  const [imgQuality, setImgQuality] = useState(0.8);
  const [side, setSide] = useState('0');

  // Outputs on disk (OPFS) are released when the page closes or the batch is cleared.
  const itemsRef = useRef(items);
  itemsRef.current = items;
  useEffect(() => () => itemsRef.current.forEach((it) => it.result?.release?.()), []);

  const patch = (id: string, p: Partial<BatchItem<Output>>) => setItems((xs) => xs.map((x) => (x.id === id ? { ...x, ...p } : x)));

  const add = (files: File[]) => {
    const fresh = files.map((file) => ({ id: newId(), file, status: 'waiting' as const, progress: 0 }));
    setItems((xs) => {
      const r = addToQueue(xs, fresh);
      setRejected(r.rejected);
      return r.queue;
    });
  };
  const remove = (id: string) =>
    setItems((xs) => {
      xs.find((x) => x.id === id)?.result?.release?.();
      return xs.filter((x) => x.id !== id);
    });
  const clearAll = () => {
    items.forEach((it) => it.result?.release?.());
    setItems([]);
    setRejected(0);
  };

  const processVideo = async (it: BatchItem<Output>): Promise<Output> => {
    const { info } = await mediaEngine.probe(it.file).result;
    if (!info.video.length) throw new MediaError('no-tracks', 'This file has no video track.');
    if (!info.video[0]!.decodable) throw new MediaError('unsupported-codec', `This browser can’t decode its ${info.video[0]!.codec ?? ''} video.`);
    const short = Math.min(info.width, info.height);
    const p = Number(maxP);
    const size = p && p < short ? (info.height > info.width ? { width: p, height: even((p * info.height) / info.width) } : { width: even((p * info.width) / info.height), height: p }) : {};
    const o: ConvertOptions = {
      container,
      fileName: `${baseName(it.file.name)}-${action === 'compress' ? 'compressed' : 'converted'}`,
      video: action === 'compress' ? { bitrate: quality, ...size } : { ...size },
      audio: !keepAudio ? { discard: true } : action === 'compress' ? { bitrate: quality === 'very-low' ? 64_000 : 128_000 } : {},
      copy: action === 'compress' ? 'never' : undefined,
    };
    const job = mediaEngine.convert(it.file, o);
    current.current = job;
    job.onProgress((pr) => patch(it.id, { progress: pr }));
    try {
      const r = await job.result;
      return { file: r.file, release: () => void mediaEngine.releaseOutput(r) };
    } finally {
      current.current = null;
    }
  };

  const processImage = async (it: BatchItem<Output>): Promise<Output> => {
    const bmp = await decodeImage(it.file);
    try {
      const n = Number(side);
      const resize = n && Math.max(bmp.width, bmp.height) > n ? fitInside(bmp.width, bmp.height, n, n) : null;
      const s = { ...DEFAULT_SETTINGS, format, quality: imgQuality, resize };
      const width = resize?.width ?? bmp.width;
      const height = resize?.height ?? bmp.height;
      patch(it.id, { progress: 0.4 });
      const blob = await encodeImage(renderImage(bmp, s), format, imgQuality);
      const checks = await validateImage(blob, format, width, height);
      const bad = checks.filter((c) => !c.ok);
      if (bad.length) throw new MediaError('validation-failed', 'The saved image didn’t pass our checks.', bad.map((c) => `${c.name}: ${c.detail}`).join('; '));
      return { file: new File([blob], outputName(it.file.name, 'converted', format), { type: blob.type }) };
    } finally {
      bmp.close();
    }
  };

  const start = async () => {
    stop.current = false;
    setRunning(true);
    // Re-run anything not done yet (including earlier failures), in list order.
    const todo = itemsRef.current.filter((x) => x.status !== 'done');
    for (const it of todo) {
      if (stop.current) break;
      if (!itemsRef.current.some((x) => x.id === it.id)) continue;
      patch(it.id, { status: 'working', progress: 0, error: undefined });
      try {
        const result = kind === 'video' ? await processVideo(it) : await processImage(it);
        patch(it.id, { status: 'done', progress: 1, result });
        countExport('ok');
      } catch (e) {
        const err = MediaError.from(e);
        patch(it.id, err.code === 'cancelled' ? { status: 'waiting', progress: 0 } : { status: 'failed', progress: 0, error: err.message });
        if (err.code !== 'cancelled') countExport('failed', err.code);
      }
    }
    setRunning(false);
  };

  const cancel = () => {
    stop.current = true;
    current.current?.cancel();
  };

  const sum = summarize(items);
  const done = items.filter((x) => x.status === 'done' && x.result);
  const names = uniqueNames(done.map((x) => x.result!.file.name));
  const settingsLocked = running;

  return (
    <div className="space-y-4">
      <FileDrop onFiles={(entries: ImportEntry[]) => add(entries.map((e) => e.file))} multiple accept={kind === 'video' ? VIDEO_ACCEPT : IMAGE_ACCEPT}>
        {({ dragging, open }) => (
          <div className={cn('flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed px-6 text-center transition-colors', items.length ? 'py-6' : 'py-14', dragging ? 'border-accent bg-accent-soft' : 'border-line-strong bg-surface')}>
            <IconUpload size={22} className="text-faint" />
            <div>
              <p className="text-sm font-medium">{dragging ? 'Drop to add' : items.length ? `Add more ${kind === 'video' ? 'videos' : 'images'}` : `Drop ${kind === 'video' ? 'videos' : 'images'} here`}</p>
              <p className="text-xs text-muted">Up to {MAX_BATCH_FILES} files. They stay on this device and are processed one after another.</p>
            </div>
            <Button variant={items.length ? 'secondary' : 'primary'} onClick={open} disabled={running}>
              Choose files
            </Button>
          </div>
        )}
      </FileDrop>
      {rejected > 0 && (
        <p role="note" className="rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-sm">
          {rejected} file{rejected === 1 ? '' : 's'} not added: one batch holds up to {MAX_BATCH_FILES}. Run this batch, then add the rest.
        </p>
      )}

      {items.length > 0 && (
        <>
          <Panel>
            {kind === 'video' ? (
              <>
                <SelectField label="What to do" value={action} onChange={setAction} options={[['compress', 'Compress (smaller files)'], ['convert', 'Convert format']]} />
                {action === 'compress' && <SelectField label="Compression" value={quality} onChange={setQuality} options={QUALITY} />}
                <SelectField label="Maximum resolution" value={maxP} onChange={setMaxP} options={MAX_P} hint="Videos already smaller are left at their size." />
                <SelectField label="Output format" value={container} onChange={setContainer} options={(['mp4', 'webm', 'mov', 'mkv'] as const).map((c) => [c, c.toUpperCase()] as const)} />
                <CheckField label="Keep audio" checked={keepAudio} onChange={setKeepAudio} />
              </>
            ) : (
              <>
                <SelectField<ImageFormat> label="Save as" value={format} onChange={setFormat} options={(['jpeg', 'png', 'webp'] as const).map((f) => [f, FORMAT_LABEL[f]] as const)} />
                {format !== 'png' && <RangeField label="Quality" min={0.1} max={1} step={0.05} value={imgQuality} format={(v) => `${Math.round(v * 100)}%`} onChange={setImgQuality} />}
                <SelectField label="Largest side" value={side} onChange={setSide} options={LARGEST_SIDE} hint="Smaller images are left at their size." />
              </>
            )}
          </Panel>
          {settingsLocked && <p className="text-xs text-muted">Settings apply to files not yet processed; change them after cancelling.</p>}

          <div className="flex flex-wrap items-center gap-3">
            {running ? (
              <Button onClick={cancel}>Stop after this file</Button>
            ) : (
              <Button variant="primary" size="lg" onClick={start} disabled={sum.waiting + sum.failed === 0} data-run="">
                {sum.done ? `Process the remaining ${sum.waiting + sum.failed}` : `${tool.action ?? 'Process'} ${items.length} file${items.length === 1 ? '' : 's'}`}
              </Button>
            )}
            {!running && (
              <Button onClick={clearAll} variant="ghost">
                Clear the list
              </Button>
            )}
            <span className="text-sm text-muted" aria-live="polite">
              {sum.done} done{sum.failed ? ` · ${sum.failed} failed` : ''}
              {sum.done > 0 && sum.inputBytes > 0 && ` · ${formatBytes(sum.inputBytes)} → ${formatBytes(sum.outputBytes)}`}
            </span>
          </div>
          {running && <Progress value={batchProgress(items)} label="Batch progress" />}

          <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-surface" aria-label="Files in this batch">
            {items.map((it) => (
              <BatchRow key={it.id} item={it} name={it.result ? names[done.indexOf(it)] ?? it.result.file.name : undefined} onRemove={running ? undefined : () => remove(it.id)} />
            ))}
          </ul>

          {done.length > 1 && !running && <ZipButton files={done.map((x) => x.result!.file)} names={names} zipName={kind === 'video' ? 'veyra-videos.zip' : 'veyra-images.zip'} />}
        </>
      )}
    </div>
  );
}

function BatchRow({ item, name, onRemove }: { item: BatchItem<Output>; name?: string; onRemove?: () => void }) {
  const url = useObjectUrl(item.result?.file ?? null);
  const label = { waiting: 'Waiting', working: `${Math.round(item.progress * 100)}%`, done: 'Done', failed: 'Failed', skipped: 'Skipped' }[item.status];
  return (
    <li className="flex flex-wrap items-center gap-3 px-3 py-2.5 text-sm">
      <span className={cn('w-14 shrink-0 font-mono text-xs', item.status === 'done' ? 'text-ok' : item.status === 'failed' ? 'text-danger' : 'text-muted')}>{label}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium" title={item.file.name}>
          {item.file.name}
        </span>
        <span className="block text-xs text-muted">
          {formatBytes(item.file.size)}
          {item.result && ` → ${formatBytes(item.result.file.size)}`}
          {item.error && <span className="text-danger"> · {item.error}</span>}
        </span>
      </span>
      {item.status === 'working' && <Progress value={item.progress} label={`Processing ${item.file.name}`} className="w-24" />}
      {url && name && (
        <a href={url} download={name} className="inline-flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-xs font-medium text-accent-fg hover:brightness-110">
          <IconDownload size={14} /> Download
        </a>
      )}
      {onRemove && (
        <button type="button" onClick={onRemove} className="text-xs text-faint hover:text-fg" aria-label={`Remove ${item.file.name}`}>
          Remove
        </button>
      )}
    </li>
  );
}

/** Bundle the outputs into one ZIP (stored, not recompressed: media is already compressed). */
function ZipButton({ files, names, zipName }: { files: File[]; names: string[]; zipName: string }) {
  const [zip, setZip] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const url = useObjectUrl(zip);
  const key = names.join('|');
  useEffect(() => setZip(null), [key]);
  const problem = zipProblem(files.map((f) => f.size));
  const build = async () => {
    setBusy(true);
    setError(null);
    try {
      const parts: BlobPart[] = [];
      const w = new ZipWriter({ write: async (c) => void parts.push(c.slice()) });
      for (let i = 0; i < files.length; i++) await w.add(names[i]!, new Uint8Array(await files[i]!.arrayBuffer()));
      await w.finish();
      setZip(new File(parts, zipName, { type: 'application/zip' }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  if (problem) return <p className="text-xs text-muted">{problem}</p>;
  return (
    <div className="flex flex-wrap items-center gap-3">
      {url ? (
        <a href={url} download={zipName} className="inline-flex h-9 items-center gap-2 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg hover:brightness-110">
          <IconDownload /> Download all ({formatBytes(zip!.size)} ZIP)
        </a>
      ) : (
        <Button onClick={build} disabled={busy}>
          {busy ? 'Bundling…' : `Bundle all ${files.length} into a ZIP`}
        </Button>
      )}
      {error && <span className="text-sm text-danger">{error}</span>}
    </div>
  );
}
