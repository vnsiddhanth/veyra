/**
 * Layered image editor: photos, text and shapes as layers with opacity, blend modes, colour
 * adjustments and masks; brush masks by hand or remove the background with an on-device model; undo
 * and redo; export to PNG, JPEG or WebP after the same validation the other image tools use.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { FileDrop } from '@/components/ui/FileDrop';
import { IconDownload, IconUpload } from '@/components/ui/icons';
import { Button, Progress } from '@/components/ui/primitives';
import { MediaError } from '@/media-engine';
import type { ImportEntry } from '@/state/media-actions';
import { countExport } from '@/telemetry/count';
import type { ToolDef } from '@/tools/registry';
import { formatBytes } from '@/utils/format';
import { cn, createId } from '@/utils/id';
import { decodeImage, encodeImage, validateImage } from '../tools/image/image-render';
import { FORMAT_LABEL, type ImageFormat } from '../tools/image/image-ops';
import { ErrorBox, IMAGE_ACCEPT, useObjectUrl } from '../tools/shared/ToolParts';
import { CUTOUT_MODELS, cutoutCached, removeBackground } from './cutout';
import {
  addLayer,
  assetsInUse,
  BLENDS,
  commit,
  duplicateLayer,
  hitTest,
  imageLayer,
  moveLayer,
  newDoc,
  NO_ADJUST,
  redo,
  removeLayer,
  resizeCanvas,
  shapeLayer,
  startHistory,
  textLayer,
  toLayerSpace,
  undo,
  updateLayer,
  type Adjust,
  type Blend,
  type Doc,
  type History,
  type Layer,
  type ShapeLayer,
  type TextLayer,
} from './doc';
import { blankMask, canvasFilters, cloneMask, layerPixels, makeCanvas, maskFromAlpha, paintMask, renderDoc, sizeOf, type Assets } from './render';

type Tool = 'move' | 'hide' | 'reveal';
type Busy = { label: string; value: number | null; cancel?: () => void } | null;

const PRESETS: [string, number, number][] = [
  ['Instagram square', 1080, 1080],
  ['Instagram portrait', 1080, 1350],
  ['Story / Reel', 1080, 1920],
  ['YouTube thumbnail', 1280, 720],
  ['Full HD', 1920, 1080],
  ['LinkedIn post', 1200, 627],
];

const field = 'h-8 w-full rounded-md border border-line bg-surface-2 px-2 text-sm';

export function ImageEditorTool({ tool }: { tool: ToolDef }) {
  void tool;
  const assets = useRef<Assets>(new Map());
  const [h, setH] = useState<History | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [toolMode, setToolMode] = useState<Tool>('move');
  const [brush, setBrush] = useState({ size: 60, hardness: 0.6 });
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<MediaError | null>(null);
  const [tick, setTick] = useState(0);
  const last = useRef<{ key: string; at: number } | null>(null);

  const doc = h?.present ?? null;
  const layer = doc?.layers.find((l) => l.id === selected) ?? null;

  /** Apply an edit. Rapid edits of the same control within a second become one undo step. */
  const apply = useCallback((fn: (d: Doc) => Doc, key?: string) => {
    setH((cur) => {
      if (!cur) return cur;
      const next = fn(cur.present);
      if (next === cur.present) return cur;
      const now = performance.now();
      const merge = key && last.current?.key === key && now - last.current.at < 1000;
      last.current = key ? { key, at: now } : null;
      return merge ? { ...cur, present: next, future: [] } : commit(cur, next);
    });
  }, []);

  // Free photos and masks no document in the history uses any more.
  useEffect(() => {
    if (!h) return;
    const used = assetsInUse(h);
    for (const [id, px] of assets.current)
      if (!used.has(id) && !id.startsWith('draft-')) {
        if ('close' in px && typeof px.close === 'function') px.close();
        assets.current.delete(id);
      }
  }, [h]);

  const addImages = async (files: File[], startDoc = false) => {
    setError(null);
    for (const file of files) {
      try {
        const bmp = await decodeImage(file);
        const bitmapId = createId('bmp');
        assets.current.set(bitmapId, bmp);
        const id = createId('lyr');
        const name = file.name.replace(/\.[^.]+$/, '') || 'Image';
        if (startDoc && !h) {
          const d = newDoc(bmp.width, bmp.height, null);
          setH(startHistory(addLayer(d, imageLayer(d, id, name, bitmapId, bmp.width, bmp.height))));
          startDoc = false;
        } else apply((d) => addLayer(d, imageLayer(d, id, name, bitmapId, bmp.width, bmp.height), selected));
        setSelected(id);
      } catch (e) {
        setError(MediaError.from(e));
      }
    }
  };

  // Keyboard: undo/redo, delete layer, tools.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, select, [contenteditable]')) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        setH((cur) => (cur ? (e.shiftKey ? redo(cur) : undo(cur)) : cur));
      } else if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        setH((cur) => (cur ? redo(cur) : cur));
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selected) {
        e.preventDefault();
        apply((d) => removeLayer(d, selected));
        setSelected(null);
      } else if (!mod && e.key === 'v') setToolMode('move');
      else if (!mod && e.key === 'b') setToolMode('hide');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [apply, selected]);

  if (!doc) return <StartScreen onOpen={(f) => void addImages(f, true)} onBlank={(w, hh, bg) => setH(startHistory(newDoc(w, hh, bg)))} error={error} />;

  const cutout = async (repo: string) => {
    if (!layer) return;
    setError(null);
    const target = layer;
    try {
      setBusy({ label: 'Preparing the layer', value: null });
      const png = await layerPixels(target, assets.current);
      const job = removeBackground(png, repo, {
        download: (l, t) => setBusy({ label: `Downloading the model (${formatBytes(l)} of ${formatBytes(t)})`, value: t ? l / t : null, cancel: job.cancel }),
        working: () => setBusy({ label: 'Finding the subject', value: null, cancel: job.cancel }),
      });
      setBusy({ label: 'Starting', value: null, cancel: job.cancel });
      const { alpha, width, height } = await job.result;
      const size = sizeOf(target);
      const maskId = createId('msk');
      assets.current.set(maskId, maskFromAlpha(alpha, width, height, size.width, size.height));
      apply((d) => updateLayer(d, target.id, { maskId }));
      countExport('ok');
    } catch (e) {
      const err = MediaError.from(e);
      if (err.code !== 'cancelled') {
        setError(err);
        countExport('failed', err.code);
      }
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-3">
      <TopBar
        h={h!}
        onUndo={() => setH(undo(h!))}
        onRedo={() => setH(redo(h!))}
        onAddImages={(f) => void addImages(f)}
        onAddText={() => {
          const id = createId('lyr');
          apply((d) => addLayer(d, textLayer(d, id), selected));
          setSelected(id);
          setToolMode('move');
        }}
        onAddShape={(s) => {
          const id = createId('lyr');
          apply((d) => addLayer(d, shapeLayer(d, id, s), selected));
          setSelected(id);
          setToolMode('move');
        }}
        toolMode={toolMode}
        setToolMode={setToolMode}
        canPaint={!!layer}
      />
      {error && <ErrorBox error={error} />}
      {busy && (
        <div className="space-y-1.5 rounded-md border border-line bg-surface p-3 text-sm" aria-live="polite">
          <div className="flex items-center gap-3">
            <span className="font-medium">{busy.label}</span>
            {busy.cancel && (
              <Button size="sm" className="ml-auto" onClick={busy.cancel}>
                Cancel
              </Button>
            )}
          </div>
          <Progress value={busy.value} label={busy.label} />
        </div>
      )}
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_320px]">
        <Stage doc={doc} assets={assets.current} selected={layer} tick={tick} toolMode={toolMode} brush={brush} onSelect={setSelected} onCommit={apply} onPaint={() => setTick((t) => t + 1)} />
        <aside className="space-y-3" aria-label="Layers and properties">
          <LayersPanel doc={doc} selected={selected} onSelect={setSelected} apply={apply} />
          {layer && (
            <Properties
              key={layer.id}
              layer={layer}
              apply={apply}
              toolMode={toolMode}
              brush={brush}
              setBrush={setBrush}
              setToolMode={setToolMode}
              onCutout={(repo) => void cutout(repo)}
              busy={!!busy}
              onNewMask={() => {
                const s = sizeOf(layer);
                const maskId = createId('msk');
                assets.current.set(maskId, blankMask(s.width, s.height));
                return maskId;
              }}
              invertMask={() => {
                if (!layer.maskId) return;
                const src = assets.current.get(layer.maskId);
                if (!src) return;
                const c = makeCanvas(src.width, src.height);
                const x = c.getContext('2d') as CanvasRenderingContext2D;
                x.fillStyle = '#ffffff';
                x.fillRect(0, 0, c.width, c.height);
                x.globalCompositeOperation = 'destination-out';
                x.drawImage(src, 0, 0);
                const maskId = createId('msk');
                assets.current.set(maskId, c);
                apply((d) => updateLayer(d, layer.id, { maskId }));
              }}
            />
          )}
          <CanvasPanel doc={doc} apply={apply} />
          <ExportPanel doc={doc} assets={assets.current} />
        </aside>
      </div>
    </div>
  );
}

