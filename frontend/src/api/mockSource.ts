import sample from "../../../sample/demo.json";
import { cleanGate, cleanTerminal, GATE_PATTERN } from "../domain/airports";
import { brief, flightState, landingDay, normalFlightNumber, waves } from "../domain/brief";
import { checkRow, IMPORT_COLUMNS } from "../domain/importRow";
import { allowedActions, incidentRefusal, type IncidentAction, type IncidentKind, type Priority } from "../domain/incidents";
import { blockOf, load, onShift, shortOf } from "../domain/plan";
import { CONFIRMED, HOLDING, plan as dispatchPlan, type PlanGap, type Role } from "../domain/dispatch";
import { MOVES, refusal, STATUSES, type Status } from "../domain/journey";
import type { Headcount, Mutawif, MutawifChange, NewMutawif } from "../domain/types";
import type { Place } from "../domain/headcount";
import type {
  AiAdvice,
  AiBrief,
  AiCopilot,
  AiGap,
  AiStatus,
  AnalystAnswer,
  AnalystStatus,
  Arrivals,
  Assignment,
  Flight,
  FlightChange,
  FlightDetail,
  FlightEvent,
  Group,
  GroupChange,
  GroupCards,
  HealthBoard,
  HealthRow,
  ImportProblem,
  ImportResult,
  Incident,
  IncidentDetail,
  IncidentEvent,
  IncidentFilter,
  IncidentList,
  IssuedCard,
  JourneyStep,
  Me,
  MovingGroup,
  Need,
  NewFlight,
  NewGroup,
  NewIncident,
  NewPilgrim,
  NewShift,
  NewStaff,
  Overview,
  Pilgrim,
  PilgrimDetail,
  PilgrimChange,
  PilgrimFilter,
  PilgrimHealth,
  RafeeqCardInfo,
  Scope,
  Shift,
  StaffChange,
  StaffMember,
  UnplannedGroup,
  WhatIf,
  NewReturnLeg,
  NewVenue,
  ReturnLeg,
  StaffBooking,
  DispatchNote,
  DispatchPlan,
  DispatchPlanItem,
  DispatchRequest,
  DispatchSettings,
  DispatchView,
  NewWorker,
  Worker,
  WorkerChange,
  Venue,
  VenueChange,
} from "../domain/types";
import { BOOKING_MOVES, bookingRefusal, type StaffAction, type VenueKind } from "../domain/bookings";
import { addDays, ksaDate, ksaIso, KSA_TZ } from "../lib/dates";
import { askViewer, viewerReady } from "../ai/viewerAi";
import { isRafeeqLang, type RafeeqLang } from "../rafeeq/help";
import { assess, type Reading } from "../rafeeq/vitals";
import { DataSourceError, type DataSource } from "./dataSource";

/**
 * The sample, with no backend: sample/demo.json, the same file
 * backend/scripts/seed_demo.py loads into the demo operator. Day offsets are
 * resolved against today, so a group always lands this week and a flight
 * always lands in the next two days. Changes made here live until the page
 * is reloaded.
 */

interface SampleStep {
  from: Status | null;
  to: Status;
  day: number;
  hour: number;
}

interface FlightRecord {
  id: string;
  number: string;
  origin_airport: string;
  arrival_airport: string;
  scheduled_at: string;
  estimated_at: string | null;
  landed_at: string | null;
  terminal: string | null;
  gate: string | null;
  note: string | null;
  history: FlightEvent[];
}

/** The terminal and gate a change names, cleaned as the platform cleans them; the rest left out. */
function placeOf(c: { terminal?: string | null; gate?: string | null }): { terminal?: string | null; gate?: string | null } {
  const out: { terminal?: string | null; gate?: string | null } = {};
  if ("terminal" in c) {
    out.terminal = cleanTerminal(c.terminal);
    if ((out.terminal?.length ?? 0) > 40) throw new DataSourceError("a terminal name is at most 40 letters", { status: 422 });
  }
  if ("gate" in c) {
    out.gate = cleanGate(c.gate);
    if (out.gate && !GATE_PATTERN.test(out.gate))
      throw new DataSourceError("a gate is letters and digits, like H12", { status: 422 });
  }
  return out;
}

const WINDOW_DAYS = 7;
const HOUR = 3_600_000;
/* the platform's windows: an unconfirmed flight stays on the board two days, a confirmed one six hours */
const DUE_GRACE = 48 * HOUR;
const LANDED_GRACE = 6 * HOUR;
const PRE_ARRIVAL: readonly Status[] = ["registered", "visa_issued"];
const ACTOR = "Sample viewer";
const ALL_SCOPES: Scope[] = [
  "group:read",
  "group:write",
  "pilgrim:read",
  "pilgrim:write",
  "pilgrim:status",
  "pilgrim:identity",
  "flight:read",
  "flight:write",
  "incident:read",
  "incident:write",
  "analyst:ask",
  "staff:manage",
  "rafeeq:issue",
  "health:read",
  "device:write",
  "booking:read",
  "booking:write",
  "venue:write",
  "roster:read",
  "roster:write",
  "dispatch:approve",
];

/** A day offset and an hour as an instant, read on the Saudi clock (UTC+3, no daylight saving). */
function at(today: string, day: number, hour: number): string {
  return `${addDays(today, day)}T${String(hour).padStart(2, "0")}:00:00+03:00`;
}

const plusMinutes = (iso: string, mins: number) => ksaIso(new Date(Date.parse(iso) + mins * 60_000));

export class MockSource implements DataSource {
  readonly kind = "mock" as const;
  private readonly today: string;
  /** a fixed moment in tests; the real clock otherwise, so "due" arrives as time passes */
  private readonly clock: () => Date;
  /** "U-ID-0412|2" → the third pilgrim of that group, as sample/demo.json counts them */
  private readonly byPlace = new Map<string, string>();
  private readonly groupsById = new Map<string, Omit<Group, "pilgrims" | "by_status">>();
  private readonly people = new Map<string, PilgrimDetail>();
  private readonly flights = new Map<string, FlightRecord>();
  private readonly shiftsById = new Map<string, Shift>();
  private readonly incidentsById = new Map<string, Omit<IncidentDetail, "allowed">>();
  /* the demo operator's staff, as backend/scripts/seed_demo.py signs them in */
  private readonly staffById = new Map<string, StaffMember>(
    (
      [
        ["Amina Al-Harbi", "amina@duyuf.demo", "administrator"],
        ["Omar Siddiqui", "omar@duyuf.demo", "supervisor"],
        ["Arrivals desk", "desk@duyuf.demo", "staff"],
        ["Ministry visitor", "viewer@duyuf.demo", "viewer"],
      ] as const
    ).map(([display_name, email, role], i) => [
      `s-${i}`,
      {
        id: `s-${i}`,
        display_name,
        email,
        role,
        disabled: false,
        must_change_password: false,
        last_signed_in_at: null,
        created_at: "2026-10-01T09:00:00+03:00",
      },
    ]),
  );

  constructor(now?: Date) {
    this.clock = now ? () => now : () => new Date();
    this.today = ksaDate(this.clock());
    for (const g of sample.groups) {
      this.groupsById.set(`g-${g.code}`, {
        id: `g-${g.code}`,
        code: g.code,
        name: g.name,
        kind: g.kind as Group["kind"],
        season: g.season,
        origin_country: g.origin_country,
        arrival_date: addDays(this.today, g.arrive_in_days),
        departure_date: addDays(this.today, g.depart_in_days),
        leader_name: g.leader_name,
        leader_phone: g.leader_phone,
        meeting_name: g.meeting?.name ?? null,
        meeting_lat: g.meeting?.lat ?? null,
        meeting_lon: g.meeting?.lon ?? null,
        mutawif_id: (() => {
          const i = sample.mutawifs.findIndex((m) => m.groups.includes(g.code));
          return i < 0 ? null : `mu-${i}`;
        })(),
      });
    }
    sample.resources.forEach((r, i) => {
      const id = `s-${i}`;
      this.shiftsById.set(id, {
        id,
        airport: r.airport,
        kind: r.kind as Shift["kind"],
        language: r.language,
        quantity: r.quantity,
        starts_at: at(this.today, r.from_day, 0),
        ends_at: at(this.today, r.to_day, 0),
        note: null,
        created_by: "Demo load",
        created_at: at(this.today, -20, 0),
        source: "manual",
      });
    });
    const flightId = new Map<string, string>();
    for (const f of sample.flights) {
      const id = `f-${f.number.replace(" ", "")}`;
      const scheduled = `${addDays(this.today, f.day)}T${f.time}:00+03:00`;
      flightId.set(f.number, id);
      this.flights.set(id, {
        id,
        number: f.number,
        origin_airport: f.origin_airport,
        arrival_airport: f.arrival_airport,
        scheduled_at: scheduled,
        estimated_at: f.delay_minutes > 0 ? plusMinutes(scheduled, f.delay_minutes) : null,
        landed_at: null,
        terminal: f.terminal ?? null,
        gate: f.gate ?? null,
        note: null,
        history: [{ kind: "created", detail: {}, actor: "Demo load", at: at(this.today, -20, 0) }],
      });
    }
    sample.pilgrims.forEach((p, i) => {
      const group = this.groupsById.get(`g-${p.group_code}`)!;
      const steps = p.history as SampleStep[];
      const history: JourneyStep[] = steps.map((h) => ({
        from_status: h.from,
        to_status: h.to,
        note: null,
        actor: "Demo load",
        at: at(this.today, h.day, h.hour),
      }));
      const status = p.status as Status;
      this.people.set(`p-${i}`, {
        id: `p-${i}`,
        group_id: group.id,
        group_code: group.code,
        group_name: group.name,
        full_name: p.full_name,
        full_name_ar: p.full_name_ar,
        gender: p.gender as Pilgrim["gender"],
        date_of_birth: p.date_of_birth,
        nationality: p.nationality,
        passport_no: p.passport_no,
        phone: p.phone,
        language: p.language,
        status,
        needs: p.needs as Need[],
        updated_at: history[history.length - 1].at,
        arrival_flight_id: p.flight ? flightId.get(p.flight)! : null,
        flight_number: p.flight,
        visa_expires_on: p.visa_ends_in_days == null ? null : addDays(this.today, p.visa_ends_in_days),
        allowed: [...MOVES[status]],
        history,
      });
    });
    const place = new Map<string, number>();
    const byPlace = this.byPlace;
    sample.pilgrims.forEach((p, i) => {
      const n = place.get(p.group_code) ?? 0;
      byPlace.set(`${p.group_code}|${n}`, `p-${i}`);
      place.set(p.group_code, n + 1);
    });
    const t0 = this.clock().getTime();
    const ago = (mins: number) => ksaIso(new Date(t0 - mins * 60_000));
    sample.incidents.forEach((x, i) => {
      const opened = ago(x.minutes_ago);
      const after = (m: number | null) => (m == null ? null : ago(x.minutes_ago - m));
      const pid = x.pilgrim_index == null ? null : byPlace.get(`${x.group_code}|${x.pilgrim_index}`)!;
      const history: IncidentEvent[] = [{ kind: "opened", note: null, team: null, actor: x.reported_by, at: opened }];
      if (x.team) history.push({ kind: "assigned", note: null, team: x.team, actor: "Operations desk", at: after(x.assigned_after)! });
      if (x.resolved_after != null)
        history.push({ kind: "resolved", note: x.resolution, team: null, actor: x.team!, at: after(x.resolved_after)! });
      this.incidentsById.set(`i-${i}`, {
        id: `i-${i}`,
        ref: 1001 + i,
        kind: x.kind as IncidentKind,
        priority: x.priority as Priority,
        status: x.resolved_after != null ? "resolved" : x.team ? "assigned" : "open",
        pilgrim_id: pid,
        pilgrim_name: null,
        pilgrim_name_ar: null,
        group_id: `g-${x.group_code}`,
        group_code: null,
        group_name: null,
        leader_phone: null,
        location: x.location,
        description: x.description,
        team: x.team,
        resolution: x.resolution,
        reported_by: x.reported_by,
        opened_at: opened,
        assigned_at: after(x.assigned_after),
        resolved_at: after(x.resolved_after),
        updated_at: history[history.length - 1].at,
        from_rafeeq: false,
        pilgrim_ok_at: null,
        history,
      });
    });
  }

