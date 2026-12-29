export type VoiceInputMode = 'vad' | 'ptt';
export type OpusBitrateKbps = 32 | 64 | 96;

export interface VoiceSettings {
  inputDeviceId: string;
  outputDeviceId: string;
  inputVolume: number; // 0..200 (%)
  outputVolume: number; // 0..100 (%)
  inputMode: VoiceInputMode;
  vadThreshold: number; // 0..100 (%)
  pttKey: string; // KeyboardEvent.code, e.g. 'Space', 'KeyV'
  pttReleaseMs: number; // 100..600 ms
  echoCancellation: boolean;
  noiseSuppression: boolean;
  autoGainControl: boolean;
  opusBitrateKbps: OpusBitrateKbps;
}

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  inputDeviceId: '',
  outputDeviceId: '',
  inputVolume: 100,
  outputVolume: 100,
  inputMode: 'vad',
  vadThreshold: 35,
  pttKey: 'Space',
  pttReleaseMs: 220,
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: false,
  opusBitrateKbps: 64,
};

const STORAGE_KEY = 'hearth_voice_settings_v1';
const CURRENT_AUDIO_PIPELINE_VERSION = 2;

interface StoredVoiceSettings extends Partial<VoiceSettings> {
  audioPipelineVersion?: number;
}

export function loadVoiceSettings(): VoiceSettings {
  if (typeof window === 'undefined') return DEFAULT_VOICE_SETTINGS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_VOICE_SETTINGS;
    const parsed = JSON.parse(raw) as StoredVoiceSettings;
    const bitrate = parsed.opusBitrateKbps;
    const needsV2Migration = (parsed.audioPipelineVersion ?? 1) < CURRENT_AUDIO_PIPELINE_VERSION;

    // Migrate v1 installs off WebRTC AGC (which pumps background video bleed during silence
    // and causes loud first-word bursts) and recalibrate the old 18% FFT threshold to dBFS RMS.
    let migratedVadThreshold =
      typeof parsed.vadThreshold === 'number'
        ? Math.max(0, Math.min(100, parsed.vadThreshold))
        : DEFAULT_VOICE_SETTINGS.vadThreshold;
    let migratedAgc =
      typeof parsed.autoGainControl === 'boolean'
        ? parsed.autoGainControl
        : DEFAULT_VOICE_SETTINGS.autoGainControl;

    if (needsV2Migration) {
      migratedAgc = false;
      if (migratedVadThreshold <= 24) {
        migratedVadThreshold = DEFAULT_VOICE_SETTINGS.vadThreshold;
      }
    }

    const loaded: VoiceSettings = {
      inputDeviceId: typeof parsed.inputDeviceId === 'string' ? parsed.inputDeviceId : '',
      outputDeviceId: typeof parsed.outputDeviceId === 'string' ? parsed.outputDeviceId : '',
      inputVolume:
        typeof parsed.inputVolume === 'number'
          ? Math.max(0, Math.min(200, parsed.inputVolume))
          : DEFAULT_VOICE_SETTINGS.inputVolume,
      outputVolume:
        typeof parsed.outputVolume === 'number'
          ? Math.max(0, Math.min(100, parsed.outputVolume))
          : DEFAULT_VOICE_SETTINGS.outputVolume,
      inputMode: parsed.inputMode === 'ptt' ? 'ptt' : 'vad',
      vadThreshold: migratedVadThreshold,
      pttKey:
        typeof parsed.pttKey === 'string' && parsed.pttKey.length > 0
          ? parsed.pttKey
          : DEFAULT_VOICE_SETTINGS.pttKey,
      pttReleaseMs:
        typeof parsed.pttReleaseMs === 'number'
          ? Math.max(100, Math.min(600, parsed.pttReleaseMs))
          : DEFAULT_VOICE_SETTINGS.pttReleaseMs,
      echoCancellation:
        typeof parsed.echoCancellation === 'boolean'
          ? parsed.echoCancellation
          : DEFAULT_VOICE_SETTINGS.echoCancellation,
      noiseSuppression:
        typeof parsed.noiseSuppression === 'boolean'
          ? parsed.noiseSuppression
          : DEFAULT_VOICE_SETTINGS.noiseSuppression,
      autoGainControl: migratedAgc,
      opusBitrateKbps: bitrate === 32 || bitrate === 64 || bitrate === 96 ? bitrate : 64,
    };

    if (needsV2Migration) {
      saveVoiceSettings(loaded);
    }

    return loaded;
  } catch {
    return DEFAULT_VOICE_SETTINGS;
  }
}

