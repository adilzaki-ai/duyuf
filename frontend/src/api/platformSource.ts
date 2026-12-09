import type { Status } from "../domain/journey";
import type {
  AiAdvice,
  AiBrief,
  AiCopilot,
  AiStatus,
  AnalystAnswer,
  AnalystStatus,
  Arrivals,
  Assignment,
  FlightChange,
  FlightDetail,
  Group,
  GroupChange,
  GroupCards,
  HealthBoard,
  ImportResult,
  IncidentDetail,
  IncidentFilter,
  IncidentList,
  IssuedCard,
  Me,
  NewIncident,
  NewFlight,
  NewGroup,
  NewPilgrim,
  NewShift,
  NewStaff,
  PilgrimChange,
  StaffChange,
  StaffMember,
  Shift,
  WhatIf,
  Overview,
  Pilgrim,
  PilgrimDetail,
  PilgrimFilter,
  PilgrimHealth,
  RafeeqCardInfo,
  NewReturnLeg,
  NewVenue,
  ReturnLeg,
  StaffBooking,
  Venue,
  VenueChange,
} from "../domain/types";
import type { StaffAction } from "../domain/bookings";
import type { DispatchNote, DispatchSettings, DispatchView, NewWorker, Worker, WorkerChange } from "../domain/types";
import type { Headcount, Mutawif, MutawifChange, NewMutawif } from "../domain/types";
import type { RafeeqLang } from "../rafeeq/help";
import type { DataSource } from "./dataSource";
import { HttpClient, type HttpOptions } from "./http";

/** The backend, at backend/api/duyuf. */
export class PlatformSource implements DataSource {
  readonly kind = "platform" as const;
  private readonly http: HttpClient;

  constructor(opts: HttpOptions) {
    this.http = new HttpClient(opts);
  }

  me() {
    return this.http.get<Me>("/v1/me");
  }

  overview() {
    return this.http.get<Overview>("/v1/overview");
  }

  async groups() {
    return (await this.http.get<{ items: Group[] }>("/v1/groups")).items;
  }

  group(id: string) {
    return this.http.get<Group>(`/v1/groups/${encodeURIComponent(id)}`);
  }

  pilgrims(f: PilgrimFilter) {
    return this.http.get<{ items: Pilgrim[]; total: number }>("/v1/pilgrims", { ...f });
  }

  pilgrim(id: string) {
    return this.http.get<PilgrimDetail>(`/v1/pilgrims/${encodeURIComponent(id)}`);
  }

  movePilgrim(id: string, to: Status, note?: string) {
    return this.http.post<PilgrimDetail>(`/v1/pilgrims/${encodeURIComponent(id)}/status`, { to, note });
  }

  arrivals(hours: number) {
    return this.http.get<Arrivals>("/v1/arrivals", { hours });
  }

  flight(id: string) {
    return this.http.get<FlightDetail>(`/v1/flights/${encodeURIComponent(id)}`);
  }

  createFlight(f: NewFlight) {
    return this.http.post<FlightDetail>("/v1/flights", f);
  }

  updateFlight(id: string, change: FlightChange) {
    return this.http.patch<FlightDetail>(`/v1/flights/${encodeURIComponent(id)}`, change);
  }

  assignToFlight(id: string, who: Assignment) {
    return this.http.post<FlightDetail & { added: number }>(`/v1/flights/${encodeURIComponent(id)}/pilgrims`, who);
  }

  landFlight(id: string, note?: string) {
    return this.http.post<FlightDetail & { arrived: number; no_visa: number }>(
      `/v1/flights/${encodeURIComponent(id)}/landed`,
      { note },
    );
  }

  whatIf(w: WhatIf) {
    return this.http.post<Arrivals>("/v1/arrivals/what-if", w);
  }

  async shifts() {
    return (await this.http.get<{ items: Shift[] }>("/v1/resources")).items;
  }

  addShift(s: NewShift) {
    return this.http.post<Shift>("/v1/resources", s);
  }

  removeShift(id: string) {
    return this.http.delete(`/v1/resources/${encodeURIComponent(id)}`);
  }

  createGroup(g: NewGroup) {
    return this.http.post<Group>("/v1/groups", g);
  }

  updateGroup(id: string, change: GroupChange) {
    return this.http.patch<Group>(`/v1/groups/${encodeURIComponent(id)}`, change);
  }

  createPilgrim(p: NewPilgrim) {
    return this.http.post<PilgrimDetail>("/v1/pilgrims", p);
  }

