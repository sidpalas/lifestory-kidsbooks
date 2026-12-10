import { Schema } from "effect";

// Typed domain errors. Each is a Schema class so it survives the server
// function boundary (see rpc.ts) and can be matched by _tag on the client.

export class NotAuthenticated extends Schema.TaggedError<NotAuthenticated>()("NotAuthenticated", {}) {}

export class NotFound extends Schema.TaggedError<NotFound>()("NotFound", {
  entity: Schema.String,
  id: Schema.String,
}) {}

export class StorageError extends Schema.TaggedError<StorageError>()("StorageError", {
  operation: Schema.String,
  key: Schema.String,
  message: Schema.String,
}) {}

export class JobError extends Schema.TaggedError<JobError>()("JobError", {
  message: Schema.String,
}) {}

/** An image generation that the provider rejected, failed, or that its content filter blocked. */
export class GenerationFailed extends Schema.TaggedError<GenerationFailed>()("GenerationFailed", {
  generationId: Schema.String,
  message: Schema.String,
}) {}

/**
 * A print provider refused a request or couldn't be reached (D63); message is its explanation. `retryable` when
 * asking again may work (a timeout, a 5xx, a 429), false when the request itself is wrong (a 4xx).
 */
export class PrintFailed extends Schema.TaggedError<PrintFailed>()("PrintFailed", {
  message: Schema.String,
  retryable: Schema.Boolean,
}) {}

/** The caller is signed in but their role doesn't allow this action. */
export class Forbidden extends Schema.TaggedError<Forbidden>()("Forbidden", {
  message: Schema.String,
}) {}

/** Wrong email or password, or an account that can't sign in. */
export class InvalidCredentials extends Schema.TaggedError<InvalidCredentials>()("InvalidCredentials", {}) {}

/** An account with this email already exists (and has a password). */
export class AccountExists extends Schema.TaggedError<AccountExists>()("AccountExists", {
  email: Schema.String,
}) {}

/** An invitation or set-password link that is unknown, expired, or already used. */
export class InviteInvalid extends Schema.TaggedError<InviteInvalid>()("InviteInvalid", {}) {}

/** Better Auth refused a request; message is its explanation (for example "already a member"). */
export class AuthRejected extends Schema.TaggedError<AuthRejected>()("AuthRejected", {
  code: Schema.String,
  message: Schema.String,
}) {}

/** A request the server can't accept as given; message says why, for the person who made it. */
export class InvalidInput extends Schema.TaggedError<InvalidInput>()("InvalidInput", {
  message: Schema.String,
}) {}

/**
 * The account reached a photo upload limit (D59); message says which and what to do. `retryAfterSeconds` is when the
 * burst limit frees a slot, null when waiting won't help.
 */
export class UploadLimitReached extends Schema.TaggedError<UploadLimitReached>()("UploadLimitReached", {
  message: Schema.String,
  retryAfterSeconds: Schema.NullOr(Schema.Number),
}) {}

/**
 * The family already has a book of this story that the person didn't choose to make another next to, so no new one
 * was made; `bookIds` are the family's books of it, newest first.
 */
export class BookExists extends Schema.TaggedError<BookExists>()("BookExists", {
  message: Schema.String,
  bookIds: Schema.Array(Schema.String),
}) {}

/** A story draft that fails the book format's checks for publishing; each issue names where it is. */
export class StoryNotPublishable extends Schema.TaggedError<StoryNotPublishable>()("StoryNotPublishable", {
  issues: Schema.Array(Schema.String),
}) {}

/** The draft changed since the editor loaded it (another tab, or parts the generation pipeline added); reload it. */
export class DraftChanged extends Schema.TaggedError<DraftChanged>()("DraftChanged", {}) {}
