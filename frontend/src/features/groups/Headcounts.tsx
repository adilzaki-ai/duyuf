import { Link } from "react-router-dom";
import { useGroupHeadcounts } from "../../api/queries";
import { u } from "../../design/ui";
import { fmtDateTime, fmtTime, getLang, t } from "../../i18n";
import { placeLabel } from "../../mutawif/places";

/**
 * The group's latest headcounts, taken by its Mutawif on their phone: where,
 * when, how many were there, and who was missing at the newest.
 */
export function Headcounts({ groupId, hasMutawif }: { groupId: string; hasMutawif: boolean }) {
  const q = useGroupHeadcounts(groupId);
  const rows = q.data ?? [];
  const ar = getLang() === "ar";
  return (
    <section className={u.card}>
      <h2>{t("Headcounts")}</h2>
      {q.isError ? (
        <p className={u.error}>{q.error.message}</p>
      ) : rows.length === 0 ? (
        <p className={u.muted}>
          {hasMutawif ? t("None yet. The Mutawif counts the group on their phone by scanning Rafeeq cards.") : t("Name a Mutawif on this group (Edit group) so they can count it on their phone.")}{" "}
          {!hasMutawif && <Link to="/mutawifs">{t("Mutawifs")}</Link>}
        </p>
      ) : (
        <ul className={u.list}>
          {rows.map((h, i) => {
            const short = h.expected - h.here;
            return (
              <li key={h.id} style={{ flexDirection: "column", alignItems: "stretch", gap: 4 }}>
                <span style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                  <span>
                    <b>{placeLabel(h.place)}</b>
                    {h.note ? ` · ${h.note}` : ""}
                    <span className={u.muted}> · {h.finished_at ? fmtDateTime(h.finished_at) : t("counting now, since {time}", { time: fmtTime(h.started_at) })}</span>
                  </span>
                  <span>
                    <b>{t("{here} of {n} here", { here: h.here, n: h.expected })}</b>
                    {h.finished_at && short > 0 && (
                      <span className={u.muted}> · {h.reported ? t("{n} reported missing", { n: h.reported }) : t("{n} not here", { n: short })}</span>
                    )}
                  </span>
                </span>
                {i === 0 && h.missing.length > 0 && (
                  <span className={u.muted}>
                    {h.finished_at ? t("Not there") : t("Not counted yet")}: {h.missing.map((p) => (ar && p.full_name_ar) || p.full_name).join(", ")}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
