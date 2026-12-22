import { Cpu, MonitorUp, Volume2, X } from 'lucide-react';
import { useState } from 'react';
import {
  STREAM_QUALITY_PRESETS,
  type ScreenShareOptions,
  type StreamQualityPresetId,
  type VideoCodecPreference,
} from '../lib/videoEncoder';

const STORAGE_KEY = 'murmur_stream_options_v1';

const DEFAULT_OPTIONS: ScreenShareOptions = {
  preset: '1080p60',
  codec: 'h264',
  includeAudio: true,
};

function loadSavedStreamOptions(): ScreenShareOptions {
  if (typeof window === 'undefined') return DEFAULT_OPTIONS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_OPTIONS;
    const parsed = JSON.parse(raw) as Partial<ScreenShareOptions>;
    const preset: StreamQualityPresetId =
      parsed.preset && parsed.preset in STREAM_QUALITY_PRESETS ? parsed.preset : '1080p60';
    const codec: VideoCodecPreference =
      parsed.codec === 'h264' || parsed.codec === 'av1' || parsed.codec === 'vp9'
        ? parsed.codec
        : 'h264';
    return {
      preset,
      codec,
      includeAudio: typeof parsed.includeAudio === 'boolean' ? parsed.includeAudio : true,
    };
  } catch {
    return DEFAULT_OPTIONS;
  }
}

function saveStreamOptions(options: ScreenShareOptions): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(options));
  } catch {
    // Ignore
  }
}

interface ScreenShareModalProps {
  starting: boolean;
  onStart: (options: ScreenShareOptions) => Promise<void>;
  onClose: () => void;
}

const PRESET_ORDER: StreamQualityPresetId[] = ['720p30', '720p60', '1080p30', '1080p60'];

const CODEC_OPTIONS: { id: VideoCodecPreference; label: string; hint: string }[] = [
  {
    id: 'h264',
    label: 'H.264 · NVENC / AMD AMF',
    hint: 'Recommended — GPU hardware encoding on NVIDIA, AMD, and Intel',
  },
  {
    id: 'av1',
    label: 'AV1 · Next-Gen HW',
    hint: 'Highest sharpness per Mbps (RTX 40/50 & RX 7000/9000)',
  },
  {
    id: 'vp9',
    label: 'VP9 · Fallback',
    hint: 'Broad compatibility if hardware H.264 is unavailable',
  },
];

export function ScreenShareModal({ starting, onStart, onClose }: ScreenShareModalProps) {
  const [options, setOptions] = useState<ScreenShareOptions>(() => loadSavedStreamOptions());

  const handleLaunch = async () => {
    saveStreamOptions(options);
    onClose();
    await onStart(options);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="screen-share-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-2xl border border-[rgba(255,248,240,0.1)] bg-[#1E1C1A] p-5 text-[#EAE6E1] shadow-2xl shadow-black/60">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <MonitorUp className="h-4 w-4 text-[#6E9E87]" />
            <h2 id="screen-share-modal-title" className="font-display text-base font-semibold">
              Share game or screen
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-[#9E9890] transition-colors hover:bg-[#262422] hover:text-[#EAE6E1]"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mt-1.5 text-xs text-[#9E9890]">
          Streamed via Cloudflare Realtime SFU — you upload once no matter how many friends watch.
        </p>

        {/* Resolution & Frame Rate */}
        <div className="mt-4">
          <label className="block text-xs font-medium text-[#9E9890]">
            Resolution &amp; frame rate
          </label>
          <div className="mt-2 grid grid-cols-2 gap-2">
            {PRESET_ORDER.map((id) => {
              const p = STREAM_QUALITY_PRESETS[id];
              const active = options.preset === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setOptions((prev) => ({ ...prev, preset: id }))}
                  className={`rounded-xl border px-3 py-2.5 text-left transition-colors ${
                    active
                      ? 'border-[#7B8FA1] bg-[#7B8FA1]/15 text-[#EAE6E1]'
                      : 'border-[rgba(255,248,240,0.08)] bg-[#262422]/70 text-[#9E9890] hover:bg-[#262422] hover:text-[#EAE6E1]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-semibold tabular-nums text-[#EAE6E1]">
                      {p.label}
                    </span>
                    <span className="font-mono text-[10px] tabular-nums text-[#76716A]">
                      {(p.maxBitrateKbps / 1000).toFixed(1)} Mbps
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] leading-snug text-[#76716A]">{p.description}</p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Hardware Encoder Preference */}
        <div className="mt-4">
          <label className="flex items-center gap-1.5 text-xs font-medium text-[#9E9890]">
            <Cpu className="h-3.5 w-3.5" />
            <span>Hardware video encoder</span>
          </label>
          <div className="mt-2 space-y-1.5">
            {CODEC_OPTIONS.map((c) => {
              const active = options.codec === c.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setOptions((prev) => ({ ...prev, codec: c.id }))}
                  className={`flex w-full items-start justify-between gap-2 rounded-xl border px-3 py-2 text-left transition-colors ${
                    active
                      ? 'border-[#7B8FA1] bg-[#7B8FA1]/15 text-[#EAE6E1]'
                      : 'border-[rgba(255,248,240,0.08)] bg-[#262422]/60 text-[#9E9890] hover:bg-[#262422]'
                  }`}
                >
                  <div className="min-w-0">
                    <span className="block text-xs font-semibold text-[#EAE6E1]">{c.label}</span>
                    <span className="block text-[11px] text-[#76716A]">{c.hint}</span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Game / System Audio Toggle */}
        <label className="mt-4 flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-[rgba(255,248,240,0.08)] bg-[#262422]/60 px-3 py-2.5">
          <span className="flex items-center gap-2.5">
            <Volume2 className="h-4 w-4 shrink-0 text-[#6E9E87]" />
            <span>
              <span className="block text-xs font-medium text-[#EAE6E1]">
                Share game / system audio
              </span>
              <span className="block text-[11px] text-[#76716A]">
                Stereo 128 kbps Opus without voice filtering
              </span>
            </span>
          </span>
          <input
            type="checkbox"
            checked={options.includeAudio}
            onChange={(e) => setOptions((prev) => ({ ...prev, includeAudio: e.target.checked }))}
            className="h-4 w-4 rounded accent-[#6E9E87]"
          />
        </label>

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-3.5 py-2 text-xs font-medium text-[#9E9890] transition-colors hover:bg-[#262422] hover:text-[#EAE6E1]"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={starting}
            onClick={() => void handleLaunch()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#6E9E87] px-4 py-2 text-xs font-semibold text-[#161514] transition-opacity hover:opacity-90 disabled:opacity-60"
          >
            <MonitorUp className="h-3.5 w-3.5" />
            <span>{starting ? 'Starting…' : 'Choose screen or game'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
