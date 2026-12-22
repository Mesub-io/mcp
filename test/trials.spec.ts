import type { IncomingMessage, ServerResponse } from 'node:http';

import type { Client } from '@modelcontextprotocol/client';

import { TRIAL_EVENTS } from '../src/mesub/schemas.js';
import { INSTRUCTIONS } from '../src/server.js';
import { ERROR_META_KEY } from '../src/tools/result.js';
import { forgetNetwork } from '../src/tools/tokens.js';
import * as answers from './fixtures/agent-answers.js';
import { PLAN_ID, refusal, WEBHOOK_ID } from './fixtures/agent-answers.js';
import { connect, fakeMesubApi, startServer, type FakeApi, type TestServer } from './helpers.js';
import { HOOK_URL } from './tool-cases.js';

// The free trial of a plan, set by an agent, against the three Mesub APIs a
// connection may meet: one that opened trials, one that keeps them off, and
// today's production, which knows nothing of them and refuses every field,
// filter and event of theirs.

type Result = Awaited<ReturnType<Client['callTool']>>;
/* eslint-disable @typescript-eslint/no-explicit-any */
type Data = any;

const text = (result: Result) =>
    result.content.map((block) => (block.type === 'text' ? block.text : '')).join('\n');
const sentence = (result: Result) => text(result).split('\n')[0] ?? '';
const codeOf = (result: Result) =>
    (result._meta?.[ERROR_META_KEY] as { code?: string } | undefined)?.code;

const REQUIRES = { '@mesub/node': '0.3.0', '@mesub/react': '0.2.0' };
const POLICY = { honoured: true, reason: null, planEndsFirst: false, requires: REQUIRES };
const PRO = { name: 'Pro', token: 'USDC', price: '9.99', period_hours: 720 };
const NOT_FOUND = refusal(404, 'not_found', `Cannot PATCH /agent/plans/${PLAN_ID}/trial`);

/** What `GET /agent/project` says of trials: absent on today's production. */
type Trials = { requires: Record<string, string> } | null | undefined;

