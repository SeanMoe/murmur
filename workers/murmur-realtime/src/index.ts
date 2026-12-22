import { DurableObject } from 'cloudflare:workers';

export interface Env {
  ROOMS: DurableObjectNamespace<RoomCoordinator>;
  FIREBASE_PROJECT_ID: string;
  SFU_APP_ID: string;
  SFU_APP_SECRET: string;
  TURN_KEY_ID: string;
  TURN_KEY_API_TOKEN: string;
}

interface VerifiedFirebaseUser {
  uid: string;
  email: string;
  name: string;
}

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

interface ClientSyncMessage {
  type: 'sync';
  displayName?: string;
  photoURL?: string;
  sessionId?: string;
  audioTrackName?: string;
  muted?: boolean;
  deafened?: boolean;
  screenShare?: ScreenShareMeta | null;
}

interface ClientPingMessage {
  type: 'ping';
}

const RTC_API_BASE = 'https://rtc.live.cloudflare.com/v1';
const FIREBASE_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

// Isolate-scoped caches (safe across requests within the same isolate)
let cachedJwks: { keys: JsonWebKey[]; expiresAt: number } | null = null;
let turnLookupCookie: string | undefined;

function buildCorsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get('Origin') || '*';
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function jsonResponse(
  request: Request,
  body: unknown,
  status = 200,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...buildCorsHeaders(request),
    },
  });
}

function base64UrlToUint8Array(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeJwtPart<T>(part: string): T {
  const bytes = base64UrlToUint8Array(part);
  return JSON.parse(new TextDecoder().decode(bytes)) as T;
}

async function getFirebaseJwks(): Promise<JsonWebKey[]> {
  const now = Date.now();
  if (cachedJwks && cachedJwks.expiresAt > now) {
    return cachedJwks.keys;
  }

  const res = await fetch(FIREBASE_JWKS_URL);
  if (!res.ok) {
    throw new Error(`Failed to fetch Firebase JWKS (${res.status})`);
  }
  const cacheControl = res.headers.get('Cache-Control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/);
  const maxAgeSec = maxAgeMatch ? Math.min(21600, Math.max(300, Number(maxAgeMatch[1]))) : 3600;
  const data = (await res.json()) as { keys?: JsonWebKey[] };
  const keys = Array.isArray(data.keys) ? data.keys : [];
  cachedJwks = { keys, expiresAt: now + maxAgeSec * 1000 };
  return keys;
}

async function verifyFirebaseIdToken(
  token: string,
  projectId: string,
): Promise<VerifiedFirebaseUser | null> {
  if (!token || !projectId) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  try {
    const [headerB64, payloadB64, sigB64] = parts;
    const header = decodeJwtPart<{ alg?: string; kid?: string }>(headerB64);
    if (header.alg !== 'RS256' || !header.kid) return null;

    const payload = decodeJwtPart<{
      aud?: string;
      iss?: string;
      sub?: string;
      exp?: number;
      iat?: number;
      email?: string;
      email_verified?: boolean;
      name?: string;
    }>(payloadB64);

    const nowSec = Math.floor(Date.now() / 1000);
    if (payload.aud !== projectId) return null;
    if (payload.iss !== `https://securetoken.google.com/${projectId}`) return null;
    if (!payload.sub || typeof payload.sub !== 'string') return null;
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec) return null;
    if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) return null;
    if (payload.email_verified !== true) return null;

    let keys = await getFirebaseJwks();
    let jwk = keys.find((k) => (k as { kid?: string }).kid === header.kid);
    if (!jwk) {
      cachedJwks = null;
      keys = await getFirebaseJwks();
      jwk = keys.find((k) => (k as { kid?: string }).kid === header.kid);
    }
    if (!jwk) return null;

    const cryptoKey = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );

    const signedData = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
    const signature = base64UrlToUint8Array(sigB64);
    const valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      cryptoKey,
      signature,
      signedData,
    );
    if (!valid) return null;

    return {
      uid: payload.sub,
      email: typeof payload.email === 'string' ? payload.email : '',
      name: typeof payload.name === 'string' ? payload.name : '',
    };
  } catch {
    return null;
  }
}

