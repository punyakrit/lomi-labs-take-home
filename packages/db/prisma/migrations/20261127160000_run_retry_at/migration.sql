-- AlterTable
ALTER TABLE "extraction_run" ADD COLUMN     "retry_at" TIMESTAMPTZ(3);


-- Hand-written: a retry time only makes sense for a run waiting to be retried.
ALTER TABLE "extraction_run"
  ADD CONSTRAINT "extraction_run_retry_at_only_when_queued_check"
    CHECK ("retry_at" IS NULL OR "status" = 'queued');
