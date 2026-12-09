"""The Mutawif: the guide who travels with a group.

Staff keep the list (with the roster: people's phone numbers), name a
Mutawif on each group, and hand each one two things:

- a personal link to their own page (/m#mw_…): their groups, each pilgrim
  with a call button, calls for help from their pilgrims as they come in,
  and headcounts. The link opens nothing else.
- a badge: a printed card with their photo and a QR code (/m#mv_…). Scanning
  it only says whose badge it is and that it is valid.

A headcount is taken at the bus, the hotel, the airport or a site: the
Mutawif scans each pilgrim's Rafeeq card, or taps their name. Finishing it
can report the ones missing as urgent "lost" incidents in the ordinary feed.

Both secrets are kept only as hashes; a new one stops the old one.
"""
from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field, field_validator

from ..core.auth import (BADGE_PREFIX, MUTAWIF_PREFIX, Identity, MutawifLink, badge_owner, card_pilgrim, hash_key,
                         mutawif_link, new_mutawif_secret, require)
from ..core.db import tenant_session
from ..mutawif.headcount import ACTOR, GONE, GOING_NOTE, PLACES, card_in, lost_description, tally

router = APIRouter(tags=["mutawif"])

_COLS = """m.id::text, m.name, m.name_ar, m.phone, m.languages, m.photo, m.active, m.note,
           m.link_issued_at, m.link_last_used_at, m.card_issued_at"""


def _list(conn, where: str = "", params: tuple = ()) -> list[dict]:
    return conn.execute(f"""
        SELECT {_COLS},
               coalesce((SELECT jsonb_agg(jsonb_build_object('id', g.id::text, 'code', g.code, 'name', g.name)
                                          ORDER BY g.arrival_date NULLS LAST, g.code)
                           FROM pilgrim_group g WHERE g.mutawif_id = m.id), '[]') AS groups
          FROM mutawif m {where}
         ORDER BY m.active DESC, m.name""", params).fetchall()


def _one(conn, mid: str) -> dict:
    rows = _list(conn, "WHERE m.id = %s", (mid,))
    if not rows:
        raise HTTPException(404, "no such Mutawif")
    return rows[0]


_PHONE = r"^\+?[0-9 ]{8,20}$"


class MutawifIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    name_ar: str | None = Field(default=None, max_length=120)
    phone: str = Field(pattern=_PHONE)
    languages: list[str] = Field(default_factory=list, max_length=8)
    photo: str | None = Field(default=None, max_length=200_000)
    active: bool = True
    note: str | None = Field(default=None, max_length=300)

    @field_validator("languages")
    @classmethod
    def _langs(cls, v: list[str]) -> list[str]:
        for x in v:
            if len(x) != 2 or not x.isalpha() or not x.islower():
                raise ValueError("languages are two-letter codes, such as ur or id")
        return list(dict.fromkeys(v))

    @field_validator("photo")
    @classmethod
    def _photo(cls, v: str | None) -> str | None:
        if v is not None and not v.startswith("data:image/jpeg;base64,"):
            raise ValueError("the photo must be a JPEG")
        return v


class MutawifPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    name_ar: str | None = Field(default=None, max_length=120)
    phone: str | None = Field(default=None, pattern=_PHONE)
    languages: list[str] | None = Field(default=None, max_length=8)
    photo: str | None = Field(default=None, max_length=200_000)
    active: bool | None = None
    note: str | None = Field(default=None, max_length=300)

    @field_validator("languages")
    @classmethod
    def _langs(cls, v: list[str] | None) -> list[str] | None:
        return None if v is None else MutawifIn._langs(v)

    @field_validator("photo")
    @classmethod
    def _photo(cls, v: str | None) -> str | None:
        return MutawifIn._photo(v)


# ---- staff: the list, links and badges ----

@router.get("/v1/mutawifs")
def list_mutawifs(who: Identity = Depends(require("roster:read"))):
    with tenant_session(who.tenant_id) as conn:
        return {"mutawifs": _list(conn)}


@router.post("/v1/mutawifs", status_code=201)
def add_mutawif(body: MutawifIn, who: Identity = Depends(require("roster:write"))):
    with tenant_session(who.tenant_id) as conn:
        mid = conn.execute(
            """INSERT INTO mutawif (name, name_ar, phone, languages, photo, active, note)
               VALUES (%(name)s, %(name_ar)s, %(phone)s, %(languages)s, %(photo)s, %(active)s, %(note)s)
               RETURNING id::text""", body.model_dump()).fetchone()["id"]
        return _one(conn, mid)


