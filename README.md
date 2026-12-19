# EU Stranger

Anonymous, text-only, one-to-one random chat for adults in the Eastern University community. This project is designed for GitHub Pages (frontend) + Supabase (backend).

## Included

- Mobile-first dark green UI inspired by the supplied reference screenshots
- No signup form, email verification, phone verification or public profile
- Anonymous Supabase authentication (a technical anonymous ID is created in the background)
- Random one-to-one matching using a server-side queue
- Real-time text messages
- Next Stranger / leave chat (either person leaving ends the temporary chat)
- Blocks links, phone-number-like strings and a starter list of abusive words on the server
- Warning counter and automatic ban after 5 detected violations
- Report action
- No photo, video, audio or file upload controls
- GitHub Actions deployment to GitHub Pages

## Important before launch

This is a starter implementation, not a finished university-approved safety product. It does not verify that a visitor is actually an Eastern University student. Anyone with the public URL can enter. If access must be limited to EU students, a university-approved verification method is required.

Automatic language moderation cannot reliably detect every insult, threat, spelling variation, coded phrase or language. The included profanity list is intentionally small and must be expanded and tested by moderators. Phone-number detection may occasionally block ordinary numeric text. A permanent ban is tied to an anonymous account/browser session and can be evaded by clearing browser data or using another browser/device. Add human moderation and an appeal process before public launch.

The database currently keeps moderation events and reports. When either participant leaves, the active chat is ended and its message rows are deleted by the leave RPC. Report and moderation records are retained. Configure an additional retention/deletion job for old report and moderation records before launch.

## 1. Create a Supabase project

1. Create a free project at https://supabase.com/.
2. Open **SQL Editor**, create a query, paste all of `supabase/schema.sql`, and run it.
3. Open **Authentication → Sign In / Providers** and enable **Anonymous Sign-Ins**.
4. Open **Project Settings → API** and copy:
   - Project URL
   - `anon` / publishable public key
5. In **Database → Replication** (or Realtime settings), confirm Realtime is enabled for `messages`, `chats`, and `chat_members`. The SQL attempts to add the first two chat tables to the realtime publication; if Supabase reports a duplicate/publication issue, enable the tables in the dashboard manually.

Do not put a `service_role` key in the frontend or GitHub Pages. Only the public anon/publishable key belongs in the frontend.

## 2. Publish through GitHub

1. Create a new **public** GitHub repository named `eu-stranger` (or another name).
2. Upload all files from this project, keeping the folder structure, and push them to the `main` branch.
3. In the repository, open **Settings → Secrets and variables → Actions → New repository secret**.
4. Add these two secrets:
   - `VITE_SUPABASE_URL` = your Supabase Project URL
   - `VITE_SUPABASE_ANON_KEY` = your Supabase anon/publishable key
5. Open **Settings → Pages** and set **Build and deployment → Source** to **GitHub Actions**.
6. Go to **Actions**, open the workflow and run it, or push a commit to `main`.
7. When deployment finishes, GitHub will show the public Pages URL, usually `https://YOUR-USERNAME.github.io/eu-stranger/`.

## 3. Test before sharing

Use two separate browsers or devices:
- Open the site in both and accept the rules.
- Press Start chatting in both. They should match.
- Send text in both directions.
- Try sending a URL, a phone number, and a word from the moderation list. The server should issue a warning and block the message.
- Confirm the fifth detected violation bans that anonymous account.
- Test Next, Report, chat ending and a fresh match.
- Test mobile layout.

## 4. Run locally

```bash
npm install
cp .env.example .env
# Fill in VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY
npm run dev
```

## 5. Before real public launch

- Get permission to use Eastern University's name/branding. This is an independent student project unless formally approved; do not imply university endorsement.
- Publish clear Terms, Privacy Policy, community rules and contact details for moderation.
- Decide a lawful retention period and implement scheduled deletion for ended chats and old reports.
- Expand and test Bengali, Banglish and English moderation patterns with human reviewers.
- Add CAPTCHA/rate limiting/abuse controls to reduce spam and queue attacks.
- Set up an admin-only moderation dashboard and an appeal path.
- Test Supabase RLS and RPC permissions with two normal anonymous users. Do not expose admin/service-role credentials.

## Technical note

GitHub Pages only hosts the static frontend. Supabase provides anonymous sessions, database, matching RPCs and Realtime messaging. The app will not connect until the Supabase setup and GitHub secrets are completed.


## Deploy free on Cloudflare Pages
See [`CLOUDFLARE-DEPLOY.md`](./CLOUDFLARE-DEPLOY.md) for the Cloudflare Pages setup and free `pages.dev` address instructions.
