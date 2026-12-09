import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSession } from "../app/SessionContext";
import type { Status } from "../domain/journey";
import type {
  Assignment,
  FlightChange,
  GroupChange,
  IncidentFilter,
  NewFlight,
  NewGroup,
  NewIncident,
  NewPilgrim,
  NewShift,
  NewStaff,
  PilgrimChange,
  StaffChange,
  PilgrimFilter,
  WhatIf,
  NewReturnLeg,
  NewVenue,
  VenueChange,
  DispatchView,
  NewWorker,
  WorkerChange,
  Mutawif,
  MutawifChange,
  NewMutawif,
} from "../domain/types";
import type { StaffAction } from "../domain/bookings";
import type { RafeeqLang } from "../rafeeq/help";

export function useOverview() {
  const { source } = useSession();
  return useQuery({ queryKey: ["overview"], queryFn: () => source.overview() });
}

export function useGroups() {
  const { source } = useSession();
  return useQuery({ queryKey: ["groups"], queryFn: () => source.groups() });
}

export function useGroup(id: string | undefined) {
  const { source } = useSession();
  return useQuery({ queryKey: ["group", id], queryFn: () => source.group(id!), enabled: !!id });
}

export function usePilgrims(filter: PilgrimFilter) {
  const { source } = useSession();
  return useQuery({ queryKey: ["pilgrims", filter], queryFn: () => source.pilgrims(filter) });
}

export function usePilgrim(id: string | undefined) {
  const { source } = useSession();
  return useQuery({ queryKey: ["pilgrim", id], queryFn: () => source.pilgrim(id!), enabled: !!id });
}

/** Every screen that counts pilgrims, by stage or by flight. */
const COUNTED = [
  "pilgrims",
  "pilgrim",
  "groups",
  "group",
  "overview",
  "arrivals",
  "flight",
  "what-if",
  "shifts",
  "incidents",
  "incident",
];

function useRefreshAll() {
  const qc = useQueryClient();
  return () => COUNTED.forEach((k) => void qc.invalidateQueries({ queryKey: [k] }));
}

/** One step along the journey. Every count on every screen depends on it, so all of them refresh. */
export function useMovePilgrim() {
  const { source } = useSession();
  const qc = useQueryClient();
  const refresh = useRefreshAll();
  return useMutation({
    mutationFn: (v: { id: string; to: Status; note?: string }) => source.movePilgrim(v.id, v.to, v.note),
    onSuccess: (p) => {
      qc.setQueryData(["pilgrim", p.id], p);
      refresh();
    },
  });
}

export function useArrivals(hours: number) {
  const { source } = useSession();
  /* "due" depends on the clock: look again every minute */
  return useQuery({ queryKey: ["arrivals", hours], queryFn: () => source.arrivals(hours), refetchInterval: 60_000 });
}

export function useFlight(id: string | undefined) {
  const { source } = useSession();
  return useQuery({ queryKey: ["flight", id], queryFn: () => source.flight(id!), enabled: !!id });
}

export function useCreateFlight() {
  const { source } = useSession();
  const refresh = useRefreshAll();
  return useMutation({ mutationFn: (f: NewFlight) => source.createFlight(f), onSuccess: refresh });
}

export function useUpdateFlight(id: string) {
  const { source } = useSession();
  const refresh = useRefreshAll();
  return useMutation({ mutationFn: (c: FlightChange) => source.updateFlight(id, c), onSuccess: refresh });
}

export function useAssignToFlight(id: string) {
  const { source } = useSession();
  const refresh = useRefreshAll();
  return useMutation({ mutationFn: (a: Assignment) => source.assignToFlight(id, a), onSuccess: refresh });
}

export function useLandFlight(id: string) {
  const { source } = useSession();
  const refresh = useRefreshAll();
  return useMutation({ mutationFn: (note?: string) => source.landFlight(id, note), onSuccess: refresh });
}

