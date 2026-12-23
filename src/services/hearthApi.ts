import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import {
  createSafeId,
  generateFriendCode,
  normalizeFriendCode,
  pairIdFor,
  SCHEMA_LIMITS,
  type EmojiKey,
} from '../lib/constants';
import { isPresetAvatar } from '../lib/avatarPresets';
import {
  encryptMessageBody,
  encryptPreviewText,
  generateGroupKey,
  wrapGroupKeyForMember,
} from '../lib/e2ee';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import type {
  FriendshipRecord,
  GroupMemberRecord,
  UserGroupIndex,
  UserProfile,
} from '../types/hearth';

export async function ensureUserProfile(user: {
  uid: string;
  displayName: string | null;
  photoURL: string | null;
  email: string | null;
}): Promise<UserProfile> {
  const profilePath = `profiles/${user.uid}`;
  try {
    const profileRef = doc(db, 'profiles', user.uid);
    const snap = await getDoc(profileRef);
    if (snap.exists()) {
      return snap.data() as UserProfile;
    }

    const safeName = (user.displayName || user.email?.split('@')[0] || 'Friend')
      .trim()
      .slice(0, SCHEMA_LIMITS.DISPLAY_NAME_MAX);
    // Default to empty so avatars fall back to initials instead of locking to a Google photo.
    const safePhoto = '';
    const safeEmail = (user.email || '').slice(0, SCHEMA_LIMITS.EMAIL_MAX);

    let chosenCode = generateFriendCode();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const codeRef = doc(db, 'friendCodes', chosenCode);
      const codeSnap = await getDoc(codeRef);
      if (!codeSnap.exists()) break;
      chosenCode = generateFriendCode();
    }

    const batch = writeBatch(db);
    batch.set(profileRef, {
      uid: user.uid,
      displayName: safeName,
      photoURL: safePhoto,
      friendCode: chosenCode,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'users_private', user.uid), {
      uid: user.uid,
      email: safeEmail,
      friendCode: chosenCode,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'friendCodes', chosenCode), {
      code: chosenCode,
      uid: user.uid,
      createdAt: serverTimestamp(),
    });
    await batch.commit();

    return {
      uid: user.uid,
      displayName: safeName,
      photoURL: safePhoto,
      friendCode: chosenCode,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, profilePath);
  }
}

export function normalizePhotoUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (isPresetAvatar(trimmed)) return trimmed;
  if (trimmed.length > SCHEMA_LIMITS.PHOTO_URL_MAX) {
    throw new Error(`Image URL must be ${SCHEMA_LIMITS.PHOTO_URL_MAX} characters or fewer.`);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Enter a valid http:// or https:// image URL, or pick a built-in avatar.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Image URL must start with https:// or http://.');
  }
  return trimmed;
}

