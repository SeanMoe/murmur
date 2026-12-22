import { auth } from './firebase';

export const REALTIME_WORKER_URL = (
  (import.meta.env.VITE_REALTIME_WORKER_URL as string | undefined) ||
  'https://murmur-realtime.murmur-rtc-sean.workers.dev'
).replace(/\/+$/, '');

export const FALLBACK_ICE_SERVERS: RTCIceServer[] = [
  { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.cloudflare.com:443'] },
  { urls: 'stun:stun.l.google.com:19302' },
];

export interface ScreenShareMeta {
  videoTrackName: string;
  audioTrackName?: string;
  width: number;
  height: number;
  fps: number;
  codec: string;
  hwAccelerated: boolean;
}

export interface RoomPeerState {
  uid: string;
  displayName: string;
  photoURL: string;
  sessionId: string;
  audioTrackName: string;
  muted: boolean;
  deafened: boolean;
  screenShare: ScreenShareMeta | null;
  updatedAt: number;
}

export interface SfuTrackSpec {
  location: 'local' | 'remote';
  mid?: string;
  trackName: string;
  sessionId?: string;
  errorCode?: string;
  errorDescription?: string;
}

export interface SfuSessionDescription {
  type: RTCSdpType;
  sdp: string;
}

export interface SfuTracksResponse {
  requiresImmediateRenegotiation?: boolean;
  sessionDescription?: SfuSessionDescription;
  tracks?: SfuTrackSpec[];
  errorCode?: string;
  errorDescription?: string;
}

interface CachedIceServers {
  iceServers: RTCIceServer[];
  expiresAt: number;
}

let cachedIce: CachedIceServers | null = null;
const ICE_CACHE_MS = 6 * 60 * 60 * 1000; // 6 hours (credentials have 24h TTL)

export async function getFreshFirebaseToken(): Promise<string> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('You must be signed in to connect to voice.');
  }
  return user.getIdToken();
}

async function realtimeFetch<T>(
  path: string,
  init: { method: 'GET' | 'POST' | 'PUT'; body?: unknown },
): Promise<T> {
  const token = await getFreshFirebaseToken();
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
  };
  let body: string | undefined;
  if (init.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(init.body);
  }

  const res = await fetch(`${REALTIME_WORKER_URL}${path}`, {
    method: init.method,
    headers,
    body,
  });

  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { error: text };
    }
  }

  if (!res.ok) {
    const errObj = parsed as { error?: string; errorDescription?: string } | null;
    throw new Error(
      errObj?.errorDescription || errObj?.error || `Realtime server error (${res.status})`,
    );
  }

  return parsed as T;
}

export async function fetchTurnIceServers(forceRefresh = false): Promise<RTCIceServer[]> {
  if (!forceRefresh && cachedIce && cachedIce.expiresAt > Date.now()) {
    return cachedIce.iceServers;
  }

  try {
    const res = await realtimeFetch<{ iceServers?: RTCIceServer[] }>('/api/ice-servers', {
      method: 'POST',
    });
    if (Array.isArray(res.iceServers) && res.iceServers.length > 0) {
      cachedIce = {
        iceServers: res.iceServers,
        expiresAt: Date.now() + ICE_CACHE_MS,
      };
      return res.iceServers;
    }
  } catch (error) {
    console.warn('Could not fetch Cloudflare TURN credentials; falling back to STUN', error);
  }

  return FALLBACK_ICE_SERVERS;
}

export async function createSfuSession(): Promise<{ sessionId: string }> {
  const res = await realtimeFetch<{ sessionId?: string; errorDescription?: string }>(
    '/api/sfu/sessions/new',
    { method: 'POST' },
  );
  if (!res.sessionId) {
    throw new Error(res.errorDescription || 'Cloudflare SFU did not return a session ID.');
  }
  return { sessionId: res.sessionId };
}

export async function sfuTracksNew(
  sessionId: string,
  payload: {
    sessionDescription?: SfuSessionDescription;
    tracks: SfuTrackSpec[];
  },
): Promise<SfuTracksResponse> {
  return realtimeFetch<SfuTracksResponse>(
    `/api/sfu/sessions/${encodeURIComponent(sessionId)}/tracks/new`,
    {
      method: 'POST',
      body: payload,
    },
  );
}

export async function sfuRenegotiate(
  sessionId: string,
  sessionDescription: SfuSessionDescription,
): Promise<{ sessionDescription?: SfuSessionDescription }> {
  return realtimeFetch<{ sessionDescription?: SfuSessionDescription }>(
    `/api/sfu/sessions/${encodeURIComponent(sessionId)}/renegotiate`,
    {
      method: 'PUT',
      body: { sessionDescription },
    },
  );
}

export async function sfuTracksClose(
  sessionId: string,
  payload: {
    tracks: { mid: string }[];
    sessionDescription?: SfuSessionDescription;
    force?: boolean;
  },
): Promise<SfuTracksResponse> {
  return realtimeFetch<SfuTracksResponse>(
    `/api/sfu/sessions/${encodeURIComponent(sessionId)}/tracks/close`,
    {
      method: 'PUT',
      body: payload,
    },
  );
}

export function buildRoomWebSocketUrl(groupId: string, idToken: string): string {
  const wsBase = REALTIME_WORKER_URL.replace(/^http:\/\//, 'ws://').replace(/^https:\/\//, 'wss://');
  return `${wsBase}/api/rooms/${encodeURIComponent(groupId)}/ws?token=${encodeURIComponent(idToken)}`;
}
