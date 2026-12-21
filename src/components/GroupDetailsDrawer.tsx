import {
  Check,
  Clock,
  Copy,
  LogOut,
  MessageSquare,
  Pencil,
  Plus,
  User,
  UserPlus,
  Volume2,
  X,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { pairIdFor, SCHEMA_LIMITS } from '../lib/constants';
import type { FriendshipRecord, GroupRecord, UserProfile } from '../types/hearth';
import { Avatar } from './Avatar';
import { useContextMenu, type ContextMenuEntry } from './ContextMenu';

interface GroupDetailsDrawerProps {
  open: boolean;
  currentUserUid: string;
  group: GroupRecord;
  members: UserProfile[];
  friends: UserProfile[];
  friendships: FriendshipRecord[];
  voicePeerUids: Set<string>;
  onClose: () => void;
  onRename: (nextName: string) => Promise<void>;
  onAddFriend: (friendUid: string) => Promise<void>;
  onLeaveGroup: () => Promise<void>;
  onMessageMember: (member: UserProfile) => void;
  onStartGroupWithMember: (memberUid: string) => void;
  onSendFriendRequestToMember: (member: UserProfile) => void;
  onAcceptFriendRequest: (pairId: string, memberName: string) => void;
  onOpenEditProfile: () => void;
}

export function GroupDetailsDrawer({
  open,
  currentUserUid,
  group,
  members,
  friends,
  friendships,
  voicePeerUids,
  onClose,
  onRename,
  onAddFriend,
  onLeaveGroup,
  onMessageMember,
  onStartGroupWithMember,
  onSendFriendRequestToMember,
  onAcceptFriendRequest,
  onOpenEditProfile,
}: GroupDetailsDrawerProps) {
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState(group.name);
  const [saving, setSaving] = useState(false);
  const [addingUid, setAddingUid] = useState<string | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const { openMenu } = useContextMenu();

  if (!open) return null;

  const memberUidSet = new Set(members.map((m) => m.uid));
  const addableFriends = friends.filter((f) => !memberUidSet.has(f.uid));

  const handleRenameSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = draftName.trim();
    if (!trimmed || trimmed === group.name) {
      setEditingName(false);
      setDraftName(group.name);
      return;
    }
    setSaving(true);
    try {
      await onRename(trimmed);
      setEditingName(false);
    } finally {
      setSaving(false);
    }
  };

  const handleAdd = async (uid: string) => {
    setAddingUid(uid);
    try {
      await onAddFriend(uid);
    } finally {
      setAddingUid(null);
    }
  };

  return (
    <aside
      className="flex h-full w-[268px] shrink-0 flex-col border-l border-[rgba(255,248,240,0.08)] bg-[#1E1C1A] text-[#EAE6E1]"
      aria-label="Group details"
    >
      <div className="flex h-14 shrink-0 items-center justify-between border-b border-[rgba(255,248,240,0.08)] px-4">
        <span className="text-sm font-semibold text-[#EAE6E1]">
          {group.isDm ? 'Chat details' : 'Group details'}
        </span>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1.5 text-[#9E9890] transition-colors hover:bg-[#262422] hover:text-[#EAE6E1]"
          aria-label="Close details"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="hearth-scroll flex-1 overflow-y-auto px-4 py-5 space-y-6">
        {/* Group Name / Rename */}
        {!group.isDm && (
          <section>
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-[#76716A]">Group name</span>
              {!editingName && (
                <button
                  type="button"
                  onClick={() => {
                    setDraftName(group.name);
                    setEditingName(true);
                  }}
                  className="inline-flex items-center gap-1 text-xs text-[#9E9890] transition-colors hover:text-[#EAE6E1]"
                >
                  <Pencil className="h-3 w-3" />
                  <span>Rename</span>
                </button>
              )}
            </div>

            {editingName ? (
              <form onSubmit={(e) => void handleRenameSubmit(e)} className="mt-2 space-y-2">
                <input
                  type="text"
                  autoFocus
                  maxLength={SCHEMA_LIMITS.GROUP_NAME_MAX}
                  value={draftName}
                  onChange={(e) => setDraftName(e.target.value)}
                  className="h-9 w-full rounded-lg border border-[rgba(255,248,240,0.12)] bg-[#161514] px-2.5 text-sm text-[#EAE6E1] outline-none focus:border-[#7B8FA1]"
                />
                <div className="flex items-center gap-1.5">
                  <button
                    type="submit"
                    disabled={saving || !draftName.trim()}
                    className="rounded-md bg-[#7B8FA1] px-3 py-1 text-xs font-medium text-[#161514] hover:bg-[#90A4B6] disabled:opacity-50"
                  >
                    {saving ? 'Saving…' : 'Save'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingName(false);
                      setDraftName(group.name);
                    }}
                    className="rounded-md px-2.5 py-1 text-xs text-[#9E9890] hover:bg-[#262422] hover:text-[#EAE6E1]"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            ) : (
              <p className="mt-1.5 text-sm font-medium text-[#EAE6E1]">{group.name}</p>
            )}
          </section>
        )}

        {/* Always-Open Voice Note */}
        <section className="rounded-lg bg-[#161514] p-3">
          <div className="flex items-center gap-2 text-xs font-medium text-[#6E9E87]">
            <Volume2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Always-open voice room</span>
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-[#9E9890]">
            Always available to everyone in this chat—drop in or leave anytime without interrupting
            the group.
          </p>
        </section>

        {/* Members List */}
        <section>
          <div className="text-xs font-medium text-[#76716A]">
            Members · <span className="font-mono tabular-nums">{members.length}</span>
          </div>
          <ul className="mt-2 space-y-1">
            {members.map((member) => {
              const inVoice = voicePeerUids.has(member.uid);
              const isMe = member.uid === currentUserUid;
              const pairId = pairIdFor(currentUserUid, member.uid);
              const friendship = friendships.find((f) => f.pairId === pairId);
              const isAcceptedFriend = friendship?.status === 'accepted';
              const isIncomingRequest =
                friendship?.status === 'pending' && friendship.recipientId === currentUserUid;
              const isOutgoingRequest =
                friendship?.status === 'pending' && friendship.requesterId === currentUserUid;
              const hasFriendCode = Boolean(member.friendCode && member.friendCode !== '—');

              return (
                <li
                  key={member.uid}
                  onContextMenu={(e) => {
                    const items: ContextMenuEntry[] = isMe
                      ? [
                          {
                            label: 'Edit profile',
                            icon: <User className="h-3.5 w-3.5" />,
                            onSelect: onOpenEditProfile,
                          },
                          ...(hasFriendCode
                            ? [
                                {
                                  label: 'Copy my friend code',
                                  icon: <Copy className="h-3.5 w-3.5" />,
                                  onSelect: () => {
                                    void navigator.clipboard
                                      ?.writeText(member.friendCode)
                                      .catch(() => undefined);
                                  },
                                },
                              ]
                            : []),
                        ]
                      : [
                          ...(isAcceptedFriend
                            ? [
                                {
                                  label: 'Message',
                                  icon: <MessageSquare className="h-3.5 w-3.5" />,
                                  onSelect: () => onMessageMember(member),
                                },
                                {
                                  label: `Start group with ${member.displayName}`,
                                  icon: <Plus className="h-3.5 w-3.5" />,
                                  onSelect: () => onStartGroupWithMember(member.uid),
                                },
                              ]
                            : isIncomingRequest
                              ? [
                                  {
                                    label: 'Accept friend request',
                                    icon: <Check className="h-3.5 w-3.5" />,
                                    onSelect: () => onAcceptFriendRequest(pairId, member.displayName),
                                  },
                                ]
                              : isOutgoingRequest
                                ? [
                                    {
                                      label: 'Friend request pending',
                                      icon: <Clock className="h-3.5 w-3.5" />,
                                      disabled: true,
                                      onSelect: () => undefined,
                                    },
                                  ]
                                : hasFriendCode
                                  ? [
                                      {
                                        label: 'Add friend',
                                        icon: <UserPlus className="h-3.5 w-3.5" />,
                                        onSelect: () => onSendFriendRequestToMember(member),
                                      },
                                    ]
                                  : []),
                          ...(hasFriendCode
                            ? [
                                { type: 'separator' as const },
                                {
                                  label: 'Copy friend code',
                                  icon: <Copy className="h-3.5 w-3.5" />,
                                  onSelect: () => {
                                    void navigator.clipboard
                                      ?.writeText(member.friendCode)
                                      .catch(() => undefined);
                                  },
                                },
                              ]
                            : []),
                        ];
                    openMenu(e, items);
                  }}
                  className="flex items-center justify-between gap-2 rounded-lg px-1.5 py-1.5 transition-colors hover:bg-[#262422]/60"
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Avatar name={member.displayName} photoURL={member.photoURL} size="sm" />
                    <span className="truncate text-sm text-[#EAE6E1]">{member.displayName}</span>
                  </span>
                  {inVoice && (
                    <span
                      className="inline-flex shrink-0 items-center gap-1 text-[11px] text-[#6E9E87]"
                      title="In voice"
                    >
                      <Volume2 className="h-3 w-3" />
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </section>

        {/* Add Friends to Named Group */}
        {!group.isDm && addableFriends.length > 0 && (
          <section className="border-t border-[rgba(255,248,240,0.08)] pt-5">
            <div className="text-xs font-medium text-[#76716A]">Add friends</div>
            <ul className="mt-2 space-y-1">
              {addableFriends.map((friend) => (
                <li
                  key={friend.uid}
                  className="flex items-center justify-between gap-2 rounded-lg px-1.5 py-1.5"
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Avatar name={friend.displayName} photoURL={friend.photoURL} size="xs" />
                    <span className="truncate text-sm text-[#EAE6E1]">{friend.displayName}</span>
                  </span>
                  <button
                    type="button"
                    disabled={addingUid === friend.uid}
                    onClick={() => void handleAdd(friend.uid)}
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[#262422] text-[#EAE6E1] transition-colors hover:bg-[#7B8FA1] hover:text-[#161514] disabled:opacity-50"
                    title={`Add ${friend.displayName}`}
                    aria-label={`Add ${friend.displayName}`}
                  >
                    <UserPlus className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

      {/* Leave Group Action */}
      {!group.isDm && (
        <div className="shrink-0 border-t border-[rgba(255,248,240,0.08)] p-4">
          {confirmLeave ? (
            <div className="space-y-2">
              <p className="text-xs text-[#9E9890]">Leave “{group.name}”?</p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void onLeaveGroup()}
                  className="flex-1 rounded-lg bg-[#C96D61] px-3 py-1.5 text-xs font-medium text-[#161514] hover:opacity-90"
                >
                  Leave
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmLeave(false)}
                  className="rounded-lg bg-[#262422] px-3 py-1.5 text-xs text-[#EAE6E1] hover:bg-[#2D2A27]"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmLeave(true)}
              className="flex w-full items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-medium text-[#C96D61] transition-colors hover:bg-[#C96D61]/10"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Leave group</span>
            </button>
          )}
        </div>
      )}
    </aside>
  );
}
