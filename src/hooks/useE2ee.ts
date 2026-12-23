import { doc, getDoc, serverTimestamp, updateDoc, writeBatch } from 'firebase/firestore';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  clearLocalIdentityKey,
  computePublicKeyFingerprint,
  decryptIdentityBackupWithPin,
  encryptIdentityBackupWithPin,
  extractWrappedKeyFingerprint,
  generateGroupKey,
  generateIdentityKeyPair,
  loadLocalIdentityKey,
  saveLocalIdentityKey,
  unwrapGroupKey,
  validatePinFormat,
  wrapGroupKeyForMember,
  type IdentityKeyRecord,
} from '../lib/e2ee';
import { db } from '../lib/firebase';
import type { GroupMemberRecord, UserProfile } from '../types/hearth';

export type E2eeStatus = 'idle' | 'checking' | 'needs-setup' | 'needs-unlock' | 'ready';

export interface E2eeController {
  status: E2eeStatus;
  identity: IdentityKeyRecord | null;
  groupKeyVersion: number;
  setupPin: (pin: string) => Promise<void>;
  unlockWithPin: (pin: string) => Promise<void>;
  resetIdentityWithNewPin: (newPin: string) => Promise<void>;
  changePin: (currentPin: string, newPin: string) => Promise<void>;
  getCachedGroupKey: (groupId: string) => CryptoKey | null;
  cacheGroupKey: (groupId: string, key: CryptoKey) => void;
  resolveGroupKey: (groupId: string, knownWrappedKey?: string | null) => Promise<CryptoKey | null>;
  syncActiveGroupKeys: (
    groupId: string,
    memberDocs: GroupMemberRecord[],
    profilesMap: Record<string, UserProfile>,
  ) => Promise<CryptoKey | null>;
}