async function authenticateRequest(
  request: Request,
  env: Env,
): Promise<VerifiedFirebaseUser | null> {
  const authHeader = request.headers.get('Authorization') || '';
  if (authHeader.startsWith('Bearer ')) {
    return verifyFirebaseIdToken(authHeader.slice(7).trim(), env.FIREBASE_PROJECT_ID);
  }
  const url = new URL(request.url);
  const queryToken = url.searchParams.get('token');
  if (queryToken) {
    return verifyFirebaseIdToken(queryToken.trim(), env.FIREBASE_PROJECT_ID);
  }
  return null;
}

function isValidSafeId(value: string): boolean {
  return /^[a-zA-Z0-9_-]{1,128}$/.test(value);
}

async function generateTurnIceServers(
  env: Env,
  uid: string,
): Promise<Response> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`,
    'Content-Type': 'application/json',
  };
  if (turnLookupCookie) {
    headers['Cookie'] = turnLookupCookie;
  }

  const cfRes = await fetch(
    `${RTC_API_BASE}/turn/keys/${encodeURIComponent(env.TURN_KEY_ID)}/credentials/generate-ice-servers`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        ttl: 86400,
        customIdentifier: uid.slice(0, 64),
      }),
    },
  );

  const setCookie = cfRes.headers.get('Set-Cookie');
  if (setCookie) {
    turnLookupCookie = setCookie.split(';')[0];
  }

  return cfRes;
}

async function proxySfu(
  env: Env,
  method: 'GET' | 'POST' | 'PUT',
  pathSuffix: string,
  bodyText?: string,
): Promise<Response> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${env.SFU_APP_SECRET}`,
  };
  if (bodyText !== undefined && bodyText.length > 0) {
    headers['Content-Type'] = 'application/json';
  }

  return fetch(
    `${RTC_API_BASE}/apps/${encodeURIComponent(env.SFU_APP_ID)}${pathSuffix}`,
    {
      method,
      headers,
      body: bodyText && bodyText.length > 0 ? bodyText : undefined,
    },
  );
}

