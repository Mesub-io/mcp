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
        aliases: access.aliases.slice(0, MAX_NESTED_ITEMS),
        plans: access.plans.slice(0, MAX_NESTED_ITEMS).map((plan) => ({
            id: plan.id,
            slug: plan.slug,
            name: plan.name,
            status: plan.status,
            fixed: plan.fixed,
            fixed_reason: plan.fixedReason,
        })),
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
        'Changes nothing. To merge accesses, take a plan out or rename one, ask the merchant ' +
        'then use `prepare_access_change`, with the ids this returns. To create an access or ' +
        "put a plan in, explain the change (every subscriber of a plan put in gets the access's " +
        'slug) and send the merchant to the Access page in the dashboard. Nobody sets a slug.',
    inputSchema: z.strictObject({ project: projectInput('one') }),
    outputSchema: z.object({
        accesses: z.array(
            z.object({
                id: z.string(),
                slug: z.string(),
                name: z.string(),
                aliases: z
                    .array(z.string())
                    .describe('Slugs merged into it: `check_access` answers them for it.'),
                plans: z.array(
                    z.object({
                        id: z.string(),
                        slug: z.string().nullable(),
                        name: z.string().nullable(),
                        status: state(PLAN_STATUSES),
                        fixed: z
                            .boolean()
                            .nullable()
                            .describe('It cannot be taken out of the access. Null: not said.'),
                        fixed_reason: z
                            .string()
                            .nullable()
                            .describe(
                                '`gives_slug`: the access wears its slug. `alone`: it and its ' +
                                    'linked items are all the access holds.',
                            ),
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
                    access.aliases.length > MAX_NESTED_ITEMS ||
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
