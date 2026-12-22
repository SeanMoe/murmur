import {
  collection,
  getDocs,
  limit,
  orderBy,
  query,
  Timestamp,
  where,
} from 'firebase/firestore';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { db } from '../lib/firebase';
import type { MessageRecord, UserGroupIndex } from '../types/hearth';

const DEFAULT_STORAGE_PREFIX = 'murmur_dm_read_v1_';
const UNREAD_QUERY_LIMIT = 25;
const CHIME_THROTTLE_MS = 2000;
const PLACEHOLDER_PREVIEWS = new Set([
  'Direct chat ready',
  'Voice room open · Say hello',
  'Added to group',
]);

interface StoredReadState {
  initialized: boolean;
  readMap: Record<string, number>;
}

function loadStoredReadState(storagePrefix: string, uid: string): StoredReadState {
  if (typeof window === 'undefined') {
    return { initialized: false, readMap: {} };
  }
  try {
    const raw = window.localStorage.getItem(`${storagePrefix}${uid}`);
    if (!raw) return { initialized: false, readMap: {} };
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') {
      return { initialized: false, readMap: {} };
    }
    const clean: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
        clean[k] = v;
      }
    }
    return { initialized: true, readMap: clean };
  } catch {
    return { initialized: false, readMap: {} };
  }
}

function saveReadMap(storagePrefix: string, uid: string, readMap: Record<string, number>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(`${storagePrefix}${uid}`, JSON.stringify(readMap));
  } catch {
    // Ignore storage quota / private mode errors
  }
}

interface UseUnreadCountsOptions {
  uid: string | null;
  groups: UserGroupIndex[];
  userGroupsLoaded: boolean;
  activeGroupId: string | null;
  activeMessages: MessageRecord[];
  storagePrefix?: string;
  onNewUnread?: () => void;
}

export interface UnreadCountsState {
  unreadCounts: Record<string, number>;
  totalUnread: number;
  markRead: (groupId: string) => void;
}

/**
 * Tracks per-conversation unread message counts using server-anchored read watermarks
 * persisted in localStorage. Performs zero Firestore reads for already-read chats,
 * and queries only chats whose `lastActivityAt` exceeds the user's watermark.
 */