export function useE2ee(uid: string | null, profile: UserProfile | null): E2eeController {
  const [status, setStatus] = useState<E2eeStatus>('idle');
  const [identity, setIdentity] = useState<IdentityKeyRecord | null>(null);
  const [groupKeyVersion, setGroupKeyVersion] = useState(0);

  const backupJsonRef = useRef<string | null>(null);
  const groupKeysRef = useRef<Map<string, CryptoKey>>(new Map());
  const inFlightGroupKeyRef = useRef<Map<string, Promise<CryptoKey | null>>>(new Map());
  const syncingGroupsRef = useRef<Set<string>>(new Set());

  const bumpGroupKeys = useCallback(() => {
    setGroupKeyVersion((v) => v + 1);
  }, []);

  const cacheGroupKey = useCallback(
    (groupId: string, key: CryptoKey) => {
      if (!groupKeysRef.current.has(groupId)) {
        groupKeysRef.current.set(groupId, key);
        bumpGroupKeys();
      } else {
        groupKeysRef.current.set(groupId, key);
      }
    },
    [bumpGroupKeys],
  );

  const getCachedGroupKey = useCallback((groupId: string): CryptoKey | null => {
    return groupKeysRef.current.get(groupId) ?? null;
  }, []);

  // Load local keypair and inspect users_private/{uid} backup whenever uid changes
  useEffect(() => {
    if (!uid || !profile) {
      setStatus('idle');
      setIdentity(null);
      backupJsonRef.current = null;
      groupKeysRef.current.clear();
      inFlightGroupKeyRef.current.clear();
      return;
    }

    let cancelled = false;
    setStatus('checking');

    void (async () => {
      try {
        const [localKey, privateSnap] = await Promise.all([
          loadLocalIdentityKey(uid),
          getDoc(doc(db, 'users_private', uid)),
        ]);
        if (cancelled) return;

        const privateData = privateSnap.exists()
          ? (privateSnap.data() as { e2eeKeyBackup?: string })
          : {};
        const backupJson =
          typeof privateData.e2eeKeyBackup === 'string' && privateData.e2eeKeyBackup.trim()
            ? privateData.e2eeKeyBackup.trim()
            : null;
        backupJsonRef.current = backupJson;

        if (backupJson) {
          let backupPub = '';
          try {
            backupPub = (JSON.parse(backupJson) as { pub?: string }).pub || '';
          } catch {
            backupPub = '';
          }

          if (localKey && (!backupPub || localKey.publicKeySpkiB64 === backupPub)) {
            // Ensure profiles/{uid}.e2eePublicKey is published in case a prior write was interrupted
            if (profile.e2eePublicKey !== localKey.publicKeySpkiB64) {
              void updateDoc(doc(db, 'profiles', uid), {
                e2eePublicKey: localKey.publicKeySpkiB64,
                updatedAt: serverTimestamp(),
              }).catch(() => undefined);
            }
            setIdentity(localKey);
            setStatus('ready');
            bumpGroupKeys();
            return;
          }

          // Backup exists on server, but this device does not have the matching private key yet
          setIdentity(null);
          setStatus('needs-unlock');
          return;
        }

        // No backup exists yet — prompt user to choose a PIN
        setIdentity(null);
        setStatus('needs-setup');
      } catch (error) {
        console.error('Failed to initialize E2EE state:', error);
        if (!cancelled) {
          setStatus('needs-setup');
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [uid, profile?.uid, bumpGroupKeys]);

  const persistNewIdentityWithPin = useCallback(
    async (pin: string) => {
      if (!uid) throw new Error('You must be signed in first.');
      const validationError = validatePinFormat(pin);
      if (validationError) throw new Error(validationError);

      const newIdentity = await generateIdentityKeyPair(uid);
      const backupJson = await encryptIdentityBackupWithPin(newIdentity, pin);

      const batch = writeBatch(db);
      batch.update(doc(db, 'profiles', uid), {
        e2eePublicKey: newIdentity.publicKeySpkiB64,
        updatedAt: serverTimestamp(),
      });
      batch.update(doc(db, 'users_private', uid), {
        e2eeKeyBackup: backupJson,
        updatedAt: serverTimestamp(),
      });
      await batch.commit();

      await saveLocalIdentityKey(newIdentity);
      backupJsonRef.current = backupJson;
      groupKeysRef.current.clear();
      inFlightGroupKeyRef.current.clear();
      setIdentity(newIdentity);
      setStatus('ready');
      bumpGroupKeys();
    },
    [uid, bumpGroupKeys],
  );

  const setupPin = useCallback(
    async (pin: string) => {
      await persistNewIdentityWithPin(pin);
    },
    [persistNewIdentityWithPin],
  );

  const unlockWithPin = useCallback(
    async (pin: string) => {
      if (!uid) throw new Error('You must be signed in first.');
      const validationError = validatePinFormat(pin);
      if (validationError) throw new Error(validationError);

      let backupJson = backupJsonRef.current;
      if (!backupJson) {
        const snap = await getDoc(doc(db, 'users_private', uid));
        const data = snap.exists() ? (snap.data() as { e2eeKeyBackup?: string }) : {};
        backupJson = typeof data.e2eeKeyBackup === 'string' ? data.e2eeKeyBackup : null;
        backupJsonRef.current = backupJson;
      }
      if (!backupJson) {
        throw new Error('No encrypted key backup found. Set up a new PIN instead.');
      }

      const unlocked = await decryptIdentityBackupWithPin(backupJson, uid, pin);
      await saveLocalIdentityKey(unlocked);

      if (profile?.e2eePublicKey !== unlocked.publicKeySpkiB64) {
        void updateDoc(doc(db, 'profiles', uid), {
          e2eePublicKey: unlocked.publicKeySpkiB64,
          updatedAt: serverTimestamp(),
        }).catch(() => undefined);
      }

      setIdentity(unlocked);
      setStatus('ready');
      bumpGroupKeys();
    },
    [uid, profile?.e2eePublicKey, bumpGroupKeys],
  );

  const resetIdentityWithNewPin = useCallback(
    async (newPin: string) => {
      if (!uid) throw new Error('You must be signed in first.');
      await clearLocalIdentityKey(uid);
      await persistNewIdentityWithPin(newPin);
    },
    [uid, persistNewIdentityWithPin],
  );

  const changePin = useCallback(
    async (currentPin: string, newPin: string) => {
      if (!uid) throw new Error('You must be signed in first.');
      const currentErr = validatePinFormat(currentPin);
      if (currentErr) throw new Error(currentErr);
      const newErr = validatePinFormat(newPin);
      if (newErr) throw new Error(newErr);

      const snap = await getDoc(doc(db, 'users_private', uid));
      const data = snap.exists() ? (snap.data() as { e2eeKeyBackup?: string }) : {};
      const existingBackup = typeof data.e2eeKeyBackup === 'string' ? data.e2eeKeyBackup : null;
      if (!existingBackup) {
        throw new Error('No encryption backup found yet.');
      }

      // Verify current PIN by decrypting existing backup (keeps the exact same keypair so history stays readable)
      const verifiedIdentity = await decryptIdentityBackupWithPin(existingBackup, uid, currentPin);
      const nextBackup = await encryptIdentityBackupWithPin(verifiedIdentity, newPin);

      await updateDoc(doc(db, 'users_private', uid), {
        e2eeKeyBackup: nextBackup,
        updatedAt: serverTimestamp(),
      });
      await saveLocalIdentityKey(verifiedIdentity);
      backupJsonRef.current = nextBackup;
      setIdentity(verifiedIdentity);
    },
    [uid],
  );

  const resolveGroupKey = useCallback(
    async (groupId: string, knownWrappedKey?: string | null): Promise<CryptoKey | null> => {
      if (!uid || !identity) return null;
      const cached = groupKeysRef.current.get(groupId);
      if (cached) return cached;

      const existingFlight = inFlightGroupKeyRef.current.get(groupId);
      if (existingFlight) return existingFlight;

      const promise = (async (): Promise<CryptoKey | null> => {
        try {
          let wrapped = knownWrappedKey || '';
          if (!wrapped) {
            const memberSnap = await getDoc(doc(db, 'groups', groupId, 'members', uid));
            if (memberSnap.exists()) {
              wrapped = (memberSnap.data() as GroupMemberRecord).wrappedKey || '';
            }
          }
          if (!wrapped) return null;

          const targetFp = extractWrappedKeyFingerprint(wrapped);
          if (targetFp && targetFp !== identity.publicKeyFingerprint) {
            // Key was wrapped for an older keypair — wait for another member to re-wrap for our new key
            return null;
          }

          const key = await unwrapGroupKey(wrapped, identity.privateKey, groupId, uid);
          cacheGroupKey(groupId, key);
          return key;
        } catch (error) {
          console.warn(`Unable to unwrap E2EE key for group ${groupId}:`, error);
          return null;
        } finally {
          inFlightGroupKeyRef.current.delete(groupId);
        }
      })();

      inFlightGroupKeyRef.current.set(groupId, promise);
      return promise;
    },
    [uid, identity, cacheGroupKey],
  );

  const syncActiveGroupKeys = useCallback(
    async (
      groupId: string,
      memberDocs: GroupMemberRecord[],
      profilesMap: Record<string, UserProfile>,
    ): Promise<CryptoKey | null> => {
      if (!uid || !identity || memberDocs.length === 0) return null;

      const myMemberDoc = memberDocs.find((m) => m.uid === uid);
      let groupKey = groupKeysRef.current.get(groupId) ?? null;

      if (!groupKey && myMemberDoc?.wrappedKey) {
        groupKey = await resolveGroupKey(groupId, myMemberDoc.wrappedKey);
      }

      // If no member in the group has a wrapped key yet (legacy/uninitialized group), bootstrap one now
      const anyMemberHasKey = memberDocs.some((m) => Boolean(m.wrappedKey));
      if (!groupKey && !anyMemberHasKey && !syncingGroupsRef.current.has(groupId)) {
        syncingGroupsRef.current.add(groupId);
        try {
          const freshKey = await generateGroupKey();
          const writes: Promise<void>[] = [];
          for (const member of memberDocs) {
            const memberPub =
              member.uid === uid
                ? identity.publicKeySpkiB64
                : profilesMap[member.uid]?.e2eePublicKey;
            if (!memberPub) continue;
            const wrapped = await wrapGroupKeyForMember(freshKey, memberPub, groupId, member.uid);
            writes.push(
              updateDoc(doc(db, 'groups', groupId, 'members', member.uid), {
                wrappedKey: wrapped,
              }).catch(() => undefined),
            );
          }
          await Promise.allSettled(writes);
          cacheGroupKey(groupId, freshKey);
          groupKey = freshKey;
        } finally {
          syncingGroupsRef.current.delete(groupId);
        }
      }

      // Self-healing key sharing: if we hold the groupKey and another member has a missing or stale wrappedKey, re-wrap it for them
      if (groupKey && !syncingGroupsRef.current.has(groupId)) {
        syncingGroupsRef.current.add(groupId);
        try {
          const rewraps: Promise<void>[] = [];
          for (const member of memberDocs) {
            if (member.uid === uid) continue;
            const memberPub = profilesMap[member.uid]?.e2eePublicKey;
            if (!memberPub) continue;
            const memberPubFp = await computePublicKeyFingerprint(memberPub);
            const currentWrappedFp = extractWrappedKeyFingerprint(member.wrappedKey);
            if (currentWrappedFp === memberPubFp) continue;

            const wrapped = await wrapGroupKeyForMember(groupKey, memberPub, groupId, member.uid);
            rewraps.push(
              updateDoc(doc(db, 'groups', groupId, 'members', member.uid), {
                wrappedKey: wrapped,
              }).catch(() => undefined),
            );
          }
          if (rewraps.length > 0) {
            await Promise.allSettled(rewraps);
          }
        } finally {
          syncingGroupsRef.current.delete(groupId);
        }
      }

      return groupKey;
    },
    [uid, identity, resolveGroupKey, cacheGroupKey],
  );

  return {
    status,
    identity,
    groupKeyVersion,
    setupPin,
    unlockWithPin,
    resetIdentityWithNewPin,
    changePin,
    getCachedGroupKey,
    cacheGroupKey,
    resolveGroupKey,
    syncActiveGroupKeys,
  };
}