export async function updateUserProfile(
  uid: string,
  updates: { displayName: string; photoURL: string },
): Promise<{ displayName: string; photoURL: string }> {
  const safeName = updates.displayName.trim().slice(0, SCHEMA_LIMITS.DISPLAY_NAME_MAX);
  if (safeName.length < SCHEMA_LIMITS.DISPLAY_NAME_MIN) {
    throw new Error('Display name cannot be empty.');
  }
  const safePhoto = normalizePhotoUrl(updates.photoURL);
  const path = `profiles/${uid}`;
  try {
    await updateDoc(doc(db, 'profiles', uid), {
      displayName: safeName,
      photoURL: safePhoto,
      updatedAt: serverTimestamp(),
    });
    return { displayName: safeName, photoURL: safePhoto };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateDisplayName(uid: string, nextName: string): Promise<string> {
  const safeName = nextName.trim().slice(0, SCHEMA_LIMITS.DISPLAY_NAME_MAX);
  if (safeName.length < SCHEMA_LIMITS.DISPLAY_NAME_MIN) {
    throw new Error('Display name cannot be empty.');
  }
  const path = `profiles/${uid}`;
  try {
    await updateDoc(doc(db, 'profiles', uid), {
      displayName: safeName,
      updatedAt: serverTimestamp(),
    });
    return safeName;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function fetchProfilesMap(uids: string[]): Promise<Record<string, UserProfile>> {
  const unique = Array.from(new Set(uids.filter(Boolean))).slice(0, 50);
  const map: Record<string, UserProfile> = {};
  await Promise.all(
    unique.map(async (uid) => {
      try {
        const snap = await getDoc(doc(db, 'profiles', uid));
        if (snap.exists()) {
          map[uid] = snap.data() as UserProfile;
        }
      } catch (error) {
        console.warn(`Could not load profile ${uid}`, error);
      }
    }),
  );
  return map;
}

export async function sendFriendRequestByCode(
  currentUserUid: string,
  rawCode: string,
  existingFriendships: FriendshipRecord[],
): Promise<{ ok: boolean; message: string; profile?: UserProfile }> {
  const code = normalizeFriendCode(rawCode);
  if (
    code.length < SCHEMA_LIMITS.FRIEND_CODE_MIN ||
    code.length > SCHEMA_LIMITS.FRIEND_CODE_MAX ||
    !SCHEMA_LIMITS.FRIEND_CODE_PATTERN.test(code)
  ) {
    return {
      ok: false,
      message: 'Enter a valid friend code (for example, K7NP-4M9W).',
    };
  }

  let targetUid: string | null = null;
  try {
    const codeSnap = await getDoc(doc(db, 'friendCodes', code));
    if (!codeSnap.exists()) {
      return { ok: false, message: `No user found with code ${code}.` };
    }
    targetUid = (codeSnap.data() as { uid: string }).uid;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `friendCodes/${code}`);
  }

  if (!targetUid || targetUid === currentUserUid) {
    return { ok: false, message: 'That is your own friend code.' };
  }

  const pairId = pairIdFor(currentUserUid, targetUid);
  const existing = existingFriendships.find((f) => f.pairId === pairId);
  if (existing) {
    if (existing.status === 'accepted') {
      return { ok: false, message: 'You are already friends.' };
    }
    if (existing.requesterId === currentUserUid) {
      return { ok: false, message: 'Friend request already sent.' };
    }
    return { ok: false, message: 'They already sent you a request—accept it in Requests.' };
  }

  const targetProfileSnap = await getDoc(doc(db, 'profiles', targetUid));
  if (!targetProfileSnap.exists()) {
    return { ok: false, message: 'User profile is unavailable.' };
  }
  const targetProfile = targetProfileSnap.data() as UserProfile;

  const sortedParticipants: [string, string] =
    currentUserUid < targetUid ? [currentUserUid, targetUid] : [targetUid, currentUserUid];

  try {
    await setDoc(doc(db, 'friendships', pairId), {
      pairId,
      participants: sortedParticipants,
      requesterId: currentUserUid,
      recipientId: targetUid,
      status: 'pending',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return {
      ok: true,
      message: `Sent a friend request to ${targetProfile.displayName}.`,
      profile: targetProfile,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `friendships/${pairId}`);
  }
}

export async function acceptFriendRequest(pairId: string): Promise<void> {
  const path = `friendships/${pairId}`;
  try {
    await updateDoc(doc(db, 'friendships', pairId), {
      status: 'accepted',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function removeFriendship(pairId: string): Promise<void> {
  const path = `friendships/${pairId}`;
  try {
    await deleteDoc(doc(db, 'friendships', pairId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function createNamedGroup(
  creatorUid: string,
  name: string,
  selectedFriendUids: string[],
  creatorPublicKey?: string | null,
): Promise<{ groupId: string; groupKey: CryptoKey | null }> {
  const safeName = name.trim().slice(0, SCHEMA_LIMITS.GROUP_NAME_MAX);
  if (!safeName) throw new Error('Group name is required.');

  const uniqueFriends = Array.from(
    new Set(selectedFriendUids.filter((id) => id && id !== creatorUid)),
  ).slice(0, SCHEMA_LIMITS.GROUP_MEMBER_MAX - 1);
  const allMembers = [creatorUid, ...uniqueFriends];
  const groupId = createSafeId('grp');

  let groupKey: CryptoKey | null = null;
  const wrappedKeysByUid: Record<string, string> = {};
  if (creatorPublicKey) {
    try {
      groupKey = await generateGroupKey();
      const memberProfiles = await fetchProfilesMap(allMembers);
      await Promise.all(
        allMembers.map(async (memberUid) => {
          const pub =
            memberUid === creatorUid
              ? creatorPublicKey
              : memberProfiles[memberUid]?.e2eePublicKey;
          if (!pub) return;
          wrappedKeysByUid[memberUid] = await wrapGroupKeyForMember(
            groupKey!,
            pub,
            groupId,
            memberUid,
          );
        }),
      );
    } catch (err) {
      console.warn('Could not wrap initial group E2EE keys:', err);
      groupKey = null;
    }
  }

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'groups', groupId), {
      id: groupId,
      name: safeName,
      isDm: false,
      dmKey: '',
      creatorId: creatorUid,
      memberCount: allMembers.length,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    for (const memberUid of allMembers) {
      const memberPayload: Record<string, unknown> = {
        uid: memberUid,
        groupId,
        addedBy: creatorUid,
        joinedAt: serverTimestamp(),
      };
      if (wrappedKeysByUid[memberUid]) {
        memberPayload.wrappedKey = wrappedKeysByUid[memberUid];
      }
      batch.set(doc(db, 'groups', groupId, 'members', memberUid), memberPayload);
      batch.set(doc(db, 'users', memberUid, 'groups', groupId), {
        groupId,
        uid: memberUid,
        name: safeName,
        isDm: false,
        otherUid: '',
        lastMessagePreview: 'Voice room open · Say hello',
        joinedAt: serverTimestamp(),
        lastActivityAt: serverTimestamp(),
      });
    }

    await batch.commit();
    return { groupId, groupKey };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `groups/${groupId}`);
  }
}

export async function openOrCreateDm(
  currentUid: string,
  friendUid: string,
  friendDisplayName: string,
  existingGroups: UserGroupIndex[],
  currentUserPublicKey?: string | null,
): Promise<{ groupId: string; groupKey: CryptoKey | null }> {
  const existingDm = existingGroups.find((g) => g.isDm && g.otherUid === friendUid);
  if (existingDm) return { groupId: existingDm.groupId, groupKey: null };

  const dmKey = pairIdFor(currentUid, friendUid);
  const groupId = `dm_${dmKey}`.slice(0, SCHEMA_LIMITS.ID_MAX);

  // Check if the group document already exists for us
  try {
    const existingSnap = await getDoc(doc(db, 'users', currentUid, 'groups', groupId));
    if (existingSnap.exists()) return { groupId, groupKey: null };
  } catch {
    // Proceed to create
  }

  const safeFriendLabel = friendDisplayName.trim().slice(0, SCHEMA_LIMITS.GROUP_NAME_MAX) || 'Direct Message';

  let groupKey: CryptoKey | null = null;
  let currentWrappedKey = '';
  let friendWrappedKey = '';
  if (currentUserPublicKey) {
    try {
      groupKey = await generateGroupKey();
      currentWrappedKey = await wrapGroupKeyForMember(
        groupKey,
        currentUserPublicKey,
        groupId,
        currentUid,
      );
      const friendSnap = await getDoc(doc(db, 'profiles', friendUid));
      const friendPub = friendSnap.exists()
        ? (friendSnap.data() as UserProfile).e2eePublicKey
        : undefined;
      if (friendPub) {
        friendWrappedKey = await wrapGroupKeyForMember(groupKey, friendPub, groupId, friendUid);
      }
    } catch (err) {
      console.warn('Could not wrap initial DM E2EE keys:', err);
      groupKey = null;
    }
  }

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'groups', groupId), {
      id: groupId,
      name: safeFriendLabel,
      isDm: true,
      dmKey,
      creatorId: currentUid,
      memberCount: 2,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    const myMemberPayload: Record<string, unknown> = {
      uid: currentUid,
      groupId,
      addedBy: currentUid,
      joinedAt: serverTimestamp(),
    };
    if (currentWrappedKey) myMemberPayload.wrappedKey = currentWrappedKey;
    batch.set(doc(db, 'groups', groupId, 'members', currentUid), myMemberPayload);

    const friendMemberPayload: Record<string, unknown> = {
      uid: friendUid,
      groupId,
      addedBy: currentUid,
      joinedAt: serverTimestamp(),
    };
    if (friendWrappedKey) friendMemberPayload.wrappedKey = friendWrappedKey;
    batch.set(doc(db, 'groups', groupId, 'members', friendUid), friendMemberPayload);

    batch.set(doc(db, 'users', currentUid, 'groups', groupId), {
      groupId,
      uid: currentUid,
      name: safeFriendLabel,
      isDm: true,
      otherUid: friendUid,
      lastMessagePreview: 'Direct chat ready',
      joinedAt: serverTimestamp(),
      lastActivityAt: serverTimestamp(),
    });
    batch.set(doc(db, 'users', friendUid, 'groups', groupId), {
      groupId,
      uid: friendUid,
      name: safeFriendLabel,
      isDm: true,
      otherUid: currentUid,
      lastMessagePreview: 'Direct chat ready',
      joinedAt: serverTimestamp(),
      lastActivityAt: serverTimestamp(),
    });
    await batch.commit();
    return { groupId, groupKey };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `groups/${groupId}`);
  }
}

export async function renameGroup(
  groupId: string,
  nextName: string,
  memberUids: string[],
): Promise<string> {
  const safeName = nextName.trim().slice(0, SCHEMA_LIMITS.GROUP_NAME_MAX);
  if (!safeName) throw new Error('Group name cannot be empty.');
  const path = `groups/${groupId}`;
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'groups', groupId), {
      name: safeName,
      updatedAt: serverTimestamp(),
    });
    for (const uid of memberUids) {
      batch.update(doc(db, 'users', uid, 'groups', groupId), {
        name: safeName,
        lastActivityAt: serverTimestamp(),
      });
    }
    await batch.commit();
    return safeName;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function addMemberToGroup(
  groupId: string,
  groupName: string,
  addedByUid: string,
  newMemberUid: string,
  currentMemberCount: number,
  groupKey?: CryptoKey | null,
): Promise<void> {
  if (currentMemberCount >= SCHEMA_LIMITS.GROUP_MEMBER_MAX) {
    throw new Error('This group has reached its member limit.');
  }
  const safeName = groupName.trim().slice(0, SCHEMA_LIMITS.GROUP_NAME_MAX) || 'Group';
  const path = `groups/${groupId}/members/${newMemberUid}`;

  let wrappedKey = '';
  if (groupKey) {
    try {
      const snap = await getDoc(doc(db, 'profiles', newMemberUid));
      const newMemberPub = snap.exists()
        ? (snap.data() as UserProfile).e2eePublicKey
        : undefined;
      if (newMemberPub) {
        wrappedKey = await wrapGroupKeyForMember(groupKey, newMemberPub, groupId, newMemberUid);
      }
    } catch (err) {
      console.warn('Could not wrap E2EE key for added member:', err);
    }
  }

  try {
    const batch = writeBatch(db);
    const memberPayload: Record<string, unknown> = {
      uid: newMemberUid,
      groupId,
      addedBy: addedByUid,
      joinedAt: serverTimestamp(),
    };
    if (wrappedKey) memberPayload.wrappedKey = wrappedKey;
    batch.set(doc(db, 'groups', groupId, 'members', newMemberUid), memberPayload);
    batch.set(doc(db, 'users', newMemberUid, 'groups', groupId), {
      groupId,
      uid: newMemberUid,
      name: safeName,
      isDm: false,
      otherUid: '',
      lastMessagePreview: 'Added to group',
      joinedAt: serverTimestamp(),
      lastActivityAt: serverTimestamp(),
    });
    batch.update(doc(db, 'groups', groupId), {
      memberCount: currentMemberCount + 1,
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function leaveGroup(
  groupId: string,
  uid: string,
  currentMemberCount: number,
): Promise<void> {
  const path = `groups/${groupId}/members/${uid}`;
  try {
    const batch = writeBatch(db);
    if (currentMemberCount > 1) {
      batch.update(doc(db, 'groups', groupId), {
        memberCount: currentMemberCount - 1,
        updatedAt: serverTimestamp(),
      });
    }
    batch.delete(doc(db, 'groups', groupId, 'members', uid));
    batch.delete(doc(db, 'users', uid, 'groups', groupId));
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function leaveGroupById(groupId: string, uid: string): Promise<void> {
  const snap = await getDoc(doc(db, 'groups', groupId));
  const memberCount = snap.exists()
    ? Number((snap.data() as { memberCount?: unknown }).memberCount ?? 1)
    : 1;
  await leaveGroup(groupId, uid, memberCount);
}

export async function sendMessage(
  groupId: string,
  author: UserProfile,
  rawBody: string,
  memberUids: string[],
  groupKey?: CryptoKey | null,
): Promise<string> {
  const body = rawBody.trim().slice(0, SCHEMA_LIMITS.MESSAGE_MAX);
  if (!body) throw new Error('Message cannot be empty.');
  const messageId = createSafeId('msg');
  const plainPreview = `${author.displayName.split(' ')[0]}: ${body}`.slice(0, 90);

  const storedBody = groupKey
    ? await encryptMessageBody(body, groupKey, groupId, messageId)
    : body;
  const storedPreview = groupKey
    ? await encryptPreviewText(plainPreview, groupKey, groupId)
    : plainPreview.slice(0, SCHEMA_LIMITS.PREVIEW_MAX);

  const path = `groups/${groupId}/messages/${messageId}`;
  try {
    await setDoc(doc(db, 'groups', groupId, 'messages', messageId), {
      id: messageId,
      groupId,
      authorId: author.uid,
      authorName: author.displayName.slice(0, SCHEMA_LIMITS.DISPLAY_NAME_MAX),
      authorPhoto: (author.photoURL || '').slice(0, SCHEMA_LIMITS.PHOTO_URL_MAX),
      body: storedBody,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    // Update sidebar previews in parallel best-effort so a stale member doc never fails the sent message
    const targetUids = Array.from(new Set([author.uid, ...memberUids])).slice(0, SCHEMA_LIMITS.GROUP_MEMBER_MAX);
    void Promise.allSettled(
      targetUids.map((uid) =>
        updateDoc(doc(db, 'users', uid, 'groups', groupId), {
          lastMessagePreview: storedPreview,
          lastActivityAt: serverTimestamp(),
        }),
      ),
    );

    return messageId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function editMessage(
  groupId: string,
  messageId: string,
  nextBody: string,
  groupKey?: CryptoKey | null,
): Promise<void> {
  const body = nextBody.trim().slice(0, SCHEMA_LIMITS.MESSAGE_MAX);
  if (!body) return;
  const storedBody = groupKey
    ? await encryptMessageBody(body, groupKey, groupId, messageId)
    : body;
  const path = `groups/${groupId}/messages/${messageId}`;
  try {
    await updateDoc(doc(db, 'groups', groupId, 'messages', messageId), {
      body: storedBody,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteMessage(groupId: string, messageId: string): Promise<void> {
  const path = `groups/${groupId}/messages/${messageId}`;
  try {
    await deleteDoc(doc(db, 'groups', groupId, 'messages', messageId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function toggleReaction(
  groupId: string,
  messageId: string,
  userId: string,
  emojiKey: EmojiKey,
  currentlyActive: boolean,
): Promise<void> {
  const reactionId = `${messageId}_${userId}_${emojiKey}`;
  const path = `groups/${groupId}/reactions/${reactionId}`;
  try {
    if (currentlyActive) {
      await deleteDoc(doc(db, 'groups', groupId, 'reactions', reactionId));
    } else {
      await setDoc(doc(db, 'groups', groupId, 'reactions', reactionId), {
        id: reactionId,
        groupId,
        messageId,
        userId,
        emojiKey,
        createdAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(
      error,
      currentlyActive ? OperationType.DELETE : OperationType.CREATE,
      path,
    );
  }
}

export async function fetchGroupMembers(groupId: string): Promise<GroupMemberRecord[]> {
  const path = `groups/${groupId}/members`;
  try {
    const snap = await getDocs(query(collection(db, 'groups', groupId, 'members'), limit(50)));
    return snap.docs.map((d) => d.data() as GroupMemberRecord);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}
