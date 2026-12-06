import * as z from 'zod';

import { OFFER_STATUSES, PLAN_STATUSES, type AgentAccess } from '../mesub/schemas.js';
import { DATA_NOTICE, plural } from '../text.js';
import { projectInput } from './inputs.js';
import { capped, fit, MAX_LIST_ITEMS, MAX_NESTED_ITEMS } from './limits.js';
import { state } from './shapes.js';
import { defineTool } from './tool.js';

function accessOut(access: AgentAccess) {
    return {
        id: access.id,
        slug: access.slug,
        name: access.name,
        plans: access.plans.slice(0, MAX_NESTED_ITEMS),
        offers: access.offers.slice(0, MAX_NESTED_ITEMS),
        slug_fixed: access.slugFixed,
        created_at: access.createdAt,
    };
}

export const listAccesses = defineTool({
    name: 'list_accesses',
    title: 'List the accesses',
    description:
        'List what the project gives its customers, by slug: each access with the ' +
        'subscription plans and one-time offers that grant it, oldest first. A customer has ' +
        'the slug through any of them, and `check_access` asks about it. Use it to see how ' +
        'plans and offers are grouped; for prices use `list_offers` or `list_plans`. ' +
        'Changes nothing.',
    inputSchema: z.strictObject({ project: projectInput('one') }),
    outputSchema: z.object({
        accesses: z.array(
            z.object({
                id: z.string(),
                slug: z.string(),
                name: z.string(),
                plans: z.array(
                    z.object({
                        id: z.string(),
                        slug: z.string().nullable(),
                        name: z.string().nullable(),
                        status: state(PLAN_STATUSES),
                    }),
                ),
                offers: z.array(
                    z.object({ id: z.string(), name: z.string(), status: state(OFFER_STATUSES) }),
                ),
                slug_fixed: z
                    .boolean()
                    .describe('A customer holds it: the slug no longer changes.'),
                created_at: z.string(),
            }),
        ),
        total: z.number(),
        truncated: z.boolean(),
    }),
    annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
    },
    handler: async ({ project }, { mesub, signal }) => {
        const all = await mesub.accesses({ project, signal });
        const { kept, truncated } = capped(all, MAX_LIST_ITEMS);
        const accesses = kept.map(accessOut);
        const data = { accesses, total: all.length, truncated };
        data.truncated =
            fit(data, accesses) ||
            truncated ||
            all.some(
                (access) =>
                    access.plans.length > MAX_NESTED_ITEMS ||
                    access.offers.length > MAX_NESTED_ITEMS,
            );

        return {
            data,
            text:
                all.length === 0
                    ? 'The project has no access yet.'
                    : `${plural(all.length, 'access', 'accesses')}, granted by ` +
                      `${plural(
                          all.reduce((sum, access) => sum + access.plans.length, 0),
                          'plan',
                      )} and ` +
                      `${plural(
                          all.reduce((sum, access) => sum + access.offers.length, 0),
                          'offer',
                      )}.` +
                      (data.truncated ? ' Some were left out.' : '') +
                      ` ${DATA_NOTICE}`,
        };
    },
});