// ── start ─────────────────────────────────────────────────────────────────

function StartScreen({ onOpen, onBlank, error }: { onOpen(files: File[]): void; onBlank(w: number, h: number, bg: string | null): void; error: MediaError | null }) {
  const [bg, setBg] = useState<'white' | 'transparent'>('white');
  return (
    <div className="space-y-4">
      <FileDrop onFiles={(e: ImportEntry[]) => onOpen(e.map((x) => x.file))} multiple accept={IMAGE_ACCEPT}>
        {({ dragging, open }) => (
          <div className={cn('flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed px-6 py-14 text-center', dragging ? 'border-accent bg-accent-soft' : 'border-line-strong bg-surface')}>
            <IconUpload size={22} className="text-faint" />
            <div>
              <p className="text-sm font-medium">{dragging ? 'Drop to open' : 'Drop a photo to start editing'}</p>
              <p className="text-xs text-muted">The canvas takes the photo’s size. Your images stay on this device.</p>
            </div>
            <Button variant="primary" onClick={open}>
              Choose images
            </Button>
          </div>
        )}
      </FileDrop>
      <div className="rounded-lg border border-line bg-surface p-4">
        <p className="mb-3 text-sm font-medium">Or start with a blank canvas</p>
        <div className="flex flex-wrap gap-2">
          {PRESETS.map(([label, w, hh]) => (
            <Button key={label} size="sm" onClick={() => onBlank(w, hh, bg === 'white' ? '#ffffff' : null)}>
              {label} <span className="text-faint">{w}×{hh}</span>
            </Button>
          ))}
        </div>
        <label className="mt-3 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={bg === 'transparent'} onChange={(e) => setBg(e.target.checked ? 'transparent' : 'white')} className="accent-[var(--c-accent)]" />
          Transparent background
        </label>
      </div>
      {error && <ErrorBox error={error} />}
    </div>
  );
}

