ALTER TABLE "book_order" ADD COLUMN "format" text DEFAULT 'paperback' NOT NULL;--> statement-breakpoint
ALTER TABLE "book_order" ADD COLUMN "shipping_speed" text;--> statement-breakpoint
ALTER TABLE "book_order" ADD COLUMN "checkout_session_id" text;--> statement-breakpoint
ALTER TABLE "book_order" ADD COLUMN "checkout_attempt" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "book_order" ADD COLUMN "payment_intent_id" text;--> statement-breakpoint
ALTER TABLE "book_order" ADD COLUMN "paid_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "book_order" ADD COLUMN "payer_email" text;--> statement-breakpoint
ALTER TABLE "book_order" ADD COLUMN "shipping_address" jsonb;--> statement-breakpoint
ALTER TABLE "book_order" ADD CONSTRAINT "book_order_checkout_session_id_unique" UNIQUE("checkout_session_id");