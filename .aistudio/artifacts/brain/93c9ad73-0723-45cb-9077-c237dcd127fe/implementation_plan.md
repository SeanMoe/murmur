# Hearth — Minimalist Group Chat & Quiet Voice

A calm, server-free alternative to Discord built for small circles of friends, pairing named group chats and emoji reactions with an always-open WebRTC voice room built directly into every group—without join or leave notification spam.

---

### User Review & Critical Decisions

> [!IMPORTANT]
> **Confirmed Choices & Final Defaults**
> - **Platform & Stack**: Live web app built with React and TypeScript (confirmed—no native Rust binary).
> - **Visual Aesthetic**: Warm charcoal dark mode with calm slate accents (confirmed).
> - **Accounts & Sync**: Real Google sign-in accounts with live cloud sync across friends via Firebase Authentication and Firestore (confirmed).
> - **Voice Channels**: Real peer-to-peer WebRTC voice audio with live speaking indicators, mute, and deafen controls (confirmed).
> - **Default App Name**: Suggested as **Hearth** (let me know if you prefer a different name before proceeding).
> - **Voice Room Behavior**: Entering or leaving a group's voice room is completely silent—no toast alerts, chimes, or chat log spam are sent to friends.

---

### 1. Overview & Core Concept

- **What It Does**: Replaces bloated Discord "servers", channel trees, and notification overload with simple, named group chats. Every group has one text thread and one persistent, drop-in voice room right at the top—friends can glance in, see who is casually hanging out in voice, and join or leave anytime in one click.
- **Target Audience**: Small friend groups (2–6 people per voice room, up to modest group sizes) who want a fast, quiet, low-friction hangout space instead of configuring roles, servers, and mute schedules.
- **Key Value**: One flat mental model—**Friends** and **Named Groups**—with zero server administration and zero nagging join/leave alerts.

---

### 2. User Experience & Visual Design

#### Key User Flows

1. **Sign In & Share Your Friend Code**: New users sign in with Google and immediately receive a short, shareable friend code (e.g., `Hearth#4821` or alphanumeric handle) plus an editable display name.
2. **Manage Friends & Requests**: In the **Friends** view, switch between `All Friends`, `Pending`, and `Add Friend`. Enter a friend's exact code to send a request, accept or decline incoming requests, start a 1:1 direct message, or invite friends straight into a named group.
3. **Create & Rename Groups**: Create a group chat by giving it a name (e.g., `Weekend Crew`, `Late Night Chess`) and selecting friends. Any group member can rename the group inline from the header or the collapsible details drawer.
4. **Chat & React**: Send instant messages grouped neatly by author and timestamp. Hover any message to add or toggle a quick emoji reaction (`👍`, `❤️`, `😂`, `🔥`, `👀`, `✅`), with compact inline counts and zero visual clutter.
5. **Drop Into Silent Voice**: Every group displays a quiet **Voice Strip** directly beneath its header showing avatars of friends currently in the room (empty state simply shows a calm `Join Voice` button). Clicking `Join Voice`:
   - Requests microphone access and establishes peer-to-peer WebRTC audio with everyone else in the room.
   - Moves active controls (`Mute`, `Deafen`, `Leave`) to a compact docked bar at the bottom of the sidebar so you can browse other groups or DMs while staying in voice.
   - Shows a subtle real-time speaking ring around whoever is currently talking using live audio level analysis.
   - **Never** posts a chat message, notification badge, or popup alert to other members when someone joins or leaves.

#### Visual Identity & Theme

- **Aesthetic Direction**: Warm charcoal studio minimalism—calm, tactile, and unhurried, like a quiet desk lamp rather than a noisy gaming dashboard.
- **Color Palette & Mood** (60-30-10 discipline, strictly warm-tinted dark neutrals under 5% saturation):
  - *Canvas (60%)*: Deep warm charcoal `--background` (`#161514`) for the main reading stream.
  - *Structural Surfaces (30%)*: Elevated charcoal `--surface` (`#1E1C1A`) for the sidebar and drawers, `--surface-raised` (`#262422`) for inputs and hover wells, separated by quiet hairline dividers (`rgba(255, 248, 240, 0.08)`).
  - *Primary Text*: Soft warm alabaster (`#EAE6E1`) with muted stone secondary text (`#9E9890`).
  - *Calm Slate Accent (10%)*: Muted steel slate `--primary` (`#7B8FA1`) for active focus states, selected navigation, and primary actions; soft sage (`#6E9E87`) used exclusively for live voice connection and real active speaking rings.
  - *Semantic Warnings*: Muted terracotta (`#C96D61`) strictly for mic-muted / leave voice / destructive actions, always paired with clear icons or text labels.