  updatePilgrim(id: string, change: PilgrimChange) {
    return this.http.patch<PilgrimDetail>(`/v1/pilgrims/${encodeURIComponent(id)}`, change);
  }

  importPilgrims(groupId: string, rows: Record<string, string>[], dryRun: boolean) {
    return this.http.post<ImportResult>(`/v1/groups/${encodeURIComponent(groupId)}/pilgrims/import`, {
      rows,
      dry_run: dryRun,
    });
  }

  incidents(f: IncidentFilter) {
    return this.http.get<IncidentList>("/v1/incidents", { ...f });
  }

  incident(id: string) {
    return this.http.get<IncidentDetail>(`/v1/incidents/${encodeURIComponent(id)}`);
  }

  raiseIncident(i: NewIncident) {
    return this.http.post<IncidentDetail>("/v1/incidents", i);
  }

  assignIncident(id: string, team: string, note?: string) {
    return this.http.post<IncidentDetail>(`/v1/incidents/${encodeURIComponent(id)}/assign`, { team, note });
  }

  resolveIncident(id: string, resolution: string) {
    return this.http.post<IncidentDetail>(`/v1/incidents/${encodeURIComponent(id)}/resolve`, { resolution });
  }

  reopenIncident(id: string, note: string) {
    return this.http.post<IncidentDetail>(`/v1/incidents/${encodeURIComponent(id)}/reopen`, { note });
  }

  noteIncident(id: string, note: string) {
    return this.http.post<IncidentDetail>(`/v1/incidents/${encodeURIComponent(id)}/notes`, { note });
  }

  analystStatus() {
    return this.http.get<AnalystStatus>("/v1/analyst/status");
  }

  /* a question runs several rounds with the model: allow three minutes, not the usual fifteen seconds */
  ask(question: string, history: { question: string; answer: string }[]) {
    return this.http.post<AnalystAnswer>("/v1/analyst/ask", { question, history }, 180_000);
  }

  async analystRecent() {
    return (await this.http.get<{ items: AnalystAnswer[] }>("/v1/analyst/recent")).items;
  }

  signIn(email: string, password: string) {
    return this.http.post<Me>("/v1/auth/sign-in", { email, password });
  }

  signOut() {
    return this.http.post<void>("/v1/auth/sign-out");
  }

  changePassword(current: string, next: string) {
    return this.http.post<Me>("/v1/auth/password", { current, new: next });
  }

  async rafeeqCard(pilgrimId: string) {
    return (await this.http.get<{ card: RafeeqCardInfo | null }>(`/v1/pilgrims/${encodeURIComponent(pilgrimId)}/rafeeq`)).card;
  }

  issueRafeeqCard(pilgrimId: string, language?: RafeeqLang) {
    return this.http.post<IssuedCard>(`/v1/pilgrims/${encodeURIComponent(pilgrimId)}/rafeeq`, language ? { language } : {});
  }

  stopRafeeqCard(pilgrimId: string) {
    return this.http.delete(`/v1/pilgrims/${encodeURIComponent(pilgrimId)}/rafeeq`);
  }

  issueGroupRafeeqCards(groupId: string, replace: boolean) {
    return this.http.post<GroupCards>(`/v1/groups/${encodeURIComponent(groupId)}/rafeeq`, { replace });
  }

  health() {
    return this.http.get<HealthBoard>("/v1/health");
  }

  pilgrimHealth(pilgrimId: string) {
    return this.http.get<PilgrimHealth>(`/v1/health/pilgrims/${encodeURIComponent(pilgrimId)}`);
  }

  aiStatus() {
    return this.http.get<AiStatus>("/v1/ai/status");
  }

  aiBrief(language: "en" | "ar", refresh: boolean) {
    return this.http.post<AiBrief>("/v1/ai/brief", { language, refresh }, 90_000);
  }

  aiCopilot(incidentId: string, language: "en" | "ar") {
    return this.http.post<AiCopilot>(`/v1/ai/incidents/${encodeURIComponent(incidentId)}/copilot`, { language }, 90_000);
  }

  aiAdvice(language: "en" | "ar", hours: number) {
    return this.http.post<AiAdvice>("/v1/ai/arrivals/advice", { language, hours }, 90_000);
  }

  async staff() {
    return (await this.http.get<{ items: StaffMember[] }>("/v1/staff")).items;
  }

  addStaff(s: NewStaff) {
    return this.http.post<StaffMember>("/v1/staff", s);
  }