export function saveVoiceSettings(settings: VoiceSettings): void {
  if (typeof window === 'undefined') return;
  try {
    const payload: StoredVoiceSettings = {
      ...settings,
      audioPipelineVersion: CURRENT_AUDIO_PIPELINE_VERSION,
    };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors
  }
}

export type PttModifier = 'Ctrl' | 'Shift' | 'Alt' | 'Meta';

const MOD_ORDER: PttModifier[] = ['Ctrl', 'Shift', 'Alt', 'Meta'];

export function modifierFromCode(code: string): PttModifier | null {
  if (code === 'ControlLeft' || code === 'ControlRight') return 'Ctrl';
  if (code === 'ShiftLeft' || code === 'ShiftRight') return 'Shift';
  if (code === 'AltLeft' || code === 'AltRight') return 'Alt';
  if (code === 'MetaLeft' || code === 'MetaRight') return 'Meta';
  return null;
}

export function modifiersFromEvent(e: KeyboardEvent | MouseEvent): PttModifier[] {
  const mods: PttModifier[] = [];
  if (e.ctrlKey) mods.push('Ctrl');
  if (e.shiftKey) mods.push('Shift');
  if (e.altKey) mods.push('Alt');
  if (e.metaKey) mods.push('Meta');
  return mods;
}

export function buildPttBinding(mods: PttModifier[], trigger: string): string {
  const triggerMod = modifierFromCode(trigger);
  if (triggerMod) return trigger;
  const ordered = MOD_ORDER.filter((m) => mods.includes(m));
  return ordered.length > 0 ? `${ordered.join('+')}+${trigger}` : trigger;
}

export function parsePttBinding(binding: string): { mods: PttModifier[]; trigger: string } {
  if (!binding) return { mods: [], trigger: '' };
  const parts = binding.split('+').filter(Boolean);
  if (parts.length === 1) return { mods: [], trigger: parts[0] };
  const trigger = parts[parts.length - 1];
  const mods = MOD_ORDER.filter((m) => parts.slice(0, -1).includes(m));
  return { mods, trigger };
}

export function isMouseTrigger(trigger: string): boolean {
  return /^Mouse[0-4]$/.test(trigger);
}

export function mouseTriggerFromButton(button: number): string | null {
  if (button >= 0 && button <= 4) return `Mouse${button}`;
  return null;
}

export function eventMatchesPttMods(mods: PttModifier[], e: KeyboardEvent | MouseEvent): boolean {
  for (const mod of mods) {
    if (mod === 'Ctrl' && !e.ctrlKey) return false;
    if (mod === 'Shift' && !e.shiftKey) return false;
    if (mod === 'Alt' && !e.altKey) return false;
    if (mod === 'Meta' && !e.metaKey) return false;
  }
  return true;
}

export function eventCollidesWithPtt(binding: string, e: KeyboardEvent): boolean {
  const { mods, trigger } = parsePttBinding(binding);
  if (isMouseTrigger(trigger)) return false;
  if (e.code !== trigger) return false;
  if (mods.length === 0) return true;
  return eventMatchesPttMods(mods, e);
}

function formatSingleCode(code: string): string {
  if (!code) return 'Unset';
  if (code === 'Mouse0') return 'Left Click';
  if (code === 'Mouse1') return 'Middle Click';
  if (code === 'Mouse2') return 'Right Click';
  if (code === 'Mouse3') return 'Mouse 4';
  if (code === 'Mouse4') return 'Mouse 5';
  if (code === 'Space') return 'Space';
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code === 'ShiftLeft') return 'Left Shift';
  if (code === 'ShiftRight') return 'Right Shift';
  if (code === 'ControlLeft') return 'Left Ctrl';
  if (code === 'ControlRight') return 'Right Ctrl';
  if (code === 'AltLeft') return 'Left Alt';
  if (code === 'AltRight') return 'Right Alt';
  if (code === 'MetaLeft') return 'Left Meta';
  if (code === 'MetaRight') return 'Right Meta';
  if (code === 'CapsLock') return 'Caps Lock';
  if (code === 'Backquote') return '`';
  return code;
}

export function formatKeyCode(binding: string): string {
  if (!binding) return 'Unset';
  const { mods, trigger } = parsePttBinding(binding);
  const triggerLabel = formatSingleCode(trigger);
  if (mods.length === 0) return triggerLabel;
  return `${mods.join(' + ')} + ${triggerLabel}`;
}
