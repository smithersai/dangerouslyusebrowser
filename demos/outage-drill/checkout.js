/**
 * The checkout under test. `keyPer` is the only difference between the two releases:
 *   'attempt'  release 41: a new Idempotency-Key for every attempt.
 *   'order'    release 42: one key per order, sent again on every retry.
 */
window.placeOrder = async (order, { keyPer = 'order', maxAttempts = 4 } = {}) => {
  let key = crypto.randomUUID();
  for (let attempt = 1; ; attempt++) {
    if (keyPer === 'attempt') key = crypto.randomUUID();
    let response;
    try {
      response = await fetch('/api/payments/charges', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': key },
        body: JSON.stringify(order),
      });
    } catch (error) {
      return { paid: false, attempts: attempt, error: error.message };
    }
    if (response.ok) return { paid: true, attempts: attempt };

    const retryable = response.status === 429 || response.status >= 500;
    if (!retryable || attempt >= maxAttempts) return { paid: false, attempts: attempt, error: `HTTP ${response.status}` };
    const seconds = Number(response.headers.get('retry-after')) || 0.1 * 2 ** attempt;
    await new Promise(resolve => setTimeout(resolve, seconds * 1000));
  }
};
