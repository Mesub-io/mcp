import * as z from 'zod';

import { DATA_NOTICE, plural } from '../text.js';
import { projectInput } from './inputs.js';
import { actedOn, actedOnOutput, inProject, webhookOut, webhookOutput } from './shapes.js';
import { defineTool } from './tool.js';
import { eventsTaken } from './trials.js';
import { webhookEvents, webhookId, webhookUrl } from './webhook-inputs.js';

export const updateWebhook = defineTool({
    name: 'update_webhook',
    title: 'Change a webhook endpoint',
    description:
        'Change the URL of a webhook endpoint, the events it takes, or switch it on or off. ' +
        "Changing the URL changes where subscribers' data is sent: every event of the " +
        "project chosen for this endpoint, with subscribers' identifiers, goes to the new " +
        'address from then on, and the old one gets nothing. Ask the merchant before ' +
        'calling it, stating the old and the new value, and only ever set a URL the ' +
        'merchant gave and owns. Its host must resolve publicly: a made-up or local ' +
        'address is refused by Mesub. Removing an event or disabling the endpoint stops a live ' +
        'integration from hearing of it, and disabling mails the Owner and the Admins. Send only ' +
        'what changes; the signing secret is kept. An endpoint Mesub turned off after ' +
        'failures comes back only with `enabled: true`. To remove an endpoint use ' +
        '`delete_webhook`; to add another, `create_webhook`. Returns the endpoint.',
    inputSchema: z
        .strictObject({
            webhook_id: webhookId,
            url: webhookUrl(
                'The new address: an https URL whose host resolves publicly, never an ' +
                    'invented name, `localhost` or a private address. Left out: unchanged.',
            ).optional(),
            events: webhookEvents(
                'The events it takes from now on: this list replaces the current one. Left out: ' +
                    'unchanged. `subscription.access_granted` and `subscription.access_revoked` ' +
                    'say whether a customer has access; `subscription.paused` / ' +
                    '`subscription.unpaused` tell a seat parked over the tier cap or brought ' +
                    'back. An event the endpoint has and this tool refuses would be lost: the ' +
                    'merchant then changes the list in the dashboard.',
            ).optional(),
            enabled: z
                .boolean()
                .optional()
                .describe('True to switch it on, false to switch it off. Left out: unchanged.'),
            project: projectInput('write'),
        })
        .refine(
            (args) =>
                args.url !== undefined || args.events !== undefined || args.enabled !== undefined,
            { message: 'Send at least one of url, events or enabled.' },
        ),
    outputSchema: z.object({ webhook: webhookOutput, project: actedOnOutput }),
    annotations: {
        readOnlyHint: false,
        // The address and the events it had are overwritten, and data goes elsewhere.
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
    },
    handler: async ({ webhook_id, url, events, enabled, project: named }, { mesub, signal }) => {
        const scope = { project: named, signal };
        const { events: taken, leftOut } = await eventsTaken(events, mesub, scope);
        const { project: echo, ...endpoint } = await mesub.updateWebhook(
            webhook_id,
            { url, events: taken, enabled },
            scope,
        );
        const project = actedOn(named, echo);
        return {
            data: { webhook: webhookOut(endpoint), project },
            text:
                inProject(project) +
                `Webhook endpoint updated: ${endpoint.enabled ? 'enabled' : 'disabled'}, ` +
                `${plural(endpoint.events.length, 'event')}` +
                (endpoint.disabledAt === null
                    ? '.'
                    : ', still turned off by Mesub until it is enabled again.') +
                `${leftOut} ${DATA_NOTICE}`,
        };
    },
});