@router.patch("/v1/mutawifs/{mid}")
def update_mutawif(mid: str, body: MutawifPatch, who: Identity = Depends(require("roster:write"))):
    changes = body.model_dump(exclude_unset=True)
    if not changes:
        raise HTTPException(422, "nothing to change")
    for k in ("name", "phone", "languages", "active"):
        if k in changes and changes[k] is None:
            raise HTTPException(422, f"{k} cannot be empty")
    sets = ", ".join(f"{k} = %({k})s" for k in changes)
    with tenant_session(who.tenant_id) as conn:
        # switched off: their link and badge stop at once
        off = ", link_hash = NULL, link_issued_at = NULL, card_hash = NULL, card_issued_at = NULL" \
            if changes.get("active") is False else ""
        hit = conn.execute(f"UPDATE mutawif SET {sets}{off}, updated_at = now() WHERE id = %(id)s RETURNING id",
                           {**changes, "id": mid}).fetchone()
        if not hit:
            raise HTTPException(404, "no such Mutawif")
        return _one(conn, mid)


def _new_secret(conn, mid: str, which: Literal["link", "card"]) -> str:
    m = _one(conn, mid)
    if not m["active"]:
        raise HTTPException(409, "this Mutawif is switched off; switch them on first")
    secret = new_mutawif_secret(MUTAWIF_PREFIX if which == "link" else BADGE_PREFIX)
    conn.execute(f"UPDATE mutawif SET {which}_hash = %s, {which}_issued_at = now(), updated_at = now()"
                 + (", link_last_used_at = NULL" if which == "link" else "") + " WHERE id = %s",
                 (hash_key(secret), mid))
    return secret


@router.post("/v1/mutawifs/{mid}/link")
def make_link(mid: str, who: Identity = Depends(require("roster:write"))):
    """A new personal link; the one before stops. It comes back this once, to send now."""
    with tenant_session(who.tenant_id) as conn:
        token = _new_secret(conn, mid, "link")
        return {"token": token, "mutawif": _one(conn, mid)}


@router.delete("/v1/mutawifs/{mid}/link")
def stop_link(mid: str, who: Identity = Depends(require("roster:write"))):
    with tenant_session(who.tenant_id) as conn:
        _one(conn, mid)
        conn.execute("UPDATE mutawif SET link_hash = NULL, link_issued_at = NULL, updated_at = now() WHERE id = %s",
                     (mid,))
        return _one(conn, mid)


@router.post("/v1/mutawifs/{mid}/card")
def make_card(mid: str, who: Identity = Depends(require("roster:write"))):
    """A new badge code to print; the badge before stops being valid."""
    with tenant_session(who.tenant_id) as conn:
        code = _new_secret(conn, mid, "card")
        return {"code": code, "mutawif": _one(conn, mid)}


@router.delete("/v1/mutawifs/{mid}/card")
def stop_card(mid: str, who: Identity = Depends(require("roster:write"))):
    with tenant_session(who.tenant_id) as conn:
        _one(conn, mid)
        conn.execute("UPDATE mutawif SET card_hash = NULL, card_issued_at = NULL, updated_at = now() WHERE id = %s",
                     (mid,))
        return _one(conn, mid)


def _counts(conn, where: str, params: tuple, limit: int = 10) -> list[dict]:
    rows = conn.execute(f"""
        SELECT h.id::text, h.group_id::text, h.place, h.note, h.expected, h.started_by, h.started_at,
               h.finished_at, h.reported, m.name AS mutawif,
               (SELECT count(*)::int FROM headcount_mark k WHERE k.headcount_id = h.id) AS marked
          FROM headcount h LEFT JOIN mutawif m ON m.id = h.mutawif_id
         {where} ORDER BY h.started_at DESC LIMIT {int(limit)}""", params).fetchall()
    return rows


def _expected(conn, group_id: str) -> list[dict]:
    return conn.execute(
        """SELECT id::text, full_name, full_name_ar FROM pilgrim
            WHERE group_id = %s AND status <> ALL(%s) ORDER BY full_name, id""", (group_id, list(GONE))).fetchall()


