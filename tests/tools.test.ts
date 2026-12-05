import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONFIRM_FLOW_SENTENCE } from '@chrischall/mcp-utils';
import { createTestHarness, parseToolResult, type TestHarness, type TestHarnessOptions } from '@chrischall/mcp-utils/test';
import { MhlbClient } from '../src/client.js';
import { registerAccountTools } from '../src/tools/account.js';
import { registerStudentTools } from '../src/tools/students.js';
import { registerCalendarTools } from '../src/tools/calendar.js';
import { registerOrderTools } from '../src/tools/orders.js';
import { registerBillingTools } from '../src/tools/billing.js';
import { registerCheckoutTools } from '../src/tools/checkout.js';
import { registerReportTools } from '../src/tools/reports.js';
import { jsonResponse, testConfig, tokenHandler } from './helpers.js';

const ALL_REGISTRARS = [
  registerAccountTools,
  registerStudentTools,
  registerCalendarTools,
  registerOrderTools,
  registerBillingTools,
  registerCheckoutTools,
  registerReportTools,
];

/** Harness whose fetch is a spy, so "did this touch the network?" is assertable. */
async function harnessWithSpy(apiBody: unknown = { ok: true }, options?: TestHarnessOptions) {
  const fetchSpy = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = String(input);
    const token = tokenHandler()(url);
    if (token) return token;
    return jsonResponse(apiBody);
  });
  const client = new MhlbClient(testConfig(), fetchSpy as unknown as typeof fetch);
  const harness = await createTestHarness((server) => {
    for (const register of ALL_REGISTRARS) register(server, client);
  }, options);
  return { harness, fetchSpy };
}

/** Every mutating tool, with the minimum arguments needed to reach the gate. */
const WRITE_TOOLS: Array<[string, Record<string, unknown>]> = [
  ['mhlb_create_student', { student: { firstName: 'Test' } }],
  ['mhlb_update_student', { student: { id: 1 } }],
  ['mhlb_delete_student', { studentId: 1 }],
  ['mhlb_create_order', { order: { eventId: 1 } }],
  ['mhlb_update_order', { order: { orderId: 1 } }],
  ['mhlb_delete_order', { orderId: 1, eventDate: '2026-09-14', studentId: 2 }],
  ['mhlb_set_subscription_enabled', { enabled: true }],
  ['mhlb_unsubscribe_order', { orderId: 1, eventDate: '2026-09-14', studentId: 2 }],
  ['mhlb_apply_gift_card', { code: 'GC-1' }],
  ['mhlb_apply_coupon', { code: 'SAVE10' }],
  ['mhlb_remove_coupon', {}],
  ['mhlb_init_checkout', { orderIds: [1] }],
  ['mhlb_checkout', { orderIds: [1], expectedTotal: 10 }],
];

type PhaseOne = {
  status: string;
  dispatched: boolean;
  confirmToken: string;
  preview: { action: string; method: string; path: string; willSend?: unknown; willSendQuery?: unknown; notes: string[] };
};

/** Phase 1 then phase 2 with the returned token — the token-flow equivalent of the old `confirm: true`. */
async function callConfirmed(harness: TestHarness, name: string, args: Record<string, unknown>) {
  const first = parseToolResult<PhaseOne>(await harness.callTool(name, args));
  expect(first.status).toBe('confirmation-required');
  return harness.callTool(name, { ...args, confirmToken: first.confirmToken });
}

const ENV_KEYS = ['MCP_CONFIRM_MODE', 'MCP_CONFIRM_TTL_SECONDS', 'MCP_CONFIRM_SECRET'] as const;
let savedEnv: Record<string, string | undefined> = {};
beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

