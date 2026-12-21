import {
  Check,
  Copy,
  Menu,
  MessageSquare,
  Plus,
  Search,
  UserMinus,
  UserPlus,
  X,
} from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import type { FriendshipRecord, UserProfile } from '../types/hearth';
import { Avatar } from './Avatar';
import { useContextMenu, type ContextMenuEntry } from './ContextMenu';

type FriendsTab = 'all' | 'requests' | 'add';

interface FriendsViewProps {
  currentProfile: UserProfile;
  friendships: FriendshipRecord[];
  profilesMap: Record<string, UserProfile>;
  onSendRequest: (code: string) => Promise<{ ok: boolean; message: string }>;
  onAcceptRequest: (pairId: string) => Promise<void>;
  onRemoveFriendship: (pairId: string) => Promise<void>;
  onMessageFriend: (friend: UserProfile) => Promise<void>;
  onStartGroupWithFriend: (friendUid: string) => void;
  onOpenCreateGroup: () => void;
  onOpenMobileMenu: () => void;
}

export function FriendsView({
  currentProfile,
  friendships,
  profilesMap,
  onSendRequest,
  onAcceptRequest,
  onRemoveFriendship,
  onMessageFriend,
  onStartGroupWithFriend,
  onOpenCreateGroup,
  onOpenMobileMenu,
}: FriendsViewProps) {
  const [tab, setTab] = useState<FriendsTab>('all');
  const [search, setSearch] = useState('');
  const [codeInput, setCodeInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [busyPairId, setBusyPairId] = useState<string | null>(null);
  const { openMenu } = useContextMenu();

  const copyCode = (code: string) => {
    void navigator.clipboard?.writeText(code).catch(() => undefined);
  };

  const { accepted, incoming, outgoing } = useMemo(() => {
    const acc: { pairId: string; other: UserProfile }[] = [];
    const inc: { pairId: string; other: UserProfile }[] = [];
    const out: { pairId: string; other: UserProfile }[] = [];
    for (const f of friendships) {
      const otherUid = f.participants.find((id) => id !== currentProfile.uid);
      if (!otherUid) continue;
      const other: UserProfile = profilesMap[otherUid] || {
        uid: otherUid,
        displayName: 'Loading…',
        photoURL: '',
        friendCode: '—',
      };
      if (f.status === 'accepted') {
        acc.push({ pairId: f.pairId, other });
      } else if (f.recipientId === currentProfile.uid) {
        inc.push({ pairId: f.pairId, other });
      } else {
        out.push({ pairId: f.pairId, other });
      }
    }
    acc.sort((a, b) => a.other.displayName.localeCompare(b.other.displayName));
    return { accepted: acc, incoming: inc, outgoing: out };
  }, [friendships, profilesMap, currentProfile.uid]);

  const filteredAccepted = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return accepted;
    return accepted.filter(
      ({ other }) =>
        other.displayName.toLowerCase().includes(q) ||
        other.friendCode.toLowerCase().includes(q),
    );
  }, [accepted, search]);

  const handleCopyOwnCode = async () => {
    try {
      await navigator.clipboard.writeText(currentProfile.friendCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleAddSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!codeInput.trim()) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      const result = await onSendRequest(codeInput);
      setFeedback(result);
      if (result.ok) setCodeInput('');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAccept = async (pairId: string) => {
    setBusyPairId(pairId);
    try {
      await onAcceptRequest(pairId);
    } finally {
      setBusyPairId(null);
    }
  };

  const handleRemove = async (pairId: string) => {
    setBusyPairId(pairId);
    try {
      await onRemoveFriendship(pairId);
    } finally {
      setBusyPairId(null);
    }
  };

  const requestCount = incoming.length + outgoing.length;

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col bg-[#161514]">
      {/* Top Bar */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-[rgba(255,248,240,0.08)] px-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            className="rounded-lg p-1.5 text-[#9E9890] transition-colors hover:bg-[#262422] hover:text-[#EAE6E1] lg:hidden"
            aria-label="Open navigation"
          >
            <Menu className="h-5 w-5" />
          </button>
          <h1 className="font-display text-base font-semibold text-[#EAE6E1] whitespace-nowrap shrink-0">
            Friends
          </h1>

          {/* Segmented filter tabs */}
          <div className="ml-2 flex items-center gap-1 rounded-lg bg-[#1E1C1A] p-0.5">
            <button
              type="button"
              onClick={() => setTab('all')}
              className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                tab === 'all'
                  ? 'bg-[#2D2A27] text-[#EAE6E1]'
                  : 'text-[#9E9890] hover:text-[#EAE6E1]'
              }`}
            >
              All
              {accepted.length > 0 && (
                <span className="ml-1.5 font-mono tabular-nums text-[#76716A]">
                  {accepted.length}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setTab('requests')}
              className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                tab === 'requests'
                  ? 'bg-[#2D2A27] text-[#EAE6E1]'
                  : 'text-[#9E9890] hover:text-[#EAE6E1]'
              }`}
            >
              Requests
              {requestCount > 0 && (
                <span className="ml-1.5 font-mono tabular-nums text-[#7B8FA1]">
                  {incoming.length || requestCount}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('add');
                setFeedback(null);
              }}
              className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                tab === 'add'
                  ? 'bg-[#7B8FA1] text-[#161514]'
                  : 'text-[#9E9890] hover:text-[#EAE6E1]'
              }`}
            >
              Add friend
            </button>
          </div>
        </div>

        <button
          type="button"
          onClick={onOpenCreateGroup}
          className="hidden items-center gap-1.5 rounded-lg bg-[#262422] px-3 py-1.5 text-xs font-medium text-[#EAE6E1] transition-colors hover:bg-[#2D2A27] whitespace-nowrap shrink-0 sm:inline-flex"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>New group</span>
        </button>
      </header>

      {/* Main Content */}
      <div className="hearth-scroll flex-1 overflow-y-auto px-4 py-6 sm:px-8">
        <div className="mx-auto max-w-2xl">
          {tab === 'add' && (
            <div className="space-y-8">
              <div>
                <h2 className="text-base font-semibold text-[#EAE6E1]">Add a friend by code</h2>
                <p className="mt-1 text-sm text-[#9E9890]">
                  Ask your friend for their Murmur code so nobody ever needs to share an email.
                </p>

                <form
                  onSubmit={(e) => void handleAddSubmit(e)}
                  className="mt-4 flex flex-col gap-2.5 sm:flex-row"
                >
                  <input
                    type="text"
                    value={codeInput}
                    onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
                    placeholder="e.g. ALEX-4K9M"
                    aria-label="Friend code"
                    className="h-11 flex-1 rounded-lg border border-[rgba(255,248,240,0.1)] bg-[#1E1C1A] px-3.5 font-mono text-sm uppercase tracking-wider text-[#EAE6E1] placeholder-[#76716A] outline-none transition-colors focus:border-[#7B8FA1]"
                  />
                  <button
                    type="submit"
                    disabled={submitting || !codeInput.trim()}
                    className="inline-flex h-11 items-center justify-center gap-2 rounded-lg bg-[#7B8FA1] px-5 text-sm font-medium text-[#161514] transition-colors hover:bg-[#90A4B6] disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <UserPlus className="h-4 w-4" />
                    <span>{submitting ? 'Sending…' : 'Send request'}</span>
                  </button>
                </form>

                {feedback && (
                  <p
                    className={`mt-3 text-sm ${feedback.ok ? 'text-[#6E9E87]' : 'text-[#C96D61]'}`}
                    role="status"
                  >
                    {feedback.message}
                  </p>
                )}
              </div>

              <div className="border-t border-[rgba(255,248,240,0.08)] pt-6">
                <div className="text-xs font-medium text-[#9E9890]">Your friend code</div>
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <span className="font-mono text-xl font-medium tracking-wider tabular-nums text-[#EAE6E1]">
                    {currentProfile.friendCode}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyOwnCode()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#262422] px-3 py-1.5 text-xs font-medium text-[#EAE6E1] transition-colors hover:bg-[#2D2A27]"
                  >
                    {copied ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-[#6E9E87]" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        <span>Copy code</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          )}

          {tab === 'requests' && (
            <div className="space-y-8">
              <section>
                <h2 className="text-xs font-medium text-[#9E9890]">
                  Incoming ·{' '}
                  <span className="font-mono tabular-nums">{incoming.length}</span>
                </h2>
                {incoming.length === 0 ? (
                  <p className="mt-3 text-sm text-[#76716A]">No incoming requests right now.</p>
                ) : (
                  <ul className="mt-2 divide-y divide-[rgba(255,248,240,0.06)]">
                    {incoming.map(({ pairId, other }) => (
                      <li
                        key={pairId}
                        onContextMenu={(e) => {
                          const items: ContextMenuEntry[] = [
                            {
                              label: 'Accept request',
                              icon: <Check className="h-3.5 w-3.5" />,
                              disabled: busyPairId === pairId,
                              onSelect: () => void handleAccept(pairId),
                            },
                            ...(other.friendCode && other.friendCode !== '—'
                              ? [
                                  {
                                    label: 'Copy friend code',
                                    icon: <Copy className="h-3.5 w-3.5" />,
                                    onSelect: () => copyCode(other.friendCode),
                                  },
                                ]
                              : []),
                            { type: 'separator' },
                            {
                              label: 'Decline request',
                              icon: <X className="h-3.5 w-3.5" />,
                              danger: true,
                              disabled: busyPairId === pairId,
                              onSelect: () => void handleRemove(pairId),
                            },
                          ];
                          openMenu(e, items);
                        }}
                        className="flex items-center justify-between gap-3 rounded-lg px-2 py-3 transition-colors hover:bg-[#1E1C1A]/75"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <Avatar name={other.displayName} photoURL={other.photoURL} size="md" />
                          <div className="min-w-0">
                            <div className="truncate text-sm font-medium text-[#EAE6E1]">
                              {other.displayName}
                            </div>
                            <div className="font-mono text-xs tabular-nums text-[#76716A]">
                              {other.friendCode}
                            </div>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busyPairId === pairId}
                            onClick={() => void handleAccept(pairId)}
                            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#7B8FA1] px-3 text-xs font-medium text-[#161514] transition-colors hover:bg-[#90A4B6] disabled:opacity-50"
                          >
                            <Check className="h-3.5 w-3.5" />
                            <span>Accept</span>
                          </button>
                          <button
                            type="button"
                            disabled={busyPairId === pairId}
                            onClick={() => void handleRemove(pairId)}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#262422] text-[#9E9890] transition-colors hover:bg-[#2D2A27] hover:text-[#EAE6E1] disabled:opacity-50"
                            aria-label="Decline request"
                          >
                            <X className="h-4 w-4" />
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="border-t border-[rgba(255,248,240,0.08)] pt-6">
                <h2 className="text-xs font-medium text-[#9E9890]">
                  Sent · <span className="font-mono tabular-nums">{outgoing.length}</span>
                </h2>
                {outgoing.length === 0 ? (
                  <p className="mt-3 text-sm text-[#76716A]">No outgoing requests waiting.</p>
                ) : (
                  <ul className="mt-2 divide-y divide-[rgba(255,248,240,0.06)]">
                    {outgoing.map(({ pairId, other }) => (
                      <li
                        key={pairId}
                        onContextMenu={(e) => {
                          const items: ContextMenuEntry[] = [
                            ...(other.friendCode && other.friendCode !== '—'
                              ? [
                                  {
                                    label: 'Copy friend code',
                                    icon: <Copy className="h-3.5 w-3.5" />,
                                    onSelect: () => copyCode(other.friendCode),
                                  },
                                  { type: 'separator' as const },
                                ]
                              : []),
                            {
                              label: 'Cancel request',
                              icon: <X className="h-3.5 w-3.5" />,
                              danger: true,
                              disabled: busyPairId === pairId,
                              onSelect: () => void handleRemove(pairId),
                            },
                          ];
                          openMenu(e, items);
                        }}
                        className="flex items-center justify-between gap-3 rounded-lg px-2 py-3 transition-colors hover:bg-[#1E1C1A]/75"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <Avatar name={other.displayName} photoURL={other.photoURL} size="md" />
                          <div className="min-w-0">
                            <div className="truncate text-sm font-medium text-[#EAE6E1]">
                              {other.displayName}
                            </div>
                            <div className="font-mono text-xs tabular-nums text-[#76716A]">
                              {other.friendCode} · Pending
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={busyPairId === pairId}
                          onClick={() => void handleRemove(pairId)}
                          className="rounded-lg px-3 py-1.5 text-xs font-medium text-[#9E9890] transition-colors hover:bg-[#262422] hover:text-[#EAE6E1] disabled:opacity-50"
                        >
                          Cancel
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          )}

          {tab === 'all' && (
            <div>
              {accepted.length > 0 && (
                <div className="relative mb-4">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#76716A]"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Filter friends…"
                    aria-label="Filter friends"
                    className="h-9 w-full rounded-lg border border-[rgba(255,248,240,0.08)] bg-[#1E1C1A] pl-9 pr-3 text-sm text-[#EAE6E1] placeholder-[#76716A] outline-none transition-colors focus:border-[#7B8FA1]"
                  />
                </div>
              )}

              {accepted.length === 0 ? (
                <div className="rounded-xl border border-[rgba(255,248,240,0.08)] bg-[#1E1C1A] px-6 py-10 text-center">
                  <h2 className="text-base font-semibold text-[#EAE6E1]">
                    Bring your close friends here
                  </h2>
                  <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-[#9E9890]">
                    Share your code{' '}
                    <span className="font-mono tabular-nums text-[#EAE6E1]">
                      {currentProfile.friendCode}
                    </span>{' '}
                    or add someone by theirs. Once connected, you can message them or start named
                    groups with a built-in voice room and minimal notifications.
                  </p>
                  <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => void handleCopyOwnCode()}
                      className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#262422] px-4 text-xs font-medium text-[#EAE6E1] transition-colors hover:bg-[#2D2A27]"
                    >
                      {copied ? (
                        <Check className="h-3.5 w-3.5 text-[#6E9E87]" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      <span>{copied ? 'Code copied' : 'Copy my code'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setTab('add')}
                      className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#7B8FA1] px-4 text-xs font-medium text-[#161514] transition-colors hover:bg-[#90A4B6]"
                    >
                      <UserPlus className="h-3.5 w-3.5" />
                      <span>Add a friend</span>
                    </button>
                  </div>
                </div>
              ) : filteredAccepted.length === 0 ? (
                <p className="py-8 text-center text-sm text-[#76716A]">
                  No friends match “{search}”.
                </p>
              ) : (
                <ul className="divide-y divide-[rgba(255,248,240,0.06)]">
                  {filteredAccepted.map(({ pairId, other }) => (
                    <li
                      key={pairId}
                      onContextMenu={(e) => {
                        const items: ContextMenuEntry[] = [
                          {
                            label: 'Message',
                            icon: <MessageSquare className="h-3.5 w-3.5" />,
                            onSelect: () => void onMessageFriend(other),
                          },
                          {
                            label: 'Start group',
                            icon: <Plus className="h-3.5 w-3.5" />,
                            onSelect: () => onStartGroupWithFriend(other.uid),
                          },
                          ...(other.friendCode && other.friendCode !== '—'
                            ? [
                                {
                                  label: 'Copy friend code',
                                  icon: <Copy className="h-3.5 w-3.5" />,
                                  onSelect: () => copyCode(other.friendCode),
                                },
                              ]
                            : []),
                          { type: 'separator' },
                          {
                            label: 'Remove friend',
                            icon: <UserMinus className="h-3.5 w-3.5" />,
                            danger: true,
                            disabled: busyPairId === pairId,
                            onSelect: () => void handleRemove(pairId),
                          },
                        ];
                        openMenu(e, items);
                      }}
                      className="group flex items-center justify-between gap-3 rounded-lg px-2 py-3 transition-colors hover:bg-[#1E1C1A]/75"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <Avatar name={other.displayName} photoURL={other.photoURL} size="md" />
                        <div className="min-w-0">
                          <div className="truncate text-sm font-medium text-[#EAE6E1]">
                            {other.displayName}
                          </div>
                          <div className="font-mono text-xs tabular-nums text-[#76716A]">
                            {other.friendCode}
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void onMessageFriend(other)}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-[#9E9890] transition-colors hover:bg-[#262422] hover:text-[#EAE6E1]"
                          title="Direct message"
                        >
                          <MessageSquare className="h-3.5 w-3.5" />
                          <span className="hidden sm:inline">Message</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onStartGroupWithFriend(other.uid)}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#9E9890] transition-colors hover:bg-[#262422] hover:text-[#EAE6E1]"
                          title="Create group with friend"
                          aria-label={`Create group with ${other.displayName}`}
                        >
                          <Plus className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          disabled={busyPairId === pairId}
                          onClick={() => void handleRemove(pairId)}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#76716A] opacity-0 transition-colors hover:bg-[#262422] hover:text-[#C96D61] focus-visible:opacity-100 group-hover:opacity-100 disabled:opacity-50"
                          title="Remove friend"
                          aria-label={`Remove ${other.displayName}`}
                        >
                          <UserMinus className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
