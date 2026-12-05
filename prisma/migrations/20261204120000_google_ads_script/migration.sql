-- Google Ads by script (no developer token needed): lib/google-ads-script.ts
ALTER TABLE "Client" ADD COLUMN "googleAdsMode" TEXT;
ALTER TABLE "Client" ADD COLUMN "googleAdsScriptKey" TEXT;
UPDATE "Client" SET "googleAdsMode" = 'api' WHERE "googleAdsCustomerId" IS NOT NULL;
