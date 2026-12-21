import * as z from 'zod';

import { ACCESS_CHANGE_STATUSES, type PreparedAccessChange } from '../mesub/schemas.js';
import { DATA_NOTICE, known, plural, quoted } from '../text.js';
import { idInput, projectInput } from './inputs.js';
import { accessChangeOutput, changeOut } from './list-access-changes.js';
import { displayName, MAX_OFFER_NAME_LENGTH } from './prepare-offer.js';
import { ToolRefusal } from './result.js';
import { actedOn, actedOnOutput } from './shapes.js';
import { defineTool } from './tool.js';

interface Asked {
    kind: 'merge' | 'take_out' | 'rename';
    access_id: string;
    from_access_id?: string | undefined;
    plan_id?: string | undefined;
    new_name?: string | undefined;
}

/** What of the change Mesub answered is not what was asked: never presented as the one asked for. */
function differences(change: PreparedAccessChange, asked: Asked): string[] {
    const differs: string[] = [];
    if (change.kind !== asked.kind) differs.push('kind');
    if (change.access.id !== asked.access_id) differs.push('access');
    if ((change.from?.id ?? undefined) !== asked.from_access_id) differs.push('merged access');
    if ((change.plan?.id ?? undefined) !== asked.plan_id) differs.push('plan');
    if ((change.name ?? undefined) !== asked.new_name) differs.push('name');
    if (change.status !== 'PENDING') differs.push('state');
    return differs;
}

/** The change in a few words, from what Mesub answered. Every text of the merchant's quoted. */
function said(change: PreparedAccessChange): string {
    const access = quoted(change.access.slug);
    if (change.kind === 'merge' && change.from !== null) {
        const from = quoted(change.from.slug);
        return (
            `merge the access ${from} into ${access}. Once applied, ${access} keeps its slug and ` +
            `${from} becomes an alias of it`
        );
    }
    if (change.kind === 'take_out' && change.plan !== null) {
        const plan = change.plan.slug ?? change.plan.name ?? change.plan.id;
        const preview =
            change.preview !== null && 'keeps' in change.preview ? change.preview : null;
        // Since backend #876 the plan leaves with the items that came in with it.
        const others = preview === null ? 0 : Math.max(preview.items.length - 1, 0);
        const linked =
            others > 0 ? `, with the ${plural(others, 'other item')} that came in with it` : '';
        const back =
            preview?.reclaims && preview.slug !== null
                ? `; they go back to the access ${quoted(preview.slug)}, its slug again`
                : '';
        const who =
            preview !== null
                ? `. Once applied, its ${plural(preview.subscribers, 'subscriber')} keep ` +
                  `${plural(preview.keeps.length, 'slug')} and lose ${preview.loses.length}` +
                  (preview.buyers
                      ? `; the access's ${plural(preview.buyers, 'buyer')} keep it, its offers staying`
                      : '')
                : '';
        return `take the plan ${quoted(plan)} out of the access ${access}${linked}${back}${who}`;
    }
    return `rename the access ${access} to ${quoted(change.name ?? '')}; its slug stays`;
}

