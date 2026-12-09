import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DataSourceError } from "../api/dataSource";
import { DuyufMark } from "../design/DuyufMark";
import { PLACES, tally } from "../domain/headcount";
import { placeLabel } from "./places";
import { incidentKindLabel } from "../domain/incidents";
import { needLabel } from "../domain/labels";
import type { Need } from "../domain/types";
import { fmtDate, fmtTime, languageName, LangProvider, t, useLang } from "../i18n";
import { Scanner, type ScanLine } from "./Scanner";
import { makeMutawifSource, readBadge, secret, type Badge, type MAlert, type MGroup, type MPilgrim, type MutawifPage, type MutawifSource } from "./source";
import m from "./mutawif.module.css";

/**
 * The Mutawif's page, opened from their personal link (/m#mw_…): calls for
 * help from their pilgrims as they come in, their groups with a call button
 * for each pilgrim, and headcounts from Rafeeq cards. The code on their badge
 * (/m#mv_…) opens the other half of this file: whose badge it is, and nothing
 * else.
 */

const REFRESH_MS = 20_000;

export function MutawifApp() {
  const [src] = useState(makeMutawifSource);
  const tok = secret();
  return <LangProvider>{tok?.startsWith("mv_") ? <BadgePage tok={tok} /> : <Home src={src} />}</LangProvider>;
}

function useDocument(title: string) {
  const { lang } = useLang();
  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
    document.title = title;
  }, [lang, title]);
}

function Top({ operator, operatorAr }: { operator?: string; operatorAr?: string | null }) {
  const { lang, setLang } = useLang();
  const ar = lang === "ar";
  return (
    <header className={m.top}>
      <span className={m.brand}>
        <DuyufMark size={34} />
        <b>{operator ? (ar && operatorAr) || operator : t("Duyuf")}</b>
      </span>
      <button type="button" className={m.lang} onClick={() => setLang(ar ? "en" : "ar")}>
        {ar ? "English" : "العربية"}
      </button>
    </header>
  );
}

/** A short chime and a buzz when a new call for help comes in. */
function chime() {
  navigator.vibrate?.([300, 120, 300]);
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    for (const [i, f] of [880, 660, 880].entries()) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0.18, ctx.currentTime + i * 0.22);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.22 + 0.2);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + i * 0.22);
      o.stop(ctx.currentTime + i * 0.22 + 0.21);
    }
  } catch {
    /* no sound: the buzz and the red card are enough */
  }
}

const digits = (phone: string) => phone.replace(/[^0-9]/g, "");

