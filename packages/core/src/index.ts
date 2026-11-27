export {
  COMPARISONS,
  decideCarryOver,
  type BaselineValue,
  type CarryOverDecision,
  type Comparison,
} from './carry-over.ts';
export { MAX_CORRECTION_LENGTH, validateCorrection } from './correction.ts';
export { DOCUMENT_TYPES, isDocumentType, type DocumentType } from './document-types.ts';
export {
  collapseWhitespace,
  containsNormalised,
  locateQuote,
  normaliseWhitespace,
  type NormalisedText,
  type QuoteLocation,
} from './evidence.ts';
export {
  FIELD_CATALOGUE,
  FIELD_TYPES,
  fieldsFor,
  type FieldDefinition,
  type FieldType,
} from './field-catalogue.ts';
export {
  canonicalDecimal,
  canonicalEquals,
  normaliseValue,
  type CanonicalValue,
  type MoneyValue,
  type NormaliseResult,
} from './normalise.ts';
export {
  REVIEW_ACTIONS,
  REVIEW_ORIGINS,
  REVIEW_STATES,
  reviewState,
  summariseProgress,
  type Progress,
  type ReviewAction,
  type ReviewOrigin,
  type ReviewState,
} from './review-state.ts';
export {
  GAP_REASONS,
  validateExtraction,
  validateField,
  type FoundField,
  type GapField,
  type GapReason,
  type ModelFieldOutput,
  type ValidatedField,
} from './validate-field.ts';
export {
  DOCUMENT_STATUSES,
  RUN_STATUSES,
  documentStatus,
  type DocumentStatus,
  type RunStatus,
} from './run-status.ts';
export type {
  ExtractionModel,
  ExtractionRequest,
  ExtractionResult,
  ModelCallRecord,
} from './extraction-model.ts';
export {
  backoffDelayMs,
  ExtractionFailure,
  FAILURE_CODES,
  isRetryable,
  type BackoffPolicy,
  type FailureCode,
} from './failures.ts';
export {
  buildExtractionPrompt,
  extractionOutputSchema,
  fieldOutputSchema,
  PROMPT_VERSION,
  type ExtractionOutput,
  type ExtractionPrompt,
} from './prompt.ts';
