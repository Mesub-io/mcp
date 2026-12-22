import type * as z from 'zod';

import { revealSecret, type Secret } from '../secret.js';
import { VERSION } from '../version.js';
import { MesubApiError, REQUEST_ID, codeForStatus } from './errors.js';
import { isLink } from './link.js';
import {
    agentAccessChangesSchema,
    agentAccessesSchema,
    agentAccessListSchema,
    agentAccessSchema,
    agentEventDaysSchema,
    agentEventLinesSchema,
    agentOffersSchema,
    agentOverviewSchema,
    agentSalePageSchema,
    agentPlanDetailSchema,
    agentPlansSchema,
    agentProjectSchema,
    agentProjectsSchema,
    agentSubscriptionPageSchema,
    agentSubscriptionSchema,
    agentUpcomingSchema,
    agentWhoamiSchema,
    apiHealthSchema,
    nothingSchema,
    preparedAccessChangeSchema,
    preparedOfferSchema,
    preparedPlanSchema,
    renamedProjectSchema,
    retriedSubscriptionSchema,
    retryPolicyPlanSchema,
    testDeliverySchema,
    updatedWebhookSchema,
    webhookDeliveryPageSchema,
    webhookEndpointsSchema,
    webhookEndpointWithSecretSchema,
    webhookSecretSchema,
    type AccessAnswer,
    type AccessChange,
    type AccessList,
    type AgentAccess,
    type AgentEventDays,
    type AgentEventLine,
    type AgentListedPlan,
    type AgentOverview,
    type AgentPlanDetail,
    type AgentProject,
    type AgentProjects,
    type AgentSalePage,
    type AgentSubscription,
    type AgentSubscriptionPage,
    type AgentUpcomingLine,
    type AgentWhoami,
    type ApiHealth,
    type Offer,
    type PreparedAccessChange,
    type PreparedOffer,
    type PreparedPlan,
    type RenamedProject,
    type RetriedSubscription,
    type RetryPolicyPlan,
    type TestDelivery,
    type UpdatedWebhook,
    type WebhookDeliveryPage,
    type WebhookEndpoint,
    type WebhookEndpointWithSecret,
} from './schemas.js';

/**
 * The version of the Mesub API this server was written against, sent in the
 * `Mesub-Version` header of every call, as `@mesub/node` does.
 */
export const API_VERSION = '2026-10-02';

/** The header this server proves itself in. The agent's token is the bearer. */
const SERVICE_SECRET_HEADER = 'X-Mesub-Service-Secret';

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_MESSAGE_LENGTH = 500;
/** The longest answer read. The API's are a few kilobytes: past this, something else is talking. */
const MAX_RESPONSE_BYTES = 1024 * 1024;
const REDACTED = '[redacted]';

export interface MesubClientOptions {
    /** Without a trailing slash. */
    baseUrl: string;
    /** The agent's access token, as it came. Worth nothing to the API without the service secret. */
    token: string;
    /** This server's own credential. Worth nothing to the API without an agent's token. */
    serviceSecret: Secret;
    fetch?: typeof fetch;
    timeoutMs?: number;
}

export type QueryValue = string | number | boolean | undefined;

/**
 * Who a call is made as. There is no third way, and no default: a call
 * carries both credentials or neither, and a method says which.
 */
type Credentials = 'agent' | 'none';

interface CallOptions<T> {
    /** `agent`: the agent's token AND the service secret. `none`: a public route. */
    as: Credentials;
    query?: Record<string, QueryValue> | undefined;
    body?: unknown;
    /** What a 2xx must look like. */
    schema: z.ZodType<T>;
    /** The tool call's own signal: a caller that leaves stops the call. */
    signal?: AbortSignal | undefined;
    timeoutMs?: number | undefined;
}