function Home({ src }: { src: MutawifSource | null }) {
  const { lang } = useLang();
  const ar = lang === "ar";
  useDocument(t("Duyuf: your groups"));
  const [page, setPage] = useState<MutawifPage | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [groupId, setGroupId] = useState<string | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const known = useRef<Set<string> | null>(null);

  const took = useCallback((p: MutawifPage) => {
    const open = p.alerts.filter((a) => a.status !== "resolved").map((a) => a.id);
    if (known.current) {
      const added = open.filter((id) => !known.current!.has(id));
      if (added.length) {
        setFresh((s) => new Set([...s, ...added]));
        chime();
      }
    }
    known.current = new Set(p.alerts.map((a) => a.id));
    setPage(p);
  }, []);

  useEffect(() => {
    if (!src) return;
    let on = true;
    const load = () =>
      src.me().then(
        (p) => on && took(p),
        (e: unknown) => {
          if (!on) return;
          setErr(e instanceof DataSourceError && e.status === 401 ? t("This link no longer works. Ask the office for a new one.") : t("Cannot connect. Try again in a moment."));
        },
      );
    void load();
    const timer = window.setInterval(() => void load(), REFRESH_MS);
    return () => {
      on = false;
      clearInterval(timer);
    };
  }, [src, took]);

  const act = async <T extends MutawifPage>(go: (s: MutawifSource) => Promise<T>, onFail?: (why: string) => void): Promise<T | null> => {
    if (!src) return null;
    setBusy(true);
    setErr(null);
    try {
      const p = await go(src);
      took(p);
      return p;
    } catch (e) {
      const why = e instanceof DataSourceError ? e.message : String(e);
      if (onFail) onFail(why);
      else setErr(why);
      return null;
    } finally {
      setBusy(false);
    }
  };

  const groups = page?.groups ?? [];
  const g = groups.find((x) => x.id === groupId) ?? groups[0];
  const open = (page?.alerts ?? []).filter((a) => a.status !== "resolved");

  return (
    <div className={m.page} dir={ar ? "rtl" : "ltr"} lang={lang}>
      <Top operator={page?.operator} operatorAr={page?.operator_ar} />
      <main className={m.main}>
        {page?.is_demo && <p className={m.banner}>{t("Demonstration: nothing reaches the operations room.")}</p>}
        {!src ? (
          <p className={m.lead}>{t("Open the link the office sent you to see your groups.")}</p>
        ) : !page ? (
          <p className={m.lead}>{err ?? "…"}</p>
        ) : (
          <>
            <div className={m.me}>
              <Face name={page.name} photo={page.photo} size={52} />
              <div>
                <h1 className={m.hello}>{t("Assalamu alaikum, {name}", { name: (ar && page.name_ar) || page.name })}</h1>
                <p className={m.quiet}>{t("Mutawif")}</p>
              </div>
            </div>
            {err && (
              <p className={m.err} role="alert">
                {err}
              </p>
            )}
            {open.length > 0 && (
              <section className={m.alerts} aria-label={t("Calls for help")}>
                <h2 className={m.h2}>{t("Calls for help ({n})", { n: open.length })}</h2>
                {open.map((a) => (
                  <AlertCard key={a.id} a={a} fresh={fresh.has(a.id)} busy={busy} onGoing={() => void act((s) => s.going(a.id))} />
                ))}
              </section>
            )}
            {groups.length === 0 ? (
              <p className={m.lead}>{t("No groups are given to you yet. The office will add them.")}</p>
            ) : (
              <>
                {groups.length > 1 && (
                  <div className={m.tabs} role="tablist">
                    {groups.map((x) => (
                      <button key={x.id} type="button" role="tab" aria-selected={x.id === g.id} className={x.id === g.id ? m.tabOn : m.tab} onClick={() => setGroupId(x.id)}>
                        {x.name}
                        {x.headcount && <span className={m.dot} aria-label={t("Counting")} />}
                      </button>
                    ))}
                  </div>
                )}
                <GroupView key={g.id} g={g} busy={busy} act={act} sampleCard={src?.sampleCard?.bind(src)} />
              </>
            )}
          </>
        )}
      </main>
    </div>
  );
}

function Face({ name, photo, size }: { name: string; photo: string | null; size: number }) {
  if (photo) return <img className={m.face} src={photo} alt="" width={size} height={size} />;
  const initials = name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0])
    .join("");
  return (
    <span className={m.face} style={{ width: size, height: size, fontSize: size * 0.38 }} aria-hidden="true">
      {initials}
    </span>
  );
}

function ago(iso: string): string {
  const mins = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  if (mins < 1) return t("just now");
  if (mins < 60) return t("{n} min ago", { n: mins });
  return t("at {time}", { time: fmtTime(iso) });
}

function AlertCard({ a, fresh, busy, onGoing }: { a: MAlert; fresh: boolean; busy: boolean; onGoing: () => void }) {
  const { lang } = useLang();
  const who = (lang === "ar" && a.pilgrim_name_ar) || a.pilgrim_name;
  return (
    <article className={`${m.alert} ${a.priority === "urgent" ? m.urgent : ""} ${fresh ? m.fresh : ""}`}>
      <p className={m.alertHead}>
        <b>{incidentKindLabel(a.kind)}</b>
        <span>
          {a.group_code} · {ago(a.opened_at)}
        </span>
      </p>
      {who && <p className={m.alertWho}>{who}</p>}
      {a.location && (
        <p className={m.quiet}>
          {t("Where")}: {a.location}
        </p>
      )}
      {a.pilgrim_ok_at && <p className={m.okLine}>{t("They said on Rafeeq that they are fine.")}</p>}
      <p className={m.quiet}>{a.team ? t("The operations room sent {team}.", { team: a.team }) : t("The operations room has it.")}</p>
      <div className={m.two}>
        {a.pilgrim_phone ? (
          <a className={`${m.big} ${m.call}`} href={`tel:${digits(a.pilgrim_phone)}`}>
            {t("Call them")}
          </a>
        ) : (
          <span className={`${m.big} ${m.ghost} ${m.off}`}>{t("No phone number")}</span>
        )}
        {a.going ? (
          <span className={`${m.big} ${m.done}`}>{t("Office knows you're going")}</span>
        ) : (
          <button type="button" className={`${m.big} ${m.go}`} disabled={busy} onClick={onGoing}>
            {t("I'm going to them")}
          </button>
        )}
      </div>
    </article>
  );
}

