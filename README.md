# lifestory-kidsbooks

Custom picture books for families. Human authors and illustrators write the stories and draw the art; a parent uploads
a photo of each family member, approves a character sheet of them drawn in the book's style, and orders the book. Each
page's characters are then redrawn from those sheets, and a person reviews the book before it prints. See
[docs/brief.md](docs/brief.md) and the photo-book decisions D56–D58 in [docs/decisions.md](docs/decisions.md).

This is a demo codebase: an open-source, realistic product used to test background coding agents.

**Status:** milestone 1 (invite-only vertical slice) is complete:

1. The operator invites a new family; the invitee sets a password and owns a one-person family. An owner invites a
   parent or a view-only member (emails go to `/__dev/mailbox` in development).
2. For each role of a book, the parent says who plays it: a name, what the kids call them, pronouns, and an age.
3. The seeded sample story "The Kite Day" (book format 4, placeholder art with stock figures).
4. A family picks who plays each role and makes a book. Photo books (D56–D58) are being built on top of this: until a
   book's figures are drawn from its sheets, its pages show the story's stock characters.
5. The editor shows a page as it will print and edits its text.
6. The worker renders a print-ready PDF proof with headless Chromium; the parent downloads it and approves it for
   print.

`apps/web/e2e/milestone1.spec.ts` walks all six in order. Plan: [docs/plan.md](docs/plan.md); decisions:
[docs/decisions.md](docs/decisions.md).

## Stack

TypeScript everywhere, in a pnpm monorepo:

