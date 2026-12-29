import {
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  SCHEMA_LIMITS,
  VOICE_HEARTBEAT_INTERVAL_MS,
  VOICE_PEER_STALE_MS,
} from '../lib/constants';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  buildRoomWebSocketUrl,
  createSfuSession,
  fetchTurnIceServers,
  getFreshFirebaseToken,
  sfuRenegotiate,
  sfuTracksClose,
  sfuTracksNew,
  type RoomPeerState,
  type ScreenShareMeta,
  type SfuTrackSpec,
} from '../lib/realtimeClient';
import { isTauriDesktop, listenNativePttState, setNativePttBinding } from '../lib/tauri';
import {
  applyCodecPreferences,
  configureGameVideoSender,
  inspectOutboundVideoStats,
  STREAM_QUALITY_PRESETS,
  tuneSdpForGameStreaming,
  type LiveStreamStats,
  type ScreenShareOptions,
} from '../lib/videoEncoder';
import {
  computeVoiceMeterLevel,
  createVoiceHighpassFilter,
  createVoiceLimiter,
  VAD_ATTACK_FRAMES,
  VAD_HOLD_MS,
  VAD_HYSTERESIS_DB_PERCENT,
  VOICE_METER_FFT_SIZE,
} from '../lib/voiceMeter';
import { playVoiceTone } from '../lib/voiceTones';
import type { UserProfile, VoicePeerRecord } from '../types/hearth';
import {
  eventMatchesPttMods,
  isMouseTrigger,
  modifierFromCode,
  mouseTriggerFromButton,
  parsePttBinding,
  type VoiceSettings,
} from '../types/voiceSettings';

const VOICE_SESSION_STORAGE_PREFIX = 'murmur_active_voice_group_v1_';

function saveActiveVoiceGroup(uid: string, groupId: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    const key = `${VOICE_SESSION_STORAGE_PREFIX}${uid}`;
    if (groupId) {
      window.localStorage.setItem(key, groupId);
    } else {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage errors
  }
}

function loadActiveVoiceGroup(uid: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(`${VOICE_SESSION_STORAGE_PREFIX}${uid}`);
  } catch {
    return null;
  }
}

export interface RemoteScreenStream {
  uid: string;
  displayName: string;
  photoURL: string;
  sessionId: string;
  videoTrackName: string;
  audioTrackName?: string;
  width: number;
  height: number;
  fps: number;
  codec: string;
  hwAccelerated: boolean;
}

interface RemoteVoiceSub {
  uid: string;
  key: string;
  mid: string;
  audioEl: HTMLAudioElement;
  analyserCleanup?: () => void;
}

interface MidTrackBinding {
  kind: 'voice' | 'screen-video' | 'screen-audio';
  uid: string;
  key: string;
}

export interface UseVoiceRoomResult {
  activeGroupId: string | null;
  activeGroupName: string;
  peers: VoicePeerRecord[];
  speakingMap: Record<string, boolean>;
  muted: boolean;
  deafened: boolean;
  joining: boolean;
  joiningGroupId: string | null;
  joiningGroupName: string;
  joiningStage: string | null;
  elapsedSeconds: number;
  liveMicLevel: number;
  pttActive: boolean;
  voiceError: string | null;
  connectionState: RTCPeerConnectionState | 'idle';
  usingTurnRelay: boolean;
  // Screen sharing (publisher)
  screenSharing: boolean;
  startingScreenShare: boolean;
  localScreenStream: MediaStream | null;
  localStreamStats: LiveStreamStats | null;
  localStreamMeta: ScreenShareMeta | null;
  startScreenShare: (options: ScreenShareOptions) => Promise<void>;
  stopScreenShare: () => Promise<void>;
  // Screen sharing (viewer)
  availableStreams: RemoteScreenStream[];
  watchingUid: string | null;
  watchedStream: MediaStream | null;
  streamVolume: number;
  streamMuted: boolean;
  setStreamVolume: (vol: number) => void;
  setStreamMuted: (muted: boolean) => void;
  watchStream: (streamerUid: string) => Promise<void>;
  stopWatchingStream: () => Promise<void>;
  // Voice controls
  joinVoice: (groupId: string, groupName: string) => Promise<void>;
  leaveVoice: () => Promise<void>;
  toggleMute: () => Promise<void>;
  toggleDeafen: () => Promise<void>;
  clearVoiceError: () => void;
}

function getAudioContextCtor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  return (
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext ||
    null
  );
}

function attachRemoteSpeakingAnalyser(
  stream: MediaStream,
  audioCtxRef: React.MutableRefObject<AudioContext | null>,
  onSpeakingChange: (speaking: boolean) => void,
): () => void {
  const AudioCtx = getAudioContextCtor();
  if (!AudioCtx) return () => undefined;

  let ctx = audioCtxRef.current;
  if (!ctx || ctx.state === 'closed') {
    ctx = new AudioCtx();
    audioCtxRef.current = ctx;
  }
  if (ctx.state === 'suspended') {
    void ctx.resume().catch(() => undefined);
  }

  let source: MediaStreamAudioSourceNode;
  try {
    source = ctx.createMediaStreamSource(stream);
  } catch {
    return () => undefined;
  }
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 256;
  analyser.smoothingTimeConstant = 0.6;
  source.connect(analyser);

  const data = new Uint8Array(analyser.frequencyBinCount);
  let lastSpeaking = false;
  let lastChangeAt = 0;

  const timer = window.setInterval(() => {
    analyser.getByteFrequencyData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i += 1) {
      sum += data[i];
    }
    const avg = sum / data.length;
    const isNow = avg > 14;
    const now = Date.now();
    if (isNow !== lastSpeaking && (isNow || now - lastChangeAt > 300)) {
      lastSpeaking = isNow;
      lastChangeAt = now;
      onSpeakingChange(isNow);
    }
  }, 120);

  return () => {
    window.clearInterval(timer);
    try {
      source.disconnect();
      analyser.disconnect();
    } catch {
      // Ignore cleanup errors
    }
  };
}

async function applyVoiceAudioBitrate(
  sender: RTCRtpSender | null,
  bitrateKbps: number,
): Promise<void> {
  if (!sender || sender.track?.kind !== 'audio') return;
  try {
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) {
      params.encodings = [{}];
    }
    params.encodings[0].maxBitrate = bitrateKbps * 1000;
    await sender.setParameters(params);
  } catch {
    // Ignore until negotiation completes
  }
}

async function applyOutputDevice(el: HTMLMediaElement, deviceId: string): Promise<void> {
  const sinkEl = el as unknown as { setSinkId?: (id: string) => Promise<void> };
  if (typeof sinkEl.setSinkId !== 'function') return;
  try {
    await sinkEl.setSinkId(deviceId || '');
  } catch {
    // Ignore unsupported sink errors
  }
}

function getMicConstraints(settings: VoiceSettings): MediaTrackConstraints {
  return {
    deviceId: settings.inputDeviceId ? { exact: settings.inputDeviceId } : undefined,
    echoCancellation: settings.echoCancellation,
    noiseSuppression: settings.noiseSuppression,
    autoGainControl: settings.autoGainControl,
  };
}

async function waitForIceGathering(pc: RTCPeerConnection, timeoutMs = 550): Promise<void> {
  if (pc.iceGatheringState === 'complete') return;
  await new Promise<void>((resolve) => {
    let settled = false;
    let earlyTimer: number | null = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(hardTimer);
      if (earlyTimer !== null) window.clearTimeout(earlyTimer);
      pc.removeEventListener('icegatheringstatechange', onStateChange);
      pc.removeEventListener('icecandidate', onCandidate);
      resolve();
    };
    const onStateChange = () => {
      if (pc.iceGatheringState === 'complete') finish();
    };
    const onCandidate = (event: RTCPeerConnectionIceEvent) => {
      if (!event.candidate) {
        finish();
        return;
      }
      // Once we have a public reflexive or relay candidate, wait just 120ms for any siblings
      // instead of blocking a full second on unused network interfaces
      const cand = event.candidate.candidate || '';
      if (earlyTimer === null && (cand.includes(' typ srflx ') || cand.includes(' typ relay '))) {
        earlyTimer = window.setTimeout(finish, 120);
      }
    };
    const hardTimer = window.setTimeout(finish, timeoutMs);
    pc.addEventListener('icegatheringstatechange', onStateChange);
    pc.addEventListener('icecandidate', onCandidate);
  });
}

