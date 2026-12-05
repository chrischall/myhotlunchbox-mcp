import { describe, expect, it } from 'vitest';
import { annotationProblems, listRegisteredTools, type ListedTool } from '@chrischall/mcp-utils/test';
import { MhlbClient } from '../src/client.js';
import { registerAccountTools } from '../src/tools/account.js';
import { registerStudentTools } from '../src/tools/students.js';
import { registerCalendarTools } from '../src/tools/calendar.js';
import { registerOrderTools } from '../src/tools/orders.js';
import { registerBillingTools } from '../src/tools/billing.js';
import { registerCheckoutTools } from '../src/tools/checkout.js';
import { registerReportTools } from '../src/tools/reports.js';
import { registerHealthcheckTools } from '../src/tools/health.js';
import { EXPECTED_TOOLS } from './index.test.js';
import { testConfig } from './helpers.js';

/**
 * The fleet annotation invariants (mcp-utils' annotationProblems), read off the
 * LISTED tools — what a client sees — rather than a hand-kept table.
 */
async function listed(): Promise<ListedTool[]> {
  const client = new MhlbClient(testConfig(), (async () => {
    throw new Error('no network in annotation test');
  }) as unknown as typeof fetch);
  return listRegisteredTools(
    [
      registerAccountTools,
      registerStudentTools,
      registerCalendarTools,
      registerOrderTools,
      registerBillingTools,
      registerCheckoutTools,
      registerReportTools,
      registerHealthcheckTools,
    ].map((register) => (server: Parameters<typeof registerAccountTools>[0]) => register(server, client)),
  );
}

const annotationsOf = async (name: string) => (await listed()).find((t) => t.name === name)?.annotations;

describe('tool annotations', () => {
  it('covers the full roster (a meta-test that silently drops tools is worse than none)', async () => {
    expect((await listed()).map((t) => t.name).sort()).toEqual(EXPECTED_TOOLS);
  });

  it('meets the fleet annotation rules on every tool', async () => {
    expect(annotationProblems(await listed())).toEqual([]);
  });

  it('marks mhlb_session_reset local-only: it clears the token cache and never touches the network', async () => {
    expect(await annotationsOf('mhlb_session_reset')).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: false,
    });
  });

  it('pins the destructive set (growing it should be a decision, not a side effect)', async () => {
    const destructive = (await listed())
      .filter((t) => t.annotations?.readOnlyHint === false && t.annotations?.destructiveHint === true)
      .map((t) => t.name)
      .sort();
    expect(destructive).toEqual([
      'mhlb_apply_gift_card',
      'mhlb_checkout',
      'mhlb_delete_order',
      'mhlb_delete_student',
      'mhlb_set_subscription_enabled',
      'mhlb_unsubscribe_order',
    ]);
  });
});
