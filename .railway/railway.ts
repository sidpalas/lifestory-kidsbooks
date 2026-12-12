// Railway project "lifestory-kidsbooks", environment "production" (Railway Infrastructure as Code).
// Preview with `railway config plan`, apply with `railway config apply`. Code deploys itself: both services
// build every push to `main` once its GitHub checks pass. See README "Deploying". The images and their
// environment are host-agnostic; this file only wires them to Railway's Postgres and bucket.
import { bucket, defineRailway, github, postgres, preserve, project, ref, service } from "railway/iac";

export default defineRailway(() => {
  const db = postgres("postgres");
  // Created in the dashboard: project tokens can't create buckets.
  const data = bucket("lifestory-data", { region: "iad" });

  // Shared by the web app and the worker; names match .env.example.
  const appEnv = {
    DATABASE_URL: db.env.DATABASE_URL,
    S3_ENDPOINT: ref(data, "ENDPOINT"),
    S3_REGION: ref(data, "REGION"),
    S3_BUCKET: ref(data, "BUCKET"),
    S3_ACCESS_KEY_ID: ref(data, "ACCESS_KEY_ID"),
    S3_SECRET_ACCESS_KEY: ref(data, "SECRET_ACCESS_KEY"),
    // Railway buckets use virtual-hosted-style URLs.
    S3_FORCE_PATH_STYLE: "false",
    // OpenAI checks photos and draws character sheets and figures (D56). OPENAI_DATA_RETENTION states what the OpenAI
    // project keeps, and the policies, consent and landing page say the same (retentionCopy): "standard" (30 days for
    // abuse monitoring) until zero data retention is on for the project, then "zero" (Sid, 2026-11-24).
    IMAGE_PROVIDER: "openai",
    PHOTO_CHECK: "openai",
    OPENAI_DATA_RETENTION: "standard",
  };

  // Each push to main deploys both services, after CI passes (checkSuites).
  const source = github("sidpalas/lifestory-kidsbooks", { branch: "main", checkSuites: true });
  // Both services run it, since either may start first; migrate.ts holds a lock, so concurrent runs are safe.
  const preDeploy = "node packages/db/src/migrate.ts";

  const web = service("web", {
    source,
    build: { builder: "DOCKERFILE", dockerfilePath: "apps/web/Dockerfile" },
    preDeploy,
    healthcheck: "/api/health",
    env: {
      ...appEnv,
      // Railway injects PORT (8080) at runtime but doesn't expose it to references; declared so the worker's
      // PRINT_APP_URL can use ${{web.PORT}}. The custom domain targets 8080 too.
      PORT: "8080",
      BETTER_AUTH_URL: "https://${{RAILWAY_PUBLIC_DOMAIN}}",
      // Set once with `railway variables --service web --set BETTER_AUTH_SECRET=...`; never in this file.
      BETTER_AUTH_SECRET: preserve(),
      // Set once with `railway variables --service web --set OPENAI_API_KEY=...` before applying (README "Railway").
      OPENAI_API_KEY: preserve(),
      // Invitations and set-password links go out with Resend from the domain verified there (D39; README "Email").
      EMAIL_PROVIDER: "resend",
      EMAIL_FROM: "Lifestory <hello@mail.devopsdirective.com>",
      // Set once with `railway variables --service web --set RESEND_API_KEY=... --skip-deploys`; never in this file.
      RESEND_API_KEY: preserve(),
      // Approved, paid books go to Lulu's Print API (D63). Sandbox keys for now (Sid, 2026-12-10): sandbox jobs never
      // print and are never charged. Set once with `railway variables --service web --set LULU_CLIENT_KEY=...
      // --skip-deploys` (and LULU_CLIENT_SECRET, LULU_CONTACT_EMAIL); never in this file. The webhook registered with
      // Lulu is https://lifestory.devopsdirective.com/api/print/webhook.
      PRINT_PROVIDER: "lulu",
      LULU_ENV: "sandbox",
      LULU_CLIENT_KEY: preserve(),
      LULU_CLIENT_SECRET: preserve(),
      LULU_CONTACT_EMAIL: preserve(),
      // "Make my book" takes payment with Stripe Checkout (D64). A Stripe sandbox for now (Sid, 2026-12-11): test cards
      // only, nothing is charged; README "Payments (Stripe)" has the switch to a live account. Set once with
      // `railway variables --service web --set STRIPE_SECRET_KEY=... --skip-deploys` (and STRIPE_WEBHOOK_SECRET, the
      // signing secret of the endpoint https://lifestory.devopsdirective.com/api/stripe/webhook); never in this file.
      // The price and shipping rate IDs below are the sandbox's (`mise run stripe:setup`). STRIPE_LIVE and LULU_ENV
      // change together: both services refuse to start with only one of them live.
      PAYMENT_PROVIDER: "stripe",
      STRIPE_LIVE: "disabled",
      STRIPE_SECRET_KEY: preserve(),
      STRIPE_WEBHOOK_SECRET: preserve(),
      STRIPE_PRICE_PAPERBACK: "price_1UlKmBA97zXJp17tlk4eDSmi",
      STRIPE_PRICE_HARDCOVER: "price_1UlKmBA97zXJp17tvNJyKeLs",
      STRIPE_SHIPPING_RATE_STANDARD: "shr_1UlKmBA97zXJp17tl0HDYGrR",
      STRIPE_SHIPPING_RATE_FASTER: "shr_1UlKmBA97zXJp17tiThaIvNy",
    },
  });

  const worker = service("worker", {
    source,
    build: { builder: "DOCKERFILE", dockerfilePath: "apps/worker/Dockerfile" },
    preDeploy,
    env: {
      ...appEnv,
      BETTER_AUTH_SECRET: web.env.BETTER_AUTH_SECRET,
      // Book-ready links must use the public origin, never the private print URL.
      BETTER_AUTH_URL: web.env.BETTER_AUTH_URL,
      EMAIL_PROVIDER: web.env.EMAIL_PROVIDER,
      EMAIL_FROM: web.env.EMAIL_FROM,
      RESEND_API_KEY: web.env.RESEND_API_KEY,
      OPENAI_API_KEY: web.env.OPENAI_API_KEY,
      PRINT_PROVIDER: web.env.PRINT_PROVIDER,
      LULU_ENV: web.env.LULU_ENV,
      LULU_CLIENT_KEY: web.env.LULU_CLIENT_KEY,
      LULU_CLIENT_SECRET: web.env.LULU_CLIENT_SECRET,
      LULU_CONTACT_EMAIL: web.env.LULU_CONTACT_EMAIL,
      // The worker never calls Stripe (runtime.ts WorkerLayer); it reads these two only to refuse to start when
      // exactly one of Stripe and Lulu is live (payments.ts LiveTogether).
      PAYMENT_PROVIDER: web.env.PAYMENT_PROVIDER,
      STRIPE_LIVE: web.env.STRIPE_LIVE,
      // Headless Chromium on the worker opens the web app's print page for PDF proofs (D27), over the private network.
      PRINT_APP_URL: "http://${{web.RAILWAY_PRIVATE_DOMAIN}}:${{web.PORT}}",
    },
  });

  return project("lifestory-kidsbooks", { resources: [db, data, web, worker] });
});
