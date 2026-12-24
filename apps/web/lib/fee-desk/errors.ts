// The fees module's plain-English refusals (403 / 409 / 422) as friendly messages.
import type { MessageKey } from "@/messages/en";

const KNOWN: Record<string, MessageKey> = {
  "amount is more than the balance": "fd.err.overBalance",
  "this request key was already used for a different payment": "fd.err.keyUsed",
  "a bank payment needs a reference": "fd.err.reference",
  "this payment is already reversed": "fd.err.alreadyReversed",
  "a reversal cannot be reversed; collect the payment again": "fd.err.reverseReversal",
  "challan is already void": "fd.err.alreadyVoid",
  "only an unpaid challan can be voided; reverse its payments first": "fd.err.voidPaid",
  "no fees are set for this class": "fd.err.noFees",
  "month is outside the current session": "fd.err.outsideSession",
  "due date is before the issue date": "fd.err.dueDate",
  "no current academic session is set": "fd.err.noSession",
  "the session is longer than 24 months; correct its dates": "fd.err.sessionLong",
  "a fee head with this name already exists": "fd.err.headExists",
  "another discount of this fee head already covers these months": "fd.err.discountOverlap",
  "you cannot decide your own request": "fd.err.ownRequest",
  "this discount is already approved": "fd.err.discountChanged",
  "this discount is already rejected": "fd.err.discountChanged",
  "this discount is already ended": "fd.err.discountChanged",
  "a discount that is rejected cannot be ended": "fd.err.discountChanged",
  "a discount that is ended cannot be ended": "fd.err.discountChanged",
  "an extra head must be active, not monthly and have a fee for this class": "fd.err.extraHead",
};

export function feeErrorKey(detail: string): MessageKey | null {
  return KNOWN[detail.trim().toLowerCase()] ?? null;
}