  updateStaff(id: string, change: StaffChange) {
    return this.http.patch<StaffMember>(`/v1/staff/${encodeURIComponent(id)}`, change);
  }

  async returnLegs(groupId: string) {
    return (await this.http.get<{ legs: ReturnLeg[] }>(`/v1/groups/${encodeURIComponent(groupId)}/return-legs`)).legs;
  }

  async setReturnLegs(groupId: string, legs: NewReturnLeg[]) {
    return (await this.http.put<{ legs: ReturnLeg[] }>(`/v1/groups/${encodeURIComponent(groupId)}/return-legs`, { legs })).legs;
  }

  async venues() {
    return (await this.http.get<{ venues: Venue[] }>("/v1/venues")).venues;
  }

  addVenue(v: NewVenue) {
    return this.http.post<Venue>("/v1/venues", v);
  }

  updateVenue(id: string, change: VenueChange) {
    return this.http.patch<Venue>(`/v1/venues/${encodeURIComponent(id)}`, change);
  }

  bookings() {
    return this.http.get<{ bookings: StaffBooking[]; waiting: number }>("/v1/bookings");
  }

  booking(id: string) {
    return this.http.get<StaffBooking>(`/v1/bookings/${encodeURIComponent(id)}`);
  }

  decideBooking(id: string, action: StaffAction, amount?: number | null, note?: string | null) {
    return this.http.post<StaffBooking>(`/v1/bookings/${encodeURIComponent(id)}/decide`, { action, amount: amount ?? null, note: note || null });
  }

  async mutawifs() {
    return (await this.http.get<{ mutawifs: Mutawif[] }>("/v1/mutawifs")).mutawifs;
  }

  addMutawif(m: NewMutawif) {
    return this.http.post<Mutawif>("/v1/mutawifs", m);
  }

  updateMutawif(id: string, change: MutawifChange) {
    return this.http.patch<Mutawif>(`/v1/mutawifs/${encodeURIComponent(id)}`, change);
  }

  mutawifLink(id: string) {
    return this.http.post<{ token: string; mutawif: Mutawif }>(`/v1/mutawifs/${encodeURIComponent(id)}/link`);
  }

  stopMutawifLink(id: string) {
    return this.http.delete<Mutawif>(`/v1/mutawifs/${encodeURIComponent(id)}/link`);
  }

  mutawifCard(id: string) {
    return this.http.post<{ code: string; mutawif: Mutawif }>(`/v1/mutawifs/${encodeURIComponent(id)}/card`);
  }

  stopMutawifCard(id: string) {
    return this.http.delete<Mutawif>(`/v1/mutawifs/${encodeURIComponent(id)}/card`);
  }

  async groupHeadcounts(groupId: string) {
    return (await this.http.get<{ headcounts: Headcount[] }>(`/v1/groups/${encodeURIComponent(groupId)}/headcounts`)).headcounts;
  }

  async workers() {
    return (await this.http.get<{ workers: Worker[] }>("/v1/workers")).workers;
  }

  addWorker(w: NewWorker) {
    return this.http.post<Worker>("/v1/workers", w);
  }

  updateWorker(id: string, change: WorkerChange) {
    return this.http.patch<Worker>(`/v1/workers/${encodeURIComponent(id)}`, change);
  }

  dispatch() {
    return this.http.get<DispatchView>("/v1/dispatch");
  }

  setDispatchSettings(x: Pick<DispatchSettings, "mode" | "horizon_hours" | "answer_minutes">) {
    return this.http.put<DispatchView>("/v1/dispatch/settings", x);
  }

  runDispatch() {
    return this.http.post<DispatchView>("/v1/dispatch/run");
  }

  approvePlan(id: string) {
    return this.http.post<DispatchView & { asked: number }>(`/v1/dispatch/plans/${encodeURIComponent(id)}/approve`);
  }

  discardPlan(id: string) {
    return this.http.post<DispatchView>(`/v1/dispatch/plans/${encodeURIComponent(id)}/discard`);
  }

  markSent(requestId: string) {
    return this.http.post<DispatchView>(`/v1/dispatch/requests/${encodeURIComponent(requestId)}/sent`);
  }

  cancelRequest(requestId: string) {
    return this.http.post<DispatchView>(`/v1/dispatch/requests/${encodeURIComponent(requestId)}/cancel`);
  }

  aiDispatch(language: "en" | "ar") {
    return this.http.post<DispatchNote>("/v1/ai/dispatch", { language }, 90_000);
  }
}
