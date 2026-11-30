import { useEffect, useMemo, useRef, useState } from 'react';
import { MediaError } from '@/media-engine';
import { Button } from '@/components/ui/primitives';
import { IconDownload } from '@/components/ui/icons';
import type { ToolDef } from '@/tools/registry';
import { formatBytes, formatDuration } from '@/utils/format';
import { CropSelector } from '../convert/CropSelector';
import { CheckField, ColorField, NumberField, RangeField, SelectField, TextField } from '../shared/controls';
import { ErrorBox, IMAGE_ACCEPT, SourceDrop, useObjectUrl } from '../shared/ToolParts';
import {
  cropToAspect,
  DEFAULT_SETTINGS,
  defaultFormat,
  fitInside,
  FORMAT_LABEL,
  keepAspect,
  orientedSize,
  outputName,
  outputSize,
  sizeProblem,
  type Anchor,
  type ImageFormat,
  type ImageSettings,
} from './image-ops';
import { decodeImage, encodeImage, renderImage, validateImage, type Check } from './image-render';
import { countExport } from '@/telemetry/count';

type Source = { file: File; url: string; bmp: ImageBitmap } | null;
type Result = { file: File; width: number; height: number; checks: Check[]; elapsedMs: number };

const ANCHORS: readonly (readonly [Anchor, string])[] = [
  ['top-left', 'Top left'],
  ['top', 'Top'],
  ['top-right', 'Top right'],
  ['left', 'Left'],
  ['center', 'Centre'],
  ['right', 'Right'],
  ['bottom-left', 'Bottom left'],
  ['bottom', 'Bottom'],
  ['bottom-right', 'Bottom right'],
];

const SUFFIX: Record<string, string> = {
  compress: 'compressed',
  convert: 'converted',
  resize: 'resized',
  crop: 'cropped',
  rotate: 'rotated',
  adjust: 'adjusted',
  text: 'text',
  watermark: 'watermarked',
};

/** Starting settings for each image tool. */
function initialSettings(mode: string, mime: string): ImageSettings {
  const s: ImageSettings = { ...DEFAULT_SETTINGS, format: defaultFormat(mime) };
  if (mode === 'compress') return { ...s, format: mime === 'image/png' ? 'webp' : s.format === 'png' ? 'jpeg' : s.format, quality: 0.75 };
  if (mode === 'convert') return { ...s, format: mime === 'image/png' ? 'jpeg' : 'png' };
  if (mode === 'text') return { ...s, text: { value: 'Your text', sizePct: 8, color: '#ffffff', anchor: 'bottom', shadow: true } };
  if (mode === 'watermark') return { ...s, watermark: { value: '© Your name', sizePct: 4, opacity: 0.6, anchor: 'bottom-right' } };
  return s;
}