  private now(): string {
    return ksaIso(this.clock());
  }

  async me(): Promise<Me> {
    const op = sample.operator;
    return {
      tenant: { id: "sample", slug: op.slug, name: op.name, name_ar: op.name_ar, is_demo: true },
      principal: { id: null, name: ACTOR, role: "administrator", email: null, must_change_password: false },
      via: "sample",
      scopes: ALL_SCOPES,
    };
  }

  private withCounts(g: Omit<Group, "pilgrims" | "by_status">): Group {
    const by_status: Group["by_status"] = {};
    let pilgrims = 0;
    for (const p of this.people.values()) {
      if (p.group_id !== g.id) continue;
      pilgrims += 1;
      by_status[p.status] = (by_status[p.status] ?? 0) + 1;
    }
    const m = g.mutawif_id ? this.mtw().get(g.mutawif_id) : undefined;
    return { ...g, mutawif_name: m?.name ?? null, mutawif_name_ar: m?.name_ar ?? null, mutawif_phone: m?.phone ?? null, pilgrims, by_status };
  }

  async overview(): Promise<Overview> {
    const by_status = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<Status, number>;
    const needs: Overview["needs"] = {};
    for (const p of this.people.values()) {
      by_status[p.status] += 1;
      if (p.status !== "departed") for (const n of p.needs) needs[n] = (needs[n] ?? 0) + 1;
    }
    const until = addDays(this.today, WINDOW_DAYS);
    const moving = (field: "arrival_date" | "departure_date"): MovingGroup[] =>
      [...this.groupsById.values()]
        .filter((g) => g[field] != null && g[field]! >= this.today && g[field]! <= until)
        .sort((a, b) => a[field]!.localeCompare(b[field]!) || a.code.localeCompare(b.code))
        .map((g) => ({
          id: g.id,
          code: g.code,
          name: g.name,
          kind: g.kind,
          origin_country: g.origin_country,
          on_date: g[field]!,
          pilgrims: this.withCounts(g).pilgrims,
        }));
    return {
      today: this.today,
      window_days: WINDOW_DAYS,
      groups: this.groupsById.size,
      pilgrims: this.people.size,
      by_status,
      needs,
      arriving: moving("arrival_date"),
      departing: moving("departure_date"),
    };
  }

  async groups(): Promise<Group[]> {
    return [...this.groupsById.values()]
      .map((g) => this.withCounts(g))
      .sort((a, b) => (a.arrival_date ?? "9").localeCompare(b.arrival_date ?? "9") || a.code.localeCompare(b.code));
  }

  async group(id: string): Promise<Group> {
    const g = this.groupsById.get(id);
    if (!g) throw new DataSourceError("no such group", { status: 404 });
    return this.withCounts(g);
  }

  async pilgrims(f: PilgrimFilter) {
    const q = f.q?.trim().toLowerCase();
    const all = [...this.people.values()]
      .filter((p) => !f.group_id || p.group_id === f.group_id)
      .filter((p) => !f.flight_id || p.arrival_flight_id === f.flight_id)
      .filter((p) => !f.status || p.status === f.status)
      .filter(
        (p) =>
          !q ||
          p.full_name.toLowerCase().includes(q) ||
          (p.full_name_ar ?? "").includes(q) ||
          p.passport_no.toLowerCase().includes(q),
      )
      /* the platform's order: groups by arrival, then names */
      .sort(
        (a, b) =>
          (this.groupsById.get(a.group_id)!.arrival_date ?? "9").localeCompare(
            this.groupsById.get(b.group_id)!.arrival_date ?? "9",
          ) ||
          a.group_code.localeCompare(b.group_code) ||
          a.full_name.localeCompare(b.full_name),
      );
    const offset = f.offset ?? 0;
    const items = all.slice(offset, offset + (f.limit ?? 100)).map(({ history: _h, ...p }) => p);
    return { items, total: all.length };
  }

  async pilgrim(id: string): Promise<PilgrimDetail> {
    const p = this.people.get(id);
    if (!p) throw new DataSourceError("no such pilgrim", { status: 404 });
    return { ...p, history: [...p.history] };
  }

  private step(p: PilgrimDetail, to: Status, note: string | null): PilgrimDetail {
    const now = this.now();
    const next: PilgrimDetail = {
      ...p,
      status: to,
      allowed: [...MOVES[to]],
      updated_at: now,
      history: [...p.history, { from_status: p.status, to_status: to, note, actor: ACTOR, at: now }],
    };
    this.people.set(p.id, next);
    return next;
  }

  async movePilgrim(id: string, to: Status, note?: string): Promise<PilgrimDetail> {
    const p = this.people.get(id);
    if (!p) throw new DataSourceError("no such pilgrim", { status: 404 });
    const why = refusal(p.status, to);
    if (why) throw new DataSourceError(why, { status: 409 });
    return { ...this.step(p, to, note ?? null) };
  }

  /* ---- arrivals ---- */

  private view(f: FlightRecord, now: Date): Flight {
    const expected = f.estimated_at ?? f.scheduled_at;
    const on = [...this.people.values()].filter((p) => p.arrival_flight_id === f.id);
    const groups = new Map<string, Flight["groups"][number]>();
    for (const p of on) {
      const g = groups.get(p.group_id) ?? { id: p.group_id, code: p.group_code, name: p.group_name, pilgrims: 0 };
      g.pilgrims += 1;
      groups.set(p.group_id, g);
    }
    const { history: _h, ...rest } = f;
    return {
      ...rest,
      expected_at: expected,
      delay_minutes: Math.floor((Date.parse(expected) - Date.parse(f.scheduled_at)) / 60_000),
      state: flightState(expected, f.scheduled_at, f.landed_at, now),
      groups: [...groups.values()].sort((a, b) => a.code.localeCompare(b.code)),
      brief: brief(on, landingDay(expected)),
    };
  }

  private detail(id: string): FlightDetail {
    const f = this.flights.get(id);
    if (!f) throw new DataSourceError("no such flight", { status: 404 });
    return { ...this.view(f, this.clock()), history: [...f.history] };
  }

  async arrivals(hours: number): Promise<Arrivals> {
    return this.board(hours, {}, []);
  }

  async whatIf(w: WhatIf): Promise<Arrivals> {
    for (const x of w.extra)
      if ((x.kind === "interpreter") !== (x.language != null))
        throw new DataSourceError("an interpreter needs a language; nothing else has one", { status: 422 });
    return this.board(w.hours, Object.fromEntries(w.delays.map((d) => [d.flight_id, d.minutes])), w.extra);
  }

