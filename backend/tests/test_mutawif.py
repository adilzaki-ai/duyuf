"""The Mutawif: their page, their badge, headcounts from Rafeeq cards, and calls for help from their pilgrims."""
from __future__ import annotations

import json
import pathlib

import psycopg
import pytest

from conftest import as_op
from test_arrivals import _group, _pilgrims

from duyuf.core.db import tenant_session
from duyuf.mutawif.headcount import GOING_NOTE, card_in, tally

CASES = pathlib.Path(__file__).resolve().parents[2] / "sample/headcount_cases.json"


def test_the_shared_cases():
    d = json.loads(CASES.read_text())
    for c in d["cards"]:
        assert card_in(c["text"]) == c["card"], c["text"]
    for c in d["tallies"]:
        t = tally(c["expected"], c["marked"])
        assert (t["here"], t["missing"]) == (c["here"], c["missing"])


def _mutawif(client, slug, name="Abdullah Ghamdi", phone="+966 50 111 2233", **kw):
    r = client.post("/v1/mutawifs", headers=as_op(slug), json={"name": name, "phone": phone, "languages": ["ur"], **kw})
    assert r.status_code == 201, r.text
    return r.json()


def _guide(client, slug, gid, mid):
    r = client.patch(f"/v1/groups/{gid}", headers=as_op(slug), json={"mutawif_id": mid})
    assert r.status_code == 200, r.text
    return r.json()


def _link(client, slug, mid):
    r = client.post(f"/v1/mutawifs/{mid}/link", headers=as_op(slug))
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}


def _card(client, slug, pid):
    r = client.post(f"/v1/pilgrims/{pid}/rafeeq", headers=as_op(slug), json={})
    assert r.status_code == 201, r.text
    return r.json()["token"]


def _setup(client, slug, n=4):
    g = _group(client, slug, code="U-PK-0101")
    people = _pilgrims(client, slug, g["id"], n)
    m = _mutawif(client, slug)
    g = _guide(client, slug, g["id"], m["id"])
    return g, people, m


def test_the_link_opens_their_groups_and_nothing_else(client, op_a, op_b):
    g, people, m = _setup(client, op_a)
    assert g["mutawif_name"] == "Abdullah Ghamdi"
    other = _group(client, op_a, code="U-PK-0102")
    _pilgrims(client, op_a, other["id"], 2, start=50)
    link = _link(client, op_a, m["id"])
    page = client.get("/v1/mutawif/me", headers=link).json()
    assert [x["code"] for x in page["groups"]] == ["U-PK-0101"]
    assert len(page["groups"][0]["pilgrims"]) == 4
    # a group that is not theirs cannot be counted
    assert client.post("/v1/mutawif/headcounts", headers=link,
                       json={"group_id": other["id"], "place": "bus"}).status_code == 404
    # the link is not a staff key, and a staff route refuses it
    assert client.get("/v1/groups", headers=link).status_code == 401
    # a new link stops the old one
    newer = _link(client, op_a, m["id"])
    assert client.get("/v1/mutawif/me", headers=link).status_code == 401
    assert client.get("/v1/mutawif/me", headers=newer).status_code == 200
    # another operator neither sees them nor can name them on its own group
    assert client.get("/v1/mutawifs", headers=as_op(op_b)).json()["mutawifs"] == []
    theirs = _group(client, op_b, code="U-PK-0909")
    assert client.patch(f"/v1/groups/{theirs['id']}", headers=as_op(op_b),
                        json={"mutawif_id": m["id"]}).status_code in (404, 409, 422)
    # switched off: link and badge stop at once
    client.post(f"/v1/mutawifs/{m['id']}/card", headers=as_op(op_a))
    off = client.patch(f"/v1/mutawifs/{m['id']}", headers=as_op(op_a), json={"active": False}).json()
    assert off["link_issued_at"] is None and off["card_issued_at"] is None
    assert client.get("/v1/mutawif/me", headers=newer).status_code == 401


def test_the_badge_says_whose_it_is_and_no_more(client, op_a):
    g, _, m = _setup(client, op_a)
    code = client.post(f"/v1/mutawifs/{m['id']}/card", headers=as_op(op_a)).json()["code"]
    assert code.startswith("mv_")
    seen = client.get("/v1/mutawif/badge", headers={"Authorization": f"Bearer {code}"}).json()
    assert seen["valid"] and seen["name"] == "Abdullah Ghamdi"
    assert [x["code"] for x in seen["groups"]] == ["U-PK-0101"]
    assert "phone" not in seen and "pilgrims" not in json.dumps(seen)
    # the badge does not open the page
    assert client.get("/v1/mutawif/me", headers={"Authorization": f"Bearer {code}"}).status_code == 401
    # a reprint stops the old badge
    client.post(f"/v1/mutawifs/{m['id']}/card", headers=as_op(op_a))
    assert client.get("/v1/mutawif/badge", headers={"Authorization": f"Bearer {code}"}).status_code == 401


