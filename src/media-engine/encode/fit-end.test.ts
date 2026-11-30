import { describe, expect, it } from 'vitest';
import { fitPacket } from './fit-end';

describe('fitPacket', () => {
  it('keeps packets that end before the cut', () => expect(fitPacket(1, 0.5, 2)).toEqual({ timestamp: 1, duration: 0.5 }));
  it('shortens a held frame so it ends exactly at the cut', () => expect(fitPacket(1.9, 1.5, 2)).toEqual({ timestamp: 1.9, duration: expect.closeTo(0.1, 9) }));
  it('drops packets that start at or after the cut', () => {
    expect(fitPacket(2, 0.5, 2)).toBeNull();
    expect(fitPacket(2.5, 0.5, 2)).toBeNull();
  });
});