export class RoomCoordinator extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
  }

  private collectPeers(): RoomPeerState[] {
    const byUid = new Map<string, RoomPeerState>();
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as RoomPeerState | null;
      if (!att || !att.uid) continue;
      const prev = byUid.get(att.uid);
      if (!prev || att.updatedAt >= prev.updatedAt) {
        byUid.set(att.uid, att);
      }
    }
    return Array.from(byUid.values());
  }

  private broadcastState(): void {
    const payload = JSON.stringify({
      type: 'room-state',
      peers: this.collectPeers(),
    });
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(payload);
      } catch {
        // Ignore broken sockets; close handler will clean them up
      }
    }
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }

    const uid = request.headers.get('X-Murmur-Uid') || '';
    const displayName = request.headers.get('X-Murmur-Name') || 'Friend';
    if (!uid) {
      return new Response('Unauthorized', { status: 401 });
    }

    // Close any older stale socket for this same user in this room
    for (const existingWs of this.ctx.getWebSockets()) {
      const att = existingWs.deserializeAttachment() as RoomPeerState | null;
      if (att?.uid === uid) {
        try {
          existingWs.close(1000, 'Replaced by newer session');
        } catch {
          // Ignore close errors
        }
      }
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.ctx.acceptWebSocket(server, [uid]);
    const initialAttachment: RoomPeerState = {
      uid,
      displayName: displayName.slice(0, 50),
      photoURL: '',
      sessionId: '',
      audioTrackName: '',
      muted: false,
      deafened: false,
      screenShare: null,
      updatedAt: Date.now(),
    };
    server.serializeAttachment(initialAttachment);

    // Send the current room state immediately to the newly connected socket
    server.send(
      JSON.stringify({
        type: 'room-state',
        peers: this.collectPeers(),
      }),
    );

    return new Response(null, {
      status: 101,
      webSocket: client,
    });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string') return;
    let parsed: ClientSyncMessage | ClientPingMessage;
    try {
      parsed = JSON.parse(message) as ClientSyncMessage | ClientPingMessage;
    } catch {
      return;
    }

    if (parsed.type === 'ping') {
      try {
        ws.send(JSON.stringify({ type: 'pong' }));
      } catch {
        // Ignore
      }
      return;
    }

    if (parsed.type === 'sync') {
      const prev = ws.deserializeAttachment() as RoomPeerState | null;
      if (!prev?.uid) return;

      const rawScreen = parsed.screenShare;
      let cleanScreen: ScreenShareMeta | null = null;
      if (rawScreen && typeof rawScreen.videoTrackName === 'string' && rawScreen.videoTrackName) {
        cleanScreen = {
          videoTrackName: rawScreen.videoTrackName.slice(0, 128),
          audioTrackName:
            typeof rawScreen.audioTrackName === 'string' && rawScreen.audioTrackName
              ? rawScreen.audioTrackName.slice(0, 128)
              : undefined,
          width: Math.max(0, Math.min(3840, Math.round(Number(rawScreen.width) || 0))),
          height: Math.max(0, Math.min(2160, Math.round(Number(rawScreen.height) || 0))),
          fps: Math.max(0, Math.min(120, Math.round(Number(rawScreen.fps) || 0))),
          codec: typeof rawScreen.codec === 'string' ? rawScreen.codec.slice(0, 32) : 'H264',
          hwAccelerated: Boolean(rawScreen.hwAccelerated),
        };
      }

      const next: RoomPeerState = {
        uid: prev.uid,
        displayName:
          typeof parsed.displayName === 'string' && parsed.displayName.trim()
            ? parsed.displayName.trim().slice(0, 50)
            : prev.displayName,
        photoURL:
          typeof parsed.photoURL === 'string'
            ? parsed.photoURL.slice(0, 500)
            : prev.photoURL,
        sessionId:
          typeof parsed.sessionId === 'string'
            ? parsed.sessionId.slice(0, 128)
            : prev.sessionId,
        audioTrackName:
          typeof parsed.audioTrackName === 'string'
            ? parsed.audioTrackName.slice(0, 128)
            : prev.audioTrackName,
        muted: typeof parsed.muted === 'boolean' ? parsed.muted : prev.muted,
        deafened: typeof parsed.deafened === 'boolean' ? parsed.deafened : prev.deafened,
        screenShare: cleanScreen,
        updatedAt: Date.now(),
      };

      ws.serializeAttachment(next);
      this.broadcastState();
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      ws.close(code, reason);
    } catch {
      // Already closed
    }
    this.broadcastState();
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    try {
      ws.close(1011, 'Socket error');
    } catch {
      // Already closed
    }
    this.broadcastState();
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: buildCorsHeaders(request) });
    }

    const url = new URL(request.url);
    const { pathname } = url;

    if (request.method === 'GET' && pathname === '/health') {
      return jsonResponse(request, {
        ok: true,
        service: 'murmur-realtime',
        sfuConfigured: Boolean(env.SFU_APP_ID && env.SFU_APP_SECRET),
        turnConfigured: Boolean(env.TURN_KEY_ID && env.TURN_KEY_API_TOKEN),
      });
    }

    const user = await authenticateRequest(request, env);
    if (!user) {
      return jsonResponse(request, { error: 'Unauthorized' }, 401);
    }

    // 1. Short-lived Cloudflare TURN + STUN ICE credentials
    if (request.method === 'POST' && pathname === '/api/ice-servers') {
      const cfRes = await generateTurnIceServers(env, user.uid);
      if (!cfRes.ok) {
        console.error(JSON.stringify({ event: 'turn_error', status: cfRes.status, uid: user.uid }));
        return jsonResponse(request, { error: 'Failed to generate ICE servers' }, 502);
      }
      const data = await cfRes.json();
      return jsonResponse(request, data, 200);
    }

    // 2. Room coordinator WebSocket (Durable Object keyed by groupId)
    const wsMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/ws$/);
    if (request.method === 'GET' && wsMatch) {
      const groupId = decodeURIComponent(wsMatch[1]);
      if (!isValidSafeId(groupId)) {
        return jsonResponse(request, { error: 'Invalid groupId' }, 400);
      }
      const stub = env.ROOMS.getByName(groupId);
      const forwardedHeaders = new Headers(request.headers);
      forwardedHeaders.set('X-Murmur-Uid', user.uid);
      forwardedHeaders.set('X-Murmur-Name', user.name || 'Friend');
      const forwardedRequest = new Request(request.url, {
        method: request.method,
        headers: forwardedHeaders,
      });
      return stub.fetch(forwardedRequest);
    }

    // 3. Cloudflare Realtime SFU session & track proxy endpoints
    if (request.method === 'POST' && pathname === '/api/sfu/sessions/new') {
      const cfRes = await proxySfu(env, 'POST', '/sessions/new');
      const payload = await cfRes.text();
      return new Response(payload, {
        status: cfRes.status,
        headers: {
          'Content-Type': 'application/json',
          ...buildCorsHeaders(request),
        },
      });
    }

    const tracksNewMatch = pathname.match(/^\/api\/sfu\/sessions\/([^/]+)\/tracks\/new$/);
    if (request.method === 'POST' && tracksNewMatch) {
      const sessionId = decodeURIComponent(tracksNewMatch[1]);
      if (!isValidSafeId(sessionId)) {
        return jsonResponse(request, { error: 'Invalid sessionId' }, 400);
      }
      const bodyText = await request.text();
      const cfRes = await proxySfu(
        env,
        'POST',
        `/sessions/${encodeURIComponent(sessionId)}/tracks/new`,
        bodyText,
      );
      const payload = await cfRes.text();
      return new Response(payload, {
        status: cfRes.status,
        headers: {
          'Content-Type': 'application/json',
          ...buildCorsHeaders(request),
        },
      });
    }

    const renegotiateMatch = pathname.match(/^\/api\/sfu\/sessions\/([^/]+)\/renegotiate$/);
    if (request.method === 'PUT' && renegotiateMatch) {
      const sessionId = decodeURIComponent(renegotiateMatch[1]);
      if (!isValidSafeId(sessionId)) {
        return jsonResponse(request, { error: 'Invalid sessionId' }, 400);
      }
      const bodyText = await request.text();
      const cfRes = await proxySfu(
        env,
        'PUT',
        `/sessions/${encodeURIComponent(sessionId)}/renegotiate`,
        bodyText,
      );
      const payload = await cfRes.text();
      return new Response(payload, {
        status: cfRes.status,
        headers: {
          'Content-Type': 'application/json',
          ...buildCorsHeaders(request),
        },
      });
    }

    const tracksCloseMatch = pathname.match(/^\/api\/sfu\/sessions\/([^/]+)\/tracks\/close$/);
    if (request.method === 'PUT' && tracksCloseMatch) {
      const sessionId = decodeURIComponent(tracksCloseMatch[1]);
      if (!isValidSafeId(sessionId)) {
        return jsonResponse(request, { error: 'Invalid sessionId' }, 400);
      }
      const bodyText = await request.text();
      const cfRes = await proxySfu(
        env,
        'PUT',
        `/sessions/${encodeURIComponent(sessionId)}/tracks/close`,
        bodyText,
      );
      const payload = await cfRes.text();
      return new Response(payload, {
        status: cfRes.status,
        headers: {
          'Content-Type': 'application/json',
          ...buildCorsHeaders(request),
        },
      });
    }

    return jsonResponse(request, { error: 'Not found' }, 404);
  },
} satisfies ExportedHandler<Env>;
