// Lulu's Print API (D63; api.lulu.com/docs, OpenAPI spec checked 2026-12-10). Sandbox unless LULU_ENV=production:
// sandbox jobs never reach a printer and are never charged. A production job is charged to the card on the Lulu
// account when it enters production, after LULU_PRODUCTION_DELAY_MINUTES, during which it can still be cancelled.
import { createHmac, timingSafeEqual } from "node:crypto";

import { Config, Effect, Layer, Redacted, Schema } from "effect";

import type { PrintStatus } from "../contracts.ts";
import { PrintFailed } from "../errors.ts";
import { PRINT_PRODUCTS, type PrintJobState, PrintProvider, type PrintProduct, type Shipment } from "../printing.ts";

const baseUrls = { sandbox: "https://api.sandbox.lulu.com", production: "https://api.lulu.com" } as const;

/** Lulu's print-job status names and what each means for us. */
const statusOf: Record<string, PrintStatus> = {
  CREATED: "submitted",
  UNPAID: "submitted",
  PAYMENT_IN_PROGRESS: "submitted",
  PRODUCTION_DELAYED: "submitted",
  PRODUCTION_READY: "submitted",
  IN_PRODUCTION: "in_production",
  SHIPPED: "shipped",
  DELIVERED: "delivered",
  REJECTED: "rejected",
  CANCELED: "canceled",
  ERROR: "failed",
};

/** The parts of a print job we read; Lulu sends many more. */
const LuluJob = Schema.Struct({
  id: Schema.Union([Schema.Number, Schema.String]),
  external_id: Schema.optional(Schema.NullOr(Schema.String)),
  status: Schema.Struct({
    name: Schema.String,
    message: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  line_items: Schema.optional(
    Schema.Array(Schema.Struct({ tracking_urls: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))) })),
  ),
  costs: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        currency: Schema.optional(Schema.NullOr(Schema.String)),
        total_cost_incl_tax: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
});
type LuluJob = typeof LuluJob.Type;

const jobState = (job: LuluJob): PrintJobState => ({
  jobId: String(job.id),
  externalId: job.external_id ?? null,
  // A status Lulu adds later reads as still with the printer, never as further along.
  status: statusOf[job.status.name] ?? "submitted",
  providerStatus: job.status.name,
  message: job.status.message ?? null,
  trackingUrls: (job.line_items ?? []).flatMap((item) => item.tracking_urls ?? []),
  cost:
    job.costs?.total_cost_incl_tax && job.costs.currency
      ? { currency: job.costs.currency, total: job.costs.total_cost_incl_tax }
      : null,
});

const luluAddress = (shipTo: Shipment) => ({
  name: shipTo.name,
  street1: shipTo.street1,
  ...(shipTo.street2 ? { street2: shipTo.street2 } : {}),
  city: shipTo.city,
  ...(shipTo.stateCode ? { state_code: shipTo.stateCode } : {}),
  postcode: shipTo.postcode,
  country_code: shipTo.countryCode,
  phone_number: shipTo.phone,
});

/**
 * Lulu signs a webhook with the API secret: `Lulu-HMAC-SHA256` is an HMAC-SHA256 of the raw body. Its docs don't say
 * whether the digest is hex or base64, so either is accepted.
 */
export const luluSignatureValid = (secret: string, body: string, signature: string | null) => {
  if (!signature) return false;
  const digest = createHmac("sha256", secret).update(body, "utf8").digest();
  const given = signature.trim();
  return [digest.toString("hex"), digest.toString("base64")].some(
    (expected) => expected.length === given.length && timingSafeEqual(Buffer.from(expected), Buffer.from(given)),
  );
};

const fail = (message: string, retryable = false) => new PrintFailed({ message: `Lulu: ${message}`, retryable });
const podPackageId = (product: PrintProduct) => PRINT_PRODUCTS[product.size].luluPodPackageId;
const amount = (value: unknown) => Number(value ?? 0);

const decode =
  <A, I>(schema: Schema.Codec<A, I, never, never>) =>
  (value: unknown) =>
    Schema.decodeUnknownEffect(schema)(value).pipe(
      Effect.mapError((error) => fail(`unexpected reply: ${error.message}`)),
    );

/** Below Absurd's 120 s task lease, so a hung call fails the step instead of a second worker taking the task. */
const requestTimeoutMs = 60_000;

