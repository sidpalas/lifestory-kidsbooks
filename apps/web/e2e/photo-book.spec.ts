import type { CheckoutSession, ServerServices } from "@lifestory/core";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { Effect } from "effect";

import { someoneNew } from "./drawn.ts";
import { expectContained, SCREEN_WIDTHS } from "./layout.ts";
import { emulatorEnv, emulatorPort } from "./stripe-emulator.ts";

// A photo book end to end on the fakes (D56, D57, D58): consent, a photo per role with one refused by the check, each
// person drawn when the parent asks, two notes that use the child's last drawings (then their photo can't change), the order (photos gone), three page changes kept or used, a proof, review and the
// operator's approval; a second book opted in to photo review, whose photos the operator sees and approval deletes;
// and the sweep of a draft left for a day.
const unique = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

/** A small real PNG: the browser decodes and re-encodes it before upload, and the fake check passes any face. */
const PHOTO = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAGAAAABgEAIAAAA9ajwsAAAAIGNIUk0AAHomAACAhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTwAAAAGYktHRP///////wlY99wAAAAHdElNRQfqCxgTAQCeDfBNAAAAJXRFWHRkYXRlOmNyZWF0ZQAyMDI2LTExLTI0VDE5OjAxOjAwKzAwOjAwOb3bjAAAACV0RVh0ZGF0ZTptb2RpZnkAMjAyNi0xMS0yNFQxOTowMTowMCswMDowMEjgYzAAAAAodEVYdGRhdGU6dGltZXN0YW1wADIwMjYtMTEtMjRUMTk6MDE6MDArMDA6MDAf9ULvAAAF9UlEQVR42u3c3U+TZxzG8adYIcS1K/QFwY5KjSKMzKxrFCc2bAcLJm4h2aYoJsvc0m3ZVJwvizA1ZooZuInOREfMnMZpR5YMjcl6NEnFDZau2RzaoYEKqyh9QSyaBSiwg3sHzB1U+mt7e5fr8wfIdZNvbPvQ55G1t586tWuXBBCVFN4DQGwICEgQEJAgICBBQECCgIAEAQEJAgISBAQkCAhIEBCQICAgQUBAgoCABAEBCQICEgQEJAgISBAQkMh5D+Bp/MH4iglbsGPQN2Tt8fTdDNR1X/dW9H/Wu+D2/eCbAc/dOaHWYf+IMlyRpk0NyW0aY8YtZUnu9WyF+oRxvt6WtcWQl2PQbFcXqXSKxpRZKT/IKnifKdFk0+1L9f72gedCytZ818+d3zr2OD93+2P1L1t2mz8s0JZcNy3NX61dnPmrMsT7rIkwLQK6kxroGVzeFLZfadvm2eS96huM90/Ma9AX6lSr5GWLiutnj2oMqku8fwfxkrQBjbaEj40duFDU8oZroWOf85B7gNcSy8fmTQXqlX+UnjS5Z5bK352xlffvJpaS8D0Qe5GqPd94r1knnZMOSdzSYRx7nYfcQUeKU+bOqk63msqV2iWZrmR5gUuqT2Ge816Fb06trfH15iPShDTBe89/jEsT0kStrXFV8xHPOa/CN4f3oNhIkoA8570Kn/7wxdM19v28t0R2uOV0jX0/y533FirhA2IvWIcvnq6x1/LeMjUsd3/7gCmk5L0legIHNPpj+OhYfe33jZXNx3hviR7bP3oxfHTsAO8t0RA4oAumlrdcRdKwNCKFeW8hGJZGpfCFZ1vWu57mPSUaQgbEruvE9jIgX449zoNuPzsX7y1TI2RATaP239u28V4Rh3ON2H9rE+wqkWAB+X8ZMIee9FR5r8X/anLieTZ73b577Iy8tzwqwQJqnee61HmG94q4n7FVnDMKExD7yzm7qst7S3w59job3EF2Xt5bIhMmoGDHYP+QlfcKnPdhwgTU093XE/iU94oEntcjxnmFCai721vZ38B7RQLP2yXGeYUJqHfh7QfB9bxX4LwPEyagwM27+tBl3itw3ocJE9Cwb0QZnkbfOB72jqSHX+O9IjJhAkrTpYbkAnysnW7nFSYgzdyMv5TLeK9I4HmNGbeUJbxXRCZMQLlXs9PVx3mvSOB5O7MV6hO8V0QmTEDGefozWZt5r0jgeRfobVlbeK+ITJiADPNz5ml28F6RwPPm5Rg023mviEyYgNSFKo3iS94rEnjeIpVO0ch7RWTCBJTyRIpdVmHZaa4qUPPeEl/sDldRbpQWJiCm5Ibp+fw1vFfE+YydpqX5q3mveFSCBcRuycv7Ql+ky+S9JfbYDdHaJSLdVy9YQMyqGWXPFNfxXhGHc8nLFhXX814xNUIGNHtYk6tyWHaaqwo0vLfEhqXGvKlALeJjGIQMiFl5pfRr0zUpVZop9B3+MkkmyVZ2lJ40uXlPiYbAAbEnXVS/aj1b/h7vLdGrXm1tKn9f3Kd2CBwQo12c6VTe2/jiutqyat5bpmbjC+v2le0Q6y3z/wkfEJP3sj6k84qSEUsn7xX9kO4W7y1USRIQwzKqXmP9rnzDY/feKE1KleTVFdam8g+SIx0mqQJi2Ita3Yqtsyr7HodPapbd5s0F2rqXtqZX9iXTo6WYpH3E3WR30gK9g5amMfuVtu2eDd4OX9yfWfbvMxJnli0qrp89It6H80c3LQKazN82YAopWxe4fuo86/jE2RC72xTZsxBLukzL89ey/wV5nzURpl1Ak43fH18xYQteG/QPvdNzo68rsL+7y7u2/2Bv4e2/g28Heu4+FbrMvovNvmCqmZvhVS7L/TN7lvoro1H/TVaVwZhj0HykLlJl4TnRAFFIwjfRkEgICEgQEJAgICBBQECCgIAEAQEJAgISBAQkCAhIEBCQICAgQUBAgoCABAEBCQICEgQEJAgISBAQkCAgIEFAQIKAgAQBAQkCAhIEBCQICEgQEJAgICBBQECCgIAEAQEJAgISBAQkCAhI/gHGMg1SeSvk6gAAAABJRU5ErkJggg==",
  "base64",
);
const photo = (name: string) => ({ name, mimeType: "image/png", buffer: PHOTO });

/** Drops files on an element the way a desktop browser does: dragenter, dragover, then drop with their DataTransfer. */
const dropFiles = async (page: Page, testId: string, names: ReadonlyArray<string>) => {
  const transfer = await page.evaluateHandle(
    ({ files, base64 }) => {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const data = new DataTransfer();
      for (const name of files) data.items.add(new File([bytes], name, { type: "image/png" }));
      return data;
    },
    { files: names, base64: PHOTO.toString("base64") },
  );
  const target = page.getByTestId(testId);
  for (const type of ["dragenter", "dragover", "drop"]) await target.dispatchEvent(type, { dataTransfer: transfer });
};

const evidence = async (page: Page, name: string) => {
  if (process.env.E2E_SCREENSHOTS)
    await page.screenshot({ path: `${process.env.E2E_SCREENSHOTS}/${name}.png`, fullPage: true });
};

/** Runs an Effect against the app's services; @lifestory/core is imported here (AGENTS.md, "Orb size"). */
const withCore = async <A>(
  f: (core: typeof import("@lifestory/core")) => Effect.Effect<A, unknown, ServerServices>,
) => {
  const core = await import("@lifestory/core");
  const runtime = core.makeServerRuntime();
  try {
    return await runtime.runPromise(f(core));
  } finally {
    await runtime.dispose();
  }
};
const sql = <R>(text: string, params: ReadonlyArray<unknown> = []) =>
  withCore(({ Database }) =>
    Database.use(({ pool }) => Effect.promise(() => pool.query(text, [...params]))).pipe(
      Effect.map((result) => result.rows as Array<R>),
    ),
  );
const photosOf = async (bookId: string) => {
  const [book] = await sql<{ family_id: string }>("select family_id from book where id = $1", [bookId]);
  return withCore(({ ObjectStorage }) =>
    ObjectStorage.use((storage) => storage.list(`families/${book!.family_id}/books/${bookId}/photos/`)),
  ).then((objects) => objects.length);
};

/** From the story page: who plays each role, then the draft book. Returns the book's ID. */
const startBook = async (page: Page, child: string, grownup: string) => {
  await page.goto("/stories/the-kite-day");
  for (const [slotId, name, age] of [
    ["hero", child, "Young child"],
    ["grownup", grownup, "Adult"],
  ] as const) {
    const role = page.getByTestId(`role-${slotId}`);
    await someoneNew(role);
    await role.getByLabel("Name").fill(name);
    await role.getByLabel("Age").selectOption({ label: age });
  }
  await page.getByRole("button", { name: /^(Create your characters|Make another copy)$/ }).click();
  await page.waitForURL(/\/books\/book_/);
  return new URL(page.url()).pathname.split("/").pop()!;
};

const drawEveryone = async (page: Page) => {
  await page.getByRole("button", { name: "Preview my family" }).click({ timeout: 30_000 });
  await expect(page.getByTestId("sheet-hero")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("sheet-grownup")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("button", { name: "Continue to checkout" })).toBeVisible({ timeout: 60_000 });
};