// ── top bar ───────────────────────────────────────────────────────────────

function TopBar(p: {
  h: History;
  onUndo(): void;
  onRedo(): void;
  onAddImages(f: File[]): void;
  onAddText(): void;
  onAddShape(s: 'rect' | 'ellipse'): void;
  toolMode: Tool;
  setToolMode(t: Tool): void;
  canPaint: boolean;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const toolBtn = (t: Tool, label: string, hint: string) => (
    <button
      type="button"
      aria-pressed={p.toolMode === t}
      title={hint}
      disabled={t !== 'move' && !p.canPaint}
      onClick={() => p.setToolMode(t)}
      className={cn('h-8 rounded-md px-3 text-sm disabled:opacity-40', p.toolMode === t ? 'bg-accent font-medium text-accent-fg' : 'border border-line bg-surface hover:bg-surface-2')}
    >
      {label}
    </button>
  );
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface p-2" role="toolbar" aria-label="Image editor tools">
      {toolBtn('move', 'Move', 'Select and move layers (V)')}
      {toolBtn('hide', 'Erase', 'Paint on the layer’s mask to hide parts of it (B)')}
      {toolBtn('reveal', 'Restore', 'Paint to bring hidden parts back')}
      <span className="mx-1 h-6 w-px bg-line" aria-hidden />
      <Button size="sm" onClick={() => fileInput.current?.click()}>
        Add image
      </Button>
      <input ref={fileInput} type="file" accept={IMAGE_ACCEPT} multiple hidden onChange={(e) => (p.onAddImages([...(e.target.files ?? [])]), (e.target.value = ''))} aria-label="Add image layers" />
      <Button size="sm" onClick={p.onAddText}>
        Add text
      </Button>
      <Button size="sm" onClick={() => p.onAddShape('rect')}>
        Rectangle
      </Button>
      <Button size="sm" onClick={() => p.onAddShape('ellipse')}>
        Ellipse
      </Button>
      <span className="ml-auto flex gap-1">
        <Button size="sm" variant="ghost" onClick={p.onUndo} disabled={!p.h.past.length} aria-label="Undo">
          Undo
        </Button>
        <Button size="sm" variant="ghost" onClick={p.onRedo} disabled={!p.h.future.length} aria-label="Redo">
          Redo
        </Button>
      </span>
    </div>
  );
}

// ── stage ─────────────────────────────────────────────────────────────────

