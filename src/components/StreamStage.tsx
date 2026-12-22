import {
  Cpu,
  Eye,
  EyeOff,
  Maximize2,
  Minimize2,
  MonitorOff,
  Radio,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { RemoteScreenStream } from '../hooks/useVoiceRoom';
import type { ScreenShareMeta } from '../lib/realtimeClient';
import { formatEncoderBadge, type LiveStreamStats } from '../lib/videoEncoder';

interface StreamStageProps {
  currentDisplayName: string;
  screenSharing: boolean;
  localScreenStream: MediaStream | null;
  localStreamStats: LiveStreamStats | null;
  localStreamMeta: ScreenShareMeta | null;
  availableStreams: RemoteScreenStream[];
  watchingUid: string | null;
  watchedStream: MediaStream | null;
  streamVolume: number;
  streamMuted: boolean;
  voiceDeafened: boolean;
  outputDeviceId: string;
  usingTurnRelay: boolean;
  onSetStreamVolume: (vol: number) => void;
  onSetStreamMuted: (muted: boolean) => void;
  onWatchStream: (uid: string) => Promise<void>;
  onStopWatching: () => Promise<void>;
  onStopScreenShare: () => Promise<void>;
}

export function StreamStage({
  currentDisplayName,
  screenSharing,
  localScreenStream,
  localStreamStats,
  localStreamMeta,
  availableStreams,
  watchingUid,
  watchedStream,
  streamVolume,
  streamMuted,
  voiceDeafened,
  outputDeviceId,
  usingTurnRelay,
  onSetStreamVolume,
  onSetStreamMuted,
  onWatchStream,
  onStopWatching,
  onStopScreenShare,
}: StreamStageProps) {
  const [showSelfPreview, setShowSelfPreview] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const watchedMeta = watchingUid
    ? availableStreams.find((s) => s.uid === watchingUid) || null
    : null;

  const isViewingRemote = Boolean(watchingUid && watchedMeta);
  const isViewingSelf = !isViewingRemote && screenSharing && showSelfPreview && Boolean(localScreenStream);
  const activeVideoStream = isViewingRemote ? watchedStream : isViewingSelf ? localScreenStream : null;

  // Bind active MediaStream to <video>
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.srcObject !== activeVideoStream) {
      el.srcObject = activeVideoStream;
    }
    if (activeVideoStream) {
      void el.play().catch(() => undefined);
    }
  }, [activeVideoStream]);

  // Apply volume, mute, and audio output device for remote streams (always mute self preview to avoid echo)
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (!isViewingRemote) {
      el.muted = true;
      return;
    }
    el.muted = streamMuted || voiceDeafened;
    el.volume = Math.max(0, Math.min(1, streamVolume / 100));
    const sinkEl = el as unknown as { setSinkId?: (id: string) => Promise<void> };
    if (typeof sinkEl.setSinkId === 'function') {
      void sinkEl.setSinkId(outputDeviceId || '').catch(() => undefined);
    }
  }, [isViewingRemote, streamMuted, streamVolume, voiceDeafened, outputDeviceId]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  if (!screenSharing && availableStreams.length === 0) {
    return null;
  }

  const toggleFullscreen = async () => {
    const el = stageContainerRef.current;
    if (!el) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await el.requestFullscreen();
      }
    } catch {
      // Ignore fullscreen failures
    }
  };

  const selfResLabel = localStreamStats?.height
    ? `${localStreamStats.height}p${localStreamStats.fps || localStreamMeta?.fps || 60}`
    : localStreamMeta?.height
      ? `${localStreamMeta.height}p${localStreamMeta.fps || 60}`
      : 'Live';

  const selfBitrateLabel =
    localStreamStats && localStreamStats.bitrateKbps > 0
      ? `${(localStreamStats.bitrateKbps / 1000).toFixed(1)} Mbps`
      : null;

  const selfCodecLabel = localStreamStats?.codec || localStreamMeta?.codec || 'H264';
  const selfEncoderBadge = localStreamStats
    ? formatEncoderBadge(localStreamStats.encoderName, localStreamStats.hwAccelerated)
    : localStreamMeta?.hwAccelerated
      ? 'GPU HW'
      : 'H.264';

  return (
    <div className="shrink-0 border-b border-[rgba(255,248,240,0.08)] bg-[#191816]">
      {/* Compact Live Stream Discovery Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 sm:px-6">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {screenSharing && (
            <div className="inline-flex items-center gap-2 rounded-lg border border-[#6E9E87]/30 bg-[#6E9E87]/12 px-2.5 py-1 text-xs">
              <span className="inline-flex items-center gap-1 font-mono text-[10px] font-semibold uppercase tracking-wide text-[#8EC2A8]">
                <Radio className="h-3 w-3 animate-pulse" />
                Live
              </span>
              <span className="font-medium text-[#EAE6E1]">You</span>
              <span className="font-mono text-[11px] tabular-nums text-[#9E9890]">
                {selfResLabel} · {selfCodecLabel}
                {selfBitrateLabel ? ` · ${selfBitrateLabel}` : ''}
              </span>
              <span
                className="inline-flex items-center gap-1 rounded bg-[#262422] px-1.5 py-0.5 font-mono text-[10px] text-[#8EC2A8]"
                title={localStreamStats?.encoderName || 'Hardware-preferred encoder'}
              >
                <Cpu className="h-2.5 w-2.5" />
                {selfEncoderBadge}
              </span>
              <button
                type="button"
                onClick={() => {
                  if (isViewingRemote) {
                    void onStopWatching();
                    setShowSelfPreview(true);
                  } else {
                    setShowSelfPreview((v) => !v);
                  }
                }}
                className="rounded px-1.5 py-0.5 text-[11px] font-medium text-[#9E9890] transition-colors hover:bg-[#262422] hover:text-[#EAE6E1]"
              >
                {isViewingSelf ? 'Hide' : 'Preview'}
              </button>
              <button
                type="button"
                onClick={() => void onStopScreenShare()}
                className="inline-flex items-center gap-1 rounded bg-[#C96D61]/20 px-1.5 py-0.5 text-[11px] font-medium text-[#E5A39B] transition-colors hover:bg-[#C96D61]/30"
              >
                <MonitorOff className="h-3 w-3" />
                Stop
              </button>
            </div>
          )}

          {availableStreams.map((stream) => {
            const active = watchingUid === stream.uid;
            const res = stream.height ? `${stream.height}p${stream.fps || 60}` : 'Live';
            return (
              <div
                key={stream.uid}
                className={`inline-flex items-center gap-2 rounded-lg border px-2.5 py-1 text-xs ${
                  active
                    ? 'border-[#7B8FA1]/50 bg-[#7B8FA1]/15'
                    : 'border-[rgba(255,248,240,0.08)] bg-[#262422]/80'
                }`}
              >
                <span className="inline-flex items-center gap-1 font-mono text-[10px] font-semibold uppercase tracking-wide text-[#C96D61]">
                  <Radio className="h-3 w-3 animate-pulse" />
                  Live
                </span>
                <span className="max-w-[120px] truncate font-medium text-[#EAE6E1]">
                  {stream.displayName}
                </span>
                <span className="font-mono text-[11px] tabular-nums text-[#9E9890]">
                  {res} · {stream.codec}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    active ? void onStopWatching() : void onWatchStream(stream.uid)
                  }
                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                    active
                      ? 'bg-[#262422] text-[#EAE6E1] hover:bg-[#2D2A27]'
                      : 'bg-[#7B8FA1] text-[#161514] hover:opacity-90'
                  }`}
                >
                  {active ? (
                    <>
                      <EyeOff className="h-3 w-3" />
                      Leave stream
                    </>
                  ) : (
                    <>
                      <Eye className="h-3 w-3" />
                      Watch
                    </>
                  )}
                </button>
              </div>
            );
          })}
        </div>

        {usingTurnRelay && (
          <span
            className="rounded bg-[#262422] px-1.5 py-0.5 font-mono text-[10px] text-[#9E9890]"
            title="Connected via Cloudflare TURN relay"
          >
            TURN
          </span>
        )}
      </div>

      {/* Expandable Video Stage */}
      {(isViewingRemote || isViewingSelf) && (
        <div
          ref={stageContainerRef}
          className={`relative border-t border-[rgba(255,248,240,0.08)] bg-black ${
            isFullscreen ? 'flex h-screen w-screen flex-col justify-center' : ''
          }`}
        >
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted={!isViewingRemote}
            className={`w-full bg-black object-contain ${
              isFullscreen ? 'max-h-[calc(100vh-44px)] flex-1' : 'max-h-[380px] sm:max-h-[440px]'
            }`}
          />

          {isViewingRemote && !watchedStream && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/70 text-xs text-[#9E9890]">
              Connecting to {watchedMeta?.displayName}&rsquo;s stream via Cloudflare SFU…
            </div>
          )}

          {/* Bottom Control Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 bg-[#161514]/95 px-4 py-2 text-xs">
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate font-medium text-[#EAE6E1]">
                {isViewingRemote
                  ? `${watchedMeta?.displayName}'s stream`
                  : `${currentDisplayName} (Your preview)`}
              </span>
              <span className="font-mono text-[11px] tabular-nums text-[#76716A]">
                {isViewingRemote
                  ? `${watchedMeta?.height || 1080}p${watchedMeta?.fps || 60} · ${watchedMeta?.codec || 'H264'}${watchedMeta?.hwAccelerated ? ' · GPU HW' : ''}`
                  : `${selfResLabel} · ${selfCodecLabel}${selfBitrateLabel ? ` · ${selfBitrateLabel}` : ''} · ${selfEncoderBadge}`}
              </span>
            </div>

            <div className="flex items-center gap-2">
              {isViewingRemote && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onSetStreamMuted(!streamMuted)}
                    className="rounded p-1 text-[#9E9890] transition-colors hover:bg-[#262422] hover:text-[#EAE6E1]"
                    aria-label={streamMuted ? 'Unmute stream audio' : 'Mute stream audio'}
                    title={streamMuted ? 'Unmute stream' : 'Mute stream'}
                  >
                    {streamMuted || voiceDeafened ? (
                      <VolumeX className="h-3.5 w-3.5 text-[#C96D61]" />
                    ) : (
                      <Volume2 className="h-3.5 w-3.5" />
                    )}
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={streamMuted || voiceDeafened ? 0 : streamVolume}
                    onChange={(e) => {
                      const next = Number(e.target.value);
                      if (streamMuted && next > 0) onSetStreamMuted(false);
                      onSetStreamVolume(next);
                    }}
                    className="h-1 w-20 cursor-pointer accent-[#7B8FA1]"
                    aria-label="Stream volume"
                  />
                </div>
              )}

              <button
                type="button"
                onClick={() => void toggleFullscreen()}
                className="inline-flex items-center gap-1 rounded-md bg-[#262422] px-2 py-1 text-[11px] font-medium text-[#EAE6E1] transition-colors hover:bg-[#2D2A27]"
                title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
              >
                {isFullscreen ? (
                  <Minimize2 className="h-3.5 w-3.5" />
                ) : (
                  <Maximize2 className="h-3.5 w-3.5" />
                )}
                <span className="hidden sm:inline">{isFullscreen ? 'Exit' : 'Fullscreen'}</span>
              </button>

              {isViewingRemote ? (
                <button
                  type="button"
                  onClick={() => void onStopWatching()}
                  className="rounded-md bg-[#C96D61]/15 px-2 py-1 text-[11px] font-medium text-[#E5A39B] transition-colors hover:bg-[#C96D61]/25"
                >
                  Close
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowSelfPreview(false)}
                  className="rounded-md bg-[#262422] px-2 py-1 text-[11px] font-medium text-[#9E9890] transition-colors hover:text-[#EAE6E1]"
                >
                  Hide preview
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
