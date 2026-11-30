/**
 * Layered image editor: the document model. Pure data and operations (no canvas), so every edit is a
 * new immutable document — which is what makes undo simple and safe. Pixels (photos and masks) live
 * outside the document in an asset store, referenced by id; a mask edit creates a new mask id, so old
 * documents in the undo history still point at their own pixels.
 */

export type Blend =
  | 'source-over'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'darken'
  | 'lighten'
  | 'color-dodge'
  | 'color-burn'
  | 'hard-light'
  | 'soft-light'
  | 'difference'
  | 'exclusion'
  | 'hue'
  | 'saturation'
  | 'color'
  | 'luminosity';

export const BLENDS: readonly (readonly [Blend, string])[] = [
  ['source-over', 'Normal'],
  ['multiply', 'Multiply'],
  ['screen', 'Screen'],
  ['overlay', 'Overlay'],
  ['darken', 'Darken'],
  ['lighten', 'Lighten'],
  ['color-dodge', 'Colour dodge'],
  ['color-burn', 'Colour burn'],
  ['hard-light', 'Hard light'],
  ['soft-light', 'Soft light'],
  ['difference', 'Difference'],
  ['exclusion', 'Exclusion'],
  ['hue', 'Hue'],
  ['saturation', 'Saturation'],
  ['color', 'Colour'],
  ['luminosity', 'Luminosity'],
];

export interface Adjust {
  /** Percent change, −100 to 100. */
  brightness: number;
  contrast: number;
  saturation: number;
  /** Degrees. */
  hue: number;
  /** Pixels, at the document's scale. */
  blur: number;
}

export const NO_ADJUST: Adjust = { brightness: 0, contrast: 0, saturation: 0, hue: 0, blur: 0 };

interface LayerBase {
  id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  /** 0–1. */
  opacity: number;
  blend: Blend;
  /** Centre of the layer in document pixels. */
  x: number;
  y: number;
  scale: number;
  /** Degrees clockwise. */
  rotation: number;
  flipH: boolean;
  flipV: boolean;
  adjust: Adjust;
  /** Alpha mask in the layer's own pixel space (white shows, transparent hides), or none. */
  maskId: string | null;
}

export interface ImageLayer extends LayerBase {
  kind: 'image';
  bitmapId: string;
  width: number;
  height: number;
}

export interface TextLayer extends LayerBase {
  kind: 'text';
  text: string;
  font: string;
  size: number;
  weight: number;
  color: string;
  align: 'left' | 'center' | 'right';
  stroke: { color: string; width: number } | null;
  shadow: boolean;
}

export interface ShapeLayer extends LayerBase {
  kind: 'shape';
  shape: 'rect' | 'ellipse';
  width: number;
  height: number;
  fill: string | null;
  stroke: { color: string; width: number } | null;
  radius: number;
}

export type Layer = ImageLayer | TextLayer | ShapeLayer;

export interface Doc {
  width: number;
  height: number;
  /** Null is transparent. */
  background: string | null;
  /** Bottom to top. */
  layers: Layer[];
}

export const MAX_SIDE = 8192;

export function newDoc(width: number, height: number, background: string | null = '#ffffff'): Doc {
  return { width: clampSide(width), height: clampSide(height), background, layers: [] };
}

export const clampSide = (n: number) => Math.max(1, Math.min(MAX_SIDE, Math.round(n)));

const base = (id: string, name: string, x: number, y: number): LayerBase => ({
  id,
  name,
  visible: true,
  locked: false,
  opacity: 1,
  blend: 'source-over',
  x,
  y,
  scale: 1,
  rotation: 0,
  flipH: false,
  flipV: false,
  adjust: { ...NO_ADJUST },
  maskId: null,
});

/** An image layer centred on the canvas, scaled down to fit inside it if larger. */
export function imageLayer(doc: Doc, id: string, name: string, bitmapId: string, width: number, height: number): ImageLayer {
  const fit = Math.min(1, doc.width / width, doc.height / height);
  return { ...base(id, name, doc.width / 2, doc.height / 2), kind: 'image', bitmapId, width, height, scale: fit };
}

export function textLayer(doc: Doc, id: string, text = 'Your text'): TextLayer {
  return {
    ...base(id, text.slice(0, 40) || 'Text', doc.width / 2, doc.height / 2),
    kind: 'text',
    text,
    font: '"IBM Plex Sans", system-ui, sans-serif',
    size: Math.max(12, Math.round(Math.min(doc.width, doc.height) / 10)),
    weight: 700,
    color: '#ffffff',
    align: 'center',
    stroke: { color: '#000000', width: 0 },
    shadow: true,
  };
}

export function shapeLayer(doc: Doc, id: string, shape: 'rect' | 'ellipse'): ShapeLayer {
  const s = Math.round(Math.min(doc.width, doc.height) / 3);
  return { ...base(id, shape === 'rect' ? 'Rectangle' : 'Ellipse', doc.width / 2, doc.height / 2), kind: 'shape', shape, width: s, height: s, fill: '#ff5a3c', stroke: null, radius: 0 };
}

export function addLayer(doc: Doc, layer: Layer, aboveId?: string | null): Doc {
  const layers = [...doc.layers];
  const i = aboveId ? layers.findIndex((l) => l.id === aboveId) : -1;
  layers.splice(i >= 0 ? i + 1 : layers.length, 0, layer);
  return { ...doc, layers };
}

