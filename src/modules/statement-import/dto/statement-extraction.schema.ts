import { STATEMENT_DIRECTIONS, STATEMENT_MOVEMENT_KINDS } from './statement-extraction.dto';

const nullableString = { type: ['string', 'null'] } as const;
const nullableNumber = { type: ['number', 'null'] } as const;

/**
 * JSON Schema estricto para `response_format: json_schema`.
 *
 * OpenAI (y la mayoría de proveedores compatibles) exigen en modo estricto:
 * - `additionalProperties: false` en cada objeto
 * - todas las propiedades listadas en `required`
 * - tipos nullable como unión (`['string', 'null']`)
 */
export const STATEMENT_EXTRACTION_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['header', 'movements', 'notes'],
  properties: {
    header: {
      type: 'object',
      additionalProperties: false,
      required: [
        'bank',
        'currency',
        'accountNumberMasked',
        'clabe',
        'last4',
        'holderName',
        'periodFrom',
        'periodTo',
        'openingBalance',
        'closingBalance',
      ],
      properties: {
        bank: nullableString,
        currency: nullableString,
        accountNumberMasked: nullableString,
        clabe: nullableString,
        last4: nullableString,
        holderName: nullableString,
        periodFrom: nullableString,
        periodTo: nullableString,
        openingBalance: nullableNumber,
        closingBalance: nullableNumber,
      },
    },
    movements: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'date',
          'direction',
          'kind',
          'amount',
          'rawConcept',
          'cleanConcept',
          'richDetails',
          'reference',
          'counterparty',
          'counterpartyAccount',
          'time',
          'suggestedCategoryId',
          'suggestedCategoryName',
          'confidence',
          'needsReview',
          'isSubAccount',
          'subAccountName',
        ],
        properties: {
          date: { type: 'string' },
          direction: { type: 'string', enum: STATEMENT_DIRECTIONS },
          kind: { type: 'string', enum: STATEMENT_MOVEMENT_KINDS },
          amount: { type: 'number' },
          rawConcept: { type: 'string' },
          cleanConcept: { type: 'string' },
          richDetails: nullableString,
          reference: nullableString,
          counterparty: nullableString,
          counterpartyAccount: nullableString,
          time: nullableString,
          suggestedCategoryId: nullableString,
          suggestedCategoryName: nullableString,
          confidence: { type: 'number' },
          needsReview: { type: 'boolean' },
          isSubAccount: { type: 'boolean' },
          subAccountName: nullableString,
        },
      },
    },
    notes: { type: 'array', items: { type: 'string' } },
  },
};
