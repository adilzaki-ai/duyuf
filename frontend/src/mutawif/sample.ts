import sample from "../../../sample/demo.json";
import { DataSourceError } from "../api/dataSource";
import { cardIn, tally, type Place } from "../domain/headcount";
import type { IncidentKind, Priority } from "../domain/incidents";
import type { Status } from "../domain/journey";
import { ksaIso } from "../lib/dates";
import type { Badge, MAlert, MGroup, MHeadcount, MPilgrim, MutawifPage, MutawifSource } from "./source";

/* The demo's Mutawif page: loaded only in the demo build, so a real Mutawif's phone never downloads the sample. */

/** The payload a sample link or badge carries (see mockSource: workPayload). */
function payload(tok: string): Record<string, string | null> {
  const raw = tok.replace(/^m[wv]_sample\./, "").replace(/-/g, "+").replace(/_/g, "/");
  const bytes = Uint8Array.from(atob(raw), (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, string | null>;
}

const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

/**
 * The demo: the Mutawif's groups from sample/demo.json, pilgrims numbered as
 * the staff app's sample numbers them (p-12), so a Rafeeq card made there
 * (rfq_sample.p-12.ur) scans here. Counts and reports stay on this page.
 */
export class SampleMutawif implements MutawifSource {
  private page: MutawifPage;
  private n = 0;

  constructor(tok: string, now: Date = new Date()) {
    let x: Record<string, string | null> = {};
    try {
      x = payload(tok);
    } catch {
      /* not a sample payload: the first sample Mutawif */
    }
    const first = sample.mutawifs[0];
    const codes = (x.g ?? first.groups.join(",")).split(",").filter(Boolean);
    const today = ksaIso(now).slice(0, 10);
    const day = (d: number) => new Date(Date.parse(`${today}T12:00:00+03:00`) + d * 86_400_000).toISOString().slice(0, 10);
    const ago = (mins: number) => ksaIso(new Date(now.getTime() - mins * 60_000));
    const ids = new Map<string, string>();
    const place = new Map<string, number>();
    sample.pilgrims.forEach((p, i) => {
      const k = place.get(p.group_code) ?? 0;
      ids.set(`${p.group_code}|${k}`, `p-${i}`);
      place.set(p.group_code, k + 1);
    });
    const groups: MGroup[] = sample.groups
      .filter((g) => codes.includes(g.code))
      .map((g) => {
        const pilgrims: MPilgrim[] = sample.pilgrims
          .map((p, i) => ({ p, id: `p-${i}` }))
          .filter(({ p }) => p.group_code === g.code && p.status !== "departed")
          .map(({ p, id }) => ({
            id,
            full_name: p.full_name,
            full_name_ar: p.full_name_ar,
            gender: p.gender as MPilgrim["gender"],
            phone: p.phone,
            needs: p.needs,
            status: p.status as Status,
            language: p.language,
            has_card: true,
          }))
          .sort((a, b) => a.full_name.localeCompare(b.full_name) || a.id.localeCompare(b.id));
        const h = sample.headcounts.find((c) => c.group_code === g.code);
        return {
          id: `g-${g.code}`,
          code: g.code,
          name: g.name,
          arrival_date: day(g.arrive_in_days),
          departure_date: day(g.depart_in_days),
          meeting_name: g.meeting?.name ?? null,
          leader_name: g.leader_name,
          leader_phone: g.leader_phone,
          pilgrims,
          headcount: null,
          last: h
            ? { place: h.place as Place, note: h.note, expected: pilgrims.length, here: pilgrims.length - h.absent.length, finished_at: ago(h.minutes_ago), reported: 0 }
            : null,
        };
      });
    const alerts: MAlert[] = sample.incidents
      .map((x, i) => ({ x, i }))
      .filter(({ x }) => codes.includes(x.group_code) && x.resolved_after == null)
      .map(({ x, i }) => {
        const pid = x.pilgrim_index == null ? null : ids.get(`${x.group_code}|${x.pilgrim_index}`) ?? null;
        const p = pid ? sample.pilgrims[Number(pid.slice(2))] : null;
        return {
          id: `i-${i}`,
          ref: 1001 + i,
          kind: x.kind as IncidentKind,
          priority: x.priority as Priority,
          status: x.team ? "assigned" : "open",
          location: x.location,
          description: x.description,
          opened_at: ago(x.minutes_ago),
          team: x.team,
          pilgrim_ok_at: null,
          pilgrim_id: pid,
          pilgrim_name: p?.full_name ?? null,
          pilgrim_name_ar: p?.full_name_ar ?? null,
          pilgrim_phone: p?.phone ?? null,
          group_code: x.group_code,
          going: false,
        } satisfies MAlert;
      })
      .sort((a, b) => Number(b.priority === "urgent") - Number(a.priority === "urgent") || b.opened_at.localeCompare(a.opened_at));
    this.page = {
      name: x.n ?? first.name,
      name_ar: x.na ?? first.name_ar,
      photo: null,
      operator: x.o ?? sample.operator.name,
      operator_ar: x.oa ?? sample.operator.name_ar,
      is_demo: true,
      groups,
      alerts,
    };
  }

  private now() {
    return ksaIso(new Date());
  }

  private count(hid: string): { g: MGroup; h: MHeadcount } {
    const g = this.page.groups.find((x) => x.headcount?.id === hid);
    if (!g?.headcount) throw new DataSourceError("this headcount is finished; start a new one", { status: 409 });
    return { g, h: g.headcount };
  }

  async me() {
    return clone(this.page);
  }

  async start(groupId: string, place: Place, note: string | null) {
    const g = this.page.groups.find((x) => x.id === groupId);
    if (!g) throw new DataSourceError("this is not one of your groups", { status: 404 });
    if (!g.headcount)
      g.headcount = { id: `hc-${++this.n}`, place, note: note?.trim() || null, expected: g.pilgrims.length, started_at: this.now(), marks: [] };
    return this.me();
  }

  async scan(hid: string, text: string) {
    const { g, h } = this.count(hid);
    const card = cardIn(text);
    if (!card) throw new DataSourceError("this is not a Rafeeq card", { status: 422 });
    const id = /^rfq_sample\.(p-\d+)/.exec(card)?.[1];
    if (!id) throw new DataSourceError("this card is not in use; tap their name instead", { status: 404 });
    const p = g.pilgrims.find((x) => x.id === id);
    if (!p) {
      const other = sample.pilgrims[Number(id.slice(2))];
      throw new DataSourceError(other ? `${other.full_name} is in group ${other.group_code}, not this one` : "this card is not in use; tap their name instead", {
        status: other ? 409 : 404,
      });
    }
    const already = h.marks.some((m) => m.pilgrim_id === id);
    if (!already) h.marks.push({ pilgrim_id: id, how: "scan", marked_at: this.now() });
    return { ...(await this.me()), scanned: { id, full_name: p.full_name, full_name_ar: p.full_name_ar, already } };
  }

  async mark(hid: string, pilgrimId: string, here: boolean) {
    const { g, h } = this.count(hid);
    if (!g.pilgrims.some((p) => p.id === pilgrimId)) throw new DataSourceError("this pilgrim is not in this group", { status: 404 });
    h.marks = h.marks.filter((m) => m.pilgrim_id !== pilgrimId);
    if (here) h.marks.push({ pilgrim_id: pilgrimId, how: "tap", marked_at: this.now() });
    return this.me();
  }

  async finish(hid: string, reportMissing: boolean) {
    const { g, h } = this.count(hid);
    const t = tally(
      g.pilgrims.map((p) => p.id),
      h.marks.map((m) => m.pilgrim_id),
    );
    let reported = 0;
    if (reportMissing)
      for (const pid of t.missing) {
        if (this.page.alerts.some((a) => a.pilgrim_id === pid && a.kind === "lost" && a.status !== "resolved")) continue;
        const p = g.pilgrims.find((x) => x.id === pid)!;
        this.page.alerts.unshift({
          id: `i-new-${++this.n}`,
          ref: 2000 + this.n,
          kind: "lost",
          priority: "urgent",
          status: "open",
          location: h.note,
          description: `Missing at the headcount. Counted by Mutawif ${this.page.name}.`,
          opened_at: this.now(),
          team: null,
          pilgrim_ok_at: null,
          pilgrim_id: pid,
          pilgrim_name: p.full_name,
          pilgrim_name_ar: p.full_name_ar,
          pilgrim_phone: p.phone,
          group_code: g.code,
          going: false,
        });
        reported += 1;
      }
    g.last = { place: h.place, note: h.note, expected: t.expected, here: t.here, finished_at: this.now(), reported };
    g.headcount = null;
    return { ...(await this.me()), reported, missing: t.missing.length };
  }

  async going(id: string) {
    const a = this.page.alerts.find((x) => x.id === id && x.status !== "resolved");
    if (!a) throw new DataSourceError("no such call for help, or it is already closed", { status: 404 });
    a.going = true;
    return this.me();
  }

  sampleCard(hid: string): string | null {
    const g = this.page.groups.find((x) => x.headcount?.id === hid);
    if (!g?.headcount) return null;
    const seen = new Set(g.headcount.marks.map((m) => m.pilgrim_id));
    /* the last two in the list never come, so the demo shows who is missing */
    const left = g.pilgrims.slice(0, Math.max(0, g.pilgrims.length - 2)).filter((p) => !seen.has(p.id));
    const p = left[Math.floor(Math.random() * left.length)];
    return p ? `${location.href.split("#")[0]}#rfq_sample.${p.id}` : null;
  }
}

/** The demo badge: who it is comes in the code itself; no photo (too big for a QR code). */
export function sampleBadge(tok: string): Badge {
  const x = payload(tok);
  const codes = (x.g ?? "").split(",").filter(Boolean);
  return {
    name: x.n ?? "",
    name_ar: x.na ?? null,
    photo: null,
    languages: (x.l ?? "").split(",").filter(Boolean),
    operator: x.o ?? sample.operator.name,
    operator_ar: x.oa ?? sample.operator.name_ar,
    is_demo: true,
    groups: sample.groups.filter((g) => codes.includes(g.code)).map((g) => ({ code: g.code, name: g.name })),
    valid: true,
  };
}