def test_a_headcount_from_cards_and_names_reports_the_missing(client, op_a):
    g, people, m = _setup(client, op_a)
    link = _link(client, op_a, m["id"])
    cards = [_card(client, op_a, p["id"]) for p in people]
    page = client.post("/v1/mutawif/headcounts", headers=link,
                       json={"group_id": g["id"], "place": "bus", "note": "Quba Mosque"}).json()
    h = page["groups"][0]["headcount"]
    assert h["expected"] == 4 and h["marks"] == []
    # starting again carries on with the same count
    again = client.post("/v1/mutawif/headcounts", headers=link, json={"group_id": g["id"], "place": "hotel"}).json()
    assert again["groups"][0]["headcount"]["id"] == h["id"]

    url = f"https://duyuf.example/r#{cards[0]}"
    r = client.post(f"/v1/mutawif/headcounts/{h['id']}/scan", headers=link, json={"text": url}).json()
    assert r["scanned"]["id"] == people[0]["id"] and not r["scanned"]["already"]
    assert client.post(f"/v1/mutawif/headcounts/{h['id']}/scan", headers=link,
                       json={"text": cards[0]}).json()["scanned"]["already"]
    assert client.post(f"/v1/mutawif/headcounts/{h['id']}/scan", headers=link,
                       json={"text": "https://example.com"}).status_code == 422
    # a stopped card is not counted: their name is tapped instead
    client.delete(f"/v1/pilgrims/{people[1]['id']}/rafeeq", headers=as_op(op_a))
    assert client.post(f"/v1/mutawif/headcounts/{h['id']}/scan", headers=link,
                       json={"text": cards[1]}).status_code == 404
    client.post(f"/v1/mutawif/headcounts/{h['id']}/mark", headers=link, json={"pilgrim_id": people[1]["id"]})
    # tapped by mistake, and taken back
    client.post(f"/v1/mutawif/headcounts/{h['id']}/mark", headers=link, json={"pilgrim_id": people[2]["id"]})
    page = client.post(f"/v1/mutawif/headcounts/{h['id']}/mark", headers=link,
                       json={"pilgrim_id": people[2]["id"], "here": False}).json()
    assert {x["pilgrim_id"]: x["how"] for x in page["groups"][0]["headcount"]["marks"]} == {
        people[0]["id"]: "scan", people[1]["id"]: "tap"}

    # someone from another group of the same operator
    other = _group(client, op_a, code="U-PK-0103")
    stranger = _pilgrims(client, op_a, other["id"], 1, start=70)[0]
    r = client.post(f"/v1/mutawif/headcounts/{h['id']}/scan", headers=link,
                    json={"text": _card(client, op_a, stranger["id"])})
    assert r.status_code == 409 and "U-PK-0103" in r.json()["detail"]

    # the staff screen sees it going, then the two missing reported as lost
    seen = client.get(f"/v1/groups/{g['id']}/headcounts", headers=as_op(op_a)).json()["headcounts"][0]
    assert seen["here"] == 2 and seen["finished_at"] is None and len(seen["missing"]) == 2
    done = client.post(f"/v1/mutawif/headcounts/{h['id']}/finish", headers=link, json={"report_missing": True}).json()
    assert (done["reported"], done["missing"]) == (2, 2)
    lost = client.get("/v1/incidents", headers=as_op(op_a), params={"kind": "lost"}).json()["items"]
    mine = [i for i in lost if i["group_id"] == g["id"]]
    assert len(mine) == 2 and all(i["priority"] == "urgent" for i in mine)
    assert all(i["reported_by"] == "Mutawif Abdullah Ghamdi, on Duyuf" for i in mine)
    assert "Quba Mosque" in mine[0]["description"]
    assert client.post(f"/v1/mutawif/headcounts/{h['id']}/mark", headers=link,
                       json={"pilgrim_id": people[3]["id"]}).status_code == 409
    # counting again does not report the same people twice while they are still being looked for
    h2 = client.post("/v1/mutawif/headcounts", headers=link,
                     json={"group_id": g["id"], "place": "hotel"}).json()["groups"][0]["headcount"]
    again = client.post(f"/v1/mutawif/headcounts/{h2['id']}/finish", headers=link, json={"report_missing": True}).json()
    assert (again["reported"], again["missing"]) == (2, 4)
    last = client.get(f"/v1/groups/{g['id']}/headcounts", headers=as_op(op_a)).json()["headcounts"]
    assert [x["place"] for x in last] == ["hotel", "bus"] and last[1]["reported"] == 2


def test_their_pilgrims_calls_reach_them_and_they_say_they_are_going(client, op_a):
    g, people, m = _setup(client, op_a)
    link = _link(client, op_a, m["id"])
    card = {"Authorization": f"Bearer {_card(client, op_a, people[0]['id'])}"}
    call = client.post("/v1/rafeeq/help", headers=card, json={"kind": "sos"}).json()["call"]
    # someone else's pilgrim, in a group with no Mutawif
    other = _group(client, op_a, code="U-PK-0104")
    stranger = _pilgrims(client, op_a, other["id"], 1, start=80)[0]
    client.post("/v1/rafeeq/help", headers={"Authorization": f"Bearer {_card(client, op_a, stranger['id'])}"},
                json={"kind": "lost"})
    alerts = client.get("/v1/mutawif/me", headers=link).json()["alerts"]
    assert [(a["id"], a["kind"], a["going"]) for a in alerts] == [(call, "sos", False)]
    for _ in range(2):
        alerts = client.post(f"/v1/mutawif/alerts/{call}/going", headers=link).json()["alerts"]
    assert alerts[0]["going"]
    events = client.get(f"/v1/incidents/{call}", headers=as_op(op_a)).json()["history"]
    assert [e["note"] for e in events].count(GOING_NOTE.format(name="Abdullah Ghamdi")) == 1


def test_the_app_role_cannot_read_the_secrets(op_a):
    from duyuf.core.db import owner_session
    with owner_session() as conn:
        tid = conn.execute("SELECT id::text FROM tenant WHERE slug = %s", (op_a,)).fetchone()["id"]
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        with tenant_session(tid) as conn:
            conn.execute("SELECT link_hash FROM mutawif").fetchall()
