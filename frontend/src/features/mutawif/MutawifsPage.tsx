import { useState, type ChangeEvent, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useMutawifs, useMutawifStep, useSaveMutawif } from "../../api/queries";
import { useCan, useSession } from "../../app/SessionContext";
import { Failed, Loading, PageHead, u } from "../../design/ui";
import { PILGRIM_LANGUAGES } from "../../domain/languages";
import type { Mutawif, NewMutawif } from "../../domain/types";
import { fmtDate, fmtDateTime, languageName, t } from "../../i18n";
import { QrCode } from "../rafeeq/RafeeqCards";
import s from "./mutawifs.module.css";

/**
 * Mutawifs: the guides who travel with groups. Staff add them (with a photo
 * for the badge), name one on each group (Edit group), send each their
 * personal link, and print their badge. A link or badge is shown once, when
 * made; making a new one stops the old.
 */

/** The page a link or badge opens. The secret goes after the #, which a browser never sends to a server. */
export function mutawifPageLink(secret: string): string {
  if (import.meta.env.VITE_ROUTER === "hash") return `${location.href.split("#")[0]}#${secret}`;
  return `${location.origin}${import.meta.env.BASE_URL}m#${secret}`;
}

const BLANK: NewMutawif = { name: "", name_ar: null, phone: "", languages: [], photo: null, active: true, note: null };

type Open = { kind: "form"; m: Mutawif | null } | { kind: "link"; m: Mutawif; secret: string } | { kind: "card"; m: Mutawif; secret: string } | null;

export function MutawifsPage() {
  const q = useMutawifs();
  const canWrite = useCan("roster:write");
  const step = useMutawifStep();
  const [open, setOpen] = useState<Open>(null);

  const make = (m: Mutawif, what: "link" | "card") =>
    step.mutate(
      { id: m.id, what },
      { onSuccess: (r) => setOpen({ kind: what, m: r.mutawif, secret: r.secret! }) },
    );

  if (q.isPending) return <Loading />;
  if (q.isError) return <Failed error={q.error} />;
  const list = q.data;
  return (
    <>
      <PageHead title={t("Mutawifs")} sub={t("Guides who travel with your groups.")}>
        {canWrite && !open && (
          <div className={u.headActions}>
            <button type="button" className={u.button} onClick={() => setOpen({ kind: "form", m: null })}>
              {t("Add a Mutawif")}
            </button>
          </div>
        )}
      </PageHead>
      <p className={u.hint} style={{ marginTop: 0 }}>
        {t("Each Mutawif gets a personal link: their groups, a call button for each pilgrim, calls for help from their pilgrims, and headcounts by scanning Rafeeq cards. Name the Mutawif on each group with Edit group.")}
      </p>
      {step.isError && <p className={u.error}>{step.error.message}</p>}
      {open?.kind === "form" && <MutawifForm key={open.m?.id ?? "new"} m={open.m} onClose={() => setOpen(null)} />}
      {open?.kind === "link" && <LinkSheet m={open.m} secret={open.secret} onClose={() => setOpen(null)} />}
      {open?.kind === "card" && <BadgeSheet m={open.m} secret={open.secret} onClose={() => setOpen(null)} />}
      {list.length === 0 ? (
        <section className={u.card}>
          <p className={u.muted}>{t("No Mutawifs yet.")}</p>
        </section>
      ) : (
        <div className={s.grid}>
          {list.map((m) => (
            <article key={m.id} className={`${u.card} ${s.item} ${m.active ? "" : s.off}`}>
              <div className={s.who}>
                <Face m={m} size={56} />
                <div className={s.whoText}>
                  <h2>{m.name}</h2>
                  {m.name_ar && (
                    <p dir="rtl" lang="ar" className={s.ar}>
                      {m.name_ar}
                    </p>
                  )}
                  <p className={`${u.mono} ${u.muted}`} dir="ltr">
                    {m.phone}
                  </p>
                </div>
              </div>
              {!m.active && <p className={s.offNote}>{t("Switched off: link and card stopped.")}</p>}
              {m.languages.length > 0 && (
                <p className={u.muted}>
                  {t("Speaks")}: {m.languages.map(languageName).join(", ")}
                </p>
              )}
              <div className={s.groups}>
                {m.groups.length === 0 ? (
                  <span className={u.muted}>{t("No group yet")}</span>
                ) : (
                  m.groups.map((g) => (
                    <Link key={g.id} to={`/groups/${g.id}`} className={s.chip}>
                      <span className={u.mono}>{g.code}</span> {g.name}
                    </Link>
                  ))
                )}
              </div>
              <ul className={s.facts}>
                <li>
                  <span>{t("Personal link")}</span>
                  <span>
                    {m.link_issued_at
                      ? m.link_last_used_at
                        ? t("Last opened {when}", { when: fmtDateTime(m.link_last_used_at) })
                        : t("Made {date}, not opened yet", { date: fmtDate(m.link_issued_at) })
                      : t("None")}
                  </span>
                </li>
                <li>
                  <span>{t("Mutawif card")}</span>
                  <span>{m.card_issued_at ? t("Printed {date}", { date: fmtDate(m.card_issued_at) }) : t("None")}</span>
                </li>
              </ul>
              {canWrite && (
                <div className={s.actions}>
                  <button type="button" className={`${u.button} ${u.quiet}`} onClick={() => setOpen({ kind: "form", m })}>
                    {t("Edit")}
                  </button>
                  {m.active && (
                    <>
                      <button type="button" className={u.button} disabled={step.isPending} onClick={() => make(m, "link")}>
                        {m.link_issued_at ? t("New link") : t("Send link")}
                      </button>
                      <button type="button" className={`${u.button} ${u.quiet}`} disabled={step.isPending} onClick={() => make(m, "card")}>
                        {m.card_issued_at ? t("Reprint card") : t("Print card")}
                      </button>
                    </>
                  )}
                  {m.link_issued_at && (
                    <button type="button" className={`${u.button} ${u.quiet}`} disabled={step.isPending} onClick={() => step.mutate({ id: m.id, what: "link", stop: true })}>
                      {t("Stop link")}
                    </button>
                  )}
                  {m.card_issued_at && (
                    <button type="button" className={`${u.button} ${u.quiet}`} disabled={step.isPending} onClick={() => step.mutate({ id: m.id, what: "card", stop: true })}>
                      {t("Stop card")}
                    </button>
                  )}
                </div>
              )}
            </article>
          ))}
        </div>
      )}
    </>
  );
}

