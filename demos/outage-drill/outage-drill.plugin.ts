/**
 * Dub plugin: rehearse a payment-provider outage against your own checkout.
 *
 * While it is loaded, every charge request the browser sends is answered here and never
 * reaches your backend. `outage.start` picks a scenario, `outage.report` scores the checkout.
 *
 * Keep the import type-only. Dub transpiles a .ts plugin into a temporary directory before
 * loading it, so a runtime import of a package or a sibling file does not resolve from there.
 */
import type { DubPlugin, NetworkCallbackDecision, NetworkCallbackRequest } from 'dangerouslyusebrowser';

/** The route your checkout posts charges to. */
const CHARGE_ROUTE = '*/api/payments/charges';

type Step = { status: number; takesMoney?: boolean; retryAfterSeconds?: number };

/** What the provider answers to each attempt at an order. The last step repeats. */
const SCENARIOS: Record<string, Step[]> = {
  // The provider takes the money, the gateway loses the answer, and the retry is rate limited.
  'lost-response': [
    { status: 504, takesMoney: true },
    { status: 429, retryAfterSeconds: 1 },
    { status: 201, takesMoney: true },
  ],
  // The provider never recovers.
  blackout: [{ status: 503 }],
};

type Charge = { id: string; order_id: string; amount_minor: number; currency: string };
type Order = { amount: number; currency: string; statuses: number[]; keys: Set<string>; charges: Charge[] };

function readCharge(req: NetworkCallbackRequest): Omit<Charge, 'id'> {
  const { order_id, amount_minor, currency } = JSON.parse(req.body) as Partial<Charge>;
  if (!order_id) throw new Error('order_id is missing');
  if (!currency) throw new Error('currency is missing');
  if (amount_minor === undefined || !Number.isInteger(amount_minor) || amount_minor <= 0) {
    throw new Error(`amount_minor must be a positive integer, got ${JSON.stringify(amount_minor)}`);
  }
  return { order_id, amount_minor, currency };
}

function headerValue(headers: Record<string, string>, name: string): string | undefined {
  return Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1];
}

/** Problems a customer would notice, each with the change that fixes it. */
function problemsWith(orderId: string, order: Order): string[] {
  const taken = order.charges.reduce((sum, charge) => sum + charge.amount_minor, 0);
  if (order.charges.length > 1) {
    return [
      `${orderId} was charged ${order.charges.length} times: ${taken} ${order.currency} minor units instead of ${order.amount}. ` +
        `Its ${order.statuses.length} attempts carried ${order.keys.size} Idempotency-Key values. ` +
        'Create one key per order and send it on every attempt.',
    ];
  }
  if (order.charges.length === 1 && order.statuses.at(-1)! >= 400) {
    return [
      `${orderId} was charged but the page last saw HTTP ${order.statuses.at(-1)}. ` +
        'Keep retrying with the same Idempotency-Key until the provider confirms.',
    ];
  }
  return [];
}

const plugin: DubPlugin = {
  name: 'outage-drill',
  description: 'Answers payment charges with a scripted provider outage and scores the checkout',
  async setup(dub) {
    let scenario = 'lost-response';
    let orders = new Map<string, Order>();
    let chargesByKey = new Map<string, Charge>();
    let blocked: string[] = [];

    function answer(req: NetworkCallbackRequest): NetworkCallbackDecision {
      const { order_id, amount_minor, currency } = readCharge(req);
      const order: Order = orders.get(order_id) ?? { amount: amount_minor, currency, statuses: [], keys: new Set(), charges: [] };
      // Without a key the provider cannot recognise a retry, so each attempt counts as a new one.
      const key = headerValue(req.requestHeaders, 'idempotency-key') ?? `(no key) ${order_id} ${order.statuses.length}`;
      let charge = chargesByKey.get(key);
      if (charge && charge.order_id !== order_id) {
        throw new Error(`${order_id} reused the Idempotency-Key of ${charge.order_id}, so it would never be charged`);
      }
      const steps = SCENARIOS[scenario]!;
      const step = steps[Math.min(order.statuses.length, steps.length - 1)]!;
      order.statuses.push(step.status);
      order.keys.add(key);
      if (step.takesMoney && !charge) {
        charge = { id: `ch_drill_${chargesByKey.size + 1}`, order_id, amount_minor, currency };
        chargesByKey.set(key, charge);
        order.charges.push(charge);
      }
      orders.set(order_id, order);
      return {
        action: 'mock',
        status: step.status,
        headers: step.retryAfterSeconds ? { 'retry-after': String(step.retryAfterSeconds) } : {},
        json: step.status < 400 ? charge : { error: `outage drill: HTTP ${step.status}` },
      };
    }

    await dub.net.handle(
      CHARGE_ROUTE,
      req => {
        try {
          return answer(req);
        } catch (error) {
          // Dub does not log a handler's exception, so keep the reason for the report.
          blocked.push(`${req.method} ${req.url}: ${error instanceof Error ? error.message : String(error)}`);
          throw error;
        }
      },
      // failOpen defaults to true: a handler that throws would let the charge through to your backend.
      { methods: ['POST'], failOpen: false }
    );

    dub.tool({
      name: 'outage.start',
      description: 'Start a payment outage drill and clear the previous results',
      inputSchema: {
        type: 'object',
        properties: { scenario: { type: 'string', enum: Object.keys(SCENARIOS) } },
        required: ['scenario'],
      },
      run: input => {
        const name = String(input.scenario);
        if (!Object.hasOwn(SCENARIOS, name)) {
          throw new Error(`Unknown scenario "${name}". Use one of: ${Object.keys(SCENARIOS).join(', ')}`);
        }
        scenario = name;
        orders = new Map();
        chargesByKey = new Map();
        blocked = [];
        return { scenario, answers: SCENARIOS[name]!.map(step => step.status) };
      },
    });

    dub.tool({
      name: 'outage.report',
      description: 'Score the checkout: how often each order was charged, and what to fix',
      run: () => {
        const problems = [
          ...[...orders].flatMap(([id, order]) => problemsWith(id, order)),
          ...blocked.map(reason => `Blocked before it reached your backend. ${reason}. Fix the request, then run outage.start again.`),
        ];
        if (orders.size + blocked.length === 0) {
          problems.push(`No charge request matched ${CHARGE_ROUTE}. Place an order, or point CHARGE_ROUTE at your route.`);
        }
        return {
          scenario,
          verdict: problems.length === 0 ? 'pass' : 'fail',
          orders: [...orders].map(([id, order]) => ({
            order: id,
            answers: order.statuses,
            keys: order.keys.size,
            charges: order.charges.length,
          })),
          problems,
        };
      },
    });
  },
};

export default plugin;
