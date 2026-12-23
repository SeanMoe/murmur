# Murmur

A fast, lightweight desktop voice, screen-sharing, and encrypted chat app for close friend groups — built without the bloat of traditional chat servers.

[![Latest Release](https://img.shields.io/github/v/release/SeanMoe/murmur?label=Download&color=6E9E87)](https://github.com/SeanMoe/murmur/releases/latest)

---

## Features

- **Lightweight Native Desktop App** — Built with **Tauri v2 (Rust)** and Windows WebView2 instead of bundling Chromium, keeping the Windows installer around ~4 MB with low RAM/CPU usage while gaming.
- **Drop-In Voice Rooms & Game Streaming** — Always-open voice rooms inside every group and DM, plus **720p / 1080p (30/60 fps)** screen and game sharing routed through **Cloudflare Realtime SFU + TURN** with hardware-accelerated codec prioritization (**NVENC** and **AMD AMF/VCN**).
- **Global Push-to-Talk & Audio Controls** — System-wide push-to-talk key/mouse bindings (via Rust `rdev` hooks) that work while tabbed into fullscreen games, alongside Voice Activity Detection, input/output device selection, volume sliders, Opus bitrate control, and subtle join/leave tones.
- **End-to-End Encrypted Messaging (E2EE)** — DMs, group chat messages, edits, quoted replies, and sidebar previews are encrypted client-side with the **Web Crypto API** (`ECDH P-256` + per-group `AES-256-GCM`) before reaching Firestore. A **4–12 digit PIN** protects an encrypted backup of your key (`PBKDF2-SHA256`, 600,000 iterations) so you can unlock history on a new PC.
- **Friends-First & Low-Noise** — Random `XXXX-XXXX` friend codes (no public directory), named friend groups, direct messages, emoji reactions, quote replies, context-sensitive right-click menus, and clean unread counters.
- **Flexible Sign-In & Personalization** — Sign in with Google or 1-click passwordless email links; pick from 6 built-in avatars, custom image URLs, or initials; switch between 4 dark color themes (**Hearth**, **Midnight**, **Evergreen**, **Amethyst**) in Settings.
- **Signed Auto-Updates** — Built-in `tauri-plugin-updater` checks GitHub Releases and installs verified updates automatically.

---

## Download & Install (Windows)

1. Grab the latest installer (`Murmur_<version>_x64-setup.exe`) from [**GitHub Releases**](https://github.com/SeanMoe/murmur/releases/latest).
2. Run the installer and launch **Murmur**.
3. Sign in with Google or a passwordless email link, and choose a **4–12 digit encryption PIN** (only needed once per PC).
4. Future releases will prompt to update automatically inside the app.

---

## Tech Stack

| Layer | Technology |
| --- | --- |
| **Desktop Shell** | [Tauri v2](https://v2.tauri.app/) (Rust), WebView2, `rdev` (global PTT), `tauri-plugin-updater` |
| **Frontend** | React 19, TypeScript, Vite, Tailwind CSS v4, Lucide icons |
| **Voice & Video** | WebRTC via **Cloudflare Realtime SFU** + **Cloudflare TURN** (Opus 48 kHz, H.264/AV1/VP9 hardware encode) |
| **Realtime Backend** | **Cloudflare Workers** + **Durable Objects (SQLite)** for room signaling, presence, auth handoff, and spend caps |
| **Auth & Storage** | **Firebase Authentication** (Google + Email Link) & **Cloud Firestore** |
| **Encryption** | Native **Web Crypto API** (`ECDH P-256`, `HKDF-SHA256`, `PBKDF2-SHA256`, `AES-256-GCM`) + WebRTC DTLS-SRTP |
| **CI / Releases** | GitHub Actions building signed Windows NSIS installers and updater manifests (`latest.json`) |

---

## Security & Privacy

- **Text messages & sidebar previews are end-to-end encrypted:** Each user generates an `ECDH P-256` keypair on-device; each group/DM generates a random 256-bit `AES-GCM` key wrapped individually for every member. Firestore only stores ciphertext (`e2ee:v1:...`), never plaintext messages.
- **Voice & screen streams are encrypted in transit:** WebRTC media uses mandatory **DTLS-SRTP** encryption between clients and Cloudflare's edge SFU/TURN network.
- **Strict backend authorization:**
  - [firestore.rules](firestore.rules) enforces per-group membership gates, owner-only private records, and strict field/schema validation.
  - The Cloudflare Worker verifies Firebase ID tokens via Google JWKS, confirms Firestore group membership before upgrading voice room WebSockets, and enforces per-user SFU session ownership.
- **Built-in egress budget cap:** The Cloudflare Worker tracks monthly Realtime egress (via Cloudflare GraphQL Analytics + a Durable Object ledger) and enforces a configurable monthly spending ceiling (`MONTHLY_BUDGET_DOLLARS`).

---

## Project Structure

```text
├── src/
│   ├── components/         # Chat, Sidebar, Friends, Settings, StreamStage, PIN & Modals
│   ├── hooks/              # useAuth, useE2ee, useVoiceRoom, useDmUnreads, useAppUpdater
│   ├── lib/                # Web Crypto E2EE, Firebase, Realtime SFU client, Video encoder, Themes
│   ├── services/           # Firestore CRUD & encrypted messaging API (hearthApi.ts)
│   └── types/              # TypeScript domain models & voice settings
├── src-tauri/              # Rust Tauri v2 desktop wrapper, global PTT hooks, updater config
├── workers/
│   └── murmur-realtime/    # Cloudflare Worker + RoomCoordinator Durable Object (SQLite)
├── firestore.rules         # Production Firestore security rules
└── .github/workflows/      # Windows release build & Rust cache workflows
```

---

## Local Development

### Prerequisites

- **Node.js** 20+
- **Rust** (stable toolchain) if running or building the Tauri desktop shell

### Run the Web Frontend

```bash
npm install
npm run dev
```

Opens at `http://localhost:3000`.

### Run the Tauri Desktop App

```bash
npm run tauri:dev
```

### Type-Check & Production Frontend Build

```bash
npm run lint
npm run build
```

---

## Self-Hosting / Deploying Your Own Instance

1. **Firebase Setup:**
   - Create a Firebase project with **Firestore Database** (`(default)`) and publish [firestore.rules](firestore.rules).
   - Enable **Google** and **Email/Password → Email link (passwordless sign-in)** in Authentication.
   - Add `tauri.localhost` and your Cloudflare Worker domain under **Authentication → Settings → Authorized domains**.
   - Replace [firebase-applet-config.json](firebase-applet-config.json) with your Firebase Web App config.
2. **Cloudflare Realtime Worker:**
   - Create a Cloudflare Realtime **SFU App** and **TURN Key** in the Cloudflare Dashboard.
   - Update `FIREBASE_PROJECT_ID` and `FIRESTORE_DATABASE_ID` in [workers/murmur-realtime/wrangler.jsonc](workers/murmur-realtime/wrangler.jsonc).
   - Configure encrypted Worker secrets (`SFU_APP_ID`, `SFU_APP_SECRET`, `TURN_KEY_ID`, `TURN_KEY_API_TOKEN`, `CF_ACCOUNT_ID`, and optionally `CF_ANALYTICS_TOKEN`) via Wrangler or the Cloudflare Dashboard — never commit secrets to git.
   - Deploy from `workers/murmur-realtime` with `npx wrangler deploy`, and point `REALTIME_WORKER_URL` in [src/lib/realtimeClient.ts](src/lib/realtimeClient.ts) to your Worker URL.
3. **Signed Desktop Releases:**
   - Configure `TAURI_SIGNING_PRIVATE_KEY` (and optional password) in GitHub Actions secrets, update the public key and updater endpoint in [src-tauri/tauri.conf.json](src-tauri/tauri.conf.json), and push a version tag (`vX.Y.Z`) to trigger the release workflow.
