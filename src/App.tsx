import {
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ContextMenuProvider } from './components/ContextMenu';
import { CreateGroupModal } from './components/CreateGroupModal';
import { E2eePinModal } from './components/E2eePinModal';
import { EditProfileModal } from './components/EditProfileModal';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FriendsView } from './components/FriendsView';
import { GroupChatView } from './components/GroupChatView';
import { Sidebar } from './components/Sidebar';
import { SignInScreen } from './components/SignInScreen';
import { VoiceSettingsModal } from './components/VoiceSettingsModal';
import { useAppUpdater } from './hooks/useAppUpdater';
import { FirebaseProvider, useAuth } from './hooks/useAuth';
import { useUnreadCounts } from './hooks/useDmUnreads';
import { useE2ee } from './hooks/useE2ee';
import { useVoiceRoom } from './hooks/useVoiceRoom';
import { VOICE_PEER_STALE_MS, type EmojiKey } from './lib/constants';
import {
  clearLocalIdentityKey,
  decryptMessageBody,
  decryptPreviewText,
  isEncryptedText,
} from './lib/e2ee';
import { db, handleFirestoreError, OperationType } from './lib/firebase';
import { getNextTheme, loadTheme, saveTheme, type AppTheme } from './lib/theme';
import { playVoiceTone } from './lib/voiceTones';
import {
  acceptFriendRequest,
  addMemberToGroup,
  createNamedGroup,
  deleteMessage,
  editMessage,
  leaveGroup,
  leaveGroupById,
  openOrCreateDm,
  removeFriendship,
  renameGroup,
  sendFriendRequestByCode,
  sendMessage,
  toggleReaction,
} from './services/hearthApi';
import type {
  ActiveView,
  FriendshipRecord,
  GroupMemberRecord,
  GroupRecord,
  MessageRecord,
  ReactionRecord,
  UserGroupIndex,
  UserProfile,
  VoicePeerRecord,
} from './types/hearth';
import {
  eventCollidesWithPtt,
  loadVoiceSettings,
  saveVoiceSettings,
  type VoiceSettings,
} from './types/voiceSettings';

