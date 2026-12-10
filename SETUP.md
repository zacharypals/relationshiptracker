# Setup

Do these once. Replace `YOU` with your GitHub user name and `REPO` with this repo's name.

## 1. Cloudflare Worker
1. `cd worker && npm install`
2. `npx wrangler d1 create rolodex-db`; copy the printed `database_id` into `wrangler.toml`.
3. `npx wrangler r2 bucket create rolodex-photos`
4. `npx wrangler d1 migrations apply rolodex-db --remote`
5. In `wrangler.toml` set `ALLOWED_ORIGIN = "https://YOU.github.io"` and `REDIRECT_URI = "https://YOU.github.io/REPO/oauth.html"`.
6. In `wrangler.toml` also set `GOOGLE_CLIENT_ID` and `ALLOWED_EMAILS` (comma separated: Christine's and yours). Only two secrets are set from the terminal: `npx wrangler secret put GOOGLE_CLIENT_SECRET` and `npx wrangler secret put TOKEN_ENC_KEY` (32 random bytes, base64: `openssl rand -base64 32`).
7. `npx wrangler deploy` and note the `https://rolodex-api.<account>.workers.dev` address.

## 2. Google sign-in
In Google Cloud Console: new project, enable the Drive API, configure the OAuth consent screen (add both emails as test users), create a **Web** OAuth client with authorized redirect URI `https://YOU.github.io/REPO/oauth.html`. Its client id goes in `wrangler.toml` and `src/platform.js`; the client secret is set as a Worker secret.

## 3. Point the app at them
Edit `APP_CONFIG` at the top of `src/platform.js` (API_URL, CLIENT_ID, REDIRECT_URI), run `npm install && npm run build`, commit, and push.

## 4. GitHub Pages
Repo Settings → Pages → deploy from the main branch, root folder. On her iPhone: open the page in Safari → Share → Add to Home Screen. Sign in once.

## Notes
- Nightly backup writes JSON (not photos) to a "Rolodex Backups" folder in her Drive. Photos live in R2 only.
- Tests: `npm test`. Browser smoke test: `npm run smoke`.
