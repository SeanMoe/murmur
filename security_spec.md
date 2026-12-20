# Hearth Security Specification

## 1. Data Invariants
1. **PII Isolation**: User email addresses exist exclusively in `/users_private/{uid}` and are readable only by `request.auth.uid == uid`. Public `/profiles/{uid}` never stores email or phone data.
2. **Exact-Match Friend Lookup**: `/friendCodes/{code}` supports single-document `get` only (`allow list: if false`) so users cannot enumerate accounts.
3. **Accepted-Friend Gate**: Creating a DM or adding another user to a group requires an accepted `/friendships/{pairId}` document between the caller and target user.
4. **Master Gate Membership**: Every read or write to a group's `messages`, `reactions`, `voicePeers`, or `voiceSignals` requires membership in `/groups/{groupId}/members/{request.auth.uid}`.
5. **Immutable Identity & Temporal Integrity**: `createdAt`, `updatedAt`, `joinedAt`, `heartbeatAt`, and `lastActivityAt` must equal `request.time`. Owner/author/group IDs are immutable after creation.
6. **Strict Voice Signal Targeting**: Users can only read/list `voiceSignals` addressed to `request.auth.uid`, and can only create signals where `fromUid == request.auth.uid`.
7. **Silent Membership Revocation**: Once a user removes their `/groups/{groupId}/members/{uid}` document, all reads/writes to that group's subcollections are immediately denied.

## 2. The "Dirty Dozen" Attack Payloads
1. **PII Read Leak**: Non-owner authenticated user calls `get /users_private/alice`. Expected: `PERMISSION_DENIED`.
2. **Friend Enumeration**: User calls `list /profiles` or `list /friendCodes`. Expected: `PERMISSION_DENIED`.
3. **Shadow Field Injection on Profile**: User creates `/profiles/bob` with extra key `isAdmin: true`. Expected: `PERMISSION_DENIED`.
4. **Spoofed Authorship on Message**: Member Bob creates `/groups/g1/messages/m1` with `authorId: "alice"`. Expected: `PERMISSION_DENIED`.
5. **Client Timestamp Forgery**: User creates `/groups/g1/messages/m2` with `createdAt: Timestamp(2020)`. Expected: `PERMISSION_DENIED`.
6. **Self-Approved Friend Request**: Requester Bob sets `status: "accepted"` on `create /friendships/alice_bob` or updates his own pending request to `accepted`. Expected: `PERMISSION_DENIED`.
7. **Unauthorized Group Snoop**: Non-member Eve lists `/groups/g1/messages` or `/groups/g1/voicePeers`. Expected: `PERMISSION_DENIED`.
8. **Adding Stranger to Group**: Alice adds Eve to `/groups/g1/members/eve` without an accepted friendship. Expected: `PERMISSION_DENIED`.
9. **Oversized Message Poisoning**: Member sends a `body` of 5,000 characters. Expected: `PERMISSION_DENIED`.
10. **Invalid Reaction Emoji**: Member creates reaction with `emojiKey: "hack"`. Expected: `PERMISSION_DENIED`.
11. **Voice Signal Eavesdropping**: Member Carol lists `/groups/g1/voiceSignals` without `where('toUid', '==', 'carol')` or reads a signal from Alice to Bob. Expected: `PERMISSION_DENIED`.
12. **Impersonating Another Speaker in Voice**: Member Bob writes `/groups/g1/voicePeers/alice`. Expected: `PERMISSION_DENIED`.
