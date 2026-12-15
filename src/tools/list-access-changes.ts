import * as z from 'zod';

import {
    ACCESS_CHANGE_KINDS,
    ACCESS_CHANGE_STATUSES,
    type AccessChange,
    STALE_CODES,
} from '../mesub/schemas.js';
import { DATA_NOTICE, plural, tally } from '../text.js';
import { projectInput } from './inputs.js';
import { capped, fit, MAX_LIST_ITEMS, MAX_NESTED_ITEMS } from './limits.js';
import { state } from './shapes.js';
import { defineTool } from './tool.js';

const accessOutput = z.object({ id: z.string(), slug: z.string(), name: z.string() });
const sideOutput = z.object({
    subscribers: z.number(),
    buyers: z.number(),
    gains: z.array(z.string()).describe('The slugs they gain.'),
});

/** One change to the accesses, as `list_access_changes` and `prepare_access_change` return it. */
export const accessChangeOutput = z.object({
    id: z.string(),
    kind: state(ACCESS_CHANGE_KINDS),
    status: state(
        ACCESS_CHANGE_STATUSES,
        'PENDING: waits for the merchant. STALE: the accesses moved since, it no longer applies.',
    ),
    access: accessOutput.describe('Merged into, the one a plan leaves, or the one renamed.'),
    from_access: accessOutput.nullable().describe('merge: the access that moves in. Else null.'),
    plan: z
        .object({ id: z.string(), slug: z.string().nullable(), name: z.string().nullable() })
        .nullable()
        .describe('take_out: the plan that leaves. Else null.'),
    new_name: z.string().nullable().describe('rename: the new name. Else null.'),
    preview: z
        .union([
            z.object({
                aliases: z
                    .array(z.string())
                    .describe("The slugs that answer for `access` once applied: from_access's."),
                from: sideOutput,
                into: sideOutput,
            }),
            z.object({
                subscribers: z.number(),
                keeps: z.array(z.string()),
                loses: z.array(z.string()),
                // take_out: buyers keep the access through its offers.
                buyers: z.number().nullable(),
                buyers_keep: z.array(z.string()),
                buyers_lose: z.array(z.string()),
                items: z
                    .array(z.object({ kind: z.string(), name: z.string(), holders: z.number() }))
                    .describe('What leaves, the plan included.'),
                back_to: z
                    .string()
                    .nullable()
                    .describe('The slug of the merged access they go back to. Else null.'),
            }),
            z.object({ from: z.string(), to: z.string() }),
        ])
        .nullable()
        .describe('What applying it moves, as of now. Null once not PENDING.'),
    reason: z.string().nullable().describe('Why it went STALE. Else null.'),
    stale_code: state(STALE_CODES, 'Why it went STALE. Else null.').nullable(),
    stale_advice: z.string().nullable().describe('On a STALE one: what to do. Else null.'),
    prepared_by: z.object({ client_name: z.string(), at: z.string() }),
    created_at: z.string(),
    review_url: z
        .string()
        .nullable()
        .describe('On a PENDING change: where the merchant applies or dismisses it. Else null.'),
});

/** What to do about a STALE change, by its code: relayed, never acted on alone. */
export const STALE_ADVICE: Record<(typeof STALE_CODES)[number], string> = {
    merged_elsewhere:
        'An access it names was merged since: read `list_accesses` and prepare it again ' +
        'against the access it was merged into, if the merchant still wants it.',
    plan_gone: 'The plan already left the access: nothing is left to do.',
    slug_given:
        "The access wears the plan's slug, so the plan cannot leave it: offer to rename the " +
        'access or to merge it instead.',
    buyers_hold_slug:
        'Buyers held the access when it was tried. A plan now leaves even then, its buyers ' +
        'keeping the access through its offers: prepare it again if the merchant still wants it.',
    slug_taken:
        'The slug the plan would take back answers for another access or plan: the merchant ' +
        'resolves it in the dashboard.',
    other: 'Read `reason`, and tell the merchant before preparing anything again.',
};

