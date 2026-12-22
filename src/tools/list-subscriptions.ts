import * as z from 'zod';

import { MesubApiError } from '../mesub/errors.js';
import { SUBSCRIPTION_BUCKETS } from '../mesub/schemas.js';
import { DATA_NOTICE, plural } from '../text.js';
import { MAX_DAYS, planFilter, projectInput, searchInput } from './inputs.js';
import { subscriptionRowOut, subscriptionRowOutput } from './shapes.js';
import { snake } from './snake.js';
import { defineTool } from './tool.js';

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;
export const MAX_PAGE = 10_000;

export const listSubscriptions = defineTool({
    name: 'list_subscriptions',
    title: 'List the subscriptions',
    description:
        "List the subscriptions to the project's plans, the most urgent first, a page at a " +
        'time: who pays for which plan, where each one stands, whether it has access and ' +
        'when it is charged next. Use it to find the subscribers who are late on a payment ' +
        '(`status: "late"`), those Mesub stopped charging (`"stopped"`), those who ' +
        'cancelled, or the new ones, and to look a subscriber up by wallet or external id. ' +
        'It also returns how many subscriptions are in each of those groups and what they ' +
        'bring a month. A row with `blocked_since` set has its charges blocked by the ' +
        "plan's setup or by Mesub, not by a late subscriber: `blocked_reason` says what " +
        'to fix. A stopped row says why in `stop_reason`. For one subscription with every ' +
        'charge it ran use ' +
        '`get_subscription`. To ask whether one customer has access use `check_access`. ' +
        'Changes nothing.',
    inputSchema: z.strictObject({
        project: projectInput('any'),
        plan_id: planFilter,
        status: z
            .enum(SUBSCRIPTION_BUCKETS)
            .optional()
            .describe(
                'Which ones: `all` (when left out), `active`, `trialing` (in a free trial, ' +
                    'nothing paid yet), `late` (a payment missed, still ' +
                    'retried), `stopped` (no longer charged: `stop_reason` says why), ' +
                    '`cancelled`, or `new` (subscribed within `days`).',
            ),
        q: searchInput(
            "Part of a wallet address, the start of the merchant's own id for the customer " +
                '(`external_id`), or a subscription id. Not a name nor an email: no tool ' +
                'searches those.',
        ).optional(),
        days: z
            .number()
            .int()
            .min(1)
            .max(MAX_DAYS)
            .optional()
            .describe('How many days back `new` reaches. 30 when left out.'),
        page: z.number().int().min(1).max(MAX_PAGE).default(1).describe('The page, from 1.'),
        limit: z
            .number()
            .int()
            .min(1)
            .max(MAX_PAGE_SIZE)
            .default(DEFAULT_PAGE_SIZE)
            .describe(`Subscriptions a page, ${MAX_PAGE_SIZE} at most.`),
    }),
    outputSchema: z.object({
        subscriptions: z.array(subscriptionRowOutput),
        page: z.number(),
        limit: z.number(),
        total: z.number().describe('Subscriptions matching, over every page.'),
        has_more: z.boolean(),
        next_page: z
            .number()
            .nullable()
            .describe('The `page` to ask for next. Null: this is the last.'),
        counts: z
            .object({
                all: z.number(),
                active: z.number(),
                late: z.number(),
                stopped: z.number(),
                cancelled: z.number(),
                new: z.number(),
                trialing: z.number().nullable().describe('Null: this Mesub does not say.'),
            })
            .describe('How many subscriptions each `status` holds, whatever was asked.'),
        monthly_usd: z
            .string()
            .describe(
                'What the charged subscriptions bring a month, in dollars. TRIALING ones bring ' +
                    'nothing yet.',
            ),
        late_monthly_usd: z.string().describe('The part of it that is late.'),
        stopped_monthly_usd: z
            .string()
            .describe('What the stopped ones brought a month, outside it.'),
    }),
    annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
    },
    handler: async ({ project, plan_id, status, q, days, page, limit }, { mesub, signal }) => {
        const read = (bucket: typeof status) =>
            mesub.subscriptions(
                { plan: plan_id, status: bucket, q, days, page, limit },
                { project, signal },
            );
        let noTrials = false;
        const found = await read(status).catch(async (error: unknown) => {
            const refused = error instanceof MesubApiError && error.status === 400;
            if (status !== 'trialing' || !refused) throw error;
            // The same question without the filter: taken, the filter was what an API older
            // than trials refused, and nobody is in one. Refused too, that refusal is relayed.
            const all = await read(undefined);
            noTrials = true;
            return { ...all, rows: [], total: 0 };
        });
        const more = found.page * found.limit < found.total;
        const blocked = found.rows.filter((row) => row.blockedSince !== null).length;
        const trials = found.rows.filter((row) => row.status === 'TRIALING').length;

        return {
            data: {
                subscriptions: found.rows.map(subscriptionRowOut),
                page: found.page,
                limit: found.limit,
                total: found.total,
                has_more: more,
                next_page: more ? found.page + 1 : null,
                counts: found.counts,
                ...snake({
                    monthlyUsd: found.monthlyUsd,
                    lateMonthlyUsd: found.lateMonthlyUsd,
                    stoppedMonthlyUsd: found.stoppedMonthlyUsd,
                }),
            },
            text:
                `${found.rows.length} of ${plural(found.total, 'subscription')}, page ${found.page}. ` +
                (more ? `More exist: call again with page ${found.page + 1}.` : 'No more pages.') +
                ` In the project: ${found.counts.late} late, ${found.counts.stopped} stopped` +
                `${found.counts.trialing ? `, ${found.counts.trialing} in a free trial` : ''}.` +
                `${noTrials ? ' This Mesub gives no free trial yet: nobody is in one.' : ''}` +
                `${trials === 0 ? '' : ` On this page: ${trials} in a free trial, nothing paid yet.`}` +
                `${blocked === 0 ? '' : ` On this page: ${blocked} with charges blocked, not by the subscriber: see \`blocked_reason\`.`} ` +
                DATA_NOTICE,
        };
    },
});
