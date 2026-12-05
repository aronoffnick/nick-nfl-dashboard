"""Regulated US books for Flyers. The parlay BOOKS list in prices.py is unchanged."""
from __future__ import annotations

import re

REGULATED = {
    "draftkings": "DraftKings",
    "fanduel": "FanDuel",
    "betmgm": "BetMGM",
    "caesars": "Caesars",
    "espnbet": "theScore Bet",
    "fanatics": "Fanatics",
    "betrivers": "BetRivers",
    "hardrockbet": "Hard Rock",
}

ALIASES = {
    "draftkings": "draftkings",
    "draftkingsportsbook": "draftkings",
    "fanduel": "fanduel",
    "betmgm": "betmgm",
    "mgm": "betmgm",
    "caesars": "caesars",
    "williamhill": "caesars",
    "espnbet": "espnbet",
    "thescorebet": "espnbet",
    "thescore": "espnbet",
    "fanatics": "fanatics",
    "betrivers": "betrivers",
    "hardrock": "hardrockbet",
    "hardrockbet": "hardrockbet",
}


def book_key(value) -> str | None:
    text = re.sub(r"[^a-z0-9]", "", str(value or "").lower())
    key = ALIASES.get(text)
    return key if key in REGULATED else None
