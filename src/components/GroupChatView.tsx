import {
  Check,
  Copy,
  ExternalLink,
  HeadphoneOff,
  Headphones,
  Link2,
  Loader2,
  Lock,
  LogOut,
  Menu,
  Mic,
  MicOff,
  MonitorOff,
  MonitorUp,
  PanelRight,
  Pencil,
  PhoneOff,
  Reply,
  Send,
  SlidersHorizontal,
  SmilePlus,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import {
  EMOJI_MAP,
  formatDayLabel,
  formatTime,
  formatVoiceDuration,
  REACTION_OPTIONS,
  SCHEMA_LIMITS,
  type EmojiKey,
} from '../lib/constants';
import type {
  FriendshipRecord,
  GroupRecord,
  MessageRecord,
  ReactionRecord,
  UserProfile,
  VoicePeerRecord,
} from '../types/hearth';
import { formatKeyCode, type VoiceInputMode } from '../types/voiceSettings';
import type { RemoteScreenStream } from '../hooks/useVoiceRoom';
import { renderLinkedText } from '../lib/linkify';
import type { ScreenShareMeta } from '../lib/realtimeClient';
import { openExternalUrl } from '../lib/tauri';
import type { LiveStreamStats, ScreenShareOptions } from '../lib/videoEncoder';
import { Avatar } from './Avatar';
import { useContextMenu, type ContextMenuEntry } from './ContextMenu';
import { GroupDetailsDrawer } from './GroupDetailsDrawer';
import { ScreenShareModal } from './ScreenShareModal';
import { StreamStage } from './StreamStage';

interface GroupChatViewProps {
  currentUser: UserProfile;
  group: GroupRecord;
  displayTitle: string;
  members: UserProfile[];
  friends: UserProfile[];
  friendships: FriendshipRecord[];
  messages: MessageRecord[];
  reactions: ReactionRecord[];
  loadingMessages: boolean;
  isEncrypted?: boolean;
  voicePeers: VoicePeerRecord[];
  voiceSpeakingMap: Record<string, boolean>;
  isInThisVoiceRoom: boolean;
  isInAnotherVoiceRoom: boolean;
  voiceJoining: boolean;
  voiceJoiningGroupId: string | null;
  voiceJoiningStage: string | null;
  voiceConnectionState: RTCPeerConnectionState | 'idle';
  voiceMuted: boolean;
  voiceDeafened: boolean;
  voiceElapsedSeconds: number;
  voiceInputMode: VoiceInputMode;
  voicePttKey: string;
  voicePttActive: boolean;
  voiceError: string | null;
  voiceOutputDeviceId: string;
  voiceUsingTurnRelay: boolean;
  screenSharing: boolean;
  startingScreenShare: boolean;
  localScreenStream: MediaStream | null;
  localStreamStats: LiveStreamStats | null;
  localStreamMeta: ScreenShareMeta | null;
  availableStreams: RemoteScreenStream[];
  watchingUid: string | null;
  watchedStream: MediaStream | null;
  streamVolume: number;
  streamMuted: boolean;
  detailsOpen: boolean;
  pendingRenameGroupId?: string | null;
  onClearPendingRename: () => void;
  onRequestLeaveGroup: () => void;
  onToggleDetails: () => void;
  onOpenMobileMenu: () => void;
  onOpenVoiceSettings: () => void;
  onOpenEditProfile: () => void;
  onMessageMember: (member: UserProfile) => void;
  onStartGroupWithMember: (memberUid: string) => void;
  onSendFriendRequestToMember: (member: UserProfile) => void;
  onAcceptFriendRequest: (pairId: string, memberName: string) => void;
  onRenameGroup: (nextName: string) => Promise<void>;
  onAddFriendToGroup: (friendUid: string) => Promise<void>;
  onLeaveGroup: () => Promise<void>;
  onSendMessage: (body: string) => Promise<void>;
  onEditMessage: (messageId: string, body: string) => Promise<void>;
  onDeleteMessage: (messageId: string) => Promise<void>;
  onToggleReaction: (
    messageId: string,
    emojiKey: EmojiKey,
    currentlyActive: boolean,
  ) => Promise<void>;
  onJoinVoice: () => Promise<void>;
  onLeaveVoice: () => Promise<void>;
  onToggleMute: () => Promise<void>;
  onToggleDeafen: () => Promise<void>;
  onClearVoiceError: () => void;
  onStartScreenShare: (options: ScreenShareOptions) => Promise<void>;
  onStopScreenShare: () => Promise<void>;
  onWatchStream: (streamerUid: string) => Promise<void>;
  onStopWatchingStream: () => Promise<void>;
  onSetStreamVolume: (vol: number) => void;
  onSetStreamMuted: (muted: boolean) => void;
}

export function GroupChatView({
  currentUser,
  group,
  displayTitle,
  members,
  friends,
  friendships,
  messages,
  reactions,
  loadingMessages,
  isEncrypted = false,
  voicePeers,
  voiceSpeakingMap,
  isInThisVoiceRoom,
  isInAnotherVoiceRoom,
  voiceJoining,
  voiceJoiningGroupId,
  voiceJoiningStage,
  voiceConnectionState,
  voiceMuted,
  voiceDeafened,
  voiceElapsedSeconds,
  voiceInputMode,
  voicePttKey,
  voicePttActive,
  voiceError,
  voiceOutputDeviceId,
  voiceUsingTurnRelay,
  screenSharing,
  startingScreenShare,
  localScreenStream,
  localStreamStats,
  localStreamMeta,
  availableStreams,
  watchingUid,
  watchedStream,
  streamVolume,
  streamMuted,
  detailsOpen,
  pendingRenameGroupId,
  onClearPendingRename,
  onRequestLeaveGroup,
  onToggleDetails,
  onOpenMobileMenu,
  onOpenVoiceSettings,
  onOpenEditProfile,
  onMessageMember,
  onStartGroupWithMember,
  onSendFriendRequestToMember,
  onAcceptFriendRequest,
  onRenameGroup,
  onAddFriendToGroup,
  onLeaveGroup,
  onSendMessage,
  onEditMessage,
  onDeleteMessage,
  onToggleReaction,
  onJoinVoice,
  onLeaveVoice,
  onToggleMute,
  onToggleDeafen,
  onClearVoiceError,
  onStartScreenShare,
  onStopScreenShare,
  onWatchStream,
  onStopWatchingStream,
  onSetStreamVolume,
  onSetStreamMuted,
}: GroupChatViewProps) {
  const [composer, setComposer] = useState('');
  const [sending, setSending] = useState(false);
  const [pickerMessageId, setPickerMessageId] = useState<string | null>(null);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [renamingHeader, setRenamingHeader] = useState(false);
  const [headerNameDraft, setHeaderNameDraft] = useState(displayTitle);
  const [screenShareModalOpen, setScreenShareModalOpen] = useState(false);
  const [replyTarget, setReplyTarget] = useState<{ authorName: string; snippet: string } | null>(
    null,
  );

  const { openMenu } = useContextMenu();
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const prevGroupRef = useRef(group.id);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setHeaderNameDraft(displayTitle);
    setRenamingHeader(false);
    setReplyTarget(null);
  }, [displayTitle, group.id]);

  // Allow sidebar "Rename group" context action to immediately focus header inline rename
  useEffect(() => {
    if (!pendingRenameGroupId || pendingRenameGroupId !== group.id || group.isDm) return;
    setHeaderNameDraft(group.name);
    setRenamingHeader(true);
    onClearPendingRename();
  }, [pendingRenameGroupId, group.id, group.isDm, group.name, onClearPendingRename]);

  // Auto-scroll smoothly when new messages arrive or group changes
  useEffect(() => {
    const isGroupSwitch = prevGroupRef.current !== group.id;
    prevGroupRef.current = group.id;
    bottomRef.current?.scrollIntoView({ behavior: isGroupSwitch ? 'auto' : 'smooth' });
  }, [group.id, messages.length]);

  // Group reactions by messageId -> emojiKey -> userIds
  const reactionsByMessage = useMemo(() => {
    const map: Record<string, Record<EmojiKey, string[]>> = {};
    for (const r of reactions) {
      if (!map[r.messageId]) {
        map[r.messageId] = {
          thumbsup: [],
          heart: [],
          laugh: [],
          fire: [],
          eyes: [],
          check: [],
        };
      }
      map[r.messageId][r.emojiKey].push(r.userId);
    }
    return map;
  }, [reactions]);

  const voicePeerUidSet = useMemo(() => new Set(voicePeers.map((p) => p.uid)), [voicePeers]);

  const startQuoteReply = (msg: MessageRecord) => {
    // Strip any existing nested quote lines when creating a concise quote snippet
    const plain = msg.body
      .split('\n')
      .filter((line) => !line.startsWith('> '))
      .join(' ')
      .trim();
    const rawSnippet = (plain || msg.body).replace(/\s+/g, ' ').trim();
    const snippet = rawSnippet.length > 140 ? `${rawSnippet.slice(0, 137)}…` : rawSnippet;
    setReplyTarget({ authorName: msg.authorName, snippet });
    window.setTimeout(() => textareaRef.current?.focus(), 0);
  };

  const handleSend = async (e?: FormEvent) => {
    e?.preventDefault();
    const body = composer.trim();
    if (!body || sending) return;
    const payload = replyTarget
      ? `> ${replyTarget.authorName}: ${replyTarget.snippet}\n${body}`.slice(
          0,
          SCHEMA_LIMITS.MESSAGE_MAX,
        )
      : body;
    setComposer('');
    setReplyTarget(null);
    setSending(true);
    try {
      await onSendMessage(payload);
    } finally {
      setSending(false);
      textareaRef.current?.focus();
    }
  };

  const handleComposerKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape' && replyTarget) {
      e.preventDefault();
      setReplyTarget(null);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  const handleHeaderRenameSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = headerNameDraft.trim();
    setRenamingHeader(false);
    if (!trimmed || trimmed === group.name) {
      setHeaderNameDraft(group.name);
      return;
    }
    await onRenameGroup(trimmed);
  };

  const handleEditSave = async (messageId: string) => {
    const trimmed = editDraft.trim();
    setEditingMessageId(null);
    if (!trimmed) return;
    await onEditMessage(messageId, trimmed);
  };

  const memberCountLabel = `${members.length} ${members.length === 1 ? 'member' : 'members'}`;

  return (
    <div className="flex h-full min-w-0 flex-1 overflow-hidden bg-[#161514]">
      <div className="flex h-full min-w-0 flex-1 flex-col">
        {/* Top Bar */}
        <header
          className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-[rgba(255,248,240,0.08)] px-4 sm:px-6"
          onContextMenu={(e) => {
            const items: ContextMenuEntry[] = [
              isInThisVoiceRoom
                ? {
                    label: 'Leave voice',
                    icon: <PhoneOff className="h-3.5 w-3.5" />,
                    danger: true,
                    onSelect: () => void onLeaveVoice(),
                  }
                : {
                    label: isInAnotherVoiceRoom ? 'Switch voice' : 'Join voice',
                    icon: <Volume2 className="h-3.5 w-3.5" />,
                    onSelect: () => void onJoinVoice(),
                  },
              {
                label: detailsOpen ? 'Hide details panel' : 'Show details panel',
                icon: <PanelRight className="h-3.5 w-3.5" />,
                onSelect: onToggleDetails,
              },
            ];
            if (!group.isDm) {
              items.push(
                { type: 'separator' },
                {
                  label: 'Rename group',
                  icon: <Pencil className="h-3.5 w-3.5" />,
                  onSelect: () => {
                    setHeaderNameDraft(group.name);
                    setRenamingHeader(true);
                  },
                },
                {
                  label: 'Leave group',
                  icon: <LogOut className="h-3.5 w-3.5" />,
                  danger: true,
                  onSelect: onRequestLeaveGroup,
                },
              );
            }
            openMenu(e, items);
          }}
        >
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={onOpenMobileMenu}
              className="rounded-lg p-1.5 text-[#9E9890] transition-colors hover:bg-[#262422] hover:text-[#EAE6E1] lg:hidden"
              aria-label="Open navigation"
            >
              <Menu className="h-5 w-5" />
            </button>

            {renamingHeader && !group.isDm ? (
              <form onSubmit={(e) => void handleHeaderRenameSubmit(e)} className="flex items-center gap-2">
                <input
                  type="text"
                  autoFocus
                  maxLength={SCHEMA_LIMITS.GROUP_NAME_MAX}
                  value={headerNameDraft}
                  onChange={(e) => setHeaderNameDraft(e.target.value)}
                  onBlur={() => void handleHeaderRenameSubmit({ preventDefault: () => undefined } as FormEvent)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setRenamingHeader(false);
                      setHeaderNameDraft(group.name);
                    }
                  }}
                  className="h-8 rounded-md border border-[#7B8FA1] bg-[#1E1C1A] px-2.5 font-display text-sm font-semibold text-[#EAE6E1] outline-none"
                />
              </form>
            ) : (
              <div className="flex min-w-0 items-center gap-2">
                {group.isDm ? (
                  <h1 className="truncate font-display text-base font-semibold text-[#EAE6E1]">
                    {displayTitle}
                  </h1>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setHeaderNameDraft(group.name);
                      setRenamingHeader(true);
                    }}
                    className="group inline-flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 text-left transition-colors hover:bg-[#262422]"
                    title="Click to rename group"
                  >
                    <h1 className="truncate font-display text-base font-semibold text-[#EAE6E1]">
                      {displayTitle}
                    </h1>
                    <Pencil className="h-3 w-3 shrink-0 text-[#76716A] opacity-0 transition-opacity group-hover:opacity-100" />
                  </button>
                )}

                {!group.isDm && (
                  <span className="hidden items-center gap-2 text-xs text-[#76716A] sm:inline-flex whitespace-nowrap shrink-0">
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">{memberCountLabel}</span>
                  </span>
                )}

                {isEncrypted && (
                  <span
                    className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#6E9E87]/12 px-2 py-0.5 text-[11px] font-medium text-[#8EC2A8]"
                    title="Messages in this chat are end-to-end encrypted with your PIN"
                  >
                    <Lock className="h-3 w-3" aria-hidden="true" />
                    <span className="hidden md:inline">Encrypted</span>
                  </span>
                )}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onToggleDetails}
            className={`rounded-lg p-2 transition-colors ${
              detailsOpen
                ? 'bg-[#262422] text-[#EAE6E1]'
                : 'text-[#9E9890] hover:bg-[#262422] hover:text-[#EAE6E1]'
            }`}
            aria-label="Toggle group details"
            title="Group details"
          >
            <PanelRight className="h-4 w-4" />
          </button>
        </header>

        {/* Quiet Always-On Voice Strip */}
        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[rgba(255,248,240,0.08)] bg-[#1A1817] px-4 py-2.5 sm:px-6"
          onContextMenu={(e) => {
            const items: ContextMenuEntry[] = isInThisVoiceRoom
              ? [
                  {
                    label: voiceMuted ? 'Unmute microphone' : 'Mute microphone',
                    icon: voiceMuted ? <Mic className="h-3.5 w-3.5" /> : <MicOff className="h-3.5 w-3.5" />,
                    shortcut: 'M',
                    onSelect: () => void onToggleMute(),
                  },
                  {
                    label: voiceDeafened ? 'Undeafen audio' : 'Deafen audio',
                    icon: voiceDeafened ? (
                      <Headphones className="h-3.5 w-3.5" />
                    ) : (
                      <HeadphoneOff className="h-3.5 w-3.5" />
                    ),
                    shortcut: 'D',
                    onSelect: () => void onToggleDeafen(),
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
                    onSelect: () => void onLeaveVoice(),
                  },
                ]
              : [
                  {
                    label: isInAnotherVoiceRoom ? 'Switch voice here' : 'Join voice',
                    icon: <Volume2 className="h-3.5 w-3.5" />,
                    disabled: voiceJoining,
                    onSelect: () => void onJoinVoice(),
                  },
                  {
                    label: 'Voice settings',
                    icon: <SlidersHorizontal className="h-3.5 w-3.5" />,
                    onSelect: onOpenVoiceSettings,
                  },
                ];
            openMenu(e, items);
          }}
        >
          <div className="flex min-w-0 flex-1 items-center gap-3">
            {voiceJoining && voiceJoiningGroupId === group.id ? (
              <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#7B8FA1]" aria-hidden="true" />
            ) : (
              <Volume2
                className={`h-4 w-4 shrink-0 ${
                  voicePeers.length > 0 || isInThisVoiceRoom ? 'text-[#6E9E87]' : 'text-[#76716A]'
                }`}
                aria-hidden="true"
              />
            )}

            {voiceJoining && voiceJoiningGroupId === group.id ? (
              <span className="truncate text-xs font-medium text-[#EAE6E1]">
                {voiceJoiningStage || 'Connecting to voice…'}
              </span>
            ) : voicePeers.length === 0 ? (
              <span className="truncate text-xs text-[#9E9890]">
                Voice room open · Drop in anytime
              </span>
            ) : (
              <div className="flex min-w-0 items-center gap-2.5 overflow-x-auto py-0.5">
                {voicePeers.map((peer) => {
                  const isSpeaking = Boolean(voiceSpeakingMap[peer.uid]);
                  const showMuted = peer.muted || peer.deafened;
                  return (
                    <div
                      key={peer.uid}
                      className="inline-flex shrink-0 items-center gap-2 rounded-full bg-[#262422] py-0.5 pl-0.5 pr-2.5"
                      title={
                        peer.deafened
                          ? `${peer.displayName} (deafened)`
                          : peer.muted
                            ? `${peer.displayName} (muted)`
                            : peer.displayName
                      }
                    >
                      <Avatar
                        name={peer.displayName}
                        photoURL={peer.photoURL}
                        size="xs"
                        speaking={isSpeaking}
                        muted={showMuted}
                      />
                      <span className="max-w-[96px] truncate text-xs font-medium text-[#EAE6E1]">
                        {peer.uid === currentUser.uid ? 'You' : peer.displayName.split(' ')[0]}
                      </span>
                      {peer.deafened ? (
                        <HeadphoneOff className="h-3 w-3 text-[#C96D61]" aria-label="Deafened" />
                      ) : peer.muted ? (
                        <MicOff className="h-3 w-3 text-[#C96D61]" aria-label="Muted" />
                      ) : null}
                    </div>
                  );
                })}
                {isInThisVoiceRoom && (
                  voiceConnectionState === 'connecting' || voiceConnectionState === 'new' ? (
                    <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-[#7B8FA1] whitespace-nowrap">
                      <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                      <span>Linking…</span>
                    </span>
                  ) : (
                    <span className="font-mono text-[11px] tabular-nums text-[#76716A] whitespace-nowrap shrink-0">
                      {formatVoiceDuration(voiceElapsedSeconds)}
                    </span>
                  )
                )}
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {isInThisVoiceRoom && voiceInputMode === 'ptt' && (
              <span
                className={`hidden items-center gap-1 font-mono text-[11px] sm:inline-flex whitespace-nowrap ${
                  voicePttActive ? 'text-[#6E9E87]' : 'text-[#76716A]'
                }`}
              >
                Hold {formatKeyCode(voicePttKey)}
              </span>
            )}
            <button
              type="button"
              onClick={onOpenVoiceSettings}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#262422] text-[#9E9890] transition-colors hover:bg-[#2D2A27] hover:text-[#EAE6E1] shrink-0"
              aria-label="Voice settings"
              title="Voice settings"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </button>
            {isInThisVoiceRoom ? (
              <>
                <button
                  type="button"
                  onClick={() => void onToggleMute()}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    voiceMuted
                      ? 'bg-[#C96D61]/15 text-[#C96D61] hover:bg-[#C96D61]/25'
                      : 'bg-[#262422] text-[#EAE6E1] hover:bg-[#2D2A27]'
                  }`}
                  title="Mute or unmute mic (M)"
                >
                  {voiceMuted ? (
                    <MicOff className="h-3.5 w-3.5" />
                  ) : (
                    <Mic className="h-3.5 w-3.5" />
                  )}
                  <span className="hidden sm:inline">{voiceMuted ? 'Muted' : 'Mute'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void onToggleDeafen()}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    voiceDeafened
                      ? 'bg-[#C96D61]/15 text-[#C96D61] hover:bg-[#C96D61]/25'
                      : 'bg-[#262422] text-[#EAE6E1] hover:bg-[#2D2A27]'
                  }`}
                  title="Deafen or undeafen audio (D)"
                >
                  {voiceDeafened ? (
                    <HeadphoneOff className="h-3.5 w-3.5" />
                  ) : (
                    <Headphones className="h-3.5 w-3.5" />
                  )}
                  <span className="hidden sm:inline">{voiceDeafened ? 'Deafened' : 'Deafen'}</span>
                </button>
                <button
                  type="button"
                  disabled={startingScreenShare}
                  onClick={() => {
                    if (screenSharing) {
                      void onStopScreenShare();
                    } else {
                      setScreenShareModalOpen(true);
                    }
                  }}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 ${
                    screenSharing
                      ? 'bg-[#6E9E87]/20 text-[#8EC2A8] hover:bg-[#6E9E87]/30'
                      : 'bg-[#262422] text-[#EAE6E1] hover:bg-[#2D2A27]'
                  }`}
                  title={
                    screenSharing
                      ? 'Stop sharing screen'
                      : 'Share game or screen (720p / 1080p NVENC & AMF)'
                  }
                >
                  {screenSharing ? (
                    <MonitorOff className="h-3.5 w-3.5" />
                  ) : (
                    <MonitorUp className="h-3.5 w-3.5" />
                  )}
                  <span className="hidden sm:inline">
                    {startingScreenShare ? 'Starting…' : screenSharing ? 'Stop share' : 'Share'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => void onLeaveVoice()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#C96D61]/15 px-3 text-xs font-medium text-[#C96D61] transition-colors hover:bg-[#C96D61]/25 whitespace-nowrap shrink-0"
                >
                  <PhoneOff className="h-3.5 w-3.5" />
                  <span>Leave</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={voiceJoining}
                onClick={() => void onJoinVoice()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#6E9E87]/20 px-3.5 text-xs font-medium text-[#8EC2A8] transition-colors hover:bg-[#6E9E87]/30 disabled:opacity-75 whitespace-nowrap shrink-0"
              >
                {voiceJoining ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Volume2 className="h-3.5 w-3.5" />
                )}
                <span>
                  {voiceJoining
                    ? 'Connecting…'
                    : isInAnotherVoiceRoom
                      ? 'Switch voice'
                      : 'Join voice'}
                </span>
              </button>
            )}
          </div>
        </div>

        {/* Inline Microphone Error Banner */}
        {voiceError && (
          <div
            className="flex shrink-0 items-center justify-between gap-3 border-b border-[#C96D61]/25 bg-[#C96D61]/10 px-4 py-2 text-xs text-[#E5A39B] sm:px-6"
            role="alert"
          >
            <span>{voiceError}</span>
            <button
              type="button"
              onClick={onClearVoiceError}
              className="rounded p-0.5 hover:bg-[#C96D61]/20"
              aria-label="Dismiss voice error"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Cloudflare Realtime SFU Live Game / Screen Share Stage */}
        {isInThisVoiceRoom && (
          <StreamStage
            currentDisplayName={currentUser.displayName}
            screenSharing={screenSharing}
            localScreenStream={localScreenStream}
            localStreamStats={localStreamStats}
            localStreamMeta={localStreamMeta}
            availableStreams={availableStreams}
            watchingUid={watchingUid}
            watchedStream={watchedStream}
            streamVolume={streamVolume}
            streamMuted={streamMuted}
            voiceDeafened={voiceDeafened}
            outputDeviceId={voiceOutputDeviceId}
            usingTurnRelay={voiceUsingTurnRelay}
            onSetStreamVolume={onSetStreamVolume}
            onSetStreamMuted={onSetStreamMuted}
            onWatchStream={onWatchStream}
            onStopWatching={onStopWatchingStream}
            onStopScreenShare={onStopScreenShare}
          />
        )}

        {screenShareModalOpen && (
          <ScreenShareModal
            starting={startingScreenShare}
            onStart={onStartScreenShare}
            onClose={() => setScreenShareModalOpen(false)}
          />
        )}

        {/* Message Stream */}
        <div
          className="hearth-scroll flex-1 overflow-y-auto px-4 py-5 sm:px-6"
          onClick={() => {
            if (pickerMessageId) setPickerMessageId(null);
          }}
        >
          {loadingMessages ? (
            <div className="space-y-4">
              {[0, 1, 2, 3].map((row) => (
                <div key={row} className="flex items-start gap-3 animate-pulse">
                  <div className="h-9 w-9 shrink-0 rounded-full bg-[#262422]" />
                  <div className="flex-1 space-y-2 pt-1">
                    <div className="h-3 w-28 rounded bg-[#262422]" />
                    <div className="h-3.5 w-2/3 rounded bg-[#1E1C1A]" />
                  </div>
                </div>
              ))}
            </div>
          ) : messages.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center py-12 text-center">
              <div className="flex h-11 w-11 items-center justify-center rounded-full bg-[#1E1C1A] text-[#7B8FA1]">
                <Volume2 className="h-5 w-5" aria-hidden="true" />
              </div>
              <h2 className="mt-4 text-base font-semibold text-[#EAE6E1]">
                Welcome to {displayTitle}
              </h2>
              <p className="mt-1.5 max-w-sm text-sm text-[#9E9890]">
                {group.isDm
                  ? 'Start the conversation below, or hop into voice anytime.'
                  : 'Say hello below, or drop into the voice room above whenever anyone is around.'}
              </p>
            </div>
          ) : (
            <div className="mx-auto max-w-3xl space-y-0.5">
              {messages.map((msg, idx) => {
                const prev = idx > 0 ? messages[idx - 1] : null;
                const msgDate = msg.createdAt?.toDate?.() ?? null;
                const prevDate = prev?.createdAt?.toDate?.() ?? null;

                const dayLabel = formatDayLabel(msgDate);
                const prevDayLabel = formatDayLabel(prevDate);
                const showDayDivider = Boolean(dayLabel && dayLabel !== prevDayLabel);

                const withinGroupWindow =
                  prev &&
                  !showDayDivider &&
                  prev.authorId === msg.authorId &&
                  msgDate &&
                  prevDate &&
                  msgDate.getTime() - prevDate.getTime() < 5 * 60 * 1000;

                const isOwn = msg.authorId === currentUser.uid;
                const msgReactions = reactionsByMessage[msg.id];
                const activeEmojiEntries = msgReactions
                  ? (Object.entries(msgReactions).filter(
                      ([, uids]) => uids.length > 0,
                    ) as [EmojiKey, string[]][])
                  : [];
                const isEdited =
                  msg.createdAt &&
                  msg.updatedAt &&
                  msg.updatedAt.toMillis() - msg.createdAt.toMillis() > 1500;

                return (
                  <div key={msg.id}>
                    {showDayDivider && (
                      <div className="my-5 flex items-center gap-3">
                        <div className="h-px flex-1 bg-[rgba(255,248,240,0.07)]" />
                        <span className="text-[11px] font-medium text-[#76716A]">{dayLabel}</span>
                        <div className="h-px flex-1 bg-[rgba(255,248,240,0.07)]" />
                      </div>
                    )}

                    <article
                      onContextMenu={(e) => {
                        if (editingMessageId === msg.id) return;
                        const clickedAnchor = (e.target as HTMLElement | null)?.closest?.(
                          'a[data-chat-link]',
                        ) as HTMLAnchorElement | null;
                        const clickedHref = clickedAnchor?.getAttribute('data-chat-link') || null;
                        const selection = window.getSelection?.()?.toString().trim() || '';
                        const items: ContextMenuEntry[] = [
                          {
                            type: 'reactions',
                            options: REACTION_OPTIONS.map((opt) => {
                              const iReacted = Boolean(
                                reactionsByMessage[msg.id]?.[opt.key]?.includes(currentUser.uid),
                              );
                              return {
                                key: opt.key,
                                emoji: opt.emoji,
                                label: opt.label,
                                active: iReacted,
                                onSelect: () => void onToggleReaction(msg.id, opt.key, iReacted),
                              };
                            }),
                          },
                          { type: 'separator' },
                        ];
                        if (clickedHref) {
                          items.push(
                            {
                              label: 'Open link',
                              icon: <ExternalLink className="h-3.5 w-3.5" />,
                              onSelect: () => void openExternalUrl(clickedHref),
                            },
                            {
                              label: 'Copy link',
                              icon: <Link2 className="h-3.5 w-3.5" />,
                              onSelect: () => {
                                void navigator.clipboard
                                  ?.writeText(clickedHref)
                                  .catch(() => undefined);
                              },
                            },
                            { type: 'separator' },
                          );
                        }
                        items.push(
                          {
                            label: 'Quote reply',
                            icon: <Reply className="h-3.5 w-3.5" />,
                            onSelect: () => startQuoteReply(msg),
                          },
                          {
                            label: selection ? 'Copy selection' : 'Copy text',
                            icon: <Copy className="h-3.5 w-3.5" />,
                            onSelect: () => {
                              void navigator.clipboard
                                ?.writeText(selection || msg.body)
                                .catch(() => undefined);
                            },
                          },
                        );
                        if (isOwn) {
                          items.push(
                            { type: 'separator' },
                            {
                              label: 'Edit message',
                              icon: <Pencil className="h-3.5 w-3.5" />,
                              onSelect: () => {
                                setEditDraft(msg.body);
                                setEditingMessageId(msg.id);
                                setPickerMessageId(null);
                              },
                            },
                            {
                              label: 'Delete message',
                              icon: <Trash2 className="h-3.5 w-3.5" />,
                              danger: true,
                              onSelect: () => void onDeleteMessage(msg.id),
                            },
                          );
                        }
                        openMenu(e, items);
                      }}
                      className={`group relative flex gap-3 rounded-lg px-2 transition-colors hover:bg-[#1E1C1A]/75 ${
                        withinGroupWindow ? 'py-0.5' : 'mt-3 py-1.5'
                      }`}
                    >
                      {withinGroupWindow ? (
                        <span className="flex w-9 shrink-0 items-center justify-end pr-0.5 pt-0.5 font-mono text-[10px] tabular-nums text-[#76716A] opacity-0 transition-opacity group-hover:opacity-100">
                          {msgDate ? msgDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }) : ''}
                        </span>
                      ) : (
                        <Avatar
                          name={msg.authorName}
                          photoURL={msg.authorPhoto}
                          size="md"
                          className="mt-0.5"
                        />
                      )}

                      <div className="min-w-0 flex-1">
                        {!withinGroupWindow && (
                          <div className="flex items-baseline gap-2">
                            <span className="text-sm font-semibold text-[#EAE6E1]">
                              {msg.authorName}
                            </span>
                            <span className="font-mono text-[11px] tabular-nums text-[#76716A]">
                              {formatTime(msgDate)}
                            </span>
                          </div>
                        )}

                        {editingMessageId === msg.id ? (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              void handleEditSave(msg.id);
                            }}
                            className="mt-1 space-y-1.5"
                          >
                            <input
                              type="text"
                              autoFocus
                              maxLength={SCHEMA_LIMITS.MESSAGE_MAX}
                              value={editDraft}
                              onChange={(e) => setEditDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Escape') setEditingMessageId(null);
                              }}
                              className="h-9 w-full rounded-lg border border-[#7B8FA1] bg-[#161514] px-3 text-sm text-[#EAE6E1] outline-none"
                            />
                            <div className="flex items-center gap-2 text-xs">
                              <button
                                type="submit"
                                className="rounded bg-[#7B8FA1] px-2.5 py-1 font-medium text-[#161514] hover:bg-[#90A4B6]"
                              >
                                Save
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingMessageId(null)}
                                className="rounded px-2 py-1 text-[#9E9890] hover:text-[#EAE6E1]"
                              >
                                Cancel
                              </button>
                            </div>
                          </form>
                        ) : (
                          (() => {
                            const lines = msg.body.split('\n');
                            const quoteLines: string[] = [];
                            let bodyStart = 0;
                            while (bodyStart < lines.length && lines[bodyStart].startsWith('> ')) {
                              quoteLines.push(lines[bodyStart].slice(2));
                              bodyStart += 1;
                            }
                            const remainder = lines.slice(bodyStart).join('\n');
                            return (
                              <div>
                                {quoteLines.length > 0 && (
                                  <div className="mb-1 rounded-r-md border-l-2 border-[#7B8FA1] bg-[#1E1C1A]/80 px-2.5 py-1 text-xs leading-snug text-[#9E9890]">
                                    {renderLinkedText(quoteLines.join(' '))}
                                  </div>
                                )}
                                <p className="whitespace-pre-wrap break-words text-[15px] leading-[1.52] text-[#EAE6E1]/95">
                                  {renderLinkedText(quoteLines.length > 0 ? remainder : msg.body)}
                                  {isEdited && (
                                    <span className="ml-1.5 text-[11px] text-[#76716A]">
                                      (edited)
                                    </span>
                                  )}
                                </p>
                              </div>
                            );
                          })()
                        )}

                        {/* Inline Reaction Buttons */}
                        {activeEmojiEntries.length > 0 && (
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            {activeEmojiEntries.map(([emojiKey, uids]) => {
                              const iReacted = uids.includes(currentUser.uid);
                              return (
                                <button
                                  key={emojiKey}
                                  type="button"
                                  onClick={() =>
                                    void onToggleReaction(msg.id, emojiKey, iReacted)
                                  }
                                  className={`inline-flex h-6 items-center gap-1 rounded-md border px-2 text-xs transition-colors ${
                                    iReacted
                                      ? 'border-[#7B8FA1]/50 bg-[#7B8FA1]/15 text-[#EAE6E1]'
                                      : 'border-[rgba(255,248,240,0.08)] bg-[#262422] text-[#9E9890] hover:border-[rgba(255,248,240,0.16)] hover:text-[#EAE6E1]'
                                  }`}
                                >
                                  <span aria-hidden="true">{EMOJI_MAP[emojiKey]}</span>
                                  <span className="font-mono text-[11px] tabular-nums">
                                    {uids.length}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      {/* Hover Message Actions */}
                      <div
                        className={`absolute -top-3 right-2 z-10 flex items-center gap-0.5 rounded-lg border border-[rgba(255,248,240,0.1)] bg-[#1E1C1A] p-0.5 transition-opacity ${
                          pickerMessageId === msg.id
                            ? 'opacity-100'
                            : 'pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100'
                        }`}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setPickerMessageId((prevId) => (prevId === msg.id ? null : msg.id))
                          }
                          className="rounded-md p-1.5 text-[#9E9890] transition-colors hover:bg-[#262422] hover:text-[#EAE6E1]"
                          aria-label="Add reaction"
                          title="Add reaction"
                        >
                          <SmilePlus className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => startQuoteReply(msg)}
                          className="rounded-md p-1.5 text-[#9E9890] transition-colors hover:bg-[#262422] hover:text-[#EAE6E1]"
                          aria-label="Quote reply"
                          title="Quote reply"
                        >
                          <Reply className="h-3.5 w-3.5" />
                        </button>
                        {isOwn && (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setEditDraft(msg.body);
                                setEditingMessageId(msg.id);
                                setPickerMessageId(null);
                              }}
                              className="rounded-md p-1.5 text-[#9E9890] transition-colors hover:bg-[#262422] hover:text-[#EAE6E1]"
                              aria-label="Edit message"
                              title="Edit"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void onDeleteMessage(msg.id)}
                              className="rounded-md p-1.5 text-[#9E9890] transition-colors hover:bg-[#262422] hover:text-[#C96D61]"
                              aria-label="Delete message"
                              title="Delete"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </>
                        )}
                      </div>

                      {/* Quick Emoji Reaction Picker Popover */}
                      {pickerMessageId === msg.id && (
                        <div
                          className="absolute -top-12 right-2 z-20 flex items-center gap-0.5 rounded-lg border border-[rgba(255,248,240,0.12)] bg-[#262422] p-1"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {REACTION_OPTIONS.map((opt) => {
                            const iReacted = Boolean(
                              reactionsByMessage[msg.id]?.[opt.key]?.includes(currentUser.uid),
                            );
                            return (
                              <button
                                key={opt.key}
                                type="button"
                                onClick={() => {
                                  setPickerMessageId(null);
                                  void onToggleReaction(msg.id, opt.key, iReacted);
                                }}
                                className={`flex h-7 w-7 items-center justify-center rounded-md text-sm transition-transform hover:scale-110 hover:bg-[#2D2A27] ${
                                  iReacted ? 'bg-[#7B8FA1]/20' : ''
                                }`}
                                aria-label={opt.label}
                                title={opt.label}
                              >
                                {opt.emoji}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </article>
                  </div>
                );
              })}
              <div ref={bottomRef} />
            </div>
          )}
        </div>

        {/* Message Composer */}
        <form
          onSubmit={(e) => void handleSend(e)}
          className="shrink-0 border-t border-[rgba(255,248,240,0.06)] px-4 py-3 sm:px-6"
        >
          {replyTarget && (
            <div className="mx-auto mb-2 flex max-w-3xl items-center justify-between gap-2 rounded-lg border border-[rgba(255,248,240,0.08)] bg-[#1E1C1A] px-3 py-1.5 text-xs">
              <div className="flex min-w-0 items-center gap-2">
                <Reply className="h-3.5 w-3.5 shrink-0 text-[#7B8FA1]" aria-hidden="true" />
                <span className="shrink-0 font-medium text-[#EAE6E1]">
                  {replyTarget.authorName}
                </span>
                <span className="truncate text-[#9E9890]">{replyTarget.snippet}</span>
              </div>
              <button
                type="button"
                onClick={() => setReplyTarget(null)}
                className="rounded p-0.5 text-[#76716A] transition-colors hover:bg-[#262422] hover:text-[#EAE6E1]"
                aria-label="Cancel quote reply"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
          <div className="mx-auto flex max-w-3xl items-end gap-2 rounded-xl border border-[rgba(255,248,240,0.1)] bg-[#1E1C1A] px-3 py-2 transition-colors focus-within:border-[#7B8FA1]/60">
            <textarea
              ref={textareaRef}
              rows={1}
              maxLength={SCHEMA_LIMITS.MESSAGE_MAX}
              value={composer}
              onChange={(e) => setComposer(e.target.value)}
              onKeyDown={handleComposerKeyDown}
              placeholder={`Message ${displayTitle}`}
              aria-label={`Message ${displayTitle}`}
              className="max-h-36 flex-1 resize-none bg-transparent py-1 text-[15px] leading-snug text-[#EAE6E1] placeholder-[#76716A] outline-none"
            />
            <button
              type="submit"
              disabled={!composer.trim() || sending}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#7B8FA1] text-[#161514] transition-colors hover:bg-[#90A4B6] disabled:cursor-not-allowed disabled:bg-[#262422] disabled:text-[#76716A]"
              aria-label="Send message"
            >
              {sending ? <Check className="h-4 w-4" /> : <Send className="h-4 w-4" />}
            </button>
          </div>
        </form>
      </div>

      {/* Collapsible Group Details Drawer */}
      <div className="hidden h-full md:flex">
        <GroupDetailsDrawer
          open={detailsOpen}
          currentUserUid={currentUser.uid}
          group={group}
          members={members}
          friends={friends}
          friendships={friendships}
          voicePeerUids={voicePeerUidSet}
          onClose={onToggleDetails}
          onRename={onRenameGroup}
          onAddFriend={onAddFriendToGroup}
          onLeaveGroup={onLeaveGroup}
          onMessageMember={onMessageMember}
          onStartGroupWithMember={onStartGroupWithMember}
          onSendFriendRequestToMember={onSendFriendRequestToMember}
          onAcceptFriendRequest={onAcceptFriendRequest}
          onOpenEditProfile={onOpenEditProfile}
        />
      </div>

      {detailsOpen && (
        <div className="fixed inset-0 z-40 flex justify-end md:hidden">
          <div
            className="fixed inset-0 bg-black/60"
            onClick={onToggleDetails}
            aria-hidden="true"
          />
          <div className="relative z-10 h-full">
            <GroupDetailsDrawer
              open={detailsOpen}
              currentUserUid={currentUser.uid}
              group={group}
              members={members}
              friends={friends}
              friendships={friendships}
              voicePeerUids={voicePeerUidSet}
              onClose={onToggleDetails}
              onRename={onRenameGroup}
              onAddFriend={onAddFriendToGroup}
              onLeaveGroup={onLeaveGroup}
              onMessageMember={onMessageMember}
              onStartGroupWithMember={onStartGroupWithMember}
              onSendFriendRequestToMember={onSendFriendRequestToMember}
              onAcceptFriendRequest={onAcceptFriendRequest}
              onOpenEditProfile={onOpenEditProfile}
            />
          </div>
        </div>
      )}
    </div>
  );
}
