import * as z from 'zod';

import type { MesubClient, Scope } from '../mesub/client.js';
import { MesubApiError } from '../mesub/errors.js';
import {
    MAX_REASON_LENGTH,
    TRIAL_EVENTS,
    type AgentPlan,
    type EndpointEvent,
} from '../mesub/schemas.js';
import { plural, quoted } from '../text.js';
import { ToolRefusal } from './result.js';

/** 730 days: the longest free trial Mesub gives, on any plan. */
export const trialLength = z.number().int().min(1).max(730);

/**
 * What an API says of free trials (`usage.trials` of a project): what one
 * needs, null while none can be set on a plan, and undefined on an API older
 * than trials, which refuses every field, filter and event of theirs.
 */
type Trials = { requires: Record<string, string> } | null | undefined;

async function trialsOf(mesub: MesubClient, scope: Scope): Promise<Trials> {
    return (await mesub.project(scope)).usage.trials;
}

/** What a trial that cannot be set answers. `nothing`: what was not done. */
const trialsOff = (nothing: string) =>
    new ToolRefusal(
        'trials_off',
        `No free trial can be set on a plan for now. ${nothing} Tell the merchant, and never ` +
            'try again before `get_project` says otherwise in `trials`.',
    );

/**
 * The packages a trial needs, read before one is sent. Refused when none can
 * be set: said here, never tried.
 */
export async function trialPackages(
    mesub: MesubClient,
    scope: Scope,
    nothing: string,
): Promise<Record<string, string>> {
    const trials = await trialsOf(mesub, scope);
    if (!trials) throw trialsOff(nothing);
    return trials.requires;
}

/**
 * Runs what removes a trial, which a Mesub that has none refuses as a plan it
 * cannot find: the two are told apart after the refusal, from the project.
 */
export async function removingTrial<T>(
    mesub: MesubClient,
    scope: Scope,
    remove: () => Promise<T>,
): Promise<T> {
    try {
        return await remove();
    } catch (error) {
        const missing = error instanceof MesubApiError && error.code === 'not_found';
        if (missing && (await trialsOf(mesub, scope)) === undefined) {
            throw trialsOff('Nothing was changed, and no plan has one.');
        }
        throw error;
    }
}

/** What a merchant must know before a plan gives a trial: an older checkout sells nothing. */
export function checkoutNeeds(requires: Record<string, string>): string {
    const packages = Object.entries(requires).map(([name, version]) => `${name} ${version}`);
    if (packages.length === 0) return '';

    return (
        ` The merchant's checkout must run ${packages.join(' and ')} or later: with an older ` +
        'one, nobody new can subscribe to the plan.'
    );
}

/** Said only when it is so: that nobody can start the trial a plan holds, and why, by Mesub. */
export const notStarted = ({
    trialDays,
    trialPolicy,
}: Pick<AgentPlan, 'trialDays' | 'trialPolicy'>) =>
    trialDays === null || trialPolicy?.honoured !== false
        ? ''
        : ` Nobody can start its free trial now: ${quoted(trialPolicy.reason ?? 'Mesub does not say why.', MAX_REASON_LENGTH)}.`;

/** Said once a plan gives a trial. It promises none per customer: the plan's own goes by wallet. */
export const SEND_EXTERNAL_ID =
    ' Check that the app sends `external_id`, its own id for the customer, with every checkout: ' +
    'Mesub sees only wallets, and that id is what keeps out a customer the merchant stopped who ' +
    "comes back with another wallet (the plan's trial stays one per wallet, with or without it).";

/** What a trial of `days` gives, after a subject: "A new subscriber". */
export const givesTrial = (days: number) =>
    `gets a free trial of ${plural(days, 'day')}, and pays when it ends.`;

/**
 * The events an endpoint may be given, of those asked for. An API older than
 * trials refuses the whole list over one of theirs: they are left out, and
 * said. Asks nothing when none is named.
 */
export async function eventsTaken(
    asked: readonly EndpointEvent[] | undefined,
    mesub: MesubClient,
    scope: Scope,
): Promise<{ events: readonly EndpointEvent[] | undefined; leftOut: string }> {
    const ofTrial = (event: string) => (TRIAL_EVENTS as readonly string[]).includes(event);
    const trial = (asked ?? []).filter(ofTrial);
    if (asked === undefined || trial.length === 0 || (await trialsOf(mesub, scope)) !== undefined) {
        return { events: asked, leftOut: '' };
    }

    const events = asked.filter((event) => !ofTrial(event));
    if (events.length === 0) {
        throw new ToolRefusal(
            'trial_events_unavailable',
            `This Mesub does not send ${trial.join(', ')} yet. Nothing was changed. Tell the ` +
                'merchant, and never give the endpoint another event in its place.',
        );
    }
    return {
        events,
        leftOut: ` Left out, since this Mesub does not send them yet: ${trial.join(', ')}.`,
    };
}