function Face({ m, size }: { m: Pick<Mutawif, "name" | "photo">; size: number }) {
  if (m.photo) return <img className={s.face} src={m.photo} alt="" width={size} height={size} />;
  const initials = m.name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0])
    .join("");
  return (
    <span className={s.face} style={{ width: size, height: size, fontSize: size * 0.38 }} aria-hidden="true">
      {initials}
    </span>
  );
}

/** A photo from the phone or computer, made small: about 240 × 300, JPEG. */
async function smallJpeg(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, no) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => no(new Error(t("This file is not a picture.")));
      i.src = url;
    });
    /* cut to a 4:5 portrait from the middle, then shrink */
    const want = 4 / 5;
    let sw = img.naturalWidth;
    let sh = img.naturalHeight;
    if (sw / sh > want) sw = Math.round(sh * want);
    else sh = Math.round(sw / want);
    const canvas = document.createElement("canvas");
    canvas.width = 240;
    canvas.height = 300;
    canvas.getContext("2d")!.drawImage(img, (img.naturalWidth - sw) / 2, (img.naturalHeight - sh) / 2, sw, sh, 0, 0, 240, 300);
    return canvas.toDataURL("image/jpeg", 0.82);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function MutawifForm({ m, onClose }: { m: Mutawif | null; onClose: () => void }) {
  const save = useSaveMutawif();
  const [f, setF] = useState<NewMutawif>(() =>
    m ? { name: m.name, name_ar: m.name_ar, phone: m.phone, languages: m.languages, photo: m.photo, active: m.active, note: m.note } : { ...BLANK },
  );
  const [photoErr, setPhotoErr] = useState<string | null>(null);
  const toggle = (l: string) => setF({ ...f, languages: f.languages.includes(l) ? f.languages.filter((x) => x !== l) : [...f.languages, l] });
  const pick = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setPhotoErr(null);
    try {
      setF((x) => ({ ...x, photo: null }));
      const photo = await smallJpeg(file);
      setF((x) => ({ ...x, photo }));
    } catch (err) {
      setPhotoErr(err instanceof Error ? err.message : String(err));
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate({ id: m?.id, m: { ...f, name: f.name.trim(), name_ar: f.name_ar?.trim() || null, note: f.note?.trim() || null } }, { onSuccess: onClose });
  };
  return (
    <section className={u.card} style={{ marginBottom: 16 }}>
      <h2>{m ? t("Edit Mutawif") : t("Add a Mutawif")}</h2>
      <form className={u.form} onSubmit={submit}>
        <label>
          {t("Name")}
          <input required maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </label>
        <label>
          {t("Name in Arabic")}
          <input dir="rtl" maxLength={120} value={f.name_ar ?? ""} onChange={(e) => setF({ ...f, name_ar: e.target.value || null })} />
        </label>
        <label>
          {t("Phone (WhatsApp)")}
          <input required type="tel" dir="ltr" placeholder="+966 5…" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
        </label>
        <div className={s.photoField}>
          <span>{t("Photo for the card")}</span>
          <div className={s.photoRow}>
            <Face m={{ name: f.name || "?", photo: f.photo }} size={64} />
            <label className={`${u.button} ${u.quiet}`}>
              {f.photo ? t("Change photo") : t("Add photo")}
              <input type="file" accept="image/*" className={s.file} onChange={(e) => void pick(e)} />
            </label>
            {f.photo && (
              <button type="button" className={`${u.button} ${u.quiet}`} onClick={() => setF({ ...f, photo: null })}>
                {t("Remove")}
              </button>
            )}
          </div>
          {photoErr && <span className={u.error}>{photoErr}</span>}
        </div>
        <fieldset className={`${u.wide} ${s.langs}`}>
          <legend>{t("Languages they speak with pilgrims")}</legend>
          {PILGRIM_LANGUAGES.map((l) => (
            <label key={l} className={s.check}>
              <input type="checkbox" checked={f.languages.includes(l)} onChange={() => toggle(l)} />
              {languageName(l)}
            </label>
          ))}
        </fieldset>
        <label className={u.wide}>
          {t("Note")}
          <input maxLength={300} value={f.note ?? ""} onChange={(e) => setF({ ...f, note: e.target.value || null })} />
        </label>
        {m && (
          <label className={s.check}>
            <input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} />
            {t("Active (switching off stops their link and card)")}
          </label>
        )}
        <div className={u.formActions}>
          <button type="submit" className={u.button} disabled={save.isPending}>
            {t("Save")}
          </button>
          <button type="button" className={`${u.button} ${u.quiet}`} onClick={onClose}>
            {t("Cancel")}
          </button>
          {save.isError && <span className={u.error}>{save.error.message}</span>}
        </div>
      </form>
    </section>
  );
}

