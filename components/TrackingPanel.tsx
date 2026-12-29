"use client";

import { useCallback, useEffect, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { addFunnel, followPerson, loadFunnel, loadTracking, renameFunnel, setUpTracking, testFunnel } from "@/lib/tracking-actions";
import { PARTS, partName, tagSays, type Code, type Part, type Person, type SwarmFunnel } from "@/lib/swarm-types";

// The client page's Tracking tab: their funnels in SWARRM — add one, copy its
// codes, test it, see what people do on it. The team also sees CRM numbers,
// can follow one person from ad to sale, and gets the change log.
type Account = { swarmId: string | null; problem: string | null; message: string | null; broken: string[] };
type Home = Extract<Awaited<ReturnType<typeof loadTracking>>, { ok: true }>;
type Detail = Extract<Awaited<ReturnType<typeof loadFunnel>>, { ok: true }>;

const muted = { color: "var(--text-secondary)" };
const strong = { color: "var(--text-primary)" };
const field = { background: "var(--surface)", border: "1px solid var(--border)", color: "var(--text-primary)" };
const input = "w-full px-3 py-2 rounded-lg outline-none text-sm";
const cta = "px-4 py-2 rounded-lg text-xs font-bold btn-cta disabled:opacity-60";
const ctaStyle = { background: "var(--secondary)", color: "#fff" };
const link = "text-xs font-semibold";
const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Australia/Sydney" }) : "Never");
const money = (n: number) => `$${Math.round(n).toLocaleString("en-AU")}`;
const STEP: Record<string, string> = { ad: "Clicked the ad", page: "Opened the page", video: "Watched the video", form: "Sent the form", booked: "Booked a call", showed_up: "Showed up", sold: "Bought" };
const ACTION: Record<string, string> = { create_client: "set up the SWARRM account", create_funnel: "added a funnel", rename_funnel: "renamed a funnel", run_funnel_test: "tested a funnel", crm_event: "recorded a step from the CRM" };

function Card({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <div className="card rounded-2xl p-5">
      <div className="flex justify-between items-center gap-3 mb-4">
        <p className="text-sm font-semibold" style={strong}>{title}</p>
        {right}
      </div>
      {children}
    </div>
  );
}
function Pill({ ok, children }: { ok: boolean; children: ReactNode }) {
  return (
    <span className="px-2.5 py-1 rounded-full text-[11px] font-bold whitespace-nowrap" style={ok ? { background: "var(--tag-green-bg)", color: "var(--tag-green-fg)" } : { background: "var(--tag-amber-bg)", color: "var(--tag-amber-fg)" }}>
      {children}
    </span>
  );
}
const Problem = ({ children }: { children: ReactNode }) => <p className="text-sm" role="alert" style={{ color: "var(--danger)" }}>{children}</p>;

export default function TrackingPanel({ clientId, clientName, isTeam, canSetUp, account }: { clientId: string; clientName: string; isTeam: boolean; canSetUp: boolean; account: Account }) {
  if (!account.swarmId) return <SetUp clientId={clientId} clientName={clientName} canSetUp={canSetUp} account={account} />;
  return <Funnels clientId={clientId} isTeam={isTeam} broken={account.broken} />;
}

function SetUp({ clientId, clientName, canSetUp, account }: { clientId: string; clientName: string; canSetUp: boolean; account: Account }) {
  const router = useRouter();
  const [same, setSame] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const taken = account.problem === "name_taken";
  const says =
    account.problem && account.message
      ? taken || account.problem === "already_linked"
        ? account.message
        : `Not ready yet. ${account.message} It's tried again every half hour.`
      : "New clients get a SWARRM account on their own. This client was here before that, so set it up once.";
  return (
    <Card title="Website and funnel tracking">
      <div className="max-w-xl space-y-3">
        <p className="text-sm" style={muted}>{says}</p>
        {taken && canSetUp && (
          <label className="flex items-start gap-2 text-sm" style={strong}>
            <input type="checkbox" checked={same} onChange={(e) => setSame(e.target.checked)} className="mt-1" />
            It&apos;s the same business. Link it, so {clientName} shows everything SWARRM already has for it.
          </label>
        )}
        {error && !taken && <Problem>{error}</Problem>}
        {canSetUp ? (
          <button
            className={cta}
            style={ctaStyle}
            disabled={pending || (taken && !same)}
            onClick={() =>
              start(async () => {
                const r = await setUpTracking(clientId, taken && same);
                setError(r.error ?? null);
                router.refresh();
              })
            }
          >
            {pending ? "Setting up…" : taken ? "Link this business" : "Set up tracking"}
          </button>
        ) : (
          <p className="text-sm" style={strong}>Ask a coach to set it up.</p>
        )}
      </div>
    </Card>
  );
}

function Funnels({ clientId, isTeam, broken }: { clientId: string; isTeam: boolean; broken: string[] }) {
  const [home, setHome] = useState<Home | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<SwarmFunnel | null>(null);
  const load = useCallback(async () => {
    const r = await loadTracking(clientId).catch(() => null);
    if (r?.ok) { setHome(r); setError(null); } else setError(r?.error ?? "Tracking couldn't be loaded. Try again in a few minutes.");
  }, [clientId]);
  useEffect(() => { load(); }, [load]);

  if (error && !home) return <Card title="Website and funnel tracking"><Problem>{error}</Problem><button className={`${link} mt-3`} style={{ color: "var(--primary)" }} onClick={load}>Try again</button></Card>;
  if (!home) return <Card title="Website and funnel tracking"><p className="text-sm" style={muted}>Loading…</p></Card>;
  if (open) return <Funnel key={open.id} clientId={clientId} funnel={open} isTeam={isTeam} onBack={() => { setOpen(null); load(); }} onRenamed={setOpen} />;

  return (
    <div className="space-y-5">
      {broken.length > 0 && (
        <div className="rounded-xl p-3 text-sm" style={{ background: "var(--tag-amber-bg)", color: "var(--tag-amber-fg)" }}>
          <p className="font-semibold">The last daily test found a problem</p>
          {broken.map((b) => <p key={b}>{b}</p>)}
        </div>
      )}
      <Card title="Funnels">
        {home.funnels.length === 0 ? (
          <p className="text-sm" style={muted}>No funnels yet. Add one below to get its codes.</p>
        ) : (
          home.funnels.map((f) => (
            <div key={f.id} className="flex items-center justify-between gap-4 py-3" style={{ borderBottom: "1px solid var(--border)" }}>
              <div className="min-w-0">
                <p className="text-sm font-medium" style={strong}>{f.name}</p>
                <p className="text-xs truncate" style={{ color: "var(--text-muted)" }}>{f.page_url}</p>
              </div>
              <div className="flex items-center gap-4 shrink-0">
                {f.last_test ? <Pill ok={f.last_test.working}>{f.last_test.working ? "Working" : "Not everything received"}</Pill> : <span className="text-xs" style={muted}>Not tested yet</span>}
                <button className={link} style={{ color: "var(--primary)" }} onClick={() => setOpen(f)}>Open</button>
              </div>
            </div>
          ))
        )}
      </Card>
      <div className={isTeam ? "grid grid-cols-2 gap-5 items-start" : ""}>
        <AddFunnel clientId={clientId} isTeam={isTeam} onAdded={setOpen} />
        {isTeam && <Follow clientId={clientId} leads={home.leads} />}
      </div>
      {isTeam && home.log.length > 0 && (
        <Card title="Change log">
          <ul className="space-y-2">
            {home.log.map((l, i) => (
              <li key={i} className="flex justify-between gap-4 text-sm">
                <span style={strong}>{l.who} {ACTION[l.action] ?? l.action}{l.name && l.action === "create_funnel" ? `: ${l.name}` : ""}</span>
                <span className="text-xs shrink-0" style={{ color: "var(--text-muted)" }}>{when(l.at)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

function AddFunnel({ clientId, isTeam, onAdded }: { clientId: string; isTeam: boolean; onAdded: (f: SwarmFunnel) => void }) {
  const [parts, setParts] = useState<Part[]>(["page", "form", "booking"]);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const d = new FormData(e.currentTarget);
    start(async () => {
      const r = await addFunnel(clientId, { name: String(d.get("name")), pageUrl: String(d.get("pageUrl")), formId: String(d.get("formId") ?? ""), parts }).catch(() => null);
      if (r?.ok) onAdded(r.funnel);
      else setError(r?.error ?? "The funnel couldn't be added. Try again in a few minutes.");
    });
  };
  return (
    <Card title="Add a funnel">
      <form onSubmit={submit} className="space-y-3">
        <label className="block text-xs" style={muted}>Funnel name<input name="name" required maxLength={120} className={`${input} mt-1`} style={field} /></label>
        <label className="block text-xs" style={muted}>First page<input name="pageUrl" required maxLength={500} placeholder="https://yourbusiness.com.au/offer" className={`${input} mt-1`} style={field} /></label>
        <fieldset>
          <legend className="text-xs mb-1" style={muted}>What it has</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {PARTS.map((p) => (
              <label key={p.key} className="flex items-center gap-1.5 text-sm" style={strong}>
                <input type="checkbox" checked={parts.includes(p.key)} disabled={p.key === "page"} onChange={(e) => setParts((x) => (e.target.checked ? [...x, p.key] : x.filter((k) => k !== p.key)))} />
                {p.name}
              </label>
            ))}
          </div>
        </fieldset>
        {isTeam && <label className="block text-xs" style={muted}>Quiz ID, only if it uses a quiz that already has one<input name="formId" maxLength={100} className={`${input} mt-1`} style={field} /></label>}
        {error && <Problem>{error}</Problem>}
        <button type="submit" disabled={pending} className={cta} style={ctaStyle}>{pending ? "Adding…" : "Add funnel and get its codes"}</button>
      </form>
    </Card>
  );
}

function Funnel({ clientId, funnel, isTeam, onBack, onRenamed }: { clientId: string; funnel: SwarmFunnel; isTeam: boolean; onBack: () => void; onRenamed: (f: SwarmFunnel) => void }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [test, setTest] = useState(funnel.last_test);
  const [name, setName] = useState<string | null>(null);
  const [testing, startTest] = useTransition();
  const [renaming, startRename] = useTransition();
  const load = useCallback(async () => {
    const r = await loadFunnel(clientId, funnel.id).catch(() => null);
    if (r?.ok) { setDetail(r); setError(null); } else setError(r?.error ?? "This funnel couldn't be loaded. Try again in a few minutes.");
  }, [clientId, funnel.id]);
  useEffect(() => { load(); }, [load]);

  const run = (hours?: number) =>
    startTest(async () => {
      const r = await testFunnel(clientId, funnel.id, hours).catch(() => null);
      if (r?.ok) { setTest(r.test); await load(); } else setError(r?.error ?? "The test couldn't be run. Try again in a few minutes.");
    });
  const rename = () =>
    startRename(async () => {
      const r = await renameFunnel(clientId, funnel.id, name ?? "").catch(() => null);
      if (r?.ok) { setName(null); onRenamed(r.funnel); } else setError(r?.error ?? "The funnel couldn't be renamed.");
    });
  const parts = test?.parts ?? detail?.check.parts ?? [];
  const p = detail?.onPage;
  const pct = (n: number | null) => (n === null ? "Not measured" : `${n}%`);

  return (
    <div className="space-y-5">
      <button className="text-sm font-semibold flex items-center gap-1" style={{ color: "var(--primary)" }} onClick={onBack}>
        <span className="material-symbols-outlined text-[16px]">arrow_back</span> All funnels
      </button>
      <Card
        title={funnel.name}
        right={
          name === null ? (
            <button className={link} style={{ color: "var(--primary)" }} onClick={() => setName(funnel.name)}>Rename</button>
          ) : (
            <span className="flex items-center gap-2">
              <input aria-label="New funnel name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} className={input} style={field} />
              <button className={link} style={{ color: "var(--primary)" }} disabled={renaming || !name.trim()} onClick={rename}>{renaming ? "Saving…" : "Save"}</button>
              <button className={link} style={muted} onClick={() => setName(null)}>Cancel</button>
            </span>
          )
        }
      >
        <p className="text-xs mb-4" style={{ color: "var(--text-muted)" }}>{funnel.page_url}</p>
        <div className="space-y-2">
          {parts.map((x) => (
            <div key={x.part} className="flex items-center justify-between gap-4 text-sm">
              <span style={strong}>{partName(x.part)}</span>
              <span className="flex items-center gap-3">
                <span className="text-xs" style={{ color: "var(--text-muted)" }}>
                  {x.status !== "received" && x.last_step_seen ? "People start the form, but no sent form has arrived" : `Last seen: ${when(x.last_seen)}`}
                </span>
                <Pill ok={x.status === "received"}>{x.status === "received" ? "Received" : "Not received"}</Pill>
              </span>
            </div>
          ))}
        </div>
        {test && <p className="text-xs mt-3" style={muted}>Tested {when(test.at)}. {tagSays(test.page_tag)}</p>}
        {error && <div className="mt-3"><Problem>{error}</Problem></div>}
        <div className="flex items-center gap-4 mt-4">
          <button className={cta} style={ctaStyle} disabled={testing} onClick={() => run()}>{testing ? "Testing…" : "Test my funnel"}</button>
          <button className={link} style={{ color: "var(--primary)" }} disabled={testing} onClick={() => run(1)}>Count only the last hour</button>
        </div>
      </Card>

      {!detail ? (
        !error && <p className="text-sm" style={muted}>Loading its codes and numbers…</p>
      ) : (
        <>
          {p && (
            <Card title="Last 30 days">
              <dl className="grid grid-cols-4 gap-4">
                <Stat label="Visits" value={p.visits} />
                <Stat label="Left without doing anything" value={pct(p.left_pct)} />
                <Stat label="Read down the page" value={pct(p.scroll_pct)} />
                <Stat label="Clicks a visit" value={p.clicks_per_visit ?? "Not measured"} />
                <Stat label="Forms sent" value={p.forms_sent} />
                <Stat label="Booked" value={p.booked} />
                <Stat label="Sold" value={p.sold} />
                <Stat label="Rating" value={p.rating.stars ? `${p.rating.stars} of 5` : "–"} note={p.rating.says} />
              </dl>
              {detail.crm && (
                <div className="mt-5 pt-4" style={{ borderTop: "1px solid var(--border)" }}>
                  <p className="text-xs mb-2" style={muted}>In Hive HQ (team only)</p>
                  <p className="text-sm" style={strong}>
                    {detail.crm.leads} leads, {detail.crm.booked} booked, {detail.crm.attended} showed up, {detail.crm.won} sold{detail.crm.wonValue ? ` for ${money(detail.crm.wonValue)}` : ""}. Ad spend {detail.crm.spend ? money(detail.crm.spend) : "none recorded"}{detail.crm.cpl ? `, ${money(detail.crm.cpl)} a lead` : ""}.
                  </p>
                  {detail.crm.campaigns.map((c, i) => (
                    <p key={i} className="text-xs mt-1" style={muted}>{c.campaign_name ?? c.utm_campaign ?? "No campaign"}: {c.visitors} visitors, {c.leads} leads, {c.booked} booked, {c.won} sold{c.spend ? `, ${money(c.spend)} spent` : ""}</p>
                  ))}
                </div>
              )}
            </Card>
          )}
          <Card title="Codes to add to the funnel">
            <div className="space-y-5">
              {[...detail.codes, detail.adLink].map((c) => <CodeBlock key={c.title} code={c} />)}
            </div>
          </Card>
        </>
      )}
    </div>
  );
}

function Stat({ label, value, note }: { label: string; value: ReactNode; note?: string }) {
  return (
    <div>
      <dt className="text-xs" style={{ color: "var(--text-muted)" }}>{label}</dt>
      <dd className="font-heading text-lg font-bold" style={strong}>{value}</dd>
      {note && <dd className="text-xs" style={muted}>{note}</dd>}
    </div>
  );
}

function CodeBlock({ code }: { code: Code }) {
  const [copied, setCopied] = useState(false);
  return (
    <div>
      <div className="flex justify-between items-start gap-4">
        <div>
          <p className="text-sm font-medium" style={strong}>{code.title}</p>
          <p className="text-xs" style={muted}>{code.where}</p>
        </div>
        <button className={link} style={{ color: "var(--primary)" }} onClick={() => navigator.clipboard.writeText(code.code).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); })}>
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="mt-2 p-3 rounded-lg text-xs whitespace-pre-wrap break-all" style={field}>{code.code}</pre>
    </div>
  );
}

function Follow({ clientId, leads }: { clientId: string; leads: Home["leads"] }) {
  const [id, setId] = useState("");
  const [person, setPerson] = useState<Person | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const follow = (who: string) =>
    start(async () => {
      const r = await followPerson(clientId, who).catch(() => null);
      setPerson(r?.ok ? r.person : null);
      setError(r?.ok ? null : r?.error ?? "They couldn't be loaded. Try again in a few minutes.");
    });
  return (
    <Card title="Follow one person">
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (id.trim()) follow(id); }}>
        <input aria-label="Lead or visitor ID" placeholder="Pick a recent lead, or paste an ID" list="swarm-leads" value={id} onChange={(e) => setId(e.target.value)} className={input} style={field} />
        <datalist id="swarm-leads">
          {leads.map((l) => <option key={l.id} value={l.id}>{[when(l.created_at), l.form, l.campaign, l.stage].filter(Boolean).join(" · ")}</option>)}
        </datalist>
        <button type="submit" disabled={pending} className={cta} style={ctaStyle}>{pending ? "Loading…" : "Follow"}</button>
      </form>
      {error && <div className="mt-3"><Problem>{error}</Problem></div>}
      {person && (
        <ol className="mt-4 space-y-2">
          {person.steps.map((s) => (
            <li key={s.step} className="flex justify-between gap-4 text-sm" style={s.done ? strong : { color: "var(--text-muted)" }}>
              <span className="flex items-center gap-2"><span className="material-symbols-outlined text-[16px]">{s.done ? "check_circle" : "radio_button_unchecked"}</span>{STEP[s.step] ?? s.step}</span>
              <span className="text-xs">{s.done ? (s.at ? when(s.at) : "Yes") : "Not yet"}</span>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}
