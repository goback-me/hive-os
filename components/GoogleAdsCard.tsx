"use client";

import { useEffect, useState } from "react";

type Account = { id: string; name: string; loginCustomerId: string | null; currency: string | null; manager: string | null };

const fmtId = (id: string) => (id.length === 10 ? `${id.slice(0, 3)}-${id.slice(3, 6)}-${id.slice(6)}` : id);
const when = (iso: string) => new Date(iso).toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

export const SCRIPT_STEPS = [
  "Sign in to the client's Google Ads account (Standard or Admin access).",
  "Go to Tools → Bulk actions → Scripts, then click + → New script.",
  "Delete the sample code, paste the whole script, and name it \"Hive HQ sync\".",
  "Click Authorize and allow access when Google asks.",
  "Click Run (not Preview) once — it sends the account's history to Hive HQ. Check the log says \"Sent … rows\".",
  "Back on the Scripts list, set Frequency to Hourly.",
];

// Google Ads for one client (lib/google-ads.ts). Two ways in, never both:
// a Google Ads Script in the client's account (works now, no developer token),
// or picking the account through the Google Ads API (needs the developer token).
export default function GoogleAdsCard({
  clientId,
  mode,
  customerId,
  customerName,
  syncedAt,
  syncError,
  hasScriptKey,
  blocker,
}: {
  clientId: string;
  mode: "api" | "script" | null;
  customerId: string | null;
  customerName: string | null;
  syncedAt: string | null;
  syncError: string | null;
  hasScriptKey: boolean; // a script was generated (maybe not run yet)
  blocker: string | null; // why the API way can't be used yet, null = ready
}) {
  const connected = Boolean(customerId && mode);
  const [view, setView] = useState<"status" | "script" | "api">(connected ? "status" : hasScriptKey || blocker ? "script" : "api");
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [selected, setSelected] = useState("");
  const [script, setScript] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (view !== "api" || blocker || accounts) return;
    fetch("/api/google-ads/accounts")
      .then((r) => r.json())
      .then((d) => {
        if (d.error) setError(d.error);
        setAccounts(d.accounts ?? []);
      })
      .catch(() => setAccounts([]));
  }, [view, blocker, accounts]);

  // An existing script loads when its panel opens.
  useEffect(() => {
    if (view !== "script" || script || !hasScriptKey) return;
    fetch(`/api/google-ads/script?clientId=${clientId}`)
      .then((r) => r.json())
      .then((d) => setScript(d.script ?? null))
      .catch(() => {});
  }, [view, script, hasScriptKey, clientId]);

  function post(path: string, body: object, label: string, reload = true) {
    setBusy(label);
    setError(null);
    return fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clientId, ...body }) })
      .then((r) => r.json())
      .then((d) => {
        if (d.error) throw new Error(d.error);
        if (reload) window.location.reload();
        return d;
      })
      .catch((e) => setError(e.message))
      .finally(() => setBusy(null));
  }

  function newScript() {
    if (script && !confirm("Make a new script? The old copy stops working — it has to be replaced in Google Ads.")) return;
    post("/api/google-ads/script", {}, "script", false).then((d) => d?.script && setScript(d.script));
  }

  function copy() {
    if (!script) return;
    navigator.clipboard.writeText(script).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }

  function connectApi() {
    const picked = accounts?.find((a) => a.id === selected);
    if (!picked) return;
    post("/api/google-ads/connect", { customerId: picked.id, loginCustomerId: picked.loginCustomerId }, "connect");
  }

  function disconnect() {
    const msg =
      mode === "script" || hasScriptKey
        ? "Disconnect Google Ads for this client? The script in Google Ads stops being accepted (delete it there too). Spend already received keeps counting in reports."
        : "Disconnect Google Ads for this client? Spend already synced keeps counting in reports.";
    if (!confirm(msg)) return;
    post("/api/google-ads/disconnect", {}, "disconnect");
  }

  const inputStyle = { width: "100%", background: "var(--surface)", border: "1px solid var(--border)", color: "var(--text-primary)" } as const;
  const ghost = { border: "1px solid var(--border)", color: "var(--text-secondary)" } as const;
  const tab = (active: boolean) => ({ border: "1px solid var(--border)", color: active ? "var(--primary)" : "var(--text-secondary)", background: active ? "var(--primary-tint)" : undefined });

  return (
    <div className="card rounded-2xl p-5">
      <div className="flex justify-between items-center mb-3">
        <h4 className="font-heading font-bold text-sm" style={{ color: "var(--text-primary)" }}>Google Ads</h4>
        <span
          className="px-2 py-1 text-[10px] font-bold rounded uppercase"
          style={connected ? { background: "var(--primary-tint)", color: "var(--primary)" } : { background: "var(--surface-hover)", color: "var(--text-secondary)" }}
        >
          {connected ? (mode === "script" ? "Connected · script" : "Connected · API") : hasScriptKey ? "Waiting for script" : "Not connected"}
        </span>
      </div>

      {error && <p className="text-xs mb-3" style={{ color: "var(--danger)" }}>{error}</p>}

      {connected && view === "status" && (
        <div>
          <div className="flex items-center gap-3 p-3 rounded-xl mb-4" style={{ background: "var(--surface-hover)" }}>
            <span className="icon-chip w-10 h-10 shrink-0" style={{ background: "var(--primary-tint)" }}>
              <span className="material-symbols-outlined text-[20px]" style={{ color: "var(--primary)" }}>ads_click</span>
            </span>
            <div className="min-w-0">
              <p className="text-sm font-semibold truncate" style={{ color: "var(--text-primary)" }}>
                {customerName ?? "Google Ads"} <span style={{ color: "var(--text-muted)" }}>({fmtId(customerId!)})</span>
              </p>
              <p className="text-xs flex items-center gap-1.5" style={{ color: syncError ? "var(--danger)" : "var(--text-secondary)" }}>
                <span className="w-1.5 h-1.5 rounded-full" style={{ background: syncError ? "var(--danger)" : "var(--primary)" }} />
                {syncError
                  ? `Last sync failed: ${syncError}`
                  : syncedAt
                    ? `${mode === "script" ? "Last data from the script" : "Synced"} ${when(syncedAt)} — campaigns are on the Ads tab above`
                    : "First sync running — refresh in a minute"}
              </p>
            </div>
          </div>
          <div className="flex gap-2 flex-wrap">
            {mode === "api" ? (
              <button onClick={() => post("/api/google-ads/sync", {}, "sync")} disabled={!!busy} className="px-3 py-2 rounded-lg text-xs font-bold disabled:opacity-50" style={ghost}>
                {busy === "sync" ? "Syncing…" : "Sync now"}
              </button>
            ) : (
              <button onClick={() => setView("script")} className="px-3 py-2 rounded-lg text-xs font-bold" style={ghost}>
                Show script
              </button>
            )}
            <button onClick={disconnect} disabled={!!busy} className="px-3 py-2 rounded-lg text-xs font-bold" style={{ border: "1px solid var(--border)", color: "var(--danger)" }}>
              Disconnect
            </button>
          </div>
        </div>
      )}

      {(!connected || view !== "status") && (
        <>
          {!connected && (
            <div className="flex gap-2 mb-3">
              <button onClick={() => setView("script")} className="px-3 py-1.5 rounded-lg text-xs font-bold" style={tab(view === "script")}>
                Google Ads script
              </button>
              <button onClick={() => setView("api")} className="px-3 py-1.5 rounded-lg text-xs font-bold" style={tab(view === "api")}>
                Pick account (API)
              </button>
            </div>
          )}

          {view === "script" && (
            <div className="p-3 rounded-xl space-y-3" style={{ border: "1px solid var(--border)" }}>
              <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                Works now — no developer token needed. Someone with Standard or Admin access to the client&apos;s Google Ads account pastes this script in and schedules it hourly.
              </p>
              {script ? (
                <>
                  <ol className="text-xs list-decimal pl-5 space-y-1" style={{ color: "var(--text-secondary)" }}>
                    {SCRIPT_STEPS.map((s) => (
                      <li key={s}>{s}</li>
                    ))}
                  </ol>
                  <textarea readOnly value={script} rows={8} className="px-3 py-2 rounded-lg outline-none text-[11px] font-mono" style={inputStyle} onFocus={(e) => e.target.select()} />
                  <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                    The script holds this client&apos;s private key — send it only to whoever is setting it up.
                  </p>
                </>
              ) : hasScriptKey ? (
                <p className="text-xs" style={{ color: "var(--text-muted)" }}>Loading the script…</p>
              ) : null}
              <div className="flex gap-2 flex-wrap">
                {script && (
                  <button onClick={copy} className="btn-gradient px-4 py-2 rounded-lg text-xs font-bold">
                    {copied ? "Copied" : "Copy script"}
                  </button>
                )}
                <button onClick={newScript} disabled={!!busy} className={`${script ? "" : "btn-gradient "}px-4 py-2 rounded-lg text-xs font-bold disabled:opacity-50`} style={script ? ghost : undefined}>
                  {busy === "script" ? "Making…" : script ? "New key" : "Get the script"}
                </button>
                {connected && (
                  <button onClick={() => setView("status")} className="px-4 py-2 rounded-lg text-xs font-bold" style={ghost}>
                    Back
                  </button>
                )}
                {!connected && hasScriptKey && (
                  <button onClick={disconnect} disabled={!!busy} className="px-4 py-2 rounded-lg text-xs font-bold" style={{ border: "1px solid var(--border)", color: "var(--danger)" }}>
                    Cancel script
                  </button>
                )}
              </div>
            </div>
          )}

          {view === "api" && (
            <div className="p-3 rounded-xl space-y-2" style={{ border: "1px solid var(--border)" }}>
              {blocker ? (
                <p className="text-xs" style={{ color: "var(--tag-amber-fg)" }}>
                  Not available yet: {blocker} Use the Google Ads script for now — switch over later by disconnecting it and picking the account here.
                </p>
              ) : (
                <>
                  <label className="text-xs font-semibold block" style={{ color: "var(--text-secondary)" }}>Google Ads account</label>
                  {accounts === null ? (
                    <p className="text-xs" style={{ color: "var(--text-muted)" }}>Loading the accounts Hive&apos;s Google login can see…</p>
                  ) : accounts.length ? (
                    <select value={selected} onChange={(e) => setSelected(e.target.value)} className="px-3 py-2 rounded-lg outline-none text-sm" style={inputStyle}>
                      <option value="">Pick an account…</option>
                      {accounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name} ({fmtId(a.id)}){a.manager ? ` — via ${a.manager}` : ""}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                      No accounts found. Give Hive&apos;s Google login access to the client&apos;s Google Ads account (Read only is enough), or link it under Hive&apos;s manager account, then reload.
                    </p>
                  )}
                  <button onClick={connectApi} disabled={!!busy || !selected || hasScriptKey} className="btn-gradient px-4 py-2 rounded-lg text-xs font-bold disabled:opacity-50">
                    {busy === "connect" ? "Checking…" : "Connect"}
                  </button>
                  {hasScriptKey && <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>Cancel the script first — a client uses one or the other.</p>}
                </>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
