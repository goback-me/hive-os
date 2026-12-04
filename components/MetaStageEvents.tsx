"use client";

import { useEffect, useState } from "react";

type State = {
  pixelId: string | null;
  mode: "OFF" | "TEST" | "ON";
  testEventCode: string | null;
  events: { name: string; sent: number; failed: number }[];
  lastError: { error: string | null; at: string } | null;
};

const LABEL: Record<string, string> = {
  QualifiedLead: "Qualified lead (spoken to, real prospect)",
  Schedule: "Booked (consult / onsite quote)",
  QuoteSent: "Quote sent",
  Purchase: "Won (with the sale value)",
};

// "Send lead stages to Meta" on the client's Meta card (lib/meta-capi.ts).
export default function MetaStageEvents({ clientId }: { clientId: string }) {
  const [s, setS] = useState<State | null>(null);
  const [pixel, setPixel] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const load = () =>
    fetch(`/api/meta/stage-events?clientId=${encodeURIComponent(clientId)}`)
      .then((r) => r.json())
      .then((d: State & { error?: string }) => {
        if (d.error) throw new Error(d.error);
        setS(d);
        setPixel(d.pixelId ?? "");
        setCode(d.testEventCode ?? "");
      })
      .catch((e) => setMsg(e.message));
  useEffect(() => { load(); }, [clientId]); // eslint-disable-line react-hooks/exhaustive-deps

  function save(mode: State["mode"]) {
    setBusy(true);
    setMsg(null);
    fetch("/api/meta/stage-events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clientId, pixelId: pixel, mode, testEventCode: code }),
    })
      .then((r) => r.json())
      .then((d) => {
        if (d.error) throw new Error(d.error);
        setMsg(mode === "OFF" ? "Stopped." : mode === "TEST" ? "Test mode on: check Events Manager → Test events after the next stage change." : "On: Meta now gets this client's lead stages.");
        return load();
      })
      .catch((e) => setMsg(e.message))
      .finally(() => setBusy(false));
  }

  const input = { width: "100%", background: "var(--surface)", border: "1px solid var(--border)", color: "var(--text-primary)" } as const;
  const btn = { border: "1px solid var(--border)", color: "var(--text-secondary)" } as const;

  return (
    <div className="mt-4 p-3 rounded-xl space-y-2" style={{ border: "1px solid var(--border)" }}>
      <div className="flex justify-between items-center">
        <p className="text-sm font-semibold" style={{ color: "var(--text-primary)" }}>Send lead stages to Meta</p>
        <span className="px-2 py-1 text-[10px] font-bold rounded uppercase" style={{ background: s?.mode === "ON" ? "var(--primary-tint)" : "var(--surface-hover)", color: s?.mode === "ON" ? "var(--primary)" : "var(--text-secondary)" }}>
          {s ? s.mode : "…"}
        </span>
      </div>
      <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
        When a lead is qualified, books, gets a quote or is won here, Meta is told (email and phone are hashed first). Optimise campaigns on those events and Meta finds people who book and buy, not just fill in forms. Only changes from now on are sent, each once.
      </p>
      <div>
        <label className="text-xs font-semibold block mb-1" style={{ color: "var(--text-secondary)" }}>Pixel (dataset) ID</label>
        <input value={pixel} onChange={(e) => setPixel(e.target.value)} placeholder="From Events Manager, e.g. 1040246991783017" className="px-3 py-2 rounded-lg outline-none text-sm" style={input} />
      </div>
      <div>
        <label className="text-xs font-semibold block mb-1" style={{ color: "var(--text-secondary)" }}>Test event code (for Test only)</label>
        <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="TEST12345, from Events Manager → Test events" className="px-3 py-2 rounded-lg outline-none text-sm" style={input} />
      </div>
      <div className="flex gap-2 flex-wrap">
        <button disabled={busy} onClick={() => save("TEST")} className="px-3 py-2 rounded-lg text-xs font-bold disabled:opacity-50" style={btn}>Test</button>
        <button disabled={busy} onClick={() => save("ON")} className="btn-gradient px-3 py-2 rounded-lg text-xs font-bold disabled:opacity-50">Turn on</button>
        {s && s.mode !== "OFF" && <button disabled={busy} onClick={() => save("OFF")} className="px-3 py-2 rounded-lg text-xs font-bold disabled:opacity-50" style={{ ...btn, color: "var(--danger)" }}>Turn off</button>}
      </div>
      {msg && <p className="text-xs" style={{ color: "var(--text-secondary)" }}>{msg}</p>}
      {s && s.mode !== "OFF" && (
        <div className="text-xs space-y-1" style={{ color: "var(--text-secondary)" }}>
          <p className="font-semibold">Last 7 days</p>
          {s.events.map((e) => (
            <p key={e.name}>
              {LABEL[e.name] ?? e.name}: <b>{e.sent}</b> sent{e.failed ? <span style={{ color: "var(--danger)" }}> · {e.failed} failed</span> : null}
            </p>
          ))}
          {s.lastError && <p style={{ color: "var(--danger)" }}>Last error: {s.lastError.error}</p>}
        </div>
      )}
    </div>
  );
}
