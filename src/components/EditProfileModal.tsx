import { Check, Copy, Trash2, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { SCHEMA_LIMITS } from '../lib/constants';
import type { UserProfile } from '../types/hearth';
import { Avatar } from './Avatar';

interface EditProfileModalProps {
  profile: UserProfile;
  onClose: () => void;
  onSaveProfile: (updates: { displayName: string; photoURL: string }) => Promise<void>;
}

export function EditProfileModal({ profile, onClose, onSaveProfile }: EditProfileModalProps) {
  const [name, setName] = useState(profile.displayName);
  const [photoURL, setPhotoURL] = useState(profile.photoURL || '');
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(profile.friendCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('Display name cannot be empty.');
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await onSaveProfile({ displayName: name.trim(), photoURL: photoURL.trim() });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save profile.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="profile-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-sm rounded-xl border border-[rgba(255,248,240,0.1)] bg-[#1E1C1A] p-6">
        <div className="flex items-start justify-between gap-4">
          <h2 id="profile-modal-title" className="text-lg font-semibold text-[#EAE6E1]">
            Profile
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[#9E9890] transition-colors hover:bg-[#262422] hover:text-[#EAE6E1]"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 flex items-center gap-3">
          <Avatar name={name || profile.displayName} photoURL={photoURL.trim()} size="lg" />
          <div className="min-w-0">
            <div className="truncate text-sm font-medium text-[#EAE6E1]">
              {name || profile.displayName}
            </div>
            <button
              type="button"
              onClick={() => void handleCopyCode()}
              className="mt-0.5 inline-flex items-center gap-1.5 font-mono text-xs tabular-nums text-[#9E9890] transition-colors hover:text-[#EAE6E1]"
            >
              <span>{profile.friendCode}</span>
              {copied ? (
                <Check className="h-3 w-3 text-[#6E9E87]" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
            </button>
          </div>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-5 space-y-4">
          <div>
            <label htmlFor="display-name-input" className="block text-xs font-medium text-[#9E9890]">
              Display name
            </label>
            <input
              id="display-name-input"
              type="text"
              autoFocus
              maxLength={SCHEMA_LIMITS.DISPLAY_NAME_MAX}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="mt-1.5 h-10 w-full rounded-lg border border-[rgba(255,248,240,0.1)] bg-[#161514] px-3 text-sm text-[#EAE6E1] outline-none transition-colors focus:border-[#7B8FA1]"
            />
          </div>

          <div>
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="photo-url-input" className="block text-xs font-medium text-[#9E9890]">
                Avatar image URL <span className="text-[#76716A]">(optional)</span>
              </label>
              {photoURL.trim() && (
                <button
                  type="button"
                  onClick={() => setPhotoURL('')}
                  className="inline-flex items-center gap-1 text-[11px] text-[#9E9890] transition-colors hover:text-[#EAE6E1]"
                >
                  <Trash2 className="h-3 w-3" />
                  <span>Use initials</span>
                </button>
              )}
            </div>
            <input
              id="photo-url-input"
              type="url"
              placeholder="Leave blank to show your initials"
              maxLength={SCHEMA_LIMITS.PHOTO_URL_MAX}
              value={photoURL}
              onChange={(e) => setPhotoURL(e.target.value)}
              className="mt-1.5 h-10 w-full rounded-lg border border-[rgba(255,248,240,0.1)] bg-[#161514] px-3 text-sm text-[#EAE6E1] placeholder:text-[#76716A] outline-none transition-colors focus:border-[#7B8FA1]"
            />
            <p className="mt-1 text-[11px] text-[#76716A]">
              Paste any direct image link (https://…), or leave empty for your letter avatar.
            </p>
          </div>

          {error && (
            <p className="text-xs text-[#C96D61]" role="alert">
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-4 py-2 text-sm font-medium text-[#9E9890] transition-colors hover:bg-[#262422] hover:text-[#EAE6E1]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || !name.trim()}
              className="rounded-lg bg-[#7B8FA1] px-4 py-2 text-sm font-medium text-[#161514] transition-colors hover:bg-[#90A4B6] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
