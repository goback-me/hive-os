"use client";

import { useEffect, useState } from "react";

type Account = { id: string; name: string; loginCustomerId: string | null; currency: string | null; manager: string | null };

const fmtId = (id: string) => (id.length === 10 ? `${id.slice(0, 3)}-${id.slice(3, 6)}-${id.slice(6)}` : id);

// Google Ads for one client (lib/google-ads.ts). Read through the Hive Google
// login, so connecting is just picking the client's account from the list.
export default function GoogleAdsCard({
  clientId,
  customerId,
  customerName,
  syncedAt,
  syncError,
  blocker,
}: {
  clientId: string;
  customerId: string | null;
  customerName: string | null;
  syncedAt: string | null;
  syncError: string | null;
  blocker: string | null; // why Google Ads can't be used yet (no token / scope), null = ready
}) {
  const connected = Boolean(customerId);
  const [showPicker, setShowPicker] = useState(!connected);
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [selected, setSelected] = useState("");
  const [manualId, setManualId] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!showPicker || blocker || accounts) return;
    fetch("/api/google-ads/accounts")
      .then((r) => r.json())
      .then((d) => {
        if (d.error) setError(d.error);
        setAccounts(d.accounts ?? []);
      })
      .catch(() => setAccounts([]));
  }, [showPicker, blocker, accounts]);

  function post(path: string, body: object, label: string) {
    setBusy(label);
    setError(null);
    return fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clientId, ...body }) })
      .then((r) => r.json())
      .then((d) => {
        if (d.error) throw new Error(d.error);
        window.location.reload();
      })
      .catch((e) => setError(e.message))
      .finally(() => setBusy(null));
  }

  function connect() {
    const picked = accounts?.find((a) => a.id === selected);
    const id = picked?.id ?? manualId.replace(/\D/g, "");
    if (!id) return;
    post("/api/google-ads/connect", { customerId: id, loginCustomerId: picked?.loginCustomerId ?? null }, "connect");
  }

  function disconnect() {
    if (!confirm("Disconnect Google Ads for this client? Spend already synced keeps counting in reports.")) return;
    post("/api/google-ads/disconnect", {}, "disconnect");
  }

  const inputStyle = { width: "100%", background: "var(--surface)", border: "1px solid var(--border)", color: "var(--text-primary)" } as const;
  const ghost = { border: "1px solid var(--border)", color: "var(--text-secondary)" } as const;

  return (
    <div className="card rounded-2xl p-5">
      <div className="flex justify-between items-center mb-3">
        <h4 className="font-heading font-bold text-sm" style={{ color: "var(--text-primary)" }}>Google Ads</h4>
        <span
          className="px-2 py-1 text-[10px] font-bold rounded uppercase"
          style={connected && !showPicker ? { background: "var(--primary-tint)", color: "var(--primary)" } : { background: "var(--surface-hover)", color: "var(--text-secondary)" }}
        >
          {connected && !showPicker ? "Connected" : "Not connected"}
        </span>
      </div>

      {error && <p className="text-xs mb-3" style={{ color: "var(--danger)" }}>{error}</p>}

      {blocker && (!connected || showPicker) && (
        <p className="text-xs p-3 rounded-xl" style={{ background: "var(--tag-amber-bg)", color: "var(--tag-amber-fg)" }}>
          {blocker}
        </p>
      )}

      {!blocker && (!connected || showPicker) && (
        <div className="p-3 rounded-xl space-y-2" style={{ border: "1px solid var(--border)" }}>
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
            <>
              <input
                type="text"
                placeholder="Customer ID, e.g. 123-456-7890"
                value={manualId}
                onChange={(e) => setManualId(e.target.value)}
                className="px-3 py-2 rounded-lg outline-none text-sm"
                style={inputStyle}
              />
              <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                No accounts found. Give Hive&apos;s Google login access to the client&apos;s Google Ads account (Read only is enough), or link it under Hive&apos;s manager account, then reload.
              </p>
            </>
          )}
          <div>
            <button onClick={connect} disabled={!!busy || (!selected && !manualId)} className="btn-gradient px-4 py-2 rounded-lg text-xs font-bold disabled:opacity-50">
              {busy === "connect" ? "Checking…" : "Connect"}
            </button>
            {connected && (
              <button onClick={() => setShowPicker(false)} className="ml-2 px-4 py-2 rounded-lg text-xs font-bold" style={ghost}>
                Cancel
              </button>
            )}
          </div>
        </div>
      )}

      {connected && !showPicker && (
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
                    ? `Synced ${new Date(syncedAt).toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })} — campaigns are on the Ads tab above`
                    : "First sync running — refresh in a minute"}
              </p>
            </div>
          </div>
          <div className="flex gap-2 flex-wrap">
            <button onClick={() => post("/api/google-ads/sync", {}, "sync")} disabled={!!busy} className="px-3 py-2 rounded-lg text-xs font-bold disabled:opacity-50" style={ghost}>
              {busy === "sync" ? "Syncing…" : "Sync now"}
            </button>
            <button onClick={() => setShowPicker(true)} className="px-3 py-2 rounded-lg text-xs font-bold" style={ghost}>
              Change account
            </button>
            <button onClick={disconnect} disabled={!!busy} className="px-3 py-2 rounded-lg text-xs font-bold" style={{ border: "1px solid var(--border)", color: "var(--danger)" }}>
              Disconnect
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
