import { useEffect, useState } from 'react';
import { getAvatarPreset } from '../lib/avatarPresets';
import { initialsFor } from '../lib/constants';

interface AvatarProps {
  name: string;
  photoURL?: string;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  speaking?: boolean;
  muted?: boolean;
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<AvatarProps['size']>, string> = {
  xs: 'h-6 w-6 text-[10px]',
  sm: 'h-8 w-8 text-xs',
  md: 'h-9 w-9 text-xs',
  lg: 'h-10 w-10 text-sm',
};

const TONES = [
  'bg-[#333B44] text-[#D7E2EC]',
  'bg-[#3A3531] text-[#E6DDD4]',
  'bg-[#2F3B36] text-[#D4E4DC]',
  'bg-[#3B3338] text-[#E5D7DF]',
  'bg-[#373731] text-[#E2E1D3]',
];

function toneForName(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash * 31 + name.charCodeAt(i)) % TONES.length;
  }
  return TONES[Math.abs(hash) % TONES.length];
}

export function Avatar({
  name,
  photoURL,
  size = 'md',
  speaking = false,
  muted = false,
  className = '',
}: AvatarProps) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [photoURL]);

  const preset = getAvatarPreset(photoURL);
  const showImage = Boolean(!preset && photoURL && !imgFailed);

  return (
    <span
      className={`relative inline-flex shrink-0 items-center justify-center rounded-full select-none transition-[box-shadow,opacity] duration-150 ${
        SIZE_CLASSES[size]
      } ${speaking ? 'ring-2 ring-[#6E9E87] ring-offset-2 ring-offset-[#1E1C1A]' : ''} ${
        muted ? 'opacity-70' : ''
      } ${className}`}
    >
      {preset ? (
        <span
          className="flex h-full w-full items-center justify-center overflow-hidden rounded-full"
          style={{ backgroundColor: preset.bg }}
          aria-hidden="true"
        >
          {preset.renderGlyph(preset.fg, preset.accent)}
        </span>
      ) : showImage ? (
        <img
          src={photoURL}
          alt={name}
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="h-full w-full rounded-full object-cover"
        />
      ) : (
        <span
          className={`flex h-full w-full items-center justify-center rounded-full font-medium tracking-wide ${toneForName(
            name,
          )}`}
          aria-hidden="true"
        >
          {initialsFor(name)}
        </span>
      )}
    </span>
  );
}