/** The link, the message that carries it, in English and Arabic. */
function linkMessage(m: Mutawif, link: string, operator: string): string {
  const groups = m.groups.map((g) => g.code).join(", ");
  return (
    `${operator}: your Mutawif page${groups ? ` for ${groups}` : ""}. Your groups, calls for help from your pilgrims, and headcounts: ${link}\n` +
    `${operator}: صفحتك بصفتك مطوّفًا${groups ? ` لمجموعات ${groups}` : ""}. مجموعاتك، ونداءات المساعدة من حجاجك، وعدّ الحجاج: ${link}`
  );
}

function LinkSheet({ m, secret, onClose }: { m: Mutawif; secret: string; onClose: () => void }) {
  const { me, source } = useSession();
  const demo = me.tenant.is_demo || source.kind === "mock";
  const [copied, setCopied] = useState(false);
  const link = mutawifPageLink(secret);
  const text = encodeURIComponent(linkMessage(m, link, me.tenant.name));
  /* the demo's numbers are invented: WhatsApp opens with the message and lets you choose who */
  const wa = demo ? `https://wa.me/?text=${text}` : `https://wa.me/${m.phone.replace(/[^\d]/g, "")}?text=${text}`;
  return (
    <section className={`${u.card} ${s.sheet}`} style={{ marginBottom: 16 }}>
      <h2>{t("Personal link for {name}", { name: m.name })}</h2>
      <p className={u.hint}>{t("Send it now. It is shown only once; a new link stops this one.")}</p>
      <input className={s.linkBox} readOnly dir="ltr" value={link} onFocus={(e) => e.target.select()} aria-label={t("Personal link")} />
      <div className={s.actions}>
        <a className={u.button} href={wa} target="_blank" rel="noreferrer">
          {t("Send on WhatsApp")}
        </a>
        <button
          type="button"
          className={`${u.button} ${u.quiet}`}
          onClick={() => void navigator.clipboard?.writeText(link).then(() => setCopied(true), () => setCopied(false))}
        >
          {copied ? t("Copied") : t("Copy link")}
        </button>
        <a
          className={`${u.button} ${u.quiet}`}
          href={link}
          target={import.meta.env.VITE_ROUTER === "hash" ? undefined : "_blank"}
          rel="noreferrer"
          onClick={(e) => {
            /* the demo is one page: going to the # opens the Mutawif's page in it */
            if (import.meta.env.VITE_ROUTER === "hash") {
              e.preventDefault();
              location.assign(link);
            }
          }}
        >
          {t("Open their page")}
        </a>
        <button type="button" className={`${u.button} ${u.quiet}`} onClick={onClose}>
          {t("Close")}
        </button>
      </div>
    </section>
  );
}