// One path segment after another, of unreserved characters and percent
// escapes. No query, no fragment, no backslash, nothing a header could end on.
const PLAIN_PATH = /^(?:\/(?:[A-Za-z0-9._~-]|%[0-9A-Fa-f]{2})+)+$/;
// An escape that hides a separator from this check and shows it to whoever
// decodes next: a slash, a backslash, a dot, a percent sign, a control character.
const ENCODED_SEPARATOR = /%(?:2f|5c|2e|25|[01][0-9a-f]|7f)/i;
const MAX_SEGMENT_LENGTH = 200;
// What an id never holds, and a path must never be built from.
// eslint-disable-next-line no-control-regex
const NOT_AN_ID = /[/\\%\u0000-\u001f\u007f]|\.\./;

/**
 * A value read from a caller (an id, a name) as one segment of a path. Every
 * method that puts one in a path goes through here, so no argument of a tool
 * can reach another route, another host or the query. A value holding a
 * separator is refused, not encoded: an id is not a path.
 */
export function pathSegment(value: string): string {
    if (
        value === '' ||
        value === '.' ||
        value.length > MAX_SEGMENT_LENGTH ||
        NOT_AN_ID.test(value)
    ) {
        // Never the value: it came from a caller.
        throw new Error('Refused a path segment that is not a plain one.');
    }
    return encodeURIComponent(value);
}

/**
 * The URL of one route of the API. Refuses anything but a plain path under
 * the base URL: a query goes through `query`, where every value is encoded.
 */
export function apiUrl(baseUrl: string, path: string, query: Record<string, QueryValue> = {}): URL {
    const plain =
        PLAIN_PATH.test(path) &&
        !ENCODED_SEPARATOR.test(path) &&
        !path.split('/').some((part) => part === '.' || part === '..');
    // Never `new URL(path, base)`, which drops a path the base carries.
    const url = plain && URL.canParse(baseUrl + path) ? new URL(baseUrl + path) : undefined;
    const base = new URL(baseUrl);

    if (
        url === undefined ||
        url.origin !== base.origin ||
        url.pathname !== base.pathname.replace(/\/+$/, '') + path ||
        url.search !== '' ||
        url.hash !== '' ||
        url.username !== '' ||
        url.password !== ''
    ) {
        // Never the path: it may hold what a caller wrote.
        throw new Error('Refused to call a path that is not a plain one.');
    }

    for (const [key, value] of Object.entries(query)) {
        if (value !== undefined) url.searchParams.set(key, String(value));
    }
    return url;
}

/** Who `GET /agent/access` is asked about: exactly one of the three. */
export type AccessQuery = {
    wallet?: string | undefined;
    external_id?: string | undefined;
    email?: string | undefined;
    attempts?: boolean | undefined;
};

/**
 * What every call to a route of a project carries besides its own arguments.
 * Left out, `project` is not sent, and the API falls back on the pin, or the
 * organization's only project, or every project, as the tool's rule says.
 */
export interface Scope {
    /** The project the agent named, its id or its name, sent as the `project` query parameter. */
    project?: string | undefined;
    /** The tool call's own signal: a caller that leaves stops the call. */
    signal?: AbortSignal | undefined;
}

/** What narrows `GET /agent/events`. */
export type EventsQuery = {
    plan?: string | undefined;
    group?: string | undefined;
    q?: string | undefined;
    by?: string | undefined;
};

/**
 * The Mesub HTTP API, as this server acting for one agent. It is the only
 * place a credential is put on a request, and it puts both or none: the
 * agent's token never leaves alone, nor does the service secret. Neither is
 * ever in a URL, an error or a log: they sit in private fields nothing prints,
 * and go out in two headers, to the configured API and nowhere it redirects.
 *
 * One method per route a tool needs, nothing more. No retry here: a tool
 * reports the failure and the agent decides.
 */
export class MesubClient {
    readonly #baseUrl: string;
    readonly #token: string;
    readonly #serviceSecret: Secret;
    readonly #fetch: typeof fetch;
    readonly #timeoutMs: number;

    constructor(options: MesubClientOptions) {
        this.#baseUrl = options.baseUrl;
        this.#token = options.token;
        this.#serviceSecret = options.serviceSecret;
        this.#fetch = options.fetch ?? fetch;
        this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    }

    /** `GET /health`: whether the API is up. A public route: no credential is sent. */
    health(signal?: AbortSignal): Promise<ApiHealth> {
        return this.#call('GET', '/health', { as: 'none', schema: apiHealthSchema, signal });
    }