/** Consent, then a passing photo per role; draws everyone and waits for the sheets and "Continue to checkout". */
const addPhotos = async (page: Page, child: string, grownup: string, shareWithReview: boolean) => {
  await page.getByLabel("I'm 18 or older.").check();
  await page.getByLabel(/^I have the right to use each photo/).check();
  await page.getByLabel(/^I understand how photos are used/).check();
  if (shareWithReview) await page.getByLabel(/^Optional: Lifestory's team may see the photos/).check();
  await page.getByRole("button", { name: "Agree and add photos" }).click();
  await page.getByLabel(`Photo of ${child}`).setInputFiles(photo("child.png"));
  await page.getByLabel(`Photo of ${grownup}`).setInputFiles(photo("grownup.png"));
  await drawEveryone(page);
};

/** "Continue to checkout", then pays on the Stripe emulator's Checkout page (D64); coming back to the book settles the order. */
const makeAndWait = async (page: Page) => {
  const width = page.viewportSize()!.width;
  await expect(page.getByText("Paperback: $39.00", { exact: true })).toBeVisible();
  await expect(page.getByRole("radio", { name: /Hardcover/ })).toHaveCount(0);
  await expect(page.getByText("Standard US shipping is included.")).toBeVisible();
  await page.getByRole("button", { name: "Continue to checkout" }).click();
  await expect(page.getByRole("button", { name: /^Pay \$39/ })).toBeVisible();
  await evidence(page, `stripe-${width}`);
  await page.getByRole("button", { name: /^Pay \$39/ }).click();
  await page.waitForURL(/\/books\/book_[^?]*$/, { timeout: 30_000 });
  await expect(page.getByTestId("book-step").first()).toContainText("Read your book", { timeout: 90_000 });
};

const signedIn = async (browser: Browser, email: string, path: string) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`/__dev/log-me-in/${email}?returnTo=${encodeURIComponent(path)}`);
  return { context, page };
};

const checkWidths = async (p: Page, testId: string, name: string) => {
  const card = p.getByTestId(testId);
  for (const width of SCREEN_WIDTHS) {
    await p.setViewportSize({ width, height: 1050 });
    await expectContained(card);
    await card.evaluate((el) => el.scrollIntoView({ block: "center" }));
    if (process.env.E2E_SCREENSHOTS)
      await card.screenshot({ path: `${process.env.E2E_SCREENSHOTS}/${name}-${width}.png` });
  }
  await p.setViewportSize({ width: 1280, height: 800 });
};

test("book coupons reserve the last use once and settle discounted and free checkouts", async ({ browser }) => {
  test.setTimeout(200_000);
  const id = unique().toUpperCase();
  const cost = `FAMILY-${id}`,
    gift = `GIFT-${id}`,
    disabled = `OLD-${id}`;
  const admin = await signedIn(browser, "operator@lifestory.dev", "/admin");
  const email = `coupon-${id.toLowerCase()}@lifestory.dev`;
  const { page, context } = await signedIn(browser, email, "/");
  try {
    const panel = admin.page.getByTestId("coupons");
    for (const code of [disabled, cost, gift]) {
      await panel.getByLabel("Coupon code").fill(code);
      if (code === cost) await panel.getByLabel("Book price").fill("18.75");
      else await panel.getByLabel("Free book").check();
      await panel.getByRole("button", { name: "Create coupon" }).click();
      await expect(panel.getByText(code, { exact: true })).toBeVisible();
    }
    await panel.getByRole("button", { name: `Disable ${disabled}` }).click();
    await expect(panel.getByRole("listitem").filter({ hasText: disabled })).toContainText("Disabled");
    await checkWidths(admin.page, "coupons", "admin");
    const first = await startBook(page, "Jules", "Pat");
    await addPhotos(page, "Jules", "Pat", false);
    const summary = page.getByTestId("order-summary");
    const apply = async (code: string) => {
      await summary.getByLabel("Coupon code").fill(code);
      await summary.getByRole("button", { name: "Apply" }).click();
    };
    const proceed = summary.getByRole("button", { name: "Continue to checkout" });
    await checkWidths(page, "order-summary", "regular");
    for (const code of ["NOT-A-CODE", disabled]) {
      await apply(code);
      await expect(summary.getByRole("alert")).toContainText("invalid");
      await expect(proceed).toBeDisabled();
    }
    await checkWidths(page, "order-summary", "invalid");
    await apply(cost.toLowerCase());
    await expect(summary).toContainText("−$20.25");
    await expect(summary).toContainText("$18.75");
    await checkWidths(page, "order-summary", "discount");
    const [user] = await sql<{ id: string }>('select id from "user" where email=$1', [email]);
    const parent = { id: user!.id, role: "user", name: "Parent", email, activeFamilyId: null };
    await withCore(({ listCoupons, disableCoupon, createCoupon }) =>
      Effect.gen(function* () {
        expect(yield* Effect.flip(listCoupons(parent))).toMatchObject({ _tag: "Forbidden" });
        expect(yield* Effect.flip(disableCoupon(parent, gift))).toMatchObject({ _tag: "Forbidden" });
        expect(yield* Effect.flip(createCoupon(parent, { code: "NEW-CODE", priceCents: 0, maxUses: 1 }))).toMatchObject(
          { _tag: "Forbidden" },
        );
      }),
    );
    const request = {
      bookId: first,
      format: "paperback",
      shippingSpeed: "standard",
      code: cost,
      expectedTotal: 0,
    } as const;
    expect(await withCore(({ orderBook }) => orderBook(user!.id, request).pipe(Effect.flip))).toMatchObject({
      _tag: "InvalidInput",
    });
    await proceed.click();
    const pay = page.getByRole("button", { name: "Pay $18.75" });
    await expect(pay).toBeVisible();
    const session = page.url();
    await page.goto(`/books/${first}`);
    await expect(summary).toContainText(`Coupon ${cost}`);
    await expect(summary).toContainText("$18.75");
    await proceed.click();
    await expect(page).toHaveURL(session);
    await pay.click();
    await expect(page.getByTestId("book-step").first()).toContainText("Read your book", { timeout: 90000 });
    const second = await startBook(page, "Alex", "Sky");
    expect(await withCore(({ requestSample }) => requestSample(user!.id, second).pipe(Effect.flip))).toMatchObject({
      _tag: "InvalidInput",
    });
    await addPhotos(page, "Alex", "Sky", false);
    await checkWidths(page, "sample-page", "sample-offer");
    await page.getByRole("button", { name: "Draw my free sample page" }).click();
    const sample = page.getByTestId("sample-page");
    await expect(sample.getByTestId("book-page")).toContainText("The wind tugged", { timeout: 60_000 });
    await page.reload();
    await expect(sample.locator('img[src*="/pages/p02/sample/"]')).toBeVisible();
    await checkWidths(page, "sample-page", "sample-ready");
    await withCore(({ requestSample }) => requestSample(user!.id, second));
    const [scene] = await sql<{ key: string }>("select sample->'figure'->>'key' as key from book where id=$1", [
      second,
    ]);
    expect(scene!.key).toContain(`/books/${second}/pages/p02/sample/`);
    expect((await page.request.get(`/api/files/${scene!.key}`)).status()).toBe(200);
    const [outsider] = await sql<{ id: string }>(`select id from "user" where email='parent@lifestory.dev'`);
    expect(await withCore(({ canReadFamilyFile }) => canReadFamilyFile(outsider!.id, scene!.key))).toBe(false);
    expect(await withCore(({ requestSample }) => requestSample(outsider!.id, second).pipe(Effect.flip))).toMatchObject({
      _tag: "NotFound",
    });
    await apply(cost);
    await expect(summary.getByRole("alert")).toContainText("invalid");
    await apply(gift);
    await expect(summary).toContainText("No payment needed");
    await summary.getByRole("button", { name: "Remove" }).click();
    await expect(summary.getByText("$39.00", { exact: true })).toBeVisible();
    await apply(gift);
    await expect(summary.getByText("$0.00", { exact: true })).toBeVisible();
    await checkWidths(page, "order-summary", "gift");
    await proceed.click();
    const freeCheckout = page.getByRole("button", { name: "Pay $0.00" });
    await expect(freeCheckout).toBeVisible();
    expect(await sql("select status from book where id=$1", [second])).toEqual([{ status: "draft" }]);
    expect(await sql("select page_id from book_page where book_id=$1", [second])).toEqual([]);
    expect(await sql("select id from proof where book_id=$1", [second])).toEqual([]);
    await freeCheckout.click();
    await expect(page.getByTestId("book-step").first()).toContainText("Read your book", { timeout: 90000 });
    expect(await sql("select object_key from book_page_art where book_id=$1 and page_id='p02'", [second])).toEqual([
      { object_key: scene!.key },
    ]);
    expect(
      await sql("select id from generation where object_key like $1", [`%/books/${second}/pages/p02/v1/%`]),
    ).toEqual([]);
    expect(
      await sql(
        "select status,price_cents,coupon_code,shipping_speed,checkout_attempt from book_order where book_id in ($1,$2) order by price_cents",
        [first, second],
      ),
    ).toEqual([
      { status: "paid", price_cents: 0, coupon_code: gift, shipping_speed: "standard", checkout_attempt: 1 },
      { status: "paid", price_cents: 1875, coupon_code: cost, shipping_speed: "standard", checkout_attempt: 1 },
    ]);
    await page.getByRole("button", { name: "Approve and send for review" }).click({ timeout: 60000 });
    await expect(page.getByTestId("book-step")).toContainText("With our team");
    expect(await sql("select id from print_order where book_id=$1", [second])).toEqual([]);
    await admin.page.goto(`/review/${second}`);
    await expect(admin.page.getByRole("button", { name: "Refuse the book" })).toBeVisible();
    await admin.page.getByRole("button", { name: "Approve for print" }).click();
    await expect(admin.page.getByTestId("review-status")).toContainText("approved");
    await expect
      .poll(() => sql("select status from print_order where book_id=$1", [second]), { timeout: 30000 })
      .toEqual([{ status: "held" }]);
  } finally {
    await context.close();
    await admin.context.close();
  }
});

