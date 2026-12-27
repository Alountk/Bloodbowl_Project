-- Match flow version, fixed when the row is created. Existing matches stay on 1.
ALTER TABLE "LiveMatch" ADD COLUMN "flowVersion" INTEGER NOT NULL DEFAULT 1;
