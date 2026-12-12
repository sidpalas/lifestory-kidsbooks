CREATE TABLE "coupon" (
	"code" text PRIMARY KEY NOT NULL,
	"price_cents" integer NOT NULL,
	"max_uses" integer NOT NULL,
	"disabled" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "book_order" ADD COLUMN "coupon_code" text;--> statement-breakpoint
ALTER TABLE "book_order" ADD COLUMN "shipping_cents" integer;--> statement-breakpoint
ALTER TABLE "book_order" ADD CONSTRAINT "book_order_coupon_code_coupon_code_fk" FOREIGN KEY ("coupon_code") REFERENCES "public"."coupon"("code") ON DELETE no action ON UPDATE no action;