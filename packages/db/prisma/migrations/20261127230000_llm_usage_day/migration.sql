-- CreateTable
CREATE TABLE "llm_usage_day" (
    "day" DATE NOT NULL,
    "calls" INTEGER NOT NULL,

    CONSTRAINT "llm_usage_day_pkey" PRIMARY KEY ("day")
);


-- Hand-written: a call count is never negative.
ALTER TABLE "llm_usage_day"
  ADD CONSTRAINT "llm_usage_day_calls_check" CHECK ("calls" >= 0);
