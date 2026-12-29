// Voice metering & gentle dynamics helpers shared between live calls and Settings mic test.
// Uses true time-domain RMS mapped across [-68 dBFS, -8 dBFS] -> [0, 100], matching
// how Discord/OBS noise gates separate quiet room/speaker bleed from close-mic speech.

export const VOICE_METER_FFT_SIZE = 1024;
export const VOICE_METER_MIN_DB = -68;
export const VOICE_METER_MAX_DB = -8;
export const VAD_HYSTERESIS_DB_PERCENT = 6;
export const VAD_HOLD_MS = 320;
export const VAD_ATTACK_FRAMES = 2; // 2 * 30ms = 60ms confirmation (skipped on loud speech spikes)

/**
 * Strips sub-100 Hz desk rumble, PC fan hum, and speaker bass bleed before metering & Opus encoding.
 */
export function createVoiceHighpassFilter(ctx: AudioContext): BiquadFilterNode {
  const filter = ctx.createBiquadFilter();
  filter.type = 'highpass';
  filter.frequency.value = 100;
  filter.Q.value = 0.707;
  return filter;
}

/**
 * Soft safety compressor/limiter that prevents sudden loud voice spikes (e.g. laughs or
 * talking after silence) without pumping quiet background noise up like browser AGC does.
 */
export function createVoiceLimiter(ctx: AudioContext): DynamicsCompressorNode {
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -14;
  limiter.knee.value = 12;
  limiter.ratio.value = 4.5;
  limiter.attack.value = 0.004;
  limiter.release.value = 0.14;
  return limiter;
}

/**
 * Computes a 0..100 voice level from true time-domain RMS in dBFS.
 */
export function computeVoiceMeterLevel(
  analyser: AnalyserNode,
  buffer: Float32Array<ArrayBuffer>,
): number {
  analyser.getFloatTimeDomainData(buffer);
  let sumSquares = 0;
  for (let i = 0; i < buffer.length; i += 1) {
    const sample = buffer[i];
    sumSquares += sample * sample;
  }
  const rms = Math.sqrt(sumSquares / buffer.length);
  if (rms <= 1e-5) return 0;
  const db = 20 * Math.log10(rms);
  const normalized = (db - VOICE_METER_MIN_DB) / (VOICE_METER_MAX_DB - VOICE_METER_MIN_DB);
  return Math.max(0, Math.min(100, Math.round(normalized * 100)));
}
