/**
 * The readable quality label of a song's stored file.
 */
import type { Child } from '#lib/subsonic/types';

/** The suffixes that name a lossless container. */
const LOSSLESS_SUFFIXES = new Set(['flac', 'wav', 'aiff', 'aif', 'wv']);

/**
 * Formats a sample rate in kilohertz with at most one decimal.
 *
 * @param sampleRate The sample rate in hertz.
 * @returns The rate in kilohertz, without a trailing `.0`.
 */
function kilohertz(sampleRate: number): string {
  return (sampleRate / 1000).toFixed(1).replace(/\.0$/, '');
}

/**
 * Returns the quality label of a song, for example `FLAC` or `MP3 320`.
 *
 * The vendor quality block of `getSong` wins over the OpenSubsonic fields when
 * the server reports it.
 *
 * @param song The song, as `getSong` reported it.
 * @returns The label, or `null` when the song has no suffix.
 */
export function qualityLabel(song: Child): string | null {
  const suffix = song.suffix?.trim().toLowerCase() ?? '';
  if (suffix === '') {
    return null;
  }
  const name = suffix.toUpperCase();
  const quality = song.hearthsound?.quality;
  const lossless = quality !== undefined ? quality.lossless : LOSSLESS_SUFFIXES.has(suffix);
  const bitDepth = quality !== undefined ? quality.bitDepth : song.bitDepth;
  const sampleRate = quality !== undefined ? quality.sampleRate : song.samplingRate;
  const bitrate = quality !== undefined ? quality.bitrateKbps : song.bitRate;
  if (lossless) {
    const hiRes =
      (bitDepth !== undefined && bitDepth > 16) || (sampleRate !== undefined && sampleRate > 48000);
    if (!hiRes) {
      return name;
    }
    const parts: string[] = [];
    if (bitDepth !== undefined) {
      parts.push(`${bitDepth}-bit`);
    }
    if (sampleRate !== undefined) {
      parts.push(`${kilohertz(sampleRate)} kHz`);
    }
    return `${name} ${parts.join('/')}`;
  }
  if (bitrate !== undefined && bitrate > 0) {
    return `${name} ${bitrate}`;
  }
  return name;
}
