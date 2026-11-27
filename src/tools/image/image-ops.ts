/**
 * Pure geometry and settings for the image tools. Pixels are drawn in ImageTool; everything here is
 * plain arithmetic so it can be unit-tested without a browser.
 */

export type ImageFormat = 'jpeg' | 'png' | 'webp';

export const FORMAT_MIME: Record<ImageFormat, string> = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
export const FORMAT_EXT: Record<ImageFormat, string> = { jpeg: 'jpg', png: 'png', webp: 'webp' };
export const FORMAT_LABEL: Record<ImageFormat, string> = { jpeg: 'JPEG', png: 'PNG', webp: 'WebP' };

/** The biggest image the tools will process. Larger canvases fail or exhaust memory in some browsers. */
export const MAX_PIXELS = 50_000_000;
export const MAX_SIDE = 16_384;

export type Anchor = 'top-left' | 'top' | 'top-right' | 'left' | 'center' | 'right' | 'bottom-left' | 'bottom' | 'bottom-right';

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ImageSettings {
  format: ImageFormat;
  /** 0.1 to 1. Ignored for PNG. */
  quality: number;
  /** Source region to keep, in source pixels. Null keeps the whole image. */
  crop: Rect | null;
  /** Clockwise quarter turns. */
  rotate: 0 | 90 | 180 | 270;
  flipH: boolean;
  flipV: boolean;
  /** Output size after crop and rotation. Null keeps that size. */
  resize: { width: number; height: number } | null;
  /** -100 to 100. */
  brightness: number;
  contrast: number;
  saturation: number;
  text: { value: string; sizePct: number; color: string; anchor: Anchor; shadow: boolean } | null;
  watermark: { value: string; sizePct: number; opacity: number; anchor: Anchor } | null;
}

export const DEFAULT_SETTINGS: ImageSettings = {
  format: 'png',
  quality: 0.85,
  crop: null,
  rotate: 0,
  flipH: false,
  flipV: false,
  resize: null,
  brightness: 0,
  contrast: 0,
  saturation: 0,
  text: null,
  watermark: null,
};

/** The format to keep by default: the input's own, when browsers can write it. */
export function defaultFormat(mimeType: string): ImageFormat {
  if (mimeType === 'image/jpeg') return 'jpeg';
  if (mimeType === 'image/webp') return 'webp';
  return 'png';
}

/** Size after cropping and turning, before any resize. */
export function orientedSize(width: number, height: number, s: Pick<ImageSettings, 'crop' | 'rotate'>): { width: number; height: number } {
  const w = s.crop ? s.crop.width : width;
  const h = s.crop ? s.crop.height : height;
  return s.rotate === 90 || s.rotate === 270 ? { width: h, height: w } : { width: w, height: h };
}

/** Final output size. */
export function outputSize(width: number, height: number, s: Pick<ImageSettings, 'crop' | 'rotate' | 'resize'>): { width: number; height: number } {
  return s.resize ? { width: Math.round(s.resize.width), height: Math.round(s.resize.height) } : orientedSize(width, height, s);
}

/** Fit inside a box, keeping the aspect ratio. Never upscales unless asked. */
export function fitInside(width: number, height: number, maxW: number, maxH: number, upscale = false): { width: number; height: number } {
  let scale = Math.min(maxW / width, maxH / height);
  if (!upscale) scale = Math.min(1, scale);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Height for a new width (or the reverse) that keeps the aspect ratio. */
export function keepAspect(width: number, height: number, newWidth: number): number {
  return Math.max(1, Math.round((newWidth * height) / width));
}

/** The largest centred-on-anchor region with the given aspect ratio. */
export function cropToAspect(width: number, height: number, aspect: number, anchor: Anchor = 'center'): Rect {
  let w = width;
  let h = Math.round(width / aspect);
  if (h > height) {
    h = height;
    w = Math.round(height * aspect);
  }
  const { x, y } = place(anchor, width - w, height - h);
  return { left: Math.round(x), top: Math.round(y), width: w, height: h };
}

/** Offset inside free space for an anchor: 0, half or all of it. */
export function place(anchor: Anchor, freeW: number, freeH: number): { x: number; y: number } {
  const col = anchor.endsWith('left') ? 0 : anchor.endsWith('right') ? 1 : 0.5;
  const row = anchor.startsWith('top') ? 0 : anchor.startsWith('bottom') ? 1 : 0.5;
  return { x: freeW * col, y: freeH * row };
}

/** Why an image can't be processed, or null when it can. */
export function sizeProblem(width: number, height: number): string | null {
  if (width < 1 || height < 1) return 'The size must be at least 1 × 1 pixel.';
  if (width > MAX_SIDE || height > MAX_SIDE) return `Each side must be ${MAX_SIDE.toLocaleString('en')} pixels or less.`;
  if (width * height > MAX_PIXELS) return `The image must be ${MAX_PIXELS / 1_000_000} megapixels or less.`;
  return null;
}

/**
 * Brightness, contrast and saturation on RGBA pixels, in place. Written by hand rather than with
 * the canvas `filter` property, which Safari does not support.
 */
export function adjustPixels(data: Uint8ClampedArray, brightness: number, contrast: number, saturation: number): void {
  if (!brightness && !contrast && !saturation) return;
  const b = (brightness / 100) * 255;
  const c = contrast > 0 ? 1 + (contrast / 100) * 2 : 1 + contrast / 100;
  const s = 1 + saturation / 100;
  for (let i = 0; i < data.length; i += 4) {
    let r = (data[i]! - 128) * c + 128 + b;
    let g = (data[i + 1]! - 128) * c + 128 + b;
    let bl = (data[i + 2]! - 128) * c + 128 + b;
    const grey = 0.2126 * r + 0.7152 * g + 0.0722 * bl;
    r = grey + (r - grey) * s;
    g = grey + (g - grey) * s;
    bl = grey + (bl - grey) * s;
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = bl;
  }
}

/** Output file name: the input's base name, what was done, and the new extension. */
export function outputName(inputName: string, suffix: string, format: ImageFormat): string {
  const dot = inputName.lastIndexOf('.');
  const base = (dot > 0 ? inputName.slice(0, dot) : inputName) || 'image';
  return `${base}-${suffix}.${FORMAT_EXT[format]}`;
}