describe('confirmation gating', () => {
  it.each(WRITE_TOOLS)('%s phase 1 returns a preview and a token, and makes no network call', async (name, args) => {
    const { harness, fetchSpy } = await harnessWithSpy();
    try {
      const body = parseToolResult<PhaseOne>(await harness.callTool(name, args));

      expect(body.status).toBe('confirmation-required');
      expect(body.dispatched).toBe(false);
      expect(typeof body.confirmToken).toBe('string');
      expect(body.preview.method).toBe('POST');
      expect(body.preview.path).toMatch(/^\//);
      expect(body.preview.notes[0]).toBe('Nothing has been sent yet.');
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      await harness.close();
    }
  });

  it.each(WRITE_TOOLS)('%s phase 2 with the token writes exactly once', async (name, args) => {
    const { harness, fetchSpy } = await harnessWithSpy();
    try {
      const first = parseToolResult<PhaseOne>(await harness.callTool(name, args));
      expect(fetchSpy).not.toHaveBeenCalled();
      const result = await harness.callTool(name, { ...args, confirmToken: first.confirmToken });
      expect(result.isError).toBeFalsy();
      const writes = fetchSpy.mock.calls.filter((c) => String(c[0]).includes(first.preview.path));
      expect(writes).toHaveLength(1);
    } finally {
      await harness.close();
    }
  });

  it('no longer accepts confirm: true as a way past the gate', async () => {
    const { harness, fetchSpy } = await harnessWithSpy();
    try {
      const body = parseToolResult<PhaseOne>(await harness.callTool('mhlb_remove_coupon', { confirm: true }));
      expect(body.status).toBe('confirmation-required');
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      await harness.close();
    }
  });

  it('every write tool description carries the shared CONFIRM_FLOW_SENTENCE', async () => {
    const { harness } = await harnessWithSpy();
    try {
      const { tools } = await harness.client.listTools();
      const names = new Set(WRITE_TOOLS.map(([name]) => name));
      const writes = tools.filter((t) => names.has(t.name));
      expect(writes).toHaveLength(names.size);
      for (const t of writes) expect(t.description).toContain(CONFIRM_FLOW_SENTENCE);
    } finally {
      await harness.close();
    }
  });

  it('previews query-only writes under willSendQuery and binds the query', async () => {
    const { harness, fetchSpy } = await harnessWithSpy();
    try {
      const first = parseToolResult<PhaseOne>(await harness.callTool('mhlb_apply_coupon', { code: 'SAVE10' }));
      expect(first.preview).toMatchObject({ method: 'POST', path: '/parent/applyCoupon', willSendQuery: { couponCode: 'SAVE10' } });
      expect(first.preview.willSend).toBeUndefined();
      const changed = await harness.callTool('mhlb_apply_coupon', { code: 'SAVE20', confirmToken: first.confirmToken });
      expect(changed.isError).toBe(true);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      await harness.close();
    }
  });

  it('refuses a replayed token with TOKEN_REUSED and does not write again', async () => {
    const { harness, fetchSpy } = await harnessWithSpy();
    try {
      const args = { studentId: 5 };
      const first = parseToolResult<PhaseOne>(await harness.callTool('mhlb_delete_student', args));
      await harness.callTool('mhlb_delete_student', { ...args, confirmToken: first.confirmToken });
      expect(fetchSpy.mock.calls.filter((c) => String(c[0]).includes('/parent/deleteChild'))).toHaveLength(1);

      const replay = await harness.callTool('mhlb_delete_student', { ...args, confirmToken: first.confirmToken });
      expect(replay.isError).toBe(true);
      expect(parseToolResult<{ error: string }>(replay).error).toBe('TOKEN_REUSED');
      expect(fetchSpy.mock.calls.filter((c) => String(c[0]).includes('/parent/deleteChild'))).toHaveLength(1);
    } finally {
      await harness.close();
    }
  });

  it('refuses a token minted for a different account, even under a shared MCP_CONFIRM_SECRET', async () => {
    // Two children of one host share MCP_CONFIRM_SECRET. A checkout approved
    // for one parent must not verify for another parent paying the same
    // orderIds — the account the write runs as is part of what was approved.
    process.env.MCP_CONFIRM_SECRET = 'shared-secret-for-every-child-0123456789';
    const spyFor = () =>
      vi.fn(async (input: RequestInfo | URL) => tokenHandler()(String(input)) ?? jsonResponse({ ok: true }));
    const harnessFor = async (username: string, spy: ReturnType<typeof spyFor>) => {
      const client = new MhlbClient(testConfig({ username }), spy as unknown as typeof fetch);
      return createTestHarness((server) => {
        for (const register of ALL_REGISTRARS) register(server, client);
      });
    };
    const args = { orderIds: [1], expectedTotal: 10, idempotencyKey: 'k-1' };
    const spyA = spyFor();
    const spyB = spyFor();
    const a = await harnessFor('parent-a@example.com', spyA);
    const b = await harnessFor('parent-b@example.com', spyB);
    try {
      const first = parseToolResult<PhaseOne>(await a.callTool('mhlb_checkout', args));
      const crossed = await b.callTool('mhlb_checkout', { ...args, confirmToken: first.confirmToken });
      expect(crossed.isError).toBe(true);
      expect(spyB).not.toHaveBeenCalled();

      // Same account (case/whitespace aside) still verifies.
      const c = await harnessFor('  Parent-A@Example.com ', spyFor());
      try {
        const ok = await c.callTool('mhlb_checkout', { ...args, confirmToken: first.confirmToken });
        expect(ok.isError).toBeFalsy();
      } finally {
        await c.close();
      }
    } finally {
      await a.close();
      await b.close();
    }
  });

  it('refuses a token when an argument changed between the phases (DRAFT_CHANGED)', async () => {
    const { harness, fetchSpy } = await harnessWithSpy();
    try {
      const first = parseToolResult<PhaseOne>(
        await harness.callTool('mhlb_checkout', { orderIds: [1], expectedTotal: 10 }),
      );
      const changed = await harness.callTool('mhlb_checkout', {
        orderIds: [1],
        expectedTotal: 10,
        couponCode: 'ADDED-LATER',
        confirmToken: first.confirmToken,
      });
      expect(changed.isError).toBe(true);
      expect(parseToolResult<{ error: string }>(changed).error).toBe('DRAFT_CHANGED');
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      await harness.close();
    }
  });

  it('writes when a client that can be prompted accepts', async () => {
    const { harness, fetchSpy } = await harnessWithSpy({ ok: true }, {
      elicitation: async () => ({ action: 'accept', content: { confirmed: true } }),
    });
    try {
      const result = await harness.callTool('mhlb_apply_coupon', { code: 'SAVE10' });
      expect(result.isError).toBeFalsy();
      expect(fetchSpy.mock.calls.filter((c) => String(c[0]).includes('/parent/applyCoupon'))).toHaveLength(1);
    } finally {
      await harness.close();
    }
  });

  it('does not write when a client that can be prompted declines', async () => {
    const { harness, fetchSpy } = await harnessWithSpy({ ok: true }, {
      elicitation: async () => ({ action: 'decline' }),
    });
    try {
      await harness.callTool('mhlb_apply_coupon', { code: 'SAVE10' });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      await harness.close();
    }
  });

  it('refuses writes on a client that cannot be prompted when MCP_CONFIRM_MODE=refuse', async () => {
    process.env.MCP_CONFIRM_MODE = 'refuse';
    const { harness, fetchSpy } = await harnessWithSpy();
    try {
      const body = parseToolResult<{ reason: string; dispatched: boolean }>(
        await harness.callTool('mhlb_set_subscription_enabled', { enabled: true }),
      );
      expect(body.reason).toBe('confirmation-unsupported');
      expect(body.dispatched).toBe(false);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      await harness.close();
    }
  });
});

describe('read tools', () => {
  it('mhlb_whoami returns the account claims', async () => {
    const { harness } = await harnessWithSpy({ sub: 42, name: 'Test Parent', students_count: 2 });
    try {
      const body = parseToolResult<{ sub: number; students_count: number }>(
        await harness.callTool('mhlb_whoami'),
      );
      expect(body).toMatchObject({ sub: 42, students_count: 2 });
    } finally {
      await harness.close();
    }
  });

  it('mhlb_list_students hits /parent/childrenInfo', async () => {
    const { harness, fetchSpy } = await harnessWithSpy([{ id: 1, firstName: 'Finn' }]);
    try {
      await harness.callTool('mhlb_list_students');
      const urls = fetchSpy.mock.calls.map((c) => String(c[0]));
      expect(urls.some((u) => u.endsWith('/api/parent/childrenInfo'))).toBe(true);
    } finally {
      await harness.close();
    }
  });

  it('mhlb_get_calendar posts the date range', async () => {
    const { harness, fetchSpy } = await harnessWithSpy({ days: [] });
    try {
      await harness.callTool('mhlb_get_calendar', { startDate: '2026-09-01', endDate: '2026-09-30' });
      const call = fetchSpy.mock.calls.find((c) => String(c[0]).includes('/calendar/studentSchoolData'));
      // `start`/`end`, not `startDate`/`endDate`: the wrong names return 200
      // with an empty events array rather than an error.
      expect(JSON.parse(String((call?.[1] as RequestInit).body))).toEqual({
        start: '2026-09-01',
        end: '2026-09-30',
      });
    } finally {
      await harness.close();
    }
  });

  it('mhlb_get_cart drops unset filters from the query string', async () => {
    const { harness, fetchSpy } = await harnessWithSpy([]);
    try {
      await harness.callTool('mhlb_get_cart', { studentId: 7 });
      const url = fetchSpy.mock.calls.map((c) => String(c[0])).find((u) => u.includes('/event/shoppingCart'));
      expect(url).toContain('selectedStudentId=7');
      expect(url).not.toContain('orderStatus');
      expect(url).not.toContain('undefined');
    } finally {
      await harness.close();
    }
  });

  it('mhlb_session_reset clears the session without touching the network', async () => {
    const { harness, fetchSpy } = await harnessWithSpy();
    try {
      const body = parseToolResult<{ reset: boolean }>(await harness.callTool('mhlb_session_reset'));
      expect(body.reset).toBe(true);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      await harness.close();
    }
  });
});

describe('checkout safety', () => {
  it('sends the payload shape the site sends, with explicit nulls', async () => {
    const { harness, fetchSpy } = await harnessWithSpy({ receiptId: 9 });
    try {
      await callConfirmed(harness, 'mhlb_checkout', { orderIds: [11, 12], expectedTotal: 42.5 });
      const call = fetchSpy.mock.calls.find((c) => String(c[0]).includes('/payment/checkout'));
      const body = JSON.parse(String((call?.[1] as RequestInit).body)) as Record<string, unknown>;
      expect(body.orderIds).toEqual([11, 12]);
      // The site sends these keys explicitly rather than omitting them.
      expect(body).toHaveProperty('checkoutType', null);
      expect(body).toHaveProperty('couponCode', null);
      expect(body).toHaveProperty('giftCardCode', null);
      expect(body).toHaveProperty('schoolDonations', null);
      // Never a stripeToken: only Stripe.js in a browser can mint one.
      expect(body).not.toHaveProperty('stripeToken');
      expect(String(body.idempotencyKey)).toMatch(/^[0-9a-f-]{36}-\d+$/);
    } finally {
      await harness.close();
    }
  });

  it('reuses a caller-supplied idempotency key so a retry is not a second charge', async () => {
    const { harness, fetchSpy } = await harnessWithSpy({ receiptId: 9 });
    try {
      const key = 'fixed-key-1';
      for (let i = 0; i < 2; i += 1) {
        await callConfirmed(harness, 'mhlb_checkout', {
          orderIds: [11],
          expectedTotal: 1,
          idempotencyKey: key,
        });
      }
      const sent = fetchSpy.mock.calls
        .filter((c) => String(c[0]).includes('/payment/checkout'))
        .map((c) => JSON.parse(String((c[1] as RequestInit).body)).idempotencyKey);
      expect(sent).toEqual([key, key]);
    } finally {
      await harness.close();
    }
  });

  it('nests the upstream response so a non-object body is not mangled', async () => {
    // The checkout response shape is unverified. Spreading it would turn a
    // string or array into indexed keys and lose it.
    const { harness } = await harnessWithSpy('receipt-12345');
    try {
      const body = parseToolResult<{ result: unknown; expectedTotal: number }>(
        await callConfirmed(harness, 'mhlb_checkout', { orderIds: [1], expectedTotal: 4 }),
      );
      expect(body.result).toBe('receipt-12345');
      expect(body.expectedTotal).toBe(4);
    } finally {
      await harness.close();
    }
  });

  it('does not let our own fields shadow same-named server fields', async () => {
    const { harness } = await harnessWithSpy({ idempotencyKey: 'SERVER-KEY', expectedTotal: 999 });
    try {
      const body = parseToolResult<{
        result: { idempotencyKey: string; expectedTotal: number };
        idempotencyKey: string;
        expectedTotal: number;
      }>(await callConfirmed(harness, 'mhlb_checkout', { orderIds: [1], expectedTotal: 4 }));

      expect(body.result.idempotencyKey).toBe('SERVER-KEY');
      expect(body.result.expectedTotal).toBe(999);
      expect(body.idempotencyKey).not.toBe('SERVER-KEY');
      expect(body.expectedTotal).toBe(4);
    } finally {
      await harness.close();
    }
  });

  it.each([
    [
      'a network failure',
      () => {
        throw new TypeError('fetch failed');
      },
    ],
    ['a 5xx', () => new Response('upstream down', { status: 502 })],
  ])('hands back the idempotency key when the charge fails with %s', async (_label, failure) => {
    // The charge may have gone through before the failure. Without the key the
    // model cannot "reuse the SAME key", so its retry would mint a new one and
    // the server would treat it as a second charge.
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      const token = tokenHandler()(url);
      if (token) return token;
      return failure();
    });
    const client = new MhlbClient(testConfig(), fetchSpy as unknown as typeof fetch);
    const harness = await createTestHarness((server) => {
      for (const register of ALL_REGISTRARS) register(server, client);
    });
    try {
      const result = await callConfirmed(harness, 'mhlb_checkout', { orderIds: [1], expectedTotal: 4 });
      expect(result.isError).toBe(true);
      const call = fetchSpy.mock.calls.find((c) => String(c[0]).includes('/payment/checkout'));
      const sentKey = String(JSON.parse(String((call?.[1] as RequestInit).body)).idempotencyKey);
      const text = JSON.stringify(result.content);
      expect(text).toContain(`idempotencyKey=${sentKey}`);
    } finally {
      await harness.close();
    }
  });

  it('refuses to pay a non-zero total with no orderIds', async () => {
    const { harness, fetchSpy } = await harnessWithSpy();
    try {
      const result = await callConfirmed(harness, 'mhlb_checkout', {
        orderIds: [],
        expectedTotal: 25,
      });
      expect(result.isError).toBe(true);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      await harness.close();
    }
  });

  it('says in the preview that only a saved card can be used', async () => {
    const { harness } = await harnessWithSpy();
    try {
      const body = parseToolResult<PhaseOne>(
        await harness.callTool('mhlb_checkout', { orderIds: [1], expectedTotal: 5 }),
      );
      expect(body.preview.notes.join(' ')).toMatch(/already saved on the account/i);
      expect(body.preview.notes.join(' ')).toMatch(/Idempotency key/i);
    } finally {
      await harness.close();
    }
  });

  it('shows the expected total and the idempotency key that will be sent in the preview', async () => {
    const { harness } = await harnessWithSpy();
    try {
      const withKey = parseToolResult<PhaseOne & { preview: { expectedTotal: number } }>(
        await harness.callTool('mhlb_checkout', { orderIds: [1], expectedTotal: 7, idempotencyKey: 'k-1' }),
      );
      expect(withKey.preview.expectedTotal).toBe(7);
      expect(withKey.preview.willSend).toMatchObject({ orderIds: [1], idempotencyKey: 'k-1' });

      // No key given: one is generated at send time (it cannot be fixed in a
      // preview without changing what the token binds), and the preview says so.
      const noKey = parseToolResult<PhaseOne>(
        await harness.callTool('mhlb_checkout', { orderIds: [1], expectedTotal: 7 }),
      );
      expect(noKey.preview.willSend).toMatchObject({ idempotencyKey: expect.stringMatching(/generated/i) });
    } finally {
      await harness.close();
    }
  });

  it('mhlb_delete_order sends the identifier payload, not the order model', async () => {
    const { harness, fetchSpy } = await harnessWithSpy();
    try {
      await callConfirmed(harness, 'mhlb_delete_order', {
        orderId: 7,
        eventDate: '2026-09-14',
        studentId: 3,
      });
      const call = fetchSpy.mock.calls.find((c) => String(c[0]).includes('/event/deleteOrder'));
      expect(JSON.parse(String((call?.[1] as RequestInit).body))).toEqual({
        orderId: 7,
        eventDate: '2026-09-14',
        studentId: 3,
        isRepeated: false,
        isSubscribed: false,
      });
    } finally {
      await harness.close();
    }
  });

  it('mhlb_unsubscribe_order defaults isSubscribed to true', async () => {
    const { harness, fetchSpy } = await harnessWithSpy();
    try {
      await callConfirmed(harness, 'mhlb_unsubscribe_order', {
        orderId: 7,
        eventDate: '2026-09-14',
        studentId: 3,
      });
      const call = fetchSpy.mock.calls.find((c) => String(c[0]).includes('/event/unsubcribeOrder'));
      expect(JSON.parse(String((call?.[1] as RequestInit).body))).toMatchObject({ isSubscribed: true });
    } finally {
      await harness.close();
    }
  });
});
