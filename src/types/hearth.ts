import type { Timestamp } from 'firebase/firestore';
import type { EmojiKey } from '../lib/constants';

export interface UserProfile {
  uid: string;
  displayName: string;
  photoURL: string;
  friendCode: string;
  e2eePublicKey?: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface FriendshipRecord {
  pairId: string;
  participants: [string, string];
  requesterId: string;
  recipientId: string;
  status: 'pending' | 'accepted';
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface GroupRecord {
  id: string;
  name: string;
  isDm: boolean;
  dmKey: string;
  creatorId: string;
  memberCount: number;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface GroupMemberRecord {
  uid: string;
  groupId: string;
  addedBy: string;
  wrappedKey?: string;
  joinedAt?: Timestamp | null;
}

export interface UserGroupIndex {
  groupId: string;
  uid: string;
  name: string;
  isDm: boolean;
  otherUid: string;
  lastMessagePreview: string;
  joinedAt?: Timestamp | null;
  lastActivityAt?: Timestamp | null;
}

export interface MessageRecord {
  id: string;
  groupId: string;
  authorId: string;
  authorName: string;
  authorPhoto: string;
  body: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface ReactionRecord {
  id: string;
  groupId: string;
  messageId: string;
  userId: string;
  emojiKey: EmojiKey;
  createdAt?: Timestamp | null;
}

export interface VoicePeerRecord {
  uid: string;
  groupId: string;
  displayName: string;
  photoURL: string;
  muted: boolean;
  deafened: boolean;
  speaking: boolean;
  joinedAt?: Timestamp | null;
  heartbeatAt?: Timestamp | null;
}

export interface VoiceSignalRecord {
  id: string;
  groupId: string;
  fromUid: string;
  toUid: string;
  signalType: 'offer' | 'answer' | 'ice';
  sdpType: string;
  sdp: string;
  candidate: string;
  sdpMid: string;
  sdpMLineIndex: number;
  createdAt?: Timestamp | null;
}

export type ActiveView =
  | { kind: 'friends' }
  | { kind: 'group'; groupId: string };
