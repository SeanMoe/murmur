import { DurableObject } from 'cloudflare:workers';

export interface Env {
  ROOMS: DurableObjectNamespace<RoomCoordinator>;
  FIREBASE_PROJECT_ID: string;
  FIRESTORE_DATABASE_ID?: string;
  CF_ACCOUNT_ID?: string;
  CF_ANALYTICS_TOKEN?: string;
  MONTHLY_BUDGET_DOLLARS?: string;
  SFU_APP_ID: string;
  SFU_APP_SECRET: string;
  TURN_KEY_ID: string;
  TURN_KEY_API_TOKEN: string;
}

interface VerifiedFirebaseUser {
  uid: string;
  email: string;
  name: string;
  rawToken: string;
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
  watchingUid?: string | null;
  lastMeteredAt?: number;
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
  watchingUid?: string | null;
}

interface ClientPingMessage {
  type: 'ping';
}

interface MonthlyBudgetStatus {
  month: string;
  usedBytes: number;
  usedGb: number;
  freeTierGb: number;
  videoCapGb: number;
  hardCapGb: number;
  budgetDollars: number;
  estimatedSpendDollars: number;
  status: 'ok' | 'video-capped' | 'capped';
  source: 'graphql' | 'estimated';
}

const RTC_API_BASE = 'https://rtc.live.cloudflare.com/v1';
const CF_GRAPHQL_URL = 'https://api.cloudflare.com/client/v4/graphql';
const FIREBASE_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

// Cloudflare Realtime pricing: 1,000 GB free / month, then $0.05/GB egress
const FREE_TIER_GB = 1000;
const PRICE_PER_GB_DOLLARS = 0.05;
const BYTES_PER_GB = 1_000_000_000;
const BUDGET_DO_NAME = '__monthly_budget__';
const AUTH_HANDOFF_DO_NAME = '__auth_handoff__';
const SFU_SESSIONS_DO_NAME = '__sfu_sessions__';
const HANDOFF_TTL_MS = 10 * 60 * 1000; // 10 minutes
const SFU_SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const DEFAULT_FIRESTORE_DB_ID = 'ai-studio-efe3809b-b143-4923-91c3-b9217a202067';

const ALLOWED_CORS_ORIGINS = new Set([
  'http://tauri.localhost',
  'https://tauri.localhost',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'https://murmur-realtime.murmur-rtc-sean.workers.dev',
  'https://gen-lang-client-0078761747.web.app',
  'https://gen-lang-client-0078761747.firebaseapp.com',
]);

// Isolate-scoped caches
let cachedJwks: { keys: JsonWebKey[]; expiresAt: number } | null = null;
let turnLookupCookie: string | undefined;
let cachedGraphqlUsage: { month: string; bytes: number; expiresAt: number } | null = null;
let cachedBudgetCheck: { status: MonthlyBudgetStatus; expiresAt: number } | null = null;

function currentUtcMonth(): string {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

function getBudgetThresholds(env: Env): {
  budgetDollars: number;
  videoCapGb: number;
  hardCapGb: number;
} {
  const parsed = Number(env.MONTHLY_BUDGET_DOLLARS);
  const budgetDollars = Number.isFinite(parsed) && parsed >= 0 ? parsed : 5;
  const paidGbAllowed = Math.floor(budgetDollars / PRICE_PER_GB_DOLLARS);
  // Keep a 20 GB ($1) safety buffer under the hard cap, and pause high-bitrate video first at 50% of paid allowance
  const hardCapGb = FREE_TIER_GB + Math.max(0, paidGbAllowed - 20);
  const videoCapGb = FREE_TIER_GB + Math.max(0, Math.floor(paidGbAllowed * 0.5));
  return { budgetDollars, videoCapGb, hardCapGb };
}

function buildCorsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get('Origin') || '';
  const allowOrigin = ALLOWED_CORS_ORIGINS.has(origin) ? origin : 'http://tauri.localhost';
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function jsonResponse(request: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...buildCorsHeaders(request),
    },
  });
}

