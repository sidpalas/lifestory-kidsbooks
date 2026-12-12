import { checkPhoto, drawPage, drawSample, drawLikenessSheet, makeBook, releaseBook } from "./photo-books.ts";
import { submitPrint } from "./print-order.ts";
import { renderProof } from "./render-proof.ts";
import { makeScreenCopies } from "./screen-copies.ts";
import { sweepStorage } from "./sweep-storage.ts";

export * from "./photo-books.ts";
export {
  printView,
  recordPrintUpdate,
  reportFakePrintStatus,
  resendPrint,
  shipmentFrom,
  startPrinting,
  submitPrint,
} from "./print-order.ts";
export { proofObjectKey, renderProof } from "./render-proof.ts";
export { makeScreenCopies, spawnScreenCopies, spawnStoryScreenCopies } from "./screen-copies.ts";
export { sweepStorage } from "./sweep-storage.ts";

/** Every task the worker runs. */
export const tasks = [
  renderProof,
  sweepStorage,
  checkPhoto,
  drawLikenessSheet,
  drawSample,
  drawPage,
  makeBook,
  releaseBook,
  makeScreenCopies,
  submitPrint,
] as const;