test("only one checkout holds a coupon; expiry releases it and settlement verifies the zero total", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(150_000);
  const code = `LAST-${unique().toUpperCase()}`;
  const books: { bookId: string; userId: string }[] = [];
  for (const child of ["Max", "Sky"]) {
    const email = `${code.toLowerCase()}-${child.toLowerCase()}@lifestory.dev`;
    const { page, context } = await signedIn(browser, email, "/");
    try {
      const bookId = await startBook(page, child, "Lou");
      await addPhotos(page, child, "Lou", false);
      const [user] = await sql<{ id: string }>('select id from "user" where email=$1', [email]);
      books.push({ bookId, userId: user!.id });
    } finally {
      await context.close();
    }
  }
  await sql("insert into coupon(code,price_cents,max_uses) values ($1,0,1)", [code]);
  const env = emulatorEnv(emulatorPort(Number(new URL(baseURL!).port)));
  await withCore(({ Payments, makeStripeCheckout, orderBook, settleCheckout }) =>
    Effect.gen(function* () {
      const checkout = makeStripeCheckout({
        secretKey: env.STRIPE_SECRET_KEY,
        webhookSecret: env.STRIPE_WEBHOOK_SECRET,
        apiUrl: env.STRIPE_API_URL,
        priceIds: { paperback: env.STRIPE_PRICE_PAPERBACK, hardcover: env.STRIPE_PRICE_HARDCOVER },
      });
      const open = ({ bookId, userId }: (typeof books)[number]) =>
        orderBook(userId, { bookId, format: "paperback", shippingSpeed: "standard", code, expectedTotal: 0 }).pipe(
          Effect.provideService(Payments, { checkout }),
        );
      const results = yield* Effect.all(
        books.map((id) => Effect.option(open(id))),
        { concurrency: 2 },
      );
      const winners = results.filter((r) => r._tag === "Some");
      expect(winners).toHaveLength(1);
      const previous = new URL(winners[0]!.value.checkoutUrl!).pathname.split("/").pop()!;
      yield* checkout.expire(previous);
      const expire = settleCheckout(previous).pipe(Effect.provideService(Payments, { checkout }));
      yield* expire;
      const other = books[results.findIndex((r) => r._tag === "None")]!;
      const retry = yield* open(other);
      yield* expire;
      const id = new URL(retry.checkoutUrl!).pathname.split("/").pop()!;
      const session = yield* checkout.retrieve(id);
      // Stripe's completed free session differs from the emulator: no_payment_required rather than paid.
      const settle = (changes: Partial<CheckoutSession>) =>
        settleCheckout(id).pipe(
          Effect.provideService(Payments, {
            checkout: {
              ...checkout,
              retrieve: () =>
                Effect.succeed({ ...session, status: "complete" as const, noPaymentRequired: true, ...changes }),
            },
          }),
        );
      for (const invalid of [
        { amountCents: 1 },
        { amountCents: null },
        { currency: "EUR" },
        { id: previous },
        { noPaymentRequired: false },
        { shippingCents: 1 },
      ])
        expect(yield* settle(invalid)).toEqual({ paid: false });
      expect(yield* settle({})).toEqual({ paid: true });
      expect(yield* settle({})).toEqual({ paid: true });
    }),
  );
  expect(await sql("select used from coupon where code=$1", [code])).toEqual([{ used: 1 }]);
});

test("Home and Our books resume each draft separately from orders, only for editors", async ({ browser }) => {
  test.setTimeout(120_000);
  const id = unique();
  const { context, page } = await signedIn(browser, `resume-${id}@lifestory.dev`, "/");
  try {
    const first = await startBook(page, "Nora", "Sam");
    const drafts = page.getByRole("region", { name: "Drafts" });
    const cards = drafts.getByRole("listitem");
    await page.getByRole("link", { name: /Home/ }).click();
    await expect(cards).toHaveCount(1);
    await expect(page.getByTestId("next-step")).toHaveCount(0);
    await expect(cards).toContainText("Add a photo of Sam");
    await expect(cards.locator("time")).toBeVisible();
    await evidence(page, "draft-home");
    await cards.getByRole("link").click();
    await expect(page).toHaveURL(`/books/${first}`);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("link", { name: /Home/ }).click();
    await page.getByRole("link", { name: /^(Our books|Books)$/ }).click();
    await expect(cards).toHaveCount(1);
    await expect(page.getByText(/No books yet/)).toHaveCount(0);
    await evidence(page, "draft-books");
    await cards.getByRole("link").click();
    await expect(page).toHaveURL(`/books/${first}`);
    await expect(page.getByLabel("I'm 18 or older.")).toBeVisible();

    // The seed has one story. Stand in for a second draft and an ordered copy, with distinct casts.
    const second = `book_second_${id}`;
    const ordered = `book_ordered_${id}`;
    await sql(
      `insert into book (id, family_id, story_version_id, title, status)
      select $2, family_id, story_version_id, 'A Windy Afternoon', 'draft' from book where id = $1
      union all select $3, family_id, story_version_id, title, 'ordered'::book_status from book where id = $1`,
      [first, second, ordered],
    );
    await sql(
      `insert into book_cast (book_id, slot_id, name, pronouns, age)
      select b.id, c.slot_id, case when c.slot_id = 'hero' then 'Ivy' else 'Alex' end, c.pronouns, c.age
      from book_cast c cross join book b where c.book_id = $1 and b.id in ($2, $3)`,
      [first, second, ordered],
    );
    await sql(`insert into book_likeness (book_id, slot_id, check_status) values ($1, 'grownup', 'passed')`, [second]);
    for (const path of ["/", "/books"]) {
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 844 });
        await page.goto(path);
        await expect(cards).toHaveCount(2);
        await expect(cards.first()).toContainText("Add a photo of Ivy");
        await expect(cards.last()).toContainText("Sam, Nora");
        await expect(drafts.locator("img")).toHaveCount(0);
        await expect(page.locator(`a[href="/books/${ordered}"]`).first()).toBeVisible();
        await evidence(page, `mixed-${path === "/" ? "home" : "books"}-${width}`);
        const target = width === 390 ? first : second;
        await drafts.locator(`a[href="/books/${target}"]`).click();
        await expect(page).toHaveURL(`/books/${target}`);
      }
    }
    await page.goto("/books");
    for (const width of SCREEN_WIDTHS) {
      await page.setViewportSize({ width, height: 844 });
      await expectContained(cards.first());
      await expectContained(cards.last());
      await evidence(page, `drafts-${width}`);
    }
    expect(
      await sql(
        `select id from book where family_id = (select family_id from book where id = $1) and status = 'draft' order by created_at`,
        [first],
      ),
    ).toEqual([{ id: first }, { id: second }]);
    await sql("update book set created_at = now() - interval '25 hours' where id = $1", [first]);
    await page.reload();
    await expect(cards).toHaveCount(1);
    await expect(cards).toContainText("Ivy");
    await sql("update member set role = 'viewer' where organization_id = (select family_id from book where id = $1)", [
      first,
    ]);
    for (const path of ["/", "/books"]) {
      const response = await page.goto(path);
      await expect(page.locator(`a[href="/books/${ordered}"]`).first()).toBeVisible();
      await expect(drafts).toHaveCount(0);
      expect(await response!.text()).not.toContain(second);
    }
  } finally {
    await context.close();
  }
});