- **Typography & Hierarchy**:
  - *Display & UI Headings*: `Plus Jakarta Sans` (SemiBold 600, crisp legibility on dark surfaces with slight positive tracking for optical balance).
  - *Chat Body & Prose*: `DM Sans` (Regular 400, 15px comfortable reading line-height 1.55).
  - *Timestamps, Friend Codes & Voice Duration*: `JetBrains Mono` with `tabular-nums` for vertical alignment and zero jitter.
- **Workspace Layout & Density**:
  - Full-viewport 3-region desktop layout: fixed left sidebar (`260px`), fluid central chat & voice viewport, and collapsible right group-details drawer (`268px`).
  - Responsive mobile adaptation with a slide-over sidebar drawer and clean stacked header keeping sticky chrome compact.
  - Single-elevation flat surfaces separated by hairline borders and generous whitespace—no nested "cards inside cards", no static metadata pill boxes (clean unboxed `·` separators), and no fake status tickers or unread noise.
  - Custom ambient warm charcoal backdrop generated for the sign-in screen; user avatars use Google profile photos with crisp typographic monogram fallbacks.

#### Interactive Feedback & Motion

- Smooth compositor-only transitions (`≤ 180ms`, `cubic-bezier(0.16, 1, 0.3, 1)`) for reaction toggles, drawer reveals, and active speaking rings.
- Keyboard-first ergonomics: `Enter` to send messages, `Shift+Enter` for newline, `M` to toggle mute while in voice (when not typing), `D` to toggle deafen, and `Esc` to close drawers/modals.
- Graceful empty, loading, and error states: skeleton placeholders matching message rows, clear empty-group prompts, and a friendly inline banner if microphone permission is denied or unavailable.

---

### 3. Key Product Decisions & Trade-Offs

- **Always-On Group Voice vs. Separate Server Channels**
  - *Chosen Approach*: Every named group embeds exactly one persistent voice room visible directly in the group header, with no join/leave notifications.
  - *Why*: Eliminates creating/naming Discord servers and separate `#general-voice` channels while stopping constant "X started a call" pings.
  - *Alternatives Considered*: Separate voice channel lists per group (adds clutter back and recreates server complexity) or ringing calls (causes the notification fatigue the user wants to avoid).
- **Peer-to-Peer WebRTC Mesh via Firestore Signaling**
  - *Chosen Approach*: Use native browser `RTCPeerConnection` mesh audio with public STUN servers and Firestore subcollections for participant presence and SDP/ICE signaling.
  - *Why*: Ideal for cozy friend groups (2–6 speakers), delivers true low-latency audio without needing an external paid media server, and requires zero extra credentials.
  - *Alternatives Considered*: Hosted SFU providers (require separate API keys and billing) or simulated voice UI (rejected in favor of real audio). Note that very strict corporate/symmetric NAT networks may occasionally need a TURN relay in the future; we'll surface clear connection states per peer if a link stalls.
- **Privacy-Safe Friend Lookup (Split Collections)**
  - *Chosen Approach*: Store public profile details (display name, photo, friend code) separately from private user data (email address), paired with an exact-match friend-code lookup collection.
  - *Why*: Lets friends find and add each other immediately without exposing anyone's email address or allowing blanket browsing of all app users.
- **Separate Subcollection for Message Reactions**
  - *Chosen Approach*: Store reactions as individual compact records per group rather than mutating a giant array inside each message document.
  - *Why*: Prevents write conflicts when two friends react at the exact same moment and keeps real-time updates minimal and quota-friendly.

---

### 4. Technical Architecture & Data Strategy

#### System Architecture

```text
┌──────────────────────────────────────────────────────────────────────┐
│                        Browser Client (React)                        │
│                                                                      │
│  ┌────────────────┐  ┌─────────────────────┐  ┌───────────────────┐  │
│  │  Auth & Setup  │  │   Workspace Shell   │  │  WebRTC Engine    │  │
│  │  Google Sign-In│  │  ┌───────────────┐  │  │  Peer Mesh Audio  │  │
│  │  Friend Code   │  │  │ Left Sidebar  │  │  │  AnalyserNode Mic │  │
│  └───────┬────────┘  │  │ Groups & DMs  │  │  │  Mute / Deafen    │  │
│          │           │  │ Voice Dock    │  │  └─────────┬─────────┘  │
│          │           │  └───────┬───────┘  │            │            │
│          │           │  ┌───────▼───────┐  │            │            │
│          │           │  │ Main Viewport │  │            │            │
│          │           │  │ · Quiet Voice │  │            │            │
│          │           │  │ · Text Stream │  │            │            │
│          │           │  │ · Reactions   │  │            │            │
│          │           │  │ · Friends Tab │  │            │            │
│          │           │  └───────┬───────┘  │            │            │
│          │           │  ┌───────▼───────┐  │            │            │
│          │           │  │ Details Drawer│  │            │            │
│          │           │  │ Rename/Members│  │            │            │
│          │           │  └───────────────┘  │            │            │
│          │           └──────────┬──────────┘            │            │
└──────────┼──────────────────────┼───────────────────────┼────────────┘
           │                      │                       │
           ▼                      ▼                       ▼
┌──────────────────────────────────────────────────────────────────────┐
│                     Firebase (Auth + Firestore)                      │
│                                                                      │
│  · Auth: Google Sign-In (Popup)                                      │
│  · Profiles & Friend Codes (PII-isolated private account docs)       │
│  · Friendships & Pending Requests                                    │
│  · Groups (name, members subcollection, user group index)            │
│  · Messages & Atomic Reaction Records                                │
│  · Ephemeral Voice Presence (heartbeats) & WebRTC SDP/ICE Signals    │
└──────────────────────────────────────────────────────────────────────┘
                                 │
                   ┌─────────────┴─────────────┐
                   ▼                           ▼
         ┌──────────────────┐        ┌──────────────────┐
         │   STUN Servers   │        │   Friend Peer    │
         │  Direct Audio    │◄──────►│   Audio Stream   │
         └──────────────────┘        └──────────────────┘
```