function Stage({
  doc,
  assets,
  selected,
  tick,
  toolMode,
  brush,
  onSelect,
  onCommit,
  onPaint,
}: {
  doc: Doc;
  assets: Assets;
  selected: Layer | null;
  tick: number;
  toolMode: Tool;
  brush: { size: number; hardness: number };
  onSelect(id: string | null): void;
  onCommit(fn: (d: Doc) => Doc, key?: string): void;
  onPaint(): void;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(800);
  const [drag, setDrag] = useState<{ id: string; dx: number; dy: number; doc: Doc } | null>(null);
  const stroke = useRef<{ layerId: string; maskId: string; last: { x: number; y: number } | null } | null>(null);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const scale = Math.min(1, (width - 2) / doc.width, 640 / doc.height);
  const shown = drag?.doc ?? doc;

  useEffect(() => {
    if (!canvas.current) return;
    renderDoc(canvas.current, shown, assets, { scale, checker: true });
    // Selection outline.
    const l = shown.layers.find((x) => x.id === selected?.id);
    if (!l) return;
    const s = sizeOf(l);
    const x = canvas.current.getContext('2d')!;
    x.save();
    x.setTransform(scale, 0, 0, scale, 0, 0);
    x.translate(l.x, l.y);
    x.rotate((l.rotation * Math.PI) / 180);
    x.scale(l.scale, l.scale);
    x.strokeStyle = '#2f80ff';
    x.lineWidth = 1.5 / (scale * l.scale);
    x.setLineDash([6 / (scale * l.scale), 4 / (scale * l.scale)]);
    x.strokeRect(-s.width / 2, -s.height / 2, s.width, s.height);
    x.restore();
  }, [shown, assets, scale, selected?.id, tick]);

  const docPoint = (e: ReactPointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * doc.width, y: ((e.clientY - r.top) / r.height) * doc.height };
  };

  const dab = (layerId: string, maskId: string, px: number, py: number) => {
    const l = doc.layers.find((x) => x.id === layerId)!;
    const mask = assets.get(maskId) as OffscreenCanvas | HTMLCanvasElement;
    const s = sizeOf(l);
    const p = toLayerSpace(l, s, px, py);
    const radius = brush.size / 2 / l.scale;
    const st = stroke.current!;
    // Fill the gap between pointer events so fast strokes stay continuous.
    const from = st.last ?? p;
    const dist = Math.hypot(p.x - from.x, p.y - from.y);
    const steps = Math.max(1, Math.ceil(dist / (radius * 0.35)));
    for (let i = 1; i <= steps; i++) paintMask(mask, from.x + ((p.x - from.x) * i) / steps, from.y + ((p.y - from.y) * i) / steps, radius, brush.hardness, toolMode === 'hide' ? 'hide' : 'reveal');
    st.last = p;
    onPaint();
  };

  const down = (e: ReactPointerEvent) => {
    const p = docPoint(e);
    (e.target as Element).setPointerCapture(e.pointerId);
    if (toolMode !== 'move' && selected && !selected.locked) {
      // Copy-on-write: the stroke paints a new mask, so undo keeps the old one.
      const s = sizeOf(selected);
      const src = selected.maskId ? assets.get(selected.maskId) : undefined;
      const maskId = createId('msk');
      assets.set(maskId, src ? cloneMask(src) : blankMask(s.width, s.height));
      stroke.current = { layerId: selected.id, maskId, last: null };
      onCommit((d) => updateLayer(d, selected.id, { maskId }));
      return;
    }
    const hit = [...doc.layers].reverse().find((l) => l.visible && !l.locked && hitTest(l, sizeOf(l), p.x, p.y));
    onSelect(hit?.id ?? null);
    if (hit) setDrag({ id: hit.id, dx: p.x - hit.x, dy: p.y - hit.y, doc });
  };

  const move = (e: ReactPointerEvent) => {
    const p = docPoint(e);
    if (stroke.current && e.buttons) {
      dab(stroke.current.layerId, stroke.current.maskId, p.x, p.y);
      return;
    }
    if (drag) setDrag({ ...drag, doc: updateLayer(doc, drag.id, { x: Math.round(p.x - drag.dx), y: Math.round(p.y - drag.dy) }) });
  };

  const up = (e: ReactPointerEvent) => {
    if (stroke.current) {
      const p = docPoint(e);
      dab(stroke.current.layerId, stroke.current.maskId, p.x, p.y);
      stroke.current = null;
      return;
    }
    if (drag) {
      const moved = drag.doc.layers.find((l) => l.id === drag.id)!;
      onCommit((d) => updateLayer(d, drag.id, { x: moved.x, y: moved.y }));
      setDrag(null);
    }
  };

  return (
    <div ref={wrap} className="flex min-h-[360px] items-center justify-center self-start overflow-hidden rounded-lg border border-line bg-surface-2 p-1">
      <canvas
        ref={canvas}
        role="img"
        aria-label={`Canvas, ${doc.width}×${doc.height}, ${doc.layers.length} layer${doc.layers.length === 1 ? '' : 's'}`}
        data-testid="image-editor-canvas"
        className={cn('max-w-full touch-none shadow-sm', toolMode === 'move' ? 'cursor-move' : 'cursor-crosshair')}
        style={{ width: doc.width * scale, height: doc.height * scale }}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
      />
    </div>
  );
}