test("a parent puts the family into a book from photos, changes pages, and the operator reviews it", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const id = unique();
  const [child, grownup] = [`Maya ${id}`, `Sam ${id}`];
  const parent = await signedIn(browser, `photos-${id}@lifestory.dev`, "/");
  const operator = await signedIn(browser, "operator@lifestory.dev", "/admin");
  try {
    const { page } = parent;
    const bookId = await startBook(page, child, grownup);
    // A draft isn't an order (D57).
    expect((await sql("select status from book where id = $1", [bookId]))[0]).toEqual({ status: "draft" });

    // The check refuses a photo with two people near the camera, and says why.
    await page.getByLabel("I'm 18 or older.").check();
    await page.getByLabel(/^I have the right to use each photo/).check();
    await page.getByLabel(/^I understand how photos are used/).check();
    await page.getByRole("button", { name: "Agree and add photos" }).click();
    // A draft started under older terms needs fresh consent before the family can upload.
    await expect(page.getByTestId("photo-hero")).toBeVisible();
    await sql("update consent set policy_version = 'previous' where book_id = $1", [bookId]);
    await page.reload();
    await expect(page.getByTestId("photo-hero")).toHaveCount(0);
    await page.getByLabel("I'm 18 or older.").check();
    await page.getByLabel(/^I have the right to use each photo/).check();
    await page.getByLabel(/^I understand how photos are used/).check();
    await page.getByRole("button", { name: "Agree and add photos" }).click();
    await page.getByLabel(`Photo of ${grownup}`).setInputFiles(photo("sam-two-faces.png"));
    await expect(page.getByTestId("photo-status-grownup")).toHaveText("We can't use this photo.", { timeout: 30_000 });
    await expect(page.getByTestId("photo-grownup")).toContainText("more than one person close to the camera");
    expect(await photosOf(bookId)).toBe(0);
    await evidence(page, "photo-refused");

    // A photo can be dropped on its person's card; dropping several uploads none, since each slot takes one photo.
    await dropFiles(page, "photo-hero", ["child.png", "child-2.png"]);
    await expect(page.getByTestId("photo-hero").getByRole("alert")).toHaveText(
      `That's 2 files. Drop one photo here: each slot takes one photo of ${child}.`,
    );
    await expect(page.getByTestId("photo-status-hero")).toHaveText("No photo yet.");
    await dropFiles(page, "photo-hero", ["child.png"]);
    await expect(page.getByTestId("photo-status-hero")).toHaveText(/^(Checking the photo…|This photo works\.)$/, {
      timeout: 30_000,
    });
    await expect(page.getByTestId("photo-hero").getByRole("alert")).toHaveCount(0);
    // Phones also get a button that opens the rear camera; its photo takes the same path.
    const camera = page.getByLabel(`Take ${grownup}'s photo with the camera`);
    await expect(camera).toHaveAttribute("capture", "environment");
    await camera.setInputFiles(photo("grownup.png"));
    // Nothing is drawn until the parent asks.
    await expect(page.getByTestId("photo-status-grownup")).toHaveText("This photo works.", { timeout: 30_000 });
    expect(await sql("select likeness_status from book where id = $1", [bookId])).toEqual([
      { likeness_status: "waiting" },
    ]);
    await expect(page.getByRole("button", { name: "Preview my family" })).toBeEnabled();
    await page
      .getByTestId("photo-hero")
      .getByText(/Improve likeness/)
      .click();
    await page
      .getByTestId("photo-grownup")
      .getByText(/Improve likeness/)
      .click();

    // The look the photo showed (the fake reads short, wavy, brown hair), which the parent corrects before drawing;
    // the correction and the photo's reading both show, and the sheet is drawn from the correction (D56).
    const look = page.getByTestId("look-hero");
    const length = look.getByLabel(`${child}'s hair length`);
    await expect(length).toHaveValue("short");
    await expect(look).toContainText("From the photo");
    await length.selectOption({ label: "Long" });
    await expect(length).toHaveValue("long");
    // Each length and texture says what it means: the chosen one under its dropdown, and all of them on request.
    await expect(length).toHaveAccessibleDescription("Reaches past the shoulders.");
    await expect(look.getByLabel(`${child}'s hair texture`)).toHaveAccessibleDescription(
      "Loose S-shaped bends, not full loops.",
    );
    await look.getByText("What each hair texture means").click();
    await expect(look).toContainText("Coily: Tight coils or zigzags, often dense and springy.");
    await expect(look).toContainText("You set this");
    await expect(look).toContainText("The photo looked short.");

    // Optional extra photos, one per pose (D56): each slot is its own drop target and checks its photo, and one of
    // someone else is refused. The passing one goes to the sheet with the main photo, never to a page.
    const pose = page.getByTestId("pose-hero-expression");
    // Three photos make a closer likeness (D62): the smile and the full body are recommended, the hair is not.
    await expect(pose).toContainText("Smiling, turned a little · recommended");
    await expect(page.getByTestId("pose-hero-angle")).toContainText("Full body or waist up · recommended");
    await expect(page.getByTestId("pose-hero-hair")).not.toContainText("recommended");
    await dropFiles(page, "pose-hero-expression", ["other-person.png"]);
    await expect(page.getByTestId("pose-status-hero-expression")).toHaveText("We can't use this photo.", {
      timeout: 30_000,
    });
    await expect(pose).toContainText("different person from the first photo");
    await expect(page.getByTestId("photo-status-hero")).toHaveText("This photo works.");
    await page.getByLabel(`Smiling, turned a little (${child})`).setInputFiles(photo("laughing.png"));
    await expect(page.getByTestId("pose-status-hero-expression")).toHaveText("This photo works.", {
      timeout: 30_000,
    });
    // The side or back of the hair needs no face, and one the comparison can't place passes with a warning.
    await page
      .getByLabel(`The side or back of their hair (${child})`)
      .setInputFiles(photo("back-of-head-unsure-person.png"));
    await expect(page.getByTestId("pose-status-hero-hair")).toHaveText("This photo works.", { timeout: 30_000 });
    await expect(page.getByTestId("pose-hero-hair")).toContainText("couldn't tell from this photo");
    // A new main photo that passes has the extra photos checked again against it.
    const extraUploads = await sql<{ upload_id: string }>(
      "select upload_id from book_pose_photo where book_id = $1 and slot_id = 'hero' order by pose",
      [bookId],
    );
    await page.getByLabel(`Photo of ${child}`).setInputFiles(photo("child-2.png"));
    await expect(page.getByTestId("photo-status-hero")).toHaveText("This photo works.", { timeout: 30_000 });
    for (const status of ["pose-status-hero-expression", "pose-status-hero-hair"])
      await expect(page.getByTestId(status)).toHaveText("This photo works.", { timeout: 30_000 });
    await expect
      .poll(
        async () =>
          (
            await sql<{ upload_id: string }>(
              "select params->>'uploadId' as upload_id from absurd.t_default where task_name = 'photo.check' and params->>'bookId' = $1",
              [bookId],
            )
          ).filter((task) => extraUploads.some((extra) => extra.upload_id === task.upload_id)).length,
      )
      .toBe(4);
    await expect
      .poll(async () =>
        (
          await sql<{ check_status: string }>(
            "select check_status from book_pose_photo where book_id = $1 and slot_id = 'hero' order by pose",
            [bookId],
          )
        ).map((row) => row.check_status),
      )
      .toEqual(["passed", "passed"]);
    await expect(page.getByLabel(`Use the camera for ${child}, the side or back of their hair`)).toHaveAttribute(
      "capture",
      "environment",
    );
    await evidence(page, "photo-draw");
    await drawEveryone(page);
    const [first] = await sql<{ prompt: string }>(
      "select request->>'prompt' as prompt from generation where request->>'outputKey' like $1",
      [`%/books/${bookId}/likeness/hero/sheet-d1-%`],
    );
    expect(first!.prompt).toContain("Hair: long, wavy, brown hair. Eyes: brown. Skin tone: light.");
    const [heroSheet] = await sql<{ references: Array<string> }>(
      "select request->'references' as references from generation where request->>'outputKey' like $1",
      [`%/books/${bookId}/likeness/hero/sheet-d1-%`],
    );
    const [extra] = await sql<{ photo_key: string }>(
      "select photo_key from book_pose_photo where book_id = $1 and slot_id = 'hero' and pose = 'expression'",
      [bookId],
    );
    // The main photo, the extra photos, then the style reference.
    expect(heroSheet!.references).toHaveLength(4);
    expect(heroSheet!.references[1]).toBe(extra!.photo_key);
    expect(first!.prompt).toContain("The first 3 images are photos of the same person");
    // Each drawing also draws the person in six expressions, from the sheet just drawn and never the photo (D56).
    await expect(page.getByTestId("expressions-hero")).toBeVisible();
    const [expressions] = await sql<{ references: Array<string>; sheet: string }>(
      `select g.request->'references' as references, l.sheet_key as sheet from generation g, book_likeness l
       where g.request->>'outputKey' like $1 and l.book_id = $2 and l.slot_id = 'hero'`,
      [`%/books/${bookId}/likeness/hero/expressions-d1-%`, bookId],
    );
    expect(expressions!.references).toEqual([expressions!.sheet]);
    // Once drawn, the look is how they were drawn; a note changes it.
    await expect(page.getByTestId("look-hero").getByLabel(`${child}'s hair length`)).toBeDisabled();
    expect(await photosOf(bookId)).toBe(4); // two main photos and the passing extra ones; the refused one is gone
    await evidence(page, "photo-preview");
    // On a phone each person's photo and sheet card fits its column: the buttons named after the person wrap instead
    // of widening the card off the screen.
    await page.getByTestId("look-hero").getByText("What each hair length means").click();
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 800 });
      if (width === 320 && process.env.E2E_SCREENSHOTS)
        await page.getByTestId("look-hero").screenshot({ path: `${process.env.E2E_SCREENSHOTS}/look-320.png` });
      for (const card of await page.getByTestId(/^(photo-(hero|grownup)|pose-.+|sheet-card-.+)$/).all())
        await expectContained(card);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
    await page.setViewportSize({ width: 1280, height: 720 });

    // The child's next two drawings (D56, D62): a note, which edits their current sheet, then "Draw again with another
    // photo", which opens the next empty extra slot (the full body) and draws them once that photo passes. Each uses
    // one of their drawings. The grown-up's "Draw again" is a fresh sheet from the same photos, with no note.
    const firstSheets = await sql<{ slot_id: string; sheet_key: string }>(
      "select slot_id, sheet_key from book_likeness where book_id = $1 order by slot_id",
      [bookId],
    );
    const drawnTo = (slotId: string, draws: number) =>
      expect
        .poll(
          () =>
            sql(
              `select l.draws, l.drawing, b.likeness_status from book_likeness l join book b on b.id = l.book_id
               where l.book_id = $1 and l.slot_id = $2`,
              [bookId, slotId],
            ),
          { timeout: 60_000 },
        )
        .toEqual([{ draws, drawing: false, likeness_status: "ready" }]);
    const changeDrawing = (role: string) =>
      page
        .getByTestId(`sheet-card-${role}`)
        .getByText(/^Change drawing/)
        .click();
    await page.getByRole("button", { name: "Draw my free sample page" }).click();
    await page.getByRole("button", { name: /^Adjust .* character$/ }).click({ timeout: 60_000 });
    await page.getByLabel(`What to change about ${child}`).fill("drawing 2: curlier hair");
    await page.getByRole("button", { name: `Redraw ${child} with this note (2 drawings left)` }).click();
    await drawnTo("hero", 2);
    await page.reload();
    await expect(page.getByTestId("sample-page")).toContainText("hidden the sample");
    await expect(page.getByTestId("sample-page").getByTestId("book-page")).toHaveCount(0);
    const [owner] = await sql<{ id: string }>(`select id from "user" where email=$1`, [`photos-${id}@lifestory.dev`]);
    await withCore(({ requestSample }) => requestSample(owner!.id, bookId));
    expect(await sql("select sample->>'sheetKey' as sheet from book where id=$1", [bookId])).toEqual([
      { sheet: firstSheets.find((row) => row.slot_id === "hero")!.sheet_key },
    ]);
    await checkWidths(page, "sample-page", "sample-changed");
    await changeDrawing("hero");
    const chooser = page.waitForEvent("filechooser");
    await page.getByTestId("sheet-card-hero").getByRole("button", { name: "Draw again with another photo" }).click();
    await (await chooser).setFiles(photo("full-body.png"));
    await expect(page.getByTestId("pose-status-hero-angle")).toHaveText("This photo works.", { timeout: 30_000 });
    await drawnTo("hero", 3);
    await changeDrawing("grownup");
    await page.getByRole("button", { name: `Draw ${grownup} again (2 drawings left)` }).click();
    await drawnTo("grownup", 2);
    await page.reload();
    await changeDrawing("grownup");
    await expect(page.getByLabel(`What to change about ${child}`)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Draw again with another photo" })).toHaveCount(1);
    await expect(page.getByTestId("sheet-card-hero")).toContainText(`That was the last drawing of ${child}.`);
    await expect(page.getByLabel(`What to change about ${grownup}`)).toBeVisible();
    const sheets = await sql<{
      slot_id: string;
      sheet_key: string;
      expressions_key: string;
      draws: number;
      notes: Array<{ round: number }>;
    }>(
      "select slot_id, sheet_key, expressions_key, draws, notes from book_likeness where book_id = $1 order by slot_id",
      [bookId],
    );
    const before = (slotId: string) => firstSheets.find((row) => row.slot_id === slotId)!.sheet_key;
    const after = (slotId: string) => sheets.find((row) => row.slot_id === slotId)!;
    expect(after("hero").sheet_key).not.toBe(before("hero"));
    expect(after("hero").notes.map((note) => note.round)).toEqual([2]);
    expect(after("grownup")).toMatchObject({ draws: 2, notes: [] });
    expect(after("grownup").sheet_key).not.toBe(before("grownup"));
    // Both are fresh sheets from the photos and the style reference: the child's with the full-body photo added after
    // the main and smiling ones (the main photo stays first), the grown-up's from the same photo as before.
    const sheetRequest = (slotId: string, draw: number) =>
      sql<{ prompt: string; references: Array<string> }>(
        "select request->>'prompt' as prompt, request->'references' as references from generation where request->>'outputKey' like $1",
        [`%/books/${bookId}/likeness/${slotId}/sheet-d${draw}-%`],
      ).then((rows) => rows[0]!);
    const [poses] = await sql<{ main: string; expression: string; angle: string }>(
      `select l.photo_key as main, e.photo_key as expression, a.photo_key as angle from book_likeness l
       join book_pose_photo e on e.book_id = l.book_id and e.slot_id = l.slot_id and e.pose = 'expression'
       join book_pose_photo a on a.book_id = l.book_id and a.slot_id = l.slot_id and a.pose = 'angle'
       where l.book_id = $1 and l.slot_id = 'hero'`,
      [bookId],
    );
    const heroThird = await sheetRequest("hero", 3);
    expect(heroThird.references.slice(0, 3)).toEqual([poses!.main, poses!.expression, poses!.angle]);
    expect(heroThird.references).toHaveLength(5);
    expect(heroThird.prompt).not.toContain("curlier");
    const [grownupFirst, grownupAgain] = [await sheetRequest("grownup", 1), await sheetRequest("grownup", 2)];
    expect(grownupAgain).toEqual(grownupFirst);
    await page.getByLabel(`Photo of ${child}`).setInputFiles(photo("child-again.png"));
    await expect(page.getByTestId("photo-hero").getByRole("alert")).toHaveText(
      `You've used all 3 drawings of ${child}, so their photo can't change.`,
    );

    // Drawing and redrawing sheets draws no cover: the cover is drawn with the other pages after the order.
    expect(
      await sql("select count(*)::int as n from generation where request->>'outputKey' like $1", [
        `%/books/${bookId}/likeness/cover/%`,
      ]),
    ).toEqual([{ n: 0 }]);
    await expect(page.getByText(/Drawing the cover/)).toHaveCount(0);

    // Until the order, the sheets show only in the preview step, not with the cast.
    await expect(page.getByTestId("role-hero").getByRole("button", { name: /character sheet/ })).toHaveCount(0);

    const preview = page.getByRole("region", { name: "Your characters" });
    for (const width of SCREEN_WIDTHS) {
      await page.setViewportSize({ width, height: 844 });
      await expectContained(preview);
      if (process.env.E2E_SCREENSHOTS)
        await preview.screenshot({ path: `${process.env.E2E_SCREENSHOTS}/checkout-${width}.png` });
    }
    await page.setViewportSize({ width: 1280, height: 720 });
    // Leave Checkout unpaid and resume the same draft from Home.
    await page.getByRole("button", { name: "Continue to checkout" }).click();
    await expect(page.getByRole("button", { name: /^Pay \$39/ })).toBeVisible();
    await page.goto("/");
    await expect(page.getByText(/Return to checkout/)).toBeVisible();
    await page
      .getByRole("link", { name: /^Continue draft/ })
      .first()
      .click();
    await expect(page.getByText(/Order not confirmed/)).toBeVisible();
    // The order draws every page and deletes the photos (no photo review opted in).
    await makeAndWait(page);
    expect(await photosOf(bookId)).toBe(0);
    // Paid on the emulator: the order keeps the price the parent saw, and the session that paid it.
    expect(
      await sql(
        "select status, price_cents, format, checkout_session_id like 'cs_%' as session from book_order where book_id = $1",
        [bookId],
      ),
    ).toEqual([{ status: "paid", price_cents: 3900, format: "paperback", session: true }]);
    // The cast then shows each role's approved sheet and the expressions drawn with it: the hero's from the last
    // round, the grown-up's first. The book keeps the same files the drawing stored; the order draws none.
    expect(
      await sql("select slot_id, sheet_key, expressions_key from book_likeness where book_id = $1 order by slot_id", [
        bookId,
      ]),
    ).toEqual(sheets.map(({ slot_id, sheet_key, expressions_key }) => ({ slot_id, sheet_key, expressions_key })));
    for (const [slotId, name] of [
      ["hero", child],
      ["grownup", grownup],
    ] as const) {
      const row = sheets.find((candidate) => candidate.slot_id === slotId)!;
      expect(row.expressions_key).toContain(`/likeness/${slotId}/expressions-`);
      await page
        .getByTestId(`role-${slotId}`)
        .getByRole("button", { name: `${name}'s character sheet` })
        .click();
      const sheet = page.getByRole("img", { name: `${name}'s character sheet` });
      await expect(sheet).toHaveAttribute("src", `/api/files/${row.sheet_key}`);
      expect((await page.request.get((await sheet.getAttribute("src"))!)).status()).toBe(200);
      const faces = page.getByRole("img", { name: `${name} in six expressions` });
      await expect(faces).toHaveAttribute("src", `/api/files/${row.expressions_key}`);
      expect((await page.request.get((await faces.getAttribute("src"))!)).status()).toBe(200);
    }
    await evidence(page, "photo-cast-sheets");
    const art = await sql<{ n: number }>("select count(*)::int as n from book_page_art where book_id = $1", [bookId]);
    expect(art[0]!.n).toBe(5);
    expect(await sql("select object_key from book_page_art where book_id=$1 and page_id='p02'", [bookId])).toEqual([
      { object_key: expect.stringContaining("/p02/v1/") },
    ]);
    // The cover, page 1, is drawn by the order from the final sheets: the hero's third drawing.
    const coverFigures = await sql<{ slot_id: string; references: Array<string> }>(
      `select a.slot_id, g.request->'references' as references from book_page_art a join generation g on g.id = a.generation_id
       where a.book_id = $1 and a.page_id = 'p01' and a.version = 1 order by a.figure`,
      [bookId],
    );
    expect(coverFigures.map((figure) => [figure.slot_id, figure.references[1]])).toEqual([
      ["hero", after("hero").sheet_key],
      ["grownup", after("grownup").sheet_key],
    ]);

    // Three page changes (D57, D62), each drawing two new versions: page 1 with the likeness chip narrowed to the face
    // and words, page 2 in words only (original kept), page 3 with one chip and no words; then no fourth.
    const strip = page.getByRole("region", { name: "All pages" });
    const change = page.getByTestId("page-change");
    const versions = page.getByTestId("page-versions");
    await strip.getByRole("button", { name: "Page 1" }).click();
    await expect(change.getByRole("button", { name: "Redraw this page" })).toBeDisabled();
    await expect(change.getByRole("group", { name: "What doesn't look right" })).toHaveCount(0);
    await change.getByRole("button", { name: `Doesn't look like ${child} or ${grownup}` }).click();
    await change.getByRole("group", { name: "What doesn't look right" }).getByRole("button", { name: "Face" }).click();
    await expect(change.getByRole("button", { name: "Face" })).toHaveAttribute("aria-pressed", "true");
    await change.getByLabel("What to change on this page").fill("make her smile");
    await change.getByRole("button", { name: "Redraw this page" }).click();
    await expect(versions).toBeVisible({ timeout: 60_000 });
    await expect(versions).toContainText(
      `You asked: Doesn't look like ${child} or ${grownup}, Face, "make her smile".`,
    );
    await expect(versions.getByRole("button")).toHaveText(["Chosen", "Use new version 1", "Use new version 2"]);
    await versions.getByRole("button", { name: "Use new version 1" }).click();
    await expect(versions.getByRole("button", { name: "Chosen" })).toBeVisible();

    await strip.getByRole("button", { name: "Page 2" }).click();
    await change.getByLabel("What to change on this page").fill("page 2: make her smile");
    await change.getByRole("button", { name: "Redraw this page" }).click();
    await expect(versions).toBeVisible({ timeout: 60_000 });
    await expect(versions.getByRole("button", { name: "Chosen" })).toBeVisible();

    await strip.getByRole("button", { name: "Page 3" }).click();
    await change.getByRole("button", { name: "Something's wrong in the picture" }).click();
    await change.getByRole("button", { name: "Redraw this page" }).click();
    await expect(versions).toBeVisible({ timeout: 60_000 });
    await versions.getByRole("button", { name: "Use new version 2" }).click();
    await expect(versions.getByRole("button", { name: "Chosen" })).toBeVisible();
    await expect(page.getByLabel("What to change on this page")).toHaveCount(0);
    expect(
      await sql(
        "select page_id, latest_version, chosen_version, change_chips, change_note from book_page where book_id = $1 order by page_id",
        [bookId],
      ),
    ).toEqual([
      {
        page_id: "p01",
        latest_version: 3,
        chosen_version: 2,
        change_chips: ["likeness", "likeness-face"],
        change_note: "make her smile",
      },
      { page_id: "p02", latest_version: 3, chosen_version: 1, change_chips: [], change_note: "page 2: make her smile" },
      { page_id: "p03", latest_version: 3, chosen_version: 3, change_chips: ["wrong"], change_note: null },
    ]);
    // Each chip is a fixed sentence in the figure prompt, before the parent's words; both versions get the same.
    const changePrompts = await sql<{ prompt: string }>(
      `select distinct request->>'prompt' as prompt from generation where request->>'outputKey' like $1`,
      [`%/books/${bookId}/pages/p01/v_/%`],
    );
    const changed = changePrompts.filter((row) => row.prompt.includes("The parent asked"));
    expect(changed.map((row) => row.prompt.split("The parent asked for this change: ")[1])).toEqual([
      "make the character look more like the character sheet; make the face match the character sheet more closely: the face shape, eyes and hairline; make her smile.",
    ]);
    await evidence(page, "photo-page-changes");

    // The finish steps, in order at the top of the page: read, then approve the proof, which sends the book in the
    // same click. The worker keeps the proof up to date by itself: no button makes one.
    const finish = page.getByRole("region", { name: "Read your book" });
    await expect(finish.getByTestId("finish-pages").getByRole("button", { name: "Page 1: new drawing" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Send for review" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Make a PDF proof/ })).toHaveCount(0);
    // The last page leads back up to the proof.
    await strip
      .getByRole("button", { name: /^Page / })
      .last()
      .click();
    await page.getByRole("button", { name: "Done reading: check your proof ↑" }).click();
    await expect(finish.getByTestId("finish-proof")).toBeInViewport();
    const proofs = finish.getByRole("region", { name: "PDF proofs" });
    const proof = proofs.getByTestId("proof");
    await expect(proof).toHaveAttribute("data-status", "ready", { timeout: 90_000 });
    await expect(proof).toHaveCount(1);
    await expect(page.getByTestId("proof-page")).toBeVisible({ timeout: 30000 });
    await expect(page.getByTestId("proof-page")).toHaveAttribute("data-page", "3");
    await expect(proof.getByRole("button", { name: "Approve and send for review" })).toBeVisible();
    const proofIds = async () =>
      (await sql<{ id: string }>("select id from proof where book_id = $1", [bookId])).map((row) => row.id);
    const [firstProof] = await proofIds();
    // The proof shows the chosen drawings (versions 2, 1 and 3), as the operator will review and print them.
    const [proofArt] = await sql<{ art: string }>("select content->>'art' as art from proof where id = $1", [
      firstProof,
    ]);
    for (const [pageId, version] of [
      ["p01", 2],
      ["p02", 1],
      ["p03", 3],
    ])
      expect(proofArt!.art).toContain(`/pages/${pageId}/v${version}/`);
    // A text change replaces the proof: the old one is deleted, and the new one renders with the edit.
    await strip.getByRole("button", { name: "Page 2" }).click();
    await page.getByRole("button", { name: "Edit words" }).click();
    await page.getByLabel("Text block 1", { exact: true }).fill(`${child} ran outside.`);
    await expect(page.getByTestId("proof-page")).toHaveCount(0);
    await expect(proof.getByRole("button", { name: "Approve and send for review" })).toHaveCount(0);
    await strip.getByRole("button", { name: "Page 1" }).click();
    await expect(strip).toContainText("Unsaved");
    await expect(proof.getByRole("button", { name: "Approve and send for review" })).toHaveCount(0);
    await strip.getByRole("button", { name: "Page 2" }).click();
    await expect(page.getByLabel("Text block 1", { exact: true })).toHaveValue(`${child} ran outside.`);
    await page.getByRole("button", { name: "Save text block 1" }).click();
    await expect(proof).not.toHaveAttribute("data-proof-id", firstProof!);
    await expect(proof).toHaveAttribute("data-status", "ready", { timeout: 90_000 });
    await expect(proof).toHaveCount(1);
    expect(await proofIds()).toEqual([await proof.getAttribute("data-proof-id")]);
    // The server refuses the replaced proof too, whatever the page shows.
    const [parentUser] = await sql<{ id: string }>(`select id from "user" where email = $1`, [
      `photos-${id}@lifestory.dev`,
    ]);
    const refused = await withCore(({ sendForReview }) =>
      sendForReview(parentUser!.id, { bookId, proofId: firstProof! }).pipe(Effect.flip),
    );
    expect(refused).toMatchObject({ _tag: "InvalidInput", message: expect.stringContaining("changed after") });
    await expect(page.getByTestId("proof-page")).toBeVisible({ timeout: 30000 });
    await expect(page.getByTestId("proof-page")).toHaveAttribute("data-page", "2");
    await page.getByRole("button", { name: "Back to reading" }).click();
    for (const width of SCREEN_WIDTHS) {
      await page.setViewportSize({ width, height: 800 });
      await expectContained(finish);
      await expectContained(page.getByRole("region", { name: "Editor" }));
      if (process.env.E2E_SCREENSHOTS)
        await page
          .getByRole("region", { name: "Editor" })
          .screenshot({ path: `${process.env.E2E_SCREENSHOTS}/reader-${width}.png` });
    }
    await page.getByRole("button", { name: "Zoom in" }).click();
    await expect.poll(() => page.getByTestId("proof-page").evaluate((el) => el.clientWidth)).toBeGreaterThan(500);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await page.getByRole("button", { name: "Fit page" }).click();
    await page.setViewportSize({ width: 1280, height: 720 });
    await evidence(page, "photo-proof-ready");
    // The parent approves and sends the proof with the edit, keeping their wording.
    await proof.getByRole("button", { name: "Approve and send for review" }).click();
    await expect(page.getByTestId("book-step")).toContainText("With our team");
    await expect(page.getByTestId("book-progress").locator("[aria-current=step]")).toHaveText(/Our review/);
    await expect(page.getByTestId("proof").first()).toHaveAttribute("data-approved", "true");

    // The operator sees the sheets and pages, never the photos of a book not opted in, and only decides: a reason
    // under a page makes it a refusal, which the family sees with the book's note.
    await operator.page.goto("/admin");
    await expect(operator.page.getByTestId("needs-you").getByRole("link", { name: "The Kite Day" })).not.toHaveCount(0);
    await operator.page.goto(`/review/${bookId}`);
    await expect(operator.page.getByTestId("review-status")).toContainText("in review · photos not shared");
    await expect(operator.page.getByTestId(/^review-photo-/)).toHaveCount(0);
    for (const row of sheets)
      expect((await operator.page.request.get(`/api/files/${row.expressions_key}`)).status()).toBe(200);
    await expect(operator.page.getByTestId("review-page-p01")).toContainText("Page 1 · changed");
    await expect(operator.page.getByTestId("review-proof")).toContainText("It shows the book as it was sent");
    await expect(operator.page.getByRole("button", { name: /Redo|Redraw/ })).toHaveCount(0);
    // Each page shows as it prints, with the family's text: the rewritten paragraph is on the page and flagged
    // beside the story's wording, so the operator moderates it without the PDF.
    const p02review = operator.page.getByTestId("review-page-p02");
    await expect(p02review.getByTestId("book-page")).toContainText(`${child} ran outside.`);
    await expect(operator.page.getByTestId("review-page-p03").getByTestId("book-page")).toContainText(child);
    await expect(p02review.getByTestId("review-text-edits-p02")).toContainText(`Now: "${child} ran outside."`);
    await expect(p02review.getByTestId("review-text-edits-p02")).toContainText("The story's:");
    await expect(operator.page.getByTestId("review-rewritten")).toContainText("page 2");
    await evidence(operator.page, "photo-review");
    // Each character's sheet and six expressions fit their card on a phone (they once ran far past it).
    for (const width of [320, 390]) {
      await operator.page.setViewportSize({ width, height: 720 });
      for (const slotId of ["hero", "grownup"])
        await expectContained(operator.page.getByTestId(`review-character-${slotId}`));
      await expectContained(operator.page.getByTestId("review-page-p02"));
      await expectContained(operator.page.getByTestId("review-decision"));
    }
    await operator.page.setViewportSize({ width: 1280, height: 720 });
    const approve = operator.page.getByRole("button", { name: "Approve for print" });
    const sendBack = operator.page.getByRole("button", { name: "Send back for changes" });
    // The order was paid on the emulator, so refusing it requests a refund.
    const refuse = operator.page.getByRole("button", { name: "Refuse and refund" });
    await expect(sendBack).toBeDisabled();
    await expect(refuse).toBeDisabled();
    await operator.page.getByLabel("What's wrong with page 2").fill("Her face is hidden by the kite.");
    await expect(approve).toBeDisabled();
    await expect(operator.page.getByTestId("review-noted-pages")).toContainText("page 2");
    await operator.page.getByLabel("Note to the family").fill("Please choose another drawing for page 2.");
    await operator.page.getByTestId("review-decision").scrollIntoViewIfNeeded();
    await evidence(operator.page, "photo-review-decision");

    // Sending it back reopens the book: the family sees what to fix, and page 2, though changed already and with all
    // three changes used, can be redrawn once more. Its proof is the approved one until something changes.
    await sendBack.click();
    await expect(operator.page.getByTestId("review-decision")).toContainText("Sent back for changes");
    expect(await sql("select status from book where id = $1", [bookId])).toEqual([{ status: "changes" }]);
    await page.reload();
    await expect(page.getByTestId("sent-back-note")).toHaveText("Please choose another drawing for page 2.");
    await expect(page.getByTestId("sent-back-page-p02")).toHaveText("Page 2: Her face is hidden by the kite.");
    await evidence(page, "photo-sent-back");
    await page.getByTestId("sent-back-page-p02").getByRole("button").click();
    await expect(page.getByTestId("page-review-change")).toContainText("Her face is hidden by the kite.");
    await page.getByLabel("What to change on this page").fill("show her face");
    await page.getByRole("button", { name: "Redraw this page" }).click();
    const again = page.getByTestId("page-versions");
    await expect(again).toBeVisible({ timeout: 60_000 });
    await again
      .getByRole("button", { name: /^Use new version/ })
      .last()
      .click();
    expect(
      await sql(
        "select latest_version, chosen_version, review_change from book_page where book_id = $1 and page_id = 'p02'",
        [bookId],
      ),
    ).toEqual([{ latest_version: 5, chosen_version: 5, review_change: "used" }]);
    // The proof follows the new drawing; approving it sends the book back to review.
    await expect(proof).toHaveAttribute("data-approved", "false", { timeout: 30_000 });
    await expect(proof).toHaveAttribute("data-status", "ready", { timeout: 90_000 });
    await proof.getByRole("button", { name: "Approve and send for review" }).click();
    await expect(page.getByTestId("book-step")).toContainText("With our team");

    // Then the operator refuses it for good, with the same kind of reasons.
    await operator.page.reload();
    await operator.page.getByLabel("What's wrong with page 2").fill("Her face is hidden by the kite.");
    await operator.page.getByLabel("Note to the family").fill("Please choose another drawing for page 2.");
    await refuse.click();
    await expect(operator.page.getByTestId("review-status")).toContainText("refused");
    await expect(operator.page.getByTestId("review-page-note-p02")).toContainText("Her face is hidden by the kite.");
    // The emulator gives no payment to refund, so the order stays paid and the page says to refund it by hand.
    await expect(operator.page.getByTestId("review-refund")).toContainText("Not refunded");
    expect(
      await sql("select page_id, review_note from book_page where book_id = $1 and review_note is not null", [bookId]),
    ).toEqual([{ page_id: "p02", review_note: "Her face is hidden by the kite." }]);
    await page.reload();
    await expect(page.getByTestId("book-step")).toContainText("We can't print this book");
    await expect(page.getByTestId("book-step")).toContainText("Your full refund still needs our team’s attention");
    await expect(page.getByTestId("book-step")).not.toContainText("We issued a full refund");
    await expect(page.getByTestId("refusal-note")).toHaveText("Please choose another drawing for page 2.");
    await expect(page.getByTestId("refusal-page-p02")).toHaveText("Page 2: Her face is hidden by the kite.");
    await page.getByRole("button", { name: `${child}'s character sheet` }).click();
    await expect(page.getByRole("img", { name: `${child}'s character sheet` })).toBeVisible();
    await expect(page.getByRole("img", { name: `${child} in six expressions` })).toBeVisible();

    // A second book, opted in to photo review: the order keeps the photos, the operator sees them, approval deletes them.
    await page.setViewportSize({ width: 390, height: 844 });
    const second = await startBook(page, child, grownup);
    await addPhotos(page, child, grownup, true);
    await makeAndWait(page);
    // Let the worker finish the proof before simulating review. The operator never sees a book still rendering.
    await expect(page.getByTestId("proof-page")).toBeVisible({ timeout: 90_000 });
    await page.goto("/books");
    await expect(page.getByRole("link", { name: "Read and approve" })).toHaveAttribute("href", `/books/${second}`);
    await expect(page.getByRole("button", { name: /^Delete/ })).toHaveCount(0);
    await page.setViewportSize({ width: 1280, height: 720 });
    expect(await photosOf(second)).toBe(2);
    // The proof and sending for review are covered above; here the book goes straight to review.
    await sql("update book set status = 'in_review' where id = $1", [second]);
    await operator.page.goto(`/review/${second}`);
    await expect(operator.page.getByTestId("review-status")).toContainText("photos for this review");
    const shown = operator.page.getByTestId("review-photo-hero");
    await expect(shown).toBeVisible();
    // The photo beside the sheet stays in its card too.
    for (const width of [320, 390]) {
      await operator.page.setViewportSize({ width, height: 720 });
      await expectContained(operator.page.getByTestId("review-character-hero"));
    }
    await operator.page.setViewportSize({ width: 1280, height: 720 });
    const src = (await shown.getAttribute("src"))!;
    expect((await operator.page.request.get(src)).status()).toBe(200);
    // The parent's own photo link isn't open to another family.
    const outsider = await signedIn(browser, "grandparent@lifestory.dev", "/");
    expect((await outsider.page.request.get(src)).status()).toBe(404);
    await outsider.context.close();
    await operator.page.getByRole("button", { name: "Approve for print" }).click();
    await expect(operator.page.getByTestId("review-status")).toContainText("approved");
    await expect.poll(() => photosOf(second), { timeout: 30_000 }).toBe(0);
    expect((await operator.page.request.get(src)).status()).toBe(404);

    // The overview of ordered books: the approved book is paid but was sent to review without an approved proof, so it
    // needs the operator and links to its review page; the refused one was paid for, so it needs a refund (D64).
    await operator.page.goto("/admin");
    await operator.page.getByRole("link", { name: /^All \d+ ordered books$/ }).click();
    await operator.page.getByRole("link", { name: /^Needs you/ }).click();
    const approvedRow = operator.page.locator(`[data-testid=ordered-book][data-book-id="${second}"]`);
    await expect(approvedRow).toHaveAttribute("data-stage", "printing");
    await expect(approvedRow.getByTestId("ordered-attention")).toContainText("No approved proof");
    await operator.page.getByRole("link", { name: /^Refused/ }).click();
    const refusedAttention = operator.page.locator(`[data-testid=ordered-book][data-book-id="${bookId}"]`);
    await expect(refusedAttention).toHaveAttribute("data-attention", "true");
    await expect(refusedAttention.getByTestId("ordered-attention")).toContainText("Paid for but refused");
    // Hiding it (a test order, say) moves it from every list to "Hidden", and nothing else about it changes.
    const refusedRow = operator.page.locator(`[data-testid=ordered-book][data-book-id="${bookId}"]`);
    await refusedRow.getByRole("button", { name: /^Hide / }).click();
    await expect(refusedRow).toHaveCount(0);
    await operator.page.getByRole("link", { name: /^All/ }).click();
    await expect(refusedRow).toHaveCount(0);
    await operator.page.getByRole("link", { name: /^Hidden/ }).click();
    await expect(refusedRow).toContainText("Hidden");
    expect(await sql("select status from book where id = $1", [bookId])).toEqual([{ status: "refused" }]);
    await refusedRow.getByRole("button", { name: /^Show / }).click();
    await expect(refusedRow).toHaveCount(0);
    await operator.page.getByRole("link", { name: /^Refused/ }).click();
    await expect(refusedRow).toHaveAttribute("data-stage", "refused");
    await operator.page.getByRole("link", { name: /^Needs you/ }).click();
    await approvedRow.getByRole("link", { name: "The Kite Day" }).click();
    await expect(operator.page).toHaveURL(new RegExp(`/review/${second}$`));
    await expect(operator.page.getByTestId("review-status")).toContainText("approved");

    // A draft left for a day goes whole with the sweep: its row and its photos.
    const third = await startBook(page, child, grownup);
    const [thirdRow] = await sql<{ family_id: string }>("select family_id from book where id = $1", [third]);
    const photoKey = `families/${thirdRow!.family_id}/books/${third}/photos/hero/up_left`;
    await withCore(({ ObjectStorage }) =>
      ObjectStorage.use((storage) => storage.put(photoKey, new Uint8Array(PHOTO), "image/png")),
    );
    await sql("update book set created_at = now() - interval '25 hours' where id = $1", [third]);
    const { taskId } = await withCore(({ Jobs, sweepStorage }) => Jobs.use((jobs) => jobs.spawn(sweepStorage, {})));
    await expect
      .poll(() => withCore(({ Jobs }) => Jobs.use((jobs) => jobs.status(taskId))).then((s) => s.state), {
        timeout: 60_000,
      })
      .toBe("completed");
    expect(await sql("select id from book where id = $1", [third])).toEqual([]);
    expect(await photosOf(second)).toBe(0);
    await expect(
      withCore(({ ObjectStorage }) => ObjectStorage.use((storage) => storage.get(photoKey))),
    ).rejects.toThrow();
  } finally {
    await parent.context.close();
    await operator.context.close();
  }
});

test("an account's photo uploads are limited in bursts and in total, counting every photo it stored (D59)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { photoUploadLimits: limits } = await import("@lifestory/core");
  const id = unique();
  const [child, grownup] = [`Ava ${id}`, `Ben ${id}`];
  const email = `limits-${id}@lifestory.dev`;
  const parent = await signedIn(browser, email, "/");
  try {
    const { page } = parent;
    const bookId = await startBook(page, child, grownup);
    await page.getByLabel("I'm 18 or older.").check();
    await page.getByLabel(/^I have the right to use each photo/).check();
    await page.getByLabel(/^I understand how photos are used/).check();
    await page.getByRole("button", { name: "Agree and add photos" }).click();
    await expect(page.getByLabel(`Photo of ${child}`)).toBeAttached();
    const [{ id: userId }] = (await sql<{ id: string }>('select id from "user" where email = $1', [email])) as [
      { id: string },
    ];
    const counted = async () =>
      Number((await sql<{ n: string }>("select count(*) as n from photo_upload where user_id = $1", [userId]))[0]!.n);
    const upload = (slotId: string, name: string, mimeType = "image/png") =>
      page.request.post(`/api/books/${bookId}/photos`, {
        headers: { "x-lifestory-upload": "1" },
        multipart: {
          file: { name, mimeType, buffer: PHOTO },
          slotId,
        },
      });

    // A request refused before anything is stored doesn't count.
    expect((await upload("hero", "child.gif", "image/gif")).status()).toBe(400);
    expect(await counted()).toBe(0);

    // A photo the check refuses was stored and checked, so it counts.
    const refused = (await (await upload("grownup", "ben-two-faces.png")).json()) as { uploadId: string };
    await expect
      .poll(() => sql("select check_status from book_likeness where upload_id = $1", [refused.uploadId]), {
        timeout: 30_000,
      })
      .toEqual([{ check_status: "refused" }]);
    expect(await sql("select id from photo_upload where id = $1", [refused.uploadId])).toEqual([
      { id: refused.uploadId },
    ]);

    // Five more than the burst at once, each replacing the last: exactly the burst is stored, the rest wait.
    const burst = await Promise.all(
      Array.from({ length: limits.burst.count + 4 }, (_, i) => upload("hero", `child-${i}.png`)),
    );
    const statuses = burst.map((response) => response.status());
    expect(statuses.filter((status) => status === 200)).toHaveLength(limits.burst.count - 1);
    expect(statuses.filter((status) => status === 429)).toHaveLength(5);
    const waiting = burst.find((response) => response.status() === 429)!;
    expect(Number(waiting.headers()["retry-after"])).toBeGreaterThan(0);
    expect(((await waiting.json()) as { error: string }).error).toMatch(
      new RegExp(`^You've added ${limits.burst.count} photos in the last 10 minutes\\. Try again in `),
    );
    expect(await counted()).toBe(limits.burst.count);

    // What the limit protects is the check (Sid): only stored uploads start `photo.check`, the only caller of
    // PhotoCheck's moderation and inspection. The 21st upload in the window is refused and starts nothing.
    const checks = async () =>
      (
        await sql<{ upload_id: string }>(
          "select params->>'uploadId' as upload_id from absurd.t_default where task_name = 'photo.check' and params->>'bookId' = $1",
          [bookId],
        )
      )
        .map((row) => row.upload_id)
        .toSorted();
    const stored = async () =>
      (await sql<{ id: string }>("select id from photo_upload where book_id = $1", [bookId]))
        .map((row) => row.id)
        .toSorted();
    expect(await checks()).toEqual(await stored());
    const next = await upload("hero", `child-${limits.burst.count + 1}.png`);
    expect(next.status()).toBe(429);
    expect(await checks()).toHaveLength(limits.burst.count);
    expect(await checks()).toEqual(await stored());

    // A day later the burst has passed; with one upload left of the allowance, three at once store one.
    await sql("update photo_upload set created_at = now() - interval '1 day' where user_id = $1", [userId]);
    await sql(
      `insert into photo_upload (id, user_id, book_id, created_at)
       select 'up_old_' || $1 || '_' || n, $1, $2, now() - interval '2 days' from generate_series(1, $3::int) n`,
      [userId, bookId, limits.allowance - limits.burst.count - 1],
    );
    const last = await Promise.all([1, 2, 3].map((i) => upload("hero", `last-${i}.png`)));
    expect(last.map((response) => response.status()).toSorted()).toEqual([200, 429, 429]);
    const capped = last.find((response) => response.status() === 429)!;
    expect(capped.headers()["retry-after"]).toBeUndefined();
    expect(((await capped.json()) as { error: string }).error).toMatch(
      new RegExp(`^You've used all ${limits.allowance} photo uploads this account has\\.`),
    );
    expect(await counted()).toBe(limits.allowance);

    // The parent sees why on the person's card.
    await page.getByLabel(`Photo of ${child}`).setInputFiles(photo("one-more.png"));
    await expect(page.getByTestId("photo-hero").getByRole("alert")).toContainText(
      `You've used all ${limits.allowance} photo uploads this account has.`,
    );
    await evidence(page, "upload-limit");

    // An order waiting for payment raises nothing; a book the operator approved does.
    const other = `book_limits_${id}`;
    await sql(
      `insert into book (id, family_id, story_version_id, title, status)
       select $2, family_id, story_version_id, title, 'ordered' from book where id = $1`,
      [bookId, other],
    );
    await sql(
      "insert into book_order (id, book_id, placed_by, price_cents, currency, status) values ($1, $2, $3, 3900, 'USD', 'awaiting_payment')",
      [`order_${id}`, other, userId],
    );
    expect((await upload("hero", "ordered.png")).status()).toBe(429);
    await sql("update book set status = 'approved' where id = $1", [other]);
    expect((await upload("hero", "approved.png")).status()).toBe(200);
  } finally {
    await parent.context.close();
  }
});