  /** The platform's board: with delays and extra resources it is a what-if, and nothing is kept. */
  private board(hours: number, delays: Record<string, number>, extra: WhatIf["extra"], rosterAsPlanned = false): Arrivals {
    const now = this.clock();
    const t = now.getTime();
    const until = t + hours * HOUR;
    const flights = [...this.flights.values()]
      .map((rec) => {
        const minutes = delays[rec.id];
        if (!minutes || rec.landed_at) return this.view(rec, now);
        const moved = plusMinutes(rec.estimated_at ?? rec.scheduled_at, minutes);
        return this.view({ ...rec, estimated_at: moved }, now);
      })
      .filter((f) => {
        const e = Date.parse(f.expected_at);
        if (e >= until) return false;
        return e >= t || (!f.landed_at && e >= t - DUE_GRACE) || (!!f.landed_at && Date.parse(f.landed_at) >= t - LANDED_GRACE);
      })
      .sort((a, b) => Date.parse(a.expected_at) - Date.parse(b.expected_at) || a.number.localeCompare(b.number));
    const from = ksaDate(now);
    const to = ksaDate(new Date(until));
    const unplanned: UnplannedGroup[] = [];
    for (const g of this.groupsById.values()) {
      if (!g.arrival_date || g.arrival_date < from || g.arrival_date > to) continue;
      const n = [...this.people.values()].filter(
        (p) => p.group_id === g.id && !p.arrival_flight_id && PRE_ARRIVAL.includes(p.status),
      ).length;
      if (n) unplanned.push({ id: g.id, code: g.code, name: g.name, arrival_date: g.arrival_date, without_flight: n });
    }
    unplanned.sort((a, b) => a.arrival_date.localeCompare(b.arrival_date) || a.code.localeCompare(b.code));
    const far = (d: number) => ksaIso(new Date(t + d * 3650 * 24 * HOUR));
    const extras = extra.map((x) => ({ ...x, starts_at: far(-1), ends_at: far(1) }));
    /* a roster shift counts the people still holding it; only those who said yes are confirmed */
    const counted: Shift[] = [];
    const sure: Shift[] = [];
    for (const sh of this.shiftsById.values()) {
      if (sh.source !== "roster") {
        counted.push(sh);
        sure.push(sh);
        continue;
      }
      const mine = this.dsp().requests.filter((a) => a.shift_id === sh.id);
      const holding = Math.min(sh.quantity, mine.filter((a) => HOLDING.includes(a.status)).length);
      const confirmed = Math.min(sh.quantity, mine.filter((a) => CONFIRMED.includes(a.status)).length);
      counted.push({ ...sh, quantity: rosterAsPlanned ? sh.quantity : holding });
      sure.push({ ...sh, quantity: confirmed });
    }
    const rows = load(flights, [...counted, ...extras], now, hours);
    for (const r of rows) {
      const st = Date.parse(r.start);
      const sureShort = shortOf(r.need, onShift([...sure, ...extras], r.airport, st, st + 3 * HOUR));
      const gap = new Map(r.short.map((x) => [`${x.kind}|${x.language}`, x.short]));
      r.waiting = sureShort
        .map((x) => ({ ...x, short: x.short - (gap.get(`${x.kind}|${x.language}`) ?? 0) }))
        .filter((x) => x.short > 0);
    }
    const gapAt = new Set(rows.filter((r) => r.short.length).map((r) => `${Date.parse(r.start)}|${r.airport}`));
    const first = blockOf(t, now);
    const marked = flights.map((f) => {
      const at = Date.parse(f.expected_at);
      return { ...f, short: !f.landed_at && at >= first && gapAt.has(`${blockOf(at, now)}|${f.arrival_airport}`) };
    });
    return {
      now: ksaIso(now),
      hours,
      slot_hours: 3,
      flights: marked,
      waves: waves(marked, now, hours),
      load: rows,
      unplanned,
      what_if: Object.keys(delays).length > 0 || extra.length > 0,
    };
  }

  /* ---- resources on shift ---- */

  async shifts(): Promise<Shift[]> {
    const now = this.clock().getTime();
    const key = (s: Shift) => [s.airport, s.starts_at, s.kind, s.language ?? ""].join("|");
    return [...this.shiftsById.values()]
      .filter((s) => Date.parse(s.ends_at) > now)
      .sort((a, b) => (key(a) < key(b) ? -1 : 1));
  }

  async addShift(n: NewShift): Promise<Shift> {
    if (!/^[A-Za-z]{3}$/.test(n.airport)) throw new DataSourceError("an airport is three letters, like JED", { status: 422 });
    if (Date.parse(n.ends_at) <= Date.parse(n.starts_at))
      throw new DataSourceError("a shift ends after it starts", { status: 422 });
    if ((n.kind === "interpreter") !== (n.language != null))
      throw new DataSourceError("an interpreter needs a language; nothing else has one", { status: 422 });
    if (n.quantity < 1 || n.quantity > 1000) throw new DataSourceError("between 1 and 1000", { status: 422 });
    const s: Shift = {
      id: `s-new-${this.shiftsById.size + 1}-${Date.now()}`,
      airport: n.airport.toUpperCase(),
      kind: n.kind,
      language: n.language,
      quantity: n.quantity,
      starts_at: ksaIso(new Date(n.starts_at)),
      ends_at: ksaIso(new Date(n.ends_at)),
      note: n.note ?? null,
      created_by: ACTOR,
      created_at: this.now(),
    };
    this.shiftsById.set(s.id, s);
    return s;
  }

  async removeShift(id: string): Promise<void> {
    if (!this.shiftsById.delete(id)) throw new DataSourceError("no such shift", { status: 404 });
  }

  async flight(id: string): Promise<FlightDetail> {
    return this.detail(id);
  }

  async createFlight(n: NewFlight): Promise<FlightDetail> {
    const number = normalFlightNumber(n.number);
    if (!number) throw new DataSourceError("a flight number looks like SV 3102: airline code, then number", { status: 422 });
    for (const code of [n.origin_airport, n.arrival_airport])
      if (!/^[A-Za-z]{3}$/.test(code)) throw new DataSourceError("an airport is three letters, like JED", { status: 422 });
    const scheduled = ksaIso(new Date(n.scheduled_at));
    const where = placeOf(n);
    for (const f of this.flights.values())
      if (f.number === number && Date.parse(f.scheduled_at) === Date.parse(scheduled))
        throw new DataSourceError(`already exists: ${number} at that time`, { status: 409 });
    const id = `f-new-${this.flights.size + 1}`;
    this.flights.set(id, {
      id,
      number,
      origin_airport: n.origin_airport.toUpperCase(),
      arrival_airport: n.arrival_airport.toUpperCase(),
      scheduled_at: scheduled,
      estimated_at: null,
      landed_at: null,
      terminal: where.terminal ?? null,
      gate: where.gate ?? null,
      note: n.note ?? null,
      history: [{ kind: "created", detail: { scheduled_at: scheduled }, actor: ACTOR, at: this.now() }],
    });
    return this.detail(id);
  }

  async updateFlight(id: string, change: FlightChange): Promise<FlightDetail> {
    const f = this.flights.get(id);
    if (!f) throw new DataSourceError("no such flight", { status: 404 });
    if ("estimated_at" in change) {
      if (f.landed_at)
        throw new DataSourceError(`${f.number} has landed; its time is no longer an estimate`, { status: 409 });
      f.estimated_at = change.estimated_at ? ksaIso(new Date(change.estimated_at)) : null;
      f.history.push({ kind: "expected", detail: { expected_at: f.estimated_at }, actor: ACTOR, at: this.now() });
    }
    if ("terminal" in change || "gate" in change) {
      Object.assign(f, placeOf(change));
      f.history.push({ kind: "gate", detail: { terminal: f.terminal, gate: f.gate }, actor: ACTOR, at: this.now() });
    }
    if ("note" in change) f.note = change.note ?? null;
    return this.detail(id);
  }

  async assignToFlight(id: string, who: Assignment): Promise<FlightDetail & { added: number }> {
    const f = this.flights.get(id);
    if (!f) throw new DataSourceError("no such flight", { status: 404 });
    if (f.landed_at)
      throw new DataSourceError(`${f.number} has landed; put these pilgrims on another flight`, { status: 409 });
    let chosen: PilgrimDetail[];
    let group: string | undefined;
    if ("group_id" in who) {
      const g = this.groupsById.get(who.group_id);
      if (!g) throw new DataSourceError("no such group", { status: 404 });
      group = g.code;
      chosen = [...this.people.values()].filter(
        (p) => p.group_id === g.id && !p.arrival_flight_id && PRE_ARRIVAL.includes(p.status),
      );
    } else {
      const missing = who.pilgrim_ids.filter((pid) => !this.people.has(pid));
      if (missing.length) throw new DataSourceError(`no such pilgrim: ${missing.join(", ")}`, { status: 404 });
      chosen = who.pilgrim_ids.map((pid) => this.people.get(pid)!);
      const gone = chosen.filter((p) => !PRE_ARRIVAL.includes(p.status)).map((p) => p.full_name);
      if (gone.length)
        throw new DataSourceError(`already in the Kingdom or gone home: ${gone.join(", ")}`, { status: 409 });
    }
    const now = this.now();
    for (const p of chosen)
      this.people.set(p.id, { ...p, arrival_flight_id: f.id, flight_number: f.number, updated_at: now });
    if (chosen.length)
      f.history.push({
        kind: "added",
        detail: group ? { added: chosen.length, group } : { added: chosen.length },
        actor: ACTOR,
        at: now,
      });
    return { ...this.detail(id), added: chosen.length };
  }

  async landFlight(id: string, note?: string): Promise<FlightDetail & { arrived: number; no_visa: number }> {
    const f = this.flights.get(id);
    if (!f) throw new DataSourceError("no such flight", { status: 404 });
    if (f.landed_at) throw new DataSourceError(`${f.number} was already marked landed`, { status: 409 });
    f.landed_at = this.now();
    const on = [...this.people.values()].filter((p) => p.arrival_flight_id === f.id);
    const moving = on.filter((p) => refusal(p.status, "arrived") === null);
    for (const p of moving) this.step(p, "arrived", note || `Flight ${f.number} landed`);
    const no_visa = on.filter((p) => p.status === "registered").length;
    f.history.push({ kind: "landed", detail: { arrived: moving.length, no_visa }, actor: ACTOR, at: f.landed_at });
    return { ...this.detail(id), arrived: moving.length, no_visa };
  }

  /* ---- adding and editing ---- */

  async createGroup(g: NewGroup): Promise<Group> {
    if ([...this.groupsById.values()].some((x) => x.code === g.code))
      throw new DataSourceError(`already exists: a group with code ${g.code}`, { status: 409 });
    if (!/^[A-Z]{2}$/.test(g.origin_country))
      throw new DataSourceError("a value is not in the form expected: country is two letters", { status: 422 });
    if (g.arrival_date && g.departure_date && g.departure_date < g.arrival_date)
      throw new DataSourceError("a value is not in the form expected: it leaves before it arrives", { status: 400 });
    const id = `g-${g.code}`;
    this.groupsById.set(id, { id, ...g });
    return this.withCounts(this.groupsById.get(id)!);
  }