- `apps/web`: TanStack Start (React, Tailwind, shadcn/ui), Better Auth
- `apps/worker`: [Absurd](https://github.com/earendil-works/absurd) durable workflows on Postgres
- `packages/core`: Effect v4 services shared by the web server and the worker
- `packages/db`: Drizzle schema and migrations
- Postgres and S3-compatible storage (SeaweedFS locally). Image generation goes through a provider
  interface; a fake provider is the default, so nothing needs a GPU.

## Setup

Requirements: [mise](https://mise.jdx.dev) (pins Node and pnpm in `mise.toml`) and Docker with Compose.

```sh
mise install                                         # Node and pnpm at the pinned versions
cp .env.example .env
mise run install                                     # pnpm install --frozen-lockfile
mise exec -- pnpm exec playwright install chromium   # the worker's PDF proofs and the end-to-end test
mise run stack                                       # Postgres + SeaweedFS, migrate, seed, web app + worker
```

`mise tasks` lists every command.

Then open http://localhost:3000/__dev/log-me-in/parent@lifestory.dev?returnTo=/ to sign in as the seeded parent.
Other seeded accounts are listed in [AGENTS.md](AGENTS.md).

In an Amp orb, `.agents/setup` does all of the above except starting the app; run `amp orb services ensure`.

## Checks

```sh
mise run check      # typecheck, lint, formatting (oxfmt), unit tests
mise run format     # rewrite files the way format:check expects
mise run test:e2e   # Playwright; needs the stack's Postgres and SeaweedFS running, migrated and seeded
mise run test:e2e -- milestone1   # only the walk through the whole milestone 1 slice
```

`test:e2e` starts its own worker, and a web app unless one is already on :3000. It refuses to start while another
worker beats on the same database, since that worker would take the tests' tasks with its own provider and origin. Set `E2E_SCREENSHOTS=<dir>` to keep
screenshots of the character form and the editor and the downloaded proof PDF.

CI (`.github/workflows/ci.yml`) runs the same mise tasks.

## Deploying

The app ships as two images, built from the repository root, that need only Postgres and an S3-compatible
bucket. They read the variables in `.env.example`; production also sets `BETTER_AUTH_URL` to its public origin.

- `apps/web/Dockerfile`: the web app on `$PORT`. Before each release, run `node packages/db/src/migrate.ts`
  in the same image to apply migrations (idempotent; it takes a lock, so the worker image can run it at the same time).
- `apps/worker/Dockerfile`: the Absurd worker, with Chromium for PDF proofs. Set `PRINT_APP_URL` to the web app's
  origin as the worker reaches it (on Railway, its private domain).

Production images never serve the `/__dev` routes (they are compiled out of `vite build`), and the development
seed refuses to run with `NODE_ENV=production`. The operator account comes from
`node packages/core/src/operator-create.ts --email <email>`, run once in the web image (D21; see "Railway" below).
Until an email provider is added, invitation and set-password links appear only in the web service's log (D23).
`GET /api/health` reads Postgres and returns `{"status":"ok","migrations":<n>,"version":"<commit>","workers":[...]}`:
the commit the web app runs (`APP_VERSION`, else Railway's `RAILWAY_GIT_COMMIT_SHA`) and the workers that beat in the
last 90 seconds, each with its commit.

After every production deploy, the "Deploy check" workflow (triggered by Railway's GitHub deployment statuses) waits for
both services to run the deployed commit and checks the live site without signing in (D34); a failure shows as a failed run
and a red check on the commit, without an email. Don't "Run workflow" on `main` while a deploy waits for CI:
Railway waits for that run too, and skips the deploy if it fails. Run it by hand with
`mise run deploy:check -- --sha <commit> [--url <origin>] [--wait-minutes <n>]`, or "Run workflow" on GitHub.

### Railway

The Railway project `lifestory-kidsbooks` (environment `production`) runs `web`, `worker`, and `postgres`, with the
`lifestory-data` bucket. It's live at https://lifestory.devopsdirective.com, the web service's custom domain; always
use it. `BETTER_AUTH_URL` is `https://${{RAILWAY_PUBLIC_DOMAIN}}`, which resolves to the custom domain, so sign-in from
the service's `*.up.railway.app` domain fails with `INVALID_ORIGIN`. `.railway/railway.ts`
declares the services, their GitHub source, Dockerfiles, pre-deploy migration, the web app's healthcheck, and every
variable ([Railway Infrastructure as Code](https://docs.railway.com/infrastructure-as-code)).

Both services deploy every push to `main` by themselves, once its GitHub checks pass (Railway's "wait for CI"; a push
whose CI run was cancelled by a newer push is skipped, and the newer one deploys). Each runs the migration before it
starts, so whichever service releases first migrates the database and the other finds nothing to do. To change the
configuration, use the CLI (`npm install -g @railway/cli`, 5.74 or newer) with a project token in `RAILWAY_TOKEN`, or
after `railway login` and `railway link`. `railway config` evaluates the file with the `railway` SDK from the root
devDependencies (`mise run install`):

```sh
railway config plan                    # preview config changes in .railway/railway.ts
railway config apply                   # apply them
railway deployment list --service web  # deployments, newest first
curl https://lifestory.devopsdirective.com/api/health
```

`railway up --service <web|worker> --ci` still deploys the local working tree (minus `.gitignore`d files) by hand,
for example to redeploy without a push; the next push to `main` replaces it.
`BETTER_AUTH_SECRET` is set once on `web` (the worker references it) and stays out of the config file:
`railway variables --service web --set "BETTER_AUTH_SECRET=$(openssl rand -base64 32)"`. Railway buckets use
virtual-hosted-style URLs, hence `S3_FORCE_PATH_STYLE=false`.

#### Agent SSH access from an Amp orb

The dedicated Railway user is `sid+bot@devopsdirective.com` (GitHub login `sidpalas-bot`), invited directly to this project with editing access. Its SSH public key belongs in the bot's **personal Account Settings → SSH Keys**, not its workspace's keys. The private key is the Amp **project secret** `RAILWAY_SSH_PRIVATE_KEY`; all this Amp project's orbs can receive it. Never paste it into a thread, commit it, or copy it into `.env`, a setup snapshot, or scratch backups. If a running orb does not have a newly saved secret, run `amp orb restart-processes` before retrying.

Access has two independent paths:

- **SSH key:** execute commands as the container user, access readable environment credentials, files and mounted volumes, and reach databases/storage using the service's credentials. This is production shell access, not an import-only credential. A personal key follows its Railway user's permissions; workspace-owned keys reach every service in that workspace. A project token or `--service` flag does not narrow the key's authority.
- **Railway API authentication:** `RAILWAY_TOKEN` is scoped to one environment in one project; `RAILWAY_API_TOKEN` or `railway login` authenticates an account/workspace. These credentials authorize supported CLI/API operations such as changing service settings, independently of SSH. Set only one token variable. The bot's editing role does not make its SSH private key an API bearer token. The orb may already have a separate project token; do not attribute its permissions to the SSH key.

Verified on 2026-11-20: the bot's personal key reached production `web`, returned `/app`, and confirmed the importer exists. Neither a normal SSH command nor an explicit login shell had `RAILWAY_API_TOKEN`, `RAILWAY_TOKEN`, or a saved `~/.railway/config.json`. Do not assume SSH supplies API credentials, or claim that changing project settings via the key was tested. The minimum SSH role and denial to other projects have not been tested. Moving this key from the bot's workspace to its personal account resolved an authenticated-but-`No target found` failure.

Use direct OpenSSH for a known service-instance ID; it needs no Railway CLI or API token. The production web service-instance ID verified above is `2f3f3fd6-f58c-480a-a475-fcddf84c364c` (not the service ID). The app's custom domain did not work as an SSH target. This example runs only a harmless marker and file-existence check:

```sh
set -eu
umask 077
: "${RAILWAY_SSH_PRIVATE_KEY:?Missing Amp project secret}"
mkdir -p "$HOME/.ssh"
chmod 700 "$HOME/.ssh"
keyfile=$(mktemp "$HOME/.ssh/railway_amp_test.XXXXXX")
trap 'rm -f "$keyfile"' EXIT

# The saved secret may have flattened line breaks. Restore only its wrapping.
python3 - "$keyfile" <<'PY'
import base64, os, sys, textwrap
value = os.environ["RAILWAY_SSH_PRIVATE_KEY"].strip()
header = "-----BEGIN OPENSSH PRIVATE KEY-----"
footer = "-----END OPENSSH PRIVATE KEY-----"
assert value.startswith(header) and value.endswith(footer), "Invalid private-key envelope"
payload = "".join(value[len(header):-len(footer)].split())
assert base64.b64decode(payload, validate=True).startswith(b"openssh-key-v1\0"), "Invalid key payload"
with open(sys.argv[1], "w") as key:
    key.write(header + "\n" + "\n".join(textwrap.wrap(payload, 70)) + "\n" + footer + "\n")
PY
ssh-keygen -y -P '' -f "$keyfile" >/dev/null
ssh -T -i "$keyfile" \
  -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=15 \
  -o StrictHostKeyChecking=accept-new \
  -o UserKnownHostsFile="$HOME/.ssh/railway_known_hosts" \
  2f3f3fd6-f58c-480a-a475-fcddf84c364c@ssh.railway.com \
  'node --input-type=module' <<'JS'
import { existsSync } from 'node:fs';
console.log('AMP_SSH_CONNECTION_OK');
console.log('cwd=' + process.cwd());
console.log('importer_present=' + existsSync('packages/core/src/story-import.ts'));
JS
```

Run this in a shell without tracing (`set -x`). The temporary key is mode `600` under a mode-`700` directory and is removed on exit. `accept-new` trusts the gateway's host key on first contact and rejects changed keys afterward; never bypass a changed-host-key error. An encrypted key needs a privately unlocked SSH agent; do not put its passphrase into commands or logs.

If the target changes, obtain its **service-instance ID** from the dashboard's Copy Service Instance ID action, or use the separately authenticated CLI: `npm exec --yes --package=@railway/cli@5.74.0 -- railway ssh config --project 932e3e8c-d02f-4a61-b877-64fc48828dd5 --environment production --service web -i <temporary-key-path> --dry-run`. The generated `User` is the target. For `railway ssh` itself, pass `-i` explicitly: automatic key discovery/registration uses account/workspace key APIs, which a project token cannot access. Do not register another key or widen permissions to work around an access failure.

Authorize the operation, not just the connection: a connection test does not authorize an import, migration, deploy, settings change, or production data write. Run only the approved remote command and report its result without dumping environment variables or secrets. Imports use the deployed image's fixtures and credentials, not local unshipped edits; `railway run` runs locally and is not equivalent. Service/variable configuration changes still go through `.railway/railway.ts` and `railway config plan`/`apply`, with approval.

References: [Railway SSH](https://docs.railway.com/cli/ssh), [API token scopes](https://docs.railway.com/integrations/api), [Amp secrets](https://ampcode.com/docs/orbs/handling-secrets).

#### Production operator and story commands

Create the operator account once, after the first deploy (D21). Open a shell in the web container under your own
Railway login; the command prompts for the password without echoing it, so it needs that interactive terminal:

```sh
railway ssh --service web
node packages/core/src/operator-create.ts --email <email> --name "<name>"   # inside the container, in /app
```

It creates the `admin` account and its one-person family, or promotes an existing user; running it again changes
nothing. Locally, `mise run operator:create -- --email <email>` runs the same script with `.env` loaded.

Stories reach production the same way (D33): the web image ships `fixtures/stories`, and the import command publishes
a story directory under an existing account, usually the operator's. It needs no prompt, so `railway ssh` can run it
directly:

```sh
railway ssh --service web -- node packages/core/src/story-import.ts --author <operator email> fixtures/stories/kite-day
```

It prints the story, its URL and version, and who published it; running it again changes nothing. To change anything
the version already has, raise `version` in its `story.json` (stored versions never change) and run it again. Locally: `mise run story:import -- --author <email> fixtures/stories/<story>`.

A real book's art (tens of MB) stays out of this public repository. The illustrator's PSDs are exported on the Mac
that has them, as a layer export: `export.json`, `text-layout.json`, `assets/fonts/` and `pages/<pageId>/` with
`plate.jpg`, `hero.png` and `occluders/` (Dream Adventure's came from thread
T-01a1fe52-571e-740b-9ac7-821990daba31). `fixtures/art-sources/psd-export.py` writes that export from PSDs laid out
as `plate`, `hero` and `foreground` groups, and `psd-layers.py` writes scripted fixes into a PSD; the skill
`.agents/skills/preparing-layered-art` covers the layout and both. Only these tools, the converter,
`packages/core/src/story-from-export.ts`, and the story's settings, `fixtures/art-sources/<story>.json`, are committed. The converter builds a story directory outside
the repository and validates its manifest, including that figures on a page stay apart:

```sh
node packages/core/src/story-from-export.ts --export <export dir> --config fixtures/art-sources/dream-adventure.json \
  --sheet <stock sheet image> --out .amp/in/dream-adventure [--stock <dir of pNN.png stock figures>]
```

To publish it in production, copy the directory into the web container over the bot's SSH key, then import it from
there; this writes production data, so it needs a request in the thread:

```sh
tar -C .amp/in -cz dream-adventure | ssh <ssh options above> <web service-instance ID>@ssh.railway.com \
  'rm -rf /tmp/dream-adventure && tar -C /tmp -xz && node packages/core/src/story-import.ts --author <operator email> /tmp/dream-adventure'
```

Production draws character sheets and figures with OpenAI (`IMAGE_PROVIDER=openai` in `.railway/railway.ts`; "Image
generation" below). The API key is set once on the web service, never in that file, and the worker references it. Set it
before applying a config that selects OpenAI: both services build the provider when they start and fail without it.

```sh
railway variables --service web --set "OPENAI_API_KEY=<key>"
railway config plan && railway config apply
```

### Email

Production logs invitation and set-password links until Resend sends them (D39). To switch, once:

1. In Resend, add a sending domain (production uses `mail.devopsdirective.com`) and create its DNS records (SPF, DKIM)
   until Resend shows it verified.
2. Set the key on the web service, never in `.railway/railway.ts`:
   `railway variables --service web --set "RESEND_API_KEY=<key>" --skip-deploys`.
3. In `.railway/railway.ts`, add `EMAIL_PROVIDER: "resend"`, `EMAIL_FROM: "Lifestory <hello@<that domain>>"`, and
   `RESEND_API_KEY: preserve()` to the web service's `env`, then `railway config plan && railway config apply`.

Invites then fail visibly if Resend refuses an email (an unverified domain, a wrong key); the web log has the error and
the link. The worker uses the web service's email settings and public `BETTER_AUTH_URL` to notify the ordering
editor when a book is ready to read. With the log provider, look in the worker log, not the web mailbox.

### Agent account

Agents verifying a deploy sign in as an ordinary family, "Amp agent", which the operator invites (D38). It
sees published stories and its own made-up characters, books, and proofs, never another family's, and it is not the
operator. Set it up once:

1. Sign in as the operator at https://lifestory.devopsdirective.com and, under "Invite a new family", invite name
   `Amp agent` with an address you receive, such as `sid+lifestory-agent@<your domain>`.
2. Generate a password (`openssl rand -base64 24`) and set it from the link in the invitation email (D39).
3. In Amp Settings → Secrets, add project secrets `LIFESTORY_AGENT_EMAIL` and `LIFESTORY_AGENT_PASSWORD` for this
   project.

An agent then signs in at `/sign-in` with agent-browser, or with curl:

```sh
jq -n --arg email "$LIFESTORY_AGENT_EMAIL" --arg password "$LIFESTORY_AGENT_PASSWORD" '{$email, $password}' |
  curl -sf -c /tmp/agent.jar -H 'content-type: application/json' -d @- \
    https://lifestory.devopsdirective.com/api/auth/sign-in/email >/dev/null
curl -sf -b /tmp/agent.jar https://lifestory.devopsdirective.com/api/auth/get-session | jq .user.email
```

## Image generation

All generation goes through the `ImageProvider` service (`packages/core/src/generations.ts`). The fake provider (the
default) answers with deterministic images, so the whole path runs locally and in CI. For real generation (D56), set
on the web app and the worker (both build the provider when they start) and restart them:

```sh
IMAGE_PROVIDER=openai
OPENAI_API_KEY=<key>                        # every edit is billed
OPENAI_PHOTO_MODEL=gpt-image-2.5-sunburst   # the default
OPENAI_IMAGE_QUALITY=medium                 # the default
OPENAI_DATA_RETENTION=standard              # "zero" only once the OpenAI project has zero data retention
```

`OPENAI_DATA_RETENTION` doesn't block anything: it states what the OpenAI project keeps, and the policies,
the consent statement and the landing page describe that retention (`retentionCopy` in `packages/core/src/contracts.ts`). Each generation's
provider, token usage, and cost are on its `generation` row (`select provider, cost_usd from generation`).

## Printing

A paid, approved book goes to the printer through the `PrintProvider` service (`packages/core/src/printing.ts`, D63).
`PRINT_PROVIDER=off` (the default) holds every order for the operator; `fake` accepts them and is what `.env.example`
sets. For Lulu's sandbox (jobs never print and are never charged), set on the web app and the worker:

```sh
PRINT_PROVIDER=lulu
LULU_ENV=sandbox                 # "production" charges the card on the Lulu account
LULU_CLIENT_KEY=<key>            # developers.sandbox.lulu.com → API keys
LULU_CLIENT_SECRET=<secret>
LULU_CONTACT_EMAIL=<our address> # Lulu writes here about a job
```

Register `<app origin>/api/print/webhook` for `PRINT_JOB_STATUS_CHANGED` in Lulu's developer portal.

## Payments (Stripe)

The parent picks a format and shipping speed and sees the total before Stripe Checkout (`packages/core/src/payments.ts`, D64).
The signed webhook `/api/stripe/webhook` and the parent's return both settle the order by reading the session from Stripe;
settling twice is harmless. Even a free book needs a completed Checkout for delivery details. `PAYMENT_PROVIDER` is no longer read.
A live key (`sk_live_`, `rk_live_`) is refused unless `STRIPE_LIVE=enabled`. Refusing a
paid book in review refunds it in full (Sid, 2026-12-12); if Stripe can't, Admin flags the order to refund by hand in
Stripe's dashboard. The app also refunds a second payment for an order already paid.

In **Admin → Book coupons**, choose a hard-to-guess code (6–32 letters, digits or hyphens), a shared use limit
and either the final book price in USD (including standard shipping) or a free book with standard shipping only.
For at-cost books, include printing, shipping and any fees in the price you set. Share the code directly. Families
apply it after drawing their characters. Checkout holds one use until expiry or completion. Disabling a code stops
new checkouts; it doesn't cancel open sessions. Refunding or deleting a settled book doesn't restore a use.

Production runs a **Stripe sandbox** (Sid, 2026-12-11): test cards only (4242 4242 4242 4242, any future date and
CVC), nothing is charged. Its key and webhook signing secret are Railway variables on `web` only (the worker never
calls Stripe); the price and shipping rate IDs are in `.railway/railway.ts`. The sandbox key is also the Amp project secret
`STRIPE_SECRET_KEY`.

Locally, either:

- **Vercel's emulator** (the default), no account or network: `mise run dev` starts it with the app (`mise run
  dev:stripe` alone, or the `stripe` orb service), and mise.toml points the app at it. Every book page reads its
  prices, so book pages fail while it's down. The e2e specs and `verify` start their own. It has no shipping rates,
  address, phone or refunds.
- **The sandbox**: `STRIPE_API_URL=` (empty), `STRIPE_SECRET_KEY` (a test key), the IDs from `mise run stripe:setup`, and the signing secret
  from `stripe listen --print-secret`; then `stripe listen --events
  checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.expired --forward-to
  localhost:3000/api/stripe/webhook` while you test. Stripe sends the parent back to `BETTER_AUTH_URL`.

### Switching to a live Stripe account

Real charges start here, so do it only when Sid asks, and in this order:

1. **Before any code or config:** activate the account in Stripe (business details, bank account), decide on Stripe
   Tax (not on today: prices include no sales tax), and update the terms (`apps/web/src/policies/terms.md`, which say
   nothing is charged in the app) and `POLICY_VERSION`. Push that first.
2. **Create the objects in live mode** with a live secret key (Developers → API keys; a restricted `rk_live_` key
   needs write access to Checkout Sessions, Prices, Products, Shipping Rates, Refunds and Webhook Endpoints):
   ```sh
   STRIPE_SECRET_KEY=sk_live_... STRIPE_LIVE=enabled mise run stripe:setup -- \
     --webhook https://lifestory.devopsdirective.com/api/stripe/webhook --secret-file /tmp/whsec
   ```
   It prints the four IDs and writes the endpoint's signing secret to `/tmp/whsec`.
3. **Set the secrets on Railway** without deploying, then delete the file:
   `railway variables --service web --skip-deploys --set "STRIPE_SECRET_KEY=sk_live_..." --set "STRIPE_WEBHOOK_SECRET=$(cat /tmp/whsec)"`.
4. **In `.railway/railway.ts`**, replace the four sandbox IDs with the live ones, and in the same change set
   `STRIPE_LIVE: "enabled"` and `LULU_ENV: "production"` on `web` (the worker references both), with Lulu's production
   keys set like step 3 (README "Printing"). Stripe and Lulu go live together: with only one of them live, the web app
   and the worker refuse to start (`LiveTogether` in `packages/core/src/payments.ts`). `railway config plan`, then
   `railway config apply`.
5. **Check it**: `mise run deploy:check`, then one real purchase with a real card on the agent family (D38), refunded
   from the dashboard. Confirm the order is `paid` with the address, and that printing waits for approval.
6. **Afterwards**: register the print webhook in Lulu's production developer portal. Remove the Stripe sandbox's
   webhook endpoint if it's no longer wanted, and replace the Amp project secret `STRIPE_SECRET_KEY` only if agents should test against live.

To go back to the sandbox, reverse steps 3–4 with the sandbox key, the sandbox endpoint's secret and the IDs above.
