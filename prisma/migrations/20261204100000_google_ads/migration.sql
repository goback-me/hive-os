-- Google Ads connection per client (lib/google-ads.ts)
ALTER TABLE "Client" ADD COLUMN "googleAdsCustomerId" TEXT;
ALTER TABLE "Client" ADD COLUMN "googleAdsCustomerName" TEXT;
ALTER TABLE "Client" ADD COLUMN "googleAdsLoginCustomerId" TEXT;
ALTER TABLE "Client" ADD COLUMN "googleAdsSyncedAt" TIMESTAMP(3);
ALTER TABLE "Client" ADD COLUMN "googleAdsSyncError" TEXT;

CREATE TABLE "GoogleAdInsight" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "campaignName" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "spend" DECIMAL(10,2) NOT NULL,
    "impressions" INTEGER NOT NULL DEFAULT 0,
    "clicks" INTEGER NOT NULL DEFAULT 0,
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "GoogleAdInsight_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "GoogleAdInsight_customerId_campaignId_date_key" ON "GoogleAdInsight"("customerId", "campaignId", "date");
CREATE INDEX "GoogleAdInsight_clientId_date_idx" ON "GoogleAdInsight"("clientId", "date");
ALTER TABLE "GoogleAdInsight" ADD CONSTRAINT "GoogleAdInsight_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "GoogleAdCampaign" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "startedAt" TEXT,
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "GoogleAdCampaign_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "GoogleAdCampaign_customerId_campaignId_key" ON "GoogleAdCampaign"("customerId", "campaignId");
CREATE INDEX "GoogleAdCampaign_clientId_idx" ON "GoogleAdCampaign"("clientId");
ALTER TABLE "GoogleAdCampaign" ADD CONSTRAINT "GoogleAdCampaign_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
