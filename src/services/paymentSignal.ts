/**
 * The engine's word that a payment has just settled, one way or the other.
 *
 * It carries nothing about the payment: whoever listens reads the wallet, as
 * it would have at its next poll, only sooner. So a missed signal costs a
 * second or two, and one too many costs a read.
 */
const listeners = new Set<() => void>();

/** The engine events that mean a payment has settled. */
const SETTLES = new Set(['payment:received', 'payment:sent', 'payment:failed']);

export const settlesPayment = (phase: string) => SETTLES.has(phase);

/** Tells every listener that a payment has settled. */
export function signalPayment() {
  listeners.forEach(listener => listener());
}

/** Calls `listener` each time a payment settles. */
export function subscribePayments(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
