import { HttpClient } from "../api/http";
import { config, resolvedDataSource } from "../config/env";
import type { Place } from "../domain/headcount";
import type { IncidentKind, Priority } from "../domain/incidents";
import type { Status } from "../domain/journey";

/**
 * What the Mutawif's page reads and does, behind one interface: the platform
 * (/v1/mutawif/…, with the secret in their link) or, in the demo build, the
 * sample, which needs no platform at all.
 */

export interface MPilgrim {
  id: string;
  full_name: string;
  full_name_ar: string | null;
  gender: "male" | "female";
  phone: string | null;
  needs: string[];
  status: Status;
  language: string | null;
  has_card: boolean;
}

export interface MHeadcount {
  id: string;
  place: Place;
  note: string | null;
  expected: number;
  started_at: string;
  marks: { pilgrim_id: string; how: "scan" | "tap"; marked_at: string }[];
}

export interface MGroup {
  id: string;
  code: string;
  name: string;
  arrival_date: string | null;
  departure_date: string | null;
  meeting_name: string | null;
  leader_name: string | null;
  leader_phone: string | null;
  pilgrims: MPilgrim[];
  headcount: MHeadcount | null;
  last: { place: Place; note: string | null; expected: number; here: number; finished_at: string; reported: number | null } | null;
}

export interface MAlert {
  id: string;
  ref: number;
  kind: IncidentKind;
  priority: Priority;
  status: "open" | "assigned" | "resolved";
  location: string | null;
  description: string;
  opened_at: string;
  team: string | null;
  pilgrim_ok_at: string | null;
  pilgrim_id: string | null;
  pilgrim_name: string | null;
  pilgrim_name_ar: string | null;
  pilgrim_phone: string | null;
  group_code: string;
  going: boolean;
}

export interface MutawifPage {
  name: string;
  name_ar: string | null;
  photo: string | null;
  operator: string;
  operator_ar: string | null;
  is_demo: boolean;
  groups: MGroup[];
  alerts: MAlert[];
}

export interface Scanned {
  id: string;
  full_name: string;
  full_name_ar: string | null;
  already: boolean;
}

export interface Badge {
  name: string;
  name_ar: string | null;
  photo: string | null;
  languages: string[];
  operator: string;
  operator_ar: string | null;
  is_demo: boolean;
  groups: { code: string; name: string }[];
  valid: true;
}

export interface MutawifSource {
  me(): Promise<MutawifPage>;
  start(groupId: string, place: Place, note: string | null): Promise<MutawifPage>;
  scan(headcountId: string, text: string): Promise<MutawifPage & { scanned: Scanned }>;
  mark(headcountId: string, pilgrimId: string, here: boolean): Promise<MutawifPage>;
  finish(headcountId: string, reportMissing: boolean): Promise<MutawifPage & { reported: number; missing: number }>;
  going(incidentId: string): Promise<MutawifPage>;
  /** In the demo only: what a pilgrim's card would read, for someone not counted yet (leaving two out). */
  sampleCard?(headcountId: string): string | null;
}

export function secret(): string | null {
  const h = (globalThis.location?.hash ?? "").slice(1);
  return /^(mw|mv)_/.test(h) ? h : null;
}

const sampleOnly = (tok: string) => tok.includes("_sample.") || resolvedDataSource() === "mock";

class PlatformMutawif implements MutawifSource {
  private readonly http: HttpClient;
  constructor(tok: string) {
    this.http = new HttpClient({ baseUrl: config.apiUrl, apiKey: tok, timeoutMs: 12_000 });
  }
  me() {
    return this.http.get<MutawifPage>("/v1/mutawif/me");
  }
  start(groupId: string, place: Place, note: string | null) {
    return this.http.post<MutawifPage>("/v1/mutawif/headcounts", { group_id: groupId, place, note });
  }
  scan(hid: string, text: string) {
    return this.http.post<MutawifPage & { scanned: Scanned }>(`/v1/mutawif/headcounts/${encodeURIComponent(hid)}/scan`, { text });
  }
  mark(hid: string, pilgrimId: string, here: boolean) {
    return this.http.post<MutawifPage>(`/v1/mutawif/headcounts/${encodeURIComponent(hid)}/mark`, { pilgrim_id: pilgrimId, here });
  }
  finish(hid: string, reportMissing: boolean) {
    return this.http.post<MutawifPage & { reported: number; missing: number }>(`/v1/mutawif/headcounts/${encodeURIComponent(hid)}/finish`, {
      report_missing: reportMissing,
    });
  }
  going(id: string) {
    return this.http.post<MutawifPage>(`/v1/mutawif/alerts/${encodeURIComponent(id)}/going`);
  }
}

/** The demo, loaded on first use (mutawif/sample.ts reads sample/demo.json). */
class LazySample implements MutawifSource {
  private ready: SampleLike | null = null;
  private readonly made: Promise<SampleLike>;
  constructor(tok: string) {
    this.made = import("./sample").then(({ SampleMutawif }) => (this.ready = new SampleMutawif(tok)));
  }
  me() {
    return this.made.then((s) => s.me());
  }
  start(groupId: string, place: Place, note: string | null) {
    return this.made.then((s) => s.start(groupId, place, note));
  }
  scan(hid: string, text: string) {
    return this.made.then((s) => s.scan(hid, text));
  }
  mark(hid: string, pilgrimId: string, here: boolean) {
    return this.made.then((s) => s.mark(hid, pilgrimId, here));
  }
  finish(hid: string, reportMissing: boolean) {
    return this.made.then((s) => s.finish(hid, reportMissing));
  }
  going(id: string) {
    return this.made.then((s) => s.going(id));
  }
  sampleCard(hid: string) {
    return this.ready?.sampleCard(hid) ?? null;
  }
}

type SampleLike = MutawifSource & { sampleCard(hid: string): string | null };

/* made once, above the language switch (which rebuilds the page), so a count survives it */
export function makeMutawifSource(): MutawifSource | null {
  const tok = secret();
  if (!tok?.startsWith("mw_")) return null;
  return sampleOnly(tok) ? new LazySample(tok) : new PlatformMutawif(tok);
}

export async function readBadge(tok: string): Promise<Badge> {
  if (sampleOnly(tok)) return (await import("./sample")).sampleBadge(tok);
  return new HttpClient({ baseUrl: config.apiUrl, apiKey: tok, timeoutMs: 12_000 }).get<Badge>("/v1/mutawif/badge");
}
