export const SCHEMA_LIMITS = {
  ID_MAX: 128,
  ID_PATTERN: /^[a-zA-Z0-9_-]+$/,
  DISPLAY_NAME_MIN: 1,
  DISPLAY_NAME_MAX: 50,
  PHOTO_URL_MAX: 500,
  FRIEND_CODE_MIN: 6,
  FRIEND_CODE_MAX: 20,
  FRIEND_CODE_PATTERN: /^[A-Z0-9-]+$/,
  GROUP_NAME_MIN: 1,
  GROUP_NAME_MAX: 48,
  GROUP_MEMBER_MAX: 50,
  MESSAGE_MIN: 1,
  MESSAGE_MAX: 2000,
  PREVIEW_MAX: 160,
  EMAIL_MAX: 254,
  SDP_MAX: 16000,
  CANDIDATE_MAX: 2000,
} as const;

export const REACTION_OPTIONS = [
  { key: 'thumbsup', emoji: '👍', label: 'Thumbs up' },
  { key: 'heart', emoji: '❤️', label: 'Heart' },
  { key: 'laugh', emoji: '😂', label: 'Laugh' },
  { key: 'fire', emoji: '🔥', label: 'Fire' },
  { key: 'eyes', emoji: '👀', label: 'Eyes' },
  { key: 'check', emoji: '✅', label: 'Check' },
] as const;

export type EmojiKey = (typeof REACTION_OPTIONS)[number]['key'];

export const EMOJI_MAP: Record<EmojiKey, string> = {
  thumbsup: '👍',
  heart: '❤️',
  laugh: '😂',
  fire: '🔥',
  eyes: '👀',
  check: '✅',
};

export const VOICE_HEARTBEAT_INTERVAL_MS = 60_000;
export const VOICE_PEER_STALE_MS = 135_000;

export function pairIdFor(a: string, b: string): string {
  return a < b ? `${a}_${b}` : `${b}_${a}`;
}

export function normalizeFriendCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
}

export function generateFriendCode(displayName: string): string {
  const prefix =
    displayName
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 4) || 'MRMR';
  const safePrefix = prefix.length >= 2 ? prefix : 'MRMR';
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(4);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let suffix = '';
  for (let i = 0; i < 4; i += 1) {
    suffix += alphabet[bytes[i] % alphabet.length];
  }
  return `${safePrefix}-${suffix}`;
}

export function createSafeId(prefix = 'id'): string {
  const randomPart =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}_${randomPart}`.slice(0, SCHEMA_LIMITS.ID_MAX);
}

export function initialsFor(name: string): string {
  const clean = name.trim();
  if (!clean) return '?';
  const parts = clean.split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function formatTime(date: Date | null | undefined): string {
  if (!date) return '';
  return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function formatDayLabel(date: Date | null | undefined): string {
  if (!date) return '';
  const now = new Date();
  const isToday =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (isToday) return 'Today';
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate();
  if (isYesterday) return 'Yesterday';
  return date.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}

export function formatVoiceDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hrs > 0) return `${hrs}:${pad(mins)}:${pad(secs)}`;
  return `${pad(mins)}:${pad(secs)}`;
}