type Act = <T extends MutawifPage>(go: (s: MutawifSource) => Promise<T>, onFail?: (why: string) => void) => Promise<T | null>;

function GroupView({ g, busy, act, sampleCard }: { g: MGroup; busy: boolean; act: Act; sampleCard?: (hid: string) => string | null }) {
  const [choosing, setChoosing] = useState(false);
  const [note, setNote] = useState("");
  const [result, setResult] = useState<string | null>(null);
  return (
    <section className={m.card}>
      <div className={m.groupHead}>
        <h2 className={m.h2}>{g.name}</h2>
        <span className={m.code}>{g.code}</span>
      </div>
      <p className={m.quiet}>
        {t("{n} pilgrims", { n: g.pilgrims.length })} · {fmtDate(g.arrival_date)} → {fmtDate(g.departure_date)}
      </p>
      {g.meeting_name && (
        <p className={m.quiet}>
          {t("Meeting point")}: {g.meeting_name}
        </p>
      )}
      {g.last && !g.headcount && (
        <p className={m.lastCount}>
          {t("Last count: {place} at {time}: {here} of {n} here", {
            place: placeLabel(g.last.place),
            time: fmtTime(g.last.finished_at),
            here: g.last.here,
            n: g.last.expected,
          })}
          {g.last.reported ? ` · ${t("{n} reported missing", { n: g.last.reported })}` : ""}
        </p>
      )}
      {result && (
        <p className={m.result} role="status">
          {result}
        </p>
      )}
      {g.headcount ? (
        <Count g={g} busy={busy} act={act} sampleCard={sampleCard} onDone={setResult} />
      ) : choosing ? (
        <div className={m.choose}>
          <p className={m.ask}>{t("Where are you counting?")}</p>
          <div className={m.places}>
            {PLACES.map((p) => (
              <button
                key={p}
                type="button"
                className={`${m.big} ${m.place}`}
                disabled={busy}
                onClick={() =>
                  void act((s) => s.start(g.id, p, note.trim() || null)).then((r) => {
                    if (r) {
                      setChoosing(false);
                      setResult(null);
                    }
                  })
                }
              >
                {placeLabel(p)}
              </button>
            ))}
          </div>
          <label className={m.noteField}>
            {t("Note (optional)")}
            <input value={note} maxLength={120} placeholder={t("e.g. Quba Mosque, gate 3")} onChange={(e) => setNote(e.target.value)} />
          </label>
          <button type="button" className={`${m.big} ${m.ghost}`} onClick={() => setChoosing(false)}>
            {t("Cancel")}
          </button>
        </div>
      ) : (
        <button type="button" className={`${m.big} ${m.start}`} disabled={busy || g.pilgrims.length === 0} onClick={() => setChoosing(true)}>
          {t("Start a headcount")}
        </button>
      )}
      {!g.headcount && <People g={g} />}
    </section>
  );
}

function name(p: { full_name: string; full_name_ar: string | null }, ar: boolean) {
  return (ar && p.full_name_ar) || p.full_name;
}

