import type { DocumentType } from './document-types.ts';

/** Value types from fixtures/expected-fields.json. Each has a normaliser in normalise.ts. */
export const FIELD_TYPES = ['string', 'date', 'money', 'number', 'percent'] as const;

export type FieldType = (typeof FIELD_TYPES)[number];

export interface FieldDefinition {
  /** Stable key, as in fixtures/expected-fields.json. */
  readonly key: string;
  readonly type: FieldType;
  /** Short human label for the review UI. */
  readonly label: string;
  /** What the field means; sent to the model. Describes the concept, never an expected value. */
  readonly description: string;
}

/**
 * The fields extracted per document type, in display order. A unit test keeps this identical to
 * fixtures/expected-fields.json; labels and descriptions are ours.
 */
export const FIELD_CATALOGUE: Readonly<Record<DocumentType, readonly FieldDefinition[]>> = {
  invoice: [
    {
      key: 'invoice_number',
      type: 'string',
      label: 'Invoice number',
      description: 'The identifier of this invoice as printed on it.',
    },
    {
      key: 'issue_date',
      type: 'date',
      label: 'Issue date',
      description: 'The date the invoice was issued.',
    },
    {
      key: 'due_date',
      type: 'date',
      label: 'Due date',
      description: 'The date by which payment is due.',
    },
    {
      key: 'vendor_name',
      type: 'string',
      label: 'Vendor name',
      description:
        'The name of the company that issued the invoice (the seller, not the customer).',
    },
    {
      key: 'total_amount',
      type: 'money',
      label: 'Total amount',
      description: 'The final amount due, including tax.',
    },
  ],
  lease: [
    {
      key: 'tenant_name',
      type: 'string',
      label: 'Tenant name',
      description: 'The name of the tenant (the party renting the premises).',
    },
    {
      key: 'monthly_rent',
      type: 'money',
      label: 'Monthly rent',
      description: 'The rent payable each month.',
    },
    {
      key: 'security_deposit',
      type: 'money',
      label: 'Security deposit',
      description: 'The security deposit the tenant pays.',
    },
    {
      key: 'lease_start',
      type: 'date',
      label: 'Lease start',
      description: 'The date the lease term begins.',
    },
    {
      key: 'term_months',
      type: 'number',
      label: 'Term (months)',
      description: 'The length of the initial lease term, in months.',
    },
  ],
  market_report: [
    {
      key: 'report_quarter',
      type: 'string',
      label: 'Report quarter',
      description:
        'The reporting period the report covers, as written (for example a quarter and year).',
    },
    {
      key: 'market_area',
      type: 'string',
      label: 'Market area',
      description: 'The geographic market or submarket the report covers.',
    },
    {
      key: 'vacancy_rate',
      type: 'percent',
      label: 'Vacancy rate',
      description: 'The overall vacancy rate for the reporting period.',
    },
    {
      key: 'average_rent_1br',
      type: 'money',
      label: 'Average rent (1 bedroom)',
      description: 'The average monthly rent for a one-bedroom unit in the reporting period.',
    },
    {
      key: 'year_over_year_rent_growth',
      type: 'percent',
      label: 'Year-over-year rent growth',
      description: 'The year-over-year change in rent for the reporting period.',
    },
    {
      key: 'median_household_income',
      type: 'money',
      label: 'Median household income',
      description: 'The median household income for the market area.',
    },
  ],
};

export function fieldsFor(documentType: DocumentType): readonly FieldDefinition[] {
  return FIELD_CATALOGUE[documentType];
}
