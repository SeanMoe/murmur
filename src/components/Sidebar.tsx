import {
  ArrowDownToLine,
  Check,
  Copy,
  HeadphoneOff,
  Headphones,
  Loader2,
  LogOut,
  MessageSquare,
  Mic,
  MicOff,
  Palette,
  Pencil,
  PhoneOff,
  Plus,
  SlidersHorizontal,
  User,
  Users,
  Volume2,
  X,
} from 'lucide-react';
import { useState } from 'react';
import { formatVoiceDuration } from '../lib/constants';
import type { AppTheme } from '../lib/theme';
import type { AppUpdaterState } from '../hooks/useAppUpdater';
import type { ActiveView, UserGroupIndex, UserProfile, VoicePeerRecord } from '../types/hearth';
import { Avatar } from './Avatar';
import { useContextMenu, type ContextMenuEntry } from './ContextMenu';

interface SidebarProps {
  profile: UserProfile;
  activeView: ActiveView;
  groups: UserGroupIndex[];
  dms: UserGroupIndex[];
  profilesMap: Record<string, UserProfile>;
  pendingIncomingCount: number;
  groupUnreadCounts: Record<string, number>;
  dmUnreadCounts: Record<string, number>;
  voiceActiveGroupId: string | null;
  voiceActiveGroupName: string;
  voiceJoining: boolean;
  voiceJoiningGroupName: string;
  voiceJoiningStage: string | null;
  voiceConnectionState: RTCPeerConnectionState | 'idle';
  voiceMuted: boolean;
  voiceDeafened: boolean;
  voiceElapsedSeconds: number;
  voicePeersByGroup: Record<string, VoicePeerRecord[]>;
  onSelectFriends: () => void;
  onSelectGroup: (groupId: string) => void;
  onOpenCreateGroup: () => void;
  onOpenEditProfile: () => void;
  onOpenVoiceSettings: () => void;
  onToggleMute: () => void;
  onToggleDeafen: () => void;
  onLeaveVoice: () => void;
  onJoinVoiceForGroup: (groupId: string, groupName: string) => void;
  onRequestRenameGroup: (groupId: string) => void;
  onRequestLeaveGroup: (groupId: string, groupName: string) => void;
  onStartGroupWithFriend: (friendUid: string) => void;
  onMarkGroupRead: (groupId: string) => void;
  onMarkDmRead: (groupId: string) => void;
  onSignOut: () => void;
  theme: AppTheme;
  onToggleTheme: () => void;
  updater?: AppUpdaterState;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export function Sidebar({
  profile,
  activeView,
  groups,
  dms,
  profilesMap,
  pendingIncomingCount,
  groupUnreadCounts,
  dmUnreadCounts,
  voiceActiveGroupId,
  voiceActiveGroupName,
  voiceJoining,
  voiceJoiningGroupName,
  voiceJoiningStage,
  voiceConnectionState,
  voiceMuted,
  voiceDeafened,
  voiceElapsedSeconds,
  voicePeersByGroup,
  onSelectFriends,
  onSelectGroup,
  onOpenCreateGroup,
  onOpenEditProfile,
  onOpenVoiceSettings,
  onToggleMute,
  onToggleDeafen,
  onLeaveVoice,
  onJoinVoiceForGroup,
  onRequestRenameGroup,
  onRequestLeaveGroup,
  onStartGroupWithFriend,
  onMarkGroupRead,
  onMarkDmRead,
  onSignOut,
  theme,
  onToggleTheme,
  updater,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const [copiedCode, setCopiedCode] = useState(false);
  const { openMenu } = useContextMenu();

  const copyText = (text: string) => {
    void navigator.clipboard?.writeText(text).catch(() => undefined);
  };

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(profile.friendCode);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const sidebarContent = (
    <aside className="flex h-full w-[264px] shrink-0 flex-col border-r border-[rgba(255,248,240,0.08)] bg-[#1E1C1A] text-[#EAE6E1]">
      {/* Brand Header */}
      <div className="flex h-14 shrink-0 items-center justify-between border-b border-[rgba(255,248,240,0.08)] px-4">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-display text-lg font-semibold tracking-tight text-[#EAE6E1] whitespace-nowrap shrink-0">
            Murmur
          </span>
          {updater?.currentVersion && (
            <button
              type="button"
              onClick={() => void updater.checkNow()}
              disabled={updater.status === 'checking'}
              className="rounded px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[#76716A] transition-colors hover:bg-[#262422] hover:text-[#EAE6E1] disabled:opacity-60"
              title={
                updater.status === 'checking'
                  ? 'Checking for updates…'
                  : updater.status === 'up-to-date'
                    ? 'You are on the latest version'
                    : 'Click to check for updates'
              }
            >
              {updater.status === 'checking'
                ? '…'
                : updater.status === 'up-to-date'
                  ? 'latest'
                  : `v${updater.currentVersion}`}
            </button>
          )}
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onToggleTheme}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-[#9E9890] transition-colors hover:bg-[#262422] hover:text-[#EAE6E1]"
            aria-label={`Switch color scheme (current: ${theme === 'midnight' ? 'Midnight' : 'Hearth'})`}
            title={`Color scheme: ${theme === 'midnight' ? 'Midnight' : 'Hearth'} — click to switch`}
          >
            <Palette className="h-3.5 w-3.5 shrink-0" />
            <span>{theme === 'midnight' ? 'Midnight' : 'Hearth'}</span>
          </button>
          <button
            type="button"
            onClick={onCloseMobile}
            className="rounded-lg p-1.5 text-[#9E9890] transition-colors hover:bg-[#262422] hover:text-[#EAE6E1] lg:hidden"
            aria-label="Close navigation"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Primary Navigation & Lists */}
      <nav className="hearth-scroll flex-1 overflow-y-auto px-2.5 py-3" aria-label="Workspace">
        <button
          type="button"
          onClick={() => {
            onSelectFriends();
            onCloseMobile();
          }}
          className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
            activeView.kind === 'friends'
              ? 'bg-[#262422] text-[#EAE6E1]'
              : 'text-[#9E9890] hover:bg-[#262422]/70 hover:text-[#EAE6E1]'
          }`}
        >
          <span className="flex items-center gap-2.5">
            <Users className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Friends</span>
          </span>
          {pendingIncomingCount > 0 && (
            <span className="font-mono text-xs tabular-nums text-[#7B8FA1]">
              {pendingIncomingCount}
            </span>
          )}
        </button>

        {/* Named Group Chats */}
        <div className="mt-5">
          <div className="flex items-center justify-between px-2.5 pb-1.5">
            <span className="text-xs font-medium text-[#76716A]">Groups</span>
            <button
              type="button"
              onClick={onOpenCreateGroup}
              className="rounded-md p-1 text-[#9E9890] transition-colors hover:bg-[#262422] hover:text-[#EAE6E1]"
              aria-label="Create new group"
              title="New group"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>

          {groups.length === 0 ? (
            <button
              type="button"
              onClick={onOpenCreateGroup}
              className="mt-0.5 flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-[#76716A] transition-colors hover:bg-[#262422]/60 hover:text-[#9E9890]"
            >
              <Plus className="h-3.5 w-3.5 shrink-0" />
              <span>Start your first group</span>
            </button>
          ) : (
            <ul className="space-y-0.5">
              {groups.map((group) => {
                const isActive = activeView.kind === 'group' && activeView.groupId === group.groupId;
                const isVoiceHere = voiceActiveGroupId === group.groupId;
                const voicePeers = voicePeersByGroup[group.groupId] || [];
                const voiceCount = voicePeers.length;
                const unreadCount = groupUnreadCounts[group.groupId] || 0;
                return (
                  <li key={group.groupId}>
                    <button
                      type="button"
                      onClick={() => {
                        onMarkGroupRead(group.groupId);
                        onSelectGroup(group.groupId);
                        onCloseMobile();
                      }}
                      onContextMenu={(e) => {
                        const items: ContextMenuEntry[] = [
                          isVoiceHere
                            ? {
                                label: 'Leave voice',
                                icon: <PhoneOff className="h-3.5 w-3.5" />,
                                danger: true,
                                onSelect: onLeaveVoice,
                              }
                            : {
                                label: voiceActiveGroupId ? 'Switch voice' : 'Join voice',
                                icon: <Volume2 className="h-3.5 w-3.5" />,
                                onSelect: () => onJoinVoiceForGroup(group.groupId, group.name),
                              },
                        ];
                        if (!isActive) {
                          items.push({
                            label: 'Open chat',
                            icon: <MessageSquare className="h-3.5 w-3.5" />,
                            onSelect: () => {
                              onMarkGroupRead(group.groupId);
                              onSelectGroup(group.groupId);
                              onCloseMobile();
                            },
                          });
                        }
                        if (unreadCount > 0) {
                          items.push({
                            label: 'Mark as read',
                            icon: <Check className="h-3.5 w-3.5" />,
                            onSelect: () => onMarkGroupRead(group.groupId),
                          });
                        }
                        items.push(
                          { type: 'separator' },
                          {
                            label: 'Rename group',
                            icon: <Pencil className="h-3.5 w-3.5" />,
                            onSelect: () => {
                              onRequestRenameGroup(group.groupId);
                              onCloseMobile();
                            },
                          },
                          {
                            label: 'Leave group',
                            icon: <LogOut className="h-3.5 w-3.5" />,
                            danger: true,
                            onSelect: () => onRequestLeaveGroup(group.groupId, group.name),
                          },
                        );
                        openMenu(e, items);
                      }}
                      className={`group flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors ${
                        isActive
                          ? 'bg-[#262422] text-[#EAE6E1]'
                          : unreadCount > 0
                            ? 'text-[#EAE6E1] hover:bg-[#262422]/70'
                            : 'text-[#9E9890] hover:bg-[#262422]/70 hover:text-[#EAE6E1]'
                      }`}
                    >
                      <span className="min-w-0 flex-1">
                        <span
                          className={`block truncate text-sm ${
                            unreadCount > 0 && !isActive ? 'font-semibold' : 'font-medium'
                          }`}
                        >
                          {group.name}
                        </span>
                        {group.lastMessagePreview && (
                          <span className="block truncate text-[11px] text-[#76716A]">
                            {group.lastMessagePreview}
                          </span>
                        )}
                      </span>
                      {(voiceCount > 0 || unreadCount > 0) && (
                        <span className="flex shrink-0 items-center gap-1.5">
                          {voiceCount > 0 && (
                            <span
                              className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] tabular-nums text-[#6E9E87]"
                              title={`${voiceCount} in voice`}
                            >
                              <Volume2 className="h-3 w-3" aria-hidden="true" />
                              <span>{voiceCount}</span>
                            </span>
                          )}
                          {unreadCount > 0 && (
                            <span
                              className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-[#7B8FA1] px-1.5 font-mono text-[11px] font-semibold leading-none tabular-nums text-[#161514]"
                              aria-label={`${unreadCount >= 25 ? '25 or more' : unreadCount} unread messages`}
                            >
                              {unreadCount >= 25 ? '25+' : unreadCount}
                            </span>
                          )}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Direct Messages */}
        <div className="mt-5">
          {(() => {
            const totalDmUnread = Object.values(dmUnreadCounts).reduce((sum, n) => sum + n, 0);
            return (
              <div className="flex items-center justify-between px-2.5 pb-1.5">
                <span className="text-xs font-medium text-[#76716A]">Direct messages</span>
                {totalDmUnread > 0 && (
                  <span
                    className="font-mono text-[11px] font-semibold tabular-nums text-[#7B8FA1]"
                    title={`${totalDmUnread} unread direct ${totalDmUnread === 1 ? 'message' : 'messages'}`}
                  >
                    {totalDmUnread > 99 ? '99+' : totalDmUnread}
                  </span>
                )}
              </div>
            );
          })()}

          {dms.length === 0 ? (
            <p className="px-2.5 py-1.5 text-xs text-[#76716A]">
              Message a friend from Friends
            </p>
          ) : (
            <ul className="space-y-0.5">
              {dms.map((dm) => {
                const isActive = activeView.kind === 'group' && activeView.groupId === dm.groupId;
                const isVoiceHere = voiceActiveGroupId === dm.groupId;
                const otherProfile = profilesMap[dm.otherUid];
                const label = otherProfile?.displayName || dm.name;
                const voiceCount = (voicePeersByGroup[dm.groupId] || []).length;
                const unreadCount = dmUnreadCounts[dm.groupId] || 0;
                const previewTitle =
                  dm.lastMessagePreview && dm.lastMessagePreview !== 'Direct chat ready'
                    ? dm.lastMessagePreview
                    : undefined;
                return (
                  <li key={dm.groupId}>
                    <button
                      type="button"
                      title={previewTitle}
                      onClick={() => {
                        onMarkDmRead(dm.groupId);
                        onSelectGroup(dm.groupId);
                        onCloseMobile();
                      }}
                      onContextMenu={(e) => {
                        const items: ContextMenuEntry[] = [
                          isVoiceHere
                            ? {
                                label: 'Leave voice',
                                icon: <PhoneOff className="h-3.5 w-3.5" />,
                                danger: true,
                                onSelect: onLeaveVoice,
                              }
                            : {
                                label: voiceActiveGroupId ? 'Switch voice' : 'Join voice',
                                icon: <Volume2 className="h-3.5 w-3.5" />,
                                onSelect: () => onJoinVoiceForGroup(dm.groupId, label),
                              },
                        ];
                        if (!isActive) {
                          items.push({
                            label: 'Open chat',
                            icon: <MessageSquare className="h-3.5 w-3.5" />,
                            onSelect: () => {
                              onMarkDmRead(dm.groupId);
                              onSelectGroup(dm.groupId);
                              onCloseMobile();
                            },
                          });
                        }
                        if (unreadCount > 0) {
                          items.push({
                            label: 'Mark as read',
                            icon: <Check className="h-3.5 w-3.5" />,
                            onSelect: () => onMarkDmRead(dm.groupId),
                          });
                        }
                        if (dm.otherUid) {
                          items.push({ type: 'separator' });
                          if (otherProfile?.friendCode && otherProfile.friendCode !== '—') {
                            items.push({
                              label: 'Copy friend code',
                              icon: <Copy className="h-3.5 w-3.5" />,
                              onSelect: () => copyText(otherProfile.friendCode),
                            });
                          }
                          items.push({
                            label: `Start group with ${label}`,
                            icon: <Plus className="h-3.5 w-3.5" />,
                            onSelect: () => onStartGroupWithFriend(dm.otherUid),
                          });
                        }
                        openMenu(e, items);
                      }}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                        isActive
                          ? 'bg-[#262422] text-[#EAE6E1]'
                          : unreadCount > 0
                            ? 'text-[#EAE6E1] hover:bg-[#262422]/70'
                            : 'text-[#9E9890] hover:bg-[#262422]/70 hover:text-[#EAE6E1]'
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <Avatar name={label} photoURL={otherProfile?.photoURL} size="xs" />
                        <span
                          className={`truncate text-sm ${
                            unreadCount > 0 && !isActive ? 'font-semibold' : 'font-medium'
                          }`}
                        >
                          {label}
                        </span>
                      </span>
                      {(voiceCount > 0 || unreadCount > 0) && (
                        <span className="flex shrink-0 items-center gap-1.5">
                          {voiceCount > 0 && (
                            <span
                              className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] tabular-nums text-[#6E9E87]"
                              title={`${voiceCount} in voice`}
                            >
                              <Volume2 className="h-3 w-3" aria-hidden="true" />
                            </span>
                          )}
                          {unreadCount > 0 && (
                            <span
                              className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-[#7B8FA1] px-1.5 font-mono text-[11px] font-semibold leading-none tabular-nums text-[#161514]"
                              aria-label={`${unreadCount >= 25 ? '25 or more' : unreadCount} unread messages`}
                            >
                              {unreadCount >= 25 ? '25+' : unreadCount}
                            </span>
                          )}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </nav>

      {/* Docked Connecting Voice Bar (visible while establishing SFU connection) */}
      {voiceJoining && !voiceActiveGroupId && (
        <div className="shrink-0 border-t border-[rgba(255,248,240,0.08)] bg-[#191816] px-3 py-2.5">
          <div className="flex items-center gap-2">
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#7B8FA1]" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <span className="block truncate text-xs font-medium text-[#EAE6E1]">
                {voiceJoiningStage || 'Connecting to voice…'}
              </span>
              {voiceJoiningGroupName && (
                <span className="mt-0.5 block truncate text-[11px] text-[#9E9890]">
                  {voiceJoiningGroupName}
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Docked Active Voice Bar (only visible while connected) */}
      {voiceActiveGroupId && (
        <div
          className="shrink-0 border-t border-[rgba(255,248,240,0.08)] bg-[#191816] px-3 py-2.5"
          onContextMenu={(e) => {
            openMenu(e, [
              {
                label: `Go to ${voiceActiveGroupName}`,
                icon: <MessageSquare className="h-3.5 w-3.5" />,
                onSelect: () => {
                  onSelectGroup(voiceActiveGroupId);
                  onCloseMobile();
                },
              },
              { type: 'separator' },
              {
                label: voiceMuted ? 'Unmute microphone' : 'Mute microphone',
                icon: voiceMuted ? <Mic className="h-3.5 w-3.5" /> : <MicOff className="h-3.5 w-3.5" />,
                shortcut: 'M',
                onSelect: onToggleMute,
              },
              {
                label: voiceDeafened ? 'Undeafen audio' : 'Deafen audio',
                icon: voiceDeafened ? (
                  <Headphones className="h-3.5 w-3.5" />
                ) : (
                  <HeadphoneOff className="h-3.5 w-3.5" />
                ),
                shortcut: 'D',
                onSelect: onToggleDeafen,
              },
              {
                label: 'Voice settings',
                icon: <SlidersHorizontal className="h-3.5 w-3.5" />,
                onSelect: onOpenVoiceSettings,
              },
              { type: 'separator' },
              {
                label: 'Leave voice',
                icon: <PhoneOff className="h-3.5 w-3.5" />,
                danger: true,
                onSelect: onLeaveVoice,
              },
            ]);
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => {
                onSelectGroup(voiceActiveGroupId);
                onCloseMobile();
              }}
              className="min-w-0 flex-1 text-left"
            >
              <span className="flex items-center gap-1.5 text-xs font-medium text-[#6E9E87]">
                {voiceConnectionState === 'connecting' || voiceConnectionState === 'new' ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#7B8FA1]" aria-hidden="true" />
                    <span className="truncate text-[#7B8FA1]">Linking…</span>
                  </>
                ) : (
                  <>
                    <Volume2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="truncate">In voice</span>
                    <span aria-hidden="true" className="text-[#76716A]">
                      ·
                    </span>
                    <span className="font-mono text-[11px] tabular-nums text-[#9E9890]">
                      {formatVoiceDuration(voiceElapsedSeconds)}
                    </span>
                  </>
                )}
              </span>
              <span className="mt-0.5 block truncate text-xs text-[#9E9890]">
                {voiceActiveGroupName}
              </span>
            </button>
            <div className="flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                onClick={onOpenVoiceSettings}
                className="rounded-lg p-1.5 text-[#9E9890] transition-colors hover:bg-[#262422] hover:text-[#EAE6E1]"
                aria-label="Voice settings"
                title="Voice settings"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={onLeaveVoice}
                className="rounded-lg p-1.5 text-[#C96D61] transition-colors hover:bg-[#C96D61]/15"
                aria-label="Leave voice"
                title="Leave voice"
              >
                <PhoneOff className="h-4 w-4" />
              </button>
            </div>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={onToggleMute}
              className={`flex h-8 items-center justify-center gap-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                voiceMuted
                  ? 'bg-[#C96D61]/15 text-[#C96D61] hover:bg-[#C96D61]/25'
                  : 'bg-[#262422] text-[#EAE6E1] hover:bg-[#2D2A27]'
              }`}
              title="Toggle mute (M)"
            >
              {voiceMuted ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
              <span>{voiceMuted ? 'Muted' : 'Mute'}</span>
            </button>
            <button
              type="button"
              onClick={onToggleDeafen}
              className={`flex h-8 items-center justify-center gap-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                voiceDeafened
                  ? 'bg-[#C96D61]/15 text-[#C96D61] hover:bg-[#C96D61]/25'
                  : 'bg-[#262422] text-[#EAE6E1] hover:bg-[#2D2A27]'
              }`}
              title="Toggle deafen (D)"
            >
              {voiceDeafened ? (
                <HeadphoneOff className="h-3.5 w-3.5" />
              ) : (
                <Headphones className="h-3.5 w-3.5" />
              )}
              <span>{voiceDeafened ? 'Deafened' : 'Deafen'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Desktop Auto-Update Banner (only visible when a newer GitHub Release exists) */}
      {updater && updater.availableVersion && !updater.dismissed && (
        <div className="shrink-0 border-t border-[rgba(255,248,240,0.08)] bg-[#191816] px-3 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-[#EAE6E1]">
              <ArrowDownToLine className="h-3.5 w-3.5 shrink-0 text-[#6E9E87]" aria-hidden="true" />
              <span className="truncate">
                {updater.status === 'downloading'
                  ? updater.progressPercent !== null
                    ? `Updating ${updater.progressPercent}%…`
                    : 'Downloading update…'
                  : updater.status === 'installing'
                    ? 'Installing update…'
                    : `Update v${updater.availableVersion}`}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {(updater.status === 'available' || updater.status === 'error') && (
                <>
                  <button
                    type="button"
                    onClick={() => void updater.installUpdate()}
                    className="rounded-md bg-[#6E9E87]/20 px-2 py-0.5 text-[11px] font-medium text-[#8EC2A8] transition-colors hover:bg-[#6E9E87]/30 whitespace-nowrap"
                  >
                    {updater.status === 'error' ? 'Retry' : 'Install'}
                  </button>
                  <button
                    type="button"
                    onClick={updater.dismiss}
                    className="rounded-md p-0.5 text-[#76716A] transition-colors hover:bg-[#262422] hover:text-[#EAE6E1]"
                    aria-label="Dismiss update notification"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </>
              )}
            </div>
          </div>
          {updater.status === 'downloading' && updater.progressPercent !== null && (
            <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-[#262422]">
              <div
                className="h-full bg-[#6E9E87] transition-[width] duration-150"
                style={{ width: `${updater.progressPercent}%` }}
              />
            </div>
          )}
          {updater.error && (
            <p className="mt-1 truncate text-[11px] text-[#C96D61]" title={updater.error}>
              {updater.error}
            </p>
          )}
        </div>
      )}

      {/* User Account Footer */}
      <div
        className="flex shrink-0 items-center justify-between gap-2 border-t border-[rgba(255,248,240,0.08)] px-3 py-2.5"
        onContextMenu={(e) => {
          openMenu(e, [
            {
              label: 'Edit profile',
              icon: <User className="h-3.5 w-3.5" />,
              onSelect: onOpenEditProfile,
            },
            {
              label: 'Copy friend code',
              icon: <Copy className="h-3.5 w-3.5" />,
              onSelect: () => void handleCopyCode(),
            },
            {
              label: 'Voice settings',
              icon: <SlidersHorizontal className="h-3.5 w-3.5" />,
              onSelect: onOpenVoiceSettings,
            },
            {
              label: `Switch to ${theme === 'midnight' ? 'Hearth' : 'Midnight'} theme`,
              icon: <Palette className="h-3.5 w-3.5" />,
              onSelect: onToggleTheme,
            },
            { type: 'separator' },
            {
              label: 'Sign out',
              icon: <LogOut className="h-3.5 w-3.5" />,
              danger: true,
              onSelect: onSignOut,
            },
          ]);
        }}
      >
        <button
          type="button"
          onClick={onOpenEditProfile}
          className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg p-1 text-left transition-colors hover:bg-[#262422]"
          title="Edit profile"
        >
          <Avatar name={profile.displayName} photoURL={profile.photoURL} size="sm" />
          <span className="min-w-0">
            <span className="block truncate text-sm font-medium text-[#EAE6E1]">
              {profile.displayName}
            </span>
            <span className="block truncate font-mono text-[11px] tabular-nums text-[#76716A]">
              {profile.friendCode}
            </span>
          </span>
        </button>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={onOpenVoiceSettings}
            className="rounded-lg p-1.5 text-[#9E9890] transition-colors hover:bg-[#262422] hover:text-[#EAE6E1]"
            aria-label="Voice settings"
            title="Voice settings"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void handleCopyCode()}
            className="rounded-lg p-1.5 text-[#9E9890] transition-colors hover:bg-[#262422] hover:text-[#EAE6E1]"
            aria-label="Copy friend code"
            title={copiedCode ? 'Copied friend code' : 'Copy friend code'}
          >
            {copiedCode ? (
              <Check className="h-3.5 w-3.5 text-[#6E9E87]" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
          </button>
          <button
            type="button"
            onClick={onSignOut}
            className="rounded-lg p-1.5 text-[#9E9890] transition-colors hover:bg-[#262422] hover:text-[#EAE6E1]"
            aria-label="Sign out"
            title="Sign out"
          >
            <LogOut className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </aside>
  );

  return (
    <>
      <div className="hidden h-full lg:flex">{sidebarContent}</div>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-[1px]"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <div className="relative z-10 h-full">{sidebarContent}</div>
        </div>
      )}
    </>
  );
}
