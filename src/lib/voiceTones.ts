export type VoiceToneKind = 'join' | 'leave' | 'message';

let sharedToneCtx: AudioContext | null = null;
let lastSinkId = '';

function getAudioContextCtor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  return (
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext ||
    null
  );
}

function getToneContext(): AudioContext | null {
  const AudioCtx = getAudioContextCtor();
  if (!AudioCtx) return null;
  if (!sharedToneCtx || sharedToneCtx.state === 'closed') {
    sharedToneCtx = new AudioCtx();
    lastSinkId = '';
  }
  return sharedToneCtx;
}

async function ensureSink(ctx: AudioContext, outputDeviceId: string): Promise<void> {
  if (outputDeviceId === lastSinkId) return;
  const sinkCtx = ctx as unknown as { setSinkId?: (id: string) => Promise<void> };
  if (typeof sinkCtx.setSinkId !== 'function') return;
  try {
    await sinkCtx.setSinkId(outputDeviceId || '');
    lastSinkId = outputDeviceId;
  } catch {
    // Ignore unsupported sink errors
  }
}

function scheduleNote(
  ctx: AudioContext,
  startAt: number,
  freqHz: number,
  durationSec: number,
  peakGain: number,
  type: OscillatorType = 'sine',
): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = type;
  osc.frequency.setValueAtTime(freqHz, startAt);

  // Smooth attack + exponential release to avoid audible clicks
  gain.gain.setValueAtTime(0.0001, startAt);
  gain.gain.linearRampToValueAtTime(peakGain, startAt + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, startAt + durationSec);

  osc.connect(gain);
  gain.connect(ctx.destination);

  osc.start(startAt);
  osc.stop(startAt + durationSec + 0.02);
}

/**
 * Plays a gentle, short synthesized chime for voice room join (warm ascending fifth)
 * or leave (soft descending fourth), scaled to the user's Output Volume setting.
 */
export function playVoiceTone(
  kind: VoiceToneKind,
  outputVolumePct: number,
  outputDeviceId = '',
): void {
  const volumeScale = Math.max(0, Math.min(1, outputVolumePct / 100));
  if (volumeScale <= 0) return;

  const ctx = getToneContext();
  if (!ctx) return;

  void (async () => {
    try {
      await ensureSink(ctx, outputDeviceId);
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
    } catch {
      return;
    }

    const now = ctx.currentTime + 0.01;
    const baseGain = 0.075 * volumeScale;

    if (kind === 'join') {
      // Warm ascending two-note chime: E5 (659 Hz) -> B5 (988 Hz)
      scheduleNote(ctx, now, 659.25, 0.11, baseGain, 'sine');
      scheduleNote(ctx, now + 0.065, 987.77, 0.16, baseGain * 0.9, 'sine');
    } else if (kind === 'leave') {
      // Distinct soft descending two-note tone: G5 (784 Hz) -> D5 (587 Hz)
      scheduleNote(ctx, now, 783.99, 0.1, baseGain * 0.9, 'triangle');
      scheduleNote(ctx, now + 0.065, 587.33, 0.16, baseGain * 0.85, 'sine');
    } else {
      // Gentle, subtle single-note direct message ping: A5 (880 Hz)
      scheduleNote(ctx, now, 880, 0.12, baseGain * 0.65, 'sine');
    }
  })();
}