/** The board under a what-if: null asks for nothing. Read-only, so it is a query, not a change. */
export function useWhatIf(w: WhatIf | null) {
  const { source } = useSession();
  return useQuery({ queryKey: ["what-if", w], queryFn: () => source.whatIf(w!), enabled: !!w });
}

export function useShifts() {
  const { source } = useSession();
  return useQuery({ queryKey: ["shifts"], queryFn: () => source.shifts() });
}

export function useAddShift() {
  const { source } = useSession();
  const refresh = useRefreshAll();
  return useMutation({ mutationFn: (s: NewShift) => source.addShift(s), onSuccess: refresh });
}

export function useRemoveShift() {
  const { source } = useSession();
  const refresh = useRefreshAll();
  return useMutation({ mutationFn: (id: string) => source.removeShift(id), onSuccess: refresh });
}

export function useCreateGroup() {
  const { source } = useSession();
  const refresh = useRefreshAll();
  return useMutation({ mutationFn: (g: NewGroup) => source.createGroup(g), onSuccess: refresh });
}

export function useUpdateGroup(id: string) {
  const { source } = useSession();
  const refresh = useRefreshAll();
  return useMutation({ mutationFn: (c: GroupChange) => source.updateGroup(id, c), onSuccess: refresh });
}

export function useCreatePilgrim() {
  const { source } = useSession();
  const refresh = useRefreshAll();
  return useMutation({ mutationFn: (p: NewPilgrim) => source.createPilgrim(p), onSuccess: refresh });
}

export function useUpdatePilgrim(id: string) {
  const { source } = useSession();
  const qc = useQueryClient();
  const refresh = useRefreshAll();
  return useMutation({
    mutationFn: (c: PilgrimChange) => source.updatePilgrim(id, c),
    onSuccess: (p) => {
      qc.setQueryData(["pilgrim", p.id], p);
      refresh();
    },
  });
}

/** Check (dryRun) or save a spreadsheet of pilgrims into a group. Only a save changes the screens. */
export function useImportPilgrims(groupId: string) {
  const { source } = useSession();
  const refresh = useRefreshAll();
  return useMutation({
    mutationFn: (v: { rows: Record<string, string>[]; dryRun: boolean }) =>
      source.importPilgrims(groupId, v.rows, v.dryRun),
    onSuccess: (r) => {
      if (r.saved) refresh();
    },
  });
}

/** The incident queue: looked at again every 20 seconds, it is live work. */
export function useIncidents(f: IncidentFilter) {
  const { source } = useSession();
  return useQuery({ queryKey: ["incidents", f], queryFn: () => source.incidents(f), refetchInterval: 20_000 });
}

export function useIncident(id: string | undefined) {
  const { source } = useSession();
  return useQuery({ queryKey: ["incident", id], queryFn: () => source.incident(id!), enabled: !!id, refetchInterval: 20_000 });
}

export function useRaiseIncident() {
  const { source } = useSession();
  const refresh = useRefreshAll();
  return useMutation({ mutationFn: (i: NewIncident) => source.raiseIncident(i), onSuccess: refresh });
}

/** assign, resolve, reopen or note: one step on one incident. */
export function useIncidentStep(id: string) {
  const { source } = useSession();
  const qc = useQueryClient();
  const refresh = useRefreshAll();
  return useMutation({
    mutationFn: (v: { action: "assign" | "resolve" | "reopen" | "note"; text: string; team?: string }) => {
      switch (v.action) {
        case "assign":
          return source.assignIncident(id, v.team ?? "", v.text || undefined);
        case "resolve":
          return source.resolveIncident(id, v.text);
        case "reopen":
          return source.reopenIncident(id, v.text);
        default:
          return source.noteIncident(id, v.text);
      }
    },
    onSuccess: (i) => {
      qc.setQueryData(["incident", i.id], i);
      refresh();
    },
  });
}

export function useAnalystStatus() {
  const { source } = useSession();
  return useQuery({ queryKey: ["analyst-status"], queryFn: () => source.analystStatus(), staleTime: 300_000 });
}

