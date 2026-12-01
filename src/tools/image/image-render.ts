import { MediaError } from '@/media-engine';
import { adjustPixels, FORMAT_LABEL, FORMAT_MIME, outputSize, place, sizeProblem, type Anchor, type ImageFormat, type ImageSettings } from './image-ops';

/** Decode a still image, applying its camera orientation (EXIF) so it is upright. */
export async function decodeImage(file: File): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch (e) {
    throw new MediaError(
      'unsupported-codec',
      'This browser can’t open this image. HEIC photos from iPhones and RAW camera files need saving as JPEG or PNG first.',
      String(e),
    );
  }
}

type Canvas = OffscreenCanvas | HTMLCanvasElement;
type Ctx = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

function makeCanvas(width: number, height: number): Canvas {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  return c;
}

/**
 * Draw the image with every setting applied, in order: crop, turn and flip, resize, colour, text,
 * watermark. `scale` below 1 draws a smaller copy for the live preview.
 */
export function renderImage(bmp: ImageBitmap, s: ImageSettings, scale = 1): Canvas {
  const out = outputSize(bmp.width, bmp.height, s);
  const problem = sizeProblem(out.width, out.height);
  if (problem) throw new MediaError('too-large', problem);
  const w = Math.max(1, Math.round(out.width * scale));
  const h = Math.max(1, Math.round(out.height * scale));
  const canvas = makeCanvas(w, h);
  const ctx = canvas.getContext('2d') as Ctx | null;
  if (!ctx) throw new MediaError('out-of-memory', 'This browser could not create an image this large.');
  ctx.imageSmoothingQuality = 'high';
  // JPEG has no transparency: transparent areas would turn black, so put them on white.
  if (s.format === 'jpeg') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
  }

  const c = s.crop ?? { left: 0, top: 0, width: bmp.width, height: bmp.height };
  const sideways = s.rotate === 90 || s.rotate === 270;
  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.rotate((s.rotate * Math.PI) / 180);
  ctx.scale(s.flipH ? -1 : 1, s.flipV ? -1 : 1);
  const dw = sideways ? h : w;
  const dh = sideways ? w : h;
  ctx.drawImage(bmp, c.left, c.top, c.width, c.height, -dw / 2, -dh / 2, dw, dh);
  ctx.restore();

  if (s.brightness || s.contrast || s.saturation) {
    const img = ctx.getImageData(0, 0, w, h);
    adjustPixels(img.data, s.brightness, s.contrast, s.saturation);
    ctx.putImageData(img, 0, 0);
  }
  if (s.text?.value.trim()) drawText(ctx, w, h, s.text.value, s.text.sizePct, s.text.color, s.text.anchor, 1, s.text.shadow);
  if (s.watermark?.value.trim()) drawText(ctx, w, h, s.watermark.value, s.watermark.sizePct, '#ffffff', s.watermark.anchor, s.watermark.opacity, true);
  return canvas;
}

function drawText(ctx: Ctx, w: number, h: number, value: string, sizePct: number, color: string, anchor: Anchor, opacity: number, shadow: boolean) {
  const lines = value.split('\n');
  const size = Math.max(6, (Math.min(w, h) * sizePct) / 100);
  const lineH = size * 1.2;
  const margin = Math.min(w, h) * 0.04;
  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.font = `600 ${size}px "IBM Plex Sans", system-ui, sans-serif`;
  ctx.textBaseline = 'top';
  const blockW = Math.max(...lines.map((l) => ctx.measureText(l).width));
  const blockH = lineH * lines.length;
  const { x, y } = place(anchor, w - blockW - margin * 2, h - blockH - margin * 2);
  ctx.textAlign = anchor.endsWith('left') ? 'left' : anchor.endsWith('right') ? 'right' : 'center';
  const tx = margin + x + (ctx.textAlign === 'left' ? 0 : ctx.textAlign === 'right' ? blockW : blockW / 2);
  if (shadow) {
    ctx.shadowColor = 'rgba(0,0,0,0.6)';
    ctx.shadowBlur = size * 0.15;
    ctx.shadowOffsetY = size * 0.05;
  }
  ctx.fillStyle = color;
  lines.forEach((l, i) => ctx.fillText(l, tx, margin + y + i * lineH));
  ctx.restore();
}

/** Encode, refusing to hand back a different format if the browser can't write the one asked for. */
export async function encodeImage(canvas: Canvas, format: ImageFormat, quality: number): Promise<Blob> {
  const type = FORMAT_MIME[format];
  const q = format === 'png' ? undefined : quality;
  const blob =
    'convertToBlob' in canvas
      ? await canvas.convertToBlob({ type, quality: q })
      : await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, q));
  if (!blob || blob.size === 0) throw new MediaError('no-encoder', 'This browser could not save the image.');
  if (blob.type === type) return blob;
  // Safari's canvas cannot write WebP (it quietly returns a PNG). Use libwebp compiled to WebAssembly
  // (Squoosh's encoder, loaded only when needed) so WebP works there too.
  if (format === 'webp') return encodeWebpWasm(canvas, quality);
  throw new MediaError('no-encoder', `This browser can’t save ${FORMAT_LABEL[format]} images. Choose another format.`);
}

async function encodeWebpWasm(canvas: Canvas, quality: number): Promise<Blob> {
  const g = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
  if (!g) throw new MediaError('no-encoder', 'This browser could not save the image.');
  const pixels = g.getImageData(0, 0, canvas.width, canvas.height);
  try {
    const { default: encode } = await import('@jsquash/webp/encode');
    const bytes = await encode(pixels, { quality: Math.round(Math.min(1, Math.max(0, quality)) * 100) });
    return new Blob([bytes], { type: 'image/webp' });
  } catch {
    throw new MediaError('no-encoder', 'This browser can’t save WebP images. Choose another format.');
  }
}

export interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

/** Re-open the saved file and check it is the image we meant to make. */
export async function validateImage(blob: Blob, format: ImageFormat, width: number, height: number): Promise<Check[]> {
  let decoded: ImageBitmap | null = null;
  try {
    decoded = await createImageBitmap(blob);
  } catch {
    /* reported below */
  }
  const checks: Check[] = [
    { name: 'Opens', ok: !!decoded, detail: decoded ? 'The saved file decodes as an image' : 'The saved file could not be opened' },
    { name: 'Format', ok: blob.type === FORMAT_MIME[format], detail: blob.type || 'unknown' },
    { name: 'Size', ok: !!decoded && decoded.width === width && decoded.height === height, detail: decoded ? `${decoded.width}×${decoded.height}` : '—' },
    { name: 'Not empty', ok: blob.size > 0, detail: `${blob.size.toLocaleString('en')} bytes` },
  ];
  decoded?.close();
  return checks;
}
