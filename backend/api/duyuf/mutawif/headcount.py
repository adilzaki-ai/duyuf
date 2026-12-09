"""Counting a group: the rules the Mutawif's page and the platform share.

The front end holds the same rules (frontend/src/domain/headcount.ts); both
are checked against sample/headcount_cases.json.
"""
from __future__ import annotations

import re

PLACES = ("bus", "hotel", "airport", "site", "other")
PLACE_EN = {"bus": "the bus", "hotel": "the hotel", "airport": "the airport", "site": "the site", "other": "the meeting point"}

# Who a count expects: everyone in the group who has not gone home.
GONE = ("departed",)

# What a Rafeeq card's QR code holds: a link ending in #rfq_<secret>, or the secret alone.
# The secret is URL-safe base64; the sample's cards add dots (rfq_sample.p-12.ur).
_CARD = re.compile(r"(?:^|[#/?=&\s])(rfq_[A-Za-z0-9_\-.]{4,120})(?:$|[\s&])")

# Who the incident feed names for a step the Mutawif took on their page.
ACTOR = "Mutawif {name}, on Duyuf"
GOING_NOTE = "Mutawif {name} is going to them."


def card_in(text: str) -> str | None:
    """The Rafeeq card secret in what the camera read, or None if it is not a Rafeeq card."""
    m = _CARD.search((text or "").strip())
    return m.group(1) if m else None


def tally(expected: list[str], marked: list[str]) -> dict:
    """Who is here and who is missing, keeping the group's order. Marks for people the
    count does not expect (moved to another group since) are not counted."""
    seen = set(marked)
    here = [p for p in expected if p in seen]
    return {"expected": len(expected), "here": len(here), "missing": [p for p in expected if p not in seen]}


def lost_description(place: str, note: str | None, mutawif: str, at: str) -> str:
    where = PLACE_EN[place] + (f" ({note})" if note else "")
    return f"Missing at the headcount at {where}. Counted by Mutawif {mutawif} at {at}."
