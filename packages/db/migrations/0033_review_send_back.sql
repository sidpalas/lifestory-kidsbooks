ALTER TABLE "book_order" ADD COLUMN "refunded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "book_page" ADD COLUMN "review_change" text;