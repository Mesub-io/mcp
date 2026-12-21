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
                logo_url: 'https://api.mesub.io/logos/pro.png',
                status: 'ACTIVE',
                access_slug: 'pro',
                access_name: `Pro ${POISON}`,
                token: 'USDC',
                amount: '200000000',
                amount_display: '200 USDC',
                access_kind: 'LIFETIME',
                access_days: null,
                amount_usd: '200.00',
                payout_address: RECEIVER,
                receiver_missing_since: '2026-10-01T12:00:00.000Z',
                stops_with_plans: true,
                prepared_by: null,
                review_url: null,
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

        it('drops a logo that is no plain address, and reads an API without logo or missing payout', async () => {
            const { logoUrl: _logo, receiverMissingSince: _missing, ...older } = answers.offers[0]!;
            api.answer(200, [{ ...answers.offers[0], logoUrl: 'javascript:alert(1)' }, older]);
            const { offers } = (await call('list_offers')).structuredContent as Data;

            expect(offers[0].logo_url).toBeNull();
            expect(offers[1]).toMatchObject({ logo_url: null, receiver_missing_since: null });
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
                        aliases: ['premium'],
                        plans: [
                            {
                                id: PLAN_ID,
                                slug: 'pro',
                                name: `Pro monthly ${POISON}`,
                                status: 'ACTIVE',
                                fixed: true,
                                fixed_reason: 'gives_slug',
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

        it('reads an access of an API that serves no alias nor why a plan is fixed', async () => {
            const [access] = answers.accesses as Data[];
            const { aliases: _aliases, ...older } = access;
            api.answer(200, [
                { ...older, plans: [{ id: PLAN_ID, slug: 'pro', name: null, status: 'ACTIVE' }] },
            ]);
            const data = (await call('list_accesses')).structuredContent as Data;

            expect(data.accesses[0].aliases).toEqual([]);
            expect(data.accesses[0].plans[0]).toMatchObject({ fixed: null, fixed_reason: null });
        });

        it('sends the agent to prepare_access_change, and the rest to the dashboard', async () => {
            const { tools } = await client.listTools();
            const description = tools.find((tool) => tool.name === 'list_accesses')?.description;

            expect(description).toMatch(/ask the merchant then use `prepare_access_change`/);
            expect(description).toMatch(/the Access page in the dashboard/);
            expect(description).toMatch(/Nobody sets a slug/);
        });
    });

    describe('list_offers, on a prepared offer', () => {
        it('returns who prepared it and where it is reviewed', async () => {
            const { nextStep: _next, project: _project, ...offer } = answers.preparedOffer;
            api.answer(200, [offer]);
            const result = await call('list_offers');

            expect((result.structuredContent as Data).offers[0]).toMatchObject({
                status: 'PREPARED',
                prepared_by: { client_name: `Helper ${POISON}`, at: '2026-10-01T12:00:00.000Z' },
                review_url: answers.REVIEW_URL,
                amount_display: '49.99 USDC',
                amount_usd: '49.99',
            });
            expect(sentence(result)).toBe(`1 offer: 1 PREPARED. ${DATA_NOTICE}`);
        });

        it('refuses a review link that is no plain address', async () => {
            api.answer(200, [{ ...answers.offers[0], reviewUrl: 'javascript:alert(1)' }]);
            expect(codeOf(await call('list_offers'))).toBe('unexpected');
        });

        it('reads an offer of an API older than prepared offers and prices', async () => {
            const {
                mint: _mint,
                amountUsd: _usd,
                preparedBy: _by,
                reviewUrl: _review,
                ...older
            } = answers.offers[0] as Data;
            api.answer(200, [older]);
            const offer = ((await call('list_offers')).structuredContent as Data).offers[0];

            expect(offer).toMatchObject({ amount_usd: null, prepared_by: null, review_url: null });
        });
    });

    describe('list_sales', () => {
        it('returns each sale with its amounts to quote, and pages by cursor', async () => {
            api.answer(200, answers.sales);
            const result = await call('list_sales', {
                offer_id: OFFER_ID,
                external_id: 'cus_42',
                limit: 10,
                starting_after: answers.SALE_ID,
                project: 'Fraise',
            });

            expect(result.isError).toBeFalsy();
            expect(result.structuredContent).toEqual({
                sales: [
                    {
                        id: answers.SALE_ID,
                        offer_id: OFFER_ID,
                        offer_name: `Pro lifetime ${POISON}`,
                        access_slug: 'pro',
                        external_id: answers.EXTERNAL_ID,
                        buyer_address: answers.WALLET,
                        token: 'USDC',
                        amount_paid: '200000000',
                        amount_paid_display: '200 USDC',
                        amount_refunded: '0',
                        amount_refunded_display: '0 USDC',
                        amount_usd: '200.00',
                        tx_id: answers.SIGNATURE,
                        paid_at: '2026-10-01T12:00:00.000Z',
                    },
                ],
                has_more: true,
            });
            expect(sentence(result)).toBe(
                `1 sale, newest first. More exist: call again with \`starting_after\`. ${DATA_NOTICE}`,
            );
            expect(api.projectCalls()[0]).toMatchObject({
                method: 'GET',
                pathname: '/agent/sales',
            });
            expect(api.projectCalls()[0]?.query).toEqual({
                offer: OFFER_ID,
                externalId: 'cus_42',
                limit: '10',
                startingAfter: answers.SALE_ID,
                project: 'Fraise',
            });
        });

        it('sends nothing but the project when nothing filters', async () => {
            api.answer(200, { data: [], hasMore: false });
            const result = await call('list_sales');

            expect(sentence(result)).toBe(`No sale on this page. ${DATA_NOTICE}`);
            expect(api.projectCalls()[0]?.query).toEqual({});
        });

        it('never reads an email of the buyer, even when one is served', async () => {
            api.answer(200, {
                ...answers.sales,
                data: [{ ...answers.sales.data[0], email: 'ada@example.test' }],
            });
            expect(JSON.stringify(await call('list_sales'))).not.toContain('ada@example.test');
        });

        it.each([
            [{ limit: 0 }],
            [{ limit: 101 }],
            [{ offer_id: '../plans' }],
            [{ external_id: 'a\u0000b' }],
            [{ email: 'ada@example.test' }],
        ])('refuses %j before calling anything', async (args) => {
            const result = await call('list_sales', args);

            expect(result.isError).toBe(true);
            expect(api.projectCalls()).toHaveLength(0);
        });

        it('refuses an answer that does not fit, whole', async () => {
            api.answer(200, { ...answers.sales, hasMore: 'yes' });
            expect(codeOf(await call('list_sales'))).toBe('unexpected');
        });
    });

    describe('get_overview, on the one-time sales', () => {
        it('sums them per token, with the amount to quote, and counts them in its sentence', async () => {
            api.answer(200, answers.overviewWithSales);
            const result = await call('get_overview');
            const { sales } = (result.structuredContent as Data).overview;

            expect(sales.current).toMatchObject({ count: 3, amount_usd: '400.00', unpriced: 1 });
            expect(sales.current.by_token[0]).toMatchObject({
                amount_display: '400 USDC',
                amount_usd: '400.00',
                token: { symbol: 'USDC', mint: answers.USDC, decimals: 6 },
            });
            expect(sales.current.by_token[1]).toMatchObject({
                amount_display: `1 of mint ${answers.OTHER_MINT}`,
                amount_usd: null,
            });
            expect(sales.previous).toEqual({ count: 0, amount_usd: '0' });
            expect(sentence(result)).toMatch(/ 3 one-time sales \(`sales`\)\. Every text/);
        });

        it('returns null for the sales of an API that does not sum them', async () => {
            api.answer(200, answers.overview);
            const result = await call('get_overview');

            expect((result.structuredContent as Data).overview.sales).toBeNull();
            expect(sentence(result)).not.toMatch(/one-time/);
        });
    });

    describe('check_access, on a purchase', () => {
        const purchased = {
            ...answers.stoppedAccessAnswer,
            plan: 'pro',
            access: true,
            source: 'purchase',
            access_until: null,
        };

        it('says what grants it, and a lifetime has no end', async () => {
            api.answer(200, purchased);
            const result = await call('check_access', { external_id: 'cus_42', plan: 'premium' });

            expect((result.structuredContent as Data).plans[0]).toMatchObject({
                access: true,
                source: 'purchase',
                access_until: null,
            });
            expect(sentence(result)).toMatch(
                /^Access is granted on that slug through a purchase: /,
            );
            expect(api.projectCalls()[0]?.query).toEqual({
                external_id: 'cus_42',
                plan: 'premium',
            });
        });

        it('says nothing of a source it does not know, and keeps it as data', async () => {
            api.answer(200, { ...purchased, source: 'gift' });
            const result = await call('check_access', { wallet: answers.WALLET, plan: 'pro' });

            expect((result.structuredContent as Data).plans[0].source).toBe('gift');
            expect(sentence(result)).toMatch(/through a UNKNOWN:/);
        });

        it('reads an answer of an API older than the source', async () => {
            const { source: _source, ...older } = answers.accessAnswer;
            api.answer(200, older);
            const result = await call('check_access', { wallet: answers.WALLET, plan: 'pro' });

            expect((result.structuredContent as Data).plans[0].source).toBeNull();
            expect(sentence(result)).toMatch(/^Access is granted on that slug: status/);
        });
    });
});