describe('free trials, set by an agent', () => {
    let api: FakeApi;
    let server: TestServer;
    let client: Client;

    beforeAll(async () => {
        api = await fakeMesubApi();
        server = await startServer(
            { MESUB_API_URL: api.url },
            { limits: { perConnection: 100_000 } },
        );
        client = await connect(server.url, { modern: true });
        await client.listTools();
    });
    afterAll(async () => {
        await client.close();
        await server.stop();
        await api.close();
    });
    beforeEach(() => forgetNetwork());

    const call = (name: string, args: Record<string, unknown> = {}) =>
        client.callTool({ name, arguments: args });

    /**
     * A Mesub that says `trials` of its project, and answers every other route
     * by its method and path, else as `rest`. Returns what it was sent.
     */
    const mesub = (
        trials: Trials,
        rest: (route: string, body: Data, query: URLSearchParams) => [number, unknown],
    ) => {
        const sent: { route: string; body: Data; query: Record<string, string> }[] = [];
        api.intercept((req: IncomingMessage, res: ServerResponse) => {
            const url = new URL(req.url ?? '/', api.url);
            if (url.pathname === '/agent/whoami') return false;
            const chunks: Buffer[] = [];
            req.on('data', (chunk: Buffer) => chunks.push(chunk));
            req.on('end', () => {
                const raw = Buffer.concat(chunks).toString('utf8');
                const body = raw === '' ? undefined : (JSON.parse(raw) as Data);
                const route = `${req.method} ${url.pathname}`;
                sent.push({ route, body, query: Object.fromEntries(url.searchParams) });
                const { project } = answers;
                const usage = { ...project.usage, ...(trials !== undefined && { trials }) };
                const [status, answer] =
                    route === 'GET /agent/project'
                        ? [200, { ...project, usage }]
                        : rest(route, body, url.searchParams);
                res.writeHead(status, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(answer));
            });
            return true;
        });
        return sent;
    };
    const routes = (sent: { route: string }[]) => sent.map(({ route }) => route);

    describe('get_project', () => {
        it('says what a trial needs, and null when none can be set or Mesub knows none', async () => {
            for (const [trials, served] of [
                [{ requires: REQUIRES }, { requires: REQUIRES }],
                [null, null],
                [undefined, null],
            ] as [Trials, unknown][]) {
                mesub(trials, () => [404, NOT_FOUND]);
                const result = await call('get_project');

                expect((result.structuredContent as Data).usage.trials).toEqual(served);
                expect(sentence(result)).not.toMatch(/trial/);
            }
        });
    });

    describe('set_plan_trial', () => {
        const route = `PATCH /agent/plans/${PLAN_ID}/trial`;

        it('sets a length, and says what it changes and what the checkout needs', async () => {
            const sent = mesub({ requires: REQUIRES }, () => [
                200,
                { ...answers.retriedPolicyPlan, trialDays: 14, trialPolicy: POLICY },
            ]);
            const result = await call('set_plan_trial', { plan_id: PLAN_ID, trial_days: 14 });

            expect(routes(sent)).toEqual(['GET /agent/project', route]);
            expect(sent[1]?.body).toEqual({ trialDays: 14 });
            // The length alone: the rest of the plan did not change, and `get_plan` has it.
            expect(result.structuredContent).toEqual({
                plan_id: PLAN_ID,
                trial_days: 14,
                project: answers.PROJECT_ECHO,
            });
            expect(sentence(result)).toContain(
                'A new subscriber of the plan now gets a free trial of 14 days, and pays when it ' +
                    'ends. The subscriptions that exist do not change.',
            );
            expect(sentence(result)).toContain('@mesub/node 0.3.0 and @mesub/react 0.2.0');
        });

        it('has the app send external_id with a trial set, from both tools, and promises no trial per customer', async () => {
            const reminder =
                'Check that the app sends `external_id`, its own id for the customer, with every ' +
                'checkout: Mesub sees only wallets, and that id is what keeps out a customer the ' +
                "merchant stopped who comes back with another wallet (the plan's trial stays one " +
                'per wallet, with or without it).';
            const says = async (trialDays: number | null, tool: string, args: object) => {
                mesub({ requires: REQUIRES }, (route) =>
                    route === 'POST /agent/plans'
                        ? [201, { ...answers.preparedPlan, trialDays }]
                        : [200, { ...answers.retriedPolicyPlan, trialDays }],
                );
                return sentence(await call(tool, { ...args }));
            };
            const plan_id = PLAN_ID;

            expect(await says(14, 'set_plan_trial', { plan_id, trial_days: 14 })).toContain(
                reminder,
            );
            expect(await says(14, 'prepare_plan', { ...PRO, trial_days: 14 })).toContain(reminder);
            // Without a trial, nothing of it: neither once removed, nor on a plan that has none.
            for (const said of [
                await says(null, 'set_plan_trial', { plan_id, trial_days: null }),
                await says(null, 'prepare_plan', PRO),
            ]) {
                expect(said).not.toContain('external_id');
            }
            // Said in the answer alone: the list every session pays for does not carry it.
            const { tools } = await client.listTools();
            for (const { name, description } of tools) {
                if (['set_plan_trial', 'prepare_plan'].includes(name))
                    expect(description, name).not.toContain('external_id');
            }
        });

        it('removes it whatever trials are, and asks for nothing first', async () => {
            const sent = mesub(null, () => [
                200,
                { ...answers.retriedPolicyPlan, trialDays: null },
            ]);
            const result = await call('set_plan_trial', { plan_id: PLAN_ID, trial_days: null });

            expect(sent.map(({ route: r, body }) => [r, body])).toEqual([
                [route, { trialDays: null }],
            ]);
            expect(sentence(result)).toContain(
                'The plan now gives no free trial: a new subscriber pays from the first day.',
            );
        });

        it('says when nobody can start the trial it holds', async () => {
            const reason =
                'This plan ends before a trial that starts now would, so nobody can subscribe to it any more.';
            mesub({ requires: REQUIRES }, () => [
                200,
                {
                    ...answers.retriedPolicyPlan,
                    trialDays: 14,
                    trialPolicy: { ...POLICY, honoured: false, reason },
                },
            ]);
            const result = await call('set_plan_trial', { plan_id: PLAN_ID, trial_days: 14 });

            expect(sentence(result)).toContain(`Nobody can start its free trial now: "${reason}"`);

            mesub(null, () => [
                200,
                {
                    ...answers.planDetail,
                    plan: {
                        ...answers.planDetail.plan,
                        trialDays: 14,
                        trialPolicy: { ...POLICY, honoured: false, reason },
                    },
                },
            ]);
            expect(sentence(await call('get_plan', { plan_id: PLAN_ID }))).toContain(
                `Nobody can start its free trial now: "${reason}"`,
            );
        });

        it.each([['off', null] as const, ['unknown to Mesub', undefined] as const])(
            'says trials are %s instead of trying',
            async (_label, trials) => {
                const sent = mesub(trials, () => [404, NOT_FOUND]);
                const result = await call('set_plan_trial', { plan_id: PLAN_ID, trial_days: 14 });

                expect(routes(sent)).toEqual(['GET /agent/project']);
                expect(codeOf(result)).toBe('trials_off');
                expect(text(result)).toContain('No free trial can be set on a plan for now.');
                expect(text(result)).toContain('Nothing was changed.');
            },
        );

        it('tells a plan that is not there from a Mesub that has no trials to remove', async () => {
            const args = { plan_id: PLAN_ID, trial_days: null };
            mesub(undefined, () => [404, NOT_FOUND]);
            expect(codeOf(await call('set_plan_trial', args))).toBe('trials_off');

            mesub(null, () => [404, refusal(404, 'not_found', 'This plan does not exist.')]);
            expect(codeOf(await call('set_plan_trial', args))).toBe('not_found');
        });

        it('takes whole days from 1 to 730, or null, and never nothing', async () => {
            const sent = mesub({ requires: REQUIRES }, () => [404, NOT_FOUND]);
            for (const trial_days of [undefined, 0, -1, 1.5, 731, '14']) {
                const result = await call('set_plan_trial', { plan_id: PLAN_ID, trial_days });
                expect(result.isError, String(trial_days)).toBe(true);
            }
            expect(sent).toHaveLength(0);
        });

        it('hands the merchant the lengths Mesub takes, from every tool that meets the refusal', async () => {
            const said =
                'A 29-day trial ends too close to the end of a billing period on Solana to retry ' +
                'a failed first charge. Use 28 or 30 days.';
            mesub({ requires: REQUIRES }, () => [
                400,
                {
                    ...refusal(400, 'trial_length_unavailable', said),
                    shorter_trial_days: 28,
                    longer_trial_days: 30,
                },
            ]);
            for (const [tool, args, nothing] of [
                ['set_plan_trial', { plan_id: PLAN_ID, trial_days: 29 }, 'Nothing was changed.'],
                ['prepare_plan', { ...PRO, trial_days: 29 }, 'Nothing was prepared.'],
                [
                    'update_retry_policy',
                    { plan_id: PLAN_ID, retry_attempts: 9, retry_delay_minutes: 1440 },
                    'Nothing was changed.',
                ],
            ] as const) {
                const result = await call(tool, args);
                expect(text(result), tool).toContain(said);
                expect(text(result), tool).toContain(nothing);
                expect(text(result), tool).toMatch(/[Aa]sk the merchant/);
            }
        });
    });

    describe('prepare_plan', () => {
        const prepared = (over: object) => [201, { ...answers.preparedPlan, ...over }] as const;

        it('prepares a plan with its trial, and says it to repeat', async () => {
            const sent = mesub({ requires: REQUIRES }, () => [
                ...prepared({ trialDays: 14, trialPolicy: POLICY }),
            ]);
            const result = await call('prepare_plan', { ...PRO, trial_days: 14 });

            expect(routes(sent)).toEqual(['GET /agent/project', 'POST /agent/plans']);
            expect(sent[1]?.body).toMatchObject({ name: 'Pro', trialDays: 14 });
            expect((result.structuredContent as Data).plan.trial_days).toBe(14);
            expect(sentence(result)).toContain(
                'A new subscriber gets a free trial of 14 days, and pays when it ends.',
            );
            expect(sentence(result)).toContain('@mesub/node 0.3.0 and @mesub/react 0.2.0');
            expect(sentence(result)).toContain('the end and the free trial to them.');
        });

        it.each([['off', null] as const, ['unknown to Mesub', undefined] as const])(
            'prepares nothing when trials are %s, and says so',
            async (_label, trials) => {
                const sent = mesub(trials, () => [...prepared({})]);
                const result = await call('prepare_plan', { ...PRO, trial_days: 14 });

                expect(routes(sent)).toEqual(['GET /agent/project']);
                expect(codeOf(result)).toBe('trials_off');
                expect(text(result)).toContain('Nothing was prepared.');
            },
        );

        it('never presents a plan whose trial is not the one asked for', async () => {
            for (const [asked, trialDays] of [
                [14, 7],
                [14, null],
                [undefined, 7],
            ]) {
                mesub({ requires: REQUIRES }, () => [...prepared({ trialDays })]);
                const result = await call('prepare_plan', { ...PRO, trial_days: asked });

                expect(codeOf(result)).toBe('prepared_plan_mismatch');
                expect(text(result)).toContain('its free trial');
            }
        });
    });

    describe('the trialing filter and the trial events', () => {
        it('filters the subscribers in a trial', async () => {
            const sent = mesub(null, () => [
                200,
                { ...answers.subscriptionPage, rows: [answers.trialingRow], total: 1 },
            ]);
            const result = await call('list_subscriptions', { status: 'trialing' });

            expect(sent).toHaveLength(1);
            expect(sent[0]?.query).toMatchObject({ status: 'trialing' });
            expect((result.structuredContent as Data).total).toBe(1);
        });

        it('gives an endpoint the trial events', async () => {
            const events = ['subscription.created', ...TRIAL_EVENTS];
            const sent = mesub(null, (route) => [
                route.startsWith('POST') ? 201 : 200,
                route.startsWith('POST') ? answers.echoedWebhookWithSecret : answers.updatedWebhook,
            ]);
            await call('create_webhook', { url: HOOK_URL, events });
            await call('update_webhook', { webhook_id: WEBHOOK_ID, events });

            expect(TRIAL_EVENTS).toHaveLength(3);
            const bodies = sent.filter(({ body }) => body).map(({ body }) => body.events);
            expect(bodies).toEqual([events, events]);
        });
    });

    // What is served today knows no trial: nothing an agent could do on it may fail now.
    describe("on today's production", () => {
        it('answers that nobody is in a trial, where the filter itself is refused', async () => {
            const { subscriptionPage } = answers;
            const sent = mesub(undefined, (_route, _body, query) =>
                query.get('status') === 'trialing'
                    ? [400, refusal(400, 'invalid_request', 'status must be one of all, active')]
                    : [200, subscriptionPage],
            );
            const result = await call('list_subscriptions', { status: 'trialing', q: '7xKX' });

            expect(result.isError).toBeFalsy();
            expect(sent.map(({ query }) => query.status)).toEqual(['trialing', undefined]);
            expect(sent[1]?.query).toMatchObject({ q: '7xKX' });
            expect(result.structuredContent).toMatchObject({
                subscriptions: [],
                total: 0,
                has_more: false,
                next_page: null,
                counts: { late: subscriptionPage.counts.late },
            });
            expect(sentence(result)).toContain('0 of 0 subscriptions');
            expect(sentence(result)).toContain('This Mesub gives no free trial yet');
        });

        it('relays a refusal the filter is not the cause of', async () => {
            const sent = mesub(undefined, () => [400, refusal(400, 'invalid_request', 'Bad q.')]);
            const result = await call('list_subscriptions', { status: 'trialing', q: '7xKX' });

            expect(sent).toHaveLength(2);
            expect(text(result)).toMatch(/^Mesub error invalid_request: Bad q\./);
        });

        it('gives an endpoint every event but those Mesub does not send, and says which', async () => {
            const events = ['subscription.created', ...TRIAL_EVENTS];
            const sent = mesub(undefined, (route) => [
                route.startsWith('POST') ? 201 : 200,
                route.startsWith('POST') ? answers.echoedWebhookWithSecret : answers.updatedWebhook,
            ]);
            for (const result of [
                await call('create_webhook', { url: HOOK_URL, events }),
                await call('update_webhook', { webhook_id: WEBHOOK_ID, events }),
            ]) {
                expect(result.isError).toBeFalsy();
                expect(sentence(result)).toContain(
                    `Left out, since this Mesub does not send them yet: ${TRIAL_EVENTS.join(', ')}.`,
                );
            }
            const bodies = sent.filter(({ body }) => body).map(({ body }) => body.events);
            expect(bodies).toEqual([['subscription.created'], ['subscription.created']]);

            const before = sent.length;
            const alone = await call('create_webhook', { url: HOOK_URL, events: TRIAL_EVENTS });
            expect(codeOf(alone)).toBe('trial_events_unavailable');
            expect(routes(sent.slice(before))).toEqual(['GET /agent/project']);
        });

        it('asks for nothing more, and sends nothing of a trial, when none is named', async () => {
            const sent = mesub(undefined, (route) => {
                if (route === 'POST /agent/plans') return [201, answers.preparedPlan];
                if (route === 'POST /agent/webhooks') return [201, answers.echoedWebhookWithSecret];
                return [200, answers.subscriptionPage];
            });
            for (const [tool, args] of [
                ['prepare_plan', PRO],
                ['create_webhook', { url: HOOK_URL, events: ['subscription.created'] }],
                ['list_subscriptions', {}],
            ] as const) {
                const result = await call(tool, args);
                expect(result.isError, tool).toBeFalsy();
                expect(sentence(result), tool).not.toMatch(/trial/);
            }

            expect(routes(sent)).toEqual([
                'POST /agent/plans',
                'POST /agent/webhooks',
                'GET /agent/subscriptions',
            ]);
            expect(JSON.stringify(sent)).not.toMatch(/trial/i);
        });
    });

    it('says who stops a subscription, and that no tool does nor lets anybody back', async () => {
        const { tools } = await client.listTools();

        expect(INSTRUCTIONS).not.toMatch(/the merchant cannot either/);
        expect(INSTRUCTIONS).toMatch(/Only the subscriber's own wallet cancels/);
        expect(INSTRUCTIONS).toMatch(
            /The merchant can stop one, and let its customer back, where the dashboard offers it/,
        );
        expect(tools.map(({ name }) => name).join(' ')).not.toMatch(/stop|reopen/);
    });
});
