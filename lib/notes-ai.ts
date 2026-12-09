// Fallback classifier for note entries the regex rules in lib/notes-parser.ts
// couldn't place. One batched call per sync (chunked), JSON-schema-constrained
// to the same event enum. Claude is reached through the Claude gateway on the
// VPS (CLAUDE_GATEWAY_URL + CLAUDE_GATEWAY_KEY) or, without it, an
// ANTHROPIC_API_KEY. Neither → returns null and the caller keeps those
// entries as NOTE.

import Anthropic from "@anthropic-ai/sdk";
import { type NoteEventValue } from "./notes-parser";
import { DQ_REASONS, type DqReasonValue } from "./lead-status";

const MODEL = "claude-sonnet-4-6";

// The Claude gateway (headless Claude Code on the VPS). It picks the model by
// tier: "small" for quick classification, "medium" for the harder notes.
const GATEWAY = (process.env.CLAUDE_GATEWAY_URL || "").replace(/\/+$/, "");
const viaGateway = () => !!(GATEWAY && process.env.CLAUDE_GATEWAY_KEY);
const aiConfigured = () => viaGateway() || !!process.env.ANTHROPIC_API_KEY;

async function gatewayJson<T>(system: string, prompt: string, schema: unknown, tier: "small" | "medium"): Promise<T> {
  const res = await fetch(`${GATEWAY}/v1/chat`, {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.CLAUDE_GATEWAY_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ system, prompt, json_schema: schema, tier }),
    signal: AbortSignal.timeout(280_000),
  });
  const j = (await res.json().catch(() => ({}))) as { error?: string; structured?: T; text?: string };
  if (!res.ok) throw new Error(`Claude gateway: ${j.error || res.status}`);
  return j.structured ?? (JSON.parse(j.text || "") as T);
}
const BATCH = 100;
// The events this pass may answer with — the call-attempt kinds and
// AM_SCENARIO come from the rules (lib/notes-parser.ts), never from here.
const AI_EVENTS: NoteEventValue[] = ["CALL_ATTEMPT", "DQ_SPAM", "HANDOVER_LIVE", "HANDOVER_TEXT", "CONSULT_BOOKED", "CONSULT_ATTENDED", "QUOTE_SENT", "NOTE"];

const SYSTEM = `You classify short call-centre notes about sales leads for an Australian home-services agency.
Each note is one touch logged by the team. Pick exactly one event per note:
- CALL_ATTEMPT: tried to reach the lead and didn't get through (no answer, voicemail, text sent, busy, call back later)
- DQ_SPAM: bad or fake lead (wrong/disconnected number, invalid details, test lead)
- HANDOVER_LIVE: lead was transferred live on the phone to the client
- HANDOVER_TEXT: lead was handed to the client by text/email, or a live transfer was attempted
- CONSULT_BOOKED: a consult, site visit or inspection was booked
- CONSULT_ATTENDED: the consult, site visit or inspection happened
- QUOTE_SENT: a quote was provided
- NOTE: anything else (general comments, qualification details, follow-ups that aren't the above)
Notes are terse and use shorthand. When unsure, answer NOTE.`;

const SCHEMA = {
  type: "object",
  properties: {
    results: {
      type: "array",
      items: {
        type: "object",
        properties: { id: { type: "integer" }, event: { type: "string", enum: AI_EVENTS } },
        required: ["id", "event"],
        additionalProperties: false,
      },
    },
  },
  required: ["results"],
  additionalProperties: false,
};

// texts[i] → event. Returns null when there's no API key; throws on API
// errors so the sync can retry those notes next time.
export async function classifyNotesWithAI(texts: string[]): Promise<NoteEventValue[] | null> {
  if (!aiConfigured() || !texts.length) return null;
  const client = viaGateway() ? null : new Anthropic();
  const out: NoteEventValue[] = texts.map(() => "NOTE");

  for (let start = 0; start < texts.length; start += BATCH) {
    const batch = texts.slice(start, start + BATCH);
    const ask = `Classify each note. Return one result per id.\n\n${batch.map((t, i) => `${i}: ${t}`).join("\n")}`;
    let parsed: { results: { id: number; event: NoteEventValue }[] };
    if (!client) parsed = await gatewayJson(SYSTEM, ask, SCHEMA, "medium");
    else {
    const response = await client.messages.create({
      model: MODEL,
      max_tokens: 16000,
      system: SYSTEM,
      messages: [
        {
          role: "user",
          content: ask,
        },
      ],
      output_config: { format: { type: "json_schema", schema: SCHEMA } },
    });
    if (response.stop_reason === "refusal" || response.stop_reason === "max_tokens") {
      throw new Error(`Note classification stopped early (${response.stop_reason})`);
    }
    const text = response.content.find((b): b is Anthropic.TextBlock => b.type === "text")?.text ?? "";
    parsed = JSON.parse(text) as { results: { id: number; event: NoteEventValue }[] };
    }
    for (const r of parsed.results ?? []) {
      if (Number.isInteger(r.id) && r.id >= 0 && r.id < batch.length && AI_EVENTS.includes(r.event)) out[start + r.id] = r.event;
    }
  }
  return out;
}