export function useAnalystRecent() {
  const { source } = useSession();
  return useQuery({ queryKey: ["analyst-recent"], queryFn: () => source.analystRecent() });
}

/** One question. Not retried: each attempt costs a call to the model. */
export function useAsk() {
  const { source } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { question: string; history: { question: string; answer: string }[] }) =>
      source.ask(v.question, v.history),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["analyst-recent"] }),
  });
}

export function useStaff() {
  const { source } = useSession();
  return useQuery({ queryKey: ["staff"], queryFn: () => source.staff() });
}

export function useAddStaff() {
  const { source } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (s: NewStaff) => source.addStaff(s),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["staff"] }),
  });
}

export function useUpdateStaff() {
  const { source } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; change: StaffChange }) => source.updateStaff(v.id, v.change),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["staff"] }),
  });
}

/* ---- Rafeeq cards ---- */

export function useRafeeqCard(pilgrimId: string) {
  const { source } = useSession();
  return useQuery({ queryKey: ["rafeeq-card", pilgrimId], queryFn: () => source.rafeeqCard(pilgrimId) });
}

/** make (a new card, which stops the old) or stop: one pilgrim's card. */
export function useRafeeqCardStep(pilgrimId: string) {
  const { source } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { action: "make"; language: RafeeqLang } | { action: "stop" }) =>
      v.action === "make" ? source.issueRafeeqCard(pilgrimId, v.language) : source.stopRafeeqCard(pilgrimId).then(() => null),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["rafeeq-card", pilgrimId] }),
  });
}

export function useGroupRafeeqCards(groupId: string) {
  const { source } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (replace: boolean) => source.issueGroupRafeeqCards(groupId, replace),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["rafeeq-card"] }),
  });
}

/* ---- health: medics and administrators ---- */

export function useHealth() {
  const { source } = useSession();
  return useQuery({ queryKey: ["health"], queryFn: () => source.health(), refetchInterval: 15_000 });
}

export function usePilgrimHealth(pilgrimId: string | null) {
  const { source } = useSession();
  return useQuery({
    queryKey: ["health", pilgrimId],
    queryFn: () => source.pilgrimHealth(pilgrimId!),
    enabled: !!pilgrimId,
    refetchInterval: 15_000,
  });
}

/* ---- the AI helpers ---- */

export function useAiStatus() {
  const { source } = useSession();
  return useQuery({ queryKey: ["ai-status"], queryFn: () => source.aiStatus(), staleTime: 5 * 60_000 });
}

export function useAiBrief(language: "en" | "ar", enabled: boolean) {
  const { source } = useSession();
  return useQuery({
    queryKey: ["ai-brief", language],
    queryFn: () => source.aiBrief(language, false),
    enabled,
    staleTime: 10 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

export function useRefreshAiBrief(language: "en" | "ar") {
  const { source } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => source.aiBrief(language, true),
    onSuccess: (b) => qc.setQueryData(["ai-brief", language], b),
  });
}

export function useAiCopilot() {
  const { source } = useSession();
  return useMutation({ mutationFn: (v: { id: string; language: "en" | "ar" }) => source.aiCopilot(v.id, v.language) });
}

export function useAiAdvice() {
  const { source } = useSession();
  return useMutation({ mutationFn: (v: { language: "en" | "ar"; hours: number }) => source.aiAdvice(v.language, v.hours) });
}

/* ---- flights home, places and bookings ---- */

export function useReturnLegs(groupId: string) {
  const { source } = useSession();
  return useQuery({ queryKey: ["return-legs", groupId], queryFn: () => source.returnLegs(groupId) });
}

export function useSetReturnLegs(groupId: string) {
  const { source } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (legs: NewReturnLeg[]) => source.setReturnLegs(groupId, legs),
    onSuccess: (legs) => qc.setQueryData(["return-legs", groupId], legs),
  });
}

export function useVenues() {
  const { source } = useSession();
  return useQuery({ queryKey: ["venues"], queryFn: () => source.venues() });
}

