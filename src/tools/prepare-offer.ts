import * as z from 'zod';

import { OFFER_STATUSES, type PreparedOffer } from '../mesub/schemas.js';
import { DATA_NOTICE, known, quoted } from '../text.js';
import { projectInput } from './inputs.js';
import { offerOut, offerOutput } from './list-offers.js';
import { toSmallestUnit } from './money.js';
import { HIDDEN } from './prepare-plan.js';
import { ToolRefusal } from './result.js';
import { actedOn, actedOnOutput } from './shapes.js';
import { defineTool } from './tool.js';

export const MAX_OFFER_NAME_LENGTH = 40;
export const MAX_OFFER_DESCRIPTION_LENGTH = 280;
export const MAX_ACCESS_SLUG_LENGTH = 50;
/** Ten years: a longer pass is a lifetime. */
export const MAX_PASS_DAYS = 3650;

/** The tokens an agent prices an offer in, by symbol, and their decimals: the API's closed list. */
export const OFFER_TOKENS = { SOL: 9, USDC: 6, USDT: 6, PYUSD: 6 } as const;
type OfferToken = keyof typeof OFFER_TOKENS;
const OFFER_TOKEN_SYMBOLS = Object.keys(OFFER_TOKENS) as [OfferToken, ...OfferToken[]];

/** A name a buyer reads, held to the rule the API holds it to. */
export const displayName = (what: string) =>
    z
        .string()
        .min(1)
        .max(MAX_OFFER_NAME_LENGTH)
        .refine((name) => /^[\p{Script=Latin}0-9 .&'-]+$/u.test(name.normalize('NFC')), {
            message: "Letters, digits, spaces and - ' . & only.",
        })
        .refine((name) => name === name.trim() && !name.includes('  '), {
            message: 'No space at either end, and no two spaces in a row.',
        })
        .describe(what);

/** What of the offer Mesub answered is not what was asked: never presented as the one asked for. */
function differences(
    offer: PreparedOffer,
    asked: { token: string; amount: string; kind: string; days: number | null },
): string[] {
    const differs: string[] = [];
    if (offer.amount !== asked.amount) differs.push('price');
    if (offer.token !== asked.token || offer.decimals !== OFFER_TOKENS[asked.token as OfferToken]) {
        differs.push('token');
    }
    if (offer.accessKind !== asked.kind || offer.accessDays !== asked.days) differs.push('kind');
    if (offer.status !== 'PREPARED') differs.push('state');
    return differs;
}

