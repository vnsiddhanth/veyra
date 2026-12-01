import { describe, expect, it } from 'vitest';
import {
  addLayer,
  assetsInUse,
  commit,
  duplicateLayer,
  filterOf,
  hitTest,
  HISTORY_LIMIT,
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
} from './doc';

const doc = () => newDoc(1000, 500);
const names = (d: ReturnType<typeof doc>) => d.layers.map((l) => l.id);

describe('layers', () => {
  it('adds on top, or just above a chosen layer', () => {
    let d = addLayer(doc(), shapeLayer(doc(), 'a', 'rect'));
    d = addLayer(d, shapeLayer(d, 'b', 'rect'));
    d = addLayer(d, shapeLayer(d, 'c', 'ellipse'), 'a');
    expect(names(d)).toEqual(['a', 'c', 'b']);
  });
  it('moves up, down, to the top and bottom', () => {
    let d = doc();
    for (const id of ['a', 'b', 'c']) d = addLayer(d, shapeLayer(d, id, 'rect'));
    expect(names(moveLayer(d, 'a', 'up'))).toEqual(['b', 'a', 'c']);
    expect(names(moveLayer(d, 'c', 'down'))).toEqual(['a', 'c', 'b']);
    expect(names(moveLayer(d, 'a', 'top'))).toEqual(['b', 'c', 'a']);
    expect(names(moveLayer(d, 'c', 'bottom'))).toEqual(['c', 'a', 'b']);
    expect(names(moveLayer(d, 'c', 'up'))).toEqual(['a', 'b', 'c']);
  });
  it('updates, duplicates (offset, shared mask) and removes', () => {
    let d = addLayer(doc(), { ...shapeLayer(doc(), 'a', 'rect'), maskId: 'm1' });
    d = updateLayer(d, 'a', { opacity: 0.5, blend: 'multiply' });
    expect(d.layers[0]).toMatchObject({ opacity: 0.5, blend: 'multiply' });
    d = duplicateLayer(d, 'a', 'a2');
    expect(d.layers[1]).toMatchObject({ id: 'a2', name: 'Rectangle copy', maskId: 'm1', x: 520, y: 270 });
    expect(names(removeLayer(d, 'a'))).toEqual(['a2']);
  });
  it('fits a large image inside the canvas', () => {
    const l = imageLayer(doc(), 'i', 'photo', 'bmp', 4000, 1000);
    expect(l.scale).toBe(0.25);
    expect([l.x, l.y]).toEqual([500, 250]);
    expect(imageLayer(doc(), 'i', 'small', 'bmp', 100, 100).scale).toBe(1);
  });
  it('sizes new text to the canvas', () => expect(textLayer(doc(), 't').size).toBe(50));
});

describe('canvas size', () => {
  it('keeps layers centred when the canvas grows from the centre', () => {
    const d = resizeCanvas(addLayer(doc(), shapeLayer(doc(), 'a', 'rect')), 1200, 700);
    expect([d.width, d.height]).toEqual([1200, 700]);
    expect([d.layers[0]!.x, d.layers[0]!.y]).toEqual([600, 350]);
  });
  it('clamps impossible sizes', () => {
    const d = resizeCanvas(doc(), 0, 99_999);
    expect([d.width, d.height]).toEqual([1, 8192]);
  });
});

describe('geometry', () => {
  const size = { width: 200, height: 100 };
  const l = { ...shapeLayer(doc(), 'a', 'rect'), width: 200, height: 100, x: 500, y: 250 };
  it('maps the layer centre to its middle pixel', () => expect(toLayerSpace(l, size, 500, 250)).toEqual({ x: 100, y: 50 }));
  it('undoes rotation, scale and flips', () => {
    const turned = { ...l, rotation: 90, scale: 2 };
    // 90° clockwise at 2×: the layer's right edge now points down, 200 px from the centre.
    const p = toLayerSpace(turned, size, 500, 250 + 200);
    expect(p.x).toBeCloseTo(200);
    expect(p.y).toBeCloseTo(50);
    expect(toLayerSpace({ ...l, flipH: true }, size, 400, 250).x).toBeCloseTo(200);
  });
  it('hit-tests inside the transformed box only', () => {
    expect(hitTest(l, size, 590, 290)).toBe(true);
    expect(hitTest(l, size, 610, 250)).toBe(false);
    expect(hitTest({ ...l, rotation: 90 }, size, 500, 340)).toBe(true);
  });
});

describe('filterOf', () => {
  it('is none without adjustments', () => expect(filterOf(NO_ADJUST)).toBe('none'));
  it('builds a CSS filter, scaling blur with the preview', () =>
    expect(filterOf({ brightness: 20, contrast: -10, saturation: 0, hue: 30, blur: 4 }, 0.5)).toBe('brightness(120%) contrast(90%) hue-rotate(30deg) blur(2.00px)'));
});

describe('history', () => {
  it('undoes and redoes, and a new edit clears redo', () => {
    let h = startHistory(doc());
    const d1 = addLayer(h.present, shapeLayer(h.present, 'a', 'rect'));
    h = commit(h, d1);
    const d2 = updateLayer(d1, 'a', { opacity: 0.3 });
    h = commit(h, d2);
    h = undo(h);
    expect(h.present).toBe(d1);
    h = redo(h);
    expect(h.present).toBe(d2);
    h = undo(commit(undo(h), removeLayer(d1, 'a')));
    expect(h.future).toHaveLength(1);
  });
  it('keeps a bounded number of steps', () => {
    let h = startHistory(doc());
    for (let i = 0; i < HISTORY_LIMIT + 10; i++) h = commit(h, updateLayer(addLayer(h.present, shapeLayer(h.present, `l${i}`, 'rect')), `l${i}`, {}));
    expect(h.past).toHaveLength(HISTORY_LIMIT);
  });
  it('lists every bitmap and mask still reachable by undo or redo', () => {
    let h = startHistory(doc());
    h = commit(h, addLayer(h.present, imageLayer(h.present, 'i', 'p', 'bmp1', 10, 10)));
    h = commit(h, updateLayer(h.present, 'i', { maskId: 'm1' }));
    h = commit(h, updateLayer(h.present, 'i', { maskId: 'm2' }));
    expect([...assetsInUse(h)].sort()).toEqual(['bmp1', 'm1', 'm2']);
  });
});
