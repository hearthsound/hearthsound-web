/**
 * Tests for the quality label shown in Now Playing.
 */
import { describe, expect, it } from 'vitest';

import type { Child } from '#lib/subsonic/types';
import { qualityLabel } from './quality';

/**
 * Builds a song with the given suffix and vendor quality block.
 *
 * @param suffix The file suffix.
 * @param bitDepth The sample bit depth.
 * @param sampleRate The sample rate in hertz.
 * @param bitrateKbps The average bitrate.
 * @param lossless Whether the file is lossless.
 * @returns The song.
 */
function song(
  suffix: string,
  bitDepth: number,
  sampleRate: number,
  bitrateKbps: number,
  lossless: boolean
): Child {
  return {
    id: 'tr_1',
    suffix,
    hearthsound: {
      availability: 'local',
      inLibrary: true,
      disliked: false,
      origin: 'library',
      quality: { format: suffix, bitrateKbps, sampleRate, bitDepth, lossless }
    }
  };
}

describe('quality label', () => {
  it('leaves a plain lossless file at its format name', () => {
    expect(qualityLabel(song('flac', 16, 44100, 900, true))).toBe('FLAC');
  });

  it('names the depth and rate of a hi-res file', () => {
    expect(qualityLabel(song('flac', 24, 96000, 2000, true))).toBe('FLAC 24-bit/96 kHz');
    expect(qualityLabel(song('flac', 24, 44100, 1500, true))).toBe('FLAC 24-bit/44.1 kHz');
  });

  it('names the bitrate of a lossy file', () => {
    expect(qualityLabel(song('mp3', 0, 44100, 320, false))).toBe('MP3 320');
  });

  it('keeps the format name when the bitrate is unknown', () => {
    expect(qualityLabel({ id: 'tr_1', suffix: 'opus' })).toBe('OPUS');
  });

  it('has no label when the suffix is empty', () => {
    expect(qualityLabel({ id: 'tr_1', suffix: '' })).toBeNull();
    expect(qualityLabel({ id: 'tr_1' })).toBeNull();
  });
});
