/**
 * Drawing for the layered image editor: the whole document (for the screen and for export), single
 * layers, text measurement and mask painting. Everything is Canvas 2D, so it works in every browser;
 * layer adjustments use canvas filters where the browser has them.
 */
import { filterOf, layerSize, type Doc, type Layer, type TextLayer } from './doc';

export type Pixels = (ImageBitmap | OffscreenCanvas | HTMLCanvasElement) & { width: number; height: number };
export type Assets = Map<string, Pixels>;
type Canvas2D = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

export function makeCanvas(w: number, h: number): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(Math.max(1, w), Math.max(1, h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  return c;
}
const ctx2d = (c: OffscreenCanvas | HTMLCanvasElement) => c.getContext('2d') as Canvas2D;

/** Whether this browser applies canvas filters (Safari doesn't); adjustments are skipped without them. */
export const canvasFilters = (() => {
  try {
    const c = makeCanvas(1, 1);
    const x = ctx2d(c);
    x.filter = 'blur(1px)';
    return x.filter === 'blur(1px)';
  } catch {
    return false;
  }
})();

const textCache = new Map<string, { width: number; height: number }>();
const fontOf = (l: TextLayer) => `${l.weight} ${l.size}px ${l.font}`;

export function measureText(l: TextLayer): { width: number; height: number } {
  const key = `${fontOf(l)}|${l.text}|${l.stroke?.width ?? 0}`;
  const hit = textCache.get(key);
  if (hit) return hit;
  const x = ctx2d(makeCanvas(1, 1));
  x.font = fontOf(l);
  const lines = l.text.split('\n');
  const pad = (l.stroke?.width ?? 0) + (l.shadow ? l.size * 0.1 : 0);
  const size = { width: Math.ceil(Math.max(1, ...lines.map((t) => x.measureText(t).width)) + pad * 2), height: Math.ceil(lines.length * l.size * 1.2 + pad * 2) };
  if (textCache.size > 500) textCache.clear();
  textCache.set(key, size);
  return size;
}

export const sizeOf = (l: Layer) => layerSize(l, l.kind === 'text' ? measureText(l) : undefined);

/** Draw a layer's own pixels in its local space (0,0 at its top-left). */
function drawContent(x: Canvas2D, l: Layer, assets: Assets, size: { width: number; height: number }) {
  if (l.kind === 'image') {
    const bmp = assets.get(l.bitmapId);
    if (bmp) x.drawImage(bmp, 0, 0, l.width, l.height);
  } else if (l.kind === 'shape') {
    x.beginPath();
    if (l.shape === 'ellipse') x.ellipse(l.width / 2, l.height / 2, l.width / 2, l.height / 2, 0, 0, Math.PI * 2);
    else if (l.radius > 0) x.roundRect(0, 0, l.width, l.height, Math.min(l.radius, l.width / 2, l.height / 2));
    else x.rect(0, 0, l.width, l.height);
    if (l.fill) {
      x.fillStyle = l.fill;
      x.fill();
    }
    if (l.stroke && l.stroke.width > 0) {
      x.strokeStyle = l.stroke.color;
      x.lineWidth = l.stroke.width;
      x.stroke();
    }
  } else {
    x.font = fontOf(l);
    x.textBaseline = 'top';
    x.textAlign = l.align;
    const pad = (l.stroke?.width ?? 0) + (l.shadow ? l.size * 0.1 : 0);
    const ax = l.align === 'left' ? pad : l.align === 'right' ? size.width - pad : size.width / 2;
    l.text.split('\n').forEach((line, i) => {
      const y = pad + i * l.size * 1.2;
      if (l.shadow) {
        x.shadowColor = 'rgba(0,0,0,0.55)';
        x.shadowBlur = l.size * 0.12;
        x.shadowOffsetY = l.size * 0.04;
      }
      if (l.stroke && l.stroke.width > 0) {
        x.lineJoin = 'round';
        x.strokeStyle = l.stroke.color;
        x.lineWidth = l.stroke.width * 2;
        x.strokeText(line, ax, y);
      }
      x.fillStyle = l.color;
      x.fillText(line, ax, y);
      x.shadowColor = 'transparent';
    });
  }
}

/** Apply a layer's move, turn, flip and scale (after `scale` for the output size). */
function placeLayer(x: Canvas2D, l: Layer, size: { width: number; height: number }, scale: number) {
  x.setTransform(scale, 0, 0, scale, 0, 0);
  x.translate(l.x, l.y);
  x.rotate((l.rotation * Math.PI) / 180);
  x.scale(l.scale * (l.flipH ? -1 : 1), l.scale * (l.flipV ? -1 : 1));
  x.translate(-size.width / 2, -size.height / 2);
}

export interface RenderOptions {
  /** Output pixels per document pixel. */
  scale: number;
  /** Draw a checkerboard where the image is transparent (screen only, never in exports). */
  checker?: boolean;
}

/** Draw the whole document. Layers are composited bottom to top with their opacity and blend mode. */
export function renderDoc(target: OffscreenCanvas | HTMLCanvasElement, doc: Doc, assets: Assets, o: RenderOptions): void {
  const W = Math.max(1, Math.round(doc.width * o.scale));
  const H = Math.max(1, Math.round(doc.height * o.scale));
  if (target.width !== W) target.width = W;
  if (target.height !== H) target.height = H;
  const out = ctx2d(target);
  out.setTransform(1, 0, 0, 1, 0, 0);
  out.globalAlpha = 1;
  out.globalCompositeOperation = 'source-over';
  out.clearRect(0, 0, W, H);
  if (o.checker) {
    const s = 12;
    out.fillStyle = '#d9d9d9';
    out.fillRect(0, 0, W, H);
    out.fillStyle = '#f4f4f4';
    for (let y = 0; y < H; y += s) for (let x = (y / s) % 2 ? s : 0; x < W; x += s * 2) out.fillRect(x, y, s, s);
  }
  if (doc.background) {
    out.fillStyle = doc.background;
    out.fillRect(0, 0, W, H);
  }
  const layerCanvas = makeCanvas(W, H);
  const lx = ctx2d(layerCanvas);
  for (const l of doc.layers) {
    if (!l.visible || l.opacity <= 0) continue;
    const size = sizeOf(l);
    lx.setTransform(1, 0, 0, 1, 0, 0);
    lx.globalCompositeOperation = 'source-over';
    lx.clearRect(0, 0, W, H);
    placeLayer(lx, l, size, o.scale);
    if (canvasFilters) lx.filter = filterOf(l.adjust, o.scale);
    drawContent(lx, l, assets, size);
    if (canvasFilters) lx.filter = 'none';
    const mask = l.maskId ? assets.get(l.maskId) : undefined;
    if (mask) {
      lx.globalCompositeOperation = 'destination-in';
      lx.drawImage(mask, 0, 0, size.width, size.height);
    }
    out.setTransform(1, 0, 0, 1, 0, 0);
    out.globalAlpha = l.opacity;
    out.globalCompositeOperation = l.blend;
    out.drawImage(layerCanvas, 0, 0);
  }
  out.globalAlpha = 1;
  out.globalCompositeOperation = 'source-over';
}

/** A fully visible mask at the layer's size. */
export function blankMask(width: number, height: number): OffscreenCanvas | HTMLCanvasElement {
  const c = makeCanvas(Math.round(width), Math.round(height));
  const x = ctx2d(c);
  x.fillStyle = '#ffffff';
  x.fillRect(0, 0, c.width, c.height);
  return c;
}

/** A copy of a mask, so the original stays untouched for undo. */
export function cloneMask(src: Pixels): OffscreenCanvas | HTMLCanvasElement {
  const c = makeCanvas(src.width, src.height);
  ctx2d(c).drawImage(src, 0, 0);
  return c;
}

/** Turn a matte (one byte per pixel) into a mask canvas, sized to the layer. */
export function maskFromAlpha(alpha: Uint8ClampedArray, w: number, h: number, layerW: number, layerH: number): OffscreenCanvas | HTMLCanvasElement {
  const src = makeCanvas(w, h);
  const img = new ImageData(w, h);
  for (let i = 0; i < alpha.length; i++) {
    img.data[i * 4] = 255;
    img.data[i * 4 + 1] = 255;
    img.data[i * 4 + 2] = 255;
    img.data[i * 4 + 3] = alpha[i]!;
  }
  ctx2d(src).putImageData(img, 0, 0);
  if (w === Math.round(layerW) && h === Math.round(layerH)) return src;
  const c = makeCanvas(Math.round(layerW), Math.round(layerH));
  const x = ctx2d(c);
  x.imageSmoothingQuality = 'high';
  x.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

/** Paint one soft round dab on a mask: hide (erase) or reveal (restore). */
export function paintMask(mask: OffscreenCanvas | HTMLCanvasElement, x: number, y: number, radius: number, hardness: number, mode: 'hide' | 'reveal'): void {
  const c = ctx2d(mask);
  const g = c.createRadialGradient(x, y, radius * Math.min(0.99, hardness), x, y, radius);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  c.globalCompositeOperation = mode === 'hide' ? 'destination-out' : 'source-over';
  c.fillStyle = g;
  c.beginPath();
  c.arc(x, y, radius, 0, Math.PI * 2);
  c.fill();
  c.globalCompositeOperation = 'source-over';
}

/** The layer's own pixels as a PNG (for background removal). */
export async function layerPixels(l: Layer, assets: Assets): Promise<Blob> {
  const size = sizeOf(l);
  const c = makeCanvas(Math.round(size.width), Math.round(size.height));
  drawContent(ctx2d(c), l, assets, size);
  if (c instanceof OffscreenCanvas) return c.convertToBlob({ type: 'image/png' });
  return new Promise((resolve, reject) => (c as HTMLCanvasElement).toBlob((b) => (b ? resolve(b) : reject(new Error('Could not read the layer.'))), 'image/png'));
}
