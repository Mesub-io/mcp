import * as z from 'zod';

import { DATA_NOTICE } from '../text.js';
import { idInput, projectInput } from './inputs.js';
import { actedOn, actedOnOutput, inProject } from './shapes.js';
import { defineTool } from './tool.js';
import {
    checkoutNeeds,
    givesTrial,
    notStarted,
    removingTrial,
    SEND_EXTERNAL_ID,
    trialLength,
    trialPackages,
} from './trials.js';

export const setPlanTrial = defineTool({
    name: 'set_plan_trial',
    title: "Set or remove a plan's free trial",
    description:
        'Set or remove the free trial of a plan: the days a new subscriber gets before ' +
        'the first payment. The subscriptions that exist do not change. Ask the merchant for ' +
        'the length, never pick one. First read `trials` of `get_project`: null, say that no ' +
        'trial can be set for now; else tell the merchant what it `requires`, since nobody new ' +
        'can subscribe from an older checkout. For a new plan, use `prepare_plan`.',
    inputSchema: z.strictObject({
        plan_id: idInput('The id of the plan, as `list_plans` returns it.'),
        trial_days: trialLength.nullable().describe('Null removes the trial.'),
        project: projectInput('write'),
    }),
    outputSchema: z.object({
        plan_id: z.string(),
        trial_days: z.number().nullable(),
        project: actedOnOutput,
    }),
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
            // The rest of the plan did not change: `get_plan` has it.
            data: { plan_id: plan.id, trial_days: plan.trialDays, project },
            // From what Mesub answered, never from the arguments.
            text:
                inProject(project) +
                (plan.trialDays === null
                    ? 'The plan now gives no free trial: a new subscriber pays from the first day.'
                    : `A new subscriber of the plan now ${givesTrial(plan.trialDays)}`) +
                ' The subscriptions that exist do not change.' +
                (plan.trialDays === null ? '' : checkoutNeeds(requires) + SEND_EXTERNAL_ID) +
                notStarted(plan) +
                ` ${DATA_NOTICE}`,
        };
    },
});
