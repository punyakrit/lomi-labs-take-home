-- CreateEnum
CREATE TYPE "document_type" AS ENUM ('invoice', 'lease', 'market_report');

-- CreateEnum
CREATE TYPE "run_status" AS ENUM ('queued', 'extracting', 'extracted', 'failed', 'superseded');

-- CreateEnum
CREATE TYPE "run_trigger" AS ENUM ('upload', 'seed', 'retry');

-- CreateEnum
CREATE TYPE "attempt_outcome" AS ENUM ('succeeded', 'retryable_error', 'failed', 'lease_lost', 'superseded', 'released');

-- CreateEnum
CREATE TYPE "field_type" AS ENUM ('string', 'date', 'money', 'number', 'percent');

-- CreateEnum
CREATE TYPE "gap_reason" AS ENUM ('missing_from_response', 'not_found', 'quote_not_in_text', 'raw_not_in_quote', 'unparseable_value');

-- CreateEnum
CREATE TYPE "comparison" AS ENUM ('new', 'unchanged', 'changed', 'not_comparable');

-- CreateEnum
CREATE TYPE "review_action" AS ENUM ('approve', 'correct');

-- CreateEnum
CREATE TYPE "review_origin" AS ENUM ('reviewer', 'carried_over');

-- CreateTable
CREATE TABLE "document" (
    "id" UUID NOT NULL,
    "external_ref" TEXT,
    "type" "document_type" NOT NULL,
    "title" TEXT NOT NULL,
    "latest_version_number" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "document_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "document_version" (
    "id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "file_name" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "parsed_text" TEXT,
    "parser" TEXT,
    "page_count" INTEGER,
    "parsed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_version_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "version_file" (
    "version_id" UUID NOT NULL,
    "bytes" BYTEA NOT NULL,

    CONSTRAINT "version_file_pkey" PRIMARY KEY ("version_id")
);