export function useUnreadCounts({
  uid,
  groups,
  userGroupsLoaded,
  activeGroupId,
  activeMessages,
  storagePrefix = DEFAULT_STORAGE_PREFIX,
  onNewUnread,
}: UseUnreadCountsOptions): UnreadCountsState {
  const [readMap, setReadMap] = useState<Record<string, number>>({});
  const [initialized, setInitialized] = useState(false);
  const [unreadCounts, setUnreadCounts] = useState<Record<string, number>>({});
  const [isPageVisible, setIsPageVisible] = useState<boolean>(() =>
    typeof document === 'undefined' ? true : !document.hidden,
  );

  // Refs to avoid redundant Firestore queries and prevent chime spam on startup
  const queriedSignatureRef = useRef<Record<string, string>>({});
  const unreadCountsRef = useRef<Record<string, number>>({});
  const initialScanDoneRef = useRef(false);
  const lastChimeAtRef = useRef(0);
  const onNewUnreadRef = useRef(onNewUnread);

  useEffect(() => {
    onNewUnreadRef.current = onNewUnread;
  }, [onNewUnread]);

  useEffect(() => {
    unreadCountsRef.current = unreadCounts;
  }, [unreadCounts]);

  // Track window/tab visibility so minimized windows still accrue unread indicators
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const handleVisibility = () => {
      setIsPageVisible(!document.hidden);
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, []);

  // Load persisted read watermarks when user changes
  useEffect(() => {
    queriedSignatureRef.current = {};
    unreadCountsRef.current = {};
    initialScanDoneRef.current = false;
    setUnreadCounts({});

    if (!uid) {
      setReadMap({});
      setInitialized(false);
      return;
    }

    const stored = loadStoredReadState(storagePrefix, uid);
    setReadMap(stored.readMap);
    setInitialized(stored.initialized);
  }, [uid, storagePrefix]);

  // First-run seeding: mark existing chats as read so old conversations don't show stale badges
  useEffect(() => {
    if (!uid || !userGroupsLoaded || initialized) return;

    const seeded: Record<string, number> = {};
    for (const g of groups) {
      seeded[g.groupId] = g.lastActivityAt?.toMillis?.() ?? 1;
    }
    saveReadMap(storagePrefix, uid, seeded);
    setReadMap(seeded);
    setInitialized(true);
    initialScanDoneRef.current = true;
  }, [uid, storagePrefix, userGroupsLoaded, initialized, groups]);

  const updateReadWatermark = useCallback(
    (groupId: string, watermarkMs: number) => {
      if (!uid) return;
      setReadMap((prev) => {
        const current = prev[groupId] ?? 0;
        const nextVal = Math.max(current, watermarkMs);
        if (nextVal === current && groupId in prev) return prev;
        const next = { ...prev, [groupId]: nextVal };
        saveReadMap(storagePrefix, uid, next);
        return next;
      });
      setUnreadCounts((prev) => {
        if (!prev[groupId]) return prev;
        const next = { ...prev };
        delete next[groupId];
        return next;
      });
    },
    [uid, storagePrefix],
  );

  // Explicit helper for "Mark as read" context action or immediate click feedback
  const markRead = useCallback(
    (groupId: string) => {
      const target = groups.find((g) => g.groupId === groupId);
      const activityMs = target?.lastActivityAt?.toMillis?.() ?? 0;
      let latestMsgMs = 0;
      for (const m of activeMessages) {
        if (m.groupId === groupId) {
          const ts = m.createdAt?.toMillis?.() ?? 0;
          if (ts > latestMsgMs) latestMsgMs = ts;
        }
      }
      const watermark = Math.max(activityMs, latestMsgMs, 1);
      updateReadWatermark(groupId, watermark);
    },
    [groups, activeMessages, updateReadWatermark],
  );

  // Keep the currently visible open chat marked as read as messages arrive
  useEffect(() => {
    if (!uid || !initialized || !activeGroupId || !isPageVisible) return;
    const activeEntry = groups.find((g) => g.groupId === activeGroupId);
    if (!activeEntry) return;

    const activityMs = activeEntry.lastActivityAt?.toMillis?.() ?? 0;
    let latestMsgMs = 0;
    for (const m of activeMessages) {
      if (m.groupId === activeGroupId) {
        const ts = m.createdAt?.toMillis?.() ?? 0;
        if (ts > latestMsgMs) latestMsgMs = ts;
      }
    }
    const watermark = Math.max(activityMs, latestMsgMs, 1);
    updateReadWatermark(activeGroupId, watermark);
  }, [uid, initialized, activeGroupId, isPageVisible, groups, activeMessages, updateReadWatermark]);

  // Query unread counts only for non-active (or hidden) chats whose activity passed their watermark
  useEffect(() => {
    if (!uid || !userGroupsLoaded || !initialized) return;

    let cancelled = false;
    const groupIdSet = new Set(groups.map((g) => g.groupId));

    // Prune any removed chats from unread counts
    setUnreadCounts((prev) => {
      let changed = false;
      const next: Record<string, number> = {};
      for (const [id, count] of Object.entries(prev)) {
        if (groupIdSet.has(id) && count > 0) {
          next[id] = count;
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });

    const pendingQueries: Promise<void>[] = [];

    for (const g of groups) {
      const isViewingNow = activeGroupId === g.groupId && isPageVisible;
      const activityMs = g.lastActivityAt?.toMillis?.() ?? 0;
      const lastReadMs = readMap[g.groupId] ?? 0;

      if (
        isViewingNow ||
        activityMs <= 0 ||
        activityMs <= lastReadMs ||
        PLACEHOLDER_PREVIEWS.has(g.lastMessagePreview)
      ) {
        if (unreadCountsRef.current[g.groupId]) {
          setUnreadCounts((prev) => {
            if (!prev[g.groupId]) return prev;
            const next = { ...prev };
            delete next[g.groupId];
            return next;
          });
        }
        continue;
      }

      const signature = `${activityMs}:${lastReadMs}`;
      if (queriedSignatureRef.current[g.groupId] === signature) {
        continue;
      }
      queriedSignatureRef.current[g.groupId] = signature;

      const q = query(
        collection(db, 'groups', g.groupId, 'messages'),
        where('createdAt', '>', Timestamp.fromMillis(lastReadMs)),
        orderBy('createdAt', 'asc'),
        limit(UNREAD_QUERY_LIMIT),
      );

      const task = getDocs(q)
        .then((snap) => {
          if (cancelled) return;
          let unread = 0;
          for (const d of snap.docs) {
            const msg = d.data() as MessageRecord;
            if (msg.authorId !== uid) {
              unread += 1;
            }
          }

          if (unread === 0) {
            // Only our own messages (or metadata changes like rename) arrived — advance watermark
            updateReadWatermark(g.groupId, activityMs);
            return;
          }

          const prevCount = unreadCountsRef.current[g.groupId] ?? 0;
          setUnreadCounts((prev) => {
            if (prev[g.groupId] === unread) return prev;
            return { ...prev, [g.groupId]: unread };
          });

          if (initialScanDoneRef.current && unread > prevCount && onNewUnreadRef.current) {
            const now = Date.now();
            if (now - lastChimeAtRef.current >= CHIME_THROTTLE_MS) {
              lastChimeAtRef.current = now;
              onNewUnreadRef.current();
            }
          }
        })
        .catch(() => {
          // Allow retry on next snapshot if offline/transient error
          if (queriedSignatureRef.current[g.groupId] === signature) {
            delete queriedSignatureRef.current[g.groupId];
          }
        });

      pendingQueries.push(task);
    }

    if (!initialScanDoneRef.current) {
      void Promise.allSettled(pendingQueries).then(() => {
        if (!cancelled) {
          initialScanDoneRef.current = true;
        }
      });
    }

    return () => {
      cancelled = true;
    };
  }, [uid, userGroupsLoaded, initialized, groups, readMap, activeGroupId, isPageVisible, updateReadWatermark]);

  const totalUnread = useMemo(
    () => Object.values(unreadCounts).reduce((sum, n) => sum + n, 0),
    [unreadCounts],
  );

  return {
    unreadCounts,
    totalUnread,
    markRead,
  };
}
