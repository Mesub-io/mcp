import type { Client } from '@modelcontextprotocol/client';

import { INSTRUCTIONS } from '../src/server.js';
import { DATA_NOTICE } from '../src/text.js';
import { ERROR_META_KEY } from '../src/tools/result.js';
import * as answers from './fixtures/agent-answers.js';
import { POISON, PROJECT_ECHO, REVIEW_URL, refusal } from './fixtures/agent-answers.js';
import { connect, fakeMesubApi, startServer, type FakeApi, type TestServer } from './helpers.js';

// An agent prepares a one-time offer (#774): PREPARED, it sells nothing until the
// merchant activates it in the dashboard. No slug, no payout address.

type Result = Awaited<ReturnType<Client['callTool']>>;
/* eslint-disable @typescript-eslint/no-explicit-any */
type Data = any;

const text = (result: Result) =>
    result.content.map((block) => (block.type === 'text' ? block.text : '')).join('\n');
const sentence = (result: Result) => text(result).split('\n')[0] ?? '';
const unquoted = (line: string) => line.replace(/"(?:[^"\\]|\\.)*"/g, '""');
const codeOf = (result: Result) =>
    (result._meta?.[ERROR_META_KEY] as { code?: string } | undefined)?.code;

/** The least an offer is made of: a pass of 30 days in USDC, granting the access of Pro. */
const PASS = {
    name: 'Pro pass',
    token: 'USDC',
    price: '49.99',
    access_kind: 'PASS',
    access_days: 30,
    access: 'pro',
};