def _missing(conn, h: dict) -> list[dict]:
    marked = [r["pilgrim_id"] for r in conn.execute(
        "SELECT pilgrim_id::text FROM headcount_mark WHERE headcount_id = %s", (h["id"],)).fetchall()]
    people = _expected(conn, h["group_id"])
    t = tally([p["id"] for p in people], marked)
    gone = set(t["missing"])
    return [p for p in people if p["id"] in gone]


@router.get("/v1/groups/{group_id}/headcounts")
def group_headcounts(group_id: str, who: Identity = Depends(require("group:read"))):
    """The group's latest counts, the newest first; who was missing at the newest."""
    with tenant_session(who.tenant_id) as conn:
        if not conn.execute("SELECT 1 FROM pilgrim_group WHERE id = %s", (group_id,)).fetchone():
            raise HTTPException(404, "no such group")
        rows = _counts(conn, "WHERE h.group_id = %s", (group_id,))
        for i, h in enumerate(rows):
            h["here"] = h.pop("marked")
            h["missing"] = _missing(conn, h) if i == 0 else []
        return {"headcounts": rows}


# ---- the Mutawif's own page ----

def _mine(conn, link: MutawifLink) -> dict:
    me = conn.execute(
        """SELECT m.name, m.name_ar, m.photo, t.name AS operator, t.name_ar AS operator_ar
             FROM mutawif m JOIN tenant t ON t.id = m.tenant_id WHERE m.id = %s""", (link.mutawif_id,)).fetchone()
    groups = conn.execute(
        """SELECT id::text, code, name, arrival_date, departure_date, meeting_name, leader_name, leader_phone
             FROM pilgrim_group WHERE mutawif_id = %s
              AND (departure_date IS NULL OR departure_date >= current_date - 2)
            ORDER BY arrival_date NULLS LAST, code""", (link.mutawif_id,)).fetchall()
    for g in groups:
        g["pilgrims"] = conn.execute(
            """SELECT p.id::text, p.full_name, p.full_name_ar, p.gender, p.phone, p.needs, p.status, p.language,
                      EXISTS (SELECT 1 FROM rafeeq_card c WHERE c.pilgrim_id = p.id AND c.revoked_at IS NULL) AS has_card
                 FROM pilgrim p WHERE p.group_id = %s AND p.status <> ALL(%s)
                ORDER BY p.full_name, p.id""", (g["id"], list(GONE))).fetchall()
        open_ = conn.execute(
            """SELECT id::text, place, note, expected, started_at FROM headcount
                WHERE group_id = %s AND finished_at IS NULL""", (g["id"],)).fetchone()
        if open_:
            open_["marks"] = conn.execute(
                """SELECT pilgrim_id::text, how, marked_at FROM headcount_mark WHERE headcount_id = %s
                    ORDER BY marked_at""", (open_["id"],)).fetchall()
        g["headcount"] = open_
        g["last"] = conn.execute(
            """SELECT place, note, expected, finished_at, reported,
                      (SELECT count(*)::int FROM headcount_mark k WHERE k.headcount_id = h.id) AS here
                 FROM headcount h WHERE group_id = %s AND finished_at IS NOT NULL
                ORDER BY finished_at DESC LIMIT 1""", (g["id"],)).fetchone()
    going = GOING_NOTE.format(name=link.name)
    alerts = conn.execute(
        """SELECT i.id::text, i.ref, i.kind, i.priority, i.status, i.location, i.description, i.opened_at,
                  i.team, i.pilgrim_ok_at, i.pilgrim_id::text, p.full_name AS pilgrim_name,
                  p.full_name_ar AS pilgrim_name_ar, p.phone AS pilgrim_phone, g.code AS group_code,
                  EXISTS (SELECT 1 FROM incident_event e WHERE e.incident_id = i.id AND e.note = %s) AS going
             FROM incident i JOIN pilgrim_group g ON g.id = i.group_id
             LEFT JOIN pilgrim p ON p.id = i.pilgrim_id
            WHERE g.mutawif_id = %s
              AND (i.status <> 'resolved' OR i.resolved_at > now() - interval '6 hours')
            ORDER BY (i.status = 'resolved'), (i.priority = 'urgent') DESC, i.opened_at DESC
            LIMIT 30""", (going, link.mutawif_id)).fetchall()
    return {**me, "is_demo": link.is_demo, "groups": groups, "alerts": alerts}


@router.get("/v1/mutawif/me")
def my_page(link: MutawifLink = Depends(mutawif_link)):
    with tenant_session(link.tenant_id) as conn:
        return _mine(conn, link)


