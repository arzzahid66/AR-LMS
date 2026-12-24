/**
 * What was already paid on a challan before this receipt, in paisa (reversals count back).
 * `payments` is the challan's history, oldest first, as the API lists it.
 */
export function paidBefore(payments: readonly { payment_id: string; amount_minor: number }[], paymentId: string): number {
  const at = payments.findIndex((p) => p.payment_id === paymentId);
  return payments.slice(0, Math.max(at, 0)).reduce((sum, p) => sum + p.amount_minor, 0);
}