#### Data Model & Relationships

- **Public Profile** (`profiles/{uid}`): Display name, avatar URL, unique friend code, and last-seen timestamp (no email or private fields).
- **Private User Record** (`users_private/{uid}`): Email address and personal preferences—readable and writable exclusively by the owning user.
- **Friend Code Index** (`friendCodes/{code}`): Maps an exact friend code to its owner's UID for safe, direct lookup when adding friends.
- **Friendships** (`friendships/{pairId}`): Deterministic sorted pair ID tracking `requesterId`, `recipientId`, participant IDs, and status (`pending` | `accepted`), queried strictly where the signed-in user is a participant.
- **Groups** (`groups/{groupId}`): Group `name` (editable by members), `creatorId`, `isDm` flag, `memberCount`, and timestamps.
- **Group Members** (`groups/{groupId}/members/{uid}`): Master access gate governing read/write access to messages, reactions, voice presence, and WebRTC signaling.
- **User Group Index** (`users/{uid}/groups/{groupId}`): Lightweight per-user membership list so the sidebar loads and updates live in one scoped query.
- **Messages** (`groups/{groupId}/messages/{messageId}`): Author metadata, text content (strict length cap), and server timestamp.
- **Reactions** (`groups/{groupId}/reactions/{reactionId}`): Deterministic key (`messageId + userId + emojiKey`) allowing safe, conflict-free toggle of reactions with one live query per active group.
- **Voice Presence** (`groups/{groupId}/voicePeers/{uid}`): Active participants currently sitting in the group's quiet voice room (`muted`, `deafened`, `joinedAt`, `heartbeatAt`). Filtered on the client for fresh heartbeats and cleaned up on disconnect/leave.
- **Voice Signals** (`groups/{groupId}/voiceSignals/{signalId}`): Short-lived WebRTC SDP offer/answer and ICE candidate messages addressed from `fromUid` to `toUid`, deleted once handled.

#### Interactive Component & State Mapping

- **Auth Gate**: Subscribes to Firebase auth readiness before attaching any Firestore listeners; provisions profile + unique friend code on first sign-in inside a single batched write.
- **Friends View**: Validates friend-code format, performs direct lookup, sends/accepts/declines friend requests, or removes friends; starting a DM deterministically creates or opens the existing 1:1 group.
- **Sidebar & Group Creator**: Live-subscribes to the user's group index and friendships; displays a subtle quiet indicator if a group currently has active voice peers (zero blinking/notification badges). Modal validates group name and selected friend list, then atomically writes the group, member docs, and user index entries.
- **Message Stream & Composer**: Paginated/bounded live query (`limit(100)`) on the selected group's messages plus one live listener for its reactions; optimistic clear-on-submit composer with Enter-to-send and inline reaction toggling.
- **Voice Manager Hook**: Holds `RTCPeerConnection` instances, local `MediaStream`, Web Audio speaking-level analysers, and remote `<audio>` element refs completely decoupled from React re-renders so audio stays crystal smooth while navigating across groups.
- **Details Drawer**: Inline group renaming with validation, add additional friends to the group, leave group, and a concise note reminding members that voice rooms are always silent.

#### Security & Provisioning Steps (During Execution)

1. Provision Firebase (Authentication + Firestore) and verify Terms acceptance.
2. Author strict Firestore Security Rules enforcing the Master Gate membership check, strict field/size validation helpers, PII isolation (`users_private`), server timestamps, and scoped list queries, validated with the Firestore security rules ESLint plugin.
3. Implement structured Firestore error handling (`handleFirestoreError`) and React Error Boundary plus the startup connection check.
4. Generate the ambient warm charcoal sign-in backdrop and build the complete UI and WebRTC audio engine.