/** The advice for a STALE change's code; an unknown or missing code points at `reason`. */
export function staleAdvice(change: AccessChange): string | null {
    if (change.status !== 'STALE') return null;
    const code = change.staleCode as keyof typeof STALE_ADVICE | null;
    return (
        (code !== null && Object.hasOwn(STALE_ADVICE, code) ? STALE_ADVICE[code] : null) ??
        STALE_ADVICE.other
    );
}

const nested = (slugs: string[]) => slugs.slice(0, MAX_NESTED_ITEMS);

/** Whether a list the preview holds was cut. */
export function previewCut(change: AccessChange): boolean {
    const preview = change.preview as Record<string, unknown> | null;
    if (preview === null) return false;
    const lists = [
        preview.aliases,
        preview.keeps,
        preview.loses,
        preview.buyersKeep,
        preview.buyersLose,
        preview.items,
    ];
    for (const side of [preview.from, preview.into]) {
        if (typeof side === 'object' && side !== null)
            lists.push((side as { gains: unknown }).gains);
    }
    return lists.some((list) => Array.isArray(list) && list.length > MAX_NESTED_ITEMS);
}

function previewOut(
    preview: AccessChange['preview'],
): z.input<typeof accessChangeOutput>['preview'] {
    if (preview === null || typeof preview !== 'object') return null;
    if ('aliases' in preview) {
        const side = (one: typeof preview.from) => ({
            subscribers: one.subscribers,
            buyers: one.buyers,
            gains: nested(one.gains),
        });
        return {
            aliases: nested(preview.aliases),
            from: side(preview.from),
            into: side(preview.into),
        };
    }
    if ('keeps' in preview) {
        return {
            subscribers: preview.subscribers,
            keeps: nested(preview.keeps),
            loses: nested(preview.loses),
            buyers: preview.buyers,
            buyers_keep: nested(preview.buyersKeep),
            buyers_lose: nested(preview.buyersLose),
            items: preview.items
                .slice(0, MAX_NESTED_ITEMS)
                .map(({ kind, name, holders }) => ({ kind, name, holders })),
            back_to: preview.reclaims ? preview.slug : null,
        };
    }
    return { from: preview.from, to: preview.to };
}

export function changeOut(change: AccessChange): z.input<typeof accessChangeOutput> {
    return {
        id: change.id,
        kind: change.kind,
        status: change.status,
        access: change.access,
        from_access: change.from,
        plan: change.plan,
        new_name: change.name,
        preview: previewOut(change.preview),
        reason: change.reason,
        stale_code: change.staleCode,
        stale_advice: staleAdvice(change),
        prepared_by: { client_name: change.preparedBy.clientName, at: change.preparedBy.at },
        created_at: change.createdAt,
        review_url: change.reviewUrl,
    };
}

export const listAccessChanges = defineTool({
    name: 'list_access_changes',
    title: 'List the prepared access changes',
    description:
        'List the changes to the accesses this connection prepared that still wait for the ' +
        'merchant (PENDING, with what applying one moves) or that the accesses moved past ' +
        '(STALE, with `stale_advice`), newest first. Use it to answer "did they apply my ' +
        'merge" or before preparing a change again. Applied and dismissed ones leave the list: ' +
        '`list_accesses` shows the accesses as they stand. Changes nothing. No tool applies ' +
        'or dismisses a change: the Owner or an Admin does, from its `review_url`.',
    inputSchema: z.strictObject({ project: projectInput('one') }),
    outputSchema: z.object({
        changes: z.array(accessChangeOutput),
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
        const all = await mesub.accessChanges({ project, signal });
        const { kept, truncated } = capped(all, MAX_LIST_ITEMS);
        const changes = kept.map(changeOut);
        const data = { changes, total: all.length, truncated };
        data.truncated = fit(data, changes) || truncated || all.some(previewCut);

        return {
            data,
            text:
                all.length === 0
                    ? 'No access change prepared by this connection waits, nor went stale.'
                    : `${plural(all.length, 'access change')} prepared by this connection: ` +
                      `${tally(
                          all.map((change) => change.status),
                          ACCESS_CHANGE_STATUSES,
                      )}. Nothing moves until the Owner or an Admin applies one from its ` +
                      '`review_url`; a STALE one no longer applies, see its `stale_advice`.' +
                      (data.truncated ? ' Some were left out.' : '') +
                      ` ${DATA_NOTICE}`,
        };
    },
});
