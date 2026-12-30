# MaxPopChat

Full-stack realtime mobile messaging app (React + Vite + Express + Socket.IO + SQLite),
inspired by the Dribbble "Mobile Chat App" design — warm dark palette
(`#0C0706`, `#4E362D`, `#B94B1F`, `#E6D5CF`, `#CBB9B4`, `#A79894`, `#887A75`).

## Screens
- Auth (register / sign in / one-click demo)
- Chats inbox — stories row, filter chips (All, Favorites, Work, Groups, Communities), search, pins, unread badges
- Conversation — bubbles, @mention highlight, stacked photo cards, emoji reactions, typing indicator, glass composer
- Calls, Updates/Stories (viewer + post update), Profile & Settings
- New Chat / Group modal

Demo account: username `you` / password `demo123` (or use **Continue as Demo User**).

## Run locally
```bash
# backend (port 3001)
npm install --prefix server
npm start --prefix server

# frontend dev (port 5173, proxies /api + /socket.io to 3001)
npm install --prefix client
npm run dev --prefix client
```

Production: `npm run build --prefix client` — the Express server serves `client/dist`
with an SPA fallback, so a single process serves UI + API + Socket.IO.

## Deploy live URL (Render — free)
`server/index.mjs` already serves the built React app, so deploy **one Web Service**:

- **Build Command:**
  ```
  npm install --prefix server && npm install --prefix client && npm run build --prefix client
  ```
- **Start Command:**
  ```
  npm start --prefix server
  ```
- **Environment variable:** `SESSION_SECRET` = a long random string (never commit it).

After deploy you get `https://<your-service>.onrender.com` — open it on mobile and
use browser **"Add to Home Screen"** for an app-like experience.

> Note: on free tiers the filesystem/SQLite is ephemeral — data resets on redeploy/restart.
> Use a persistent disk or move to Postgres/Turso when you need durability.

## Android APK (GitHub Actions)
`.github/workflows/android-apk.yml` builds a debug APK automatically on every push
to `main` or `arena/646e9c46-maxpopchat` using Capacitor (`client/capacitor.config.json`,
appId `com.maxpopchat.app`).

1. Push to GitHub → open the repo's **Actions** tab.
2. Open the latest **Build Android APK** run → download the
   **`maxpopchat-debug-apk`** artifact.
3. Unzip → install `app-debug.apk` on your phone (allow "install from unknown sources").

The APK bundles the web UI (`client/dist`). For live messaging from the APK it must
reach the deployed backend URL.

## End-to-end encryption (E2EE v1)
Implemented with the Web Crypto API (`client/src/crypto.js`): each user has an
ECDH P-256 identity keypair on their device; only the public key (JWK) is published
(`PUT /api/users/me/public-key`). Every message payload (text, photo data URLs,
voice notes, reply quote) is encrypted with a fresh AES-GCM key that is wrapped
per chat member (ECDH + HKDF). The server stores only the ciphertext blob — it
never sees plaintext or private keys. If any chat member has no public key yet
(e.g. seeded demo contacts who never signed in), sending falls back to plaintext
so the demo keeps working. Limitation (v1): a message decrypts only on a device
holding the private key it was wrapped for.

## Privacy note
User data (SQLite DB) is git-ignored (`server/*.sqlite`) and must never be committed.
Passwords are hashed with `scrypt`; sessions use HMAC-signed tokens (`server/auth.mjs`).
