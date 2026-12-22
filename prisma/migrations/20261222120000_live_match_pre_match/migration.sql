-- live-pre-match: the per-coach pre-match dice (weather 1D6 and kick-toss 1D6)
-- plus the toss winner's choice of who kicks, recorded while the live match is
-- `ready` (`{ weatherDice, kickDice, kicking, kickTies? }`).
-- Additive; existing rows keep a NULL value (no backfill, no drop).
-- AlterTable
ALTER TABLE "LiveMatch" ADD COLUMN     "preMatch" JSONB;
