/**
 * Crossfades the audio output of two media elements.
 *
 * A fast-start playback runs from a progressive file while the lossless file
 * is still downloading. When the server finishes and aligns the lossless file,
 * the player starts a second element on the lossless stream and fades it in
 * while fading the first out, so neither element's clock has to stop.
 *
 * Browsers without WebAudio fall back to pausing the outgoing element, which
 * still hands playback to the incoming stream without a gap in state.
 */
import type { AudioLike } from './audio';

/** The default equal-power crossfade length, in seconds. */
export const HANDOFF_CROSSFADE_SECS = 0.03;

/** Fades one playing element out and another in. */
export interface Crossfader {
  /**
   * Crossfades from one element to another.
   *
   * The incoming element is already playing when this is called; the
   * implementation fades the outgoing element out over `durationSecs` and
   * resolves once the fade is complete. The caller replaces its primary
   * element after this resolves.
   *
   * @param from The element playing the progressive file.
   * @param to The element playing the lossless file.
   * @param durationSecs How long the crossfade lasts, in seconds.
   * @returns A promise that resolves when the crossfade completes.
   */
  crossfade(from: AudioLike, to: AudioLike, durationSecs: number): Promise<void>;

  /**
   * Releases any WebAudio nodes retained for an element that is no longer
   * played.
   *
   * @param element The retired element.
   * @returns Nothing.
   */
  release(element: AudioLike): void;
}

/** One media element's WebAudio source and gain node. */
interface Channel {
  source: MediaElementAudioSourceNode;
  gain: GainNode;
}

/** An equal-power crossfader backed by the WebAudio API. */
export class WebAudioCrossfader implements Crossfader {
  #context: AudioContext | null = null;
  readonly #channels = new WeakMap<AudioLike, Channel>();

  /**
   * Crossfades the two elements through a shared audio context.
   *
   * @param from The element to fade out.
   * @param to The element to fade in.
   * @param durationSecs The fade length, in seconds.
   * @returns A promise that resolves when the fade finishes.
   */
  async crossfade(from: AudioLike, to: AudioLike, durationSecs: number): Promise<void> {
    const duration = Math.max(0, durationSecs);
    if (typeof AudioContext === 'undefined') {
      from.pause();
      return;
    }
    let context: AudioContext;
    try {
      context = this.#context ?? new AudioContext();
      this.#context = context;
      if (context.state === 'suspended') {
        await context.resume();
      }
    } catch {
      from.pause();
      return;
    }
    if (duration === 0) {
      from.pause();
      return;
    }
    let outgoing: Channel;
    let incoming: Channel;
    try {
      outgoing = this.#channel(context, from);
      incoming = this.#channel(context, to);
    } catch {
      from.pause();
      return;
    }
    const now = context.currentTime;
    const steps = 32;
    const fadeOut = new Float32Array(steps);
    const fadeIn = new Float32Array(steps);
    for (let index = 0; index < steps; index += 1) {
      const angle = (index / (steps - 1)) * (Math.PI / 2);
      fadeOut[index] = Math.cos(angle);
      fadeIn[index] = Math.sin(angle);
    }
    outgoing.gain.gain.cancelScheduledValues(now);
    outgoing.gain.gain.setValueAtTime(1, now);
    incoming.gain.gain.cancelScheduledValues(now);
    incoming.gain.gain.setValueAtTime(0, now);
    outgoing.gain.gain.setValueCurveAtTime(fadeOut, now, duration);
    incoming.gain.gain.setValueCurveAtTime(fadeIn, now, duration);
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, duration * 1000);
    await promise;
  }

  /**
   * Disconnects the nodes retained for an element.
   *
   * @param element The retired element.
   * @returns Nothing.
   */
  release(element: AudioLike): void {
    const channel = this.#channels.get(element);
    if (channel === undefined) {
      return;
    }
    this.#channels.delete(element);
    try {
      channel.source.disconnect();
      channel.gain.disconnect();
    } catch {
      // Already disconnected.
    }
  }

  /**
   * Returns the element's source and gain, creating them on first use.
   *
   * @param context The shared audio context.
   * @param element The media element.
   * @returns The element's channel.
   */
  #channel(context: AudioContext, element: AudioLike): Channel {
    const existing = this.#channels.get(element);
    if (existing !== undefined) {
      return existing;
    }
    const source = context.createMediaElementSource(element as HTMLMediaElement);
    const gain = context.createGain();
    gain.gain.value = 1;
    source.connect(gain);
    gain.connect(context.destination);
    const channel = { source, gain };
    this.#channels.set(element, channel);
    return channel;
  }
}