export function useVoiceRoom(
  profile: UserProfile | null,
  settings: VoiceSettings,
): UseVoiceRoomResult {
  const [activeGroupId, setActiveGroupId] = useState<string | null>(null);
  const [activeGroupName, setActiveGroupName] = useState('');
  const [peers, setPeers] = useState<VoicePeerRecord[]>([]);
  const [speakingMap, setSpeakingMap] = useState<Record<string, boolean>>({});
  const [muted, setMuted] = useState(false);
  const [deafened, setDeafened] = useState(false);
  const [joining, setJoining] = useState(false);
  const [joiningGroupId, setJoiningGroupId] = useState<string | null>(null);
  const [joiningGroupName, setJoiningGroupName] = useState('');
  const [joiningStage, setJoiningStage] = useState<string | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [liveMicLevel, setLiveMicLevel] = useState(0);
  const [pttActive, setPttActive] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [connectionState, setConnectionState] = useState<RTCPeerConnectionState | 'idle'>('idle');
  const [usingTurnRelay, setUsingTurnRelay] = useState(false);

  // Screen sharing publisher state
  const [screenSharing, setScreenSharing] = useState(false);
  const [startingScreenShare, setStartingScreenShare] = useState(false);
  const [localScreenStream, setLocalScreenStream] = useState<MediaStream | null>(null);
  const [localStreamStats, setLocalStreamStats] = useState<LiveStreamStats | null>(null);
  const [localStreamMeta, setLocalStreamMeta] = useState<ScreenShareMeta | null>(null);

  // Screen sharing viewer state
  const [availableStreams, setAvailableStreams] = useState<RemoteScreenStream[]>([]);
  const [watchingUid, setWatchingUid] = useState<string | null>(null);
  const [watchedStream, setWatchedStream] = useState<MediaStream | null>(null);
  const [streamVolume, setStreamVolume] = useState(80);
  const [streamMuted, setStreamMuted] = useState(false);

  // Core voice & SFU refs
  const activeGroupRef = useRef<string | null>(null);
  const sfuSessionIdRef = useRef<string | null>(null);
  const sfuPcRef = useRef<RTCPeerConnection | null>(null);
  const sfuQueueRef = useRef<Promise<void>>(Promise.resolve());
  const voiceAudioTrackNameRef = useRef<string>('');
  const voiceSenderRef = useRef<RTCRtpSender | null>(null);

  // WebSocket RoomCoordinator refs
  const roomWsRef = useRef<WebSocket | null>(null);
  const roomWsPingRef = useRef<number | null>(null);
  const roomWsReconnectRef = useRef<number | null>(null);
  const roomPeersRef = useRef<RoomPeerState[]>([]);

  // Remote voice & screen subscription refs
  const midMapRef = useRef<Map<string, MidTrackBinding>>(new Map());
  const remoteVoiceSubsRef = useRef<Map<string, RemoteVoiceSub>>(new Map());
  const pendingVoiceKeysRef = useRef<Set<string>>(new Set());

  // Local screen share refs
  const localScreenStreamRef = useRef<MediaStream | null>(null);
  const localScreenMetaRef = useRef<ScreenShareMeta | null>(null);
  const localScreenMidsRef = useRef<string[]>([]);
  const localVideoSenderRef = useRef<RTCRtpSender | null>(null);
  const screenStatsTimerRef = useRef<number | null>(null);
  const screenStatsPrevSampleRef = useRef<{ bytesSent: number; timestamp: number } | null>(null);

  // Remote watched stream refs
  const watchingUidRef = useRef<string | null>(null);
  const watchedMidsRef = useRef<string[]>([]);
  const watchedMediaStreamRef = useRef<MediaStream | null>(null);

  // Local mic Web Audio graph refs
  const rawStreamRef = useRef<MediaStream | null>(null);
  const outgoingStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const micSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const highpassRef = useRef<BiquadFilterNode | null>(null);
  const inputGainRef = useRef<GainNode | null>(null);
  const limiterRef = useRef<DynamicsCompressorNode | null>(null);
  const gateGainRef = useRef<GainNode | null>(null);
  const micAnalyserRef = useRef<AnalyserNode | null>(null);
  const micMeterTimerRef = useRef<number | null>(null);
  const micConstraintSigRef = useRef<string>('');

  const joinedAtMsRef = useRef<number | null>(null);
  const mutedRef = useRef(false);
  const deafenedRef = useRef(false);
  const preDeafenMutedRef = useRef(false);
  const pttActiveRef = useRef(false);
  const pttReleaseTimerRef = useRef<number | null>(null);
  const vadLastOpenAtRef = useRef(0);
  const audioHostRef = useRef<HTMLDivElement | null>(null);
  const profileRef = useRef<UserProfile | null>(profile);
  const settingsRef = useRef<VoiceSettings>(settings);
  const prevPeerUidsRef = useRef<Set<string>>(new Set());
  const peerSnapshotReadyRef = useRef(false);

  useEffect(() => {
    profileRef.current = profile;
  }, [profile]);

  // Clean up any orphaned Firestore voice presence left behind by a previous crash or update
  // and pre-warm Cloudflare TURN credentials so clicking Join Voice feels instant
  useEffect(() => {
    const uid = profile?.uid;
    if (!uid) return;
    void fetchTurnIceServers().catch(() => undefined);
    const leftoverGroupId = loadActiveVoiceGroup(uid);
    if (!leftoverGroupId || activeGroupRef.current === leftoverGroupId) return;
    saveActiveVoiceGroup(uid, null);
    void deleteDoc(doc(db, 'groups', leftoverGroupId, 'voicePeers', uid)).catch(() => undefined);
  }, [profile?.uid]);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  // Serializes all SDP mutations on the single SFU PeerConnection
  const enqueueSfuOp = useCallback((op: () => Promise<void>): Promise<void> => {
    const next = sfuQueueRef.current.then(op, op);
    sfuQueueRef.current = next.catch(() => undefined);
    return next;
  }, []);

  // Push our live SFU session + screen share metadata to the Cloudflare RoomCoordinator DO
  const sendRoomSync = useCallback(() => {
    const ws = roomWsRef.current;
    const me = profileRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || !me) return;
    try {
      ws.send(
        JSON.stringify({
          type: 'sync',
          displayName: me.displayName,
          photoURL: me.photoURL || '',
          sessionId: sfuSessionIdRef.current || '',
          audioTrackName: voiceAudioTrackNameRef.current || '',
          muted: mutedRef.current,
          deafened: deafenedRef.current,
          screenShare: localScreenMetaRef.current,
          watchingUid: watchingUidRef.current,
        }),
      );
    } catch {
      // Ignore send errors on closing socket
    }
  }, []);

  // Apply output mute & volume live to every remote voice audio element
  useEffect(() => {
    deafenedRef.current = deafened;
    const vol = Math.max(0, Math.min(1, settings.outputVolume / 100));
    remoteVoiceSubsRef.current.forEach((sub) => {
      sub.audioEl.muted = deafened;
      sub.audioEl.volume = vol;
    });
  }, [deafened, settings.outputVolume]);

  // Apply output device live when supported
  useEffect(() => {
    remoteVoiceSubsRef.current.forEach((sub) => {
      void applyOutputDevice(sub.audioEl, settings.outputDeviceId);
    });
  }, [settings.outputDeviceId]);

  // Apply input gain live
  useEffect(() => {
    const ctx = audioCtxRef.current;
    const gain = inputGainRef.current;
    if (ctx && gain) {
      gain.gain.setTargetAtTime(settings.inputVolume / 100, ctx.currentTime, 0.02);
    }
  }, [settings.inputVolume]);

  // Apply Opus voice target bitrate live
  useEffect(() => {
    void applyVoiceAudioBitrate(voiceSenderRef.current, settings.opusBitrateKbps);
  }, [settings.opusBitrateKbps]);

  // Live-switch input device or filtering constraints while connected
  useEffect(() => {
    if (!activeGroupRef.current || !audioCtxRef.current || !inputGainRef.current) return;
    const nextSig = JSON.stringify([
      settings.inputDeviceId,
      settings.echoCancellation,
      settings.noiseSuppression,
      settings.autoGainControl,
    ]);
    if (nextSig === micConstraintSigRef.current) return;
    micConstraintSigRef.current = nextSig;

    let cancelled = false;
    void (async () => {
      try {
        const nextStream = await navigator.mediaDevices.getUserMedia({
          audio: getMicConstraints(settings),
          video: false,
        });
        if (cancelled || !audioCtxRef.current || !inputGainRef.current) {
          nextStream.getTracks().forEach((t) => t.stop());
          return;
        }
        const ctx = audioCtxRef.current;
        const nextSource = ctx.createMediaStreamSource(nextStream);
        nextSource.connect(highpassRef.current || inputGainRef.current);
        try {
          micSourceRef.current?.disconnect();
        } catch {
          // Ignore disconnect errors
        }
        rawStreamRef.current?.getTracks().forEach((t) => t.stop());
        rawStreamRef.current = nextStream;
        micSourceRef.current = nextSource;
      } catch {
        setVoiceError('Could not switch microphone with those settings.');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    settings.inputDeviceId,
    settings.echoCancellation,
    settings.noiseSuppression,
    settings.autoGainControl,
  ]);

  const setSpeakingForUid = useCallback((uid: string, isSpeaking: boolean) => {
    setSpeakingMap((prev) => {
      if (Boolean(prev[uid]) === isSpeaking) return prev;
      return { ...prev, [uid]: isSpeaking };
    });
  }, []);

  // Push-to-talk key, combo, and mouse-button listeners while connected.
  useEffect(() => {
    const isDesktop = isTauriDesktop();

    const applyGateGainImmediate = (open: boolean) => {
      const ctx = audioCtxRef.current;
      const gate = gateGainRef.current;
      if (!ctx || !gate) return;
      const shouldOpen = open && !mutedRef.current && !deafenedRef.current;
      gate.gain.setTargetAtTime(shouldOpen ? 1 : 0, ctx.currentTime, 0.006);
      const me = profileRef.current;
      if (me) {
        setSpeakingForUid(me.uid, shouldOpen);
      }
    };

    if (!activeGroupId || settings.inputMode !== 'ptt') {
      pttActiveRef.current = false;
      setPttActive(false);
      if (pttReleaseTimerRef.current) {
        window.clearTimeout(pttReleaseTimerRef.current);
        pttReleaseTimerRef.current = null;
      }
      if (isDesktop) {
        void setNativePttBinding('');
      }
      return;
    }

    const { mods, trigger } = parsePttBinding(settings.pttKey);
    if (!trigger) {
      if (isDesktop) {
        void setNativePttBinding('');
      }
      return;
    }
    const isMouse = isMouseTrigger(trigger);
    const triggerMod = modifierFromCode(trigger);

    const isTypingElement = (target: EventTarget | null) => {
      const el = target as HTMLElement | null;
      return Boolean(
        el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable),
      );
    };

    const activatePtt = () => {
      if (pttReleaseTimerRef.current) {
        window.clearTimeout(pttReleaseTimerRef.current);
        pttReleaseTimerRef.current = null;
      }
      pttActiveRef.current = true;
      setPttActive(true);
      applyGateGainImmediate(true);
    };

    const releasePtt = () => {
      if (!pttActiveRef.current) return;
      if (pttReleaseTimerRef.current) window.clearTimeout(pttReleaseTimerRef.current);
      pttReleaseTimerRef.current = window.setTimeout(() => {
        pttActiveRef.current = false;
        setPttActive(false);
        applyGateGainImmediate(false);
        pttReleaseTimerRef.current = null;
      }, settings.pttReleaseMs);
    };

    const forceDeactivate = () => {
      if (pttReleaseTimerRef.current) {
        window.clearTimeout(pttReleaseTimerRef.current);
        pttReleaseTimerRef.current = null;
      }
      pttActiveRef.current = false;
      setPttActive(false);
      applyGateGainImmediate(false);
    };

    if (isDesktop) {
      let cancelled = false;
      let unlisten: (() => void) | null = null;

      void setNativePttBinding(settings.pttKey);
      void listenNativePttState((active) => {
        if (cancelled) return;
        if (active) {
          if (
            document.hasFocus() &&
            !isMouse &&
            !triggerMod &&
            mods.length === 0 &&
            isTypingElement(document.activeElement)
          ) {
            return;
          }
          activatePtt();
        } else {
          releasePtt();
        }
      }).then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlisten = fn;
        }
      });

      const preventFocusedSpace = (e: KeyboardEvent) => {
        if (!isMouse && trigger === 'Space' && e.code === 'Space' && !isTypingElement(e.target)) {
          if (eventMatchesPttMods(mods, e)) e.preventDefault();
        }
      };
      const preventFocusedMouse = (e: MouseEvent) => {
        if (!isMouse) return;
        const btn = mouseTriggerFromButton(e.button);
        if (btn === trigger && (btn === 'Mouse3' || btn === 'Mouse4' || btn === 'Mouse1')) {
          e.preventDefault();
        }
      };

      window.addEventListener('keydown', preventFocusedSpace);
      window.addEventListener('mousedown', preventFocusedMouse);
      window.addEventListener('mouseup', preventFocusedMouse);
      window.addEventListener('auxclick', preventFocusedMouse);

      return () => {
        cancelled = true;
        unlisten?.();
        window.removeEventListener('keydown', preventFocusedSpace);
        window.removeEventListener('mousedown', preventFocusedMouse);
        window.removeEventListener('mouseup', preventFocusedMouse);
        window.removeEventListener('auxclick', preventFocusedMouse);
        void setNativePttBinding('');
      };
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (isMouse || e.repeat) return;
      if (e.code !== trigger) return;
      if (isTypingElement(e.target) && !triggerMod && mods.length === 0) return;
      if (!triggerMod && !eventMatchesPttMods(mods, e)) return;
      if (trigger === 'Space' && !isTypingElement(e.target)) e.preventDefault();
      activatePtt();
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code === trigger) {
        releasePtt();
        return;
      }
      const releasedMod = modifierFromCode(e.code);
      if (releasedMod && mods.includes(releasedMod)) {
        releasePtt();
      }
    };

    const handleMouseDown = (e: MouseEvent) => {
      if (!isMouse) return;
      const btn = mouseTriggerFromButton(e.button);
      if (btn !== trigger) return;
      if (!eventMatchesPttMods(mods, e)) return;
      if (btn === 'Mouse3' || btn === 'Mouse4' || btn === 'Mouse1') {
        e.preventDefault();
      }
      activatePtt();
    };

    const handleMouseUp = (e: MouseEvent) => {
      if (!isMouse) return;
      const btn = mouseTriggerFromButton(e.button);
      if (btn !== trigger) return;
      if (btn === 'Mouse3' || btn === 'Mouse4' || btn === 'Mouse1') {
        e.preventDefault();
      }
      releasePtt();
    };

    const handleAuxClick = (e: MouseEvent) => {
      if (!isMouse) return;
      const btn = mouseTriggerFromButton(e.button);
      if (btn === trigger && (btn === 'Mouse3' || btn === 'Mouse4' || btn === 'Mouse1')) {
        e.preventDefault();
      }
    };

    const handleVisibility = () => {
      if (document.hidden) forceDeactivate();
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('mouseup', handleMouseUp);
    window.addEventListener('auxclick', handleAuxClick);
    window.addEventListener('blur', forceDeactivate);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('mouseup', handleMouseUp);
      window.removeEventListener('auxclick', handleAuxClick);
      window.removeEventListener('blur', forceDeactivate);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [activeGroupId, settings.inputMode, settings.pttKey, settings.pttReleaseMs, setSpeakingForUid]);

  // Mount hidden container for remote SFU voice audio elements
  useEffect(() => {
    const host = document.createElement('div');
    host.style.display = 'none';
    host.setAttribute('aria-hidden', 'true');
    document.body.appendChild(host);
    audioHostRef.current = host;
    return () => {
      host.remove();
      audioHostRef.current = null;
    };
  }, []);

  const disposeRemoteVoiceSub = useCallback((remoteUid: string, closeOnSfu: boolean) => {
    const sub = remoteVoiceSubsRef.current.get(remoteUid);
    if (!sub) return;
    sub.analyserCleanup?.();
    sub.audioEl.srcObject = null;
    sub.audioEl.remove();
    remoteVoiceSubsRef.current.delete(remoteUid);
    midMapRef.current.delete(sub.mid);
    setSpeakingMap((prev) => {
      if (!(remoteUid in prev)) return prev;
      const next = { ...prev };
      delete next[remoteUid];
      return next;
    });

    const sessionId = sfuSessionIdRef.current;
    if (closeOnSfu && sessionId && sub.mid) {
      void sfuTracksClose(sessionId, {
        tracks: [{ mid: sub.mid }],
        force: true,
      }).catch(() => undefined);
    }
  }, []);

  const stopWatchingStreamInternal = useCallback((closeOnSfu: boolean) => {
    const mids = watchedMidsRef.current;
    watchedMidsRef.current = [];
    watchingUidRef.current = null;
    setWatchingUid(null);
    if (watchedMediaStreamRef.current) {
      watchedMediaStreamRef.current.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // Ignore
        }
      });
      watchedMediaStreamRef.current = null;
    }
    setWatchedStream(null);
    for (const mid of mids) {
      midMapRef.current.delete(mid);
    }

    const sessionId = sfuSessionIdRef.current;
    if (closeOnSfu) {
      sendRoomSync();
    }
    if (closeOnSfu && sessionId && mids.length > 0) {
      void sfuTracksClose(sessionId, {
        tracks: mids.map((mid) => ({ mid })),
        force: true,
      }).catch(() => undefined);
    }
  }, []);

  const stopWatchingStream = useCallback(async () => {
    stopWatchingStreamInternal(true);
  }, [stopWatchingStreamInternal]);

  const stopScreenShareInternal = useCallback(
    (closeOnSfu: boolean) => {
      if (screenStatsTimerRef.current) {
        window.clearInterval(screenStatsTimerRef.current);
        screenStatsTimerRef.current = null;
      }
      screenStatsPrevSampleRef.current = null;
      localVideoSenderRef.current = null;

      const stream = localScreenStreamRef.current;
      if (stream) {
        stream.getTracks().forEach((track) => {
          track.onended = null;
          track.stop();
        });
        localScreenStreamRef.current = null;
      }

      const mids = localScreenMidsRef.current;
      localScreenMidsRef.current = [];
      localScreenMetaRef.current = null;

      setLocalScreenStream(null);
      setLocalStreamStats(null);
      setLocalStreamMeta(null);
      setScreenSharing(false);
      setStartingScreenShare(false);

      sendRoomSync();

      const sessionId = sfuSessionIdRef.current;
      if (closeOnSfu && sessionId && mids.length > 0) {
        void sfuTracksClose(sessionId, {
          tracks: mids.map((mid) => ({ mid })),
          force: true,
        }).catch(() => undefined);
      }
    },
    [sendRoomSync],
  );

  const stopScreenShare = useCallback(async () => {
    stopScreenShareInternal(true);
  }, [stopScreenShareInternal]);

  const pullRemoteVoiceTracks = useCallback(
    (peersToPull: RoomPeerState[]) => {
      const sessionId = sfuSessionIdRef.current;
      const pc = sfuPcRef.current;
      if (!sessionId || !pc || peersToPull.length === 0) return;

      const toSubscribe: { peer: RoomPeerState; key: string }[] = [];
      for (const peer of peersToPull) {
        if (!peer.sessionId || !peer.audioTrackName) continue;
        const key = `${peer.sessionId}:${peer.audioTrackName}`;
        const existing = remoteVoiceSubsRef.current.get(peer.uid);
        if (existing && existing.key === key) continue;
        if (pendingVoiceKeysRef.current.has(key)) continue;
        if (existing) {
          disposeRemoteVoiceSub(peer.uid, true);
        }
        pendingVoiceKeysRef.current.add(key);
        toSubscribe.push({ peer, key });
      }

      if (toSubscribe.length === 0) return;

      void enqueueSfuOp(async () => {
        const liveSessionId = sfuSessionIdRef.current;
        const livePc = sfuPcRef.current;
        if (!liveSessionId || !livePc || livePc.signalingState === 'closed') {
          toSubscribe.forEach(({ key }) => pendingVoiceKeysRef.current.delete(key));
          return;
        }

        try {
          const tracksPayload: SfuTrackSpec[] = toSubscribe.map(({ peer }) => ({
            location: 'remote',
            sessionId: peer.sessionId,
            trackName: peer.audioTrackName,
          }));

          const res = await sfuTracksNew(liveSessionId, { tracks: tracksPayload });
          const returnedTracks = res.tracks || [];

          // Map each assigned mid BEFORE applying the remote offer so ontrack resolves synchronously
          returnedTracks.forEach((tr, idx) => {
            const target = toSubscribe[idx];
            if (!target || !tr.mid || tr.errorCode) return;
            midMapRef.current.set(tr.mid, {
              kind: 'voice',
              uid: target.peer.uid,
              key: target.key,
            });
          });

          if (res.requiresImmediateRenegotiation && res.sessionDescription) {
            await livePc.setRemoteDescription(res.sessionDescription);
            const answer = await livePc.createAnswer();
            await livePc.setLocalDescription(answer);
            await waitForIceGathering(livePc, 900);
            if (livePc.localDescription) {
              await sfuRenegotiate(liveSessionId, {
                type: livePc.localDescription.type,
                sdp: livePc.localDescription.sdp,
              });
            }
          }
        } catch (error) {
          console.warn('Could not pull remote SFU voice tracks', error);
        } finally {
          toSubscribe.forEach(({ key }) => pendingVoiceKeysRef.current.delete(key));
        }
      });
    },
    [disposeRemoteVoiceSub, enqueueSfuOp],
  );

  const handleRoomStateUpdate = useCallback(
    (incomingPeers: RoomPeerState[]) => {
      const me = profileRef.current;
      if (!me) return;
      roomPeersRef.current = incomingPeers;

      const remotePeers = incomingPeers.filter((p) => p.uid !== me.uid);
      const remoteUidSet = new Set(remotePeers.map((p) => p.uid));

      // Remove voice subscriptions for peers that left
      Array.from(remoteVoiceSubsRef.current.keys()).forEach((uid) => {
        if (!remoteUidSet.has(uid)) {
          disposeRemoteVoiceSub(uid, true);
        }
      });

      // Pull any newly published voice audio tracks
      pullRemoteVoiceTracks(remotePeers.filter((p) => p.sessionId && p.audioTrackName));

      // Update available remote screen streams
      const streams: RemoteScreenStream[] = [];
      for (const p of remotePeers) {
        if (p.sessionId && p.screenShare?.videoTrackName) {
          streams.push({
            uid: p.uid,
            displayName: p.displayName,
            photoURL: p.photoURL,
            sessionId: p.sessionId,
            videoTrackName: p.screenShare.videoTrackName,
            audioTrackName: p.screenShare.audioTrackName,
            width: p.screenShare.width,
            height: p.screenShare.height,
            fps: p.screenShare.fps,
            codec: p.screenShare.codec,
            hwAccelerated: p.screenShare.hwAccelerated,
          });
        }
      }
      setAvailableStreams(streams);

      // If the streamer we were watching stopped sharing or left, cleanly stop watching
      if (watchingUidRef.current) {
        const stillLive = streams.some((s) => s.uid === watchingUidRef.current);
        if (!stillLive) {
          stopWatchingStreamInternal(true);
        }
      }
    },
    [disposeRemoteVoiceSub, pullRemoteVoiceTracks, stopWatchingStreamInternal],
  );

  const closeRoomWebSocket = useCallback(() => {
    if (roomWsPingRef.current) {
      window.clearInterval(roomWsPingRef.current);
      roomWsPingRef.current = null;
    }
    if (roomWsReconnectRef.current) {
      window.clearTimeout(roomWsReconnectRef.current);
      roomWsReconnectRef.current = null;
    }
    if (roomWsRef.current) {
      try {
        roomWsRef.current.onopen = null;
        roomWsRef.current.onmessage = null;
        roomWsRef.current.onclose = null;
        roomWsRef.current.onerror = null;
        roomWsRef.current.close(1000, 'Left voice room');
      } catch {
        // Ignore
      }
      roomWsRef.current = null;
    }
    roomPeersRef.current = [];
  }, []);

  const connectRoomWebSocket = useCallback(
    async (groupId: string) => {
      closeRoomWebSocket();
      let token: string;
      try {
        token = await getFreshFirebaseToken();
      } catch {
        return;
      }
      if (activeGroupRef.current !== groupId) return;

      const ws = new WebSocket(buildRoomWebSocketUrl(groupId, token));
      roomWsRef.current = ws;

      ws.onopen = () => {
        if (activeGroupRef.current !== groupId) {
          ws.close();
          return;
        }
        sendRoomSync();
        roomWsPingRef.current = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            try {
              ws.send(JSON.stringify({ type: 'ping' }));
            } catch {
              // Ignore
            }
          }
        }, 25_000);
      };

      ws.onmessage = (event) => {
        if (typeof event.data !== 'string') return;
        try {
          const msg = JSON.parse(event.data) as { type?: string; peers?: RoomPeerState[] };
          if (msg.type === 'room-state' && Array.isArray(msg.peers)) {
            handleRoomStateUpdate(msg.peers);
          }
        } catch {
          // Ignore malformed payloads
        }
      };

      ws.onclose = () => {
        if (roomWsPingRef.current) {
          window.clearInterval(roomWsPingRef.current);
          roomWsPingRef.current = null;
        }
        if (activeGroupRef.current === groupId) {
          roomWsReconnectRef.current = window.setTimeout(() => {
            if (activeGroupRef.current === groupId) {
              void connectRoomWebSocket(groupId);
            }
          }, 2500);
        }
      };
    },
    [closeRoomWebSocket, handleRoomStateUpdate, sendRoomSync],
  );

  const cleanupMediaAndConnections = useCallback(() => {
    closeRoomWebSocket();
    stopScreenShareInternal(false);
    stopWatchingStreamInternal(false);

    Array.from(remoteVoiceSubsRef.current.keys()).forEach((uid) => {
      disposeRemoteVoiceSub(uid, false);
    });
    midMapRef.current.clear();
    pendingVoiceKeysRef.current.clear();

    if (sfuPcRef.current) {
      sfuPcRef.current.ontrack = null;
      sfuPcRef.current.onconnectionstatechange = null;
      sfuPcRef.current.close();
      sfuPcRef.current = null;
    }
    sfuSessionIdRef.current = null;
    voiceSenderRef.current = null;
    voiceAudioTrackNameRef.current = '';
    sfuQueueRef.current = Promise.resolve();
    setConnectionState('idle');
    setUsingTurnRelay(false);
    setAvailableStreams([]);

    if (micMeterTimerRef.current) {
      window.clearInterval(micMeterTimerRef.current);
      micMeterTimerRef.current = null;
    }
    if (pttReleaseTimerRef.current) {
      window.clearTimeout(pttReleaseTimerRef.current);
      pttReleaseTimerRef.current = null;
    }
    try {
      micSourceRef.current?.disconnect();
      highpassRef.current?.disconnect();
      inputGainRef.current?.disconnect();
      limiterRef.current?.disconnect();
      gateGainRef.current?.disconnect();
      micAnalyserRef.current?.disconnect();
    } catch {
      // Ignore disconnect errors
    }
    micSourceRef.current = null;
    highpassRef.current = null;
    inputGainRef.current = null;
    limiterRef.current = null;
    gateGainRef.current = null;
    micAnalyserRef.current = null;
    outgoingStreamRef.current?.getTracks().forEach((t) => t.stop());
    outgoingStreamRef.current = null;
    rawStreamRef.current?.getTracks().forEach((t) => t.stop());
    rawStreamRef.current = null;
    micConstraintSigRef.current = '';
    if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
      void audioCtxRef.current.close().catch(() => undefined);
      audioCtxRef.current = null;
    }
    pttActiveRef.current = false;
    setPttActive(false);
    setLiveMicLevel(0);
    prevPeerUidsRef.current.clear();
    peerSnapshotReadyRef.current = false;
  }, [
    closeRoomWebSocket,
    disposeRemoteVoiceSub,
    stopScreenShareInternal,
    stopWatchingStreamInternal,
  ]);

  const leaveVoice = useCallback(async () => {
    const groupId = activeGroupRef.current;
    const me = profileRef.current;
    if (groupId && !deafenedRef.current) {
      playVoiceTone(
        'leave',
        settingsRef.current.outputVolume,
        settingsRef.current.outputDeviceId,
      );
    }
    activeGroupRef.current = null;
    joinedAtMsRef.current = null;
    setJoining(false);
    setJoiningGroupId(null);
    setJoiningGroupName('');
    setJoiningStage(null);
    setActiveGroupId(null);
    setActiveGroupName('');
    setPeers([]);
    setSpeakingMap({});
    setElapsedSeconds(0);
    setMuted(false);
    setDeafened(false);
    cleanupMediaAndConnections();

    if (groupId && me) {
      try {
        await deleteDoc(doc(db, 'groups', groupId, 'voicePeers', me.uid));
      } catch (error) {
        console.warn('Could not clear voice presence on leave', error);
      } finally {
        saveActiveVoiceGroup(me.uid, null);
      }
    }
  }, [cleanupMediaAndConnections]);

  const joinVoice = useCallback(
    async (groupId: string, groupName: string) => {
      const me = profileRef.current;
      if (!me) return;
      if (activeGroupRef.current === groupId) return;

      const currentSettings = settingsRef.current;
      setVoiceError(null);
      setJoining(true);
      setJoiningGroupId(groupId);
      setJoiningGroupName(groupName);
      setJoiningStage('Opening microphone…');

      if (activeGroupRef.current) {
        await leaveVoice();
        setJoining(true);
        setJoiningGroupId(groupId);
        setJoiningGroupName(groupName);
        setJoiningStage('Opening microphone…');
      }

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setJoining(false);
        setJoiningGroupId(null);
        setJoiningGroupName('');
        setJoiningStage(null);
        setVoiceError('Microphone audio is not supported in this browser.');
        return;
      }

      // Kick off Cloudflare TURN + SFU session setup in parallel with microphone acquisition
      const sfuBootstrapPromise = Promise.all([fetchTurnIceServers(), createSfuSession()]);

      let rawStream: MediaStream;
      try {
        rawStream = await navigator.mediaDevices.getUserMedia({
          audio: getMicConstraints(currentSettings),
          video: false,
        });
      } catch (error) {
        void sfuBootstrapPromise.catch(() => undefined);
        setJoining(false);
        setJoiningGroupId(null);
        setJoiningGroupName('');
        setJoiningStage(null);
        const name = error instanceof Error ? error.name : '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setVoiceError('Microphone permission was denied. Allow mic access to join voice.');
        } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
          setVoiceError('Selected microphone is unavailable. Check your Voice settings.');
        } else {
          setVoiceError('Could not access your microphone. Please check audio settings.');
        }
        return;
      }

      setJoiningStage('Connecting to voice server…');

      // Build processed outgoing audio graph:
      // raw -> highpass(100Hz) -> inputGain -> [analyser (dBFS RMS)]
      //                                     -> limiter (soft safety compressor) -> gateGain -> destination
      const AudioCtx = getAudioContextCtor();
      if (AudioCtx) {
        const ctx = new AudioCtx();
        if (ctx.state === 'suspended') {
          void ctx.resume().catch(() => undefined);
        }
        const source = ctx.createMediaStreamSource(rawStream);
        const highpass = createVoiceHighpassFilter(ctx);
        const inputGain = ctx.createGain();
        inputGain.gain.value = currentSettings.inputVolume / 100;
        const analyser = ctx.createAnalyser();
        analyser.fftSize = VOICE_METER_FFT_SIZE;
        const limiter = createVoiceLimiter(ctx);
        const gateGain = ctx.createGain();
        gateGain.gain.value = 0;
        const destination = ctx.createMediaStreamDestination();

        source.connect(highpass);
        highpass.connect(inputGain);
        inputGain.connect(analyser);
        inputGain.connect(limiter);
        limiter.connect(gateGain);
        gateGain.connect(destination);

        audioCtxRef.current = ctx;
        micSourceRef.current = source;
        highpassRef.current = highpass;
        inputGainRef.current = inputGain;
        limiterRef.current = limiter;
        micAnalyserRef.current = analyser;
        gateGainRef.current = gateGain;
        rawStreamRef.current = rawStream;
        outgoingStreamRef.current = destination.stream;
        micConstraintSigRef.current = JSON.stringify([
          currentSettings.inputDeviceId,
          currentSettings.echoCancellation,
          currentSettings.noiseSuppression,
          currentSettings.autoGainControl,
        ]);

        const floatBuf = new Float32Array(analyser.fftSize);
        let vadGateOpen = false;
        let vadConsecutiveAbove = 0;
        let lastUiMeterAt = 0;

        micMeterTimerRef.current = window.setInterval(() => {
          const level = computeVoiceMeterLevel(analyser, floatBuf);
          const now = Date.now();
          if (now - lastUiMeterAt >= 55) {
            lastUiMeterAt = now;
            setLiveMicLevel(level);
          }

          const s = settingsRef.current;
          const isMutedOrDeafened = mutedRef.current || deafenedRef.current;
          let shouldTransmit = false;

          if (!isMutedOrDeafened) {
            if (s.inputMode === 'ptt') {
              vadGateOpen = false;
              vadConsecutiveAbove = 0;
              shouldTransmit = pttActiveRef.current;
            } else {
              const openThreshold = s.vadThreshold;
              const closeThreshold = Math.max(0, openThreshold - VAD_HYSTERESIS_DB_PERCENT);

              if (vadGateOpen) {
                if (level >= closeThreshold) {
                  vadLastOpenAtRef.current = now;
                  shouldTransmit = true;
                } else if (now - vadLastOpenAtRef.current < VAD_HOLD_MS) {
                  shouldTransmit = true;
                } else {
                  vadGateOpen = false;
                  vadConsecutiveAbove = 0;
                  shouldTransmit = false;
                }
              } else if (level >= openThreshold) {
                vadConsecutiveAbove += 1;
                // Open immediately on strong speech onset (+10 above threshold) or after 2 consecutive ticks
                if (level >= openThreshold + 10 || vadConsecutiveAbove >= VAD_ATTACK_FRAMES) {
                  vadGateOpen = true;
                  vadLastOpenAtRef.current = now;
                  shouldTransmit = true;
                }
              } else {
                vadConsecutiveAbove = 0;
              }
            }
          } else {
            vadGateOpen = false;
            vadConsecutiveAbove = 0;
          }

          // Fast 8ms attack so first syllables never clip; smooth 35ms release to avoid harsh clicks
          gateGain.gain.setTargetAtTime(
            shouldTransmit ? 1 : 0,
            ctx.currentTime,
            shouldTransmit ? 0.008 : 0.035,
          );
          setSpeakingForUid(me.uid, shouldTransmit && (s.inputMode === 'ptt' || vadGateOpen));
        }, 30);
      } else {
        rawStreamRef.current = rawStream;
        outgoingStreamRef.current = rawStream;
      }

      activeGroupRef.current = groupId;
      setMuted(false);
      setDeafened(false);
      setElapsedSeconds(0);

      try {
        // 1. Await Cloudflare TURN + STUN credentials and SFU session (already started in parallel)
        const [iceServers, { sessionId }] = await sfuBootstrapPromise;

        if (activeGroupRef.current !== groupId) {
          cleanupMediaAndConnections();
          setJoining(false);
          setJoiningGroupId(null);
          setJoiningGroupName('');
          setJoiningStage(null);
          return;
        }

        const pc = new RTCPeerConnection({
          iceServers,
          bundlePolicy: 'max-bundle',
        });
        sfuPcRef.current = pc;
        sfuSessionIdRef.current = sessionId;
        setConnectionState(pc.connectionState);

        pc.onconnectionstatechange = () => {
          setConnectionState(pc.connectionState);
          if (pc.connectionState === 'connected') {
            void applyVoiceAudioBitrate(voiceSenderRef.current, settingsRef.current.opusBitrateKbps);
            // Detect whether Cloudflare TURN relay was selected on this network
            void pc
              .getStats()
              .then((stats) => {
                let relay = false;
                stats.forEach((report) => {
                  const rec = report as unknown as Record<string, unknown>;
                  if (rec.type === 'candidate-pair' && rec.state === 'succeeded' && rec.nominated) {
                    const localCand = stats.get(String(rec.localCandidateId || '')) as unknown as
                      | Record<string, unknown>
                      | undefined;
                    if (localCand?.candidateType === 'relay') {
                      relay = true;
                    }
                  }
                });
                setUsingTurnRelay(relay);
              })
              .catch(() => undefined);
          }
        };

        pc.ontrack = (event) => {
          const mid = event.transceiver?.mid;
          if (!mid) return;
          const binding = midMapRef.current.get(mid);
          if (!binding) return;

          if (binding.kind === 'voice') {
            const mediaStream = new MediaStream([event.track]);
            const audioEl = document.createElement('audio');
            audioEl.autoplay = true;
            audioEl.muted = deafenedRef.current;
            audioEl.volume = Math.max(0, Math.min(1, settingsRef.current.outputVolume / 100));
            audioEl.srcObject = mediaStream;
            void applyOutputDevice(audioEl, settingsRef.current.outputDeviceId);
            audioHostRef.current?.appendChild(audioEl);
            void audioEl.play().catch(() => undefined);

            const analyserCleanup = attachRemoteSpeakingAnalyser(
              mediaStream,
              audioCtxRef,
              (speaking) => {
                setSpeakingForUid(binding.uid, speaking && !deafenedRef.current);
              },
            );

            remoteVoiceSubsRef.current.set(binding.uid, {
              uid: binding.uid,
              key: binding.key,
              mid,
              audioEl,
              analyserCleanup,
            });
          } else if (binding.kind === 'screen-video' || binding.kind === 'screen-audio') {
            if (watchingUidRef.current !== binding.uid) return;
            const currentStream = watchedMediaStreamRef.current || new MediaStream();
            currentStream.addTrack(event.track);
            watchedMediaStreamRef.current = currentStream;
            // Clone reference so React <video> effect re-attaches when both video + audio arrive
            setWatchedStream(new MediaStream(currentStream.getTracks()));
          }
        };

        // 2. Publish processed microphone audio track to Cloudflare Realtime SFU
        const outgoingTrack = outgoingStreamRef.current?.getAudioTracks()[0];
        if (!outgoingTrack) {
          throw new Error('No microphone audio track available.');
        }

        const audioTrackName = `voice-${me.uid}-${Date.now().toString(36)}`;
        voiceAudioTrackNameRef.current = audioTrackName;

        const voiceTransceiver = pc.addTransceiver(outgoingTrack, { direction: 'sendonly' });
        voiceSenderRef.current = voiceTransceiver.sender;

        setJoiningStage('Negotiating audio…');
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        await waitForIceGathering(pc, 550);

        if (!voiceTransceiver.mid || !pc.localDescription) {
          throw new Error('Could not prepare WebRTC offer for Cloudflare SFU.');
        }

        const publishRes = await sfuTracksNew(sessionId, {
          sessionDescription: {
            type: pc.localDescription.type,
            sdp: pc.localDescription.sdp,
          },
          tracks: [
            {
              location: 'local',
              mid: voiceTransceiver.mid,
              trackName: audioTrackName,
            },
          ],
        });

        if (!publishRes.sessionDescription) {
          throw new Error(publishRes.errorDescription || 'Cloudflare SFU did not return an SDP answer.');
        }

        await pc.setRemoteDescription(publishRes.sessionDescription);
        void applyVoiceAudioBitrate(voiceTransceiver.sender, currentSettings.opusBitrateKbps);

        setJoiningStage('Entering room…');
        // 3 & 4. Register Firestore presence and connect RoomCoordinator WebSocket in parallel
        const peerRef = doc(db, 'groups', groupId, 'voicePeers', me.uid);
        const firestorePresenceTask = deleteDoc(peerRef)
          .catch(() => undefined)
          .then(() =>
            setDoc(peerRef, {
              uid: me.uid,
              groupId,
              displayName: me.displayName.slice(0, SCHEMA_LIMITS.DISPLAY_NAME_MAX),
              photoURL: (me.photoURL || '').slice(0, SCHEMA_LIMITS.PHOTO_URL_MAX),
              muted: false,
              deafened: false,
              speaking: false,
              joinedAt: serverTimestamp(),
              heartbeatAt: serverTimestamp(),
            }),
          );

        await Promise.all([firestorePresenceTask, connectRoomWebSocket(groupId)]);
        saveActiveVoiceGroup(me.uid, groupId);

        joinedAtMsRef.current = Date.now();
        setActiveGroupId(groupId);
        setActiveGroupName(groupName);
      } catch (error) {
        console.error('Failed to join Cloudflare Realtime SFU voice room', error);
        cleanupMediaAndConnections();
        activeGroupRef.current = null;
        joinedAtMsRef.current = null;
        setActiveGroupId(null);
        setActiveGroupName('');
        setJoining(false);
        setJoiningGroupId(null);
        setJoiningGroupName('');
        setJoiningStage(null);
        setVoiceError(
          error instanceof Error && error.message
            ? error.message
            : 'Could not connect to Cloudflare Realtime voice. Please try again.',
        );
        return;
      }

      setJoining(false);
      setJoiningGroupId(null);
      setJoiningGroupName('');
      setJoiningStage(null);
      if (!deafenedRef.current) {
        playVoiceTone(
          'join',
          settingsRef.current.outputVolume,
          settingsRef.current.outputDeviceId,
        );
      }
    },
    [cleanupMediaAndConnections, connectRoomWebSocket, leaveVoice, setSpeakingForUid],
  );

  // Publish a 720p or 1080p game screen share over Cloudflare Realtime SFU (NVENC / AMD AMF optimized)
  const startScreenShare = useCallback(
    async (options: ScreenShareOptions) => {
      const me = profileRef.current;
      const pc = sfuPcRef.current;
      const sessionId = sfuSessionIdRef.current;
      if (!me || !pc || !sessionId || !activeGroupRef.current) {
        setVoiceError('Join voice first to share your screen.');
        return;
      }

      if (localScreenStreamRef.current) {
        await stopScreenShare();
      }

      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
        setVoiceError('Screen sharing is not supported on this device.');
        return;
      }

      const preset = STREAM_QUALITY_PRESETS[options.preset];
      setVoiceError(null);
      setStartingScreenShare(true);

      let displayStream: MediaStream;
      try {
        const constraints: DisplayMediaStreamOptions & {
          systemAudio?: 'include' | 'exclude';
          selfBrowserSurface?: 'include' | 'exclude';
          surfaceSwitching?: 'include' | 'exclude';
        } = {
          video: {
            width: { ideal: preset.width, max: preset.width },
            height: { ideal: preset.height, max: preset.height },
            frameRate: { ideal: preset.fps, max: preset.fps },
          },
          audio: options.includeAudio
            ? {
                echoCancellation: false,
                noiseSuppression: false,
                autoGainControl: false,
                channelCount: 2,
                sampleRate: 48000,
              }
            : false,
          systemAudio: options.includeAudio ? 'include' : 'exclude',
          selfBrowserSurface: 'exclude',
          surfaceSwitching: 'include',
        };
        displayStream = await navigator.mediaDevices.getDisplayMedia(constraints);
      } catch (error) {
        setStartingScreenShare(false);
        const name = error instanceof Error ? error.name : '';
        if (name !== 'NotAllowedError' && name !== 'AbortError') {
          setVoiceError('Could not start screen capture.');
        }
        return;
      }

      const videoTrack = displayStream.getVideoTracks()[0];
      if (!videoTrack) {
        displayStream.getTracks().forEach((t) => t.stop());
        setStartingScreenShare(false);
        setVoiceError('No video track was returned by screen capture.');
        return;
      }

      const gameAudioTrack = options.includeAudio ? displayStream.getAudioTracks()[0] : undefined;
      if ('contentHint' in videoTrack) {
        try {
          videoTrack.contentHint = preset.contentHint;
        } catch {
          // Ignore
        }
      }

      videoTrack.onended = () => {
        stopScreenShareInternal(true);
      };

      const suffix = Date.now().toString(36);
      const videoTrackName = `screen-v-${me.uid}-${suffix}`;
      const audioTrackName = gameAudioTrack ? `screen-a-${me.uid}-${suffix}` : undefined;

      try {
        await enqueueSfuOp(async () => {
          const livePc = sfuPcRef.current;
          const liveSessionId = sfuSessionIdRef.current;
          if (!livePc || !liveSessionId || livePc.signalingState === 'closed') {
            throw new Error('Voice session disconnected.');
          }

          const videoTransceiver = livePc.addTransceiver(videoTrack, { direction: 'sendonly' });
          applyCodecPreferences(videoTransceiver, options.codec);
          localVideoSenderRef.current = videoTransceiver.sender;

          let audioTransceiver: RTCRtpTransceiver | null = null;
          if (gameAudioTrack) {
            audioTransceiver = livePc.addTransceiver(gameAudioTrack, { direction: 'sendonly' });
          }

          const rawOffer = await livePc.createOffer();
          const tunedSdp = tuneSdpForGameStreaming(
            rawOffer.sdp || '',
            preset,
            Boolean(gameAudioTrack),
          );
          await livePc.setLocalDescription({ type: 'offer', sdp: tunedSdp });
          await waitForIceGathering(livePc, 900);

          const publishedMids: string[] = [];
          const tracks: SfuTrackSpec[] = [];

          if (!videoTransceiver.mid) {
            throw new Error('Could not assign video transceiver mid.');
          }
          publishedMids.push(videoTransceiver.mid);
          tracks.push({
            location: 'local',
            mid: videoTransceiver.mid,
            trackName: videoTrackName,
          });

          if (audioTransceiver?.mid && audioTrackName) {
            publishedMids.push(audioTransceiver.mid);
            tracks.push({
              location: 'local',
              mid: audioTransceiver.mid,
              trackName: audioTrackName,
            });
          }

          const res = await sfuTracksNew(liveSessionId, {
            sessionDescription: {
              type: livePc.localDescription!.type,
              sdp: livePc.localDescription!.sdp,
            },
            tracks,
          });

          if (!res.sessionDescription) {
            throw new Error(res.errorDescription || 'Cloudflare SFU rejected screen share tracks.');
          }

          await livePc.setRemoteDescription(res.sessionDescription);
          await configureGameVideoSender(videoTransceiver.sender, preset);

          localScreenMidsRef.current = publishedMids;
        });

        const settingsActual = videoTrack.getSettings();
        const initialMeta: ScreenShareMeta = {
          videoTrackName,
          audioTrackName,
          width: settingsActual.width || preset.width,
          height: settingsActual.height || preset.height,
          fps: Math.round(settingsActual.frameRate || preset.fps),
          codec: options.codec.toUpperCase(),
          hwAccelerated: options.codec === 'h264',
        };

        localScreenStreamRef.current = displayStream;
        localScreenMetaRef.current = initialMeta;
        setLocalScreenStream(displayStream);
        setLocalStreamMeta(initialMeta);
        setScreenSharing(true);
        setStartingScreenShare(false);
        sendRoomSync();

        // Poll real WebRTC outbound encoder stats every 2s to report NVENC/AMF HW status, fps, and Mbps
        screenStatsPrevSampleRef.current = null;
        screenStatsTimerRef.current = window.setInterval(() => {
          const sender = localVideoSenderRef.current;
          if (!sender) return;
          void inspectOutboundVideoStats(sender, screenStatsPrevSampleRef.current).then(
            ({ stats, nextSample }) => {
              screenStatsPrevSampleRef.current = nextSample;
              if (!stats) return;
              setLocalStreamStats(stats);
              const prevMeta = localScreenMetaRef.current;
              if (
                prevMeta &&
                (prevMeta.hwAccelerated !== stats.hwAccelerated ||
                  prevMeta.codec !== stats.codec ||
                  (stats.height > 0 && Math.abs(prevMeta.height - stats.height) > 40))
              ) {
                const updated: ScreenShareMeta = {
                  ...prevMeta,
                  width: stats.width || prevMeta.width,
                  height: stats.height || prevMeta.height,
                  fps: stats.fps || prevMeta.fps,
                  codec: stats.codec || prevMeta.codec,
                  hwAccelerated: stats.hwAccelerated,
                };
                localScreenMetaRef.current = updated;
                setLocalStreamMeta(updated);
                sendRoomSync();
              }
            },
          );
        }, 2000);
      } catch (error) {
        displayStream.getTracks().forEach((t) => {
          t.onended = null;
          t.stop();
        });
        setStartingScreenShare(false);
        setVoiceError(
          error instanceof Error ? error.message : 'Failed to publish screen share to SFU.',
        );
      }
    },
    [enqueueSfuOp, sendRoomSync, stopScreenShare, stopScreenShareInternal],
  );

  // Subscribe to a friend's active 720p/1080p stream on demand (saves SFU egress for non-viewers)
  const watchStream = useCallback(
    async (streamerUid: string) => {
      const target = roomPeersRef.current.find(
        (p) => p.uid === streamerUid && p.sessionId && p.screenShare?.videoTrackName,
      );
      if (!target || !target.screenShare) return;

      if (watchingUidRef.current === streamerUid) return;
      stopWatchingStreamInternal(true);

      watchingUidRef.current = streamerUid;
      setWatchingUid(streamerUid);
      watchedMediaStreamRef.current = new MediaStream();
      sendRoomSync();

      const videoTrackName = target.screenShare.videoTrackName;
      const audioTrackName = target.screenShare.audioTrackName;

      await enqueueSfuOp(async () => {
        const liveSessionId = sfuSessionIdRef.current;
        const livePc = sfuPcRef.current;
        if (
          !liveSessionId ||
          !livePc ||
          livePc.signalingState === 'closed' ||
          watchingUidRef.current !== streamerUid
        ) {
          return;
        }

        try {
          const tracks: SfuTrackSpec[] = [
            {
              location: 'remote',
              sessionId: target.sessionId,
              trackName: videoTrackName,
            },
          ];
          if (audioTrackName) {
            tracks.push({
              location: 'remote',
              sessionId: target.sessionId,
              trackName: audioTrackName,
            });
          }

          const res = await sfuTracksNew(liveSessionId, { tracks });
          const returned = res.tracks || [];
          const newMids: string[] = [];

          returned.forEach((tr, idx) => {
            if (!tr.mid || tr.errorCode) return;
            newMids.push(tr.mid);
            midMapRef.current.set(tr.mid, {
              kind: idx === 0 ? 'screen-video' : 'screen-audio',
              uid: streamerUid,
              key: `${target.sessionId}:${tracks[idx].trackName}`,
            });
          });
          watchedMidsRef.current = newMids;

          if (res.requiresImmediateRenegotiation && res.sessionDescription) {
            await livePc.setRemoteDescription(res.sessionDescription);
            const answer = await livePc.createAnswer();
            await livePc.setLocalDescription(answer);
            await waitForIceGathering(livePc, 900);
            if (livePc.localDescription) {
              await sfuRenegotiate(liveSessionId, {
                type: livePc.localDescription.type,
                sdp: livePc.localDescription.sdp,
              });
            }
          }
        } catch (error) {
          console.warn('Could not subscribe to remote stream', error);
          stopWatchingStreamInternal(false);
          setVoiceError('Could not connect to that stream. Try watching again.');
        }
      });
    },
    [enqueueSfuOp, stopWatchingStreamInternal],
  );

  const toggleMute = useCallback(async () => {
    const groupId = activeGroupRef.current;
    const me = profileRef.current;
    if (!groupId || !me) return;

    const nextMuted = !mutedRef.current;
    let nextDeafened = deafenedRef.current;
    if (!nextMuted && nextDeafened) {
      nextDeafened = false;
      setDeafened(false);
      deafenedRef.current = false;
    }

    setMuted(nextMuted);
    mutedRef.current = nextMuted;
    if (nextMuted) {
      setSpeakingForUid(me.uid, false);
    }
    sendRoomSync();

    try {
      await updateDoc(doc(db, 'groups', groupId, 'voicePeers', me.uid), {
        muted: nextMuted,
        deafened: nextDeafened,
        heartbeatAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `groups/${groupId}/voicePeers/${me.uid}`);
    }
  }, [sendRoomSync, setSpeakingForUid]);

  const toggleDeafen = useCallback(async () => {
    const groupId = activeGroupRef.current;
    const me = profileRef.current;
    if (!groupId || !me) return;

    const nextDeafened = !deafenedRef.current;
    let nextMuted = mutedRef.current;
    if (nextDeafened) {
      preDeafenMutedRef.current = mutedRef.current;
      nextMuted = true;
    } else {
      nextMuted = preDeafenMutedRef.current;
    }

    setDeafened(nextDeafened);
    deafenedRef.current = nextDeafened;
    setMuted(nextMuted);
    mutedRef.current = nextMuted;
    if (nextDeafened || nextMuted) {
      setSpeakingForUid(me.uid, false);
    }
    sendRoomSync();

    try {
      await updateDoc(doc(db, 'groups', groupId, 'voicePeers', me.uid), {
        muted: nextMuted,
        deafened: nextDeafened,
        heartbeatAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `groups/${groupId}/voicePeers/${me.uid}`);
    }
  }, [sendRoomSync, setSpeakingForUid]);

  // Live timer while connected to a voice room
  useEffect(() => {
    if (!activeGroupId) return;
    const timer = window.setInterval(() => {
      if (joinedAtMsRef.current) {
        setElapsedSeconds(Math.floor((Date.now() - joinedAtMsRef.current) / 1000));
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [activeGroupId]);

  // Periodic Firestore heartbeat & cleanup on page close
  useEffect(() => {
    if (!activeGroupId || !profile?.uid) return;
    const uid = profile.uid;
    const groupId = activeGroupId;

    const heartbeat = window.setInterval(() => {
      void updateDoc(doc(db, 'groups', groupId, 'voicePeers', uid), {
        heartbeatAt: serverTimestamp(),
      }).catch(() => undefined);
    }, VOICE_HEARTBEAT_INTERVAL_MS);

    const handleBeforeUnload = () => {
      void deleteDoc(doc(db, 'groups', groupId, 'voicePeers', uid)).catch(() => undefined);
    };
    window.addEventListener('pagehide', handleBeforeUnload);
    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      window.clearInterval(heartbeat);
      window.removeEventListener('pagehide', handleBeforeUnload);
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [activeGroupId, profile?.uid]);

  // Subscribe to Firestore voicePeers for room roster & join/leave tones
  useEffect(() => {
    if (!activeGroupId || !profile?.uid) return;
    const groupId = activeGroupId;
    const myUid = profile.uid;
    let latestRawPeers: VoicePeerRecord[] = [];
    let lastRenderedSig = '';

    const reconcilePeers = (fromSnapshot: boolean) => {
      const now = Date.now();
      const activePeers: VoicePeerRecord[] = [];
      latestRawPeers.forEach((data) => {
        const hbMs = data.heartbeatAt?.toMillis?.() ?? now;
        if (data.uid === myUid || now - hbMs <= VOICE_PEER_STALE_MS) {
          activePeers.push(data);
        }
      });

      const nextSig = activePeers
        .map((p) => `${p.uid}:${p.muted}:${p.deafened}:${p.displayName}:${p.photoURL}`)
        .join('|');
      if (fromSnapshot || nextSig !== lastRenderedSig) {
        lastRenderedSig = nextSig;
        setPeers(activePeers);
      }

      const activeUids = new Set(activePeers.map((p) => p.uid));

      if (!peerSnapshotReadyRef.current) {
        if (!fromSnapshot) return;
        peerSnapshotReadyRef.current = true;
        prevPeerUidsRef.current = activeUids;
      } else {
        let peerJoined = false;
        let peerLeft = false;
        activeUids.forEach((uid) => {
          if (uid !== myUid && !prevPeerUidsRef.current.has(uid)) {
            peerJoined = true;
          }
        });
        prevPeerUidsRef.current.forEach((uid) => {
          if (uid !== myUid && !activeUids.has(uid)) {
            peerLeft = true;
          }
        });
        prevPeerUidsRef.current = activeUids;

        if (!deafenedRef.current) {
          if (peerJoined) {
            playVoiceTone(
              'join',
              settingsRef.current.outputVolume,
              settingsRef.current.outputDeviceId,
            );
          } else if (peerLeft) {
            playVoiceTone(
              'leave',
              settingsRef.current.outputVolume,
              settingsRef.current.outputDeviceId,
            );
          }
        }
      }
    };

    const peersQuery = query(collection(db, 'groups', groupId, 'voicePeers'), limit(20));
    const unsubscribe = onSnapshot(
      peersQuery,
      (snapshot) => {
        latestRawPeers = snapshot.docs.map((d) => d.data() as VoicePeerRecord);
        reconcilePeers(true);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, `groups/${groupId}/voicePeers`);
      },
    );

    const staleTimer = window.setInterval(() => {
      if (latestRawPeers.length > 0) {
        reconcilePeers(false);
      }
    }, 15_000);

    return () => {
      window.clearInterval(staleTimer);
      unsubscribe();
    };
  }, [activeGroupId, profile?.uid]);

  // Clean up on unmount
  useEffect(() => {
    return () => {
      cleanupMediaAndConnections();
    };
  }, [cleanupMediaAndConnections]);

  return {
    activeGroupId,
    activeGroupName,
    peers,
    speakingMap,
    muted,
    deafened,
    joining,
    joiningGroupId,
    joiningGroupName,
    joiningStage,
    elapsedSeconds,
    liveMicLevel,
    pttActive,
    voiceError,
    connectionState,
    usingTurnRelay,
    screenSharing,
    startingScreenShare,
    localScreenStream,
    localStreamStats,
    localStreamMeta,
    startScreenShare,
    stopScreenShare,
    availableStreams,
    watchingUid,
    watchedStream,
    streamVolume,
    streamMuted,
    setStreamVolume,
    setStreamMuted,
    watchStream,
    stopWatchingStream,
    joinVoice,
    leaveVoice,
    toggleMute,
    toggleDeafen,
    clearVoiceError: () => setVoiceError(null),
  };
}
