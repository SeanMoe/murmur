import type { ReactNode } from 'react';

export interface AvatarPreset {
  id: string;
  value: string;
  label: string;
  bg: string;
  fg: string;
  accent: string;
  renderGlyph: (fg: string, accent: string) => ReactNode;
}

export const AVATAR_PRESETS: AvatarPreset[] = [
  {
    id: 'fox',
    value: 'preset:fox',
    label: 'Fox',
    bg: '#3B2C26',
    fg: '#E39A73',
    accent: '#F5E9DF',
    renderGlyph: (fg, accent) => (
      <svg viewBox="0 0 36 36" className="h-full w-full" aria-hidden="true">
        {/* Ears */}
        <path d="M8 15 L10.5 7.5 L16 12.5 Z" fill={fg} />
        <path d="M28 15 L25.5 7.5 L20 12.5 Z" fill={fg} />
        {/* Face */}
        <path d="M8 15 C8 22.5 13.5 27.5 18 28.5 C22.5 27.5 28 22.5 28 15 L24 12.5 L18 14 L12 12.5 Z" fill={fg} />
        {/* Cheeks */}
        <path d="M9.5 19.5 C12 20 14.5 22.2 18 28.2 C13.5 27 10.5 23.5 9.5 19.5 Z" fill={accent} opacity="0.92" />
        <path d="M26.5 19.5 C24 20 21.5 22.2 18 28.2 C22.5 27 25.5 23.5 26.5 19.5 Z" fill={accent} opacity="0.92" />
        {/* Eyes & Nose */}
        <circle cx="14" cy="18.2" r="1.4" fill="#1E1815" />
        <circle cx="22" cy="18.2" r="1.4" fill="#1E1815" />
        <circle cx="18" cy="23.5" r="1.6" fill="#1E1815" />
      </svg>
    ),
  },
  {
    id: 'cat',
    value: 'preset:cat',
    label: 'Cat',
    bg: '#26323F',
    fg: '#9DB8D2',
    accent: '#E6EFF8',
    renderGlyph: (fg, accent) => (
      <svg viewBox="0 0 36 36" className="h-full w-full" aria-hidden="true">
        {/* Ears */}
        <path d="M9 16 L10 8.5 L16.2 13 Z" fill={fg} />
        <path d="M27 16 L26 8.5 L19.8 13 Z" fill={fg} />
        {/* Head */}
        <ellipse cx="18" cy="20.5" rx="9.5" ry="8" fill={fg} />
        {/* Eyes */}
        <circle cx="14.2" cy="19.5" r="1.45" fill="#16202A" />
        <circle cx="21.8" cy="19.5" r="1.45" fill="#16202A" />
        {/* Nose & Whiskers */}
        <path d="M16.8 22 L19.2 22 L18 23.4 Z" fill={accent} />
        <path d="M8.5 21.2 L12.2 21.7 M8.8 23.5 L12.3 23.1 M27.5 21.2 L23.8 21.7 M27.2 23.5 L23.7 23.1" stroke={accent} strokeWidth="1.1" strokeLinecap="round" opacity="0.8" />
      </svg>
    ),
  },
  {
    id: 'owl',
    value: 'preset:owl',
    label: 'Owl',
    bg: '#23342E',
    fg: '#83B89E',
    accent: '#E6F4EC',
    renderGlyph: (fg, accent) => (
      <svg viewBox="0 0 36 36" className="h-full w-full" aria-hidden="true">
        {/* Ear tufts */}
        <path d="M10 13.5 L9.5 8.5 L14.5 11.5 Z" fill={fg} />
        <path d="M26 13.5 L26.5 8.5 L21.5 11.5 Z" fill={fg} />
        {/* Body/Head */}
        <rect x="9.5" y="11" width="17" height="17" rx="8.5" fill={fg} />
        {/* Large Owl Eyes */}
        <circle cx="14.3" cy="18.2" r="3.4" fill={accent} />
        <circle cx="21.7" cy="18.2" r="3.4" fill={accent} />
        <circle cx="14.3" cy="18.2" r="1.5" fill="#15221D" />
        <circle cx="21.7" cy="18.2" r="1.5" fill="#15221D" />
        {/* Beak */}
        <path d="M18 19.8 L19.6 22.3 L18 23.8 L16.4 22.3 Z" fill="#E3B36F" />
      </svg>
    ),
  },
  {
    id: 'bear',
    value: 'preset:bear',
    label: 'Bear',
    bg: '#362E25',
    fg: '#C7A680',
    accent: '#EFE5D6',
    renderGlyph: (fg, accent) => (
      <svg viewBox="0 0 36 36" className="h-full w-full" aria-hidden="true">
        {/* Round Ears */}
        <circle cx="11" cy="12" r="3.6" fill={fg} />
        <circle cx="25" cy="12" r="3.6" fill={fg} />
        <circle cx="11" cy="12" r="1.7" fill={accent} opacity="0.6" />
        <circle cx="25" cy="12" r="1.7" fill={accent} opacity="0.6" />
        {/* Head */}
        <circle cx="18" cy="20" r="9.2" fill={fg} />
        {/* Muzzle */}
        <ellipse cx="18" cy="22.8" rx="4.2" ry="3.2" fill={accent} />
        {/* Eyes & Nose */}
        <circle cx="14.2" cy="18.2" r="1.35" fill="#231D16" />
        <circle cx="21.8" cy="18.2" r="1.35" fill="#231D16" />
        <ellipse cx="18" cy="21.6" rx="1.8" ry="1.2" fill="#231D16" />
      </svg>
    ),
  },
  {
    id: 'robot',
    value: 'preset:robot',
    label: 'Bot',
    bg: '#2A2B3D',
    fg: '#9BA4D9',
    accent: '#EEF1FF',
    renderGlyph: (fg, accent) => (
      <svg viewBox="0 0 36 36" className="h-full w-full" aria-hidden="true">
        {/* Antenna */}
        <line x1="18" y1="8.5" x2="18" y2="12.5" stroke={fg} strokeWidth="2" strokeLinecap="round" />
        <circle cx="18" cy="7.8" r="1.8" fill={accent} />
        {/* Head */}
        <rect x="9" y="12.5" width="18" height="14.5" rx="4.2" fill={fg} />
        {/* Visor */}
        <rect x="11.8" y="16" width="12.4" height="5.2" rx="2.6" fill="#1C1D2B" />
        {/* Glowing Eyes */}
        <circle cx="15.2" cy="18.6" r="1.45" fill={accent} />
        <circle cx="20.8" cy="18.6" r="1.45" fill={accent} />
        {/* Mouth line */}
        <line x1="15.2" y1="24" x2="20.8" y2="24" stroke="#1C1D2B" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    ),
  },
  {
    id: 'ghost',
    value: 'preset:ghost',
    label: 'Spirit',
    bg: '#362A35',
    fg: '#D9B8D5',
    accent: '#F7EEF6',
    renderGlyph: (fg, accent) => (
      <svg viewBox="0 0 36 36" className="h-full w-full" aria-hidden="true">
        {/* Ghost silhouette */}
        <path
          d="M10.5 26.5 V18 C10.5 13 13.8 9.5 18 9.5 C22.2 9.5 25.5 13 25.5 18 V26.5 L23 24.5 L20.5 26.5 L18 24.5 L15.5 26.5 L13 24.5 Z"
          fill={fg}
        />
        {/* Soft top highlight */}
        <path d="M13.5 14.5 C14.5 12.2 16.5 11.4 18.5 11.5" stroke={accent} strokeWidth="1.3" strokeLinecap="round" fill="none" opacity="0.8" />
        {/* Eyes */}
        <circle cx="15" cy="18" r="1.55" fill="#231922" />
        <circle cx="21" cy="18" r="1.55" fill="#231922" />
        {/* Tiny smile */}
        <circle cx="18" cy="21.2" r="1" fill="#231922" opacity="0.65" />
      </svg>
    ),
  },
];

const PRESET_MAP = new Map<string, AvatarPreset>(AVATAR_PRESETS.map((p) => [p.value, p]));

export function getAvatarPreset(photoURL?: string | null): AvatarPreset | null {
  if (!photoURL) return null;
  return PRESET_MAP.get(photoURL.trim()) ?? null;
}

export function isPresetAvatar(photoURL?: string | null): boolean {
  return getAvatarPreset(photoURL) !== null;
}