// ── panels ────────────────────────────────────────────────────────────────

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-line bg-surface p-3">
      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">{title}</h3>
      <div className="space-y-2">{children}</div>
    </section>
  );
}

function LayersPanel({ doc, selected, onSelect, apply }: { doc: Doc; selected: string | null; onSelect(id: string | null): void; apply(fn: (d: Doc) => Doc, key?: string): void }) {
  const icon = (l: Layer) => (l.kind === 'image' ? '▣' : l.kind === 'text' ? 'T' : l.shape === 'rect' ? '■' : '●');
  return (
    <Panel title={`Layers (${doc.layers.length})`}>
      {doc.layers.length === 0 && <p className="text-sm text-muted">Add an image, text or a shape.</p>}
      <ul className="max-h-60 space-y-1 overflow-auto" aria-label="Layers">
        {[...doc.layers].reverse().map((l) => (
          <li key={l.id} className={cn('flex items-center gap-2 rounded-md border px-2 py-1 text-sm', l.id === selected ? 'border-accent bg-accent-soft' : 'border-transparent hover:bg-surface-2')}>
            <button type="button" aria-label={l.visible ? `Hide ${l.name}` : `Show ${l.name}`} className={cn('w-5 text-xs', l.visible ? 'text-fg' : 'text-faint')} onClick={() => apply((d) => updateLayer(d, l.id, { visible: !l.visible }))}>
              {l.visible ? '◉' : '○'}
            </button>
            <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => onSelect(l.id)} aria-pressed={l.id === selected}>
              <span className="w-4 text-center text-xs text-muted" aria-hidden>
                {icon(l)}
              </span>
              <span className="truncate">{l.name}</span>
              {l.maskId && (
                <span className="rounded bg-surface-3 px-1 text-[10px] text-muted" title="Has a mask">
                  mask
                </span>
              )}
            </button>
            <button type="button" aria-label={l.locked ? `Unlock ${l.name}` : `Lock ${l.name}`} className={cn('text-xs', l.locked ? 'text-fg' : 'text-faint hover:text-fg')} onClick={() => apply((d) => updateLayer(d, l.id, { locked: !l.locked }))}>
              {l.locked ? '🔒' : '🔓'}
            </button>
          </li>
        ))}
      </ul>
      {selected && (
        <div className="flex flex-wrap gap-1">
          <Button size="sm" onClick={() => apply((d) => moveLayer(d, selected, 'up'))} aria-label="Move layer up">
            Up
          </Button>
          <Button size="sm" onClick={() => apply((d) => moveLayer(d, selected, 'down'))} aria-label="Move layer down">
            Down
          </Button>
          <Button
            size="sm"
            onClick={() => {
              const id = createId('lyr');
              apply((d) => duplicateLayer(d, selected, id));
              onSelect(id);
            }}
          >
            Duplicate
          </Button>
          <Button
            size="sm"
            variant="danger"
            onClick={() => {
              apply((d) => removeLayer(d, selected));
              onSelect(null);
            }}
          >
            Delete
          </Button>
        </div>
      )}
    </Panel>
  );
}

