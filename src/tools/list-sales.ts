import * as z from 'zod';

import { MAX_EXTERNAL_ID_LENGTH, type AgentSale } from '../mesub/schemas.js';
import { DATA_NOTICE, plural } from '../text.js';
import { idInput, projectInput } from './inputs.js';
import { assetAmount } from './list-offers.js';
import { externalId } from './shapes.js';
import { defineTool } from './tool.js';

export const MAX_SALES_PAGE = 100;

function saleOut(sale: AgentSale) {
    return {
        id: sale.id,
        offer_id: sale.offer.id,
        offer_name: sale.offer.name,
        access_slug: sale.access.slug,
        external_id: sale.externalId,
        buyer_address: sale.buyerAddress,
        token: sale.token,
        amount_paid: sale.amountPaid,
        amount_paid_display: assetAmount(sale.amountPaid, sale),
        amount_refunded: sale.amountRefunded,
        amount_refunded_display: assetAmount(sale.amountRefunded, sale),
        amount_usd: sale.amountUsd,
        tx_id: sale.txId,
        paid_at: sale.paidAt,
    };
}

export const listSales = defineTool({
    name: 'list_sales',
    title: 'List the one-time sales',
    description:
        'List the paid one-time purchases of the project, newest first, a page at a time: ' +
        "which offer, which customer (the merchant's own id, never an email), the wallet " +
        'that paid, what was paid and refunded, and the transaction. Open and expired ' +
        'checkouts are no sale. Filter by offer or by customer. For totals per ' +
        'token and in dollars use `get_overview`; for the offers `list_offers`. Quote the ' +
        '`_display` amounts. Changes nothing.',
    inputSchema: z.strictObject({
        offer_id: idInput("Only this offer's sales: its id, from `list_offers`.").optional(),
        external_id: z
            .string()
            .min(1)
            .max(MAX_EXTERNAL_ID_LENGTH)
            // eslint-disable-next-line no-control-regex
            .regex(/^[^\u0000-\u001f\u007f]*$/, 'No control characters.')
            .optional()
            .describe("Only this customer's: the merchant's own id for them."),
        limit: z
            .number()
            .int()
            .min(1)
            .max(MAX_SALES_PAGE)
            .optional()
            .describe(`Sales per page, 1 to ${MAX_SALES_PAGE}. 20 when left out.`),
        starting_after: idInput(
            'The id of the last sale of the previous page, for the next one.',
        ).optional(),
        project: projectInput('one'),
    }),
    outputSchema: z.object({
        sales: z.array(
            z.object({
                id: z.string(),
                offer_id: z.string(),
                offer_name: z.string(),
                access_slug: z.string().describe('What the purchase grants.'),
                external_id: externalId,
                buyer_address: z.string().nullable().describe('The wallet that paid.'),
                token: z.string().nullable().describe('Null: a token off the list.'),
                amount_paid: z.string().describe('In the smallest unit of the token.'),
                amount_paid_display: z.string(),
                amount_refunded: z.string(),
                amount_refunded_display: z.string(),
                amount_usd: z.string().nullable().describe('Null: unpriced.'),
                tx_id: z.string().nullable(),
                paid_at: z.string(),
            }),
        ),
        has_more: z
            .boolean()
            .describe('More sales exist: call again with `starting_after` the last id.'),
    }),
    annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
    },
    handler: async (args, { mesub, signal }) => {
        const page = await mesub.sales(
            {
                limit: args.limit,
                startingAfter: args.starting_after,
                offer: args.offer_id,
                externalId: args.external_id,
            },
            { project: args.project, signal },
        );
        const sales = page.data.map(saleOut);

        return {
            data: { sales, has_more: page.hasMore },
            text:
                (sales.length === 0
                    ? 'No sale on this page.'
                    : `${plural(sales.length, 'sale')}, newest first.`) +
                (page.hasMore ? ' More exist: call again with `starting_after`.' : '') +
                ` ${DATA_NOTICE}`,
        };
    },
});