  async updateGroup(id: string, change: GroupChange): Promise<Group> {
    const g = this.groupsById.get(id);
    if (!g) throw new DataSourceError("no such group", { status: 404 });
    const next = { ...g, ...change };
    if (next.mutawif_id && !this.mtw().has(next.mutawif_id))
      throw new DataSourceError("a value is not in the form expected: no such Mutawif", { status: 422 });
    if (next.arrival_date && next.departure_date && next.departure_date < next.arrival_date)
      throw new DataSourceError("a value is not in the form expected: it leaves before it arrives", { status: 400 });
    if ((next.meeting_lat == null) !== (next.meeting_lon == null) || (next.meeting_lat != null && !next.meeting_name))
      throw new DataSourceError("a value is not in the form expected: a meeting point needs a name and a place", { status: 400 });
    this.groupsById.set(id, next);
    for (const p of this.people.values())
      if (p.group_id === id && next.name !== g.name) this.people.set(p.id, { ...p, group_name: next.name });
    return this.withCounts(next);
  }

  private add(p: NewPilgrim, note: string | null): PilgrimDetail {
    const g = this.groupsById.get(p.group_id);
    if (!g) throw new DataSourceError("refers to something that does not exist: the group", { status: 422 });
    const passport = p.passport_no.replace(/\s+/g, "").toUpperCase();
    if ([...this.people.values()].some((x) => x.nationality === p.nationality && x.passport_no === passport))
      throw new DataSourceError(`already exists: passport ${passport}`, { status: 409 });
    const now = this.now();
    const id = `p-new-${this.people.size}-${Date.now()}`;
    const detail: PilgrimDetail = {
      ...p,
      id,
      passport_no: passport,
      group_code: g.code,
      group_name: g.name,
      status: "registered",
      allowed: [...MOVES.registered],
      updated_at: now,
      arrival_flight_id: null,
      flight_number: null,
      history: [{ from_status: null, to_status: "registered", note, actor: ACTOR, at: now }],
    };
    this.people.set(id, detail);
    return detail;
  }

  async createPilgrim(p: NewPilgrim): Promise<PilgrimDetail> {
    return { ...this.add(p, null) };
  }

  async updatePilgrim(id: string, change: PilgrimChange): Promise<PilgrimDetail> {
    const p = this.people.get(id);
    if (!p) throw new DataSourceError("no such pilgrim", { status: 404 });
    const next: PilgrimDetail = { ...p, ...change, updated_at: this.now() };
    if ("arrival_flight_id" in change) next.flight_number = null;
    this.people.set(id, next);
    return { ...next };
  }

  async importPilgrims(groupId: string, rows: Record<string, string>[], dryRun: boolean): Promise<ImportResult> {
    if (!this.groupsById.has(groupId)) throw new DataSourceError("no such group", { status: 404 });
    const errors: ImportProblem[] = [];
    const good: [number, Omit<NewPilgrim, "group_id">][] = [];
    const seen = new Map<string, number>();
    rows.forEach((raw, i) => {
      const { value, problems } = checkRow(raw);
      errors.push(...problems.map((x) => ({ row: i + 1, ...x })));
      if (!value) return;
      const key = `${value.nationality}|${value.passport_no}`;
      if (seen.has(key)) {
        errors.push({ row: i + 1, field: "passport_no", message: `same passport as row ${seen.get(key)}` });
        return;
      }
      seen.set(key, i + 1);
      good.push([i + 1, value]);
    });
    for (const [row, v] of good)
      if ([...this.people.values()].some((x) => x.nationality === v.nationality && x.passport_no === v.passport_no))
        errors.push({ row, field: "passport_no", message: "already registered with this operator" });
    const order = (f: string) => {
      const i = (IMPORT_COLUMNS as readonly string[]).indexOf(f);
      return i < 0 ? 99 : i;
    };
    errors.sort((a, b) => a.row - b.row || order(a.field) - order(b.field));
    const bad = new Set(errors.map((e) => e.row));
    const saved = !dryRun && errors.length === 0 && rows.length > 0;
    if (saved) for (const [, v] of good) this.add({ ...v, group_id: groupId }, "Imported from a spreadsheet");
    return { rows: rows.length, valid: rows.length - bad.size, errors, saved };
  }

  /* ---- incidents ---- */

  /** With the pilgrim's and group's current names, as the platform joins them. */
  private shown(rec: Omit<IncidentDetail, "allowed">): IncidentDetail {
    const p = rec.pilgrim_id ? this.people.get(rec.pilgrim_id) : undefined;
    const g = rec.group_id ? this.groupsById.get(rec.group_id) : undefined;
    return {
      ...rec,
      pilgrim_name: p?.full_name ?? null,
      pilgrim_name_ar: p?.full_name_ar ?? null,
      group_code: g?.code ?? null,
      group_name: g?.name ?? null,
      leader_phone: g?.leader_phone ?? null,
      allowed: allowedActions(rec.status),
      history: [...rec.history],
    };
  }

  async incidents(f: IncidentFilter): Promise<IncidentList> {
    const rank = { urgent: 0, high: 1, normal: 2 } as const;
    const all = [...this.incidentsById.values()];
    const items: Incident[] = all
      .filter((i) => (f.status ?? "active") === "all" || ((f.status ?? "active") === "active") === (i.status !== "resolved"))
      .filter((i) => !f.kind || i.kind === f.kind)
      .filter((i) => !f.pilgrim_id || i.pilgrim_id === f.pilgrim_id)
      .filter((i) => !f.group_id || i.group_id === f.group_id)
      /* the platform's order: still to deal with, most pressing, longest waiting; resolved, latest first */
      .sort((a, b) => {
        const ra = a.status === "resolved" ? 1 : 0;
        const rb = b.status === "resolved" ? 1 : 0;
        if (ra !== rb) return ra - rb;
        if (rank[a.priority] !== rank[b.priority]) return rank[a.priority] - rank[b.priority];
        const ka = ra ? -Date.parse(a.resolved_at!) : Date.parse(a.opened_at);
        const kb = rb ? -Date.parse(b.resolved_at!) : Date.parse(b.opened_at);
        return ka - kb || a.ref - b.ref;
      })
      .map((i) => {
        const { history: _h, ...rest } = this.shown(i);
        return rest;
      });
    const now = this.clock().getTime();
    const week = all.filter((i) => Date.parse(i.opened_at) > now - 7 * 24 * HOUR);
    const median = (xs: number[]) => {
      if (!xs.length) return null;
      const s = [...xs].sort((a, b) => a - b);
      const m = s.length / 2;
      return Math.round(Number.isInteger(m) ? (s[m - 1] + s[m]) / 2 : s[Math.floor(m)]);
    };
    const mins = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 60_000;
    const today = ksaDate(this.clock());
    const teams = new Map<string, number>();
    for (const i of all) if (i.team) teams.set(i.team, Math.max(teams.get(i.team) ?? 0, Date.parse(i.updated_at)));
    return {
      items,
      stats: {
        open: all.filter((i) => i.status === "open").length,
        assigned: all.filter((i) => i.status === "assigned").length,
        urgent: all.filter((i) => i.status !== "resolved" && i.priority === "urgent").length,
        resolved_today: all.filter((i) => i.status === "resolved" && ksaDate(new Date(i.resolved_at!)) === today).length,
        minutes_to_assign: median(week.filter((i) => i.assigned_at).map((i) => mins(i.opened_at, i.assigned_at!))),
        minutes_to_resolve: median(
          week.filter((i) => i.status === "resolved").map((i) => mins(i.opened_at, i.resolved_at!)),
        ),
      },
      teams: [...teams].sort((a, b) => b[1] - a[1]).map(([team]) => team),
    };
  }

  async incident(id: string): Promise<IncidentDetail> {
    const rec = this.incidentsById.get(id);
    if (!rec) throw new DataSourceError("no such incident", { status: 404 });
    return this.shown(rec);
  }

  async raiseIncident(n: NewIncident): Promise<IncidentDetail> {
    if (!n.description.trim()) throw new DataSourceError("a description is needed", { status: 422 });
    let group_id = n.group_id;
    if (n.pilgrim_id) {
      const p = this.people.get(n.pilgrim_id);
      if (!p) throw new DataSourceError("refers to something that does not exist: no such pilgrim", { status: 422 });
      group_id = p.group_id;
    }
    const now = this.now();
    const id = `i-new-${this.incidentsById.size}-${Date.now()}`;
    this.incidentsById.set(id, {
      id,
      ref: 1001 + this.incidentsById.size,
      kind: n.kind,
      priority: n.priority,
      status: "open",
      pilgrim_id: n.pilgrim_id,
      pilgrim_name: null,
      pilgrim_name_ar: null,
      group_id,
      group_code: null,
      group_name: null,
      leader_phone: null,
      location: n.location,
      description: n.description.trim(),
      team: null,
      resolution: null,
      reported_by: ACTOR,
      opened_at: now,
      assigned_at: null,
      resolved_at: null,
      updated_at: now,
      from_rafeeq: false,
      pilgrim_ok_at: null,
      history: [{ kind: "opened", note: null, team: null, actor: ACTOR, at: now }],
    });
    return this.incident(id);
  }

  private act(id: string, action: IncidentAction | null, change: Partial<IncidentDetail>, event: Omit<IncidentEvent, "actor" | "at">) {
    const rec = this.incidentsById.get(id);
    if (!rec) throw new DataSourceError("no such incident", { status: 404 });
    if (action) {
      const why = incidentRefusal(rec.status, action);
      if (why) throw new DataSourceError(why, { status: 409 });
    }
    const now = this.now();
    this.incidentsById.set(id, {
      ...rec,
      ...change,
      updated_at: now,
      history: [...rec.history, { ...event, actor: ACTOR, at: now }],
    });
    return this.incident(id);
  }