// ── Why a lead was disqualified ──────────────────────────────────────────
// For DQ'd leads whose feedback the rules (dqFromNotes) couldn't read — an
// account manager's write-up, say. Haiku, strict reason enum + a short
// evidence line. Same contract as above: null without a key, throws on API
// errors.
const DQ_MODEL = "claude-haiku-4-5";
const DQ_BATCH = 50;

const DQ_SYSTEM = `You read the call notes for sales leads an Australian home-services agency disqualified, and say why each was disqualified.
Pick exactly one reason per lead:
- SPAM: fake or unreachable details (wrong/disconnected number, test lead)
- LOCATION: outside the area the business services
- BUDGET: couldn't afford it / too expensive
- PRICE_SHOPPER: only collecting quotes or looking around on price
- NOT_INTERESTED: didn't want it, didn't enquire, already has someone
- GHOSTED: stopped responding
- NOT_SUITABLE: the job or the person isn't a fit for the service
- UNKNOWN: the notes don't say
Evidence: at most 20 words, quoting or paraphrasing the notes that show the reason. When unsure, answer UNKNOWN.`;

const DQ_SCHEMA = {
  type: "object",
  properties: {
    results: {
      type: "array",
      items: {
        type: "object",
        properties: { id: { type: "integer" }, reason: { type: "string", enum: [...DQ_REASONS] }, evidence: { type: "string" } },
        required: ["id", "reason", "evidence"],
        additionalProperties: false,
      },
    },
  },
  required: ["results"],
  additionalProperties: false,
};

const words20 = (s: string) => s.trim().split(/\s+/).slice(0, 20).join(" ");

// leads[i] = that lead's note entries, oldest first → its reason.
export async function classifyDqWithAI(leads: string[][]): Promise<{ reason: DqReasonValue; evidence: string }[] | null> {
  if (!aiConfigured() || !leads.length) return null;
  const client = viaGateway() ? null : new Anthropic();
  const out = leads.map(() => ({ reason: "UNKNOWN" as DqReasonValue, evidence: "" }));

  for (let start = 0; start < leads.length; start += DQ_BATCH) {
    const batch = leads.slice(start, start + DQ_BATCH);
    const ask = `Give each lead's DQ reason. Return one result per id.\n\n${batch.map((notes, i) => `Lead ${i}:\n${notes.map((n) => `- ${n}`).join("\n")}`).join("\n\n")}`;
    let parsed: { results: { id: number; reason: DqReasonValue; evidence: string }[] };
    if (!client) parsed = await gatewayJson(DQ_SYSTEM, ask, DQ_SCHEMA, "small");
    else {
    const response = await client.messages.create({
      model: DQ_MODEL,
      max_tokens: 8000,
      system: DQ_SYSTEM,
      messages: [
        {
          role: "user",
          content: ask,
        },
      ],
      output_config: { format: { type: "json_schema", schema: DQ_SCHEMA } },
    });
    if (response.stop_reason === "refusal" || response.stop_reason === "max_tokens") {
      throw new Error(`DQ classification stopped early (${response.stop_reason})`);
    }
    const text = response.content.find((b): b is Anthropic.TextBlock => b.type === "text")?.text ?? "";
    parsed = JSON.parse(text) as { results: { id: number; reason: DqReasonValue; evidence: string }[] };
    }
    for (const r of parsed.results ?? []) {
      if (Number.isInteger(r.id) && r.id >= 0 && r.id < batch.length && DQ_REASONS.includes(r.reason)) out[start + r.id] = { reason: r.reason, evidence: words20(r.evidence ?? "") };
    }
  }
  return out;
}
