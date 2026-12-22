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
  where,
} from 'firebase/firestore';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createSafeId,
  SCHEMA_LIMITS,
  VOICE_HEARTBEAT_INTERVAL_MS,
  VOICE_PEER_STALE_MS,
} from '../lib/constants';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { isTauriDesktop, listenNativePttState, setNativePttBinding } from '../lib/tauri';
import { playVoiceTone } from '../lib/voiceTones';
import type { UserProfile, VoicePeerRecord, VoiceSignalRecord } from '../types/hearth';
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

const ICE_SERVERS: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

interface PeerConnectionEntry {
  pc: RTCPeerConnection;
  audioEl: HTMLAudioElement;
  pendingIce: RTCIceCandidateInit[];
  makingOffer: boolean;
  remoteAnalyserCleanup?: () => void;
}

export interface UseVoiceRoomResult {
  activeGroupId: string | null;
  activeGroupName: string;
  peers: VoicePeerRecord[];
  speakingMap: Record<string, boolean>;
  muted: boolean;
  deafened: boolean;
  joining: boolean;
  elapsedSeconds: number;
  liveMicLevel: number;
  pttActive: boolean;
  voiceError: string | null;
  peerStates: Record<string, RTCPeerConnectionState>;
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

async function applySenderBitrate(pc: RTCPeerConnection, bitrateKbps: number): Promise<void> {
  const senders = pc.getSenders();
  for (const sender of senders) {
    if (sender.track?.kind !== 'audio') continue;
    try {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      params.encodings[0].maxBitrate = bitrateKbps * 1000;
      await sender.setParameters(params);
    } catch {
      // Browser may ignore bitrate tuning until negotiation settles
    }
  }
}

async function applyOutputDevice(el: HTMLAudioElement, deviceId: string): Promise<void> {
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

export function useVoiceRoom(
  profile: UserProfile | null,
  settings: VoiceSettings,
): UseVoiceRoomResult {
  const [activeGroupId, setActiveGroupId] = useState<string | null>(null);
  const [activeGroupName, setActiveGroupName] = useState('');
  const [peers, setPeers] = useState<VoicePeerRecord[]>([]);
  const [speakingMap, setSpeakingMap] = useState<Record<string, boolean>>({});
  const [peerStates, setPeerStates] = useState<Record<string, RTCPeerConnectionState>>({});
  const [muted, setMuted] = useState(false);
  const [deafened, setDeafened] = useState(false);
  const [joining, setJoining] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [liveMicLevel, setLiveMicLevel] = useState(0);
  const [pttActive, setPttActive] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);

  const activeGroupRef = useRef<string | null>(null);
  const rawStreamRef = useRef<MediaStream | null>(null);
  const outgoingStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const micSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const inputGainRef = useRef<GainNode | null>(null);
  const gateGainRef = useRef<GainNode | null>(null);
  const micAnalyserRef = useRef<AnalyserNode | null>(null);
  const micMeterTimerRef = useRef<number | null>(null);
  const micConstraintSigRef = useRef<string>('');
  const peerConnectionsRef = useRef<Record<string, PeerConnectionEntry>>({});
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
  const handledSignalsRef = useRef<Set<string>>(new Set());
  const prevPeerUidsRef = useRef<Set<string>>(new Set());
  const peerSnapshotReadyRef = useRef(false);

  useEffect(() => {
    profileRef.current = profile;
  }, [profile]);

  // Clean up any orphaned voice presence left behind by a previous crash, force-close, or update
  useEffect(() => {
    const uid = profile?.uid;
    if (!uid) return;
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

  // Apply output mute & volume live to every remote audio element
  useEffect(() => {
    deafenedRef.current = deafened;
    const vol = Math.max(0, Math.min(1, settings.outputVolume / 100));
    Object.values(peerConnectionsRef.current).forEach((entry) => {
      entry.audioEl.muted = deafened;
      entry.audioEl.volume = vol;
    });
  }, [deafened, settings.outputVolume]);

  // Apply output device live when supported
  useEffect(() => {
    Object.values(peerConnectionsRef.current).forEach((entry) => {
      void applyOutputDevice(entry.audioEl, settings.outputDeviceId);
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

  // Apply Opus target bitrate live across active peer senders
  useEffect(() => {
    Object.values(peerConnectionsRef.current).forEach((entry) => {
      void applySenderBitrate(entry.pc, settings.opusBitrateKbps);
    });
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
        nextSource.connect(inputGainRef.current);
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
  // Inside the Tauri desktop wrapper, global OS-level events come from Rust (`ptt-state`)
  // so PTT works unfocused, minimized, and inside full-screen games.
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

      // Prevent focused webview browser navigation (e.g. Mouse 4/5 back/forward) or Space button clicks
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

  // Mount hidden container for remote WebRTC audio elements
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

  const closePeerConnection = useCallback((remoteUid: string) => {
    const entry = peerConnectionsRef.current[remoteUid];
    if (!entry) return;
    entry.remoteAnalyserCleanup?.();
    entry.pc.onicecandidate = null;
    entry.pc.ontrack = null;
    entry.pc.onconnectionstatechange = null;
    entry.pc.close();
    entry.audioEl.srcObject = null;
    entry.audioEl.remove();
    delete peerConnectionsRef.current[remoteUid];
    setPeerStates((prev) => {
      const next = { ...prev };
      delete next[remoteUid];
      return next;
    });
    setSpeakingMap((prev) => {
      const next = { ...prev };
      delete next[remoteUid];
      return next;
    });
  }, []);

  const sendSignal = useCallback(
    async (
      groupId: string,
      toUid: string,
      signalType: 'offer' | 'answer' | 'ice',
      fields: {
        sdpType?: string;
        sdp?: string;
        candidate?: string;
        sdpMid?: string;
        sdpMLineIndex?: number;
      },
    ) => {
      const me = profileRef.current;
      if (!me) return;
      const signalId = createSafeId('sig');
      try {
        await setDoc(doc(db, 'groups', groupId, 'voiceSignals', signalId), {
          id: signalId,
          groupId,
          fromUid: me.uid,
          toUid,
          signalType,
          sdpType: (fields.sdpType || '').slice(0, 16),
          sdp: (fields.sdp || '').slice(0, SCHEMA_LIMITS.SDP_MAX),
          candidate: (fields.candidate || '').slice(0, SCHEMA_LIMITS.CANDIDATE_MAX),
          sdpMid: (fields.sdpMid || '').slice(0, 32),
          sdpMLineIndex:
            typeof fields.sdpMLineIndex === 'number' &&
            fields.sdpMLineIndex >= -1 &&
            fields.sdpMLineIndex <= 16
              ? fields.sdpMLineIndex
              : -1,
          createdAt: serverTimestamp(),
        });
      } catch (error) {
        console.warn('Voice signal failed', error);
      }
    },
    [],
  );

  const ensurePeerConnection = useCallback(
    (groupId: string, remoteUid: string): PeerConnectionEntry => {
      const existing = peerConnectionsRef.current[remoteUid];
      if (existing) return existing;

      const pc = new RTCPeerConnection(ICE_SERVERS);
      const audioEl = document.createElement('audio');
      audioEl.autoplay = true;
      audioEl.muted = deafenedRef.current;
      audioEl.volume = Math.max(0, Math.min(1, settingsRef.current.outputVolume / 100));
      void applyOutputDevice(audioEl, settingsRef.current.outputDeviceId);
      audioHostRef.current?.appendChild(audioEl);

      const entry: PeerConnectionEntry = {
        pc,
        audioEl,
        pendingIce: [],
        makingOffer: false,
      };
      peerConnectionsRef.current[remoteUid] = entry;

      const outgoingStream = outgoingStreamRef.current;
      if (outgoingStream) {
        outgoingStream.getTracks().forEach((track) => pc.addTrack(track, outgoingStream));
      }

      pc.onicecandidate = (event) => {
        if (!event.candidate || activeGroupRef.current !== groupId) return;
        void sendSignal(groupId, remoteUid, 'ice', {
          candidate: event.candidate.candidate,
          sdpMid: event.candidate.sdpMid || '',
          sdpMLineIndex: event.candidate.sdpMLineIndex ?? -1,
        });
      };

      pc.ontrack = (event) => {
        const [stream] = event.streams;
        if (!stream) return;
        audioEl.srcObject = stream;
        void audioEl.play().catch(() => undefined);
        entry.remoteAnalyserCleanup?.();
        entry.remoteAnalyserCleanup = attachRemoteSpeakingAnalyser(
          stream,
          audioCtxRef,
          (speaking) => {
            setSpeakingForUid(remoteUid, speaking && !deafenedRef.current);
          },
        );
      };

      pc.onconnectionstatechange = () => {
        setPeerStates((prev) => ({ ...prev, [remoteUid]: pc.connectionState }));
        if (pc.connectionState === 'connected') {
          void applySenderBitrate(pc, settingsRef.current.opusBitrateKbps);
        } else if (pc.connectionState === 'failed') {
          const me = profileRef.current;
          if (me && me.uid < remoteUid && !entry.makingOffer && activeGroupRef.current === groupId) {
            entry.makingOffer = true;
            void (async () => {
              try {
                const offer = await pc.createOffer({ offerToReceiveAudio: true, iceRestart: true });
                await pc.setLocalDescription(offer);
                await sendSignal(groupId, remoteUid, 'offer', {
                  sdpType: offer.type,
                  sdp: offer.sdp || '',
                });
              } catch (error) {
                console.warn('Could not restart WebRTC ICE connection', error);
              } finally {
                entry.makingOffer = false;
              }
            })();
          }
        }
      };

      setPeerStates((prev) => ({ ...prev, [remoteUid]: pc.connectionState }));
      return entry;
    },
    [sendSignal, setSpeakingForUid],
  );

  const cleanupMediaAndConnections = useCallback(() => {
    Object.keys(peerConnectionsRef.current).forEach((uid) => closePeerConnection(uid));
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
      inputGainRef.current?.disconnect();
      gateGainRef.current?.disconnect();
      micAnalyserRef.current?.disconnect();
    } catch {
      // Ignore disconnect errors
    }
    micSourceRef.current = null;
    inputGainRef.current = null;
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
    handledSignalsRef.current.clear();
    prevPeerUidsRef.current.clear();
    peerSnapshotReadyRef.current = false;
  }, [closePeerConnection]);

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

      if (activeGroupRef.current) {
        await leaveVoice();
      }

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setJoining(false);
        setVoiceError('Microphone audio is not supported in this browser.');
        return;
      }

      let rawStream: MediaStream;
      try {
        rawStream = await navigator.mediaDevices.getUserMedia({
          audio: getMicConstraints(currentSettings),
          video: false,
        });
      } catch (error) {
        setJoining(false);
        const name = error instanceof Error ? error.name : '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setVoiceError('Microphone permission was denied. Allow mic access in your browser to join voice.');
        } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
          setVoiceError('Selected microphone is unavailable. Check your Voice settings.');
        } else {
          setVoiceError('Could not access your microphone. Please check audio settings.');
        }
        return;
      }

      // Build processed outgoing audio graph: raw -> inputGain -> analyser -> gateGain -> destination
      const AudioCtx = getAudioContextCtor();
      if (AudioCtx) {
        const ctx = new AudioCtx();
        if (ctx.state === 'suspended') {
          void ctx.resume().catch(() => undefined);
        }
        const source = ctx.createMediaStreamSource(rawStream);
        const inputGain = ctx.createGain();
        inputGain.gain.value = currentSettings.inputVolume / 100;
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.55;
        const gateGain = ctx.createGain();
        gateGain.gain.value = currentSettings.inputMode === 'ptt' ? 0 : 1;
        const destination = ctx.createMediaStreamDestination();

        source.connect(inputGain);
        inputGain.connect(analyser);
        inputGain.connect(gateGain);
        gateGain.connect(destination);

        audioCtxRef.current = ctx;
        micSourceRef.current = source;
        inputGainRef.current = inputGain;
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

        const data = new Uint8Array(analyser.frequencyBinCount);
        micMeterTimerRef.current = window.setInterval(() => {
          analyser.getByteFrequencyData(data);
          let sum = 0;
          for (let i = 0; i < data.length; i += 1) sum += data[i];
          const avg = sum / data.length;
          const level = Math.min(100, Math.round((avg / 90) * 100));
          setLiveMicLevel(level);

          const s = settingsRef.current;
          const isMutedOrDeafened = mutedRef.current || deafenedRef.current;
          let shouldTransmit = false;

          if (!isMutedOrDeafened) {
            if (s.inputMode === 'ptt') {
              shouldTransmit = pttActiveRef.current;
            } else {
              const now = Date.now();
              if (level >= s.vadThreshold) {
                vadLastOpenAtRef.current = now;
                shouldTransmit = true;
              } else {
                shouldTransmit = now - vadLastOpenAtRef.current < 280;
              }
            }
          }

          gateGain.gain.setTargetAtTime(shouldTransmit ? 1 : 0, ctx.currentTime, 0.015);
          setSpeakingForUid(
            me.uid,
            shouldTransmit && (s.inputMode === 'ptt' || level >= s.vadThreshold),
          );
        }, 60);
      } else {
        rawStreamRef.current = rawStream;
        outgoingStreamRef.current = rawStream;
      }

      activeGroupRef.current = groupId;
      joinedAtMsRef.current = Date.now();
      setActiveGroupId(groupId);
      setActiveGroupName(groupName);
      setMuted(false);
      setDeafened(false);
      setElapsedSeconds(0);

      const peerRef = doc(db, 'groups', groupId, 'voicePeers', me.uid);
      const peerPath = `groups/${groupId}/voicePeers/${me.uid}`;
      try {
        // Delete any stale presence doc left over from a crash or app restart so setDoc
        // always evaluates Firestore's `allow create` rule instead of failing `allow update`
        // on an immutable `joinedAt` timestamp.
        await deleteDoc(peerRef).catch(() => undefined);
        await setDoc(peerRef, {
          uid: me.uid,
          groupId,
          displayName: me.displayName.slice(0, SCHEMA_LIMITS.DISPLAY_NAME_MAX),
          photoURL: (me.photoURL || '').slice(0, SCHEMA_LIMITS.PHOTO_URL_MAX),
          muted: false,
          deafened: false,
          speaking: false,
          joinedAt: serverTimestamp(),
          heartbeatAt: serverTimestamp(),
        });
        saveActiveVoiceGroup(me.uid, groupId);
      } catch (error) {
        cleanupMediaAndConnections();
        activeGroupRef.current = null;
        joinedAtMsRef.current = null;
        setActiveGroupId(null);
        setActiveGroupName('');
        setJoining(false);
        setVoiceError('Could not join voice room. Please try again.');
        handleFirestoreError(error, OperationType.CREATE, peerPath);
      }

      setJoining(false);
      if (!deafenedRef.current) {
        playVoiceTone(
          'join',
          settingsRef.current.outputVolume,
          settingsRef.current.outputDeviceId,
        );
      }
    },
    [cleanupMediaAndConnections, leaveVoice, setSpeakingForUid],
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
    }

    setMuted(nextMuted);
    if (nextMuted) {
      setSpeakingForUid(me.uid, false);
    }

    try {
      await updateDoc(doc(db, 'groups', groupId, 'voicePeers', me.uid), {
        muted: nextMuted,
        deafened: nextDeafened,
        heartbeatAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `groups/${groupId}/voicePeers/${me.uid}`);
    }
  }, [setSpeakingForUid]);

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
    setMuted(nextMuted);
    if (nextDeafened || nextMuted) {
      setSpeakingForUid(me.uid, false);
    }

    try {
      await updateDoc(doc(db, 'groups', groupId, 'voicePeers', me.uid), {
        muted: nextMuted,
        deafened: nextDeafened,
        heartbeatAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `groups/${groupId}/voicePeers/${me.uid}`);
    }
  }, [setSpeakingForUid]);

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

  // Periodic heartbeat & cleanup on page close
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

  // Subscribe to voicePeers & coordinate WebRTC offers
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

      // Play subtle tones when other peers join or leave the active voice room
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

      Object.keys(peerConnectionsRef.current).forEach((remoteUid) => {
        if (!activeUids.has(remoteUid)) {
          closePeerConnection(remoteUid);
        }
      });

      activePeers.forEach((peer) => {
        if (peer.uid === myUid) return;
        if (peerConnectionsRef.current[peer.uid]) return;
        const entry = ensurePeerConnection(groupId, peer.uid);
        if (myUid < peer.uid && !entry.makingOffer) {
          entry.makingOffer = true;
          void (async () => {
            try {
              const offer = await entry.pc.createOffer({ offerToReceiveAudio: true });
              await entry.pc.setLocalDescription(offer);
              await sendSignal(groupId, peer.uid, 'offer', {
                sdpType: offer.type,
                sdp: offer.sdp || '',
              });
            } catch (error) {
              console.warn('Could not create WebRTC offer', error);
            } finally {
              entry.makingOffer = false;
            }
          })();
        }
      });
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

    // Periodically re-check staleness so crashed peers age out even when no new snapshots arrive
    const staleTimer = window.setInterval(() => {
      if (latestRawPeers.length > 0) {
        reconcilePeers(false);
      }
    }, 15_000);

    return () => {
      window.clearInterval(staleTimer);
      unsubscribe();
    };
  }, [activeGroupId, profile?.uid, closePeerConnection, ensurePeerConnection, sendSignal]);

  // Subscribe to incoming WebRTC signals addressed to current user
  useEffect(() => {
    if (!activeGroupId || !profile?.uid) return;
    const groupId = activeGroupId;
    const myUid = profile.uid;

    const signalsQuery = query(
      collection(db, 'groups', groupId, 'voiceSignals'),
      where('toUid', '==', myUid),
      limit(50),
    );

    const unsubscribe = onSnapshot(
      signalsQuery,
      (snapshot) => {
        snapshot.docChanges().forEach((change) => {
          if (change.type !== 'added') return;
          const sig = change.doc.data() as VoiceSignalRecord;
          if (handledSignalsRef.current.has(sig.id)) return;
          handledSignalsRef.current.add(sig.id);

          const entry = ensurePeerConnection(groupId, sig.fromUid);
          void (async () => {
            try {
              if (sig.signalType === 'offer' && sig.sdp) {
                await entry.pc.setRemoteDescription(
                  new RTCSessionDescription({ type: 'offer', sdp: sig.sdp }),
                );
                while (entry.pendingIce.length > 0) {
                  const queued = entry.pendingIce.shift();
                  if (queued) await entry.pc.addIceCandidate(queued);
                }
                const answer = await entry.pc.createAnswer();
                await entry.pc.setLocalDescription(answer);
                await sendSignal(groupId, sig.fromUid, 'answer', {
                  sdpType: answer.type,
                  sdp: answer.sdp || '',
                });
              } else if (sig.signalType === 'answer' && sig.sdp) {
                if (entry.pc.signalingState === 'have-local-offer') {
                  await entry.pc.setRemoteDescription(
                    new RTCSessionDescription({ type: 'answer', sdp: sig.sdp }),
                  );
                  while (entry.pendingIce.length > 0) {
                    const queued = entry.pendingIce.shift();
                    if (queued) await entry.pc.addIceCandidate(queued);
                  }
                }
              } else if (sig.signalType === 'ice' && sig.candidate) {
                const candidateInit: RTCIceCandidateInit = {
                  candidate: sig.candidate,
                  sdpMid: sig.sdpMid || null,
                  sdpMLineIndex: sig.sdpMLineIndex >= 0 ? sig.sdpMLineIndex : null,
                };
                if (entry.pc.remoteDescription) {
                  await entry.pc.addIceCandidate(candidateInit);
                } else {
                  entry.pendingIce.push(candidateInit);
                }
              }
            } catch (error) {
              console.warn('Error handling WebRTC signal', error);
            } finally {
              void deleteDoc(doc(db, 'groups', groupId, 'voiceSignals', sig.id)).catch(
                () => undefined,
              );
            }
          })();
        });
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, `groups/${groupId}/voiceSignals`);
      },
    );

    return unsubscribe;
  }, [activeGroupId, profile?.uid, ensurePeerConnection, sendSignal]);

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
    elapsedSeconds,
    liveMicLevel,
    pttActive,
    voiceError,
    peerStates,
    joinVoice,
    leaveVoice,
    toggleMute,
    toggleDeafen,
    clearVoiceError: () => setVoiceError(null),
  };
}