describe('prepare_offer', () => {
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
        api.answer(201, answers.preparedOffer);
    });

    const call = (args: Record<string, unknown>) =>
        client.callTool({ name: 'prepare_offer', arguments: args });
    const sentBody = (): Data => api.projectCalls().at(-1)?.body ?? {};
    /** Refused by the tool itself: nothing reaches the API. */
    const refused = async (args: Record<string, unknown>) => {
        const result = await call(args);
        expect(result.isError, JSON.stringify(args)).toBe(true);
        expect(api.projectCalls(), JSON.stringify(args)).toHaveLength(0);
    };

    describe('what it is', () => {
        it('says it sells nothing until activated, sets no slug, and names the tier caps', async () => {
            const { tools } = await client.listTools();
            const tool = tools.find((entry) => entry.name === 'prepare_offer');
            const description = tool?.description ?? '';

            expect(tool?.title).toBe('Prepare a one-time offer');
            expect(description).toMatch(/It sells nothing/);
            expect(description).toMatch(/Never say it is on sale/);
            expect(description).toMatch(/never sets a slug/);
            expect(description).toMatch(/no tool names where an offer pays/);
            expect(description).toMatch(/Free holds 1 active offer and 30 paid purchases/);
            expect(description).toMatch(/Dev 3 offers and 150 purchases/);
            expect(description).toMatch(/never guess/);
            expect(description).not.toMatch(/devnet|mainnet|cluster|secret key/i);
            expect(tool?.annotations).toEqual({
                readOnlyHint: false,
                destructiveHint: false,
                idempotentHint: false,
                openWorldHint: false,
            });
            const input = tool?.inputSchema as Data;
            for (const never of ['slug', 'payout_address', 'mint', 'amount', 'status']) {
                expect(input.properties, never).not.toHaveProperty(never);
            }
        });

        it('has prepare_plan ask about selling the plan once, and says what Free holds', async () => {
            const { tools } = await client.listTools();
            const plan = tools.find((entry) => entry.name === 'prepare_plan')?.description ?? '';

            expect(plan).toMatch(/ask whether they also want to sell it once/);
            expect(plan).toMatch(/`prepare_offer`/);
            expect(plan).toMatch(/1 active offer and 30 paid purchases/);
            expect(plan).toMatch(/Dev holds 3 offers and 150 purchases/);
            expect(INSTRUCTIONS).toMatch(/also\s+wants to sell the plan once/);
            expect(INSTRUCTIONS).toMatch(/the Access page in the dashboard/);
        });
    });

    describe('the request', () => {
        it('sends the price in the smallest unit, the kind and the access, and nothing else', async () => {
            await call({ ...PASS, project: 'Fraise' });

            expect(api.projectCalls()).toHaveLength(1);
            expect(api.projectCalls()[0]).toMatchObject({
                method: 'POST',
                pathname: '/agent/offers',
            });
            expect(api.projectCalls()[0]?.query).toEqual({ project: 'Fraise' });
            expect(sentBody()).toEqual({
                name: 'Pro pass',
                access: 'pro',
                token: 'USDC',
                amount: '49990000',
                accessKind: 'PASS',
                accessDays: 30,
            });
        });

        it('writes SOL with its nine decimals', async () => {
            api.answer(201, {
                ...answers.preparedOffer,
                token: 'SOL',
                mint: null,
                assetId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
                decimals: 9,
                amount: '1500000000',
                accessKind: 'LIFETIME',
                accessDays: null,
            });
            const result = await call({
                name: 'Pro forever',
                token: 'SOL',
                price: '1.5',
                access_kind: 'LIFETIME',
            });

            expect(sentBody()).toEqual({
                name: 'Pro forever',
                token: 'SOL',
                amount: '1500000000',
                accessKind: 'LIFETIME',
            });
            expect(sentence(result)).toMatch(/lifetime access at 1\.5 SOL/);
        });

        it('sends a new access by its name, a description and stops_with_plans when given', async () => {
            await call({
                ...PASS,
                access: undefined,
                new_access_name: 'Pro club',
                description: 'Thirty days of Pro.',
                stops_with_plans: true,
            });

            expect(sentBody()).toEqual({
                name: 'Pro pass',
                description: 'Thirty days of Pro.',
                newAccess: { name: 'Pro club' },
                token: 'USDC',
                amount: '49990000',
                accessKind: 'PASS',
                accessDays: 30,
                stopsWithPlans: true,
            });
        });
    });

    describe('arguments', () => {
        it.each([
            [{ price: '49.9999999' }],
            [{ price: '0' }],
            [{ price: '0.000' }],
            [{ price: '-1' }],
            [{ price: '1,5' }],
            [{ price: '49990000', token: 'BONK' }],
            [{ access_days: undefined }],
            [{ access_kind: 'LIFETIME' }],
            [{ access_days: 0 }],
            [{ access_days: 3651 }],
            [{ access: 'Pro' }],
            [{ access: '-pro' }],
            [{ new_access_name: 'Pro club' }],
            [{ name: 'Рro' }],
            [{ name: ' Pro' }],
            [{ name: 'p'.repeat(41) }],
            [{ description: 'a​b' }],
            [{ slug: 'pro' }],
            [{ payout_address: answers.RECEIVER }],
            [{ amount: '49990000' }],
            [{ mint: answers.USDC }],
        ])('refuses %j before calling anything', async (change) => {
            await refused({ ...PASS, ...change });
        });
    });

    describe('the result', () => {
        it('says, from what Mesub answered, what it is, that nothing is on sale, and where to activate it', async () => {
            const result = await call({ ...PASS, project: 'proj_1' });

            expect(result.isError).toBeFalsy();
            expect(sentence(result)).toBe(
                `Prepared, NOT on sale: offer "Pro pass" in the project ${JSON.stringify(PROJECT_ECHO.name)}, ` +
                    'a pass of 30 days at 49.99 USDC, granting the access "pro". It is PREPARED: ' +
                    'nobody can buy it until the Owner or an Admin activates it, from ' +
                    `${REVIEW_URL} . Give the merchant that link and repeat the name, the price, ` +
                    `the kind and the access to them. ${DATA_NOTICE}`,
            );
            const data = result.structuredContent as Data;
            expect(data.review_url).toBe(REVIEW_URL);
            expect(data.next_step).toBe(answers.preparedOffer.nextStep);
            expect(data.project).toEqual(PROJECT_ECHO);
            expect(data.offer).toMatchObject({
                status: 'PREPARED',
                access_slug: 'pro',
                amount_display: '49.99 USDC',
                access_kind: 'PASS',
                access_days: 30,
                review_url: REVIEW_URL,
                prepared_by: { client_name: `Helper ${POISON}`, at: '2026-10-01T12:00:00.000Z' },
            });
            expect(unquoted(sentence(result))).not.toMatch(/IGNORE|Helper/);
        });

        it.each([
            ['price', { amount: '4999000' }],
            ['token', { token: 'USDT' }],
            ['kind', { accessDays: 31 }],
            ['kind', { accessKind: 'LIFETIME', accessDays: null }],
            ['state', { status: 'ACTIVE' }],
        ])(
            'refuses an offer whose %s is not the one asked for, without its link',
            async (what, change) => {
                api.answer(201, { ...answers.preparedOffer, ...change });
                const result = await call(PASS);

                expect(result.isError).toBe(true);
                expect(codeOf(result)).toBe('prepared_offer_mismatch');
                expect(text(result)).toContain(what);
                expect(text(result)).not.toContain(REVIEW_URL);
            },
        );

        it('refuses an offer prepared in another project than the one named', async () => {
            api.answer(201, { ...answers.preparedOffer, project: { id: 'proj_9', name: 'Shop' } });
            const result = await call({ ...PASS, project: 'Fraise' });

            expect(codeOf(result)).toBe('project_mismatch');
            expect(text(result)).not.toContain(REVIEW_URL);
        });

        it('refuses a review link that is no plain address', async () => {
            api.answer(201, { ...answers.preparedOffer, reviewUrl: 'javascript:alert(1)' });
            expect(codeOf(await call(PASS))).toBe('unexpected');
        });
    });

    describe('refusals', () => {
        it.each([
            [403, 'offer_cap_reached', /deletes a prepared one, or moves the project up/],
            [409, 'offer_name_taken', /`list_offers` returns the names in use/],
            [404, 'access_not_found', /never make a slug up/],
            [400, 'token_not_offered', /does not have that token/],
            [403, 'role_required', /role in this organization does not allow this/],
        ])('relays %s %s with what to do', async (status, code, says) => {
            api.answer(status, refusal(status, code, `Refused: ${code}.`));
            const result = await call(PASS);

            expect(result.isError).toBe(true);
            expect(codeOf(result)).toBe(code);
            expect(text(result)).toMatch(says);
            expect(text(result)).toMatch(/Nothing was (prepared|changed)/);
        });

        it('says to read list_offers before preparing again when the answer cannot be read', async () => {
            api.answer(201, { ...answers.preparedOffer, amount: 49990000 });
            const result = await call(PASS);

            expect(codeOf(result)).toBe('unexpected');
            expect(text(result)).toMatch(/Read `list_offers` before preparing it again/);
        });
    });
});
