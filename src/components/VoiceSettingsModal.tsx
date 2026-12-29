import { KeyRound, Mic, Palette, RotateCcw, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import pkg from '../../package.json';
import type { AppUpdaterState } from '../hooks/useAppUpdater';
import { getNativePttStatus, isTauriDesktop, setNativePttBinding } from '../lib/tauri';
import { APP_THEMES, type AppTheme } from '../lib/theme';
import {
  computeVoiceMeterLevel,
  createVoiceHighpassFilter,
  VOICE_METER_FFT_SIZE,
} from '../lib/voiceMeter';
import {
  buildPttBinding,
  DEFAULT_VOICE_SETTINGS,
  formatKeyCode,
  modifierFromCode,
  modifiersFromEvent,
  mouseTriggerFromButton,
  type OpusBitrateKbps,
  type VoiceSettings,
} from '../types/voiceSettings';

interface VoiceSettingsModalProps {
  settings: VoiceSettings;
  isInVoice: boolean;
  liveMicLevel: number;
  updater?: AppUpdaterState;
  theme: AppTheme;
  onChangeTheme: (theme: AppTheme) => void;
  e2eeReady?: boolean;
  onOpenChangePin?: () => void;
  onChange: (next: VoiceSettings) => void;
  onClose: () => void;
}

export function VoiceSettingsModal({
  settings,
  isInVoice,
  liveMicLevel,
  updater,
  theme,
  onChangeTheme,
  e2eeReady = false,
  onOpenChangePin,
  onChange,
  onClose,
}: VoiceSettingsModalProps) {
  const [inputDevices, setInputDevices] = useState<MediaDeviceInfo[]>([]);
  const [outputDevices, setOutputDevices] = useState<MediaDeviceInfo[]>([]);
  const [capturingKey, setCapturingKey] = useState(false);
  const [capturePreview, setCapturePreview] = useState('');
  const [testingMic, setTestingMic] = useState(false);
  const [testLevel, setTestLevel] = useState(0);
  const [deviceError, setDeviceError] = useState<string | null>(null);
  const [nativePttError, setNativePttError] = useState<string | null>(null);

  const isDesktop = isTauriDesktop();
  const testCleanupRef = useRef<(() => void) | null>(null);
  const captureBtnRef = useRef<HTMLButtonElement | null>(null);
  const heldModifierCodeRef = useRef<string | null>(null);
  const latestPttKeyRef = useRef(settings.pttKey);
  latestPttKeyRef.current = settings.pttKey;

  const supportsOutputSelect =
    typeof HTMLMediaElement !== 'undefined' &&
    typeof (HTMLMediaElement.prototype as unknown as { setSinkId?: unknown }).setSinkId ===
      'function';

  const loadDevices = async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      setInputDevices(list.filter((d) => d.kind === 'audioinput'));
      setOutputDevices(list.filter((d) => d.kind === 'audiooutput'));
    } catch {
      setDeviceError('Could not read audio devices from your browser.');
    }
  };

  useEffect(() => {
    void loadDevices();
    navigator.mediaDevices?.addEventListener?.('devicechange', loadDevices);
    if (isDesktop) {
      void getNativePttStatus().then((status) => {
        if (status?.listenerError) {
          setNativePttError(status.listenerError);
        }
      });
    }
    return () => {
      navigator.mediaDevices?.removeEventListener?.('devicechange', loadDevices);
    };
  }, [isDesktop]);

  // Pause global PTT while recording a new binding so pressing the old binding does not hot-mic
  useEffect(() => {
    if (!isDesktop || !isInVoice || settings.inputMode !== 'ptt' || !capturingKey) return;
    void setNativePttBinding('');
    return () => {
      void setNativePttBinding(latestPttKeyRef.current);
    };
  }, [isDesktop, isInVoice, settings.inputMode, capturingKey]);

  // Capture push-to-talk key, combo, standalone modifier, or mouse button
  useEffect(() => {
    if (!capturingKey) {
      setCapturePreview('');
      heldModifierCodeRef.current = null;
      return;
    }

    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code === 'Escape') {
        setCapturingKey(false);
        return;
      }
      const mod = modifierFromCode(e.code);
      if (mod) {
        heldModifierCodeRef.current = e.code;
        const mods = modifiersFromEvent(e);
        setCapturePreview(`${mods.join(' + ')} + …`);
        return;
      }
      heldModifierCodeRef.current = null;
      const binding = buildPttBinding(modifiersFromEvent(e), e.code);
      onChange({ ...settings, pttKey: binding });
      setCapturingKey(false);
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (!heldModifierCodeRef.current || e.code !== heldModifierCodeRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      const singleMod = heldModifierCodeRef.current;
      heldModifierCodeRef.current = null;
      onChange({ ...settings, pttKey: singleMod });
      setCapturingKey(false);
    };

    const onMouseDown = (e: MouseEvent) => {
      if (e.target === captureBtnRef.current && e.button === 0 && modifiersFromEvent(e).length === 0) {
        return;
      }
      const trigger = mouseTriggerFromButton(e.button);
      if (!trigger) return;
      const mods = modifiersFromEvent(e);
      // Require a modifier for bare left/right click so users cannot break normal clicking
      if ((trigger === 'Mouse0' || trigger === 'Mouse2') && mods.length === 0) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      heldModifierCodeRef.current = null;
      const binding = buildPttBinding(mods, trigger);
      onChange({ ...settings, pttKey: binding });
      setCapturingKey(false);
    };

    const onAuxClick = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('auxclick', onAuxClick, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('auxclick', onAuxClick, true);
    };
  }, [capturingKey, settings, onChange]);

  // Stop mic test stream on unmount or when joining voice
  useEffect(() => {
    if (isInVoice && testingMic) {
      testCleanupRef.current?.();
      testCleanupRef.current = null;
      setTestingMic(false);
      setTestLevel(0);
    }
  }, [isInVoice, testingMic]);

  useEffect(() => {
    return () => {
      testCleanupRef.current?.();
      testCleanupRef.current = null;
    };
  }, []);

  const toggleMicTest = async () => {
    if (testingMic) {
      testCleanupRef.current?.();
      testCleanupRef.current = null;
      setTestingMic(false);
      setTestLevel(0);
      return;
    }

    setDeviceError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setDeviceError('Microphone access is not available in this browser.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: settings.inputDeviceId ? { exact: settings.inputDeviceId } : undefined,
          echoCancellation: settings.echoCancellation,
          noiseSuppression: settings.noiseSuppression,
          autoGainControl: settings.autoGainControl,
        },
        video: false,
      });

      // Re-enumerate so browser exposes real device labels after permission grant
      void loadDevices();

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(stream);
      const highpass = createVoiceHighpassFilter(ctx);
      const gain = ctx.createGain();
      gain.gain.value = settings.inputVolume / 100;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = VOICE_METER_FFT_SIZE;
      source.connect(highpass);
      highpass.connect(gain);
      gain.connect(analyser);

      const floatBuf = new Float32Array(analyser.fftSize);
      const interval = window.setInterval(() => {
        setTestLevel(computeVoiceMeterLevel(analyser, floatBuf));
      }, 50);

      testCleanupRef.current = () => {
        window.clearInterval(interval);
        source.disconnect();
        highpass.disconnect();
        gain.disconnect();
        analyser.disconnect();
        stream.getTracks().forEach((t) => t.stop());
        void ctx.close().catch(() => undefined);
      };
      setTestingMic(true);
    } catch {
      setDeviceError('Microphone permission was denied or the selected device is unavailable.');
    }
  };

  const update = <K extends keyof VoiceSettings>(key: K, value: VoiceSettings[K]) => {
    onChange({ ...settings, [key]: value });
  };

  const activeLevel = isInVoice ? liveMicLevel : testingMic ? testLevel : 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="voice-settings-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[88vh] w-full max-w-lg flex-col rounded-xl border border-[rgba(255,248,240,0.1)] bg-[#1E1C1A] text-[#EAE6E1]">
        {/* Header */}
        <div className="flex shrink-0 items-start justify-between gap-4 border-b border-[rgba(255,248,240,0.08)] px-6 py-4">
          <div>
            <h2 id="voice-settings-title" className="text-base font-semibold text-[#EAE6E1]">
              Voice settings
            </h2>
            <p className="mt-0.5 text-xs text-[#9E9890]">
              {isDesktop
                ? 'Saved locally on this device. Changes apply right away while you are in voice.'
                : 'Saved in this browser. Changes apply right away while you are in voice.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[#9E9890] transition-colors hover:bg-[#262422] hover:text-[#EAE6E1]"
            aria-label="Close voice settings"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="hearth-scroll flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {/* Devices */}
          <section className="space-y-4">
            <div>
              <label htmlFor="voice-input-device" className="block text-xs font-medium text-[#9E9890]">
                Input device (microphone)
              </label>
              <select
                id="voice-input-device"
                value={settings.inputDeviceId}
                onChange={(e) => update('inputDeviceId', e.target.value)}
                className="mt-1.5 h-10 w-full rounded-lg border border-[rgba(255,248,240,0.1)] bg-[#161514] px-3 text-sm text-[#EAE6E1] outline-none transition-colors focus:border-[#7B8FA1]"
              >
                <option value="">System default microphone</option>
                {inputDevices.map((d, i) => (
                  <option key={d.deviceId || i} value={d.deviceId}>
                    {d.label || `Microphone ${i + 1}`}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="voice-output-device" className="block text-xs font-medium text-[#9E9890]">
                Output device (speakers / headphones)
              </label>
              <select
                id="voice-output-device"
                value={settings.outputDeviceId}
                disabled={!supportsOutputSelect}
                onChange={(e) => update('outputDeviceId', e.target.value)}
                className="mt-1.5 h-10 w-full rounded-lg border border-[rgba(255,248,240,0.1)] bg-[#161514] px-3 text-sm text-[#EAE6E1] outline-none transition-colors focus:border-[#7B8FA1] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <option value="">
                  {supportsOutputSelect ? 'System default output' : 'Controlled by your OS / browser'}
                </option>
                {supportsOutputSelect &&
                  outputDevices.map((d, i) => (
                    <option key={d.deviceId || i} value={d.deviceId}>
                      {d.label || `Output ${i + 1}`}
                    </option>
                  ))}
              </select>
            </div>

            {deviceError && (
              <p className="text-xs text-[#C96D61]" role="alert">
                {deviceError}
              </p>
            )}
          </section>

          {/* Volumes */}
          <section className="space-y-4 border-t border-[rgba(255,248,240,0.08)] pt-5">
            <div>
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="voice-input-volume" className="font-medium text-[#9E9890]">
                  Input volume
                </label>
                <span className="font-mono tabular-nums text-[#EAE6E1]">
                  {settings.inputVolume}%
                </span>
              </div>
              <input
                id="voice-input-volume"
                type="range"
                min={0}
                max={200}
                step={5}
                value={settings.inputVolume}
                onChange={(e) => update('inputVolume', Number(e.target.value))}
                className="mt-2 h-1.5 w-full cursor-pointer appearance-none rounded-full bg-[#2D2A27] accent-[#7B8FA1]"
              />
            </div>

            <div>
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="voice-output-volume" className="font-medium text-[#9E9890]">
                  Output volume
                </label>
                <span className="font-mono tabular-nums text-[#EAE6E1]">
                  {settings.outputVolume}%
                </span>
              </div>
              <input
                id="voice-output-volume"
                type="range"
                min={0}
                max={100}
                step={5}
                value={settings.outputVolume}
                onChange={(e) => update('outputVolume', Number(e.target.value))}
                className="mt-2 h-1.5 w-full cursor-pointer appearance-none rounded-full bg-[#2D2A27] accent-[#7B8FA1]"
              />
            </div>
          </section>

          {/* Input Mode: Voice Detection vs Push to Talk */}
          <section className="space-y-4 border-t border-[rgba(255,248,240,0.08)] pt-5">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-medium text-[#9E9890]">Input mode</span>
              <div className="flex items-center gap-1 rounded-lg bg-[#161514] p-0.5">
                <button
                  type="button"
                  onClick={() => update('inputMode', 'vad')}
                  className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                    settings.inputMode === 'vad'
                      ? 'bg-[#2D2A27] text-[#EAE6E1]'
                      : 'text-[#9E9890] hover:text-[#EAE6E1]'
                  }`}
                >
                  Voice activity
                </button>
                <button
                  type="button"
                  onClick={() => update('inputMode', 'ptt')}
                  className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                    settings.inputMode === 'ptt'
                      ? 'bg-[#2D2A27] text-[#EAE6E1]'
                      : 'text-[#9E9890] hover:text-[#EAE6E1]'
                  }`}
                >
                  Push to talk
                </button>
              </div>
            </div>

            {settings.inputMode === 'vad' ? (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <label htmlFor="voice-vad-threshold" className="text-[#9E9890]">
                    Sensitivity threshold
                  </label>
                  <span className="font-mono tabular-nums text-[#EAE6E1]">
                    {settings.vadThreshold}%
                  </span>
                </div>

                {/* Live level meter with threshold marker */}
                <div className="relative h-2.5 w-full overflow-hidden rounded-full bg-[#161514]">
                  <div
                    className={`h-full transition-[width] duration-75 ${
                      activeLevel >= settings.vadThreshold ? 'bg-[#6E9E87]' : 'bg-[#7B8FA1]/60'
                    }`}
                    style={{ width: `${activeLevel}%` }}
                  />
                  <div
                    className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-[#EAE6E1]"
                    style={{ left: `${settings.vadThreshold}%` }}
                    aria-hidden="true"
                  />
                </div>

                <input
                  id="voice-vad-threshold"
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={settings.vadThreshold}
                  onChange={(e) => update('vadThreshold', Number(e.target.value))}
                  className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-[#2D2A27] accent-[#6E9E87]"
                />
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[11px] text-[#76716A]">
                    Mic opens automatically when level crosses the white marker.
                  </span>
                  {!isInVoice && (
                    <button
                      type="button"
                      onClick={() => void toggleMicTest()}
                      className={`inline-flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                        testingMic
                          ? 'bg-[#6E9E87]/20 text-[#8EC2A8]'
                          : 'bg-[#262422] text-[#EAE6E1] hover:bg-[#2D2A27]'
                      }`}
                    >
                      <Mic className="h-3 w-3" />
                      <span>{testingMic ? 'Stop test' : 'Test mic'}</span>
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="text-xs font-medium text-[#EAE6E1]">
                      Push-to-talk binding
                    </div>
                    <div className="mt-0.5 text-[11px] leading-relaxed text-[#76716A]">
                      Supports keys, modifier combos, and mouse buttons (middle, Mouse 4/5, or
                      modifier + click).
                    </div>
                  </div>
                  <button
                    ref={captureBtnRef}
                    type="button"
                    onClick={() => setCapturingKey((prev) => !prev)}
                    className={`min-w-[132px] shrink-0 rounded-lg border px-3 py-1.5 font-mono text-xs transition-colors whitespace-nowrap ${
                      capturingKey
                        ? 'border-[#7B8FA1] bg-[#7B8FA1]/20 text-[#EAE6E1]'
                        : 'border-[rgba(255,248,240,0.12)] bg-[#161514] text-[#EAE6E1] hover:border-[#7B8FA1]/60'
                    }`}
                  >
                    {capturingKey
                      ? capturePreview || 'Press key or mouse…'
                      : formatKeyCode(settings.pttKey)}
                  </button>
                </div>
                <p className="text-[11px] leading-relaxed text-[#76716A]">
                  {isDesktop
                    ? 'Global push-to-talk is active even when Murmur is unfocused or minimized.'
                    : 'Web browsers only send key and mouse events while this tab is focused. Use Voice activity mode when playing games or switching windows.'}
                </p>
                {nativePttError && (
                  <p className="text-[11px] leading-relaxed text-[#C96D61]" role="alert">
                    Global input listener could not start ({nativePttError}). Check OS Input
                    Monitoring permissions.
                  </p>
                )}

                <div>
                  <div className="flex items-center justify-between text-xs">
                    <label htmlFor="voice-ptt-release" className="text-[#9E9890]">
                      Release delay
                    </label>
                    <span className="font-mono tabular-nums text-[#EAE6E1]">
                      {settings.pttReleaseMs} ms
                    </span>
                  </div>
                  <input
                    id="voice-ptt-release"
                    type="range"
                    min={100}
                    max={600}
                    step={20}
                    value={settings.pttReleaseMs}
                    onChange={(e) => update('pttReleaseMs', Number(e.target.value))}
                    className="mt-2 h-1.5 w-full cursor-pointer appearance-none rounded-full bg-[#2D2A27] accent-[#7B8FA1]"
                  />
                </div>
              </div>
            )}
          </section>

          {/* Audio Filtering & Opus Bitrate */}
          <section className="space-y-3 border-t border-[rgba(255,248,240,0.08)] pt-5">
            <div className="text-xs font-medium text-[#9E9890]">Audio filtering & codec</div>

            {(
              [
                {
                  key: 'echoCancellation',
                  title: 'Echo cancellation',
                  desc: 'Reduces speaker feedback loop.',
                },
                {
                  key: 'noiseSuppression',
                  title: 'Noise suppression',
                  desc: 'Filters steady background hum and keyboard noise.',
                },
                {
                  key: 'autoGainControl',
                  title: 'Auto gain control',
                  desc: 'Boosts quiet mics automatically (off by default to prevent amplifying background videos during silence).',
                },
              ] as const
            ).map((item) => {
              const checked = settings[item.key];
              return (
                <button
                  key={item.key}
                  type="button"
                  role="switch"
                  aria-checked={checked}
                  onClick={() => update(item.key, !checked)}
                  className="flex w-full items-center justify-between gap-3 rounded-lg py-1.5 text-left transition-colors hover:bg-[#262422]/40"
                >
                  <div className="min-w-0">
                    <div className="text-sm text-[#EAE6E1]">{item.title}</div>
                    <div className="text-xs text-[#76716A]">{item.desc}</div>
                  </div>
                  <span
                    className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${
                      checked ? 'bg-[#7B8FA1]' : 'bg-[#2D2A27]'
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 h-4 w-4 rounded-full bg-[#EAE6E1] transition-transform ${
                        checked ? 'translate-x-4' : 'translate-x-0.5'
                      }`}
                    />
                  </span>
                </button>
              );
            })}

            <div className="flex items-center justify-between gap-3 pt-2">
              <div>
                <div className="text-sm text-[#EAE6E1]">Opus bitrate</div>
                <div className="text-xs text-[#76716A]">48 kHz WebRTC Opus compression</div>
              </div>
              <div className="flex items-center gap-1 rounded-lg bg-[#161514] p-0.5">
                {([32, 64, 96] as OpusBitrateKbps[]).map((kbps) => (
                  <button
                    key={kbps}
                    type="button"
                    onClick={() => update('opusBitrateKbps', kbps)}
                    className={`rounded-md px-2.5 py-1 font-mono text-xs tabular-nums transition-colors whitespace-nowrap ${
                      settings.opusBitrateKbps === kbps
                        ? 'bg-[#2D2A27] text-[#EAE6E1]'
                        : 'text-[#9E9890] hover:text-[#EAE6E1]'
                    }`}
                  >
                    {kbps}k
                  </button>
                ))}
              </div>
            </div>
          </section>

          {/* Appearance: Color Theme Dropdown */}
          <section className="space-y-3 border-t border-[rgba(255,248,240,0.08)] pt-5">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <label
                  htmlFor="app-color-theme"
                  className="inline-flex items-center gap-1.5 text-sm text-[#EAE6E1]"
                >
                  <Palette className="h-3.5 w-3.5 text-[#7B8FA1]" />
                  <span>Color theme</span>
                </label>
                <div className="text-xs text-[#76716A]">
                  {APP_THEMES.find((t) => t.id === theme)?.description}
                </div>
              </div>
              <select
                id="app-color-theme"
                value={theme}
                onChange={(e) => onChangeTheme(e.target.value as AppTheme)}
                className="h-9 shrink-0 rounded-lg border border-[rgba(255,248,240,0.1)] bg-[#161514] px-3 text-xs font-medium text-[#EAE6E1] outline-none transition-colors focus:border-[#7B8FA1]"
              >
                {APP_THEMES.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
            </div>
          </section>

          {e2eeReady && onOpenChangePin && (
            <section className="space-y-3 border-t border-[rgba(255,248,240,0.08)] pt-5">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-sm text-[#EAE6E1]">Message encryption PIN</div>
                  <div className="text-xs text-[#76716A]">
                    Protects your end-to-end encrypted key backup across devices
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenChangePin();
                  }}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[#262422] px-3 py-1.5 text-xs font-medium text-[#EAE6E1] transition-colors hover:bg-[#2D2A27]"
                >
                  <KeyRound className="h-3.5 w-3.5 text-[#8EC2A8]" />
                  <span>Change PIN</span>
                </button>
              </div>
            </section>
          )}
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-[rgba(255,248,240,0.08)] px-6 py-3.5">
          <button
            type="button"
            onClick={() => onChange(DEFAULT_VOICE_SETTINGS)}
            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-[#9E9890] transition-colors hover:bg-[#262422] hover:text-[#EAE6E1]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Reset defaults</span>
          </button>

          <div className="flex items-center gap-2 text-[11px] text-[#76716A]">
            <span className="font-mono tabular-nums">
              v{updater?.currentVersion || pkg.version}
            </span>
            {isDesktop && updater && (
              <>
                <span aria-hidden="true">·</span>
                {updater.availableVersion ? (
                  <button
                    type="button"
                    disabled={updater.status === 'downloading' || updater.status === 'installing'}
                    onClick={() => void updater.installUpdate()}
                    className="font-medium text-[#6E9E87] transition-colors hover:text-[#8EC2A8] disabled:opacity-60"
                  >
                    {updater.status === 'downloading'
                      ? updater.progressPercent !== null
                        ? `Updating ${updater.progressPercent}%`
                        : 'Updating…'
                      : updater.status === 'installing'
                        ? 'Installing…'
                        : `Install v${updater.availableVersion}`}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={updater.status === 'checking'}
                    onClick={() => void updater.checkNow()}
                    className="transition-colors hover:text-[#EAE6E1] disabled:opacity-60"
                  >
                    {updater.status === 'checking'
                      ? 'Checking…'
                      : updater.status === 'up-to-date'
                        ? 'Up to date'
                        : 'Check updates'}
                  </button>
                )}
              </>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-[#7B8FA1] px-4 py-1.5 text-sm font-medium text-[#161514] transition-colors hover:bg-[#90A4B6]"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
