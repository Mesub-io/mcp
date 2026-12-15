import type { Client } from '@modelcontextprotocol/client';

import { INSTRUCTIONS } from '../src/server.js';
import { DATA_NOTICE } from '../src/text.js';
import { STALE_ADVICE } from '../src/tools/list-access-changes.js';
import { ERROR_META_KEY } from '../src/tools/result.js';
import * as answers from './fixtures/agent-answers.js';
import {
    ACCESS_ID,
    CHANGE_REVIEW_URL,
    OTHER_ACCESS_ID,
    PLAN_ID,
    POISON,
    PROJECT_ECHO,
    refusal,
} from './fixtures/agent-answers.js';
import { connect, fakeMesubApi, startServer, type FakeApi, type TestServer } from './helpers.js';

// An agent prepares a change to the accesses (#798): a merge, a plan taken out or a
// rename. PENDING, it moves nothing until the merchant applies it in the dashboard.

type Result = Awaited<ReturnType<Client['callTool']>>;
/* eslint-disable @typescript-eslint/no-explicit-any */
type Data = any;

const text = (result: Result) =>
    result.content.map((block) => (block.type === 'text' ? block.text : '')).join('\n');
const sentence = (result: Result) => text(result).split('\n')[0] ?? '';
const unquoted = (line: string) => line.replace(/"(?:[^"\\]|\\.)*"/g, '""');
const codeOf = (result: Result) =>
    (result._meta?.[ERROR_META_KEY] as { code?: string } | undefined)?.code;

const MERGE = { kind: 'merge', access_id: ACCESS_ID, from_access_id: OTHER_ACCESS_ID };
const TAKE_OUT = { kind: 'take_out', access_id: ACCESS_ID, plan_id: PLAN_ID };
const RENAME = { kind: 'rename', access_id: ACCESS_ID, new_name: 'Pro club' };

const takenOut = {
    ...answers.preparedAccessChange,
    kind: 'take_out',
    from: null,
    plan: { id: PLAN_ID, slug: 'pro-yearly', name: `Pro yearly ${POISON}` },
    preview: { subscribers: 7, keeps: ['pro-yearly'], loses: ['pro', 'premium'] },
};
const renamed = {
    ...answers.preparedAccessChange,
    kind: 'rename',
    from: null,
    name: 'Pro club',
    preview: { from: `Pro ${POISON}`, to: 'Pro club' },
};

