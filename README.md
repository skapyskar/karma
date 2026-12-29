# Karma

Karma turns everyday productivity into a training circuit. Build momentum with tasks, habits, Focus sessions, and an audio-first assistant that can understand Indian languages. Tasks earn XP, streaks multiply it, and habits respawn on schedule.

[Open Karma on the web](https://karma-hq.vercel.app)

**Sarvam Year-End Hackathon · Hit the gym track**

![Karma 1.0.0 training mascots: eight workout stations](docs/karma-training-circuit.png)

Gym companions are the default in 1.0.0: lift with Skar and Scout, jump rope with Pip, train as a team with Link & Loop, and keep going with Moss and Tock. The original characters remain available through **Themes and appearance → Mascot style → Normal**. The gym artwork is bundled locally for offline use.

### Assistant and platform

- Sarvam voice profile: Saaras speech-to-text, Sarvam chat, and Bulbul text-to-speech; the OpenRouter profile remains an independent option.
- Multilingual transcript/translation assistance and an opt-in structured planning and Prism semantic-review path. Unsafe or uncertain plans do not authorize effects.
- Shared web and Capacitor Android experience with local IndexedDB storage, account-scoped durable actions and receipt-based synchronization.

The V2 planner is an opt-in candidate, not a claim of universal language or physical-device acceptance. Production provider selection and fallback remain explicit.

## How the game works

- **Tiers** — every task is S / A / B / C (100 / 60 / 30 / 10 base XP).
- **Time limits** — give a task a duration and beat it for **+25% XP**. The focus timer auto-completes with the bonus.
- **Streaks** — complete anything each day to keep the flame. Multipliers: ×1.1 @ 3d, ×1.3 @ 7d, ×1.5 @ 14d, ×2 @ 30d.
- **Habits** — weekly templates spawn a fresh instance every scheduled day (+10 bonus XP each).
- **Diminishing returns** — C-tier spam and S-tier grinding pay less as the day goes on.
- **Coins** — 1 coin per 10 XP earned (currency for future shop features).
- **Levels** — quadratic curve: level n needs 500·(n−1)² lifetime XP. Ranks unlock as you climb.
- **Efficiency** — earned XP vs. possible XP per day, graphed, plus a commit-style activity heatmap.

## Appearance

Choose from 21 light and dark palettes, persisted per browser or device. Gym/Normal mascot style, wallpaper and character motion are independent appearance preferences.
The navbar toggles between **Board** (the three panels) and **Focus** — a fullscreen live clock with date, greeting, streak/XP chips, and your next quests, made to sit on a spare desktop workspace. On phones the boards become bottom-tab pages and the stat cards swipe horizontally.

## The three boards

1. **The Dump** — zero-friction capture. Add a title (and optional deadline), schedule it later.
2. **Today's Ops** — today's missions with deadlines, time limits, and rep counters. Overdue tasks nag until rescheduled or dumped.
3. **Habits** — recurring weekly templates.

## Focus audio

The default playlist cycles through four credited nature recordings. Each ambience channel also has its own volume control. Upload MP3 plays a file locally, and Default playlist returns to the bundled recordings. See [third-party notices](THIRD_PARTY_NOTICES.md) for sources and licenses.

## Stack

Next.js 16 (App Router) · React 19 · Tailwind v4 · Prisma 7 + PostgreSQL · NextAuth (GitHub / Google)

## Setup

```bash
cp .env.example .env    # fill in DATABASE_URL, NEXTAUTH_SECRET, OAuth creds
npm install
npx prisma migrate deploy   # or `migrate dev` while developing
npx prisma generate
npm run dev
```

## Vercel database and login setup

In Supabase, open the intended project's **Connect** dialog and copy the full
**Transaction pooler** URI into Vercel's **Production** `DATABASE_URL`. Use the
**Session pooler** URI for `DIRECT_URL` (Prisma migrations). Replace only the
password placeholder with the database password, percent-encoding reserved
characters such as `@`, `:`, `/`, `#`, and `%`.
In Vercel's value field, paste the URI alone, without `DATABASE_URL=` or
surrounding quotes.

Copy the host exactly, including its `aws-0` / `aws-1` cluster index and region;
the region alone does not determine the host. The shared-pooler username must
include the project's reference, usually `postgres.<project-ref>`. Confirm that
the project is running; resume it in Supabase if it is paused.

An OAuth callback error containing `(ENOTFOUND) tenant/user ... not found` means
the shared pooler cannot match the host and username to a project, so NextAuth
cannot look up the account or create a session. Fix the connection URI first.
The `url.parse()` deprecation warning is separate from this database error.
See [Supabase's troubleshooting guide](https://supabase.com/docs/guides/troubleshooting/tenant-or-user-not-found).

Also set `NEXTAUTH_URL` to the canonical production HTTPS origin and keep a
stable `NEXTAUTH_SECRET`. OAuth provider callback URLs must use that origin:
`https://<your-domain>/api/auth/callback/github` and
`https://<your-domain>/api/auth/callback/google`. Vercel environment changes
apply to new deployments, so redeploy Production after updating them.

To check the connection and the auth tables without changing data, run this
with the same environment values as the deployment (do not commit secrets):

```bash
npm run db:check
```

The command uses Next.js environment-file precedence, prints no credentials,
and returns a nonzero exit status on failure. `DIRECT_URL` is only used by the
Prisma CLI; changing it alone will not fix the deployed app's `DATABASE_URL`.
Run `npm test` for connection configuration and login error regression checks.

Key layout:

```
src/lib/gamification.ts   ← all XP/level/coin math (single source of truth)
src/lib/api.ts            ← route auth helper + daily habit seeding
src/app/api/tasks/*       ← create / complete / uncomplete / update / delete
src/app/dashboard/*       ← the HUD
```

## Version 1.1.0

The Sarvam assistant uses the reviewed semantic planner for compatible clients, including natural-language task workflows, bounded clarification, and explicit approval for consequential edits. Older Android clients keep the legacy assistant until updated. The Android app remains `com.karma.app` (version code 36).

## Version 1.0.0

Mascots now train by default. Choose **Normal** instead of **Gym** to keep their original look. The Android app remains `com.karma.app` (version code 35).

## Version 0.2.0

Karma 0.2.0 incorporates the GitGud v4.0.0 foundation at
`19411d8daa631efee16557aa0b4499d60ab56b5c`. The Android build uses
`com.karma.app`. Set `KARMA_API_ORIGIN` to a dedicated Karma HTTPS origin
before running `npm run mobile:build`. Configure separate Karma database,
OAuth and assistant provider credentials. The local model bundle is optional
and requires its own model files and license review.