export function updateLayer<L extends Layer>(doc: Doc, id: string, patch: Partial<Omit<L, 'id' | 'kind'>>): Doc {
  return { ...doc, layers: doc.layers.map((l) => (l.id === id ? ({ ...l, ...patch } as Layer) : l)) };
}

export function removeLayer(doc: Doc, id: string): Doc {
  return { ...doc, layers: doc.layers.filter((l) => l.id !== id) };
}

export function duplicateLayer(doc: Doc, id: string, newId: string): Doc {
  const l = doc.layers.find((x) => x.id === id);
  if (!l) return doc;
  // The copy shares the mask pixels; masks are never changed in place, so sharing is safe.
  return addLayer(doc, { ...l, id: newId, name: `${l.name} copy`, x: l.x + 20, y: l.y + 20 }, id);
}

export function moveLayer(doc: Doc, id: string, to: 'up' | 'down' | 'top' | 'bottom'): Doc {
  const layers = [...doc.layers];
  const i = layers.findIndex((l) => l.id === id);
  if (i < 0) return doc;
  const [l] = layers.splice(i, 1);
  const j = to === 'up' ? Math.min(layers.length, i + 1) : to === 'down' ? Math.max(0, i - 1) : to === 'top' ? layers.length : 0;
  layers.splice(j, 0, l!);
  return { ...doc, layers };
}

/** Change the canvas size, keeping layers where they are relative to the chosen anchor. */
export function resizeCanvas(doc: Doc, width: number, height: number, anchor: 'center' | 'top-left' = 'center'): Doc {
  const w = clampSide(width);
  const h = clampSide(height);
  const dx = anchor === 'center' ? (w - doc.width) / 2 : 0;
  const dy = anchor === 'center' ? (h - doc.height) / 2 : 0;
  return { ...doc, width: w, height: h, layers: doc.layers.map((l) => ({ ...l, x: l.x + dx, y: l.y + dy })) };
}

/** Content size of a layer in its own pixels (text needs a measured size from the renderer). */
export function layerSize(l: Layer, textSize?: { width: number; height: number }): { width: number; height: number } {
  if (l.kind === 'text') return textSize ?? { width: l.size * Math.max(1, l.text.length) * 0.6, height: l.size * 1.2 * l.text.split('\n').length };
  return { width: l.width, height: l.height };
}

/** Document point → layer-local pixel (origin at the layer's top-left), undoing move, turn, flip and scale. */
export function toLayerSpace(l: Layer, size: { width: number; height: number }, px: number, py: number): { x: number; y: number } {
  const r = (-l.rotation * Math.PI) / 180;
  const dx = px - l.x;
  const dy = py - l.y;
  let x = (dx * Math.cos(r) - dy * Math.sin(r)) / l.scale;
  let y = (dx * Math.sin(r) + dy * Math.cos(r)) / l.scale;
  if (l.flipH) x = -x;
  if (l.flipV) y = -y;
  return { x: x + size.width / 2, y: y + size.height / 2 };
}

export function hitTest(l: Layer, size: { width: number; height: number }, px: number, py: number): boolean {
  const p = toLayerSpace(l, size, px, py);
  return p.x >= 0 && p.y >= 0 && p.x <= size.width && p.y <= size.height;
}

/** CSS filter string for a layer's adjustments ('none' when there are none). */
export function filterOf(a: Adjust, scale = 1): string {
  const parts: string[] = [];
  if (a.brightness) parts.push(`brightness(${100 + a.brightness}%)`);
  if (a.contrast) parts.push(`contrast(${100 + a.contrast}%)`);
  if (a.saturation) parts.push(`saturate(${100 + a.saturation}%)`);
  if (a.hue) parts.push(`hue-rotate(${a.hue}deg)`);
  if (a.blur > 0) parts.push(`blur(${(a.blur * scale).toFixed(2)}px)`);
  return parts.length ? parts.join(' ') : 'none';
}

/** Undo history of immutable documents, with a size limit. */
export interface History {
  past: Doc[];
  present: Doc;
  future: Doc[];
}

export const HISTORY_LIMIT = 40;

export function startHistory(doc: Doc): History {
  return { past: [], present: doc, future: [] };
}

export function commit(h: History, next: Doc): History {
  if (next === h.present) return h;
  return { past: [...h.past, h.present].slice(-HISTORY_LIMIT), present: next, future: [] };
}

export function undo(h: History): History {
  const prev = h.past[h.past.length - 1];
  return prev ? { past: h.past.slice(0, -1), present: prev, future: [h.present, ...h.future] } : h;
}

export function redo(h: History): History {
  const next = h.future[0];
  return next ? { past: [...h.past, h.present], present: next, future: h.future.slice(1) } : h;
}

/** Every pixel asset id any document in the history uses, so unused ones can be freed. */
export function assetsInUse(h: History): Set<string> {
  const ids = new Set<string>();
  for (const d of [...h.past, h.present, ...h.future])
    for (const l of d.layers) {
      if (l.kind === 'image') ids.add(l.bitmapId);
      if (l.maskId) ids.add(l.maskId);
    }
  return ids;
}
