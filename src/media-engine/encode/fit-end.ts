/**
 * Cut a converted file's tail back to the requested end. A trim keeps every frame that starts before
 * the cut, and the container gives the last one its original length, so a long held frame (a paused
 * screen recording, a frozen variable-frame-rate clip) can run seconds past the end. This re-muxes the
 * packets without re-encoding: packets starting at or after the end are dropped, and the last one's
 * duration is shortened to finish exactly at the end.
 */
import {
  BufferTarget,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Output,
  StreamTarget,
  type AudioCodec,
  type StreamTargetChunk,
  type VideoCodec,
} from 'mediabunny';
import { openInput } from '../import/probe';
import { makeFormat } from './convert';
import type { OutputContainer } from '../core/types';
import { createScratchFile, deleteScratchFile } from './output-store';

/** Packet timing after the cut: null drops the packet. Pure, for tests. */
export function fitPacket(timestamp: number, duration: number, end: number): { timestamp: number; duration: number } | null {
  if (timestamp >= end - 1e-6) return null;
  return { timestamp, duration: Math.max(0, Math.min(duration, end - timestamp)) };
}

/**
 * Returns a file whose tracks all end by `end` seconds, or null if the file already does (or can't be
 * re-muxed into this container). The returned scratch name, if any, must be released by the caller.
 */
export async function fitEnd(file: File, container: OutputContainer, end: number, frame: number, scratchName: string): Promise<{ file: File; scratchName: string | null } | null> {
  const input = openInput(file);
  try {
    const tracks = (await input.getTracks()).filter((t) => t.isVideoTrack() || t.isAudioTrack());
    let last = 0;
    for (const t of tracks) last = Math.max(last, await t.computeDuration());
    if (last <= end + frame) return null;

    const scratch = await createScratchFile(scratchName);
    const target = scratch ? new StreamTarget(scratch.writable as unknown as WritableStream<StreamTargetChunk>, { chunked: true }) : new BufferTarget();
    const output = new Output({ format: makeFormat(container), target });
    try {
      const plan: { track: (typeof tracks)[number]; src: EncodedVideoPacketSource | EncodedAudioPacketSource }[] = [];
      for (const t of tracks) {
        if (t.isVideoTrack()) {
          const src = new EncodedVideoPacketSource(t.codec as VideoCodec);
          output.addVideoTrack(src, { rotation: t.rotation });
          plan.push({ track: t, src });
        } else if (t.isAudioTrack()) {
          const src = new EncodedAudioPacketSource(t.codec as AudioCodec);
          output.addAudioTrack(src);
          plan.push({ track: t, src });
        }
      }
      await output.start();
      for (const { track, src } of plan) {
        const sink = new EncodedPacketSink(track);
        const decoderConfig = await track.getDecoderConfig();
        let first = true;
        for await (const packet of sink.packets()) {
          const fit = fitPacket(packet.timestamp, packet.duration, end);
          if (!fit) continue;
          const p = fit.duration === packet.duration ? packet : packet.clone({ duration: fit.duration });
          await (src as EncodedVideoPacketSource).add(p, first ? ({ decoderConfig } as EncodedVideoChunkMetadata) : undefined);
          first = false;
        }
        src.close();
      }
      await output.finalize();
      const out = scratch ? new File([await scratch.handle.getFile()], file.name, { type: file.type }) : new File([(target as BufferTarget).buffer!], file.name, { type: file.type });
      return { file: out, scratchName: scratch?.name ?? null };
    } catch {
      await output.cancel().catch(() => undefined);
      if (scratch) {
        await scratch.writable.abort().catch(() => undefined);
        await deleteScratchFile(scratch.name);
      }
      return null;
    }
  } finally {
    input.dispose();
  }
}