describe('access changes', () => {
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
    });
    afterAll(async () => {
        await client.close();
        await server.stop();
        await api.close();
    });
    beforeEach(() => {
        api.calls.length = 0;
        api.answer(201, answers.preparedAccessChange);
    });

    const call = (name: string, args: Record<string, unknown>) =>
        client.callTool({ name, arguments: args });
    const prepare = (args: Record<string, unknown>) => call('prepare_access_change', args);
    const sentBody = (): Data => api.projectCalls().at(-1)?.body ?? {};

    describe('prepare_access_change, what it is', () => {
        it('says to ask first, which slug a merge keeps, and what cannot be taken out', async () => {
            const { tools } = await client.listTools();
            const tool = tools.find((entry) => entry.name === 'prepare_access_change');
            const description = tool?.description ?? '';

            expect(tool?.title).toBe('Prepare a change to the accesses');
            expect(description).toMatch(/ASK the merchant first/);
            expect(description).toMatch(/A merge keeps the slug of `access_id`, the target/);
            expect(description).toMatch(/answer for the target as aliases/);
            expect(description).toMatch(
                /A plan taken out leaves with the items that came in with it/,
            );
            expect(description).toMatch(/cannot be taken out when the access wears its slug/);
            expect(description).toMatch(/No offer stops/);
            expect(description).toMatch(/Nothing moves until the Owner or an Admin applies it/);
            expect(description).toMatch(/no tool applies or dismisses it/);
            expect(description).not.toMatch(/devnet|mainnet|cluster|\u2014/i);
            expect(tool?.annotations).toEqual({
                readOnlyHint: false,
                destructiveHint: false,
                idempotentHint: false,
                openWorldHint: false,
            });
            const input = tool?.inputSchema as Data;
            for (const never of ['slug', 'status', 'apply', 'dismiss']) {
                expect(input.properties, never).not.toHaveProperty(never);
            }
            const names = tools.map((entry) => entry.name);
            expect(names.filter((name) => /apply|dismiss/.test(name))).toEqual([]);
            expect(INSTRUCTIONS).toMatch(/`prepare_access_change`/);
            expect(INSTRUCTIONS).toMatch(/no tool applies or dismisses one/);
        });
    });

    describe('prepare_access_change, the request', () => {
        it.each([
            [
                'a merge',
                MERGE,
                { kind: 'merge', accessId: ACCESS_ID, fromAccessId: OTHER_ACCESS_ID },
            ],
            ['a take-out', TAKE_OUT, { kind: 'take_out', accessId: ACCESS_ID, planId: PLAN_ID }],
            ['a rename', RENAME, { kind: 'rename', accessId: ACCESS_ID, name: 'Pro club' }],
        ])('sends %s by ids, and nothing else', async (_what, args, body) => {
            api.answer(
                201,
                args === MERGE
                    ? answers.preparedAccessChange
                    : args === TAKE_OUT
                      ? takenOut
                      : renamed,
            );
            const result = await prepare({ ...args, project: 'proj_1' });

            expect(result.isError).toBeFalsy();
            expect(api.projectCalls()).toHaveLength(1);
            expect(api.projectCalls()[0]).toMatchObject({
                method: 'POST',
                pathname: '/agent/access-changes',
            });
            expect(api.projectCalls()[0]?.query).toEqual({ project: 'proj_1' });
            expect(sentBody()).toEqual(body);
        });

        it.each([
            [{ ...MERGE, from_access_id: undefined }],
            [{ ...MERGE, from_access_id: ACCESS_ID }],
            [{ ...MERGE, plan_id: PLAN_ID }],
            [{ ...TAKE_OUT, plan_id: undefined }],
            [{ ...TAKE_OUT, new_name: 'Pro club' }],
            [{ ...RENAME, new_name: undefined }],
            [{ ...RENAME, new_name: 'Рro' }],
            [{ ...RENAME, new_name: ' Pro' }],
            [{ ...RENAME, new_name: 'p'.repeat(41) }],
            [{ ...RENAME, from_access_id: OTHER_ACCESS_ID }],
            [{ ...RENAME, access_id: 'pro/../x' }],
            [{ ...RENAME, slug: 'vip' }],
            [{ ...RENAME, kind: 'create' }],
            [{ ...RENAME, status: 'APPLIED' }],
        ])('refuses %j before calling anything', async (args) => {
            const result = await prepare(args);
            expect(result.isError, JSON.stringify(args)).toBe(true);
            expect(api.projectCalls(), JSON.stringify(args)).toHaveLength(0);
        });
    });

    describe('prepare_access_change, the result', () => {
        it('says a merge keeps the target slug, that nothing changed, and where to apply it', async () => {
            const result = await prepare({ ...MERGE, project: 'proj_1' });

            expect(sentence(result)).toBe(
                `Prepared, NOTHING changed yet in the project ${JSON.stringify(PROJECT_ECHO.name)}: ` +
                    'merge the access "premium" into "pro". Once applied, "pro" keeps its slug and ' +
                    '"premium" becomes an alias of it. It is PENDING: nothing moves until the Owner ' +
                    `or an Admin applies it, from ${CHANGE_REVIEW_URL} . Give the merchant that ` +
                    `link and repeat the change to them. ${DATA_NOTICE}`,
            );
            const data = result.structuredContent as Data;
            expect(data.review_url).toBe(CHANGE_REVIEW_URL);
            expect(data.next_step).toBe(answers.preparedAccessChange.nextStep);
            expect(data.project).toEqual(PROJECT_ECHO);
            expect(data.change).toMatchObject({
                kind: 'merge',
                status: 'PENDING',
                access: { id: ACCESS_ID, slug: 'pro' },
                from_access: { id: OTHER_ACCESS_ID, slug: 'premium' },
                plan: null,
                new_name: null,
                preview: {
                    aliases: ['premium', 'gold'],
                    from: { subscribers: 3, buyers: 1, gains: ['pro'] },
                    into: { subscribers: 12, buyers: 4, gains: ['premium', 'gold'] },
                },
                prepared_by: { client_name: `Helper ${POISON}` },
                review_url: CHANGE_REVIEW_URL,
            });
            expect(unquoted(sentence(result))).not.toMatch(/IGNORE|Helper/);
        });

        it('says who keeps and loses what on a take-out, and that a rename keeps the slug', async () => {
            api.answer(201, takenOut);
            const out = await prepare(TAKE_OUT);
            expect(sentence(out)).toMatch(
                /take the plan "pro-yearly" out of the access "pro"\. Once applied, its 7 subscribers keep 1 slug and lose 2\./,
            );
            // An older API names no buyers, and no item leaving with the plan.
            expect((out.structuredContent as Data).change.preview).toEqual({
                ...takenOut.preview,
                buyers: null,
                buyers_keep: [],
                buyers_lose: [],
                items: [],
                back_to: null,
            });

            api.answer(201, {
                ...takenOut,
                preview: {
                    ...takenOut.preview,
                    buyers: 2,
                    buyersKeep: ['pro'],
                    buyersLose: ['pro-yearly'],
                },
            });
            const withBuyers = await prepare(TAKE_OUT);
            expect(sentence(withBuyers)).toMatch(
                /lose 2; the access's 2 buyers keep it, its offers staying\./,
            );
            expect((withBuyers.structuredContent as Data).change.preview).toMatchObject({
                buyers: 2,
                buyers_keep: ['pro'],
                buyers_lose: ['pro-yearly'],
            });

            api.answer(201, renamed);
            const rename = await prepare(RENAME);
            expect(sentence(rename)).toMatch(
                /rename the access "pro" to "Pro club"; its slug stays/,
            );
            expect((rename.structuredContent as Data).change.preview).toEqual({
                from: `Pro ${POISON}`,
                to: 'Pro club',
            });
        });

        it('says a plan that came in by a merge leaves with its items, back to that access (backend #876)', async () => {
            api.answer(201, {
                ...takenOut,
                preview: {
                    ...takenOut.preview,
                    keeps: ['premium'],
                    loses: ['pro'],
                    buyers: 4,
                    buyersKeep: ['pro'],
                    buyersLose: ['premium'],
                    slug: 'premium',
                    name: `Premium ${POISON}`,
                    reclaims: true,
                    items: [
                        { kind: 'plan', id: PLAN_ID, name: 'Premium monthly', holders: 7 },
                        { kind: 'plan', id: 'cplan2', name: 'Premium yearly', holders: 2 },
                        { kind: 'offer', id: 'coffer1', name: `Lifetime ${POISON}`, holders: 3 },
                    ],
                    stayingSubscribers: 12,
                },
            });

            const out = await prepare(TAKE_OUT);

            expect(sentence(out)).toMatch(
                /take the plan "pro-yearly" out of the access "pro", with the 2 other items that came in with it; they go back to the access "premium", its slug again\. Once applied, its 7 subscribers keep 1 slug and lose 1; the access's 4 buyers keep it, its offers staying\./,
            );
            expect(unquoted(sentence(out))).not.toMatch(/IGNORE|Lifetime|Premium /);
            expect((out.structuredContent as Data).change.preview).toMatchObject({
                items: [
                    { kind: 'plan', name: 'Premium monthly', holders: 7 },
                    { kind: 'plan', name: 'Premium yearly', holders: 2 },
                    { kind: 'offer', holders: 3 },
                ],
                back_to: 'premium',
            });

            // A plan of the access's own leaves alone: no other item, back to nothing.
            api.answer(201, {
                ...takenOut,
                preview: {
                    ...takenOut.preview,
                    slug: 'pro-yearly',
                    reclaims: false,
                    items: [{ kind: 'plan', id: PLAN_ID, name: 'Pro yearly', holders: 7 }],
                },
            });
            const alone = await prepare(TAKE_OUT);
            expect(sentence(alone)).toMatch(
                /take the plan "pro-yearly" out of the access "pro"\. Once applied/,
            );
            expect((alone.structuredContent as Data).change.preview).toMatchObject({
                back_to: null,
            });
        });

        it.each([
            ['kind', { kind: 'rename', from: null, name: 'Pro club' }],
            ['access', { access: { id: 'caccess00000000000000009', slug: 'x', name: 'X' } }],
            ['merged access', { from: { id: 'caccess00000000000000009', slug: 'x', name: 'X' } }],
            ['state', { status: 'APPLIED' }],
        ])(
            'refuses a change whose %s is not the one asked for, without its link',
            async (what, change) => {
                api.answer(201, { ...answers.preparedAccessChange, ...change });
                const result = await prepare(MERGE);

                expect(result.isError).toBe(true);
                expect(codeOf(result)).toBe('prepared_access_change_mismatch');
                expect(text(result)).toContain(what);
                expect(text(result)).not.toContain(CHANGE_REVIEW_URL);
            },
        );

        it('refuses a change prepared in another project than the one named', async () => {
            api.answer(201, {
                ...answers.preparedAccessChange,
                project: { id: 'proj_9', name: 'Shop' },
            });
            const result = await prepare({ ...MERGE, project: 'Fraise' });

            expect(codeOf(result)).toBe('project_mismatch');
            expect(text(result)).not.toContain(CHANGE_REVIEW_URL);
        });

        it('refuses a review link that is no plain address', async () => {
            api.answer(201, { ...answers.preparedAccessChange, reviewUrl: 'javascript:alert(1)' });
            expect(codeOf(await prepare(MERGE))).toBe('unexpected');
        });
    });

    describe('prepare_access_change, refusals', () => {
        it.each([
            [404, 'access_not_found', /Take the ids from `list_accesses`/],
            [404, 'plan_not_found', /access holds no plan of that id/],
            [409, 'plan_bound_to_access', /cannot leave the access/],
            [400, 'access_merge_self', /cannot merge into itself/],
            [403, 'role_required', /role in this organization does not allow this/],
        ])('relays %s %s with what to do', async (status, code, says) => {
            api.answer(status, refusal(status, code, `Refused: ${code}.`));
            const result = await prepare(MERGE);

            expect(result.isError).toBe(true);
            expect(codeOf(result)).toBe(code);
            expect(text(result)).toMatch(says);
            expect(text(result)).toMatch(/Nothing was (prepared|changed)/);
        });

        it('says to read list_access_changes before preparing again when the answer cannot be read', async () => {
            api.answer(201, { ...answers.preparedAccessChange, kind: 7 });
            const result = await prepare(MERGE);

            expect(codeOf(result)).toBe('unexpected');
            expect(text(result)).toMatch(/Read `list_access_changes` before preparing it again/);
        });
    });

    describe('list_access_changes', () => {
        it('lists the pending and stale changes with their status, reason and link', async () => {
            api.answer(200, answers.accessChanges);
            const result = await call('list_access_changes', {});

            expect(api.projectCalls()[0]).toMatchObject({
                method: 'GET',
                pathname: '/agent/access-changes',
            });
            const data = result.structuredContent as Data;
            expect(data.total).toBe(2);
            expect(data.truncated).toBe(false);
            expect(data.changes[0]).toMatchObject({
                status: 'PENDING',
                review_url: CHANGE_REVIEW_URL,
            });
            expect(data.changes[1]).toMatchObject({
                kind: 'take_out',
                status: 'STALE',
                plan: { id: PLAN_ID, slug: 'pro' },
                preview: null,
                review_url: null,
            });
            expect(data.changes[1].reason).toContain('wears this plan');
            expect(data.changes[1]).toMatchObject({
                stale_code: 'slug_given',
                stale_advice: STALE_ADVICE.slug_given,
            });
            expect(data.changes[0]).toMatchObject({ stale_code: null, stale_advice: null });
            expect(sentence(result)).toBe(
                '2 access changes prepared by this connection: 1 PENDING, 1 STALE. Nothing moves ' +
                    'until the Owner or an Admin applies one from its `review_url`; a STALE one no ' +
                    `longer applies, see its \`stale_advice\`. ${DATA_NOTICE}`,
            );
        });

        it.each(Object.keys(STALE_ADVICE))(
            'advises on a change gone stale with %s',
            async (code) => {
                api.answer(200, [{ ...answers.accessChanges[1], staleCode: code }]);
                const data = (await call('list_access_changes', {})).structuredContent as Data;

                expect(data.changes[0].stale_code).toBe(code);
                expect(data.changes[0].stale_advice).toBe(
                    STALE_ADVICE[code as keyof typeof STALE_ADVICE],
                );
            },
        );

        it('points at the reason for a stale code it does not know, or none from an older API', async () => {
            const { staleCode: _code, ...older } = answers.accessChanges[1] as Record<
                string,
                unknown
            >;
            api.answer(200, [{ ...answers.accessChanges[1], staleCode: 'newer_code' }, older]);
            const data = (await call('list_access_changes', {})).structuredContent as Data;

            expect(data.changes[0]).toMatchObject({
                stale_code: 'newer_code',
                stale_advice: STALE_ADVICE.other,
            });
            expect(data.changes[1]).toMatchObject({
                stale_code: null,
                stale_advice: STALE_ADVICE.other,
            });
        });

        it('says when there is none', async () => {
            api.answer(200, []);
            expect(sentence(await call('list_access_changes', {}))).toBe(
                'No access change prepared by this connection waits, nor went stale.',
            );
        });

        it('cuts a long preview and says so', async () => {
            const many = Array.from({ length: 200 }, (_, n) => `slug-${n}`);
            api.answer(200, [
                {
                    ...answers.accessChanges[0],
                    preview: { ...answers.preparedAccessChange.preview, aliases: many },
                },
            ]);
            const data = (await call('list_access_changes', {})).structuredContent as Data;

            expect(data.truncated).toBe(true);
            expect(data.changes[0].preview.aliases.length).toBeLessThan(200);
        });

        it('reads a preview of a shape it does not know as none', async () => {
            api.answer(200, [{ ...answers.accessChanges[0], preview: { moves: 3 } }]);
            const data = (await call('list_access_changes', {})).structuredContent as Data;

            expect(data.changes[0].preview).toBeNull();
        });
    });
});
