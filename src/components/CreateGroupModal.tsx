import { Check, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { SCHEMA_LIMITS } from '../lib/constants';
import type { UserProfile } from '../types/hearth';
import { Avatar } from './Avatar';

interface CreateGroupModalProps {
  friends: UserProfile[];
  initialSelectedUid?: string | null;
  onClose: () => void;
  onCreate: (name: string, friendUids: string[]) => Promise<void>;
}

export function CreateGroupModal({
  friends,
  initialSelectedUid = null,
  onClose,
  onCreate,
}: CreateGroupModalProps) {
  const [name, setName] = useState('');
  const [selected, setSelected] = useState<string[]>(
    initialSelectedUid ? [initialSelectedUid] : [],
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleFriend = (uid: string) => {
    setSelected((prev) =>
      prev.includes(uid) ? prev.filter((id) => id !== uid) : [...prev, uid],
    );
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError('Give your group a name.');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await onCreate(trimmed, selected);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create group.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-group-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-xl border border-[rgba(255,248,240,0.1)] bg-[#1E1C1A] p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="create-group-title" className="text-lg font-semibold text-[#EAE6E1]">
              New group chat
            </h2>
            <p className="mt-1 text-xs text-[#9E9890]">
              Comes with a built-in voice room anyone in the group can drop into.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[#9E9890] transition-colors hover:bg-[#262422] hover:text-[#EAE6E1]"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-5 space-y-5">
          <div>
            <label htmlFor="group-name-input" className="block text-xs font-medium text-[#9E9890]">
              Group name
            </label>
            <input
              id="group-name-input"
              type="text"
              autoFocus
              maxLength={SCHEMA_LIMITS.GROUP_NAME_MAX}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Weekend Crew, Late Night Chess…"
              className="mt-1.5 h-10 w-full rounded-lg border border-[rgba(255,248,240,0.1)] bg-[#161514] px-3 text-sm text-[#EAE6E1] placeholder-[#76716A] outline-none transition-colors focus:border-[#7B8FA1]"
            />
          </div>

          <div>
            <div className="flex items-center justify-between text-xs text-[#9E9890]">
              <span className="font-medium">Add friends</span>
              <span className="font-mono tabular-nums text-[#76716A]">
                {selected.length} selected
              </span>
            </div>
            {friends.length === 0 ? (
              <p className="mt-2 rounded-lg border border-[rgba(255,248,240,0.06)] bg-[#161514] px-3 py-4 text-center text-xs text-[#76716A]">
                No friends added yet. You can create this group now and add friends later.
              </p>
            ) : (
              <div className="hearth-scroll mt-2 max-h-48 space-y-1 overflow-y-auto pr-1">
                {friends.map((friend) => {
                  const isPicked = selected.includes(friend.uid);
                  return (
                    <button
                      key={friend.uid}
                      type="button"
                      onClick={() => toggleFriend(friend.uid)}
                      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left transition-colors ${
                        isPicked
                          ? 'bg-[#7B8FA1]/15 text-[#EAE6E1]'
                          : 'hover:bg-[#262422] text-[#EAE6E1]'
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <Avatar name={friend.displayName} photoURL={friend.photoURL} size="sm" />
                        <span className="truncate text-sm font-medium">{friend.displayName}</span>
                      </span>
                      <span
                        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded border transition-colors ${
                          isPicked
                            ? 'border-[#7B8FA1] bg-[#7B8FA1] text-[#161514]'
                            : 'border-[rgba(255,248,240,0.16)]'
                        }`}
                      >
                        {isPicked && <Check className="h-3.5 w-3.5 stroke-[2.5]" />}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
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
              disabled={submitting || !name.trim()}
              className="rounded-lg bg-[#7B8FA1] px-4 py-2 text-sm font-medium text-[#161514] transition-colors hover:bg-[#90A4B6] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? 'Creating…' : 'Create group'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