function base64UrlToUint8Array(input: string): Uint8Array {
  const padded =
    input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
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
      rawToken: token,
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

function isValidHandshakeId(value: string): boolean {
  return /^[a-zA-Z0-9_-]{20,64}$/.test(value);
}

/**
 * Verifies with Firestore (using the caller's own verified Firebase ID token)
 * that `uid` is genuinely a member of `groups/{groupId}/members/{uid}`.
 */
async function verifyFirestoreGroupMembership(
  env: Env,
  groupId: string,
  user: VerifiedFirebaseUser,
): Promise<boolean> {
  const databaseId = env.FIRESTORE_DATABASE_ID || DEFAULT_FIRESTORE_DB_ID;
  const docUrl =
    `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(env.FIREBASE_PROJECT_ID)}` +
    `/databases/${encodeURIComponent(databaseId)}` +
    `/documents/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(user.uid)}`;
  try {
    const res = await fetch(docUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${user.rawToken}`,
      },
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function registerSfuSessionOwner(
  env: Env,
  sessionId: string,
  ownerUid: string,
): Promise<void> {
  const stub = env.ROOMS.getByName(SFU_SESSIONS_DO_NAME);
  await stub.fetch('https://internal/sfu-session/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId, ownerUid }),
  });
}

async function verifySfuSessionOwner(
  env: Env,
  sessionId: string,
  uid: string,
): Promise<boolean> {
  const stub = env.ROOMS.getByName(SFU_SESSIONS_DO_NAME);
  const res = await stub.fetch(
    `https://internal/sfu-session/verify?sessionId=${encodeURIComponent(sessionId)}&uid=${encodeURIComponent(uid)}`,
  );
  if (!res.ok) return false;
  const data = (await res.json().catch(() => ({}))) as { owned?: boolean };
  return data.owned === true;
}

function renderAuthCallbackHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Murmur — Sign in</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
      background: #161514;
      color: #EAE6E1;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .card {
      width: 100%;
      max-width: 420px;
      background: #1E1C1A;
      border: 1px solid rgba(255, 248, 240, 0.1);
      border-radius: 16px;
      padding: 28px;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55);
    }
    .brand {
      font-size: 20px;
      font-weight: 700;
      letter-spacing: -0.02em;
      margin: 0 0 18px;
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .dot {
      width: 10px;
      height: 10px;
      border-radius: 999px;
      background: #6E9E87;
      display: inline-block;
    }
    h1 {
      font-size: 17px;
      font-weight: 600;
      margin: 0 0 8px;
    }
    p {
      font-size: 13px;
      line-height: 1.55;
      color: #9E9890;
      margin: 0 0 18px;
    }
    .status-ok { color: #8EC2A8; }
    .status-err { color: #E5A39B; }
    .btn {
      width: 100%;
      height: 40px;
      border-radius: 10px;
      border: 1px solid rgba(255, 248, 240, 0.12);
      background: #262422;
      color: #EAE6E1;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    }
    .btn:hover { background: #2D2A27; }
    .hint {
      margin-top: 12px;
      font-size: 11px;
      color: #76716A;
      text-align: center;
    }
  </style>
</head>
<body>
  <main class="card">
    <div class="brand"><span class="dot"></span><span>Murmur</span></div>
    <h1 id="title">Completing sign-in…</h1>
    <p id="desc">Sending your one-time sign-in confirmation back to the Murmur desktop app.</p>
    <button id="copyBtn" class="btn" type="button" style="display:none">Copy sign-in link</button>
    <div id="hint" class="hint"></div>
  </main>
  <script>
    (async function () {
      const titleEl = document.getElementById('title');
      const descEl = document.getElementById('desc');
      const copyBtn = document.getElementById('copyBtn');
      const hintEl = document.getElementById('hint');
      const fullLink = window.location.href;
      const params = new URLSearchParams(window.location.search);
      const h = params.get('h') || '';
      const hasCode = params.has('oobCode');

      function enableCopy(message) {
        copyBtn.style.display = 'block';
        copyBtn.onclick = async function () {
          try {
            await navigator.clipboard.writeText(fullLink);
            copyBtn.textContent = 'Copied! Paste into Murmur';
          } catch {
            hintEl.textContent = 'Copy the full URL from your browser address bar and paste it into Murmur.';
          }
        };
        if (message) hintEl.textContent = message;
      }

      if (!hasCode) {
        titleEl.textContent = 'Invalid sign-in link';
        titleEl.className = 'status-err';
        descEl.textContent = 'This link is missing its verification code. Request a fresh sign-in link from Murmur.';
        return;
      }

      if (!h) {
        titleEl.textContent = 'Almost done';
        descEl.textContent = 'Copy this sign-in link and paste it into the Murmur desktop app to finish signing in.';
        enableCopy();
        return;
      }

      try {
        const res = await fetch('/api/auth/handoff', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ h, link: fullLink }),
        });
        if (!res.ok) throw new Error('handoff_failed');
        titleEl.textContent = "You're signed in!";
        titleEl.className = 'status-ok';
        descEl.textContent = 'Murmur is finishing sign-in automatically. You can close this browser tab and return to Murmur.';
        enableCopy('Opened on a different device? Copy the link above and paste it into Murmur.');
      } catch {
        titleEl.textContent = 'Return to Murmur';
        descEl.textContent = 'Automatic handoff could not complete. Copy the link below and paste it into Murmur to finish signing in.';
        enableCopy();
      }
    })();
  </script>
</body>
</html>`;
}

async function queryExactCloudflareMonthlyEgressBytes(env: Env): Promise<number | null> {
  if (!env.CF_ANALYTICS_TOKEN || !env.CF_ACCOUNT_ID) return null;

  const month = currentUtcMonth();
  const now = Date.now();
  if (cachedGraphqlUsage && cachedGraphqlUsage.month === month && cachedGraphqlUsage.expiresAt > now) {
    return cachedGraphqlUsage.bytes;
  }

  const dateFrom = `${month}-01`;
  const dateTo = new Date().toISOString().slice(0, 10);

  try {
    const res = await fetch(CF_GRAPHQL_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.CF_ANALYTICS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query: `query($accountTag: String!, $dateFrom: Date!, $dateTo: Date!) {
          viewer {
            accounts(filter: { accountTag: $accountTag }) {
              callsUsageAdaptiveGroups(limit: 100, filter: { date_geq: $dateFrom, date_leq: $dateTo }) {
                sum { egressBytes }
              }
              callsTurnUsageAdaptiveGroups(limit: 100, filter: { date_geq: $dateFrom, date_leq: $dateTo }) {
                sum { egressBytes }
              }
            }
          }
        }`,
        variables: { accountTag: env.CF_ACCOUNT_ID, dateFrom, dateTo },
      }),
    });

    if (!res.ok) return null;
    const json = (await res.json()) as {
      data?: {
        viewer?: {
          accounts?: Array<{
            callsUsageAdaptiveGroups?: Array<{ sum?: { egressBytes?: number } }>;
            callsTurnUsageAdaptiveGroups?: Array<{ sum?: { egressBytes?: number } }>;
          }>;
        };
      };
    };

    const acct = json.data?.viewer?.accounts?.[0];
    if (!acct) return null;

    let total = 0;
    for (const row of acct.callsUsageAdaptiveGroups || []) {
      total += Number(row.sum?.egressBytes || 0);
    }
    for (const row of acct.callsTurnUsageAdaptiveGroups || []) {
      total += Number(row.sum?.egressBytes || 0);
    }

    cachedGraphqlUsage = { month, bytes: total, expiresAt: now + 5 * 60 * 1000 };
    return total;
  } catch {
    return null;
  }
}

async function getMonthlyBudgetStatus(env: Env, bypassCache = false): Promise<MonthlyBudgetStatus> {
  const now = Date.now();
  if (!bypassCache && cachedBudgetCheck && cachedBudgetCheck.expiresAt > now) {
    return cachedBudgetCheck.status;
  }

  const month = currentUtcMonth();
  const { budgetDollars, videoCapGb, hardCapGb } = getBudgetThresholds(env);

  let estimatedBytes = 0;
  try {
    const budgetStub = env.ROOMS.getByName(BUDGET_DO_NAME);
    const res = await budgetStub.fetch('https://internal/budget/status');
    if (res.ok) {
      const data = (await res.json()) as { bytes?: number };
      estimatedBytes = Number(data.bytes || 0);
    }
  } catch {
    // Fall through with 0
  }

  const exactBytes = await queryExactCloudflareMonthlyEgressBytes(env);
  const usedBytes = exactBytes !== null ? Math.max(exactBytes, estimatedBytes) : estimatedBytes;
  const usedGb = Number((usedBytes / BYTES_PER_GB).toFixed(3));
  const billableGb = Math.max(0, usedGb - FREE_TIER_GB);
  const estimatedSpendDollars = Number((billableGb * PRICE_PER_GB_DOLLARS).toFixed(2));

  let status: 'ok' | 'video-capped' | 'capped' = 'ok';
  if (usedGb >= hardCapGb) {
    status = 'capped';
  } else if (usedGb >= videoCapGb) {
    status = 'video-capped';
  }

  const result: MonthlyBudgetStatus = {
    month,
    usedBytes,
    usedGb,
    freeTierGb: FREE_TIER_GB,
    videoCapGb,
    hardCapGb,
    budgetDollars,
    estimatedSpendDollars,
    status,
    source: exactBytes !== null ? 'graphql' : 'estimated',
  };

  cachedBudgetCheck = { status: result, expiresAt: now + 30_000 };
  return result;
}

async function recordEstimatedEgressBytes(env: Env, bytes: number): Promise<void> {
  if (!Number.isFinite(bytes) || bytes <= 0) return;
  try {
    const budgetStub = env.ROOMS.getByName(BUDGET_DO_NAME);
    await budgetStub.fetch('https://internal/budget/add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bytes }),
    });
  } catch {
    // Best-effort metering
  }
}

async function generateTurnIceServers(env: Env, uid: string): Promise<Response> {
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
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS monthly_egress (
          month TEXT PRIMARY KEY,
          bytes REAL NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL DEFAULT 0
        )
      `);
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS auth_handoffs (
          id TEXT PRIMARY KEY,
          link TEXT NOT NULL,
          expires_at INTEGER NOT NULL
        )
      `);
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS sfu_sessions (
          session_id TEXT PRIMARY KEY,
          owner_uid TEXT NOT NULL,
          expires_at INTEGER NOT NULL
        )
      `);
    });
  }

  private getStoredMonthBytes(month: string): number {
    const rows = this.ctx.storage.sql
      .exec<{ bytes: number }>('SELECT bytes FROM monthly_egress WHERE month = ?', month)
      .toArray();
    return rows.length > 0 ? Number(rows[0].bytes || 0) : 0;
  }

  private addStoredMonthBytes(month: string, deltaBytes: number): number {
    const now = Date.now();
    this.ctx.storage.sql.exec(
      `INSERT INTO monthly_egress (month, bytes, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(month) DO UPDATE SET
         bytes = bytes + excluded.bytes,
         updated_at = excluded.updated_at`,
      month,
      deltaBytes,
      now,
    );
    return this.getStoredMonthBytes(month);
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

  private meterSocketEgress(ws: WebSocket): void {
    const att = ws.deserializeAttachment() as RoomPeerState | null;
    if (!att || !att.uid) return;
    const now = Date.now();
    const prevTs = att.lastMeteredAt || att.updatedAt || now;
    const dtSec = Math.max(0, Math.min(90, (now - prevTs) / 1000));
    if (dtSec < 1) return;

    const peers = this.collectPeers();
    const remoteVoiceCount = Math.max(0, peers.length - 1);
    // Conservative voice egress: ~64 kbps = 8,000 bytes/sec per remote voice track
    let bytes = remoteVoiceCount * 8_000 * dtSec;

    // Conservative video egress for active remote streams in the room
    const activeStreamers = peers.filter(
      (p) => p.uid !== att.uid && p.screenShare && p.screenShare.videoTrackName,
    );
    if (activeStreamers.length > 0 && att.watchingUid) {
      const watched = activeStreamers.find((s) => s.uid === att.watchingUid);
      if (watched?.screenShare) {
        const { height, fps } = watched.screenShare;
        const bitrateBps =
          height >= 1000 && fps >= 50
            ? 8_000_000
            : height >= 1000 || fps >= 50
              ? 4_500_000
              : 2_500_000;
        bytes += (bitrateBps / 8) * dtSec;
      }
    }

    att.lastMeteredAt = now;
    ws.serializeAttachment(att);

    if (bytes > 0) {
      this.ctx.waitUntil(recordEstimatedEgressBytes(this.env, bytes));
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // Internal monthly budget ledger routes (invoked only on the __monthly_budget__ DO instance)
    if (url.pathname === '/budget/status' && request.method === 'GET') {
      const month = currentUtcMonth();
      return Response.json({ month, bytes: this.getStoredMonthBytes(month) });
    }
    if (url.pathname === '/budget/add' && request.method === 'POST') {
      const month = currentUtcMonth();
      const body = (await request.json().catch(() => ({}))) as { bytes?: number };
      const delta = Number(body.bytes || 0);
      const total = delta > 0 ? this.addStoredMonthBytes(month, delta) : this.getStoredMonthBytes(month);
      return Response.json({ month, bytes: total });
    }

    // Internal one-time passwordless auth handoff routes (invoked on __auth_handoff__ DO)
    if (url.pathname === '/handoff/put' && request.method === 'POST') {
      const now = Date.now();
      this.ctx.storage.sql.exec('DELETE FROM auth_handoffs WHERE expires_at <= ?', now);
      const body = (await request.json().catch(() => ({}))) as { id?: string; link?: string };
      if (!body.id || !body.link) {
        return Response.json({ error: 'Invalid handoff' }, { status: 400 });
      }
      this.ctx.storage.sql.exec(
        `INSERT INTO auth_handoffs (id, link, expires_at)
         VALUES (?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET link = excluded.link, expires_at = excluded.expires_at`,
        body.id,
        body.link,
        now + HANDOFF_TTL_MS,
      );
      return Response.json({ ok: true });
    }
    if (url.pathname === '/handoff/take' && request.method === 'GET') {
      const now = Date.now();
      const id = url.searchParams.get('id') || '';
      if (!id) return Response.json({ ready: false });
      const rows = this.ctx.storage.sql
        .exec<{ link: string; expires_at: number }>(
          'SELECT link, expires_at FROM auth_handoffs WHERE id = ?',
          id,
        )
        .toArray();
      if (rows.length === 0) return Response.json({ ready: false });
      this.ctx.storage.sql.exec('DELETE FROM auth_handoffs WHERE id = ? OR expires_at <= ?', id, now);
      if (rows[0].expires_at <= now) return Response.json({ ready: false });
      return Response.json({ ready: true, link: rows[0].link });
    }

    // Internal SFU session ownership registry (invoked on __sfu_sessions__ DO)
    if (url.pathname === '/sfu-session/register' && request.method === 'POST') {
      const now = Date.now();
      this.ctx.storage.sql.exec('DELETE FROM sfu_sessions WHERE expires_at <= ?', now);
      const body = (await request.json().catch(() => ({}))) as {
        sessionId?: string;
        ownerUid?: string;
      };
      if (!body.sessionId || !body.ownerUid) {
        return Response.json({ error: 'Invalid session registration' }, { status: 400 });
      }
      this.ctx.storage.sql.exec(
        `INSERT INTO sfu_sessions (session_id, owner_uid, expires_at)
         VALUES (?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET owner_uid = excluded.owner_uid, expires_at = excluded.expires_at`,
        body.sessionId,
        body.ownerUid,
        now + SFU_SESSION_TTL_MS,
      );
      return Response.json({ ok: true });
    }
    if (url.pathname === '/sfu-session/verify' && request.method === 'GET') {
      const now = Date.now();
      const sessionId = url.searchParams.get('sessionId') || '';
      const uid = url.searchParams.get('uid') || '';
      if (!sessionId || !uid) return Response.json({ owned: false });
      const rows = this.ctx.storage.sql
        .exec<{ owner_uid: string; expires_at: number }>(
          'SELECT owner_uid, expires_at FROM sfu_sessions WHERE session_id = ?',
          sessionId,
        )
        .toArray();
      if (rows.length === 0 || rows[0].expires_at <= now) {
        return Response.json({ owned: false });
      }
      return Response.json({ owned: rows[0].owner_uid === uid });
    }

    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }

    const uid = request.headers.get('X-Murmur-Uid') || '';
    const displayName = request.headers.get('X-Murmur-Name') || 'Friend';
    if (!uid) {
      return new Response('Unauthorized', { status: 401 });
    }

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
    const now = Date.now();
    const initialAttachment: RoomPeerState = {
      uid,
      displayName: displayName.slice(0, 50),
      photoURL: '',
      sessionId: '',
      audioTrackName: '',
      muted: false,
      deafened: false,
      screenShare: null,
      watchingUid: null,
      lastMeteredAt: now,
      updatedAt: now,
    };
    server.serializeAttachment(initialAttachment);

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
      this.meterSocketEgress(ws);
      try {
        ws.send(JSON.stringify({ type: 'pong' }));
      } catch {
        // Ignore
      }
      return;
    }

    if (parsed.type === 'sync') {
      this.meterSocketEgress(ws);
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

      const now = Date.now();
      const next: RoomPeerState = {
        uid: prev.uid,
        displayName:
          typeof parsed.displayName === 'string' && parsed.displayName.trim()
            ? parsed.displayName.trim().slice(0, 50)
            : prev.displayName,
        photoURL:
          typeof parsed.photoURL === 'string' ? parsed.photoURL.slice(0, 500) : prev.photoURL,
        sessionId:
          typeof parsed.sessionId === 'string' ? parsed.sessionId.slice(0, 128) : prev.sessionId,
        audioTrackName:
          typeof parsed.audioTrackName === 'string'
            ? parsed.audioTrackName.slice(0, 128)
            : prev.audioTrackName,
        muted: typeof parsed.muted === 'boolean' ? parsed.muted : prev.muted,
        deafened: typeof parsed.deafened === 'boolean' ? parsed.deafened : prev.deafened,
        screenShare: cleanScreen,
        watchingUid:
          parsed.watchingUid === null
            ? null
            : typeof parsed.watchingUid === 'string'
              ? parsed.watchingUid.slice(0, 128)
              : prev.watchingUid ?? null,
        lastMeteredAt: now,
        updatedAt: now,
      };

      ws.serializeAttachment(next);
      this.broadcastState();
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    this.meterSocketEgress(ws);
    try {
      ws.close(code, reason);
    } catch {
      // Already closed
    }
    this.broadcastState();
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.meterSocketEgress(ws);
    try {
      ws.close(1011, 'Socket error');
    } catch {
      // Already closed
    }
    this.broadcastState();
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: buildCorsHeaders(request) });
    }

    const url = new URL(request.url);
    const { pathname } = url;

    if (request.method === 'GET' && pathname === '/health') {
      return jsonResponse(request, {
        ok: true,
        service: 'murmur-realtime',
      });
    }

    // Passwordless email sign-in callback page (opened in user's default browser from email)
    if (request.method === 'GET' && pathname === '/auth/callback') {
      return new Response(renderAuthCallbackHtml(), {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    }

    // One-time auth link handoff (browser callback page -> waiting Murmur desktop app)
    if (request.method === 'POST' && pathname === '/api/auth/handoff') {
      const body = (await request.json().catch(() => ({}))) as { h?: string; link?: string };
      const h = typeof body.h === 'string' ? body.h.trim() : '';
      const link = typeof body.link === 'string' ? body.link.trim() : '';
      if (!isValidHandshakeId(h) || link.length > 2048) {
        return jsonResponse(request, { error: 'Invalid handoff payload' }, 400);
      }
      let parsedLink: URL;
      try {
        parsedLink = new URL(link);
      } catch {
        return jsonResponse(request, { error: 'Invalid sign-in URL' }, 400);
      }
      if (
        parsedLink.origin !== url.origin ||
        parsedLink.pathname !== '/auth/callback' ||
        !parsedLink.searchParams.has('oobCode')
      ) {
        return jsonResponse(request, { error: 'Unexpected sign-in URL' }, 400);
      }
      const handoffStub = env.ROOMS.getByName(AUTH_HANDOFF_DO_NAME);
      const res = await handoffStub.fetch('https://internal/handoff/put', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: h, link }),
      });
      return jsonResponse(request, { ok: res.ok }, res.ok ? 200 : 500);
    }

    if (request.method === 'GET' && pathname === '/api/auth/handoff') {
      const h = (url.searchParams.get('h') || '').trim();
      if (!isValidHandshakeId(h)) {
        return jsonResponse(request, { ready: false }, 200);
      }
      const handoffStub = env.ROOMS.getByName(AUTH_HANDOFF_DO_NAME);
      const res = await handoffStub.fetch(
        `https://internal/handoff/take?id=${encodeURIComponent(h)}`,
      );
      const data = await res.json();
      return new Response(JSON.stringify(data), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
          ...buildCorsHeaders(request),
        },
      });
    }

    const user = await authenticateRequest(request, env);
    if (!user) {
      return jsonResponse(request, { error: 'Unauthorized' }, 401);
    }

    if (request.method === 'GET' && pathname === '/api/budget') {
      const budget = await getMonthlyBudgetStatus(env, true);
      return jsonResponse(request, budget, 200);
    }

    // Enforce monthly spending cap ($5/mo default -> hard stop at 1,080 GB, video pause at 1,050 GB)
    const budget = await getMonthlyBudgetStatus(env);

    if (request.method === 'POST' && pathname === '/api/ice-servers') {
      if (budget.status === 'capped') {
        return jsonResponse(
          request,
          {
            error: `Monthly Cloudflare Realtime budget cap ($${budget.budgetDollars}/mo) reached (${budget.usedGb} GB / ${budget.hardCapGb} GB). Resets on the 1st of next month.`,
          },
          402,
        );
      }
      const cfRes = await generateTurnIceServers(env, user.uid);
      if (!cfRes.ok) {
        console.error(JSON.stringify({ event: 'turn_error', status: cfRes.status, uid: user.uid }));
        return jsonResponse(request, { error: 'Failed to generate ICE servers' }, 502);
      }
      const data = await cfRes.json();
      return jsonResponse(request, data, 200);
    }

    const wsMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/ws$/);
    if (request.method === 'GET' && wsMatch) {
      const groupId = decodeURIComponent(wsMatch[1]);
      if (
        !isValidSafeId(groupId) ||
        groupId === BUDGET_DO_NAME ||
        groupId === AUTH_HANDOFF_DO_NAME ||
        groupId === SFU_SESSIONS_DO_NAME
      ) {
        return jsonResponse(request, { error: 'Invalid groupId' }, 400);
      }
      const isMember = await verifyFirestoreGroupMembership(env, groupId, user);
      if (!isMember) {
        return jsonResponse(request, { error: 'Not a member of this group' }, 403);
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

    if (request.method === 'POST' && pathname === '/api/sfu/sessions/new') {
      if (budget.status === 'capped') {
        return jsonResponse(
          request,
          {
            error: `Monthly Cloudflare Realtime budget cap ($${budget.budgetDollars}/mo) reached (${budget.usedGb} GB / ${budget.hardCapGb} GB). Resets on the 1st of next month.`,
          },
          402,
        );
      }
      const cfRes = await proxySfu(env, 'POST', '/sessions/new');
      const payload = await cfRes.text();
      if (cfRes.ok) {
        try {
          const parsed = JSON.parse(payload) as { sessionId?: string };
          if (parsed.sessionId) {
            await registerSfuSessionOwner(env, parsed.sessionId, user.uid);
          }
        } catch {
          // Ignore JSON parse errors
        }
      }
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
      const ownsSession = await verifySfuSessionOwner(env, sessionId, user.uid);
      if (!ownsSession) {
        return jsonResponse(request, { error: 'Forbidden session' }, 403);
      }
      const bodyText = await request.text();

      let isScreenVideoRequest = false;
      try {
        const parsed = JSON.parse(bodyText) as {
          tracks?: Array<{ location?: string; trackName?: string }>;
        };
        const tracks = parsed.tracks || [];
        isScreenVideoRequest = tracks.some(
          (t) => typeof t.trackName === 'string' && t.trackName.startsWith('screen-v-'),
        );
        // Conservative upfront charge for pulling a remote video stream (15 min floor = ~0.5 GB)
        // when metering without exact GraphQL token so short bursts are still counted accurately
        if (
          isScreenVideoRequest &&
          tracks.some((t) => t.location === 'remote') &&
          !env.CF_ANALYTICS_TOKEN
        ) {
          ctx.waitUntil(recordEstimatedEgressBytes(env, 150_000_000));
        }
      } catch {
        // Ignore parse failures; SFU validates payload
      }

      if (budget.status === 'capped') {
        return jsonResponse(
          request,
          {
            error: `Monthly Cloudflare Realtime budget cap ($${budget.budgetDollars}/mo) reached. Resets on the 1st of next month.`,
          },
          402,
        );
      }
      if (budget.status === 'video-capped' && isScreenVideoRequest) {
        return jsonResponse(
          request,
          {
            error: `Screen sharing paused near the $${budget.budgetDollars}/mo cap (${budget.usedGb} GB used). Voice chat remains available until next month.`,
          },
          402,
        );
      }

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
      const ownsSession = await verifySfuSessionOwner(env, sessionId, user.uid);
      if (!ownsSession) {
        return jsonResponse(request, { error: 'Forbidden session' }, 403);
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
      const ownsSession = await verifySfuSessionOwner(env, sessionId, user.uid);
      if (!ownsSession) {
        return jsonResponse(request, { error: 'Forbidden session' }, 403);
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
