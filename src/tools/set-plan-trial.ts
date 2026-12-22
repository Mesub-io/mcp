import * as z from 'zod';

import { DATA_NOTICE } from '../text.js';
import { idInput, projectInput } from './inputs.js';
import { actedOn, actedOnOutput, inProject, planOut, planOutput } from './shapes.js';
import { defineTool } from './tool.js';
import {
    checkoutNeeds,
    givesTrial,
    MAX_TRIAL_DAYS,
    removingTrial,
    trialLength,
    trialPackages,
} from './trials.js';

export const setPlanTrial = defineTool({
    name: 'set_plan_trial',
    title: "Set or remove a plan's free trial",
    description:
        'Set how many free days a new subscriber of one plan gets before the first payment, or ' +
        'remove that free trial. It replaces the length the plan has, and applies to who ' +
        'subscribes from now on: the subscriptions that exist do ' +
        'not change. Ask the merchant for the length before calling it, never pick one, and ' +
        'tell them what `trials` of `get_project` says their checkout must run: with an older ' +
        'one, nobody new can subscribe to a plan with a trial. When `trials` is null no length ' +
        'can be set for now: say so instead of calling it. Mesub refuses a length that leaves ' +
        'no time to retry a failed first charge, and names the nearest it takes. Nothing is ' +
        'signed and nothing goes on chain. For a new plan use `prepare_plan`, which takes ' +
        '`trial_days` too; for the retries, `update_retry_policy`. Returns the plan.',
    inputSchema: z.strictObject({
        plan_id: idInput('The id of the plan, as `list_plans` returns it.'),
        trial_days: trialLength
            .nullable()
            .describe(
                `The free days of a new subscriber, whole, 1 to ${MAX_TRIAL_DAYS}, as the ` +
                    'merchant said. Null removes the trial: a new subscriber then pays from ' +
                    'the first day. Always sent.',
            ),
        project: projectInput('write'),
    }),
    outputSchema: z.object({ plan: planOutput, project: actedOnOutput }),
    annotations: {
        readOnlyHint: false,
        // The length the plan had is overwritten, and with it when newcomers first pay.
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
    },
    handler: async ({ plan_id, trial_days, project: named }, { mesub, signal }) => {
        const scope = { project: named, signal };
        const set = () => mesub.setPlanTrial(plan_id, trial_days, scope);
        const requires =
            trial_days === null ? {} : await trialPackages(mesub, scope, 'Nothing was changed.');
        const { project: echo, ...plan } =
            trial_days === null ? await removingTrial(mesub, scope, set) : await set();
        const project = actedOn(named, echo);

        return {
            data: { plan: planOut(plan), project },
            // From what Mesub answered, never from the arguments.
            text:
                inProject(project) +
                (plan.trialDays === null
                    ? 'The plan now gives no free trial: a new subscriber pays from the first day.'
                    : `A new subscriber of the plan now ${givesTrial(plan.trialDays)}`) +
                ' The subscriptions that exist do not change.' +
                (plan.trialDays === null ? '' : checkoutNeeds(requires)) +
                (plan.trialDays !== null && plan.trialPolicy?.honoured === false
                    ? ' Nobody can start it for now: `trial_policy.reason` says why.'
                    : '') +
                ` ${DATA_NOTICE}`,
        };
    },
});
