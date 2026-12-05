# Google Ads in Hive HQ

A client's Google Ads spend gets into Hive HQ one of two ways. A client uses
one or the other, never both (`Client.googleAdsMode`). Either way the data
lands in the same tables, which are separate from Meta's:

| | Meta | Google Ads |
|---|---|---|
| Connection on the client | `metaAdAccountId`, `metaAccessToken` | `googleAdsMode`, `googleAdsCustomerId`, `googleAdsScriptKey` (encrypted), … |
| Daily spend per campaign | `MetaAdInsight` | `GoogleAdInsight` |
| Campaign list | `MetaArchivedCampaign` | `GoogleAdCampaign` |
| Campaign ids in reports | Meta's id | `gads:<id>` — can't clash with Meta's |
| Routes | `/api/meta/*` | `/api/google-ads/*` |
| Background job | Meta archive in `/api/cron/sync` | Google Ads API sync in `/api/cron/sync` (API mode only) |

Reports (`lib/reporting-scope.ts`, `lib/campaign-report.ts`) add both
platforms' campaigns together. The Ads tab tags each campaign "Meta" or
"Google" and splits the Ad spend card by platform. Leads are matched to
campaigns by name, so campaigns with the same name on both platforms show as one
row ("Meta + Google") with their spend added up.

## Way 1 — Google Ads script (works now, no developer token)

For each client:

1. In Hive HQ, open the client → **Ads** tab → **Google Ads** card →
   **Google Ads script** → **Get the script**, then **Copy script**.
2. Send it to whoever has **Standard or Admin** access to the client's Google
   Ads account. Read-only access can't add scripts. The script contains that
   client's private key, so send it only to them.
3. They go to Google Ads → **Tools → Bulk actions → Scripts → + → New
   script**, paste it in, then click **Authorize** and **Run**. The first run
   sends about 3 years of history; the log should say "Sent … rows".
4. On the Scripts list, set **Frequency → Hourly**.

The card then shows **Connected · script** and when the last data arrived.
**New key** makes a new script and stops the old copy from working.
**Disconnect** clears the key too, so the script gets refused. Delete it in
Google Ads as well.

How it works: `lib/google-ads-script.ts` builds the script. Each run asks
`/api/google-ads/ingest` which days to send (`plan`), then posts them in
~90-day chunks (`data`). The route is public in `middleware.ts` and is
authenticated by the client's key.

## Way 2 — Google Ads API (switch over once the developer token is approved)

Already built; it turns on once these are done:

1. **Developer token**: in Hive's Google Ads **manager account** → Admin → **API
   Center**. It must say **Basic access**; a "Test account" token only works on
   test accounts. If it isn't approved yet, apply there. Approval takes a few
   business days.
2. In the Google Cloud project that holds `GOOGLE_CLIENT_ID`: **APIs &
   Services → Library → Google Ads API → Enable**.
3. Add to the server's `.env`, then recreate the app (`docker compose up -d app`):
   ```
   GOOGLE_ADS_DEVELOPER_TOKEN=…
   GOOGLE_ADS_LOGIN_CUSTOMER_ID=1234567890   # the manager account id, digits only
   ```
4. **Leads page → Reconnect Google**. An amber banner asks for it, because the
   login needs the Google Ads scope. Sign in with the same account as before so
   the lead sheets keep working.
5. Make sure that Google login can see each client's account: add it as a user
   (Read only is enough), or link the account under the manager account.
6. On a client: **Google Ads** card → **Pick account (API)** → choose the
   account → **Connect**. History syncs at once, then hourly.

To move a client from the script to the API: **Disconnect** (and delete the
script in Google Ads), then connect it through the API. The history already
received stays.

`GOOGLE_ADS_API_VERSION` overrides the API version (default `v26`). Google
retires each version about a year after release; see the sunset dates at
developers.google.com/google-ads/api/docs/sunset-dates.