def _my_group(conn, link: MutawifLink, group_id: str) -> dict:
    g = conn.execute("SELECT id::text, code FROM pilgrim_group WHERE id = %s AND mutawif_id = %s",
                     (group_id, link.mutawif_id)).fetchone()
    if not g:
        raise HTTPException(404, "this is not one of your groups")
    return g


def _my_count(conn, link: MutawifLink, hid: str) -> dict:
    h = conn.execute(
        """SELECT h.id::text, h.group_id::text, h.place, h.note, h.started_at, h.finished_at
             FROM headcount h JOIN pilgrim_group g ON g.id = h.group_id
            WHERE h.id = %s AND g.mutawif_id = %s FOR UPDATE OF h""", (hid, link.mutawif_id)).fetchone()
    if not h:
        raise HTTPException(404, "no such headcount")
    if h["finished_at"]:
        raise HTTPException(409, "this headcount is finished; start a new one")
    return h


class CountIn(BaseModel):
    group_id: str
    place: Literal[PLACES]  # type: ignore[valid-type]
    note: str | None = Field(default=None, max_length=120)


class ScanIn(BaseModel):
    # what the camera read from the QR code
    text: str = Field(min_length=1, max_length=500)


class MarkIn(BaseModel):
    pilgrim_id: str
    here: bool = True


class FinishIn(BaseModel):
    # open a "lost" incident for each one missing
    report_missing: bool = False


@router.post("/v1/mutawif/headcounts")
def start_count(body: CountIn, link: MutawifLink = Depends(mutawif_link)):
    """A new count for one of their groups. If one is already going for that group, it carries on."""
    with tenant_session(link.tenant_id) as conn:
        _my_group(conn, link, body.group_id)
        conn.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (body.group_id,))
        if not conn.execute("SELECT 1 FROM headcount WHERE group_id = %s AND finished_at IS NULL",
                            (body.group_id,)).fetchone():
            conn.execute(
                """INSERT INTO headcount (group_id, mutawif_id, place, note, expected, started_by)
                   VALUES (%s, %s, %s, %s, %s, %s)""",
                (body.group_id, link.mutawif_id, body.place, (body.note or "").strip() or None,
                 len(_expected(conn, body.group_id)), ACTOR.format(name=link.name)))
        return _mine(conn, link)


@router.post("/v1/mutawif/headcounts/{hid}/scan")
def scan(hid: str, body: ScanIn, link: MutawifLink = Depends(mutawif_link)):
    """A pilgrim's Rafeeq card read by the camera: they are here."""
    token = card_in(body.text)
    if not token:
        raise HTTPException(422, "this is not a Rafeeq card")
    pid = card_pilgrim(link.tenant_id, token)
    with tenant_session(link.tenant_id) as conn:
        h = _my_count(conn, link, hid)
        if not pid:
            raise HTTPException(404, "this card is not in use; tap their name instead")
        p = conn.execute(
            """SELECT p.id::text, p.full_name, p.full_name_ar, p.group_id::text, g.code AS group_code
                 FROM pilgrim p JOIN pilgrim_group g ON g.id = p.group_id WHERE p.id = %s""", (pid,)).fetchone()
        if p["group_id"] != h["group_id"]:
            raise HTTPException(409, f"{p['full_name']} is in group {p['group_code']}, not this one")
        hit = conn.execute(
            """INSERT INTO headcount_mark (headcount_id, pilgrim_id, how) VALUES (%s, %s, 'scan')
               ON CONFLICT (headcount_id, pilgrim_id) DO NOTHING RETURNING id""", (hid, pid)).fetchone()
        return {**_mine(conn, link), "scanned": {"id": p["id"], "full_name": p["full_name"],
                                                  "full_name_ar": p["full_name_ar"], "already": hit is None}}


@router.post("/v1/mutawif/headcounts/{hid}/mark")
def mark(hid: str, body: MarkIn, link: MutawifLink = Depends(mutawif_link)):
    """Tapped by name: here, or not here after all."""
    with tenant_session(link.tenant_id) as conn:
        h = _my_count(conn, link, hid)
        if not conn.execute("SELECT 1 FROM pilgrim WHERE id = %s AND group_id = %s AND status <> ALL(%s)",
                            (body.pilgrim_id, h["group_id"], list(GONE))).fetchone():
            raise HTTPException(404, "this pilgrim is not in this group")
        if body.here:
            conn.execute("""INSERT INTO headcount_mark (headcount_id, pilgrim_id, how) VALUES (%s, %s, 'tap')
                            ON CONFLICT (headcount_id, pilgrim_id) DO NOTHING""", (hid, body.pilgrim_id))
        else:
            conn.execute("DELETE FROM headcount_mark WHERE headcount_id = %s AND pilgrim_id = %s",
                         (hid, body.pilgrim_id))
        return _mine(conn, link)


