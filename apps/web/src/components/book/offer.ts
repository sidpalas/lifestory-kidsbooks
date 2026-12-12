import type { BookFlow, BookFormat } from "@lifestory/core/contracts";

const labels: Record<BookFormat, string> = { paperback: "Paperback", hardcover: "Hardcover" };

export const formatPrice = ({ format, priceCents, currency }: BookFlow["formats"][number]) =>
  `${labels[format]}: ${new Intl.NumberFormat("en-US", { style: "currency", currency }).format(priceCents / 100)}`;

export const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;
export const shippingNote = (faster: number | null) =>
  "Standard US shipping is included." + (faster ? ` Faster shipping costs ${dollars(faster)} extra.` : "");

export const unavailable = "This story is available to preview, but we can’t print it yet.";