  async assignIncident(id: string, team: string, note?: string): Promise<IncidentDetail> {
    const rec = this.incidentsById.get(id);
    const name = team.trim();
    if (!name) throw new DataSourceError("a team is needed", { status: 422 });
    return this.act(
      id,
      "assign",
      { status: "assigned", team: name, assigned_at: rec?.assigned_at ?? this.now() },
      { kind: "assigned", team: name, note: note?.trim() || null },
    );
  }

  async resolveIncident(id: string, resolution: string): Promise<IncidentDetail> {
    if (!resolution.trim()) throw new DataSourceError("say how it was resolved", { status: 422 });
    return this.act(
      id,
      "resolve",
      { status: "resolved", resolution: resolution.trim(), resolved_at: this.now() },
      { kind: "resolved", team: null, note: resolution.trim() },
    );
  }

  async reopenIncident(id: string, note: string): Promise<IncidentDetail> {
    if (!note.trim()) throw new DataSourceError("a note needs words", { status: 422 });
    return this.act(id, "reopen", { status: "open", resolution: null, resolved_at: null }, { kind: "reopened", team: null, note: note.trim() });
  }

  async noteIncident(id: string, note: string): Promise<IncidentDetail> {
    if (!note.trim()) throw new DataSourceError("a note needs words", { status: 422 });
    return this.act(id, null, {}, { kind: "note", team: null, note: note.trim() });
  }

  /* ---- the analyst: it needs the platform; the sample sends nothing anywhere ---- */

  async analystStatus(): Promise<AnalystStatus> {
    return { ready: false, model: "claude-opus-5-5", reason: "sample mode: questions are never sent out" };
  }

  async ask(_question: string, _history: { question: string; answer: string }[]): Promise<AnalystAnswer> {
    throw new DataSourceError("The analyst needs the platform. Sample mode does not send questions out.", { status: 503 });
  }

  async analystRecent(): Promise<AnalystAnswer[]> {
    return [];
  }

  /* ---- Rafeeq cards: a sample card opens the sample Rafeeq page for that pilgrim; nothing is sent ---- */

  private readonly cards = new Map<string, RafeeqCardInfo>();

  async rafeeqCard(pilgrimId: string): Promise<RafeeqCardInfo | null> {
    if (!this.people.has(pilgrimId)) throw new DataSourceError("no such pilgrim", { status: 404 });
    return this.cards.get(pilgrimId) ?? null;
  }

  private card(pilgrimId: string, language?: RafeeqLang): IssuedCard {
    const p = this.people.get(pilgrimId);
    if (!p) throw new DataSourceError("no such pilgrim", { status: 404 });
    if (p.status === "departed")
      throw new DataSourceError("this pilgrim has left the Kingdom; a card would not help them", { status: 409 });
    const lang = language ?? (isRafeeqLang(p.language) ? p.language : "en");
    this.cards.set(pilgrimId, { language: lang, issued_by: ACTOR, issued_at: this.now(), last_used_at: null });
    return {
      token: `rfq_sample.${pilgrimId}.${lang}`,
      language: lang,
      pilgrim_id: pilgrimId,
      full_name: p.full_name,
      full_name_ar: p.full_name_ar,
      group_code: p.group_code,
      group_name: p.group_name,
    };
  }

  async issueRafeeqCard(pilgrimId: string, language?: RafeeqLang): Promise<IssuedCard> {
    return this.card(pilgrimId, language);
  }

  async stopRafeeqCard(pilgrimId: string): Promise<void> {
    this.cards.delete(pilgrimId);
  }

  async issueGroupRafeeqCards(groupId: string, replace: boolean): Promise<GroupCards> {
    if (!this.groupsById.has(groupId)) throw new DataSourceError("no such group", { status: 404 });
    const on = [...this.people.values()]
      .filter((p) => p.group_id === groupId && p.status !== "departed")
      .sort((a, b) => a.full_name.localeCompare(b.full_name));
    const kept = replace ? 0 : on.filter((p) => this.cards.has(p.id)).length;
    return { cards: on.filter((p) => replace || !this.cards.has(p.id)).map((p) => this.card(p.id)), kept };
  }

  /* ---- health: the sample's invented readings, judged by the same rules, times counted back from now ---- */

  private sampleVitals() {
    const t0 = this.clock().getTime();
    const ago = (m: number) => new Date(t0 - m * 60_000).toISOString();
    return sample.vitals.map((v) => ({
      id: this.byPlace.get(`${v.group_code}|${v.pilgrim_index}`)!,
      v,
      readings: v.readings.map((r) => [ago(r.minutes_ago), r.heart_rate, r.temperature] as Reading),
      water: v.water_minutes_ago != null && v.health ? ago(v.water_minutes_ago) : null,
      place: { lat: v.place.lat, lon: v.place.lon, accuracy_m: v.place.accuracy_m, at: ago(v.place.minutes_ago), source: "simulated" as const },
    }));
  }

  async health(): Promise<HealthBoard> {
    const rank = { danger: 0, warning: 1, watch: 2, ok: 3, unknown: 4 };
    const items: HealthRow[] = this.sampleVitals().map(({ id, v, readings, water, place }) => {
      const p = this.people.get(id)!;
      const health = v.health ? { ...assess(readings, water, this.clock()), simulated: true } : null;
      return {
        pilgrim_id: id,
        full_name: p.full_name,
        full_name_ar: p.full_name_ar,
        status: p.status,
        needs: p.needs,
        group_id: p.group_id,
        group_code: p.group_code,
        group_name: p.group_name,
        shares_health: v.health,
        shares_location: true,
        health,
        place,
        alert: null,
      };
    });
    items.sort(
      (a, b) => rank[a.health?.level ?? "unknown"] - rank[b.health?.level ?? "unknown"] || a.full_name.localeCompare(b.full_name),
    );
    const has = (x: HealthRow, r: string) => (x.health?.reasons as string[] | undefined)?.includes(r) ?? false;
    return {
      items,
      stats: {
        danger: items.filter((x) => x.health?.level === "danger").length,
        fever: items.filter((x) => has(x, "fever")).length,
        heart: items.filter((x) => ["heart_high", "heart_unstable", "heart_danger_high", "heart_danger_low"].some((r) => has(x, r))).length,
        dehydration: items.filter((x) => has(x, "dehydration_risk")).length,
        sharing_health: items.filter((x) => x.shares_health).length,
        sharing_location: items.filter((x) => x.shares_location).length,
        no_readings: items.filter((x) => x.health && x.health.heart.state === "unknown" && x.health.temperature.state === "unknown").length,
        alerts: 0,
      },
      at: this.now(),
    };
  }

  async pilgrimHealth(pilgrimId: string): Promise<PilgrimHealth> {
    if (!this.people.has(pilgrimId)) throw new DataSourceError("no such pilgrim", { status: 404 });
    const found = this.sampleVitals().find((x) => x.id === pilgrimId);
    if (!found) return { consent: { health: false, location: false }, health: null, readings: [], alerts: [], places: [] };
    const { v, readings, water, place } = found;
    return {
      consent: { health: v.health, location: true },
      health: v.health ? { ...assess(readings, water, this.clock()), simulated: true } : null,
      readings: readings.map(([at, heart_rate, temperature]) => ({ at, heart_rate, temperature, source: "simulated" })),
      alerts: [],
      places: [place],
    };
  }

  /* ---- the AI helpers: in the client demo, Claude through the viewer with the server's own instructions ---- */

  async aiStatus(): Promise<AiStatus> {
    return (await viewerReady())
      ? { ready: true, model: "Claude, through the viewer" }
      : { ready: false, model: "none", reason: "sample mode: the AI helpers need the platform" };
  }