export const prepareAccessChange = defineTool({
    name: 'prepare_access_change',
    title: 'Prepare a change to the accesses',
    description:
        'Prepare a change to what the project gives its customers, for the merchant to review ' +
        'and apply on the Access page in the dashboard: merge one access into another, take a ' +
        'plan out of an access, or rename an access. Take the ids from `list_accesses`. ASK the ' +
        'merchant first, saying what the change does, and prepare it only on their yes. A ' +
        'merge keeps the slug of `access_id`, the target: `from_access_id` leaves the list ' +
        'and its slug and aliases answer for the target as aliases, so its customers gain ' +
        "the target's slug. A plan taken out leaves with the items that came in with it: one " +
        'that came in by a merge goes back, with every plan and offer of that merge, to the ' +
        "access it came from, which wears its slug again; one of the access's own leaves " +
        "alone, with its own slug. Their holders keep that slug and lose the access's; the " +
        "access's other customers keep it, losing only a slug that goes back. No offer stops. " +
        'A plan cannot be taken out when the access wears its slug, or when it and its linked ' +
        'items are all the access holds (`fixed` in ' +
        '`list_accesses`). A rename changes the name, never a slug. Nothing moves until the ' +
        'Owner or an Admin applies it from the link this returns; no tool applies or ' +
        'dismisses it. Give the merchant the link and repeat the change as the result states it.',
    inputSchema: z
        .strictObject({
            kind: z
                .enum(['merge', 'take_out', 'rename'])
                .describe('merge, take_out (a plan leaves an access) or rename.'),
            access_id: idInput(
                'The access merged into, the one a plan leaves, or the one renamed: its id ' +
                    'from `list_accesses`.',
            ),
            from_access_id: idInput(
                'merge only, and required there: the access that moves in, by its id.',
            ).optional(),
            plan_id: idInput(
                'take_out only, and required there: the plan that leaves, by its id.',
            ).optional(),
            new_name: displayName(
                `rename only, and required there: the name the merchant gave, 1 to ` +
                    `${MAX_OFFER_NAME_LENGTH} characters.`,
            ).optional(),
            project: projectInput('write'),
        })
        .refine((args) => (args.kind === 'merge') === (args.from_access_id !== undefined), {
            path: ['from_access_id'],
            message: 'A merge takes from_access_id; no other kind does.',
        })
        .refine((args) => (args.kind === 'take_out') === (args.plan_id !== undefined), {
            path: ['plan_id'],
            message: 'A take_out takes plan_id; no other kind does.',
        })
        .refine((args) => (args.kind === 'rename') === (args.new_name !== undefined), {
            path: ['new_name'],
            message: 'A rename takes new_name; no other kind does.',
        })
        .refine((args) => args.from_access_id !== args.access_id, {
            path: ['from_access_id'],
            message: 'An access cannot merge into itself.',
        }),
    outputSchema: z.object({
        change: accessChangeOutput,
        review_url: z.string().describe('Where the merchant applies it. Give it as it is.'),
        next_step: z.string().describe('To relay.'),
        project: actedOnOutput,
    }),
    annotations: {
        readOnlyHint: false,
        // It adds a pending change and moves nothing: the merchant dismisses it in the dashboard.
        destructiveHint: false,
        // A second call is a second change waiting.
        idempotentHint: false,
        // Nothing leaves Mesub, and nothing moves until the merchant applies it.
        openWorldHint: false,
    },
    handler: async (args, { mesub, signal }) => {
        const change = await mesub.prepareAccessChange(
            {
                kind: args.kind,
                accessId: args.access_id,
                fromAccessId: args.from_access_id,
                planId: args.plan_id,
                name: args.new_name,
            },
            { project: args.project, signal },
        );

        // Where it was prepared, first: a change in another project is presented as nothing.
        const project = actedOn(args.project, change.project);
        const differs = differences(change, args);
        if (differs.length > 0) {
            throw new ToolRefusal(
                'prepared_access_change_mismatch',
                `Mesub prepared a change that is not the one asked for: its ${differs.join(', its ')} ` +
                    'differ. Tell the merchant not to apply it and to dismiss it in the ' +
                    'dashboard, on the Access page. Do not prepare it again before they have.',
            );
        }

        return {
            data: {
                change: changeOut(change),
                review_url: change.reviewUrl,
                next_step: change.nextStep,
                project,
            },
            text:
                'Prepared, NOTHING changed yet' +
                (project === null ? '' : ` in the project ${quoted(project.name)}`) +
                `: ${said(change)}. It is ${known(change.status, ACCESS_CHANGE_STATUSES)}: ` +
                'nothing moves until the Owner or an Admin applies it, from ' +
                // An address stands alone, so that nothing after it is read as part of it.
                `${change.reviewUrl} . Give the merchant that link and repeat the change to ` +
                `them. ${DATA_NOTICE}`,
        };
    },
});