test("a parent follows the printed book in four plain stages, with one email at the printer and one when it ships (D63)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const id = unique();
  const title = `Kite ${id}`;
  // An approved, paid book whose fake print job was submitted: rows as payment and print.submit leave them.
  const core = await import("@lifestory/core");
  const bookId = await withCore(() =>
    core.listBooks("user_parent", "org_example_family").pipe(
      Effect.flatMap(({ books }) =>
        core.createBook("user_parent", "org_example_family", {
          slug: "the-kite-day",
          cast: {
            hero: { name: `Ivy ${id}`, title: null, pronouns: "she/her", age: "young-child" },
            grownup: { name: `Ned ${id}`, title: "Dad", pronouns: "he/him", age: "adult" },
          },
          existing: books.map((book) => book.id),
        }),
      ),
      Effect.map((book) => book.id),
    ),
  );
  await sql("update book set status = 'approved', title = $2 where id = $1", [bookId, title]);
  await sql(
    `insert into proof (id, family_id, book_id, story_version_id, content, status, object_key, page_count, approved_at)
     select $2, family_id, id, story_version_id, '{"cast":{},"textEdits":[],"art":{}}', 'ready', 'unused.pdf', 4, now() from book where id = $1`,
    [bookId, `proof_${id}`],
  );
  await sql(
    `insert into book_order (id, book_id, placed_by, price_cents, currency, status, shipping_speed)
     values ($2, $1, 'user_parent', 4900, 'USD', 'paid', 'faster')`,
    [bookId, `order_${id}`],
  );
  await sql(
    `insert into print_order (id, book_order_id, book_id, proof_id, provider, provider_job_id, provider_status, status,
       product, message, cost)
     values ($2, $3, $1, $4, 'fake', $5, 'PRODUCTION_DELAYED', 'submitted', '0850X0850.FC.PRE.SS.080CW444.MXX',
       'Lulu says: delayed', '{"currency":"USD","total":"11.67"}')`,
    [bookId, `print_${id}`, `order_${id}`, `proof_${id}`, `fake-print_${id}`],
  );
  const parent = await signedIn(browser, "parent@lifestory.dev", `/books/${bookId}`);
  try {
    const { page } = parent;
    const status = page.getByTestId("print-status");
    const report = async (stage: string, tracking = "") => {
      const response = await page.request.get(
        `/__dev/print/${bookId}?status=${stage}${tracking ? `&tracking=${encodeURIComponent(tracking)}` : ""}`,
      );
      expect(response.status()).toBe(200);
      await page.reload();
    };
    const emails = async () => {
      await page.goto("/__dev/mailbox");
      const subjects = await page
        .locator('article[data-to="parent@lifestory.dev"]')
        .filter({ hasText: title })
        .locator("strong")
        .allTextContents();
      await page.goto(`/books/${bookId}`);
      return subjects.filter((text) => text !== "To:");
    };

    // Before production: getting ready, the shipping as the parent chose it, and nothing of the printer's.
    await expect(status).toHaveText("Getting ready to print · Faster shipping", { timeout: 30_000 });
    await evidence(page, "print-1-getting-ready");
    const step = page.getByTestId("book-step");
    for (const hidden of ["PRODUCTION_DELAYED", "Lulu", "0850X0850", "11.67", "GROUND_HD", "fake-print"])
      await expect(step).not.toContainText(hidden);

    // At the printer: one email, even when the printer says so twice.
    await report("in_production");
    await expect(status).toHaveText("Printing · Faster shipping");
    await evidence(page, "print-2-printing");
    await report("in_production");
    expect(await emails()).toEqual(["Your book is at the printer"]);

    // Shipped: the tracking link, and the shipping email; delivered sends none.
    await report("shipped", "https://tracking.example/abc");
    await expect(status).toContainText("Shipped · Faster shipping");
    await expect(status.getByRole("link", { name: "Track your book" })).toHaveAttribute(
      "href",
      "https://tracking.example/abc",
    );
    await evidence(page, "print-3-shipped");
    await report("delivered");
    await expect(status).toContainText("Delivered");
    await evidence(page, "print-4-delivered");
    expect(await emails()).toEqual([`${title} is on its way`, "Your book is at the printer"]);

    // A problem reads the same whatever it was, and sends nothing: the operator writes.
    await sql("update print_order set status = 'canceled' where id = $1", [`print_${id}`]);
    await page.reload();
    await expect(status).toHaveText("We hit a problem printing your book and we're on it. We'll email you.");
    await evidence(page, "print-5-problem");
  } finally {
    await parent.context.close();
  }
});