function BadgeSheet({ m, secret, onClose }: { m: Mutawif; secret: string; onClose: () => void }) {
  const { me } = useSession();
  const link = mutawifPageLink(secret);
  return (
    <section className={`${u.card} ${s.sheet}`} style={{ marginBottom: 16 }}>
      <div className={s.noPrint}>
        <h2>{t("Mutawif card for {name}", { name: m.name })}</h2>
        <p className={u.hint}>{t("Print it now. It is shown only once; a reprint stops this card. Scanning it shows whose card it is, nothing else.")}</p>
        <div className={s.actions}>
          <button type="button" className={u.button} onClick={() => window.print()}>
            {t("Print")}
          </button>
          <a
            className={`${u.button} ${u.quiet}`}
            href={link}
            target={import.meta.env.VITE_ROUTER === "hash" ? undefined : "_blank"}
            rel="noreferrer"
            onClick={(e) => {
              if (import.meta.env.VITE_ROUTER === "hash") {
                e.preventDefault();
                location.assign(link);
              }
            }}
          >
            {t("Check it as a scan would")}
          </a>
          <button type="button" className={`${u.button} ${u.quiet}`} onClick={onClose}>
            {t("Close")}
          </button>
        </div>
      </div>
      <div className={s.printArea}>
        <article className={s.badge}>
          <div className={s.badgeBand}>
            <span>{me.tenant.name}</span>
            <span dir="rtl" lang="ar">
              {me.tenant.name_ar ?? ""}
            </span>
          </div>
          <div className={s.badgeBody}>
            <Face m={m} size={96} />
            <div className={s.badgeText}>
              <p className={s.badgeRole}>Mutawif · مطوّف</p>
              <p className={s.badgeName}>{m.name}</p>
              {m.name_ar && (
                <p className={s.badgeName} dir="rtl" lang="ar">
                  {m.name_ar}
                </p>
              )}
              <p className={s.badgeGroups}>{m.groups.map((g) => g.code).join(" · ")}</p>
            </div>
            <QrCode text={link} label={t("Mutawif card for {name}", { name: m.name })} className={s.badgeQr} />
          </div>
          <p className={s.badgeScan}>Scan to check this card · امسح للتحقق من البطاقة</p>
        </article>
      </div>
    </section>
  );
}
