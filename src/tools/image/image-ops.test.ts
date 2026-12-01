import { describe, expect, it } from 'vitest';
import { adjustPixels, cropToAspect, defaultFormat, fitInside, keepAspect, orientedSize, outputName, outputSize, place, sizeProblem } from './image-ops';

describe('image geometry', () => {
  it('swaps width and height for quarter turns, after cropping', () => {
    expect(orientedSize(4000, 3000, { crop: null, rotate: 90 })).toEqual({ width: 3000, height: 4000 });
    expect(orientedSize(4000, 3000, { crop: { left: 0, top: 0, width: 1000, height: 500 }, rotate: 270 })).toEqual({ width: 500, height: 1000 });
    expect(outputSize(4000, 3000, { crop: null, rotate: 180, resize: { width: 800, height: 600 } })).toEqual({ width: 800, height: 600 });
  });

  it('fits inside a box without upscaling unless asked', () => {
    expect(fitInside(4000, 3000, 1920, 1920)).toEqual({ width: 1920, height: 1440 });
    expect(fitInside(800, 600, 1920, 1920)).toEqual({ width: 800, height: 600 });
    expect(fitInside(800, 600, 1600, 1600, true)).toEqual({ width: 1600, height: 1200 });
    expect(keepAspect(4000, 3000, 1000)).toBe(750);
  });

  it('crops the largest region of an aspect ratio at the anchor', () => {
    expect(cropToAspect(1920, 1080, 1)).toEqual({ left: 420, top: 0, width: 1080, height: 1080 });
    expect(cropToAspect(1080, 1920, 1, 'top')).toEqual({ left: 0, top: 0, width: 1080, height: 1080 });
    expect(cropToAspect(1080, 1920, 1, 'bottom')).toEqual({ left: 0, top: 840, width: 1080, height: 1080 });
    expect(cropToAspect(1000, 1000, 4 / 5)).toEqual({ left: 100, top: 0, width: 800, height: 1000 });
    expect(place('bottom-right', 100, 50)).toEqual({ x: 100, y: 50 });
  });

  it('refuses sizes browsers cannot draw', () => {
    expect(sizeProblem(4000, 3000)).toBeNull();
    expect(sizeProblem(0, 10)).toMatch(/at least/);
    expect(sizeProblem(20000, 10)).toMatch(/16,384/);
    expect(sizeProblem(10000, 10000)).toMatch(/megapixels/);
  });

  it('keeps the input format browsers can write, and names outputs clearly', () => {
    expect(defaultFormat('image/jpeg')).toBe('jpeg');
    expect(defaultFormat('image/heic')).toBe('png');
    expect(outputName('holiday.photo.HEIC', 'resized', 'jpeg')).toBe('holiday.photo-resized.jpg');
    expect(outputName('.png', 'x', 'webp')).toBe('.png-x.webp');
  });
});

describe('colour adjustment', () => {
  const px = () => new Uint8ClampedArray([200, 100, 50, 255]);

  it('does nothing at zero', () => {
    const d = px();
    adjustPixels(d, 0, 0, 0);
    expect([...d]).toEqual([200, 100, 50, 255]);
  });

  it('brightens, removes colour at -100 saturation and never touches alpha', () => {
    const d = px();
    adjustPixels(d, 20, 0, 0);
    expect(d[0]).toBeGreaterThan(200);
    expect(d[3]).toBe(255);
    const g = px();
    adjustPixels(g, 0, 0, -100);
    expect(g[0]).toBe(g[1]);
    expect(g[1]).toBe(g[2]);
  });

  it('spreads values away from the middle with more contrast', () => {
    const d = px();
    adjustPixels(d, 0, 50, 0);
    expect(d[0]).toBeGreaterThan(200);
    expect(d[2]).toBeLessThan(50);
  });
});
