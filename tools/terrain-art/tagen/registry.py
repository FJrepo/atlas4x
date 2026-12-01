"""The cells, in atlas order. The order and ids must match `web/src/app/map/terrain-art.ts` (cellKey)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Callable

from . import base, industry, regional, settlements, trees

TERRAIN_CLASSES = ("water", "glacier", "mountains", "hills", "valley", "plains", "grassland")
BASE_VARIANTS = 3
TREE_LEVELS = 3
TREE_VARIANTS = 2
SETTLEMENT_LEVELS = 3
SETTLEMENT_VARIANTS = 3
# Atlas groups: one texture per group and tier, so the renderer can pick each group's resolution on its own.
GROUP_OF_CLASS = {"water": "ground", "valley": "ground", "plains": "ground", "grassland": "ground",
                  "glacier": "relief", "mountains": "relief", "hills": "relief"}


@dataclass(frozen=True)
class CellSpec:
    id: str
    group: str
    seed: int
    build: Callable


def _cells() -> list[CellSpec]:
    out = []
    for ci, terrain in enumerate(TERRAIN_CLASSES):
        for v in range(BASE_VARIANTS):
            out.append(CellSpec(f"{terrain}-{v}", GROUP_OF_CLASS[terrain], 100 + ci * 10 + v,
                                lambda C, t=terrain, v=v: base.BUILDERS[t](C, v)))
    for kind in ("conifer", "broadleaf"):
        for level in range(1, TREE_LEVELS + 1):
            for v in range(TREE_VARIANTS):
                out.append(CellSpec(f"{kind}-{level}-{v}", "trees", 200 + level * 10 + v,
                                    lambda C, k=kind, lv=level, v=v: trees.woods(C, k, lv, v)))
    for level in range(1, SETTLEMENT_LEVELS + 1):
        for v in range(SETTLEMENT_VARIANTS):
            out.append(CellSpec(f"settlement-{level}-{v}", "settlements", 300 + level * 10 + v,
                                lambda C, lv=level, v=v: settlements.BUILDERS[(lv, v)](C)))
    for key, build in {**regional.REGIONAL, **industry.INDUSTRY}.items():
        out.append(CellSpec(key, "settlements", 927, build))
    return out


CELLS: list[CellSpec] = _cells()
BY_ID = {c.id: c for c in CELLS}
GROUPS = ("ground", "relief", "trees", "settlements")
