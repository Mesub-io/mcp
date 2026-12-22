import type {
    CallToolResult,
    McpServer,
    ServerContext,
    ToolCallback,
} from '@modelcontextprotocol/server';
import type * as z from 'zod';

import { addressOf, callerOf, loggableName, markTokenRefused } from '../auth.js';
import type { Logger } from '../logger.js';
import type { MesubClient } from '../mesub/client.js';
import { MesubApiError } from '../mesub/errors.js';
import { checkAccess } from './check-access.js';
import { createWebhook } from './create-webhook.js';
import { deleteWebhook } from './delete-webhook.js';
import { getOverview } from './get-overview.js';
import { getPlan } from './get-plan.js';
import { getProject } from './get-project.js';
import { getSubscription } from './get-subscription.js';
import { getWebhookSecret } from './get-webhook-secret.js';
import { listAccessChanges } from './list-access-changes.js';
import { listAccesses } from './list-accesses.js';
import { listEvents } from './list-events.js';
import { listOffers } from './list-offers.js';
import { listPlans } from './list-plans.js';
import { listProjects } from './list-projects.js';
import { listSales } from './list-sales.js';
import { listSubscriptions } from './list-subscriptions.js';
import { listUpcomingCharges } from './list-upcoming-charges.js';
import { listWebhookDeliveries } from './list-webhook-deliveries.js';
import { HARD_RESULT_LENGTH } from './limits.js';
import { listWebhooks } from './list-webhooks.js';
import { ping } from './ping.js';
import { prepareAccessChange } from './prepare-access-change.js';
import { prepareOffer } from './prepare-offer.js';
import { preparePlan } from './prepare-plan.js';
import { regenerateWebhookSecret } from './regenerate-webhook-secret.js';
import { failure, ProjectMismatch, success, ToolRefusal } from './result.js';
import { retryCharge } from './retry-charge.js';
import { searchDocs } from './search-docs.js';
import { sendTestWebhook } from './send-test-webhook.js';
import { setPlanTrial } from './set-plan-trial.js';
import { updateProject } from './update-project.js';
import { updateRetryPolicy } from './update-retry-policy.js';
import { updateWebhook } from './update-webhook.js';
import type { ToolDefinition } from './tool.js';

/**
 * What a tool called with `project` answers when the API names no
 * organization for the token: an API older than organizations reads no
 * `project`, and would act on the token's project whatever was named.
 */
export const ORG_SCOPE_UNAVAILABLE =
    'This Mesub API reaches one project per connection. Call get_project to see which, and ' +
    'call again without project only if it is the one meant.';

/** The API's own words for a write that names no project on an org-wide connection. */
export const PROJECT_REQUIRED =
    'Name the project: list_projects returns the projects of this organization.';

/** An id the API answered, as a log line may hold it: whole when it is one, else a label. */
const plainId = (value: string) => (/^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : 'not an id');

export interface ToolDependencies {
    logger: Logger;
    /** The Mesub API as the caller holding this token. */
    mesubFor: (token: string) => MesubClient;
}

/** A tool, whatever its schemas. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyTool = ToolDefinition<any, any>;

/**
 * Every tool this server has, in the order `tools/list` gives them. A new
 * tool is one file next to this one and one line here.
 */
export const TOOLS: readonly AnyTool[] = [
    ping,
    searchDocs,
    // What reads the projects.
    listProjects,
    getProject,
    listPlans,
    getPlan,
    listOffers,
    listAccesses,
    listAccessChanges,
    listSales,
    listSubscriptions,
    getSubscription,
    checkAccess,
    listEvents,
    listUpcomingCharges,
    getOverview,
    listWebhooks,
    listWebhookDeliveries,
    // What changes it.
    updateProject,
    updateRetryPolicy,
    setPlanTrial,
    retryCharge,
    createWebhook,
    updateWebhook,
    deleteWebhook,
    getWebhookSecret,
    regenerateWebhookSecret,
    sendTestWebhook,
    // What is prepared for the merchant to sign, activate or apply.
    preparePlan,
    prepareOffer,
    prepareAccessChange,
];

/** How the README and the docs sort the tools. */
export type ToolGroup = 'Read' | 'Act' | 'Prepare';