export const prepareOffer = defineTool({
    name: 'prepare_offer',
    title: 'Prepare a one-time offer',
    description:
        'Prepare something the project sells once, for the merchant to review and activate: ' +
        'a lifetime access, or a pass of some days, at one price in one token. Use it when ' +
        'the merchant asks to sell access once, or after `prepare_plan` when they want the ' +
        'plan sold once too. Ask for the name, the price, the token and the kind (lifetime, ' +
        'or a pass and its days), and which access it grants: never guess them. It sells ' +
        'nothing: it waits as PREPARED until the Owner or an Admin opens the link this ' +
        'returns and activates it. Never say it is on sale. No tool edits, archives, deletes ' +
        'or reactivates an offer, or makes a checkout link. It pays the organization wallet: ' +
        'no tool names where an offer pays. It never sets a slug: the access is one that ' +
        'exists, by its slug from `list_accesses`, or a new one whose slug Mesub derives ' +
        'from its name. A prepared offer holds one of the offer places of the tier until it ' +
        'is deleted or archived: Free holds 1 active offer and 30 paid purchases in all, ' +
        'Dev 3 offers and 150 purchases, Business no cap. Repeat the name, the price, the ' +
        'kind and the access to the merchant as the result states them, and give them the link.',
    inputSchema: z
        .strictObject({
            name: displayName(
                `What a buyer reads, 1 to ${MAX_OFFER_NAME_LENGTH} characters: Latin letters, ` +
                    "digits, single spaces and - ' . &. Not another offer's name.",
            ),
            description: z
                .string()
                .max(MAX_OFFER_DESCRIPTION_LENGTH)
                .refine((value) => !HIDDEN.test(value), {
                    message: 'No control or invisible character but a line break.',
                })
                .optional()
                .describe(`What it gives, ${MAX_OFFER_DESCRIPTION_LENGTH} characters at most.`),
            token: z.enum(OFFER_TOKEN_SYMBOLS).describe('What a buyer pays in, by its symbol.'),
            price: z
                .string()
                .max(40)
                .regex(/^(0|[1-9]\d*)(\.\d+)?$/, 'A plain decimal such as "49.99".')
                .describe(
                    'The price as a person writes it, a string: "49.99". Never in the smallest unit.',
                ),
            access_kind: z
                .enum(['LIFETIME', 'PASS'])
                .describe(
                    'LIFETIME never ends. PASS lasts `access_days` days; a rebuy runs after.',
                ),
            access_days: z
                .number()
                .int()
                .min(1)
                .max(MAX_PASS_DAYS)
                .optional()
                .describe(
                    `A pass's days, 1 to ${MAX_PASS_DAYS}. Required on a pass, refused on a lifetime.`,
                ),
            access: z
                .string()
                .min(2)
                .max(MAX_ACCESS_SLUG_LENGTH)
                .regex(
                    /^(?=.*[a-z])[a-z0-9]+(?:-[a-z0-9]+)*$/,
                    'An access slug: lowercase letters, digits and single hyphens.',
                )
                .optional()
                .describe(
                    'The access it grants: a slug or an alias from `list_accesses`, never one ' +
                        'made up. A buyer then has what its plans give.',
                ),
            new_access_name: displayName(
                'A new access to grant, by the name the merchant gave; Mesub derives its slug. ' +
                    'Not with `access`. Both left out: a new access named after the offer.',
            ).optional(),
            stops_with_plans: z
                .boolean()
                .optional()
                .describe('True: it stops selling when the plans of its access stop.'),
            project: projectInput('write'),
        })
        .refine((args) => toSmallestUnit(args.price, OFFER_TOKENS[args.token]) !== null, {
            path: ['price'],
            message: 'More decimals than the token has, or more than an offer can charge.',
        })
        .refine((args) => /[1-9]/.test(args.price), {
            path: ['price'],
            message: 'A price above zero.',
        })
        .refine((args) => (args.access_kind === 'PASS') === (args.access_days !== undefined), {
            path: ['access_days'],
            message: 'A pass takes access_days; a lifetime takes none.',
        })
        .refine((args) => args.access === undefined || args.new_access_name === undefined, {
            path: ['new_access_name'],
            message: 'Either an existing access or a new one, not both.',
        }),
    outputSchema: z.object({
        offer: offerOutput,
        review_url: z.string().describe('Where the merchant activates it. Give it as it is.'),
        next_step: z.string().describe('To relay.'),
        project: actedOnOutput,
    }),
    annotations: {
        readOnlyHint: false,
        // It adds a draft and overwrites nothing: the merchant deletes it in the dashboard.
        destructiveHint: false,
        // A second call is a second offer, or a refusal for the name.
        idempotentHint: false,
        // Nothing leaves Mesub until the merchant activates it.
        openWorldHint: false,
    },
    handler: async (args, { mesub, signal }) => {
        const amount = toSmallestUnit(args.price, OFFER_TOKENS[args.token]);
        // The input schema refused it already.
        if (amount === null) throw new ToolRefusal('invalid_request', 'The price cannot be read.');
        const days = args.access_days ?? null;

        const offer = await mesub.prepareOffer(
            {
                name: args.name,
                description: args.description,
                access: args.access,
                newAccess:
                    args.new_access_name === undefined ? undefined : { name: args.new_access_name },
                token: args.token,
                amount,
                accessKind: args.access_kind,
                accessDays: args.access_days,
                stopsWithPlans: args.stops_with_plans,
            },
            { project: args.project, signal },
        );

        // Where it was prepared, first: an offer in another project is presented as nothing.
        const project = actedOn(args.project, offer.project);
        const differs = differences(offer, {
            token: args.token,
            amount,
            kind: args.access_kind,
            days,
        });
        if (differs.length > 0) {
            throw new ToolRefusal(
                'prepared_offer_mismatch',
                `Mesub prepared an offer that is not the one asked for: its ${differs.join(', its ')} ` +
                    'differ. Tell the merchant not to activate it and to delete it in the ' +
                    'dashboard, under One-time offers. Do not prepare it again before they have.',
            );
        }

        const shown = offerOut(offer);
        const kind =
            offer.accessDays === null
                ? 'lifetime access'
                : `a pass of ${offer.accessDays} day${offer.accessDays === 1 ? '' : 's'}`;
        return {
            data: {
                offer: { ...shown, review_url: offer.reviewUrl },
                review_url: offer.reviewUrl,
                next_step: offer.nextStep,
                project,
            },
            text:
                `Prepared, NOT on sale: offer ${quoted(offer.name)} ` +
                (project === null ? '' : `in the project ${quoted(project.name)}, `) +
                `${kind} at ${shown.amount_display}, granting the access ` +
                `${quoted(offer.access.slug)}. It is ${known(offer.status, OFFER_STATUSES)}: ` +
                'nobody can buy it until the Owner or an Admin activates it, from ' +
                // An address stands alone, so that nothing after it is read as part of it.
                `${offer.reviewUrl} . Give the merchant that link and repeat the name, the ` +
                `price, the kind and the access to them. ${DATA_NOTICE}`,
        };
    },
});