    /**
     * `GET /agent/whoami`: the connection the token stands for, read from the
     * database on every call. 401 `invalid_agent_token` when the token is not
     * good, 401 `invalid_service_credentials` when this server's secret is not.
     */
    whoami(options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<AgentWhoami> {
        return this.#call('GET', '/agent/whoami', {
            as: 'agent',
            schema: agentWhoamiSchema,
            signal: options.signal,
            timeoutMs: options.timeoutMs,
        });
    }

    // The routes under /agent, one method each. Every one is made as the
    // agent, and carries the `project` the agent named, as it named it, or
    // none: the API decides which project the connection reaches. No method
    // sends the token's own project.

    /** `GET /agent/projects`: the organization, the person's role in it, and its projects. */
    projects(scope: Scope = {}): Promise<AgentProjects> {
        return this.#agent('GET', '/agent/projects', scope, { schema: agentProjectsSchema });
    }

    /** `GET /agent/project`. */
    project(scope: Scope = {}): Promise<AgentProject> {
        return this.#agent('GET', '/agent/project', scope, { schema: agentProjectSchema });
    }

    /** `PATCH /agent/project`: the name, and nothing else. */
    renameProject(name: string, scope: Scope = {}): Promise<RenamedProject> {
        return this.#agent('PATCH', '/agent/project', scope, {
            body: { name },
            schema: renamedProjectSchema,
        });
    }

    /** `GET /agent/plans`. */
    plans(scope: Scope = {}): Promise<AgentListedPlan[]> {
        return this.#agent('GET', '/agent/plans', scope, { schema: agentPlansSchema });
    }

    /** `GET /agent/offers`: the project's one-time offers, every status, newest first. */
    offers(scope: Scope = {}): Promise<Offer[]> {
        return this.#agent('GET', '/agent/offers', scope, { schema: agentOffersSchema });
    }

    /** `GET /agent/accesses`: the project's accesses, oldest first, with their plans and offers. */
    accesses(scope: Scope = {}): Promise<AgentAccess[]> {
        return this.#agent('GET', '/agent/accesses', scope, { schema: agentAccessesSchema });
    }

    /**
     * `POST /agent/offers`: an offer for the merchant to review and activate.
     * Nothing is sold until they do. No slug, no payout address: the API takes
     * neither from an agent.
     */
    prepareOffer(
        offer: {
            name: string;
            description?: string | undefined;
            /** An access of the project, by its slug or an alias. */
            access?: string | undefined;
            /** A new access, named: its slug is Mesub's to derive. */
            newAccess?: { name: string } | undefined;
            token: string;
            /** In the token's smallest unit. */
            amount: string;
            accessKind: 'LIFETIME' | 'PASS';
            accessDays?: number | undefined;
            stopsWithPlans?: boolean | undefined;
        },
        scope: Scope = {},
    ): Promise<PreparedOffer> {
        return this.#agent('POST', '/agent/offers', scope, {
            body: offer,
            schema: preparedOfferSchema,
        });
    }

    /** `GET /agent/access-changes`: the changes this connection prepared, PENDING or STALE. */
    accessChanges(scope: Scope = {}): Promise<AccessChange[]> {
        return this.#agent('GET', '/agent/access-changes', scope, {
            schema: agentAccessChangesSchema,
        });
    }

    /**
     * `POST /agent/access-changes`: a merge, a plan taken out or a rename, for
     * the merchant to review and apply. Nothing moves until they do. Rows by
     * their ids, never a slug.
     */
    prepareAccessChange(
        change: {
            kind: 'merge' | 'take_out' | 'rename';
            accessId: string;
            fromAccessId?: string | undefined;
            planId?: string | undefined;
            name?: string | undefined;
        },
        scope: Scope = {},
    ): Promise<PreparedAccessChange> {
        return this.#agent('POST', '/agent/access-changes', scope, {
            body: change,
            schema: preparedAccessChangeSchema,
        });
    }

    /** `GET /agent/sales`: the paid purchases, newest first, a page at a time. */
    sales(
        query: {
            limit?: number | undefined;
            startingAfter?: string | undefined;
            offer?: string | undefined;
            externalId?: string | undefined;
        },
        scope: Scope = {},
    ): Promise<AgentSalePage> {
        return this.#agent('GET', '/agent/sales', scope, { query, schema: agentSalePageSchema });
    }

    /**
     * `POST /agent/plans`: a plan for the merchant to sign. Nothing on chain.
     * No slug and no receiver: the API takes neither from an agent.
     */
    preparePlan(
        plan: {
            name: string;
            mint: string;
            amount: string;
            periodHours: number;
            description?: string | undefined;
            websiteUrl?: string | undefined;
            retryAttempts?: number | undefined;
            retryDelayMinutes?: number | undefined;
            /** The free days of a new subscriber. Left out: none, on an API older than trials too. */
            trialDays?: number | undefined;
            /** The only wallets the plan may pay, locked at signature. Left out: none is locked. */
            destinations?: readonly string[] | undefined;
            /** ISO 8601, UTC. Left out: no end. */
            endsAt?: string | undefined;
        },
        scope: Scope = {},
    ): Promise<PreparedPlan> {
        return this.#agent('POST', '/agent/plans', scope, {
            body: plan,
            schema: preparedPlanSchema,
        });
    }

    /** `GET /agent/plans/:id`. */
    plan(planId: string, scope: Scope = {}): Promise<AgentPlanDetail> {
        return this.#agent('GET', `/agent/plans/${pathSegment(planId)}`, scope, {
            schema: agentPlanDetailSchema,
        });
    }

    /** `PATCH /agent/plans/:id/retry-policy`. An empty policy clears it. */
    updateRetryPolicy(
        planId: string,
        policy: { retryAttempts: number; retryDelayMinutes: number } | Record<string, never>,
        scope: Scope = {},
    ): Promise<RetryPolicyPlan> {
        return this.#agent('PATCH', `/agent/plans/${pathSegment(planId)}/retry-policy`, scope, {
            body: policy,
            schema: retryPolicyPlanSchema,
        });
    }

    /** `PATCH /agent/plans/:id/trial`. Null removes the trial. */
    setPlanTrial(
        planId: string,
        trialDays: number | null,
        scope: Scope = {},
    ): Promise<RetryPolicyPlan> {
        return this.#agent('PATCH', `/agent/plans/${pathSegment(planId)}/trial`, scope, {
            body: { trialDays },
            schema: retryPolicyPlanSchema,
        });
    }

    /** `GET /agent/subscriptions`. */
    subscriptions(
        query: {
            plan?: string | undefined;
            status?: string | undefined;
            q?: string | undefined;
            days?: number | undefined;
            page?: number | undefined;
            limit?: number | undefined;
        },
        scope: Scope = {},
    ): Promise<AgentSubscriptionPage> {
        return this.#agent('GET', '/agent/subscriptions', scope, {
            query,
            schema: agentSubscriptionPageSchema,
        });
    }

    /** `GET /agent/subscriptions/:id`. */
    subscription(subscriptionId: string, scope: Scope = {}): Promise<AgentSubscription> {
        return this.#agent('GET', `/agent/subscriptions/${pathSegment(subscriptionId)}`, scope, {
            schema: agentSubscriptionSchema,
        });
    }

    /** `POST /agent/subscriptions/:id/retry`: charges a subscriber. No body. */
    retryCharge(subscriptionId: string, scope: Scope = {}): Promise<RetriedSubscription> {
        return this.#agent(
            'POST',
            `/agent/subscriptions/${pathSegment(subscriptionId)}/retry`,
            scope,
            { schema: retriedSubscriptionSchema },
        );
    }

    /** `GET /agent/access` with a plan: one answer. */
    access(query: AccessQuery & { plan: string }, scope: Scope = {}): Promise<AccessAnswer> {
        return this.#agent('GET', '/agent/access', scope, { query, schema: agentAccessSchema });
    }

    /** `GET /agent/access` without a plan: every plan the customer has. */
    accessList(query: AccessQuery, scope: Scope = {}): Promise<AccessList> {
        return this.#agent('GET', '/agent/access', scope, {
            query,
            schema: agentAccessListSchema,
        });
    }

    /** `GET /agent/events` without a day: the days that had anything, ten a page. */
    eventDays(
        query: EventsQuery & { days?: number | undefined; page?: number | undefined },
        scope: Scope = {},
    ): Promise<AgentEventDays> {
        return this.#agent('GET', '/agent/events', scope, { query, schema: agentEventDaysSchema });
    }

    /** `GET /agent/events?day=`: that day, week or month in full. */
    eventsOn(query: EventsQuery & { day: string }, scope: Scope = {}): Promise<AgentEventLine[]> {
        return this.#agent('GET', '/agent/events', scope, {
            query,
            schema: agentEventLinesSchema,
        });
    }

    /** `GET /agent/events/upcoming`. */
    upcoming(
        query: {
            plan?: string | undefined;
            days?: number | undefined;
            group?: string | undefined;
            q?: string | undefined;
        },
        scope: Scope = {},
    ): Promise<AgentUpcomingLine[]> {
        return this.#agent('GET', '/agent/events/upcoming', scope, {
            query,
            schema: agentUpcomingSchema,
        });
    }

    /** `GET /agent/overview`. */
    overview(
        query: { plan?: string | undefined; days?: number | undefined },
        scope: Scope = {},
    ): Promise<AgentOverview> {
        return this.#agent('GET', '/agent/overview', scope, { query, schema: agentOverviewSchema });
    }

    /** `GET /agent/webhooks`. */
    webhooks(scope: Scope = {}): Promise<WebhookEndpoint[]> {
        return this.#agent('GET', '/agent/webhooks', scope, { schema: webhookEndpointsSchema });
    }

    /** `POST /agent/webhooks`: answers the endpoint with its secret in clear. */
    createWebhook(
        body: { url: string; events: readonly string[]; enabled?: boolean | undefined },
        scope: Scope = {},
    ): Promise<WebhookEndpointWithSecret> {
        return this.#agent('POST', '/agent/webhooks', scope, {
            body,
            schema: webhookEndpointWithSecretSchema,
        });
    }

    /** `PATCH /agent/webhooks/:endpointId`. */
    updateWebhook(
        endpointId: string,
        body: {
            url?: string | undefined;
            events?: readonly string[] | undefined;
            enabled?: boolean | undefined;
        },
        scope: Scope = {},
    ): Promise<UpdatedWebhook> {
        return this.#agent('PATCH', `/agent/webhooks/${pathSegment(endpointId)}`, scope, {
            body,
            schema: updatedWebhookSchema,
        });
    }

    /** `DELETE /agent/webhooks/:endpointId`: 204, which names no project. */
    async deleteWebhook(endpointId: string, scope: Scope = {}): Promise<void> {
        await this.#agent('DELETE', `/agent/webhooks/${pathSegment(endpointId)}`, scope, {
            schema: nothingSchema,
        });
    }

    /** `GET /agent/webhooks/:endpointId/secret`: the signing secret in clear. Never logged. */
    webhookSecret(endpointId: string, scope: Scope = {}): Promise<{ secret: string }> {
        return this.#agent('GET', `/agent/webhooks/${pathSegment(endpointId)}/secret`, scope, {
            schema: webhookSecretSchema,
        });
    }

    /**
     * `POST /agent/webhooks/:endpointId/secret/regenerate`: the old secret keeps
     * signing for `overlapHours`, 0 to 24. No body: 0, it stops at once.
     */
    regenerateWebhookSecret(
        endpointId: string,
        overlapHours: number | undefined,
        scope: Scope = {},
    ): Promise<WebhookEndpointWithSecret> {
        return this.#agent(
            'POST',
            `/agent/webhooks/${pathSegment(endpointId)}/secret/regenerate`,
            scope,
            {
                body: overlapHours === undefined ? undefined : { overlapHours },
                schema: webhookEndpointWithSecretSchema,
            },
        );
    }

    /** `GET /agent/webhooks/:endpointId/deliveries`. */
    webhookDeliveries(
        endpointId: string,
        query: { limit?: number | undefined; startingAfter?: string | undefined },
        scope: Scope = {},
    ): Promise<WebhookDeliveryPage> {
        return this.#agent('GET', `/agent/webhooks/${pathSegment(endpointId)}/deliveries`, scope, {
            query,
            schema: webhookDeliveryPageSchema,
        });
    }

    /** `POST /agent/webhooks/:endpointId/test`: posts to the merchant's endpoint. */
    sendTestWebhook(
        endpointId: string,
        body: { event?: string | undefined },
        scope: Scope = {},
    ): Promise<TestDelivery> {
        return this.#agent('POST', `/agent/webhooks/${pathSegment(endpointId)}/test`, scope, {
            body,
            schema: testDeliverySchema,
        });
    }

    /**
     * A call to a route of a project, as the agent: the one place `project`
     * is put on a request, in the query, under that literal name and last,
     * so no other parameter can stand for it.
     */
    #agent<T>(
        method: string,
        path: string,
        { project, signal }: Scope,
        options: Pick<CallOptions<T>, 'query' | 'body' | 'schema'>,
    ): Promise<T> {
        return this.#call(method, path, {
            ...options,
            as: 'agent',
            query: project === undefined ? options.query : { ...options.query, project },
            signal,
        });
    }

    /** Both credentials, together. The one place either is written on a request. */
    #credentials(): Record<string, string> {
        return {
            Authorization: `Bearer ${this.#token}`,
            [SERVICE_SECRET_HEADER]: revealSecret(this.#serviceSecret),
        };
    }

    /** A text from the API, with a credential it would quote back taken out. */
    #scrub(text: string): string {
        return this.#serviceSecret.scrub(text).replaceAll(this.#token, REDACTED);
    }

    async #call<T>(method: string, path: string, options: CallOptions<T>): Promise<T> {
        const url = apiUrl(this.#baseUrl, path, options.query);
        const timeoutMs = options.timeoutMs ?? this.#timeoutMs;

        const { response, text } = await this.#exchange(
            url,
            {
                method,
                headers: {
                    ...(options.as === 'agent' && this.#credentials()),
                    Accept: 'application/json',
                    'User-Agent': `@mesub/mcp/${VERSION}`,
                    'Mesub-Version': API_VERSION,
                    ...(options.body !== undefined && { 'Content-Type': 'application/json' }),
                },
                ...(options.body !== undefined && { body: JSON.stringify(options.body) }),
                // The credentials go to the Mesub API and nowhere it points at.
                redirect: 'error',
            },
            timeoutMs,
            options.signal,
        );

        const body = parsed(text);
        if (!response.ok) throw this.#errorFrom(response, body === UNREADABLE ? undefined : body);

        // A page, a banner, half an answer: never taken for "nothing", which is what a 204 says.
        const result = options.schema.safeParse(body);
        if (body === UNREADABLE || !result.success) {
            throw new MesubApiError('Mesub answered with a body this server cannot read.', {
                status: response.status,
                code: 'unexpected',
                retryable: false,
            });
        }
        return result.data;
    }

    /**
     * One request and the whole of its answer, under ONE deadline: the
     * headers and the body. An API that answers its headers and then stalls,
     * or drips its body, is given up on like one that never answers.
     *
     * The deadline is raced, not only signalled: aborting the fetch is what
     * frees the socket, and the race is what ends the wait whatever the fetch
     * does with its signal.
     */
    async #exchange(
        url: URL,
        init: RequestInit,
        timeoutMs: number,
        caller: AbortSignal | undefined,
    ): Promise<{ response: Response; text: string }> {
        const abort = new AbortController();
        let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
        let ended: 'deadline' | 'caller' | 'too long' | undefined;

        const end = (why: NonNullable<typeof ended>) => {
            ended ??= why;
            abort.abort();
            // Cancelling the read is what lets go of a body already coming.
            void reader?.cancel().catch(() => {});
        };
        const stopped = new Promise<never>((_resolve, reject) => {
            abort.signal.addEventListener('abort', () => reject(new Error('stopped')), {
                once: true,
            });
        });
        // Nobody may be listening any more when it rejects.
        stopped.catch(() => {});

        const timer = setTimeout(() => end('deadline'), timeoutMs);
        const onCallerLeft = () => end('caller');
        caller?.addEventListener('abort', onCallerLeft, { once: true });
        if (caller?.aborted) end('caller');

        const exchange = (async () => {
            const response = await this.#fetch(url, { ...init, signal: abort.signal });
            const chunks: Uint8Array[] = [];
            let size = 0;
            reader = response.body?.getReader();
            while (reader) {
                const { done, value } = await reader.read();
                if (done) break;
                size += value.byteLength;
                if (size > MAX_RESPONSE_BYTES) {
                    end('too long');
                    throw new Error('too long');
                }
                chunks.push(value);
            }
            return { response, text: Buffer.concat(chunks).toString('utf8') };
        })();
        // The race may be over before it settles.
        exchange.catch(() => {});

        try {
            return await Promise.race([exchange, stopped]);
        } catch {
            end('caller');
            if (ended === 'too long') {
                throw new MesubApiError(
                    'Mesub answered with more than this server reads at once.',
                    {
                        status: null,
                        code: 'response_too_large',
                        retryable: false,
                    },
                );
            }
            // No cause kept, and none of its message: it may quote the URL or a header.
            const message =
                ended === 'deadline'
                    ? `Mesub did not answer within ${timeoutMs} ms.`
                    : 'Could not reach the Mesub API.';
            throw new MesubApiError(message, {
                status: null,
                code: 'unavailable',
                retryable: true,
            });
        } finally {
            clearTimeout(timer);
            caller?.removeEventListener('abort', onCallerLeft);
        }
    }

    /**
     * The error a Mesub error body describes: Nest's `statusCode` and `message`,
     * plus a stable `code` and a `retryable` flag. Without them, as from a proxy
     * in front, the status alone decides.
     */
    #errorFrom(response: Response, body: unknown): MesubApiError {
        const { status } = response;
        const { code, retryable, walletUrl, request_id } = isRecord(body) ? body : {};
        // From the body, or the header when a proxy answered in its place. Kept only in its own shape.
        const requestId = [request_id, response.headers.get('mesub-request-id')].find(
            (value): value is string => typeof value === 'string' && REQUEST_ID.test(value),
        );

        // Scrubbed whole, then cut: a cut must not leave half a credential behind.
        const message = this.#scrub(messageFrom(body, status)).slice(0, MAX_MESSAGE_LENGTH);

        return new MesubApiError(message, {
            status,
            code:
                typeof code === 'string' && /^[a-z0-9_]{1,64}$/.test(code)
                    ? code
                    : codeForStatus(status),
            retryable:
                typeof retryable === 'boolean'
                    ? retryable
                    : status === 408 || status === 429 || status >= 500,
            retryAfterSeconds: retryAfter(response.headers.get('retry-after')),
            // Kept only as an address of the dashboard: never a text to relay.
            walletUrl: isLink(walletUrl) ? walletUrl : null,
            requestId: requestId ?? null,
        });
    }
}

/** `message` is a string, or a list when the validation refused several fields. */
function messageFrom(body: unknown, status: number): string {
    const fallback = `Mesub answered with HTTP ${status}.`;
    if (!isRecord(body)) return fallback;

    const { message } = body;
    const parts = (Array.isArray(message) ? message : [message]).filter(
        (part): part is string => typeof part === 'string' && part !== '',
    );
    return parts.length > 0 ? parts.join('; ') : fallback;
}

/** Seconds, from a `Retry-After` in seconds or as an HTTP date. */
function retryAfter(header: string | null): number | null {
    if (header === null || header.trim() === '') return null;
    const seconds = Number(header);
    const value = Number.isNaN(seconds) ? (Date.parse(header) - Date.now()) / 1000 : seconds;
    return Number.isFinite(value) && value >= 0 ? Math.ceil(value) : null;
}

/** An answer that has a body, and whose body is not JSON. */
const UNREADABLE = Symbol('unreadable');

/** The JSON of an answer. Undefined for an empty one, which is what a 204 is. */
function parsed(text: string): unknown {
    if (text === '') return undefined;
    try {
        return JSON.parse(text);
    } catch {
        return UNREADABLE;
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