export function useSaveVenue() {
  const { source } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (x: { id?: string; v: NewVenue | VenueChange }) => (x.id ? source.updateVenue(x.id, x.v as VenueChange) : source.addVenue(x.v as NewVenue)),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["venues"] }),
  });
}

export function useBookings() {
  const { source } = useSession();
  /* pilgrims are waiting: look again every half minute */
  return useQuery({ queryKey: ["bookings"], queryFn: () => source.bookings(), refetchInterval: 30_000 });
}

export function useBooking(id: string | null) {
  const { source } = useSession();
  return useQuery({ queryKey: ["booking", id], queryFn: () => source.booking(id!), enabled: !!id });
}

export function useDecideBooking(id: string) {
  const { source } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (x: { action: StaffAction; amount?: number | null; note?: string | null }) => source.decideBooking(id, x.action, x.amount, x.note),
    onSuccess: (b) => {
      qc.setQueryData(["booking", id], b);
      void qc.invalidateQueries({ queryKey: ["bookings"] });
    },
  });
}

/* ---- the roster and the dispatcher ---- */

export function useMutawifs(enabled = true) {
  const { source } = useSession();
  return useQuery({ queryKey: ["mutawifs"], queryFn: () => source.mutawifs(), enabled });
}

export function useSaveMutawif() {
  const { source } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (x: { id?: string; m: NewMutawif | MutawifChange }) =>
      x.id ? source.updateMutawif(x.id, x.m as MutawifChange) : source.addMutawif(x.m as NewMutawif),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["mutawifs"] });
      void qc.invalidateQueries({ queryKey: ["groups"] });
      void qc.invalidateQueries({ queryKey: ["group"] });
    },
  });
}

/** Make or stop a Mutawif's link or badge. A made one comes back this once. */
export function useMutawifStep() {
  const { source } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (x: { id: string; what: "link" | "card"; stop?: boolean }): Promise<{ secret: string | null; mutawif: Mutawif }> => {
      if (x.what === "link") {
        if (x.stop) return { secret: null, mutawif: await source.stopMutawifLink(x.id) };
        const r = await source.mutawifLink(x.id);
        return { secret: r.token, mutawif: r.mutawif };
      }
      if (x.stop) return { secret: null, mutawif: await source.stopMutawifCard(x.id) };
      const r = await source.mutawifCard(x.id);
      return { secret: r.code, mutawif: r.mutawif };
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["mutawifs"] }),
  });
}

export function useGroupHeadcounts(groupId: string) {
  const { source } = useSession();
  return useQuery({ queryKey: ["headcounts", groupId], queryFn: () => source.groupHeadcounts(groupId), refetchInterval: 30_000 });
}

export function useWorkers() {
  const { source } = useSession();
  return useQuery({ queryKey: ["workers"], queryFn: () => source.workers() });
}

export function useSaveWorker() {
  const { source } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (x: { id?: string; w: NewWorker | WorkerChange }) => (x.id ? source.updateWorker(x.id, x.w as WorkerChange) : source.addWorker(x.w as NewWorker)),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["workers"] }),
  });
}

export function useDispatch() {
  const { source } = useSession();
  /* answers come in by themselves: look often (the sample answers within seconds) */
  return useQuery({ queryKey: ["dispatch"], queryFn: () => source.dispatch(), refetchInterval: source.kind === "mock" ? 3_000 : 15_000 });
}

/** One step of the dispatcher; the board, shifts and roster follow. */
export function useDispatchStep() {
  const { source } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (step: () => Promise<DispatchView>) => step(),
    onSuccess: (v) => {
      qc.setQueryData(["dispatch"], v);
      for (const k of ["arrivals", "shifts", "workers", "what-if"]) void qc.invalidateQueries({ queryKey: [k] });
    },
    meta: { source },
  });
}

export function useAiDispatch() {
  const { source } = useSession();
  return useMutation({ mutationFn: (language: "en" | "ar") => source.aiDispatch(language) });
}
