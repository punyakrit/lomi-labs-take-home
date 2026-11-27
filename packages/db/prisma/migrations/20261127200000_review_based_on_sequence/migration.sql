-- AlterTable
-- No review endpoint existed before this migration, so no environment has review rows. The
-- temporary default only keeps the statement safe if one did; it is dropped at once.
ALTER TABLE "review" ADD COLUMN     "based_on_sequence" BIGINT NOT NULL DEFAULT 0;
ALTER TABLE "review" ALTER COLUMN "based_on_sequence" DROP DEFAULT;

-- CreateIndex
CREATE UNIQUE INDEX "review_one_per_based_on_sequence" ON "review"("value_id", "based_on_sequence");


-- Hand-written: a review is written against an earlier state of its value (or none, 0).
ALTER TABLE "review"
  ADD CONSTRAINT "review_based_on_earlier_sequence_check"
    CHECK ("based_on_sequence" >= 0 AND "based_on_sequence" < "sequence");
