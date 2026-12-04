-- Meta at ad level + lead stages sent back to Meta (lib/meta-ad-archive.ts, lib/meta-capi.ts).
-- CreateEnum
CREATE TYPE "MetaStageMode" AS ENUM ('OFF', 'TEST', 'ON');

-- AlterTable
ALTER TABLE "Client" ADD COLUMN     "metaPixelId" TEXT,
ADD COLUMN     "metaStageEvents" "MetaStageMode" NOT NULL DEFAULT 'OFF',
ADD COLUMN     "metaStageEventsSince" TIMESTAMP(3),
ADD COLUMN     "metaTestEventCode" TEXT;

-- CreateTable
CREATE TABLE "MetaAdDaily" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "adAccountId" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "campaignName" TEXT NOT NULL,
    "adsetId" TEXT NOT NULL,
    "adsetName" TEXT NOT NULL,
    "adId" TEXT NOT NULL,
    "adName" TEXT NOT NULL,
    "spend" DECIMAL(10,2) NOT NULL,
    "impressions" INTEGER NOT NULL DEFAULT 0,
    "reach" INTEGER NOT NULL DEFAULT 0,
    "clicks" INTEGER NOT NULL DEFAULT 0,
    "linkClicks" INTEGER NOT NULL DEFAULT 0,
    "leads" INTEGER NOT NULL DEFAULT 0,
    "actions" JSONB,
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MetaAdDaily_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MetaAd" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "adAccountId" TEXT NOT NULL,
    "adId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "campaignId" TEXT,
    "adsetId" TEXT,
    "thumbnailUrl" TEXT,
    "title" TEXT,
    "body" TEXT,
    "createdTime" TEXT,
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MetaAd_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MetaStageSend" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "eventName" TEXT NOT NULL,
    "stage" "LeadStage" NOT NULL,
    "eventTime" TIMESTAMP(3) NOT NULL,
    "test" BOOLEAN NOT NULL DEFAULT false,
    "ok" BOOLEAN NOT NULL,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MetaStageSend_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MetaAdDaily_clientId_date_idx" ON "MetaAdDaily"("clientId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "MetaAdDaily_adAccountId_adId_date_key" ON "MetaAdDaily"("adAccountId", "adId", "date");

-- CreateIndex
CREATE INDEX "MetaAd_clientId_idx" ON "MetaAd"("clientId");

-- CreateIndex
CREATE UNIQUE INDEX "MetaAd_adAccountId_adId_key" ON "MetaAd"("adAccountId", "adId");

-- CreateIndex
CREATE INDEX "MetaStageSend_clientId_createdAt_idx" ON "MetaStageSend"("clientId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "MetaStageSend_leadId_eventName_test_key" ON "MetaStageSend"("leadId", "eventName", "test");

-- AddForeignKey
ALTER TABLE "MetaAdDaily" ADD CONSTRAINT "MetaAdDaily_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MetaAd" ADD CONSTRAINT "MetaAd_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MetaStageSend" ADD CONSTRAINT "MetaStageSend_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

