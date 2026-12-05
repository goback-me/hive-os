-- Fuller creative per Meta ad (picture, video, button, link, form, post) and a
-- saved copy of each ad's picture, for the Hive Brain's ads library.
ALTER TABLE "MetaAd" ADD COLUMN "creativeId" TEXT,
ADD COLUMN "imageUrl" TEXT,
ADD COLUMN "videoId" TEXT,
ADD COLUMN "objectType" TEXT,
ADD COLUMN "cta" TEXT,
ADD COLUMN "linkUrl" TEXT,
ADD COLUMN "formId" TEXT,
ADD COLUMN "postId" TEXT,
ADD COLUMN "previewUrl" TEXT,
ADD COLUMN "variants" JSONB;

CREATE TABLE "MetaAdImage" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "adAccountId" TEXT NOT NULL,
    "adId" TEXT NOT NULL,
    "creativeId" TEXT,
    "contentType" TEXT NOT NULL,
    "bytes" BYTEA NOT NULL,
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MetaAdImage_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "MetaAdImage_adAccountId_adId_key" ON "MetaAdImage"("adAccountId", "adId");
CREATE INDEX "MetaAdImage_clientId_idx" ON "MetaAdImage"("clientId");