function Slider({ label, value, min, max, step, onChange, fmt }: { label: string; value: number; min: number; max: number; step: number; onChange(v: number): void; fmt?(v: number): string }) {
  return (
    <label className="grid grid-cols-[84px_1fr_48px] items-center gap-2 text-xs">
      <span className="text-muted">{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="accent-[var(--c-accent)]" aria-label={label} />
      <span className="text-right font-mono tabular">{fmt ? fmt(value) : value}</span>
    </label>
  );
}

function Properties({
  layer,
  apply,
  toolMode,
  brush,
  setBrush,
  setToolMode,
  onCutout,
  busy,
  onNewMask,
  invertMask,
}: {
  layer: Layer;
  apply(fn: (d: Doc) => Doc, key?: string): void;
  toolMode: Tool;
  brush: { size: number; hardness: number };
  setBrush(b: { size: number; hardness: number }): void;
  setToolMode(t: Tool): void;
  onCutout(repo: string): void;
  busy: boolean;
  onNewMask(): string;
  invertMask(): void;
}) {
  const set = (patch: Partial<Layer>, key?: string) => apply((d) => updateLayer(d, layer.id, patch), key && `${layer.id}:${key}`);
  const adj = (k: keyof Adjust, v: number) => set({ adjust: { ...layer.adjust, [k]: v } }, `adj-${k}`);
  const [cached, setCached] = useState<Record<string, boolean>>({});
  useEffect(() => void Promise.all(CUTOUT_MODELS.map(async (m) => [m.id, await cutoutCached(m.repo)] as const)).then((p) => setCached(Object.fromEntries(p))), [busy]);
  return (
    <>
      <Panel title="Layer">
        <label className="block text-xs">
          <span className="text-muted">Name</span>
          <input className={field} value={layer.name} onChange={(e) => set({ name: e.target.value }, 'name')} aria-label="Layer name" />
        </label>
        <Slider label="Opacity" value={layer.opacity} min={0} max={1} step={0.01} onChange={(v) => set({ opacity: v }, 'opacity')} fmt={(v) => `${Math.round(v * 100)}%`} />
        <label className="grid grid-cols-[84px_1fr] items-center gap-2 text-xs">
          <span className="text-muted">Blend</span>
          <select className={field} value={layer.blend} onChange={(e) => set({ blend: e.target.value as Blend })} aria-label="Blend mode">
            {BLENDS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <Slider label="Size" value={layer.scale} min={0.05} max={4} step={0.01} onChange={(v) => set({ scale: v }, 'scale')} fmt={(v) => `${Math.round(v * 100)}%`} />
        <Slider label="Rotation" value={layer.rotation} min={-180} max={180} step={1} onChange={(v) => set({ rotation: v }, 'rotation')} fmt={(v) => `${v}°`} />
        <div className="flex flex-wrap gap-1">
          <Button size="sm" aria-pressed={layer.flipH} onClick={() => set({ flipH: !layer.flipH })}>
            Flip horizontal
          </Button>
          <Button size="sm" aria-pressed={layer.flipV} onClick={() => set({ flipV: !layer.flipV })}>
            Flip vertical
          </Button>
        </div>
      </Panel>

      {layer.kind === 'text' && <TextProps layer={layer} set={set} />}
      {layer.kind === 'shape' && <ShapeProps layer={layer} set={set} />}

      <Panel title="Adjust">
        {!canvasFilters && <p className="text-xs text-warn">This browser can’t apply colour adjustments. Use Chrome, Edge or Firefox.</p>}
        <Slider label="Brightness" value={layer.adjust.brightness} min={-100} max={100} step={1} onChange={(v) => adj('brightness', v)} />
        <Slider label="Contrast" value={layer.adjust.contrast} min={-100} max={100} step={1} onChange={(v) => adj('contrast', v)} />
        <Slider label="Saturation" value={layer.adjust.saturation} min={-100} max={100} step={1} onChange={(v) => adj('saturation', v)} />
        <Slider label="Hue" value={layer.adjust.hue} min={-180} max={180} step={1} onChange={(v) => adj('hue', v)} fmt={(v) => `${v}°`} />
        <Slider label="Blur" value={layer.adjust.blur} min={0} max={40} step={0.5} onChange={(v) => adj('blur', v)} fmt={(v) => `${v}px`} />
        <Button size="sm" variant="ghost" onClick={() => set({ adjust: { ...NO_ADJUST } })}>
          Reset adjustments
        </Button>
      </Panel>

      <Panel title="Mask">
        <p className="text-xs text-muted">{layer.maskId ? 'Painting Erase hides parts of this layer; Restore brings them back.' : 'Remove the background, or pick Erase to hide parts of this layer by hand.'}</p>
        {layer.kind === 'image' && (
          <div className="space-y-1.5">
            {CUTOUT_MODELS.map((m) => (
              <Button key={m.id} size="sm" className="w-full justify-between" disabled={busy} onClick={() => onCutout(m.repo)} title={m.hint}>
                <span>Remove background: {m.label}</span>
                <span className="text-faint">{cached[m.id] ? 'ready' : formatBytes(m.bytes)}</span>
              </Button>
            ))}
            {!Object.values(cached).some(Boolean) && <p className="text-xs text-faint">The model downloads once from huggingface.co, with the AI engine from cdn.jsdelivr.net. Your image never leaves this device.</p>}
          </div>
        )}
        <div className="flex flex-wrap gap-1">
          <Button size="sm" aria-pressed={toolMode === 'hide'} onClick={() => setToolMode('hide')}>
            Erase
          </Button>
          <Button size="sm" aria-pressed={toolMode === 'reveal'} onClick={() => setToolMode('reveal')}>
            Restore
          </Button>
          {layer.maskId && (
            <>
              <Button size="sm" onClick={invertMask}>
                Invert
              </Button>
              <Button size="sm" variant="ghost" onClick={() => set({ maskId: null })}>
                Remove mask
              </Button>
            </>
          )}
          {!layer.maskId && (
            <Button size="sm" variant="ghost" onClick={() => set({ maskId: onNewMask() })}>
              Add empty mask
            </Button>
          )}
        </div>
        {toolMode !== 'move' && (
          <>
            <Slider label="Brush size" value={brush.size} min={4} max={400} step={1} onChange={(v) => setBrush({ ...brush, size: v })} fmt={(v) => `${v}px`} />
            <Slider label="Hardness" value={brush.hardness} min={0} max={1} step={0.05} onChange={(v) => setBrush({ ...brush, hardness: v })} fmt={(v) => `${Math.round(v * 100)}%`} />
          </>
        )}
      </Panel>
    </>
  );
}

function TextProps({ layer, set }: { layer: TextLayer; set(p: Partial<TextLayer>, key?: string): void }) {
  return (
    <Panel title="Text">
      <textarea className="min-h-16 w-full rounded-md border border-line bg-surface-2 p-2 text-sm" value={layer.text} onChange={(e) => set({ text: e.target.value, name: e.target.value.split('\n')[0]!.slice(0, 40) || 'Text' }, 'text')} aria-label="Text" />
      <Slider label="Text size" value={layer.size} min={8} max={600} step={1} onChange={(v) => set({ size: v }, 'size')} fmt={(v) => `${v}px`} />
      <Slider label="Weight" value={layer.weight} min={400} max={700} step={100} onChange={(v) => set({ weight: v })} />
      <label className="grid grid-cols-[84px_1fr] items-center gap-2 text-xs">
        <span className="text-muted">Colour</span>
        <input type="color" value={layer.color} onChange={(e) => set({ color: e.target.value }, 'color')} aria-label="Text colour" className="h-8 w-full" />
      </label>
      <Slider label="Outline" value={layer.stroke?.width ?? 0} min={0} max={40} step={1} onChange={(v) => set({ stroke: { color: layer.stroke?.color ?? '#000000', width: v } }, 'outline')} fmt={(v) => `${v}px`} />
      <label className="flex items-center gap-2 text-xs">
        <input type="checkbox" checked={layer.shadow} onChange={(e) => set({ shadow: e.target.checked })} className="accent-[var(--c-accent)]" />
        Shadow
      </label>
      <div className="flex gap-1">
        {(['left', 'center', 'right'] as const).map((a) => (
          <Button key={a} size="sm" aria-pressed={layer.align === a} onClick={() => set({ align: a })}>
            {a === 'center' ? 'Centre' : a[0]!.toUpperCase() + a.slice(1)}
          </Button>
        ))}
      </div>
    </Panel>
  );
}

function ShapeProps({ layer, set }: { layer: ShapeLayer; set(p: Partial<ShapeLayer>, key?: string): void }) {
  return (
    <Panel title="Shape">
      <div className="grid grid-cols-2 gap-2">
        <label className="text-xs">
          <span className="text-muted">Width</span>
          <input type="number" className={field} min={1} max={8192} value={layer.width} onChange={(e) => set({ width: Math.max(1, Number(e.target.value) || 1) }, 'w')} aria-label="Shape width" />
        </label>
        <label className="text-xs">
          <span className="text-muted">Height</span>
          <input type="number" className={field} min={1} max={8192} value={layer.height} onChange={(e) => set({ height: Math.max(1, Number(e.target.value) || 1) }, 'h')} aria-label="Shape height" />
        </label>
      </div>
      <label className="grid grid-cols-[84px_1fr] items-center gap-2 text-xs">
        <span className="text-muted">Fill</span>
        <input type="color" value={layer.fill ?? '#000000'} onChange={(e) => set({ fill: e.target.value }, 'fill')} aria-label="Fill colour" className="h-8 w-full" />
      </label>
      {layer.shape === 'rect' && <Slider label="Corners" value={layer.radius} min={0} max={Math.round(Math.min(layer.width, layer.height) / 2)} step={1} onChange={(v) => set({ radius: v }, 'radius')} fmt={(v) => `${v}px`} />}
      <Slider label="Outline" value={layer.stroke?.width ?? 0} min={0} max={60} step={1} onChange={(v) => set({ stroke: v ? { color: layer.stroke?.color ?? '#000000', width: v } : null }, 'stroke')} fmt={(v) => `${v}px`} />
    </Panel>
  );
}

function CanvasPanel({ doc, apply }: { doc: Doc; apply(fn: (d: Doc) => Doc, key?: string): void }) {
  const [w, setW] = useState(doc.width);
  const [hh, setHh] = useState(doc.height);
  useEffect(() => {
    setW(doc.width);
    setHh(doc.height);
  }, [doc.width, doc.height]);
  return (
    <Panel title="Canvas">
      <div className="grid grid-cols-2 gap-2">
        <label className="text-xs">
          <span className="text-muted">Width</span>
          <input type="number" className={field} min={1} max={8192} value={w} onChange={(e) => setW(Number(e.target.value))} aria-label="Canvas width" />
        </label>
        <label className="text-xs">
          <span className="text-muted">Height</span>
          <input type="number" className={field} min={1} max={8192} value={hh} onChange={(e) => setHh(Number(e.target.value))} aria-label="Canvas height" />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={w === doc.width && hh === doc.height} onClick={() => apply((d) => resizeCanvas(d, w, hh))}>
          Change canvas size
        </Button>
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={!doc.background} onChange={(e) => apply((d) => ({ ...d, background: e.target.checked ? null : '#ffffff' }))} className="accent-[var(--c-accent)]" />
          Transparent
        </label>
        {doc.background && <input type="color" value={doc.background} onChange={(e) => apply((d) => ({ ...d, background: e.target.value }), 'bg')} aria-label="Background colour" className="h-7 w-10" />}
      </div>
    </Panel>
  );
}

function ExportPanel({ doc, assets }: { doc: Doc; assets: Assets }) {
  const [format, setFormat] = useState<ImageFormat>('png');
  const [quality, setQuality] = useState(0.9);
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const url = useObjectUrl(file);
  const docKey = useMemo(() => doc, [doc]);
  useEffect(() => setFile(null), [docKey, format, quality]);
  const run = async () => {
    setWorking(true);
    setError(null);
    try {
      const c = makeCanvas(doc.width, doc.height);
      renderDoc(c, doc, assets, { scale: 1 });
      const blob = await encodeImage(c, format, quality);
      const checks = await validateImage(blob, format, doc.width, doc.height);
      const bad = checks.filter((x) => !x.ok);
      if (bad.length) throw new Error(`The saved image didn’t pass our checks: ${bad.map((x) => x.name).join(', ')}.`);
      setFile(new File([blob], `veyra-image.${format === 'jpeg' ? 'jpg' : format}`, { type: blob.type }));
      countExport('ok');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      countExport('failed', 'validation-failed');
    } finally {
      setWorking(false);
    }
  };
  return (
    <Panel title="Export">
      <div className="grid grid-cols-2 gap-2">
        <select className={field} value={format} onChange={(e) => setFormat(e.target.value as ImageFormat)} aria-label="Export format">
          {(['png', 'jpeg', 'webp'] as const).map((f) => (
            <option key={f} value={f}>
              {FORMAT_LABEL[f]}
            </option>
          ))}
        </select>
        {format !== 'png' ? (
          <select className={field} value={quality} onChange={(e) => setQuality(Number(e.target.value))} aria-label="Export quality">
            {[0.6, 0.75, 0.85, 0.9, 0.95, 1].map((q) => (
              <option key={q} value={q}>
                Quality {Math.round(q * 100)}%
              </option>
            ))}
          </select>
        ) : (
          <span className="self-center text-xs text-muted">Lossless, keeps transparency</span>
        )}
      </div>
      {format === 'jpeg' && !doc.background && <p className="text-xs text-muted">JPEG has no transparency: see-through areas become white.</p>}
      {url && file ? (
        <a href={url} download={file.name} className="inline-flex h-9 w-full items-center justify-center gap-2 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg hover:brightness-110">
          <IconDownload /> Download {doc.width}×{doc.height} ({formatBytes(file.size)})
        </a>
      ) : (
        <Button variant="primary" className="w-full" onClick={() => void run()} disabled={working || !doc.layers.length} data-run="">
          {working ? 'Saving…' : `Save as ${FORMAT_LABEL[format]}`}
        </Button>
      )}
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
    </Panel>
  );
}
