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

const STORAGE_PREFIX = 'murmur_dm_read_v1_';
const UNREAD_QUERY_LIMIT = 25;
const CHIME_THROTTLE_MS = 2000;

interface StoredReadState {
  initialized: boolean;
  readMap: Record<string, number>;
}

function loadStoredReadState(uid: string): StoredReadState {
  if (typeof window === 'undefined') {
    return { initialized: false, readMap: {} };
  }
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${uid}`);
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

function saveReadMap(uid: string, readMap: Record<string, number>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(`${STORAGE_PREFIX}${uid}`, JSON.stringify(readMap));
  } catch {
    // Ignore storage quota / private mode errors
  }
}

interface UseDmUnreadsOptions {
  uid: string | null;
  dmGroups: UserGroupIndex[];
  userGroupsLoaded: boolean;
  activeGroupId: string | null;
  activeMessages: MessageRecord[];
  onNewUnread?: () => void;
}

export interface DmUnreadsState {
  dmUnreadCounts: Record<string, number>;
  totalDmUnread: number;
  markDmRead: (groupId: string) => void;
}

/**
 * Tracks per-DM unread message counts using server-anchored read watermarks
 * persisted in localStorage. Performs zero Firestore reads for already-read DMs,
 * and queries only DMs whose `lastActivityAt` exceeds the user's watermark.
 */
export function useDmUnreads({
  uid,
  dmGroups,
  userGroupsLoaded,
  activeGroupId,
  activeMessages,
  onNewUnread,
}: UseDmUnreadsOptions): DmUnreadsState {
  const [readMap, setReadMap] = useState<Record<string, number>>({});
  const [initialized, setInitialized] = useState(false);
  const [dmUnreadCounts, setDmUnreadCounts] = useState<Record<string, number>>({});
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
    unreadCountsRef.current = dmUnreadCounts;
  }, [dmUnreadCounts]);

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
    setDmUnreadCounts({});

    if (!uid) {
      setReadMap({});
      setInitialized(false);
      return;
    }

    const stored = loadStoredReadState(uid);
    setReadMap(stored.readMap);
    setInitialized(stored.initialized);
  }, [uid]);

  // First-run seeding: mark all existing DMs as read so old conversations don't show stale badges
  useEffect(() => {
    if (!uid || !userGroupsLoaded || initialized) return;

    const seeded: Record<string, number> = {};
    for (const dm of dmGroups) {
      seeded[dm.groupId] = dm.lastActivityAt?.toMillis?.() ?? 1;
    }
    saveReadMap(uid, seeded);
    setReadMap(seeded);
    setInitialized(true);
    initialScanDoneRef.current = true;
  }, [uid, userGroupsLoaded, initialized, dmGroups]);

  const updateReadWatermark = useCallback(
    (groupId: string, watermarkMs: number) => {
      if (!uid) return;
      setReadMap((prev) => {
        const current = prev[groupId] ?? 0;
        const nextVal = Math.max(current, watermarkMs);
        if (nextVal === current && groupId in prev) return prev;
        const next = { ...prev, [groupId]: nextVal };
        saveReadMap(uid, next);
        return next;
      });
      setDmUnreadCounts((prev) => {
        if (!prev[groupId]) return prev;
        const next = { ...prev };
        delete next[groupId];
        return next;
      });
    },
    [uid],
  );

  // Explicit helper for "Mark as read" context action or immediate click feedback
  const markDmRead = useCallback(
    (groupId: string) => {
      const dm = dmGroups.find((d) => d.groupId === groupId);
      const activityMs = dm?.lastActivityAt?.toMillis?.() ?? 0;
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
    [dmGroups, activeMessages, updateReadWatermark],
  );

  // Keep the currently visible open DM marked as read as messages arrive
  useEffect(() => {
    if (!uid || !initialized || !activeGroupId || !isPageVisible) return;
    const activeDm = dmGroups.find((d) => d.groupId === activeGroupId);
    if (!activeDm) return;

    const activityMs = activeDm.lastActivityAt?.toMillis?.() ?? 0;
    let latestMsgMs = 0;
    for (const m of activeMessages) {
      if (m.groupId === activeGroupId) {
        const ts = m.createdAt?.toMillis?.() ?? 0;
        if (ts > latestMsgMs) latestMsgMs = ts;
      }
    }
    const watermark = Math.max(activityMs, latestMsgMs, 1);
    updateReadWatermark(activeGroupId, watermark);
  }, [uid, initialized, activeGroupId, isPageVisible, dmGroups, activeMessages, updateReadWatermark]);

  // Query unread counts only for non-active (or hidden) DMs whose activity passed their watermark
  useEffect(() => {
    if (!uid || !userGroupsLoaded || !initialized) return;

    let cancelled = false;
    const dmIdSet = new Set(dmGroups.map((d) => d.groupId));

    // Prune any removed DMs from unread counts
    setDmUnreadCounts((prev) => {
      let changed = false;
      const next: Record<string, number> = {};
      for (const [id, count] of Object.entries(prev)) {
        if (dmIdSet.has(id) && count > 0) {
          next[id] = count;
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });

    const pendingQueries: Promise<void>[] = [];

    for (const dm of dmGroups) {
      const isViewingNow = activeGroupId === dm.groupId && isPageVisible;
      const activityMs = dm.lastActivityAt?.toMillis?.() ?? 0;
      const lastReadMs = readMap[dm.groupId] ?? 0;

      if (
        isViewingNow ||
        activityMs <= 0 ||
        activityMs <= lastReadMs ||
        dm.lastMessagePreview === 'Direct chat ready'
      ) {
        if (unreadCountsRef.current[dm.groupId]) {
          setDmUnreadCounts((prev) => {
            if (!prev[dm.groupId]) return prev;
            const next = { ...prev };
            delete next[dm.groupId];
            return next;
          });
        }
        continue;
      }

      const signature = `${activityMs}:${lastReadMs}`;
      if (queriedSignatureRef.current[dm.groupId] === signature) {
        continue;
      }
      queriedSignatureRef.current[dm.groupId] = signature;

      const q = query(
        collection(db, 'groups', dm.groupId, 'messages'),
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
            // Only our own messages arrived after the watermark — advance it locally
            updateReadWatermark(dm.groupId, activityMs);
            return;
          }

          const prevCount = unreadCountsRef.current[dm.groupId] ?? 0;
          setDmUnreadCounts((prev) => {
            if (prev[dm.groupId] === unread) return prev;
            return { ...prev, [dm.groupId]: unread };
          });

          if (initialScanDoneRef.current && unread > prevCount) {
            const now = Date.now();
            if (now - lastChimeAtRef.current >= CHIME_THROTTLE_MS) {
              lastChimeAtRef.current = now;
              onNewUnreadRef.current?.();
            }
          }
        })
        .catch(() => {
          // Allow retry on next snapshot if offline/transient error
          if (queriedSignatureRef.current[dm.groupId] === signature) {
            delete queriedSignatureRef.current[dm.groupId];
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
  }, [uid, userGroupsLoaded, initialized, dmGroups, readMap, activeGroupId, isPageVisible, updateReadWatermark]);

  const totalDmUnread = useMemo(
    () => Object.values(dmUnreadCounts).reduce((sum, n) => sum + n, 0),
    [dmUnreadCounts],
  );

  return {
    dmUnreadCounts,
    totalDmUnread,
    markDmRead,
  };
}
