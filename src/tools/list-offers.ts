import * as z from 'zod';

import { ACCESS_KINDS, OFFER_STATUSES, type Offer } from '../mesub/schemas.js';
import { DATA_NOTICE, plural, tally } from '../text.js';
import { projectInput } from './inputs.js';
import { capped, fit, MAX_LIST_ITEMS } from './limits.js';
import { displayAmount } from './money.js';
import { state } from './shapes.js';
import { defineTool } from './tool.js';

/** The mint of a CAIP-19 asset id, or the id itself for SOL and anything else. */
const mintOf = (assetId: string) =>
    /\/token:([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(assetId)?.[1] ?? assetId;

function offerOut(offer: Offer) {
    return {
        id: offer.id,
        name: offer.name,
        description: offer.description,
        status: offer.status,
        access_slug: offer.access.slug,
        access_name: offer.access.name,
        token: offer.token,
        amount: offer.amount,
        amount_display: displayAmount(offer.amount, offer.decimals, {
            symbol: offer.token,
            mint: mintOf(offer.assetId),
        }),
        access_kind: offer.accessKind,
        access_days: offer.accessDays,
        payout_address: offer.payoutAddress,
        stops_with_plans: offer.stopsWithPlans,
        created_at: offer.createdAt,
    };
}

export const listOffers = defineTool({
    name: 'list_offers',
    title: 'List the one-time offers',
    description:
        'List what the project sells once, newest first, whatever their state: a lifetime ' +
        'access or a pass of some days, its price and token, and the access slug it grants. ' +
        'A paid purchase grants that slug as a subscription to one of its plans does. For how ' +
        'plans and offers share a slug use `list_accesses`; for subscription plans ' +
        '`list_plans`. Quote `amount_display`, never convert `amount`. Changes nothing.',
    inputSchema: z.strictObject({ project: projectInput('one') }),
    outputSchema: z.object({
        offers: z.array(
            z.object({
                id: z.string(),
                name: z.string(),
                description: z.string().nullable(),
                status: state(OFFER_STATUSES, 'STOPPED: its plans stopped, it sells no more.'),
                access_slug: z.string().describe('What `check_access` asks about.'),
                access_name: z.string(),
                token: z.string().nullable(),
                amount: z.string().describe('In the smallest unit of the token.'),
                amount_display: z.string(),
                access_kind: state(ACCESS_KINDS),
                access_days: z.number().nullable().describe("A pass's days; null on a lifetime."),
                payout_address: z.string().describe('The wallet a sale pays.'),
                stops_with_plans: z
                    .boolean()
                    .describe('It stops selling when the plans of its access stop.'),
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
        const all = await mesub.offers({ project, signal });
        const { kept, truncated } = capped(all, MAX_LIST_ITEMS);
        const offers = kept.map(offerOut);
        const data = { offers, total: all.length, truncated };
        data.truncated = fit(data, offers) || truncated;

        return {
            data,
            text:
                all.length === 0
                    ? 'The project sells no one-time offer.'
                    : `${plural(all.length, 'offer')}: ${tally(
                          all.map((offer) => offer.status),
                          OFFER_STATUSES,
                      )}.` +
                      (data.truncated ? ` Only the newest ${offers.length} are returned.` : '') +
                      ` ${DATA_NOTICE}`,
        };
    },
});
