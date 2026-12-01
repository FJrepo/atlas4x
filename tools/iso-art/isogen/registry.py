"""The figures in atlas order: key, group, builder, default accent and accessible labels (DE/EN).

Keys are the manifest keys (lowercase, hyphenated, `<group>-<category>`). New figures go at the end of their
group; the web app looks figures up by key, never by position.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Callable

from . import figkit as k
from .figkit import Fig, Person

# Group accents from the night-atlas tokens (web/src/styles.scss, night theme). Origins use one accent per figure.
GROUPS = {
    "occupation": {"accent": "#6fd3c1", "de": "Beruf", "en": "Occupation"},
    "generation": {"accent": "#ff8a7a", "de": "Generationen", "en": "Generations"},
    "education": {"accent": "#ffd166", "de": "Bildung", "en": "Education"},
    "commute": {"accent": "#5aa6e0", "de": "Pendeln", "en": "Commuting"},
    "origin": {"accent": None, "de": "Herkunft", "en": "Origin"},
}


@dataclass(frozen=True)
class Figure:
    key: str
    group: str
    build: Callable[[Fig], None]
    de: str
    en: str
    accent: str | None = None  # default: the group accent
    shadow_radius: float = 0.5  # ground distance (world units) where the contact shadow has faded out

    @property
    def colour(self) -> str:
        return self.accent or GROUPS[self.group]["accent"]


# ---------------------------------------------------------------------------------------------------------------
# Occupation groups


def agriculture(F: Fig):
    P = Person(F, hand_r=(0.33, -0.06, 0.82), elbow_r=(0.32, 0.02, 0.92))
    k.brim_hat(P)
    k.pitchfork(P)


def industry(F: Fig):
    P = Person(F, hand_l=(-0.24, -0.27, 0.88), hand_r=(0.24, -0.27, 0.88),
               elbow_l=(-0.30, -0.06, 0.88), elbow_r=(0.30, -0.06, 0.88))
    k.flat_cap(P)
    k.gear(P)


def construction(F: Fig):
    P = Person(F, hand_r=(0.33, -0.06, 0.88), elbow_r=(0.33, 0.02, 0.94))
    k.hard_hat(P)
    k.shovel(P)


def trade_transport(F: Fig):
    P = Person(F, hair="ponytail", hand_l=(-0.25, -0.3, 0.76), hand_r=(0.25, -0.3, 0.76),
               elbow_l=(-0.29, -0.08, 0.85), elbow_r=(0.29, -0.08, 0.85))
    k.parcel(P)


def hospitality(F: Fig):
    P = Person(F, hand_r=(0.40, -0.10, 1.42), elbow_r=(0.40, -0.02, 1.02), hand_l=(-0.32, -0.12, 0.82),
               elbow_l=(-0.32, 0.0, 0.90))
    k.bow_tie(P)
    k.tray(P)
    k.towel(P)


def office_finance(F: Fig):
    P = Person(F, hair="bob", hand_r=(0.31, -0.02, 0.70))
    k.neck_tie(P)
    k.briefcase(P)


def public_services(F: Fig):
    P = Person(F, hair="bun", hand_l=(-0.20, -0.32, 0.82), hand_r=(0.20, -0.32, 0.82),
               elbow_l=(-0.29, -0.10, 0.88), elbow_r=(0.29, -0.10, 0.88))
    k.open_book(P)


def occupation_other(F: Fig):
    Person(F)


# ---------------------------------------------------------------------------------------------------------------
# Generations


def child(F: Fig):
    Person(F, scale=0.66, head_r=0.29, hair="pigtails", hand_r=(0.36, -0.08, 1.24), elbow_r=(0.38, 0.0, 0.98))


def young_adult(F: Fig):
    P = Person(F, scale=0.97, slim=0.9, hair="short", hand_l=(-0.12, -0.30, 0.86), elbow_l=(-0.30, -0.08, 0.80))
    k.headphones(P)
    k.phone(P)


def adult(F: Fig):
    P = Person(F, scale=1.0, shoulder=0.26, hair="bob", hand_r=(0.36, -0.06, 0.70))
    k.shoulder_bag(P)


def senior(F: Fig):
    P = Person(F, scale=0.93, lean=-10.0, hair="grey", hair_colour=k.LIGHT, hand_r=(0.36, -0.20, 0.62),
               elbow_r=(0.36, -0.08, 0.86))
    k.walking_stick(P)


# ---------------------------------------------------------------------------------------------------------------
# Education (the person stands on 1-5 books: the level)


def compulsory(F: Fig):
    lift = k.book_stack(F, 1)
    P = Person(F, scale=0.74, head_r=0.25, hair="short", lift=lift)
    k.backpack(P)


def apprenticeship(F: Fig):
    lift = k.book_stack(F, 2)
    P = Person(F, scale=0.92, hair="short", hand_r=(0.36, -0.10, 1.04), elbow_r=(0.36, 0.0, 0.90), lift=lift)
    k.flat_cap(P)
    k.wrench(P)


def bms(F: Fig):
    lift = k.book_stack(F, 3)
    P = Person(F, scale=0.94, hair="ponytail", hand_l=(-0.30, -0.10, 0.84), elbow_l=(-0.32, 0.04, 0.90), lift=lift)
    k.folder(P)


def matura(F: Fig):
    lift = k.book_stack(F, 4)
    P = Person(F, scale=0.95, hair="short", hand_r=(0.36, -0.10, 1.52), elbow_r=(0.38, -0.02, 1.28), lift=lift)
    k.scroll(P)


def university(F: Fig):
    lift = k.book_stack(F, 5)
    P = Person(F, scale=0.95, gown=True, hair="bob", hand_r=(0.30, -0.12, 0.82), elbow_r=(0.33, 0.0, 0.90),
               lift=lift)
    k.mortarboard(P)
    k.scroll(P)


# ---------------------------------------------------------------------------------------------------------------
# Origins (a person with more luggage the further away the origin)


def origin_austria(F: Fig):
    Person(F, hair="short", hand_r=(0.58, -0.10, 1.66), elbow_r=(0.46, -0.02, 1.30))


def origin_eu(F: Fig):
    P = Person(F, hair="bob", hand_r=(0.30, -0.02, 0.70))
    k.suitcase(P, "s")


def origin_europe(F: Fig):
    P = Person(F, hair="short", hand_r=(0.30, -0.02, 0.72))
    k.suitcase(P, "m")


def origin_world(F: Fig):
    P = Person(F, hair="bun", hand_r=(0.30, -0.02, 0.76))
    k.backpack(P, big=True)
    k.suitcase(P, "l")


FIGURES: list[Figure] = [
    Figure("occupation-agriculture", "occupation", agriculture,
           "Land- und Forstwirtschaft", "Agriculture and forestry"),
    Figure("occupation-industry", "occupation", industry, "Industrie und Gewerbe", "Industry and manufacturing"),
    Figure("occupation-construction", "occupation", construction, "Bau", "Construction"),
    Figure("occupation-trade-transport", "occupation", trade_transport, "Handel und Verkehr", "Trade and transport"),
    Figure("occupation-hospitality", "occupation", hospitality, "Beherbergung und Gastronomie",
           "Accommodation and food services"),
    Figure("occupation-office-finance", "occupation", office_finance, "Büro, Finanzen und Dienstleistungen",
           "Office, finance and business services"),
    Figure("occupation-public-services", "occupation", public_services,
           "Öffentliche Dienste, Bildung und Gesundheit", "Public services, education and health"),
    Figure("occupation-other", "occupation", occupation_other, "Sonstige Berufe", "Other occupations"),
    # labels without age bands: the bands belong to the data, which the web app states next to the row
    Figure("generation-child", "generation", child, "Kinder", "Children"),
    Figure("generation-young-adult", "generation", young_adult, "Junge Erwachsene", "Young adults"),
    Figure("generation-adult", "generation", adult, "Erwachsene", "Adults"),
    Figure("generation-senior", "generation", senior, "Ältere Menschen", "Older people"),
    Figure("education-compulsory", "education", compulsory, "Pflichtschule", "Compulsory schooling"),
    Figure("education-apprenticeship", "education", apprenticeship, "Lehrabschluss", "Apprenticeship"),
    Figure("education-bms", "education", bms, "Berufsbildende mittlere Schule (BMS)",
           "Intermediate vocational school (BMS)"),
    Figure("education-matura", "education", matura, "Matura (AHS, BHS)", "Matura (upper secondary, AHS or BHS)"),
    Figure("education-university", "education", university, "Hochschulabschluss", "University or college degree"),
    Figure("commute-same-municipality", "commute", k.house, "Arbeitet in der Wohngemeinde",
           "Works in the home municipality", shadow_radius=0.9),
    Figure("commute-neighbouring-municipality", "commute", k.bicycle, "Pendelt in eine Nachbargemeinde",
           "Commutes to a neighbouring municipality", shadow_radius=0.9),
    Figure("commute-same-state", "commute", k.car, "Pendelt innerhalb des Bundeslandes",
           "Commutes within the same state", shadow_radius=1.0),
    Figure("commute-other-state", "commute", k.train, "Pendelt in ein anderes Bundesland",
           "Commutes to another state", shadow_radius=1.4),
    Figure("commute-abroad", "commute", k.plane, "Pendelt ins Ausland", "Commutes abroad", shadow_radius=1.5),
    # "origin" stays neutral between country of birth and citizenship: the web app names the data's definition
    Figure("origin-austria", "origin", origin_austria, "Herkunft: Österreich", "Origin: Austria", accent="#8cf0b6"),
    Figure("origin-eu-efta", "origin", origin_eu, "Herkunft: EU oder EFTA", "Origin: EU or EFTA", accent="#5aa6e0"),
    Figure("origin-other-europe", "origin", origin_europe, "Herkunft: übriges Europa", "Origin: rest of Europe",
           accent="#d8b45a"),
    Figure("origin-outside-europe", "origin", origin_world, "Herkunft: außerhalb Europas", "Origin: outside Europe",
           accent="#ff8a7a"),
]

BY_KEY = {f.key: f for f in FIGURES}
assert len(BY_KEY) == len(FIGURES), "duplicate figure keys"