/** Read: changes nothing. Prepare: leaves the merchant something to sign. Act: the rest. */
export function groupOf(tool: AnyTool): ToolGroup {
    if (tool.name.startsWith('prepare_')) return 'Prepare';
    return tool.annotations.readOnlyHint ? 'Read' : 'Act';
}

export function registerTools(
    server: McpServer,
    dependencies: ToolDependencies,
    tools: readonly AnyTool[] = TOOLS,
): void {
    for (const tool of tools) register(server, tool, dependencies);
}

function register<Input extends z.ZodObject, Output extends z.ZodObject>(
    server: McpServer,
    tool: ToolDefinition<Input, Output>,
    { logger, mesubFor }: ToolDependencies,
): void {
    const { name, title, description, inputSchema, outputSchema, annotations } = tool;

    const call = async (args: unknown, context: ServerContext): Promise<CallToolResult> => {
        // Set by the auth seam (src/auth.ts) for every request let through.
        const authInfo = context.http?.authInfo;
        const caller = callerOf(authInfo);
        const started = performance.now();
        let outcome = 'ok';
        try {
            if (authInfo === undefined || caller === undefined) {
                throw new MesubApiError('This call carries no access token.', {
                    status: 401,
                    code: 'unauthorized',
                    retryable: false,
                });
            }

            // Nothing is sent to an API that would not read it. The arguments
            // were validated: `project` is there only for a tool that takes it.
            const named = (args as { project?: unknown }).project;
            if (named !== undefined && caller.organizationId === null) {
                throw new ToolRefusal('org_scope_unavailable', ORG_SCOPE_UNAVAILABLE);
            }
            // Defence in depth: on a connection to a whole organization, a change
            // names its project. The API refuses it too; this sends nothing.
            const writes = !annotations.readOnlyHint && 'project' in inputSchema.shape;
            if (
                writes &&
                named === undefined &&
                caller.organizationId !== null &&
                caller.pinned === false
            ) {
                throw new ToolRefusal('project_required', PROJECT_REQUIRED);
            }

            // The SDK has validated the arguments against the input schema.
            // The token stops here: a tool gets who it stands for, and a client
            // that carries it, never the token itself.
            const { data, text } = await tool.handler(args as z.output<Input>, {
                caller,
                mesub: mesubFor(authInfo.token),
                signal: context.mcpReq.signal,
            });
            // Parsed on the way out too: a field the schema does not name never leaves.
            const result = success(outputSchema.parse(data), text);
            // Every list is capped and every text cut already: this is the net under them.
            if (JSON.stringify(result.structuredContent).length > HARD_RESULT_LENGTH) {
                throw new ToolRefusal(
                    'result_too_large',
                    'The result is too long to return. Ask for less: a smaller `limit`, or a narrower filter.',
                );
            }
            return result;
        } catch (error) {
            outcome =
                error instanceof MesubApiError || error instanceof ToolRefusal
                    ? error.code
                    : 'internal_error';
            // The API took the token a moment ago and refuses it now: revoked or
            // expired in between. Said to the seam, which answers as it does a dead token.
            if (error instanceof MesubApiError && error.code === 'invalid_agent_token') {
                markTokenRefused(authInfo);
            }
            // A write that went through in another project than the one named: Mesub's
            // fault, never the caller's, and nothing this server can undo.
            if (error instanceof ProjectMismatch) {
                logger.error('tool call acted on another project', {
                    tool: name,
                    connectionId: caller?.connectionId ?? null,
                    organizationId: caller?.organizationId ?? null,
                    // What was named and where Mesub says it acted: to trace the stray write.
                    named: error.named === null ? null : loggableName(error.named),
                    actedOnProjectId:
                        error.actedOnProjectId === null ? null : plainId(error.actedOnProjectId),
                });
            }
            return failure(error, name, logger);
        } finally {
            // The trace a token leaves: who called what, from where, and how it
            // ended. Never an argument nor a result, which are the merchant's.
            logger.info('tool call', {
                tool: name,
                outcome,
                durationMs: Math.round(performance.now() - started),
                connectionId: caller?.connectionId ?? null,
                projectId: caller?.projectId ?? null,
                clientName: caller ? loggableName(caller.clientName) : null,
                address: addressOf(authInfo),
            });
        }
    };

    server.registerTool(
        name,
        { title, description, inputSchema, outputSchema, annotations },
        // The SDK cannot infer the arguments' type through this function's generics.
        call as ToolCallback<Input>,
    );
}