function Count({ g, busy, act, sampleCard, onDone }: { g: MGroup; busy: boolean; act: Act; sampleCard?: (hid: string) => string | null; onDone: (s: string) => void }) {
  const { lang } = useLang();
  const ar = lang === "ar";
  const h = g.headcount!;
  const [scanning, setScanning] = useState(false);
  const [last, setLast] = useState<ScanLine | null>(null);
  const [ending, setEnding] = useState(false);
  const marked = useMemo(() => new Map(h.marks.map((x) => [x.pilgrim_id, x])), [h.marks]);
  const c = tally(
    g.pilgrims.map((p) => p.id),
    h.marks.map((x) => x.pilgrim_id),
  );
  const missing = g.pilgrims.filter((p) => !marked.has(p.id));
  const here = g.pilgrims.filter((p) => marked.has(p.id));
  const counted = t("{here} of {n} here", { here: c.here, n: c.expected });

  /* a card that does not count says why inside the scanner, where the Mutawif is looking */
  const scan = (text: string) =>
    void act(
      (s) => s.scan(h.id, text),
      (why) => setLast({ ok: false, text: why }),
    ).then((r) => {
      if (!r) return;
      const who = name(r.scanned, ar);
      setLast({ ok: true, text: r.scanned.already ? t("{name}: already counted", { name: who }) : who });
    });

  const finish = async (report: boolean) => {
    const r = await act((s) => s.finish(h.id, report));
    if (!r) return;
    setEnding(false);
    onDone(
      r.missing === 0
        ? t("Everyone is here. Count saved.")
        : report
          ? t("Count saved. {n} reported to the operations room as missing.", { n: r.reported })
          : t("Count saved. {n} not here, not reported.", { n: r.missing }),
    );
  };

  return (
    <div className={m.count}>
      <div className={m.tally}>
        <span className={m.tallyBig}>{counted}</span>
        <span className={m.quiet}>
          {placeLabel(h.place)}
          {h.note ? ` · ${h.note}` : ""} · {fmtTime(h.started_at)}
        </span>
        <div className={m.bar} aria-hidden="true">
          <span style={{ width: `${c.expected ? (100 * c.here) / c.expected : 0}%` }} />
        </div>
      </div>
      <button type="button" className={`${m.big} ${m.start}`} onClick={() => setScanning(true)}>
        {t("Scan Rafeeq cards")}
      </button>
      {scanning && (
        <Scanner
          onRead={scan}
          onClose={() => setScanning(false)}
          last={last}
          counted={counted}
          sample={
            sampleCard
              ? () => {
                  const x = sampleCard(h.id);
                  if (x) scan(x);
                }
              : undefined
          }
        />
      )}
      {ending ? (
        <div className={m.ending}>
          {missing.length === 0 ? (
            <button type="button" className={`${m.big} ${m.start}`} disabled={busy} onClick={() => void finish(false)}>
              {t("Everyone is here: finish")}
            </button>
          ) : (
            <>
              <p className={m.ask}>{t("{n} not here. Tell the operations room they are missing?", { n: missing.length })}</p>
              <button type="button" className={`${m.big} ${m.report}`} disabled={busy} onClick={() => void finish(true)}>
                {t("Finish and report {n} missing", { n: missing.length })}
              </button>
              <button type="button" className={`${m.big} ${m.ghost}`} disabled={busy} onClick={() => void finish(false)}>
                {t("Finish without reporting")}
              </button>
            </>
          )}
          <button type="button" className={`${m.big} ${m.ghost}`} onClick={() => setEnding(false)}>
            {t("Keep counting")}
          </button>
        </div>
      ) : (
        <button type="button" className={`${m.big} ${m.ghost}`} onClick={() => setEnding(true)}>
          {t("Finish the count")}
        </button>
      )}
      <h3 className={m.h3}>{t("Not here yet ({n})", { n: missing.length })}</h3>
      <ul className={m.people}>
        {missing.map((p) => (
          <li key={p.id}>
            <PersonLine p={p} />
            <button type="button" className={m.tapHere} disabled={busy} onClick={() => void act((s) => s.mark(h.id, p.id, true))}>
              {t("Here")}
            </button>
          </li>
        ))}
      </ul>
      {here.length > 0 && (
        <details className={m.hereList}>
          <summary>{t("Here ({n})", { n: here.length })}</summary>
          <ul className={m.people}>
            {here.map((p) => (
              <li key={p.id}>
                <PersonLine p={p} how={marked.get(p.id)!.how} />
                <button type="button" className={m.undo} disabled={busy} onClick={() => void act((s) => s.mark(h.id, p.id, false))}>
                  {t("Undo")}
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function PersonLine({ p, how }: { p: MPilgrim; how?: "scan" | "tap" }) {
  const { lang } = useLang();
  const ar = lang === "ar";
  return (
    <span className={m.person}>
      <b>{name(p, ar)}</b>
      <span className={m.small}>
        {p.language ? languageName(p.language) : ""}
        {p.needs.map((n) => ` · ${needLabel(n as Need)}`).join("")}
        {how ? ` · ${how === "scan" ? t("card scanned") : t("tapped")}` : ""}
        {!p.has_card ? ` · ${t("no Rafeeq card")}` : ""}
      </span>
    </span>
  );
}

function People({ g }: { g: MGroup }) {
  const { lang } = useLang();
  const ar = lang === "ar";
  const [q, setQ] = useState("");
  const shown = g.pilgrims.filter((p) => !q || `${p.full_name} ${p.full_name_ar ?? ""}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className={m.list}>
      <h3 className={m.h3}>{t("Pilgrims")}</h3>
      <input className={m.search} type="search" placeholder={t("Find a pilgrim")} value={q} onChange={(e) => setQ(e.target.value)} aria-label={t("Find a pilgrim")} />
      <ul className={m.people}>
        {shown.map((p) => (
          <li key={p.id}>
            <PersonLine p={p} />
            {p.phone ? (
              <span className={m.callTwo}>
                <a className={m.tapHere} href={`tel:${digits(p.phone)}`} aria-label={t("Call {name}", { name: name(p, ar) })}>
                  {t("Call")}
                </a>
                <a className={m.wa} href={`https://wa.me/${digits(p.phone)}`} target="_blank" rel="noreferrer" aria-label={t("WhatsApp {name}", { name: name(p, ar) })}>
                  WhatsApp
                </a>
              </span>
            ) : (
              <span className={m.small}>{t("No phone")}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ---- the badge ---- */

function BadgePage({ tok }: { tok: string }) {
  const { lang } = useLang();
  const ar = lang === "ar";
  useDocument(t("Duyuf: Mutawif card"));
  const [b, setB] = useState<Badge | null>(null);
  const [bad, setBad] = useState<string | null>(null);
  useEffect(() => {
    readBadge(tok).then(setB, (e: unknown) =>
      setBad(e instanceof DataSourceError && e.status === 401 ? t("This card is not valid.") : t("Cannot connect. Try again in a moment.")),
    );
  }, [tok]);
  return (
    <div className={m.page} dir={ar ? "rtl" : "ltr"} lang={lang}>
      <Top operator={b?.operator} operatorAr={b?.operator_ar} />
      <main className={m.main}>
        {b?.is_demo && <p className={m.banner}>{t("Demonstration card: invented person.")}</p>}
        {bad ? (
          <p className={`${m.verdict} ${m.invalid}`} role="alert">
            ✗ {bad}
          </p>
        ) : !b ? (
          <p className={m.lead}>…</p>
        ) : (
          <section className={m.card}>
            <p className={`${m.verdict} ${m.valid}`}>✓ {t("Valid Mutawif card")}</p>
            <div className={m.badgeWho}>
              <Face name={b.name} photo={b.photo} size={112} />
              <div>
                <p className={m.badgeName}>{b.name}</p>
                {b.name_ar && (
                  <p className={m.badgeName} dir="rtl" lang="ar">
                    {b.name_ar}
                  </p>
                )}
                <p className={m.quiet}>{t("Mutawif with {operator}", { operator: (ar && b.operator_ar) || b.operator })}</p>
              </div>
            </div>
            {b.languages.length > 0 && (
              <p className={m.quiet}>
                {t("Speaks")}: {b.languages.map(languageName).join(", ")}
              </p>
            )}
            {b.groups.length > 0 && (
              <>
                <h3 className={m.h3}>{t("Guides these groups")}</h3>
                <ul className={m.plain}>
                  {b.groups.map((x) => (
                    <li key={x.code}>
                      <span className={m.code}>{x.code}</span> {x.name}
                    </li>
                  ))}
                </ul>
              </>
            )}
            <p className={m.quiet}>{t("If the face does not match the photo, call the operator.")}</p>
          </section>
        )}
      </main>
    </div>
  );
}
