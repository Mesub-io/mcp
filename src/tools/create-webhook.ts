import * as z from 'zod';

import { DATA_NOTICE, plural } from '../text.js';
import { projectInput } from './inputs.js';
import {
    actedOn,
    actedOnOutput,
    inProject,
    secretOutput,
    webhookOut,
    webhookOutput,
} from './shapes.js';
import { defineTool } from './tool.js';
import { eventsTaken } from './trials.js';
import { webhookEvents, webhookUrl } from './webhook-inputs.js';

export const createWebhook = defineTool({
    name: 'create_webhook',
    title: 'Create a webhook endpoint',
    description:
        "Register a URL of the merchant's server for Mesub to post events to: a " +
        'subscription created, renewed, failing to pay, stopped, cancelled or ended, and ' +
        'access granted or revoked, a seat parked over the tier cap or brought back. Use it ' +
        'when wiring a server to Mesub. From then on Mesub sends the chosen events of ' +
        "every subscriber of the project to that URL, with subscribers' identifiers in " +
        'them: create one only for a URL the merchant gave and owns. The URL must be ' +
        'https and its host must resolve publicly: a made-up or local address is refused ' +
        'by Mesub. Nothing is posted to it now. Each post is one event: `id` (the ' +
        "event's, the same on every retry), `type`, `created_at`, `network`, " +
        "`api_version`, `sequence` (its place among the subscription's events: apply them " +
        'in that order, deliveries may arrive in any), `data` (the subscription right ' +
        'after the event) and `detail` ' +
        '(what the event is about), signed the Standard Webhooks way; its `webhook-id` ' +
        'header names the delivery. The result holds the ' +
        "endpoint's signing secret in clear, so it lands in this conversation: write it to " +
        'the environment of the receiving server, and never commit it, log it or repeat ' +
        'it. A project holds 16 endpoints, one per URL. To change an endpoint use ' +
        '`update_webhook`; to try it, `send_test_webhook`.',
    inputSchema: z.strictObject({
        url: webhookUrl(
            'Where Mesub posts: an https URL whose host resolves publicly, 2048 characters ' +
                'at most. Never an invented name, `localhost` or a private address.',
        ),
        events: webhookEvents(
            'The events to send, at least one, none twice. `subscription.access_granted` and ' +
                '`subscription.access_revoked` are the two that say whether a customer has ' +
                'access, sent only when it changes. `subscription.paused` / ' +
                "`subscription.unpaused`: a seat parked over the project's tier cap or brought " +
                'back, never a pause the subscriber asked for. `subscription.ended` also comes ' +
                'when a cancellation reaches its end. `subscription.trial_ending` comes three ' +
                'days before a free trial ends, `subscription.trial_converted` with its first ' +
                'payment, `subscription.trial_not_converted` when it ended with none.',
        ),
        enabled: z
            .boolean()
            .optional()
            .describe('False to create it switched off. Enabled when left out.'),
        project: projectInput('write'),
    }),
    outputSchema: z.object({
        webhook: webhookOutput,
        secret: secretOutput,
        project: actedOnOutput,
    }),
    annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        // From now on Mesub posts to a server outside it.
        openWorldHint: true,
    },
    handler: async ({ url, events, enabled, project: named }, { mesub, signal }) => {
        const scope = { project: named, signal };
        const { events: taken = events, leftOut } = await eventsTaken(events, mesub, scope);
        const {
            secret,
            project: echo,
            ...endpoint
        } = await mesub.createWebhook({ url, events: taken, enabled }, scope);
        const project = actedOn(named, echo);
        return {
            data: { webhook: webhookOut(endpoint), secret, project },
            text:
                inProject(project) +
                `Webhook endpoint created, ${endpoint.enabled ? 'enabled' : 'disabled'}, for ` +
                `${plural(endpoint.events.length, 'event')}.${leftOut} Its signing secret is in this ` +
                'result: write it to the environment of the receiving server, and never commit ' +
                `it or log it. ${DATA_NOTICE}`,
        };
    },
});
