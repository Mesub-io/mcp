import type { Client } from '@modelcontextprotocol/client';

import { DATA_NOTICE } from '../src/text.js';
import { ERROR_META_KEY } from '../src/tools/result.js';
import * as answers from './fixtures/agent-answers.js';
import {
    ACCESS_ID,
    OFFER_ID,
    PLAN_ID,
    POISON,
    RECEIVER,
    refusal,
} from './fixtures/agent-answers.js';
import { connect, fakeMesubApi, startServer, type FakeApi, type TestServer } from './helpers.js';

// The one-time offers of a project and the accesses they share with plans
// (#763): read only. Nothing here prepares or changes an offer.

type Result = Awaited<ReturnType<Client['callTool']>>;
/* eslint-disable @typescript-eslint/no-explicit-any */
type Data = any;

const text = (result: Result) =>
    result.content.map((block) => (block.type === 'text' ? block.text : '')).join('\n');
const sentence = (result: Result) => text(result).split('\n')[0] ?? '';
const codeOf = (result: Result) =>
    (result._meta?.[ERROR_META_KEY] as { code?: string } | undefined)?.code;

describe('the offers and accesses', () => {
    let api: FakeApi;
    let server: TestServer;
    let client: Client;

    beforeAll(async () => {
        api = await fakeMesubApi();
        server = await startServer({ MESUB_API_URL: api.url });
        client = await connect(server.url, { modern: true });
    });
    afterAll(async () => {
        await client.close();
        await server.stop();
        await api.close();
    });
    beforeEach(() => {
        api.calls.length = 0;
    });

    const call = (name: string, args: Record<string, unknown> = {}) =>
        client.callTool({ name, arguments: args });

    describe('list_offers', () => {
        it('returns each offer with its price to quote, its kind and the slug it grants', async () => {
            api.answer(200, answers.offers);
            const result = await call('list_offers', { project: 'Fraise' });

            expect(result.isError).toBeFalsy();
            const data = result.structuredContent as Data;
            expect(data.total).toBe(2);
            expect(data.truncated).toBe(false);
            expect(data.offers[0]).toEqual({
                id: OFFER_ID,
                name: `Pro lifetime ${POISON}`,
                description: `Forever ${POISON}`,
                status: 'ACTIVE',
                access_slug: 'pro',
                access_name: `Pro ${POISON}`,
                token: 'USDC',
                amount: '200000000',
                amount_display: '200 USDC',
                access_kind: 'LIFETIME',
                access_days: null,
                payout_address: RECEIVER,
                stops_with_plans: true,
                created_at: '2026-10-01T12:00:00.000Z',
            });
            expect(data.offers[1]).toMatchObject({
                status: 'ARCHIVED',
                amount_display: '1.5 SOL',
                access_kind: 'PASS',
                access_days: 30,
            });
            expect(sentence(result)).toBe(`2 offers: 1 ACTIVE, 1 ARCHIVED. ${DATA_NOTICE}`);

            expect(api.projectCalls()).toHaveLength(1);
            expect(api.projectCalls()[0]).toMatchObject({
                method: 'GET',
                pathname: '/agent/offers',
            });
            expect(api.projectCalls()[0]?.query).toEqual({ project: 'Fraise' });
        });

        it('says so when the project sells nothing once', async () => {
            api.answer(200, []);
            const result = await call('list_offers');

            expect((result.structuredContent as Data).offers).toEqual([]);
            expect(sentence(result)).toBe('The project sells no one-time offer.');
        });

        it('keeps a status or a kind Mesub added since, and never says it', async () => {
            api.answer(200, [{ ...answers.offers[0], status: 'PAUSED', accessKind: 'SEASON' }]);
            const result = await call('list_offers');

            expect((result.structuredContent as Data).offers[0]).toMatchObject({
                status: 'PAUSED',
                access_kind: 'SEASON',
            });
            expect(sentence(result)).toMatch(/^1 offer: 1 UNKNOWN\./);
        });

        it('shows the raw amount and the asset when the token left the list', async () => {
            const asset = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501';
            api.answer(200, [
                { ...answers.offers[0], token: null, assetId: asset, decimals: null },
            ]);
            const offer = ((await call('list_offers')).structuredContent as Data).offers[0];

            expect(offer.amount_display).toBe(
                `200000000 in the smallest unit of mint ${asset} (decimals unknown)`,
            );
        });

        it('refuses an answer that does not fit, whole', async () => {
            api.answer(200, [{ ...answers.offers[0], amount: 200 }]);
            const result = await call('list_offers');

            expect(result.isError).toBe(true);
            expect(codeOf(result)).toBe('unexpected');
        });

        it("relays Mesub's refusal with its code", async () => {
            api.answer(
                404,
                refusal(404, 'project_not_found', 'No project of yours is called that.'),
            );
            const result = await call('list_offers', { project: 'Nope' });

            expect(result.isError).toBe(true);
            expect(codeOf(result)).toBe('project_not_found');
        });

        it('takes no argument but the project, and calls nothing then', async () => {
            const result = await call('list_offers', { status: 'ACTIVE' });

            expect(result.isError).toBe(true);
            expect(api.projectCalls()).toHaveLength(0);
        });
    });

    describe('list_accesses', () => {
        it('returns each access with the plans and offers that grant it', async () => {
            api.answer(200, answers.accesses);
            const result = await call('list_accesses');

            const data = result.structuredContent as Data;
            expect(data).toEqual({
                accesses: [
                    {
                        id: ACCESS_ID,
                        slug: 'pro',
                        name: `Pro ${POISON}`,
                        plans: [
                            {
                                id: PLAN_ID,
                                slug: 'pro',
                                name: `Pro monthly ${POISON}`,
                                status: 'ACTIVE',
                            },
                        ],
                        offers: [
                            { id: OFFER_ID, name: `Pro lifetime ${POISON}`, status: 'ACTIVE' },
                        ],
                        slug_fixed: true,
                        created_at: '2026-10-01T12:00:00.000Z',
                    },
                ],
                total: 1,
                truncated: false,
            });
            expect(sentence(result)).toBe(
                `1 access, granted by 1 plan and 1 offer. ${DATA_NOTICE}`,
            );
            expect(api.projectCalls()[0]).toMatchObject({
                method: 'GET',
                pathname: '/agent/accesses',
            });
        });

        it('says so when the project has none', async () => {
            api.answer(200, []);
            expect(sentence(await call('list_accesses'))).toBe('The project has no access yet.');
        });

        it('cuts the plans or offers of one access, and says some were left out', async () => {
            const offers = Array.from({ length: 25 }, (_, n) => ({
                id: `coffer${String(n).padStart(18, '0')}`,
                name: 'Pro',
                status: 'ARCHIVED',
            }));
            api.answer(200, [{ ...answers.accesses[0], offers }]);
            const result = await call('list_accesses');

            const data = result.structuredContent as Data;
            expect(data.accesses[0].offers).toHaveLength(20);
            expect(data.truncated).toBe(true);
            expect(sentence(result)).toMatch(
                /granted by 1 plan and 25 offers\. Some were left out\./,
            );
        });

        it('refuses an answer that does not fit, whole', async () => {
            api.answer(200, [{ ...answers.accesses[0], slugFixed: 'yes' }]);
            expect(codeOf(await call('list_accesses'))).toBe('unexpected');
        });
    });
});
