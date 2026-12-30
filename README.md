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

The app starts empty: no fake contacts, chats, stories or calls. Create an account (or use **Continue as Demo User**, which only creates the shared `you` account — username `you` / password `demo123`). Chats begin when real people register and message each other.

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

## Deploy live URL (Render — free, one-click Blueprint)
`server/index.mjs` serves the built React app + API + Socket.IO from one process,
so a single Web Service is enough. The repo ships a Render Blueprint (`render.yaml`):

1. Go to **https://dashboard.render.com** → sign up / log in (free).
2. **New → Blueprint** → connect the GitHub repo `amitvalmiki123/MaxPopChat`.
3. Render reads `render.yaml` automatically → click **Apply**. It creates the
   `maxpopchat` web service (free plan, Node 22, auto-generated `SESSION_SECRET`),
   builds it, and deploys. First deploy takes a few minutes.
4. Your live URL looks like **`https://maxpopchat.onrender.com`** (or similar).
   Open it on your phone → **Add to Home Screen** for an app-like experience.

Manual alternative (Web Service instead of Blueprint):
**Build Command:** `npm install --prefix server && npm install --prefix client && npm run build --prefix client`
**Start Command:** `npm start --prefix server` · **Environment:** `SESSION_SECRET` = long random string.

> Note: on the free plan the filesystem/SQLite is ephemeral — user data resets
> on redeploy/restart, and the service sleeps when idle (first request after sleep
> takes ~30s). Use a paid persistent disk or Postgres/Turso for durability later.

## Connect the APK to the live backend
The APK bundles the web UI, so the backend URL is baked in at build time
(`VITE_API_BASE`, see `client/src/api.js`):

1. After Render deploy, copy your URL, e.g. `https://maxpopchat.onrender.com`
   (**no trailing slash**).
2. On GitHub open the repo → **Settings → Secrets and variables → Actions →
   Variables → New repository variable**: name `API_BASE`, value = your Render URL.
3. Repo → **Actions → Build Android APK → Run workflow** (or just push — every push
   rebuilds with the variable). You can also paste the URL into the
   `api_base` input when running the workflow manually.
4. Download the new **`maxpopchat-debug-apk`** artifact and install it — chats,
   messages and socket live sync now talk to your Render server from the phone.

## Android APK (GitHub Actions)
`.github/workflows/android-apk.yml` builds a debug APK automatically on every push
to `main` or `arena/646e9c46-maxpopchat` using Capacitor (`client/capacitor.config.json`,
appId `com.maxpopchat.app`).

1. Push to GitHub → open the repo's **Actions** tab.
2. Open the latest **Build Android APK** run → download the
   **`maxpopchat-debug-apk`** artifact.
3. Unzip → install `app-debug.apk` on your phone (allow "install from unknown sources").

## End-to-end encryption (E2EE v1)
Implemented with the Web Crypto API (`client/src/crypto.js`): each user has an
ECDH P-256 identity keypair on their device; only the public key (JWK) is published
(`PUT /api/users/me/public-key`). Every message payload (text, photo data URLs,
voice notes, reply quote) is encrypted with a fresh AES-GCM key that is wrapped
per chat member (ECDH + HKDF). The server stores only the ciphertext blob — it
never sees plaintext or private keys. If any chat member has no public key yet
(e.g. a contact who has never signed in on a device with E2EE), sending falls back
to plaintext so messaging keeps working. Limitation (v1): a message decrypts only on a device
holding the private key it was wrapped for.

## Privacy note
User data (SQLite DB) is git-ignored (`server/*.sqlite`) and must never be committed.
Passwords are hashed with `scrypt`; sessions use HMAC-signed tokens (`server/auth.mjs`).