/** One page for every single-image tool: compress, convert, resize, crop, rotate, adjust, text, watermark. */
export function ImageTool({ tool }: { tool: ToolDef }) {
  const mode = tool.mode ?? 'convert';
  const [source, setSource] = useState<Source>(null);
  const [loadError, setLoadError] = useState<MediaError | null>(null);
  const [loading, setLoading] = useState<File | null>(null);
  const [failedName, setFailedName] = useState<string>();
  const [s, setS] = useState<ImageSettings>(DEFAULT_SETTINGS);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<MediaError | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [lockAspect, setLockAspect] = useState(true);
  const preview = useRef<HTMLCanvasElement>(null);

  const open = (file: File) => {
    setLoading(file);
    setLoadError(null);
    decodeImage(file).then(
      (bmp) => {
        setLoading(null);
        setSource({ file, url: URL.createObjectURL(file), bmp });
        setS(initialSettings(mode, file.type));
        setResult(null);
        setError(null);
      },
      (e) => {
        setLoading(null);
        setFailedName(file.name);
        setLoadError(MediaError.from(e));
      },
    );
  };
  const clear = () => {
    setSource(null);
    setResult(null);
    setError(null);
    setLoadError(null);
  };
  useEffect(
    () => () => {
      if (source) {
        URL.revokeObjectURL(source.url);
        source.bmp.close();
      }
    },
    [source],
  );

  const W = source?.bmp.width ?? 0;
  const H = source?.bmp.height ?? 0;
  const out = source ? outputSize(W, H, s) : { width: 0, height: 0 };
  const problem = source ? sizeProblem(out.width, out.height) : null;
  const set = (patch: Partial<ImageSettings>) => {
    setS((x) => ({ ...x, ...patch }));
    setResult(null);
    setError(null);
  };

  // Live preview, drawn small so it stays fast on large photos.
  const previewScale = Math.min(1, 900 / Math.max(out.width || 1, out.height || 1));
  const previewSize = { width: Math.max(1, Math.round(out.width * previewScale)), height: Math.max(1, Math.round(out.height * previewScale)) };
  useEffect(() => {
    if (!source || problem || !preview.current) return;
    const id = setTimeout(() => {
      try {
        const c = renderImage(source.bmp, s, previewScale);
        const el = preview.current!;
        const g = el.getContext('2d')!;
        g.clearRect(0, 0, el.width, el.height);
        g.drawImage(c as CanvasImageSource, 0, 0, el.width, el.height);
      } catch {
        /* shown when the person presses the button */
      }
    }, 80);
    return () => clearTimeout(id);
  }, [source, s, problem, out.width, out.height, previewScale]);

  const run = async () => {
    if (!source) return;
    setRunning(true);
    setError(null);
    const t0 = performance.now();
    try {
      const canvas = renderImage(source.bmp, s);
      const blob = await encodeImage(canvas, s.format, s.quality);
      const checks = await validateImage(blob, s.format, out.width, out.height);
      if (!checks.every((c) => c.ok)) throw new MediaError('validation-failed', 'The saved image didn’t pass our checks.', checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`).join('; '));
      const name = outputName(source.file.name, SUFFIX[mode] ?? 'edited', s.format);
      setResult({ file: new File([blob], name, { type: blob.type }), width: out.width, height: out.height, checks, elapsedMs: performance.now() - t0 });
      countExport('ok');
    } catch (e) {
      const err = MediaError.from(e);
      setError(err);
      countExport('failed', err.code);
    } finally {
      setRunning(false);
    }
  };

  if (!source)
    return (
      <div className="space-y-3">
        {loading ? (
          <p className="rounded-lg border border-line bg-surface p-6 text-sm text-muted">Opening {loading.name}…</p>
        ) : (
          <SourceDrop onFile={open} accept={IMAGE_ACCEPT} label="Drop an image here" hint="JPEG, PNG, WebP, GIF, AVIF or BMP. Your image stays on this device." />
        )}
        {loadError && (
          <ErrorBox error={loadError} fileName={failedName}>
            <Button size="sm" className="mt-2" onClick={() => setLoadError(null)}>
              Choose another file
            </Button>
          </ErrorBox>
        )}
      </div>
    );

  const lossy = s.format !== 'png';
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface p-3 text-sm">
        <span className="min-w-0 flex-1 truncate font-medium" title={source.file.name}>
          {source.file.name}
        </span>
        <span className="text-muted">
          {W}×{H} · {formatBytes(source.file.size)}
        </span>
        <Button size="sm" onClick={clear}>
          Choose another image
        </Button>
      </div>

      {mode === 'crop' ? (
        <CropSelector src={source.url} info={{ width: W, height: H }} value={s.crop} onChange={(crop) => set({ crop, resize: null })} image />
      ) : (
        <div className="flex justify-center rounded-lg border border-line bg-[repeating-conic-gradient(var(--c-surface-2)_0_25%,transparent_0_50%)] bg-[length:16px_16px] p-3">
          {/* Sized to the result before the preview is drawn, so drawing never moves the page (or the Save button under the pointer). */}
          <canvas ref={preview} width={previewSize.width} height={previewSize.height} className="max-h-[420px] max-w-full" role="img" aria-label="Preview of the result" />
        </div>
      )}

      <div className="grid gap-4 rounded-lg border border-line bg-surface p-4 md:grid-cols-3">
        {mode === 'resize' && (
          <>
            <SelectField<string>
              label="Quick size"
              value="custom"
              onChange={(v) => {
                if (v === 'custom') return;
                const [kind, n] = v.split(':') as [string, string];
                if (kind === 'fill') {
                  // Social sizes: crop to the shape from the centre, then scale, so nothing is stretched.
                  const [tw, th] = n.split('x').map(Number) as [number, number];
                  set({ rotate: 0, flipH: false, flipV: false, crop: cropToAspect(W, H, tw / th), resize: { width: tw, height: th } });
                  return;
                }
                const o = orientedSize(W, H, s);
                const size = kind === 'pct' ? { width: Math.round((o.width * Number(n)) / 100), height: Math.round((o.height * Number(n)) / 100) } : fitInside(o.width, o.height, Number(n), Number(n));
                set({ resize: size });
              }}
              options={[
                ['custom', 'Choose…'],
                ['pct:50', 'Half size (50%)'],
                ['pct:25', 'Quarter size (25%)'],
                ['box:3840', 'Fit in 3840 px (4K)'],
                ['box:1920', 'Fit in 1920 px'],
                ['box:1280', 'Fit in 1280 px'],
                ['box:1080', 'Fit in 1080 px'],
                ['fill:1080x1080', 'Instagram square 1080×1080'],
                ['fill:1080x1350', 'Instagram portrait 1080×1350'],
                ['fill:1080x1920', 'Story, Reel or Short 1080×1920'],
                ['fill:1280x720', 'YouTube thumbnail 1280×720'],
                ['fill:1200x627', 'LinkedIn post 1200×627'],
              ]}
              hint="Social sizes crop from the centre to the right shape first, so nothing is stretched."
            />
            <NumberField
              label="Width"
              unit="px"
              min={1}
              max={16384}
              value={out.width}
              onChange={(width) => set({ resize: { width, height: lockAspect ? keepAspect(out.width, out.height, width) : out.height } })}
            />
            <NumberField
              label="Height"
              unit="px"
              min={1}
              max={16384}
              value={out.height}
              onChange={(height) => set({ resize: { width: lockAspect ? keepAspect(out.height, out.width, height) : out.width, height } })}
            />
            <CheckField label="Keep proportions" checked={lockAspect} onChange={setLockAspect} />
          </>
        )}
        {mode === 'rotate' && (
          <div className="flex flex-wrap gap-2 md:col-span-3">
            <Button onClick={() => set({ rotate: (((s.rotate + 270) % 360) as ImageSettings['rotate']), resize: null })}>Rotate left</Button>
            <Button onClick={() => set({ rotate: (((s.rotate + 90) % 360) as ImageSettings['rotate']), resize: null })}>Rotate right</Button>
            <Button onClick={() => set({ flipH: !s.flipH })} aria-pressed={s.flipH}>
              Flip horizontally
            </Button>
            <Button onClick={() => set({ flipV: !s.flipV })} aria-pressed={s.flipV}>
              Flip vertically
            </Button>
          </div>
        )}
        {mode === 'adjust' && (
          <>
            <RangeField label="Brightness" min={-100} max={100} step={1} value={s.brightness} onChange={(brightness) => set({ brightness })} />
            <RangeField label="Contrast" min={-100} max={100} step={1} value={s.contrast} onChange={(contrast) => set({ contrast })} />
            <RangeField label="Saturation" min={-100} max={100} step={1} value={s.saturation} onChange={(saturation) => set({ saturation })} />
          </>
        )}
        {mode === 'text' && s.text && (
          <>
            <div className="md:col-span-3">
              <TextField label="Text" multiline value={s.text.value} onChange={(value) => set({ text: { ...s.text!, value } })} />
            </div>
            <RangeField label="Size" min={2} max={30} step={0.5} value={s.text.sizePct} format={(v) => `${v}%`} onChange={(sizePct) => set({ text: { ...s.text!, sizePct } })} />
            <ColorField label="Colour" value={s.text.color} onChange={(color) => set({ text: { ...s.text!, color } })} />
            <SelectField label="Position" value={s.text.anchor} onChange={(anchor) => set({ text: { ...s.text!, anchor } })} options={ANCHORS} />
            <CheckField label="Shadow behind the text" checked={s.text.shadow} onChange={(shadow) => set({ text: { ...s.text!, shadow } })} />
          </>
        )}
        {mode === 'watermark' && s.watermark && (
          <>
            <TextField label="Watermark text" value={s.watermark.value} onChange={(value) => set({ watermark: { ...s.watermark!, value } })} />
            <RangeField label="Size" min={1} max={20} step={0.5} value={s.watermark.sizePct} format={(v) => `${v}%`} onChange={(sizePct) => set({ watermark: { ...s.watermark!, sizePct } })} />
            <RangeField label="Opacity" min={0.1} max={1} step={0.05} value={s.watermark.opacity} format={(v) => `${Math.round(v * 100)}%`} onChange={(opacity) => set({ watermark: { ...s.watermark!, opacity } })} />
            <SelectField label="Position" value={s.watermark.anchor} onChange={(anchor) => set({ watermark: { ...s.watermark!, anchor } })} options={ANCHORS} />
          </>
        )}
        {mode === 'compress' && (
          <SelectField
            label="Largest side"
            value={s.resize ? String(Math.max(s.resize.width, s.resize.height)) : 'original'}
            onChange={(v) => {
              const o = orientedSize(W, H, s);
              set({ resize: v === 'original' ? null : fitInside(o.width, o.height, Number(v), Number(v)) });
            }}
            options={[['original', 'Keep original size'], ['3840', '3840 px'], ['2560', '2560 px'], ['1920', '1920 px'], ['1280', '1280 px']]}
            hint="Smaller pictures make much smaller files."
          />
        )}
        <SelectField<ImageFormat>
          label="Save as"
          value={s.format}
          onChange={(format) => set({ format })}
          options={(['jpeg', 'png', 'webp'] as const).map((f) => [f, FORMAT_LABEL[f]] as const)}
          hint={s.format === 'jpeg' ? 'No transparency: see-through areas become white.' : s.format === 'png' ? 'Lossless. Biggest files, perfect quality.' : 'Small files, works in all modern browsers.'}
        />
        {lossy && <RangeField label="Quality" min={0.1} max={1} step={0.05} value={s.quality} format={(v) => `${Math.round(v * 100)}%`} onChange={(quality) => set({ quality })} />}
      </div>

      <p className="text-sm text-muted">
        Result: {out.width}×{out.height} {FORMAT_LABEL[s.format]}. Photo location and camera details are removed when the image is saved.
      </p>

      {error && <ErrorBox error={error} fileName={source.file.name} />}
      {result ? (
        <ImageResult result={result} before={source.file.size} onAgain={() => setResult(null)} />
      ) : (
        <div className="flex items-center gap-3">
          <Button variant="primary" size="lg" onClick={run} disabled={running || !!problem} data-run="">
            {running ? 'Working…' : tool.action ?? 'Save image'}
          </Button>
          {problem && <span className="text-xs text-muted">{problem}</span>}
        </div>
      )}
    </div>
  );
}

function ImageResult({ result, before, onAgain }: { result: Result; before: number; onAgain(): void }) {
  const url = useObjectUrl(result.file);
  const change = useMemo(() => Math.round((1 - result.file.size / before) * 100), [result, before]);
  return (
    <div className="overflow-hidden rounded-lg border border-ok/40 bg-surface">
      <div className="flex flex-wrap items-center gap-3 border-b border-line p-4">
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium uppercase tracking-wider text-ok">Done · output verified</p>
          <p className="truncate text-sm font-medium" title={result.file.name}>
            {result.file.name}
          </p>
          <p className="text-xs text-muted">
            {formatBytes(result.file.size)} ({change >= 0 ? `${change}% smaller` : `${-change}% larger`}) · {result.width}×{result.height} · took{' '}
            {formatDuration(result.elapsedMs / 1000, 1)}
          </p>
        </div>
        <a href={url ?? undefined} download={result.file.name} className="inline-flex h-9 items-center gap-2 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg hover:brightness-110">
          <IconDownload /> Download
        </a>
        <Button onClick={onAgain}>Change settings</Button>
      </div>
      {url && <img src={url} alt="The saved image" className="mx-auto max-h-72 w-auto" />}
      <details className="border-t border-line px-4 py-2 text-xs">
        <summary className="cursor-pointer text-muted">
          Validation checks ({result.checks.filter((c) => c.ok).length}/{result.checks.length} passed)
        </summary>
        <ul className="mt-2 space-y-1">
          {result.checks.map((c) => (
            <li key={c.name} className="flex gap-2">
              <span className={c.ok ? 'text-ok' : 'text-danger'}>{c.ok ? '✓' : '✗'}</span>
              <span className="w-28 shrink-0 text-muted">{c.name}</span>
              <span className="font-mono">{c.detail}</span>
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}
