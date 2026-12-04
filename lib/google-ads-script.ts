import { randomBytes, timingSafeEqual } from "crypto";
import { prisma } from "./prisma";
import { decryptToken, encryptToken } from "./crypto";

// Google Ads by script — works without a Google Ads API developer token.
// A coach generates a script for a client (GoogleAdsCard → "Use a script");
// someone with Standard or Admin access pastes it into the client's Google Ads
// account and schedules it hourly. Each run asks /api/google-ads/ingest which
// days to send ("plan"), then posts them in ~90-day chunks ("data"). The rows
// land in the same tables as the API sync (lib/google-ads.ts saveGoogleAdsData).
//
// The script carries the client id and a per-client secret; a new secret (or
// a disconnect) stops an old copy of the script from sending anything.

const APP_URL = (process.env.APP_URL || process.env.NEXTAUTH_URL || "https://hq.hivesocial.agency").replace(/\/$/, "");

export async function newScriptKey(clientId: string) {
  const key = randomBytes(24).toString("hex");
  await prisma.client.update({ where: { id: clientId }, data: { googleAdsScriptKey: encryptToken(key) } });
  return key;
}

export async function currentScriptKey(clientId: string) {
  const c = await prisma.client.findUnique({ where: { id: clientId }, select: { googleAdsScriptKey: true } });
  return c?.googleAdsScriptKey ? decryptToken(c.googleAdsScriptKey) : null;
}

export function keyMatches(stored: string | null, given: unknown) {
  if (!stored || typeof given !== "string") return false;
  const a = Buffer.from(decryptToken(stored));
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

// The script, ready to paste into Google Ads → Tools → Bulk actions → Scripts.
export function buildGoogleAdsScript(clientId: string, clientName: string, key: string) {
  return `/**
 * Hive HQ — Google Ads sync for ${clientName.replace(/\*\//g, "")}
 * Sends this account's campaign spend, clicks and impressions (per day) to
 * Hive HQ. Run it once to send the history, then schedule it Hourly.
 * Don't share this script: it contains this client's private key.
 */
var HQ_URL = '${APP_URL}/api/google-ads/ingest';
var HQ_CLIENT = '${clientId}';
var HQ_KEY = '${key}';

function main() {
  var account = AdsApp.currentAccount();
  var base = {
    client: HQ_CLIENT,
    key: HQ_KEY,
    customerId: account.getCustomerId().replace(/-/g, ''),
    accountName: account.getName(),
    currency: account.getCurrencyCode(),
    timeZone: account.getTimeZone()
  };
  var plan = hqPost(merge(base, { action: 'plan' }));
  var campaigns = listCampaigns();
  var sent = 0;
  for (var start = plan.since; start <= plan.until; ) {
    var end = addDays(start, 89) < plan.until ? addDays(start, 89) : plan.until;
    var rows = [];
    var it = AdsApp.search(
      'SELECT campaign.id, campaign.name, segments.date, metrics.cost_micros, metrics.impressions, metrics.clicks ' +
      "FROM campaign WHERE segments.date BETWEEN '" + start + "' AND '" + end + "'"
    );
    while (it.hasNext()) {
      var r = it.next();
      rows.push({
        campaignId: String(r.campaign.id),
        campaignName: r.campaign.name,
        date: r.segments.date,
        costMicros: Number(r.metrics.costMicros || 0),
        impressions: Number(r.metrics.impressions || 0),
        clicks: Number(r.metrics.clicks || 0)
      });
    }
    hqPost(merge(base, { action: 'data', since: start, until: end, rows: rows, campaigns: sent === 0 ? campaigns : [] }));
    sent += rows.length;
    start = addDays(end, 1);
  }
  Logger.log('Sent ' + sent + ' rows (' + plan.since + ' to ' + plan.until + ') and ' + campaigns.length + ' campaigns to Hive HQ.');
}

function listCampaigns() {
  var fields = ['campaign.start_date_time', 'campaign.start_date'];
  for (var i = 0; i < fields.length; i++) {
    try {
      var out = [];
      var it = AdsApp.search('SELECT campaign.id, campaign.name, campaign.status, ' + fields[i] + ' FROM campaign');
      while (it.hasNext()) {
        var c = it.next().campaign;
        var started = c.startDateTime || c.startDate || null;
        out.push({ id: String(c.id), name: c.name, status: c.status, startedAt: started ? String(started).slice(0, 10) : null });
      }
      return out;
    } catch (e) {
      if (i === fields.length - 1) throw e;
    }
  }
  return [];
}

function hqPost(body) {
  var res = UrlFetchApp.fetch(HQ_URL, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  });
  var text = res.getContentText();
  if (res.getResponseCode() !== 200) throw new Error('Hive HQ refused the data (' + res.getResponseCode() + '): ' + text);
  return JSON.parse(text);
}

function merge(a, b) {
  var o = {};
  for (var k in a) o[k] = a[k];
  for (var j in b) o[j] = b[j];
  return o;
}

function addDays(day, n) {
  var d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
`;
}