function HearthWorkspace() {
  const { authReady, user, profile, signOut, saveProfile } = useAuth();
  const [voiceSettings, setVoiceSettings] = useState<VoiceSettings>(() => loadVoiceSettings());
  const [voiceSettingsOpen, setVoiceSettingsOpen] = useState(false);
  const [theme, setTheme] = useState<AppTheme>(() => loadTheme());
  const voice = useVoiceRoom(profile, voiceSettings);
  const handleBeforeInstallUpdate = useCallback(async () => {
    if (voice.activeGroupId) {
      await voice.leaveVoice();
    }
  }, [voice]);
  const updater = useAppUpdater({ onBeforeInstall: handleBeforeInstallUpdate });

  const handleSelectTheme = useCallback((next: AppTheme) => {
    setTheme(next);
    saveTheme(next);
  }, []);

  const handleCycleTheme = useCallback(() => {
    setTheme((prev) => {
      const next = getNextTheme(prev);
      saveTheme(next);
      return next;
    });
  }, []);

  const handleVoiceSettingsChange = useCallback((next: VoiceSettings) => {
    setVoiceSettings(next);
    saveVoiceSettings(next);
  }, []);

  const [activeView, setActiveView] = useState<ActiveView>({ kind: 'friends' });
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(true);
  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  const [createGroupInitialUid, setCreateGroupInitialUid] = useState<string | null>(null);
  const [editProfileOpen, setEditProfileOpen] = useState(false);
  const [changePinOpen, setChangePinOpen] = useState(false);
  const [pendingRenameGroupId, setPendingRenameGroupId] = useState<string | null>(null);
  const [leaveConfirmTarget, setLeaveConfirmTarget] = useState<{
    groupId: string;
    groupName: string;
  } | null>(null);
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);

  const showToast = useCallback((text: string, ok = true) => {
    setToast({ ok, text });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 3200);
  }, []);

  const [friendships, setFriendships] = useState<FriendshipRecord[]>([]);
  const [userGroups, setUserGroups] = useState<UserGroupIndex[]>([]);
  const [userGroupsLoaded, setUserGroupsLoaded] = useState(false);
  const [profilesMap, setProfilesMap] = useState<Record<string, UserProfile>>({});

  // Active group state
  const [activeGroupDoc, setActiveGroupDoc] = useState<GroupRecord | null>(null);
  const [activeMemberDocs, setActiveMemberDocs] = useState<GroupMemberRecord[]>([]);
  const [messages, setMessages] = useState<MessageRecord[]>([]);
  const [reactions, setReactions] = useState<ReactionRecord[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [rawActiveGroupVoicePeers, setRawActiveGroupVoicePeers] = useState<VoicePeerRecord[]>([]);
  const [voiceStaleTick, setVoiceStaleTick] = useState(0);

  const uid = user?.uid ?? null;
  const activeGroupId = activeView.kind === 'group' ? activeView.groupId : null;
  const e2ee = useE2ee(uid, profile);
  const [decryptedMessages, setDecryptedMessages] = useState<MessageRecord[]>([]);
  const [decryptedPreviews, setDecryptedPreviews] = useState<Record<string, string>>({});

  // Sync and self-heal E2EE keys for the active group whenever members/profiles/identity update
  useEffect(() => {
    if (e2ee.status !== 'ready' || !activeGroupId || activeMemberDocs.length === 0) return;
    void e2ee.syncActiveGroupKeys(activeGroupId, activeMemberDocs, profilesMap);
  }, [e2ee.status, e2ee.identity, e2ee.syncActiveGroupKeys, activeGroupId, activeMemberDocs, profilesMap]);

  // Decrypt active group messages locally
  useEffect(() => {
    if (!activeGroupId || messages.length === 0) {
      setDecryptedMessages([]);
      return;
    }
    let cancelled = false;
    void (async () => {
      const hasEncrypted = messages.some((m) => isEncryptedText(m.body));
      if (!hasEncrypted) {
        if (!cancelled) setDecryptedMessages(messages);
        return;
      }

      const myMemberDoc = activeMemberDocs.find((m) => m.uid === uid);
      const groupKey =
        e2ee.getCachedGroupKey(activeGroupId) ||
        (e2ee.status === 'ready'
          ? await e2ee.resolveGroupKey(activeGroupId, myMemberDoc?.wrappedKey)
          : null);

      const resolved = await Promise.all(
        messages.map(async (m) => {
          if (!isEncryptedText(m.body)) return m;
          if (!groupKey) {
            return {
              ...m,
              body:
                e2ee.status === 'ready'
                  ? '🔒 Waiting for encryption key from group…'
                  : '🔒 Enter your PIN to decrypt messages',
            };
          }
          try {
            const plain = await decryptMessageBody(m.body, groupKey, activeGroupId, m.id);
            return { ...m, body: plain };
          } catch {
            return { ...m, body: '🔒 Unable to decrypt message' };
          }
        }),
      );
      if (!cancelled) setDecryptedMessages(resolved);
    })();
    return () => {
      cancelled = true;
    };
  }, [
    activeGroupId,
    messages,
    activeMemberDocs,
    uid,
    e2ee.status,
    e2ee.groupKeyVersion,
    e2ee.getCachedGroupKey,
    e2ee.resolveGroupKey,
  ]);

  // Decrypt sidebar lastMessagePreview entries
  useEffect(() => {
    if (userGroups.length === 0) {
      setDecryptedPreviews({});
      return;
    }
    const encryptedGroups = userGroups.filter((g) => isEncryptedText(g.lastMessagePreview));
    if (encryptedGroups.length === 0) {
      setDecryptedPreviews({});
      return;
    }
    let cancelled = false;
    void (async () => {
      const updates: Record<string, string> = {};
      await Promise.all(
        encryptedGroups.map(async (g) => {
          if (e2ee.status !== 'ready') {
            updates[g.groupId] = 'Encrypted message';
            return;
          }
          const key =
            e2ee.getCachedGroupKey(g.groupId) || (await e2ee.resolveGroupKey(g.groupId));
          if (!key) {
            updates[g.groupId] = 'Encrypted message';
            return;
          }
          try {
            updates[g.groupId] = await decryptPreviewText(g.lastMessagePreview, key, g.groupId);
          } catch {
            updates[g.groupId] = 'Encrypted message';
          }
        }),
      );
      if (!cancelled) setDecryptedPreviews(updates);
    })();
    return () => {
      cancelled = true;
    };
  }, [userGroups, e2ee.status, e2ee.groupKeyVersion, e2ee.getCachedGroupKey, e2ee.resolveGroupKey]);

  const displayUserGroups = useMemo(
    () =>
      userGroups.map((g) => {
        if (!isEncryptedText(g.lastMessagePreview)) return g;
        return {
          ...g,
          lastMessagePreview: decryptedPreviews[g.groupId] || 'Encrypted message',
        };
      }),
    [userGroups, decryptedPreviews],
  );

  // Keep own profile in profilesMap
  useEffect(() => {
    if (!profile) return;
    setProfilesMap((prev) => ({ ...prev, [profile.uid]: profile }));
  }, [profile]);

  // Subscribe to friendships involving the current user
  useEffect(() => {
    if (!authReady || !uid) {
      setFriendships([]);
      return;
    }
    const q = query(
      collection(db, 'friendships'),
      where('participants', 'array-contains', uid),
      limit(100),
    );
    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        setFriendships(snapshot.docs.map((d) => d.data() as FriendshipRecord));
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, 'friendships');
      },
    );
    return unsubscribe;
  }, [authReady, uid]);

  // Subscribe to user's sidebar group index
  useEffect(() => {
    if (!authReady || !uid) {
      setUserGroups([]);
      setUserGroupsLoaded(false);
      return;
    }
    setUserGroupsLoaded(false);
    const path = `users/${uid}/groups`;
    const q = query(
      collection(db, 'users', uid, 'groups'),
      orderBy('lastActivityAt', 'desc'),
      limit(50),
    );
    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        setUserGroups(snapshot.docs.map((d) => d.data() as UserGroupIndex));
        setUserGroupsLoaded(true);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, path);
      },
    );
    return unsubscribe;
  }, [authReady, uid]);

  // Subscribe to active group metadata, members, messages, reactions, and quiet voice room presence
  useEffect(() => {
    if (!authReady || !uid || !activeGroupId) {
      setActiveGroupDoc(null);
      setActiveMemberDocs([]);
      setMessages([]);
      setReactions([]);
      setRawActiveGroupVoicePeers([]);
      setLoadingMessages(false);
      return;
    }

    setLoadingMessages(true);

    const unsubGroup = onSnapshot(
      doc(db, 'groups', activeGroupId),
      (snap) => {
        setActiveGroupDoc(snap.exists() ? (snap.data() as GroupRecord) : null);
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, `groups/${activeGroupId}`);
      },
    );

    const unsubMembers = onSnapshot(
      query(collection(db, 'groups', activeGroupId, 'members'), limit(50)),
      (snap) => {
        setActiveMemberDocs(snap.docs.map((d) => d.data() as GroupMemberRecord));
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, `groups/${activeGroupId}/members`);
      },
    );

    const unsubMessages = onSnapshot(
      query(
        collection(db, 'groups', activeGroupId, 'messages'),
        orderBy('createdAt', 'asc'),
        limit(150),
      ),
      (snap) => {
        setMessages(snap.docs.map((d) => d.data() as MessageRecord));
        setLoadingMessages(false);
      },
      (error) => {
        setLoadingMessages(false);
        handleFirestoreError(error, OperationType.LIST, `groups/${activeGroupId}/messages`);
      },
    );

    const unsubReactions = onSnapshot(
      query(collection(db, 'groups', activeGroupId, 'reactions'), limit(400)),
      (snap) => {
        setReactions(snap.docs.map((d) => d.data() as ReactionRecord));
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, `groups/${activeGroupId}/reactions`);
      },
    );

    const unsubVoicePeers = onSnapshot(
      query(collection(db, 'groups', activeGroupId, 'voicePeers'), limit(20)),
      (snap) => {
        setRawActiveGroupVoicePeers(snap.docs.map((d) => d.data() as VoicePeerRecord));
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, `groups/${activeGroupId}/voicePeers`);
      },
    );

    return () => {
      unsubGroup();
      unsubMembers();
      unsubMessages();
      unsubReactions();
      unsubVoicePeers();
    };
  }, [authReady, uid, activeGroupId]);

  // Push-based real-time profile subscriptions (zero polling):
  // Firestore pushes updates only when a friend/member actually changes their displayName, avatar, or E2EE key.
  const profileUnsubsRef = useRef<Map<string, Unsubscribe>>(new Map());
  const watchedProfileUids = useMemo(() => {
    if (!authReady || !uid) return [];
    const needed = new Set<string>();
    friendships.forEach((f) => f.participants.forEach((p) => needed.add(p)));
    userGroups.forEach((g) => {
      if (g.otherUid) needed.add(g.otherUid);
    });
    activeMemberDocs.forEach((m) => needed.add(m.uid));
    messages.forEach((m) => needed.add(m.authorId));
    rawActiveGroupVoicePeers.forEach((p) => needed.add(p.uid));
    voice.peers.forEach((p) => needed.add(p.uid));
    needed.delete(uid);
    return Array.from(needed).filter(Boolean).sort().slice(0, 60);
  }, [authReady, uid, friendships, userGroups, activeMemberDocs, messages, rawActiveGroupVoicePeers, voice.peers]);

  const watchedProfileKey = watchedProfileUids.join(',');

  useEffect(() => {
    const subs = profileUnsubsRef.current;
    if (!authReady || !uid) {
      subs.forEach((unsub) => unsub());
      subs.clear();
      return;
    }

    const desiredSet = new Set(watchedProfileUids);

    // Tear down listeners for UIDs no longer relevant
    for (const [existingUid, unsub] of subs.entries()) {
      if (!desiredSet.has(existingUid)) {
        unsub();
        subs.delete(existingUid);
      }
    }

    // Attach push listeners for newly seen UIDs
    for (const targetUid of watchedProfileUids) {
      if (subs.has(targetUid)) continue;
      const unsub = onSnapshot(
        doc(db, 'profiles', targetUid),
        (snap) => {
          if (!snap.exists()) return;
          const nextProfile = snap.data() as UserProfile;
          setProfilesMap((prev) => {
            const cur = prev[targetUid];
            if (
              cur &&
              cur.displayName === nextProfile.displayName &&
              cur.photoURL === nextProfile.photoURL &&
              cur.e2eePublicKey === nextProfile.e2eePublicKey &&
              cur.friendCode === nextProfile.friendCode
            ) {
              return prev;
            }
            return { ...prev, [targetUid]: nextProfile };
          });
        },
        (error) => {
          console.warn(`Could not subscribe to profile ${targetUid}`, error);
        },
      );
      subs.set(targetUid, unsub);
    }
  }, [authReady, uid, watchedProfileKey]);

  useEffect(() => {
    const subs = profileUnsubsRef.current;
    return () => {
      subs.forEach((unsub) => unsub());
      subs.clear();
    };
  }, []);

  // Keyboard shortcuts: M = mute, D = deafen (when in voice and not typing), Esc = close modals
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (leaveConfirmTarget) setLeaveConfirmTarget(null);
        else if (changePinOpen) setChangePinOpen(false);
        else if (voiceSettingsOpen) setVoiceSettingsOpen(false);
        else if (createGroupOpen) setCreateGroupOpen(false);
        else if (editProfileOpen) setEditProfileOpen(false);
        else if (mobileMenuOpen) setMobileMenuOpen(false);
        return;
      }

      const target = e.target as HTMLElement | null;
      const isTyping =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable);
      if (isTyping || e.metaKey || e.ctrlKey || e.altKey || !voice.activeGroupId) return;
      if (voiceSettings.inputMode === 'ptt' && eventCollidesWithPtt(voiceSettings.pttKey, e)) return;

      if (e.key.toLowerCase() === 'm') {
        e.preventDefault();
        void voice.toggleMute();
      } else if (e.key.toLowerCase() === 'd') {
        e.preventDefault();
        void voice.toggleDeafen();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [changePinOpen, createGroupOpen, editProfileOpen, leaveConfirmTarget, mobileMenuOpen, voiceSettingsOpen, voiceSettings.inputMode, voiceSettings.pttKey, voice]);

  const { namedGroups, dmGroups } = useMemo(() => {
    const named: UserGroupIndex[] = [];
    const dms: UserGroupIndex[] = [];
    for (const g of displayUserGroups) {
      if (g.isDm) dms.push(g);
      else named.push(g);
    }
    return { namedGroups: named, dmGroups: dms };
  }, [displayUserGroups]);

  const handleNewDmUnread = useCallback(() => {
    if (voice.deafened) return;
    playVoiceTone('message', voiceSettings.outputVolume, voiceSettings.outputDeviceId);
  }, [voice.deafened, voiceSettings.outputVolume, voiceSettings.outputDeviceId]);

  const {
    unreadCounts: dmUnreadCounts,
    totalUnread: totalDmUnread,
    markRead: markDmRead,
  } = useUnreadCounts({
    uid,
    groups: dmGroups,
    userGroupsLoaded,
    activeGroupId,
    activeMessages: messages,
    storagePrefix: 'murmur_dm_read_v1_',
    onNewUnread: handleNewDmUnread,
  });

  // Group text chat unreads: silent number badge only (no sounds or window notifications)
  const { unreadCounts: groupUnreadCounts, markRead: markGroupRead } = useUnreadCounts({
    uid,
    groups: namedGroups,
    userGroupsLoaded,
    activeGroupId,
    activeMessages: messages,
    storagePrefix: 'murmur_group_read_v1_',
  });

  useEffect(() => {
    document.title =
      totalDmUnread > 0 ? `(${totalDmUnread > 99 ? '99+' : totalDmUnread}) Murmur` : 'Murmur';
    return () => {
      document.title = 'Murmur';
    };
  }, [totalDmUnread]);

  const acceptedFriends = useMemo(() => {
    if (!uid) return [];
    const list: UserProfile[] = [];
    for (const f of friendships) {
      if (f.status !== 'accepted') continue;
      const otherUid = f.participants.find((id) => id !== uid);
      if (!otherUid) continue;
      const p = profilesMap[otherUid];
      if (p) list.push(p);
    }
    return list.sort((a, b) => a.displayName.localeCompare(b.displayName));
  }, [friendships, profilesMap, uid]);

  const pendingIncomingCount = useMemo(
    () =>
      friendships.filter((f) => f.status === 'pending' && f.recipientId === uid).length,
    [friendships, uid],
  );

  const activeGroupMembers = useMemo<UserProfile[]>(() => {
    return activeMemberDocs.map(
      (m) =>
        profilesMap[m.uid] || {
          uid: m.uid,
          displayName: m.uid === profile?.uid ? profile.displayName : 'Friend',
          photoURL: m.uid === profile?.uid ? profile.photoURL : '',
          friendCode: '—',
        },
    );
  }, [activeMemberDocs, profilesMap, profile]);

  const activeGroupDisplayTitle = useMemo(() => {
    if (!activeGroupDoc) return '';
    if (!activeGroupDoc.isDm) return activeGroupDoc.name;
    const idxEntry = userGroups.find((g) => g.groupId === activeGroupDoc.id);
    if (idxEntry?.otherUid && profilesMap[idxEntry.otherUid]) {
      return profilesMap[idxEntry.otherUid].displayName;
    }
    const otherMember = activeGroupMembers.find((m) => m.uid !== uid);
    return otherMember?.displayName || activeGroupDoc.name;
  }, [activeGroupDoc, userGroups, profilesMap, activeGroupMembers, uid]);

  // Periodically re-evaluate stale voice peers even when no new Firestore snapshots arrive
  useEffect(() => {
    if (rawActiveGroupVoicePeers.length === 0) return;
    const timer = window.setInterval(() => {
      setVoiceStaleTick((n) => n + 1);
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [rawActiveGroupVoicePeers.length]);

  // If we view a group while NOT in voice and see our own orphaned presence doc, remove it
  useEffect(() => {
    if (!uid || !activeGroupId || voice.joining || voice.activeGroupId === activeGroupId) return;
    const hasOrphanSelf = rawActiveGroupVoicePeers.some((p) => p.uid === uid);
    if (!hasOrphanSelf) return;
    void deleteDoc(doc(db, 'groups', activeGroupId, 'voicePeers', uid)).catch(() => undefined);
  }, [uid, activeGroupId, voice.activeGroupId, voice.joining, rawActiveGroupVoicePeers]);

  const activeGroupVoicePeers = useMemo(() => {
    const now = Date.now();
    const isConnectedHere = Boolean(activeGroupId && voice.activeGroupId === activeGroupId);
    return rawActiveGroupVoicePeers.filter((p) => {
      if (p.uid === uid) return isConnectedHere;
      const hbMs = p.heartbeatAt?.toMillis?.() ?? now;
      return now - hbMs <= VOICE_PEER_STALE_MS;
    });
    // voiceStaleTick forces periodic staleness pruning when no snapshots arrive
  }, [rawActiveGroupVoicePeers, activeGroupId, voice.activeGroupId, uid, voiceStaleTick]);

  const voicePeersByGroup = useMemo(() => {
    const map: Record<string, VoicePeerRecord[]> = {};
    if (activeGroupId && activeGroupVoicePeers.length > 0) {
      map[activeGroupId] = activeGroupVoicePeers;
    }
    if (voice.activeGroupId && voice.peers.length > 0) {
      map[voice.activeGroupId] = voice.peers;
    }
    return map;
  }, [activeGroupId, activeGroupVoicePeers, voice.activeGroupId, voice.peers]);

  const handleCreateGroup = useCallback(
    async (name: string, friendUids: string[]) => {
      if (!uid) return;
      const { groupId: newGroupId, groupKey } = await createNamedGroup(
        uid,
        name,
        friendUids,
        e2ee.identity?.publicKeySpkiB64,
      );
      if (groupKey) {
        e2ee.cacheGroupKey(newGroupId, groupKey);
      }
      setActiveView({ kind: 'group', groupId: newGroupId });
    },
    [uid, e2ee],
  );

  const handleMessageFriend = useCallback(
    async (friend: UserProfile) => {
      if (!uid) return;
      try {
        const { groupId: dmGroupId, groupKey } = await openOrCreateDm(
          uid,
          friend.uid,
          friend.displayName,
          userGroups,
          e2ee.identity?.publicKeySpkiB64,
        );
        if (groupKey) {
          e2ee.cacheGroupKey(dmGroupId, groupKey);
        }
        setActiveView({ kind: 'group', groupId: dmGroupId });
      } catch {
        showToast(`Add ${friend.displayName} as a friend first to direct message them.`, false);
      }
    },
    [uid, userGroups, e2ee, showToast],
  );

  const handleSendFriendRequestToMember = useCallback(
    async (member: UserProfile) => {
      if (!uid) return;
      try {
        const result = await sendFriendRequestByCode(uid, member.friendCode, friendships);
        showToast(result.message, result.ok);
      } catch {
        showToast(`Could not send friend request to ${member.displayName}.`, false);
      }
    },
    [uid, friendships, showToast],
  );

  const handleAcceptFriendRequestFromMenu = useCallback(
    async (pairId: string, memberName: string) => {
      try {
        await acceptFriendRequest(pairId);
        showToast(`You are now friends with ${memberName}.`, true);
      } catch {
        showToast(`Could not accept friend request from ${memberName}.`, false);
      }
    },
    [showToast],
  );

  const handleRenameGroup = useCallback(
    async (nextName: string) => {
      if (!activeGroupDoc) return;
      const memberUids = activeMemberDocs.map((m) => m.uid);
      await renameGroup(activeGroupDoc.id, nextName, memberUids);
    },
    [activeGroupDoc, activeMemberDocs],
  );

  const handleAddFriendToGroup = useCallback(
    async (friendUid: string) => {
      if (!uid || !activeGroupDoc) return;
      const groupKey =
        e2ee.getCachedGroupKey(activeGroupDoc.id) ||
        (await e2ee.syncActiveGroupKeys(activeGroupDoc.id, activeMemberDocs, profilesMap));
      await addMemberToGroup(
        activeGroupDoc.id,
        activeGroupDoc.name,
        uid,
        friendUid,
        activeGroupDoc.memberCount,
        groupKey,
      );
    },
    [uid, activeGroupDoc, activeMemberDocs, profilesMap, e2ee],
  );

  const handleLeaveGroup = useCallback(async () => {
    if (!uid || !activeGroupDoc) return;
    const leavingId = activeGroupDoc.id;
    const leavingCount = activeGroupDoc.memberCount;
    setActiveView({ kind: 'friends' });
    if (voice.activeGroupId === leavingId) {
      await voice.leaveVoice();
    }
    await leaveGroup(leavingId, uid, leavingCount);
  }, [uid, activeGroupDoc, voice]);

  const handleRequestRenameGroupFromSidebar = useCallback((groupId: string) => {
    setActiveView({ kind: 'group', groupId });
    setPendingRenameGroupId(groupId);
  }, []);

  const handleClearPendingRename = useCallback(() => {
    setPendingRenameGroupId(null);
  }, []);

  const handleConfirmLeaveGroupById = useCallback(async () => {
    if (!uid || !leaveConfirmTarget) return;
    const targetId = leaveConfirmTarget.groupId;
    setLeaveConfirmTarget(null);
    if (activeView.kind === 'group' && activeView.groupId === targetId) {
      setActiveView({ kind: 'friends' });
    }
    if (voice.activeGroupId === targetId) {
      await voice.leaveVoice();
    }
    await leaveGroupById(targetId, uid);
  }, [uid, leaveConfirmTarget, activeView, voice]);

  const handleSendMessage = useCallback(
    async (body: string) => {
      if (!profile || !activeGroupDoc) return;
      const memberUids = activeMemberDocs.map((m) => m.uid);
      const groupKey =
        e2ee.getCachedGroupKey(activeGroupDoc.id) ||
        (await e2ee.syncActiveGroupKeys(activeGroupDoc.id, activeMemberDocs, profilesMap));
      if (!groupKey) {
        showToast('Unlock your encryption PIN first to send encrypted messages.', false);
        return;
      }
      await sendMessage(activeGroupDoc.id, profile, body, memberUids, groupKey);
    },
    [profile, activeGroupDoc, activeMemberDocs, profilesMap, e2ee, showToast],
  );

  const handleEditMessage = useCallback(
    async (messageId: string, body: string) => {
      if (!activeGroupDoc) return;
      const groupKey =
        e2ee.getCachedGroupKey(activeGroupDoc.id) ||
        (await e2ee.syncActiveGroupKeys(activeGroupDoc.id, activeMemberDocs, profilesMap));
      if (!groupKey) {
        showToast('Unlock your encryption PIN first to edit encrypted messages.', false);
        return;
      }
      await editMessage(activeGroupDoc.id, messageId, body, groupKey);
    },
    [activeGroupDoc, activeMemberDocs, profilesMap, e2ee, showToast],
  );

  const handleDeleteMessage = useCallback(
    async (messageId: string) => {
      if (!activeGroupDoc) return;
      await deleteMessage(activeGroupDoc.id, messageId);
    },
    [activeGroupDoc],
  );

  const handleToggleReaction = useCallback(
    async (messageId: string, emojiKey: EmojiKey, currentlyActive: boolean) => {
      if (!uid || !activeGroupDoc) return;
      await toggleReaction(activeGroupDoc.id, messageId, uid, emojiKey, currentlyActive);
    },
    [uid, activeGroupDoc],
  );

  const handleSignOut = useCallback(async () => {
    if (voice.activeGroupId) {
      await voice.leaveVoice();
    }
    if (uid) {
      await clearLocalIdentityKey(uid);
    }
    await signOut();
  }, [voice, uid, signOut]);

  if (!authReady) {
    return (
      <div className="flex h-screen w-full items-center justify-center bg-[#161514]">
        <span className="font-display text-lg font-medium tracking-tight text-[#9E9890]">
          Murmur
        </span>
      </div>
    );
  }

  if (!user || !profile) {
    return <SignInScreen theme={theme} onToggleTheme={handleCycleTheme} updater={updater} />;
  }

  // Overlay live displayName & photoURL from profilesMap onto messages and voice peers
  // so renaming or changing an avatar immediately updates every chat message & voice pill.
  const liveMessages = useMemo(
    () =>
      decryptedMessages.map((m) => {
        const liveProfile = profilesMap[m.authorId];
        if (!liveProfile) return m;
        if (
          liveProfile.displayName === m.authorName &&
          liveProfile.photoURL === m.authorPhoto
        ) {
          return m;
        }
        return {
          ...m,
          authorName: liveProfile.displayName,
          authorPhoto: liveProfile.photoURL,
        };
      }),
    [decryptedMessages, profilesMap],
  );

  const isInActiveGroupVoice = Boolean(
    activeGroupId && voice.activeGroupId === activeGroupId,
  );
  const currentVoicePeers = useMemo(() => {
    const raw = isInActiveGroupVoice ? voice.peers : activeGroupVoicePeers;
    return raw.map((peer) => {
      const liveProfile = profilesMap[peer.uid];
      if (!liveProfile) return peer;
      if (
        liveProfile.displayName === peer.displayName &&
        liveProfile.photoURL === peer.photoURL
      ) {
        return peer;
      }
      return {
        ...peer,
        displayName: liveProfile.displayName,
        photoURL: liveProfile.photoURL,
      };
    });
  }, [isInActiveGroupVoice, voice.peers, activeGroupVoicePeers, profilesMap]);

  return (
    <div className="flex h-screen w-full overflow-hidden bg-[#161514] text-[#EAE6E1]">
      <Sidebar
        profile={profile}
        activeView={activeView}
        groups={namedGroups}
        dms={dmGroups}
        profilesMap={profilesMap}
        pendingIncomingCount={pendingIncomingCount}
        groupUnreadCounts={groupUnreadCounts}
        dmUnreadCounts={dmUnreadCounts}
        voiceActiveGroupId={voice.activeGroupId}
        voiceActiveGroupName={voice.activeGroupName}
        voiceJoining={voice.joining}
        voiceJoiningGroupName={voice.joiningGroupName}
        voiceJoiningStage={voice.joiningStage}
        voiceConnectionState={voice.connectionState}
        voiceMuted={voice.muted}
        voiceDeafened={voice.deafened}
        voiceElapsedSeconds={voice.elapsedSeconds}
        voicePeersByGroup={voicePeersByGroup}
        onSelectFriends={() => setActiveView({ kind: 'friends' })}
        onSelectGroup={(groupId) => setActiveView({ kind: 'group', groupId })}
        onOpenCreateGroup={() => {
          setCreateGroupInitialUid(null);
          setCreateGroupOpen(true);
        }}
        onOpenEditProfile={() => setEditProfileOpen(true)}
        onOpenVoiceSettings={() => setVoiceSettingsOpen(true)}
        onToggleMute={() => void voice.toggleMute()}
        onToggleDeafen={() => void voice.toggleDeafen()}
        onLeaveVoice={() => void voice.leaveVoice()}
        onJoinVoiceForGroup={(groupId, groupName) => void voice.joinVoice(groupId, groupName)}
        onRequestRenameGroup={handleRequestRenameGroupFromSidebar}
        onRequestLeaveGroup={(groupId, groupName) => setLeaveConfirmTarget({ groupId, groupName })}
        onStartGroupWithFriend={(friendUid) => {
          setCreateGroupInitialUid(friendUid);
          setCreateGroupOpen(true);
        }}
        onMarkGroupRead={markGroupRead}
        onMarkDmRead={markDmRead}
        onSignOut={() => void handleSignOut()}
        updater={updater}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      {activeView.kind === 'friends' || !activeGroupDoc ? (
        <FriendsView
          currentProfile={profile}
          friendships={friendships}
          profilesMap={profilesMap}
          onSendRequest={(code) => sendFriendRequestByCode(profile.uid, code, friendships)}
          onAcceptRequest={acceptFriendRequest}
          onRemoveFriendship={removeFriendship}
          onMessageFriend={handleMessageFriend}
          onStartGroupWithFriend={(friendUid) => {
            setCreateGroupInitialUid(friendUid);
            setCreateGroupOpen(true);
          }}
          onOpenCreateGroup={() => {
            setCreateGroupInitialUid(null);
            setCreateGroupOpen(true);
          }}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
        />
      ) : (
        <GroupChatView
          currentUser={profile}
          group={activeGroupDoc}
          displayTitle={activeGroupDisplayTitle}
          members={activeGroupMembers}
          friends={acceptedFriends}
          friendships={friendships}
          messages={liveMessages}
          reactions={reactions}
          loadingMessages={loadingMessages}
          isEncrypted={Boolean(activeGroupId && e2ee.getCachedGroupKey(activeGroupId))}
          voicePeers={currentVoicePeers}
          voiceSpeakingMap={isInActiveGroupVoice ? voice.speakingMap : {}}
          isInThisVoiceRoom={isInActiveGroupVoice}
          isInAnotherVoiceRoom={Boolean(
            voice.activeGroupId && voice.activeGroupId !== activeGroupDoc.id,
          )}
          voiceJoining={voice.joining}
          voiceJoiningGroupId={voice.joiningGroupId}
          voiceJoiningStage={voice.joiningStage}
          voiceConnectionState={voice.connectionState}
          voiceMuted={voice.muted}
          voiceDeafened={voice.deafened}
          voiceElapsedSeconds={voice.elapsedSeconds}
          voiceInputMode={voiceSettings.inputMode}
          voicePttKey={voiceSettings.pttKey}
          voicePttActive={voice.pttActive}
          voiceError={voice.voiceError}
          voiceOutputDeviceId={voiceSettings.outputDeviceId}
          voiceUsingTurnRelay={voice.usingTurnRelay}
          screenSharing={voice.screenSharing}
          startingScreenShare={voice.startingScreenShare}
          localScreenStream={voice.localScreenStream}
          localStreamStats={voice.localStreamStats}
          localStreamMeta={voice.localStreamMeta}
          availableStreams={voice.availableStreams}
          watchingUid={voice.watchingUid}
          watchedStream={voice.watchedStream}
          streamVolume={voice.streamVolume}
          streamMuted={voice.streamMuted}
          detailsOpen={detailsOpen}
          pendingRenameGroupId={pendingRenameGroupId}
          onClearPendingRename={handleClearPendingRename}
          onRequestLeaveGroup={() =>
            setLeaveConfirmTarget({ groupId: activeGroupDoc.id, groupName: activeGroupDoc.name })
          }
          onToggleDetails={() => setDetailsOpen((prev) => !prev)}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onOpenVoiceSettings={() => setVoiceSettingsOpen(true)}
          onOpenEditProfile={() => setEditProfileOpen(true)}
          onMessageMember={(member) => void handleMessageFriend(member)}
          onStartGroupWithMember={(memberUid) => {
            setCreateGroupInitialUid(memberUid);
            setCreateGroupOpen(true);
          }}
          onSendFriendRequestToMember={(member) => void handleSendFriendRequestToMember(member)}
          onAcceptFriendRequest={(pairId, memberName) =>
            void handleAcceptFriendRequestFromMenu(pairId, memberName)
          }
          onRenameGroup={handleRenameGroup}
          onAddFriendToGroup={handleAddFriendToGroup}
          onLeaveGroup={handleLeaveGroup}
          onSendMessage={handleSendMessage}
          onEditMessage={handleEditMessage}
          onDeleteMessage={handleDeleteMessage}
          onToggleReaction={handleToggleReaction}
          onJoinVoice={() => voice.joinVoice(activeGroupDoc.id, activeGroupDisplayTitle)}
          onLeaveVoice={voice.leaveVoice}
          onToggleMute={voice.toggleMute}
          onToggleDeafen={voice.toggleDeafen}
          onClearVoiceError={voice.clearVoiceError}
          onStartScreenShare={voice.startScreenShare}
          onStopScreenShare={voice.stopScreenShare}
          onWatchStream={voice.watchStream}
          onStopWatchingStream={voice.stopWatchingStream}
          onSetStreamVolume={voice.setStreamVolume}
          onSetStreamMuted={voice.setStreamMuted}
        />
      )}

      {createGroupOpen && (
        <CreateGroupModal
          friends={acceptedFriends}
          initialSelectedUid={createGroupInitialUid}
          onClose={() => {
            setCreateGroupOpen(false);
            setCreateGroupInitialUid(null);
          }}
          onCreate={handleCreateGroup}
        />
      )}

      {editProfileOpen && (
        <EditProfileModal
          profile={profile}
          onClose={() => setEditProfileOpen(false)}
          onSaveProfile={saveProfile}
        />
      )}

      {voiceSettingsOpen && (
        <VoiceSettingsModal
          settings={voiceSettings}
          isInVoice={Boolean(voice.activeGroupId)}
          liveMicLevel={voice.liveMicLevel}
          updater={updater}
          theme={theme}
          onChangeTheme={handleSelectTheme}
          e2eeReady={e2ee.status === 'ready'}
          onOpenChangePin={() => setChangePinOpen(true)}
          onChange={handleVoiceSettingsChange}
          onClose={() => setVoiceSettingsOpen(false)}
        />
      )}

      {(e2ee.status === 'needs-setup' || e2ee.status === 'needs-unlock' || changePinOpen) && (
        <E2eePinModal
          mode={
            changePinOpen
              ? 'change'
              : e2ee.status === 'needs-unlock'
                ? 'unlock'
                : 'setup'
          }
          onSetupPin={async (pin) => {
            await e2ee.setupPin(pin);
            showToast('End-to-end encryption enabled with your PIN.', true);
          }}
          onUnlockPin={async (pin) => {
            await e2ee.unlockWithPin(pin);
            showToast('Encrypted messages unlocked.', true);
          }}
          onResetWithNewPin={async (newPin) => {
            await e2ee.resetIdentityWithNewPin(newPin);
            showToast('Encryption key reset with your new PIN.', true);
          }}
          onChangePin={async (curPin, newPin) => {
            await e2ee.changePin(curPin, newPin);
            showToast('Encryption PIN updated.', true);
          }}
          onClose={changePinOpen ? () => setChangePinOpen(false) : undefined}
          onSignOut={() => void handleSignOut()}
        />
      )}

      {leaveConfirmTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="leave-group-confirm-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setLeaveConfirmTarget(null);
          }}
        >
          <div className="w-full max-w-xs rounded-xl border border-[rgba(255,248,240,0.1)] bg-[#1E1C1A] p-5 text-[#EAE6E1]">
            <h2 id="leave-group-confirm-title" className="text-base font-semibold">
              Leave “{leaveConfirmTarget.groupName}”?
            </h2>
            <p className="mt-1.5 text-xs leading-relaxed text-[#9E9890]">
              You will be removed from this group and its voice room until someone adds you back.
            </p>
            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setLeaveConfirmTarget(null)}
                className="rounded-lg px-3.5 py-1.5 text-xs font-medium text-[#9E9890] transition-colors hover:bg-[#262422] hover:text-[#EAE6E1]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmLeaveGroupById()}
                className="rounded-lg bg-[#C96D61] px-3.5 py-1.5 text-xs font-medium text-[#161514] transition-opacity hover:opacity-90"
              >
                Leave group
              </button>
            </div>
          </div>
        </div>
      )}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-5 right-5 z-[90] rounded-xl border px-4 py-2.5 text-xs font-medium shadow-xl shadow-black/50 ${
            toast.ok
              ? 'border-[rgba(255,248,240,0.12)] bg-[#1E1C1A] text-[#EAE6E1]'
              : 'border-[#C96D61]/35 bg-[#1E1C1A] text-[#E5A39B]'
          }`}
        >
          {toast.text}
        </div>
      )}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <FirebaseProvider>
        <ContextMenuProvider>
          <HearthWorkspace />
        </ContextMenuProvider>
      </FirebaseProvider>
    </ErrorBoundary>
  );
}