export const LuluPrintProvider = Layer.effect(
  PrintProvider,
  Effect.gen(function* () {
    const env = yield* Config.Literals(["sandbox", "production"], "LULU_ENV").pipe(
      Config.withDefault("sandbox" as const),
    );
    const baseUrl = yield* Config.String("LULU_API_URL").pipe(Config.withDefault(baseUrls[env]));
    const clientKey = yield* Config.String("LULU_CLIENT_KEY");
    const clientSecret = yield* Config.Redacted("LULU_CLIENT_SECRET");
    const contactEmail = yield* Config.String("LULU_CONTACT_EMAIL");
    const productionDelay = yield* Config.Int("LULU_PRODUCTION_DELAY_MINUTES").pipe(Config.withDefault(120));

    let token: { readonly value: string; readonly expiresAt: number } | null = null;
    /** An HTTP error from Lulu, kept apart from a network failure so only a 4xx counts as final. */
    class LuluRefused extends Error {
      readonly status: number;
      constructor(message: string, status: number) {
        super(message);
        this.status = status;
      }
    }
    const failFrom = (cause: unknown) =>
      cause instanceof LuluRefused
        ? fail(cause.message, cause.status === 429 || cause.status >= 500)
        : fail(cause instanceof Error ? cause.message : String(cause), true);

    const accessToken = Effect.tryPromise({
      try: async () => {
        if (token && token.expiresAt > Date.now()) return token.value;
        const response = await fetch(`${baseUrl}/auth/realms/glasstree/protocol/openid-connect/token`, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            authorization: `Basic ${Buffer.from(`${clientKey}:${Redacted.value(clientSecret)}`).toString("base64")}`,
          },
          body: "grant_type=client_credentials",
          signal: AbortSignal.timeout(requestTimeoutMs),
        });
        if (!response.ok) throw new LuluRefused(`sign-in answered ${response.status}`, response.status);
        const body = (await response.json()) as { access_token: string; expires_in: number };
        token = { value: body.access_token, expiresAt: Date.now() + (body.expires_in - 60) * 1000 };
        return token.value;
      },
      catch: failFrom,
    });

    const request = (method: "GET" | "POST", path: string, body?: unknown) =>
      Effect.flatMap(accessToken, (bearer) =>
        Effect.tryPromise({
          try: async () => {
            const response = await fetch(`${baseUrl}${path}`, {
              method,
              headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
              ...(body === undefined ? {} : { body: JSON.stringify(body) }),
              signal: AbortSignal.timeout(requestTimeoutMs),
            });
            const text = await response.text();
            // Lulu's 400s explain themselves in the body (a field and what's wrong with it).
            if (!response.ok)
              throw new LuluRefused(
                `${method} ${path} answered ${response.status}: ${text.slice(0, 500)}`,
                response.status,
              );
            return text ? (JSON.parse(text) as unknown) : null;
          },
          catch: failFrom,
        }),
      );

    return {
      name: "lulu",
      productCode: podPackageId,
      coverSize: (product) =>
        request("POST", "/cover-dimensions/", {
          pod_package_id: podPackageId(product),
          interior_page_count: product.interiorPages,
          unit: "pt",
        }).pipe(
          Effect.flatMap(decode(Schema.Struct({ width: Schema.Unknown, height: Schema.Unknown }))),
          Effect.map((size) => ({ widthPt: amount(size.width), heightPt: amount(size.height) })),
        ),
      quote: ({ product, shipTo, shippingLevel }) =>
        request("POST", "/print-job-cost-calculations/", {
          line_items: [{ page_count: product.interiorPages, pod_package_id: podPackageId(product), quantity: 1 }],
          shipping_address: luluAddress(shipTo),
          shipping_option: shippingLevel,
        }).pipe(
          Effect.map((reply) => {
            const costs = reply as {
              currency?: string;
              line_item_costs?: ReadonlyArray<{ total_cost_excl_tax?: string }>;
              shipping_cost?: { total_cost_excl_tax?: string };
              fulfillment_cost?: { total_cost_excl_tax?: string };
              total_tax?: string;
              total_cost_incl_tax?: string;
            };
            return {
              currency: costs.currency ?? "USD",
              print: (costs.line_item_costs ?? []).reduce((sum, item) => sum + amount(item.total_cost_excl_tax), 0),
              shipping: amount(costs.shipping_cost?.total_cost_excl_tax),
              fulfilment: amount(costs.fulfillment_cost?.total_cost_excl_tax),
              tax: amount(costs.total_tax),
              total: amount(costs.total_cost_incl_tax),
            };
          }),
        ),
      submit: (job) =>
        Effect.gen(function* () {
          // Lulu has no idempotency key, so a retry first looks for the job by our external ID. A crash between
          // creating the job and recording it would otherwise print the book twice. Only `search` filters (Lulu
          // ignores an `external_id` query), and it finds a new job about a second after it's made (sandbox,
          // 2026-12-10): a search right after a create misses it. A task's retry comes 20 s or more later (jobs.ts).
          const found = yield* request("GET", `/print-jobs/?search=${encodeURIComponent(job.externalId)}`).pipe(
            Effect.flatMap(decode(Schema.Struct({ results: Schema.Array(LuluJob) }))),
          );
          const existing = found.results.find((candidate) => candidate.external_id === job.externalId);
          if (existing) return jobState(existing);
          const created = yield* request("POST", "/print-jobs/", {
            external_id: job.externalId,
            contact_email: contactEmail,
            shipping_level: job.shippingLevel,
            production_delay: productionDelay,
            shipping_address: luluAddress(job.shipTo),
            line_items: [
              {
                external_id: job.externalId,
                title: job.title.slice(0, 255),
                quantity: 1,
                printable_normalization: {
                  pod_package_id: podPackageId(job.product),
                  interior: { source_url: job.interior.url, source_md5_sum: job.interior.md5 },
                  cover: { source_url: job.cover.url, source_md5_sum: job.cover.md5 },
                },
              },
            ],
          }).pipe(Effect.flatMap(decode(LuluJob)));
          return jobState(created);
        }),
      readWebhook: (body, headers) =>
        Effect.gen(function* () {
          if (!luluSignatureValid(Redacted.value(clientSecret), body, headers.get("lulu-hmac-sha256"))) return null;
          const parsed = yield* Effect.try({
            try: () => JSON.parse(body) as { topic?: string; data?: unknown },
            catch: () => fail("a webhook that isn't JSON"),
          });
          if (parsed.topic !== "PRINT_JOB_STATUS_CHANGED") return null;
          return jobState(yield* decode(LuluJob)(parsed.data));
        }),
    };
  }),
);
