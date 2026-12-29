// What SWARRM's /api/v1 answers with, and how it reads on screen. No server
// code here, so the Tracking tab (a client component) can use it too.
export type Part = "page" | "form" | "video" | "booking" | "sale";
export const PARTS: { key: Part; name: string }[] = [
  { key: "page", name: "Page" },
  { key: "form", name: "Quiz or form" },
  { key: "video", name: "Video" },
  { key: "booking", name: "Booked call" },
  { key: "sale", name: "Sale" },
];
export const partName = (p: string) => PARTS.find((x) => x.key === p)?.name ?? p;

export type PartState = { part: Part; status: "received" | "not_received"; last_seen: string | null; count: number; last_step_seen?: string | null };
export type Check = { since: string | null; parts: PartState[]; working: boolean };
export type Test = Check & { at: string; page_tag: { status: string; http_status?: number } };
export type SwarmFunnel = { id: string; name: string; page_url: string; form_id: string; parts: Part[]; last_test: Test | null; created_at: string };
export type Code = { part?: Part; title: string; where: string; code: string };
export type Codes = { codes: Code[]; meta_ad_link: Code };
export type OnPage = { visits: number; visitors: number; left_pct: number | null; scroll_pct: number | null; clicks_per_visit: number | null; forms_sent: number; booked: number; sold: number; form_pct: number | null; rating: { stars: number | null; says: string } };
export type FunnelReport = { leads: number; booked: number; attended: number; won: number; won_value: number; spend: number; cpl: number | null; campaigns: { source: string | null; campaign_name: string | null; utm_campaign: string | null; visitors: number; leads: number; booked: number; won: number; spend: number }[]; on_page: OnPage };
export type SwarmLead = { id: string; visitor_id: string | null; created_at: string; form: string | null; source: string | null; campaign: string | null; stage: string | null };
export type Person = { visitor_id: string | null; lead_id: string | null; stage: string | null; steps: { step: string; done: boolean; at: string | null }[] };
export type LogLine = { at: string; actor: string; action: string; detail: Record<string, unknown> | null };

const TAG: Record<string, string> = {
  installed: "The page tag is on the page.",
  other_funnel: "The page carries another funnel's tag. Swap it for this one.",
  no_funnel_id: "The page has an older SWARRM script without this funnel's ID. Swap it for this one.",
  not_found: "The page tag isn't in the page's code. If it was added with a tag manager, go by what was received.",
  unreachable: "The page couldn't be opened.",
};
export const tagSays = (t: Test["page_tag"]) => (t.status === "page_error" ? `The page answered with error ${t.http_status}.` : TAG[t.status] ?? t.status);

// Parts any funnel with visitors sees every week. A quiet week without a
// booking or a sale isn't a fault.
const STEADY: Part[] = ["page", "form", "video"];
/** What worked at the last test and doesn't now. For a first test: only a funnel that has never sent anything. */
export function whatBroke(before: Test | null, now: Test): string[] {
  const got = (t: Test, p: Part) => t.parts.find((x) => x.part === p)?.status === "received";
  if (!before) return now.page_tag.status !== "installed" && !now.parts.some((p) => p.status === "received") ? ["nothing has been received yet"] : [];
  return [
    ...(before.page_tag.status === "installed" && now.page_tag.status !== "installed" ? [tagSays(now.page_tag).replace(/\.$/, "").replace(/^T/, "t")] : []),
    ...STEADY.filter((p) => got(before, p) && now.parts.some((x) => x.part === p) && !got(now, p)).map((p) => `${partName(p).toLowerCase()} stopped`),
  ];
}