@router.post("/v1/mutawif/headcounts/{hid}/finish")
def finish(hid: str, body: FinishIn, link: MutawifLink = Depends(mutawif_link)):
    """The count is over. With `report_missing`, each one missing becomes an urgent "lost"
    incident (unless one is already open for them), so the operations room sees it at once."""
    with tenant_session(link.tenant_id) as conn:
        h = _my_count(conn, link, hid)
        missing = _missing(conn, h)
        actor = ACTOR.format(name=link.name)
        reported = 0
        if body.report_missing:
            # the session's clock is Saudi time (core/db.py)
            at = conn.execute("SELECT to_char(now(), 'HH24:MI') AS t").fetchone()["t"]
            text = lost_description(h["place"], h["note"], link.name, at)
            for p in missing:
                if conn.execute("""SELECT 1 FROM incident WHERE pilgrim_id = %s AND kind = 'lost'
                                    AND status <> 'resolved'""", (p["id"],)).fetchone():
                    continue
                iid = conn.execute(
                    """INSERT INTO incident (kind, priority, pilgrim_id, group_id, location, description, reported_by)
                       VALUES ('lost', 'urgent', %s, %s, %s, %s, %s) RETURNING id::text""",
                    (p["id"], h["group_id"], h["note"], text, actor)).fetchone()["id"]
                conn.execute("INSERT INTO incident_event (incident_id, kind, actor) VALUES (%s, 'opened', %s)",
                             (iid, actor))
                reported += 1
        here = conn.execute("SELECT count(*)::int AS n FROM headcount_mark WHERE headcount_id = %s",
                            (hid,)).fetchone()["n"]
        conn.execute("UPDATE headcount SET finished_at = now(), here = %s, reported = %s WHERE id = %s",
                     (here, reported, hid))
        return {**_mine(conn, link), "reported": reported, "missing": len(missing)}


@router.post("/v1/mutawif/alerts/{incident_id}/going")
def going(incident_id: str, link: MutawifLink = Depends(mutawif_link)):
    """The Mutawif tells the operations room they are going to the pilgrim. Said once."""
    with tenant_session(link.tenant_id) as conn:
        i = conn.execute(
            """SELECT i.id FROM incident i JOIN pilgrim_group g ON g.id = i.group_id
                WHERE i.id = %s AND g.mutawif_id = %s AND i.status <> 'resolved'""",
            (incident_id, link.mutawif_id)).fetchone()
        if not i:
            raise HTTPException(404, "no such call for help, or it is already closed")
        note = GOING_NOTE.format(name=link.name)
        if not conn.execute("SELECT 1 FROM incident_event WHERE incident_id = %s AND note = %s",
                            (incident_id, note)).fetchone():
            conn.execute("INSERT INTO incident_event (incident_id, kind, note, actor) VALUES (%s, 'note', %s, %s)",
                         (incident_id, note, ACTOR.format(name=link.name)))
            conn.execute("UPDATE incident SET updated_at = now() WHERE id = %s", (incident_id,))
        return _mine(conn, link)


# ---- the badge ----

@router.get("/v1/mutawif/badge")
def badge(owner: tuple[str, str] = Depends(badge_owner)):
    """Whose badge this is: enough to recognise them. No phone numbers, nothing about pilgrims."""
    tenant_id, mid = owner
    with tenant_session(tenant_id) as conn:
        row = conn.execute(
            """SELECT m.name, m.name_ar, m.photo, m.languages, t.name AS operator, t.name_ar AS operator_ar, t.is_demo,
                      coalesce((SELECT jsonb_agg(jsonb_build_object('code', g.code, 'name', g.name) ORDER BY g.code)
                                  FROM pilgrim_group g WHERE g.mutawif_id = m.id
                                   AND (g.departure_date IS NULL OR g.departure_date >= current_date)), '[]') AS groups
                 FROM mutawif m JOIN tenant t ON t.id = m.tenant_id WHERE m.id = %s""", (mid,)).fetchone()
        return {**row, "valid": True}