-- CreateTable
CREATE TABLE "extraction_run" (
    "id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "status" "run_status" NOT NULL DEFAULT 'queued',
    "trigger" "run_trigger" NOT NULL,
    "retry_of_run_id" UUID,
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 3,
    "current_attempt_id" UUID,
    "lease_expires_at" TIMESTAMPTZ(3),
    "last_error_code" TEXT,
    "last_error_message" TEXT,
    "failure_code" TEXT,
    "failure_message" TEXT,
    "queued_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "extraction_run_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "extraction_attempt" (
    "id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "worker_id" TEXT NOT NULL,
    "outcome" "attempt_outcome",
    "model" TEXT,
    "prompt" JSONB,
    "raw_response" JSONB,
    "stop_reason" TEXT,
    "request_id" TEXT,
    "input_tokens" INTEGER,
    "output_tokens" INTEGER,
    "usage" JSONB,
    "latency_ms" INTEGER,
    "error_code" TEXT,
    "error_message" TEXT,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(3),

    CONSTRAINT "extraction_attempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "extracted_value" (
    "id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "field_key" TEXT NOT NULL,
    "field_type" "field_type" NOT NULL,
    "value" JSONB,
    "raw" TEXT,
    "quote" TEXT,
    "quote_start" INTEGER,
    "quote_end" INTEGER,
    "quote_occurrences" INTEGER,
    "gap_reason" "gap_reason",
    "gap_detail" TEXT,
    "rejected_quote" TEXT,
    "rejected_raw" TEXT,
    "previous_value_id" UUID,
    "comparison" "comparison" NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "extracted_value_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "review" (
    "id" UUID NOT NULL,
    "sequence" BIGSERIAL NOT NULL,
    "value_id" UUID NOT NULL,
    "action" "review_action" NOT NULL,
    "corrected_value" JSONB,
    "note" TEXT,
    "origin" "review_origin" NOT NULL,
    "carried_from_review_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "review_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "document_external_ref_key" ON "document"("external_ref");

-- CreateIndex
CREATE INDEX "document_created_at_idx" ON "document"("created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "document_version_document_id_number_key" ON "document_version"("document_id", "number");

-- CreateIndex
CREATE INDEX "extraction_run_status_lease_expires_at_idx" ON "extraction_run"("status", "lease_expires_at");

-- CreateIndex
CREATE INDEX "extraction_run_version_id_created_at_idx" ON "extraction_run"("version_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "extraction_run_one_active_per_version" ON "extraction_run"("version_id") WHERE (status = ANY (ARRAY['queued'::run_status, 'extracting'::run_status]));

-- CreateIndex
CREATE UNIQUE INDEX "extraction_run_one_extracted_per_version" ON "extraction_run"("version_id") WHERE (status = 'extracted'::run_status);

-- CreateIndex
CREATE UNIQUE INDEX "extraction_attempt_run_id_number_key" ON "extraction_attempt"("run_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "extracted_value_version_id_field_key_key" ON "extracted_value"("version_id", "field_key");

-- CreateIndex
CREATE UNIQUE INDEX "review_sequence_key" ON "review"("sequence");

-- CreateIndex
CREATE INDEX "review_value_id_sequence_idx" ON "review"("value_id", "sequence" DESC);

-- AddForeignKey
ALTER TABLE "document_version" ADD CONSTRAINT "document_version_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "document"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "version_file" ADD CONSTRAINT "version_file_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "document_version"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extraction_run" ADD CONSTRAINT "extraction_run_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "document_version"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extraction_run" ADD CONSTRAINT "extraction_run_retry_of_run_id_fkey" FOREIGN KEY ("retry_of_run_id") REFERENCES "extraction_run"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extraction_attempt" ADD CONSTRAINT "extraction_attempt_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "extraction_run"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extracted_value" ADD CONSTRAINT "extracted_value_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "document_version"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extracted_value" ADD CONSTRAINT "extracted_value_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "extraction_run"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extracted_value" ADD CONSTRAINT "extracted_value_previous_value_id_fkey" FOREIGN KEY ("previous_value_id") REFERENCES "extracted_value"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review" ADD CONSTRAINT "review_value_id_fkey" FOREIGN KEY ("value_id") REFERENCES "extracted_value"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review" ADD CONSTRAINT "review_carried_from_review_id_fkey" FOREIGN KEY ("carried_from_review_id") REFERENCES "review"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------------------
-- Hand-written below this line: invariants Prisma's schema language cannot express.
-- Covered by src/schema.int.test.ts. See docs/DESIGN.md section 3.
-- ---------------------------------------------------------------------------------------

-- Row consistency.
ALTER TABLE "document"
  ADD CONSTRAINT "document_latest_version_number_check" CHECK ("latest_version_number" >= 0);

ALTER TABLE "document_version"
  ADD CONSTRAINT "document_version_number_check" CHECK ("number" >= 1),
  ADD CONSTRAINT "document_version_size_check" CHECK ("size_bytes" > 0),
  ADD CONSTRAINT "document_version_parsed_text_parser_check"
    CHECK (("parsed_text" IS NULL) = ("parser" IS NULL));

ALTER TABLE "extraction_run"
  ADD CONSTRAINT "extraction_run_attempts_check"
    CHECK ("attempt_count" >= 0 AND "max_attempts" >= 1 AND "attempt_count" <= "max_attempts"),
  ADD CONSTRAINT "extraction_run_extracting_has_lease_check"
    CHECK ("status" <> 'extracting' OR ("current_attempt_id" IS NOT NULL AND "lease_expires_at" IS NOT NULL)),
  ADD CONSTRAINT "extraction_run_terminal_has_finished_at_check"
    CHECK (("status" IN ('extracted', 'failed', 'superseded')) = ("finished_at" IS NOT NULL)),
  ADD CONSTRAINT "extraction_run_failed_has_reason_check"
    CHECK ("status" <> 'failed' OR "failure_code" IS NOT NULL);

ALTER TABLE "extraction_attempt"
  ADD CONSTRAINT "extraction_attempt_number_check" CHECK ("number" >= 1);

-- A value is either found (value, raw, quote and offsets) or a gap (reason), never both.
ALTER TABLE "extracted_value"
  ADD CONSTRAINT "extracted_value_found_or_gap_check"
    CHECK (("gap_reason" IS NULL) = ("value" IS NOT NULL)),
  ADD CONSTRAINT "extracted_value_found_has_evidence_check"
    CHECK ("gap_reason" IS NOT NULL OR (
      "raw" IS NOT NULL AND "quote" IS NOT NULL AND "quote_occurrences" >= 1
      AND "quote_start" >= 0 AND "quote_end" > "quote_start"
    ));

ALTER TABLE "review"
  ADD CONSTRAINT "review_correction_has_value_check"
    CHECK (("action" = 'correct') = ("corrected_value" IS NOT NULL)),
  ADD CONSTRAINT "review_carried_has_source_check"
    CHECK (("origin" = 'carried_over') = ("carried_from_review_id" IS NOT NULL));

-- Append-only history (ADR 0007, ADR 0010). Row triggers do not fire on TRUNCATE, which tests use.
CREATE FUNCTION "reject_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% on % is not allowed: rows are append-only', TG_OP, TG_TABLE_NAME;
END;
$$;

CREATE TRIGGER "extracted_value_append_only"
  BEFORE UPDATE OR DELETE ON "extracted_value"
  FOR EACH ROW EXECUTE FUNCTION "reject_change"();

CREATE TRIGGER "review_append_only"
  BEFORE UPDATE OR DELETE ON "review"
  FOR EACH ROW EXECUTE FUNCTION "reject_change"();

CREATE TRIGGER "version_file_append_only"
  BEFORE UPDATE OR DELETE ON "version_file"
  FOR EACH ROW EXECUTE FUNCTION "reject_change"();

-- A version's identity and content never change; parsed_text may be written once.
CREATE FUNCTION "guard_document_version"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DELETE on document_version is not allowed';
  END IF;
  IF NEW."document_id" <> OLD."document_id" OR NEW."number" <> OLD."number"
     OR NEW."file_name" <> OLD."file_name" OR NEW."size_bytes" <> OLD."size_bytes"
     OR NEW."sha256" <> OLD."sha256" THEN
    RAISE EXCEPTION 'document_version identity columns are immutable';
  END IF;
  IF OLD."parsed_text" IS NOT NULL AND (
       NEW."parsed_text" IS DISTINCT FROM OLD."parsed_text"
       OR NEW."parser" IS DISTINCT FROM OLD."parser"
       OR NEW."page_count" IS DISTINCT FROM OLD."page_count"
       OR NEW."parsed_at" IS DISTINCT FROM OLD."parsed_at") THEN
    RAISE EXCEPTION 'document_version.parsed_text is write-once';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "document_version_guard"
  BEFORE UPDATE OR DELETE ON "document_version"
  FOR EACH ROW EXECUTE FUNCTION "guard_document_version"();