  private gaps(a: Arrivals): AiGap[] {
    const when = (iso: string) =>
      new Intl.DateTimeFormat("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: KSA_TZ })
        .format(new Date(iso))
        .replace(",", "");
    const out: AiGap[] = [];
    for (const row of a.load)
      for (const s of row.short)
        out.push({ gap: out.length + 1, airport: row.airport, from: when(row.start), hours: a.slot_hours, kind: s.kind, language: s.language, short: s.short, flights: row.flights });
    return out;
  }

  async aiBrief(language: "en" | "ar", _refresh: boolean): Promise<AiBrief> {
    const [ov, arr, inc, health] = await Promise.all([this.overview(), this.arrivals(48), this.incidents({ status: "active" }), this.health()]);
    const flights = arr.flights.filter((f) => !f.landed_at);
    const situation = {
      operator: sample.operator.name,
      pilgrims_by_stage: ov.by_status,
      needs_of_pilgrims_not_yet_home: ov.needs,
      arrivals_next_48h: {
        flights: flights.length,
        pilgrims: flights.reduce((n, f) => n + f.brief.pilgrims, 0),
        delayed: flights.filter((f) => f.state === "delayed").length,
        due_not_confirmed: flights.filter((f) => f.state === "due").length,
        gaps: this.gaps(arr),
        groups_landing_with_pilgrims_on_no_flight: arr.unplanned.map((g) => ({ group: g.code, arrives: g.arrival_date, on_no_flight: g.without_flight })),
      },
      incidents: { ...inc.stats, open_by_kind: inc.items.reduce<Record<string, number>>((m, i) => ({ ...m, [i.kind]: (m[i.kind] ?? 0) + 1 }), {}) },
      health: { sharing: health.stats.sharing_health, danger: health.stats.danger, fever: health.stats.fever },
    };
    const b = await askViewer<AiBrief>("BRIEF", language, situation, "Write the shift briefing from these totals.");
    const screens = ["overview", "arrivals", "resources", "incidents", "health", "groups", "pilgrims"];
    return { ...b, points: (b.points ?? []).filter((p) => screens.includes(p.screen)).slice(0, 5), model: "Claude, through the viewer" };
  }

  async aiCopilot(incidentId: string, language: "en" | "ar"): Promise<AiCopilot> {
    const i = await this.incident(incidentId);
    const p = i.pilgrim_id ? this.people.get(i.pilgrim_id) : undefined;
    const g = i.group_id ? this.groupsById.get(i.group_id) : undefined;
    const teams = (await this.incidents({ status: "all" })).teams;
    const situation = {
      incident: {
        kind: i.kind,
        priority: i.priority,
        status: i.status,
        minutes_open: Math.round((this.clock().getTime() - Date.parse(i.opened_at)) / 60_000),
        location: i.location,
        description: i.description,
        raised_by: i.reported_by,
        team: i.team,
      },
      history: i.history.slice(-8).map((h) => ({ step: h.kind, note: h.note, team: h.team })),
      group: { name: g?.name ?? null, leader_first_name: g?.leader_name?.split(" ")[0] ?? null },
      teams_used_lately: teams,
      ...(p ? { pilgrim: { first_name: p.full_name.split(" ")[0], language: p.language ?? "en", needs: p.needs, stage: p.status } } : {}),
    };
    const c = await askViewer<AiCopilot>("COPILOT", language, situation, "Help the desk with this incident.");
    return { ...c, model: "Claude, through the viewer" };
  }

  async aiAdvice(language: "en" | "ar", hours: number): Promise<AiAdvice> {
    const arr = await this.arrivals(hours);
    const gaps = this.gaps(arr);
    if (!gaps.length) return { summary: null, items: [], gaps, model: null };
    const blocks = arr.load.map((row) => ({
      airport: row.airport,
      flights: row.flights,
      need: row.need,
      on_shift: row.have,
      spare: {
        wheelchair: row.have.wheelchair - row.need.wheelchair,
        bus: row.have.bus - row.need.bus,
        interpreter: Object.fromEntries(Object.entries(row.have.interpreter).map(([l, n]) => [l, n - (row.need.interpreter[l] ?? 0)])),
      },
    }));
    const out = await askViewer<{ summary: string; items: AiAdvice["items"] }>("ADVISOR", language, { hours_ahead: hours, block_hours: arr.slot_hours, gaps, blocks }, "Explain each gap and how to close it.");
    const airports = new Set(arr.load.map((r) => r.airport));
    const items = (out.items ?? []).flatMap((it) => {
      const of = gaps.find((g) => g.gap === it.gap);
      if (!of) return [];
      const x = it.extra;
      const ok = x && airports.has(x.airport) && (x.kind === "interpreter") === !!x.language && Number.isInteger(x.quantity) && x.quantity >= 1;
      return [{ ...it, extra: ok ? x : null, of }];
    });
    return { summary: out.summary, items, gaps, model: "Claude, through the viewer" };
  }

  /* ---- signing in, and staff: the sample has no sign in; its staff list lives until reload ---- */

  async signIn(_email: string, _password: string): Promise<Me> {
    return this.me();
  }

  async signOut(): Promise<void> {}

  async changePassword(_current: string, _next: string): Promise<Me> {
    throw new DataSourceError("The sample has no passwords. Sign in to the platform to change yours.", { status: 400 });
  }

  /* ---- flights home, places and bookings ---- */

  private bk: { legs: Map<string, ReturnLeg[]>; venues: Venue[]; bookings: StaffBooking[] } | null = null;

  private bookingState() {
    if (this.bk) return this.bk;
    const legs = new Map<string, ReturnLeg[]>();
    const departs = new Map(sample.groups.map((g) => [g.code, g.depart_in_days]));
    for (const [code, list] of Object.entries(sample.return_legs as Record<string, { flight_number: string; from_airport: string; to_airport: string; time: string; minutes: number }[]>)) {
      legs.set(
        `g-${code}`,
        list.map((l, i) => {
          const departs_at = `${addDays(this.today, departs.get(code) ?? 0)}T${l.time}:00+03:00`;
          return {
            seq: i + 1,
            flight_number: l.flight_number,
            from_airport: l.from_airport,
            to_airport: l.to_airport,
            departs_at,
            arrives_at: plusMinutes(departs_at, l.minutes),
          };
        }),
      );
    }
    const venues: Venue[] = sample.venues.map((v, i) => ({
      ...v,
      id: `v-${i}`,
      kind: v.kind as VenueKind,
      city: v.city as Venue["city"],
      room_types: v.room_types as Venue["room_types"],
      accessibility: v.accessibility as Venue["accessibility"],
      photos: [],
      phone: null,
      whatsapp: null,
      email: null,
      website: null,
      address: null,
      bookable: true,
      active: true,
    }));
    const ago = (mins: number) => ksaIso(new Date(this.clock().getTime() - mins * 60_000));
    const bookings: StaffBooking[] = sample.bookings.map((b, i) => {
      const v = venues.find((x) => x.name === b.venue)!;
      const pid = this.byPlace.get(`${b.group_code}|${b.pilgrim_index}`)!;
      const p = this.people.get(pid)!;
      const status = b.status as StaffBooking["status"];
      return {
        id: `bk-${i}`,
        ref: 3001 + i,
        venue: { id: v.id, kind: v.kind, city: v.city, name: v.name, name_ar: v.name_ar, phone: null, site_id: v.site_id },
        for_date: addDays(this.today, b.days_ahead),
        at_time: b.time ? `${b.time}:00` : null,
        nights: b.nights,
        people: b.people,
        note: b.note,
        rooms: (b as { rooms?: number }).rooms ?? null,
        room_type: ((b as { room_type?: string }).room_type ?? null) as StaffBooking["room_type"],
        bed: ((b as { bed?: string }).bed ?? null) as StaffBooking["bed"],
        access_needs: ((b as { access_needs?: string[] }).access_needs ?? []) as StaffBooking["access_needs"],
        extras: ((b as { extras?: string[] }).extras ?? []) as StaffBooking["extras"],
        status,
        amount: b.amount || null,
        currency: "SAR",
        pay_at: status === "awaiting_payment" ? "online" : status === "confirmed" ? "venue" : null,
        payment_status: "none",
        payment_provider: null,
        payment_ref: null,
        paid_at: null,
        staff_note: null,
        requested_at: ago(40),
        updated_at: ago(status === "requested" ? 40 : 20),
        pilgrim_id: pid,
        full_name: p.full_name,
        full_name_ar: p.full_name_ar,
        group_code: p.group_code,
        group_id: p.group_id,
        history: [
          { kind: "requested", note: null, actor: "Pilgrim, on Rafeeq", at: ago(40) },
          ...(status !== "requested" ? [{ kind: status, note: null, actor: "Demo load", at: ago(20) }] : []),
        ],
      };
    });
    this.bk = { legs, venues, bookings };
    return this.bk;
  }

  async returnLegs(groupId: string): Promise<ReturnLeg[]> {
    if (!this.groupsById.has(groupId)) throw new DataSourceError("no such group", { status: 404 });
    return (this.bookingState().legs.get(groupId) ?? []).map((l) => ({ ...l }));
  }

  async setReturnLegs(groupId: string, legs: NewReturnLeg[]): Promise<ReturnLeg[]> {
    if (!this.groupsById.has(groupId)) throw new DataSourceError("no such group", { status: 404 });
    for (let i = 1; i < legs.length; i++) {
      if (Date.parse(legs[i].departs_at) <= Date.parse(legs[i - 1].departs_at))
        throw new DataSourceError("list the legs in the order they fly", { status: 422 });
      if (legs[i].from_airport !== legs[i - 1].to_airport)
        throw new DataSourceError(`leg ${i + 1} should leave from ${legs[i - 1].to_airport}, where the one before lands`, { status: 422 });
    }
    const saved = legs.map((l, i) => ({ ...l, seq: i + 1, arrives_at: l.arrives_at ?? null }));
    this.bookingState().legs.set(groupId, saved);
    return saved.map((l) => ({ ...l }));
  }

  async venues(): Promise<Venue[]> {
    return this.bookingState().venues.map((v) => ({ ...v }));
  }

  async addVenue(v: NewVenue): Promise<Venue> {
    if (v.rating != null && !v.rating_source) throw new DataSourceError("say where the rating comes from (rating_source)", { status: 422 });
    const st = this.bookingState();
    const made = { ...v, id: `v-new-${st.venues.length}` };
    st.venues.push(made);
    return { ...made };
  }

  async updateVenue(id: string, change: VenueChange): Promise<Venue> {
    const v = this.bookingState().venues.find((x) => x.id === id);
    if (!v) throw new DataSourceError("no such place", { status: 404 });
    Object.assign(v, change);
    return { ...v };
  }

  async bookings() {
    const list = [...this.bookingState().bookings].sort(
      (a, b) =>
        Number(["requested", "awaiting_payment"].includes(b.status)) - Number(["requested", "awaiting_payment"].includes(a.status)) ||
        b.requested_at.localeCompare(a.requested_at),
    );
    return { bookings: list.map((b) => ({ ...b })), waiting: list.filter((b) => b.status === "requested").length };
  }

  async booking(id: string) {
    const b = this.bookingState().bookings.find((x) => x.id === id);
    if (!b) throw new DataSourceError("no such booking", { status: 404 });
    return { ...b, history: [...(b.history ?? [])] };
  }

  async decideBooking(id: string, action: StaffAction, amount?: number | null, note?: string | null) {
    const b = this.bookingState().bookings.find((x) => x.id === id);
    if (!b) throw new DataSourceError("no such booking", { status: 404 });
    const why = bookingRefusal(b.status, action);
    if (why) throw new DataSourceError(why, { status: 409 });
    if (action === "ask_payment" && !amount) throw new DataSourceError("say how much to pay online", { status: 422 });
    b.status = BOOKING_MOVES[action].to;
    if (action === "ask_payment") {
      b.amount = amount ?? null;
      b.pay_at = "online";
    } else if (action === "confirm") {
      b.amount = amount ?? null;
      b.pay_at = "venue";
    } else if (b.payment_status === "paid") b.payment_status = "refund_due";
    if (note) b.staff_note = note;
    b.updated_at = this.now();
    b.history = [...(b.history ?? []), { kind: b.status, note: note ?? null, actor: ACTOR, at: this.now() }];
    return { ...b, history: [...b.history] };
  }

  /* ---- the roster and the dispatcher: people answer by themselves a few seconds after they are asked ---- */

  private dispatchState: {
    settings: DispatchSettings;
    workers: Worker[];
    requests: DispatchRequest[];
    plan: DispatchPlan | null;
    n: number;
    declinedOnce: boolean;
  } | null = null;

  private static readonly ANSWER_MS = 6_000;
  /* the sample's story: she says no the first time, and the dispatcher finds someone else */
  private static readonly SAYS_NO = "Fatimah Zahrani";

  private dsp() {
    if (this.dispatchState) return this.dispatchState;
    this.dispatchState = {
      settings: { mode: "approve", horizon_hours: 72, answer_minutes: 30, updated_by: "Demo load", updated_at: this.now() },
      workers: sample.workers.map((w, i) => ({
        ...w,
        id: `w-${i}`,
        roles: w.roles as Role[],
        max_hours_week: 48,
        active: true,
        note: null,
        holding: 0,
      })),
      requests: [],
      plan: null,
      n: 0,
      declinedOnce: false,
    };
    return this.dispatchState;
  }

  private dispatchView(): DispatchView {
    const st = this.dsp();
    const now = this.clock().getTime();
    /* answers arrive by themselves in the sample; requests past their time expire */
    for (const r of st.requests) {
      if (r.status !== "asked") continue;
      if (Date.parse(r.answer_by) <= now) {
        r.status = "expired";
        r.answered_at = this.now();
      } else if (now - Date.parse(r.asked_at) >= MockSource.ANSWER_MS) {
        const no = r.name === MockSource.SAYS_NO && !st.declinedOnce;
        if (no) st.declinedOnce = true;
        r.status = no ? "declined" : "accepted";
        r.answered_at = this.now();
      }
    }
    for (const w of st.workers) w.holding = st.requests.filter((r) => r.worker_id === w.id && HOLDING.includes(r.status)).length;
    return {
      settings: { ...st.settings },
      plan: st.plan && { ...st.plan, items: st.plan.items.map((i) => ({ ...i })) },
      requests: [...st.requests].sort((a, b) => a.starts_at.localeCompare(b.starts_at) || a.asked_at.localeCompare(b.asked_at)).map((r) => ({ ...r })),
      provider: null,
    };
  }

  /** The plan, as the platform makes it: lost people on roster shifts, then the board's gaps within the horizon. */
  private dispatchItems(): DispatchPlanItem[] {
    const st = this.dsp();
    this.dispatchView();
    const now = this.clock().getTime();
    const board = this.board(st.settings.horizon_hours, {}, [], true);
    const gaps: PlanGap[] = [];
    for (const sh of this.shiftsById.values()) {
      if (sh.source !== "roster" || Date.parse(sh.starts_at) <= now) continue;
      const mine = st.requests.filter((r) => r.shift_id === sh.id);
      const holding = mine.filter((r) => HOLDING.includes(r.status)).length;
      if (sh.quantity > holding)
        gaps.push({ shift_id: sh.id, airport: sh.airport, kind: sh.kind, language: sh.language, start: sh.starts_at, end: sh.ends_at, short: sh.quantity - holding, exclude: mine.map((r) => r.worker_id) });
    }
    for (const row of board.load)
      for (const x of row.short)
        gaps.push({ airport: row.airport, kind: x.kind, language: x.language, start: row.start, end: ksaIso(new Date(Date.parse(row.start) + 3 * HOUR)), short: x.short });
    const busy: Record<string, [string, string][]> = {};
    const hours: Record<string, number> = {};
    for (const r of st.requests.filter((x) => HOLDING.includes(x.status))) {
      (busy[r.worker_id] ??= []).push([r.starts_at, r.ends_at]);
      hours[r.worker_id] = (hours[r.worker_id] ?? 0) + (Date.parse(r.ends_at) - Date.parse(r.starts_at)) / HOUR;
    }
    const names = new Map(st.workers.map((w) => [w.id, w.name]));
    return dispatchPlan(gaps, st.workers, busy, hours)
      .filter((i) => i.ask.length || i.missing)
      .map((i) => ({ ...i, shift_id: i.shift_id ?? null, people: i.ask.map((id) => ({ id, name: names.get(id)! })) }));
  }

  private carryOut(items: DispatchPlanItem[], by: string): number {
    const st = this.dsp();
    const now = this.clock().getTime();
    let asked = 0;
    for (const i of items) {
      if (!i.ask.length) continue;
      let shiftId = i.shift_id;
      if (!shiftId) {
        shiftId = `s-roster-${this.shiftsById.size + 1}`;
        this.shiftsById.set(shiftId, {
          id: shiftId,
          airport: i.airport,
          kind: i.kind,
          language: i.language,
          quantity: i.short,
          starts_at: i.start,
          ends_at: i.end,
          note: "From the roster",
          created_by: by,
          created_at: this.now(),
          source: "roster",
        });
      }
      const answerBy = Math.max(Math.min(now + st.settings.answer_minutes * 60_000, Date.parse(i.start) - HOUR), now + 5 * 60_000);
      for (const wid of i.ask) {
        const w = st.workers.find((x) => x.id === wid)!;
        if (st.requests.some((r) => r.shift_id === shiftId && r.worker_id === wid)) continue;
        const link = `#wk_sample.${workPayload({ o: sample.operator.name, oa: sample.operator.name_ar, n: w.name.split(" ")[0], na: (w.name_ar ?? "").split(" ")[0], k: i.kind, l: i.language, a: i.airport, s: i.start, e: i.end })}`;
        st.requests.push({
          id: `r-${++st.n}`,
          status: "asked",
          message: requestMessage(sample.operator.name, i.kind, i.language, i.airport, i.start, i.end, `(link)`),
          asked_by: by,
          asked_at: this.now(),
          answer_by: ksaIso(new Date(answerBy)),
          sent_at: null,
          answered_at: null,
          arrived_at: null,
          worker_id: wid,
          name: w.name,
          name_ar: w.name_ar,
          phone: w.phone,
          shift_id: shiftId,
          airport: i.airport,
          kind: i.kind,
          language: i.language,
          starts_at: i.start,
          ends_at: i.end,
          link,
        });
        asked++;
      }
    }
    return asked;
  }

  async workers(): Promise<Worker[]> {
    this.dispatchView();
    return this.dsp().workers.map((w) => ({ ...w })).sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
  }

  async addWorker(w: NewWorker): Promise<Worker> {
    const st = this.dsp();
    if (st.workers.some((x) => x.phone.replace(/\s/g, "") === w.phone.replace(/\s/g, "")))
      throw new DataSourceError("already exists: someone on the roster has this phone", { status: 409 });
    const made: Worker = { ...w, id: `w-new-${st.workers.length}`, holding: 0 };
    st.workers.push(made);
    return { ...made };
  }

  async updateWorker(id: string, change: WorkerChange): Promise<Worker> {
    const w = this.dsp().workers.find((x) => x.id === id);
    if (!w) throw new DataSourceError("no such person", { status: 404 });
    Object.assign(w, change);
    return { ...w };
  }

  async dispatch(): Promise<DispatchView> {
    return this.dispatchView();
  }

  async setDispatchSettings(x: Pick<DispatchSettings, "mode" | "horizon_hours" | "answer_minutes">): Promise<DispatchView> {
    const st = this.dsp();
    st.settings = { ...x, updated_by: ACTOR, updated_at: this.now() };
    if (x.mode === "off") st.plan = null;
    return this.dispatchView();
  }

  async runDispatch(): Promise<DispatchView> {
    const st = this.dsp();
    const items = this.dispatchItems();
    if (st.settings.mode === "auto") {
      this.carryOut(items, ACTOR);
      st.plan = null;
    } else st.plan = items.length ? { id: `plan-${++st.n}`, items, made_by: ACTOR, made_at: this.now() } : null;
    return this.dispatchView();
  }

  async approvePlan(id: string): Promise<DispatchView & { asked: number }> {
    const st = this.dsp();
    if (!st.plan || st.plan.id !== id) throw new DataSourceError("this plan is no longer waiting; look again", { status: 409 });
    const asked = this.carryOut(st.plan.items, ACTOR);
    st.plan = null;
    return { ...this.dispatchView(), asked };
  }

  async discardPlan(id: string): Promise<DispatchView> {
    const st = this.dsp();
    if (!st.plan || st.plan.id !== id) throw new DataSourceError("this plan is no longer waiting; look again", { status: 409 });
    st.plan = null;
    return this.dispatchView();
  }

  async markSent(requestId: string): Promise<DispatchView> {
    const r = this.dsp().requests.find((x) => x.id === requestId);
    if (!r) throw new DataSourceError("no such request", { status: 404 });
    r.sent_at ??= this.now();
    return this.dispatchView();
  }

  async cancelRequest(requestId: string): Promise<DispatchView> {
    const r = this.dsp().requests.find((x) => x.id === requestId);
    if (!r || !["asked", "accepted"].includes(r.status)) throw new DataSourceError("this request is already answered or over", { status: 409 });
    r.status = "cancelled";
    r.answered_at = this.now();
    return this.dispatchView();
  }

  /** The plan explained by Claude through the viewer, with the server's own instructions; roles and counts only. */
  async aiDispatch(language: "en" | "ar"): Promise<DispatchNote> {
    const v = this.dispatchView();
    if (!v.plan) return { summary: null, items: [], model: null };
    const situation = {
      gaps: v.plan.items.map((i, n) => ({
        gap: n + 1,
        airport: i.airport,
        what: i.kind,
        language: i.language,
        from: i.start,
        short: i.short,
        will_ask: i.ask.length,
        nobody_on_the_roster: i.missing,
        replacing_someone_who_said_no: !!i.shift_id,
      })),
      requests_out: v.requests.map((r) => ({ airport: r.airport, what: r.kind, language: r.language, status: r.status })),
    };
    const out = await askViewer<{ summary: string; items: { gap: number; note: string }[] }>(
      "DISPATCH",
      language,
      situation,
      "Explain this plan to the supervisor who will approve it.",
    );
    return { summary: out.summary ?? null, items: (out.items ?? []).filter((x) => x.gap >= 1 && x.gap <= situation.gaps.length), model: "Claude (in the viewer)" };
  }

  /* ---- Mutawifs: their links and badges open the sample Mutawif page, which reads sample/demo.json ---- */

  private mutawifState: Map<string, Omit<Mutawif, "groups">> | null = null;

  private mtw() {
    if (this.mutawifState) return this.mutawifState;
    this.mutawifState = new Map(
      sample.mutawifs.map((m, i) => [
        `mu-${i}`,
        {
          id: `mu-${i}`,
          name: m.name,
          name_ar: m.name_ar,
          phone: m.phone,
          languages: m.languages,
          photo: null,
          active: true,
          note: null,
          link_issued_at: null,
          link_last_used_at: null,
          card_issued_at: null,
        },
      ]),
    );
    return this.mutawifState;
  }

  private mutawifView(id: string): Mutawif {
    const m = this.mtw().get(id);
    if (!m) throw new DataSourceError("no such Mutawif", { status: 404 });
    const groups = [...this.groupsById.values()]
      .filter((g) => g.mutawif_id === id)
      .sort((a, b) => (a.arrival_date ?? "9").localeCompare(b.arrival_date ?? "9") || a.code.localeCompare(b.code))
      .map((g) => ({ id: g.id, code: g.code, name: g.name }));
    return { ...m, groups };
  }

  private checkMutawif(m: Partial<NewMutawif>, id?: string) {
    if (m.phone !== undefined && !/^\+?[0-9 ]{8,20}$/.test(m.phone))
      throw new DataSourceError("a value is not in the form expected: phone", { status: 422 });
    if (m.phone && [...this.mtw().values()].some((x) => x.id !== id && x.phone.replace(/\s/g, "") === m.phone!.replace(/\s/g, "")))
      throw new DataSourceError("already exists: someone with this phone number", { status: 409 });
  }

  async mutawifs(): Promise<Mutawif[]> {
    return [...this.mtw().keys()]
      .map((id) => this.mutawifView(id))
      .sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
  }

  async addMutawif(m: NewMutawif): Promise<Mutawif> {
    this.checkMutawif(m);
    const id = `mu-new-${this.mtw().size}`;
    this.mtw().set(id, { ...m, id, link_issued_at: null, link_last_used_at: null, card_issued_at: null });
    return this.mutawifView(id);
  }

  async updateMutawif(id: string, change: MutawifChange): Promise<Mutawif> {
    const m = this.mtw().get(id);
    if (!m) throw new DataSourceError("no such Mutawif", { status: 404 });
    this.checkMutawif(change, id);
    const off = change.active === false ? { link_issued_at: null, card_issued_at: null } : {};
    this.mtw().set(id, { ...m, ...change, ...off });
    return this.mutawifView(id);
  }

  private liveMutawif(id: string) {
    const m = this.mutawifView(id);
    if (!m.active) throw new DataSourceError("this Mutawif is switched off; switch them on first", { status: 409 });
    return m;
  }

  async mutawifLink(id: string) {
    const m = this.liveMutawif(id);
    this.mtw().set(id, { ...this.mtw().get(id)!, link_issued_at: this.now(), link_last_used_at: null });
    const token = `mw_sample.${workPayload({ n: m.name, na: m.name_ar, g: m.groups.map((g) => g.code).join(","), o: sample.operator.name, oa: sample.operator.name_ar })}`;
    return { token, mutawif: this.mutawifView(id) };
  }

  async stopMutawifLink(id: string) {
    this.mutawifView(id);
    this.mtw().set(id, { ...this.mtw().get(id)!, link_issued_at: null });
    return this.mutawifView(id);
  }

  async mutawifCard(id: string) {
    const m = this.liveMutawif(id);
    this.mtw().set(id, { ...this.mtw().get(id)!, card_issued_at: this.now() });
    /* the sample's badge carries who it is; a photo is too big for a QR code, so the sample page shows initials */
    const code = `mv_sample.${workPayload({ n: m.name, na: m.name_ar, g: m.groups.map((g) => g.code).join(","), l: m.languages.join(","), o: sample.operator.name, oa: sample.operator.name_ar })}`;
    return { code, mutawif: this.mutawifView(id) };
  }

  async stopMutawifCard(id: string) {
    this.mutawifView(id);
    this.mtw().set(id, { ...this.mtw().get(id)!, card_issued_at: null });
    return this.mutawifView(id);
  }

  async groupHeadcounts(groupId: string): Promise<Headcount[]> {
    const g = this.groupsById.get(groupId);
    if (!g) throw new DataSourceError("no such group", { status: 404 });
    const m = g.mutawif_id ? this.mtw().get(g.mutawif_id) : undefined;
    return sample.headcounts
      .filter((h) => h.group_code === g.code)
      .map((h, i) => {
        const on = [...this.people.values()].filter((p) => p.group_id === groupId && p.status !== "departed");
        const absent = new Set(h.absent.map((k) => this.byPlace.get(`${g.code}|${k}`)));
        const missing = on.filter((p) => absent.has(p.id)).map((p) => ({ id: p.id, full_name: p.full_name, full_name_ar: p.full_name_ar }));
        const ended = new Date(this.clock().getTime() - h.minutes_ago * 60_000);
        return {
          id: `hc-${i}`,
          group_id: groupId,
          place: h.place as Place,
          note: h.note,
          expected: on.length,
          here: on.length - missing.length,
          started_by: `Mutawif ${m?.name ?? ""}, on Duyuf`,
          started_at: ksaIso(new Date(ended.getTime() - 6 * 60_000)),
          finished_at: ksaIso(ended),
          reported: 0,
          mutawif: m?.name ?? null,
          missing,
        };
      });
  }

  async staff(): Promise<StaffMember[]> {
    return [...this.staffById.values()].sort(
      (a, b) => Number(a.disabled) - Number(b.disabled) || a.role.localeCompare(b.role) || a.display_name.localeCompare(b.display_name),
    );
  }

  async addStaff(n: NewStaff): Promise<StaffMember> {
    const email = n.email.trim().toLowerCase();
    if ([...this.staffById.values()].some((x) => x.email === email))
      throw new DataSourceError("already exists: that email signs in already", { status: 409 });
    if (n.password.length < 10) throw new DataSourceError("a password needs at least 10 characters", { status: 422 });
    const s: StaffMember = {
      id: `s-new-${Date.now()}`,
      display_name: n.display_name.trim(),
      email,
      role: n.role,
      disabled: false,
      must_change_password: true,
      last_signed_in_at: null,
      created_at: this.now(),
    };
    this.staffById.set(s.id, s);
    return s;
  }

  async updateStaff(id: string, c: StaffChange): Promise<StaffMember> {
    const s = this.staffById.get(id);
    if (!s) throw new DataSourceError("no such person", { status: 404 });
    const next: StaffMember = {
      ...s,
      ...(c.display_name ? { display_name: c.display_name } : {}),
      ...(c.role ? { role: c.role } : {}),
      ...(c.disabled != null ? { disabled: c.disabled } : {}),
      ...(c.password ? { must_change_password: true } : {}),
    };
    const admins = [...this.staffById.values()].filter((x) => x.id !== id && x.role === "administrator" && !x.disabled);
    if (s.role === "administrator" && (next.role !== "administrator" || next.disabled) && admins.length === 0)
      throw new DataSourceError("the operator needs at least one administrator who can sign in", { status: 409 });
    this.staffById.set(id, next);
    return next;
  }
}

/** The request as the person reads it, in English and Arabic, as the platform writes it (dispatch/run.py). */
const ROLE_EN: Record<Role, string> = { interpreter: "interpreter", wheelchair: "wheelchair helper", bus: "bus driver" };
const ROLE_AR: Record<Role, string> = { interpreter: "مترجم", wheelchair: "مساعد كراسي متحركة", bus: "سائق حافلة" };
const AIRPORT_EN: Record<string, string> = { JED: "Jeddah airport", MED: "Madinah airport" };
const AIRPORT_AR: Record<string, string> = { JED: "مطار جدة", MED: "مطار المدينة المنورة" };
const LANG_EN: Record<string, string> = { ur: "Urdu", id: "Indonesian", tr: "Turkish", ha: "Hausa", en: "English", ms: "Malay", bn: "Bengali", ar: "Arabic" };

function requestMessage(operator: string, kind: Role, language: string | null, airport: string, start: string, end: string, link: string): string {
  const f = (iso: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { ...o, timeZone: "Asia/Riyadh" }).format(new Date(iso));
  const day = f(start, { weekday: "short", day: "2-digit", month: "short" });
  const from = f(start, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const to = f(end, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const what = ROLE_EN[kind] + (language ? ` (${LANG_EN[language] ?? language})` : "");
  return (
    `${operator}: can you work as ${what} at ${AIRPORT_EN[airport] ?? airport}, ${day} ${from}–${to} (Saudi time)? Please answer here: ${link}\n` +
    `${operator}: هل يمكنك العمل ${ROLE_AR[kind]} في ${AIRPORT_AR[airport] ?? airport}، ${f(start, { day: "2-digit", month: "2-digit" })} من ${from} إلى ${to}؟ أجب هنا: ${link}`
  );
}

/** The sample's personal link carries its own request, so the person's page opens with no platform. */
function workPayload(x: Record<string, string | null>): string {
  const bytes = new TextEncoder().encode(JSON.stringify(x));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
