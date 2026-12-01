"""The list of sprites. Order here is the order in the atlas and the manifest."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Callable

from . import generic, signature


@dataclass(frozen=True)
class Landmark:
    id: str
    kind: str  # "signature" (one real place) or "generic" (a type for every other wonder)
    build: Callable
    footprint: int = 1  # nominal number of hexes the landmark covers on the map (1, 3 or 7)
    shadow_radius: float = 1.4  # ground shadow fades out between 75 % and 100 % of this radius (model units)
    max_aspect: float = 1.6  # sprite width is capped at max_aspect x height; wider models shrink instead
    spins: bool = False  # the builder takes `spin` (radians) and can render a rotation sequence (build.py --spin)


LANDMARKS: list[Landmark] = [
    Landmark("stephansdom", "signature", signature.stephansdom, shadow_radius=1.6),
    Landmark("riesenrad", "signature", signature.riesenrad, shadow_radius=1.3, spins=True),
    Landmark("hohensalzburg", "signature", signature.hohensalzburg, shadow_radius=1.6),
    Landmark("stift-melk", "signature", signature.stift_melk, shadow_radius=1.7),
    Landmark("erzberg", "signature", signature.erzberg, shadow_radius=1.5),
    Landmark("grossglockner", "signature", signature.grossglockner, footprint=3, shadow_radius=1.6),
    Landmark("castle", "generic", generic.castle),
    Landmark("abbey", "generic", generic.abbey),
    Landmark("waterfall", "generic", generic.waterfall),
    Landmark("peak", "generic", generic.peak),
    Landmark("lake", "generic", generic.lake),
    Landmark("mine", "generic", generic.mine),
    Landmark("dam", "generic", generic.dam),
    Landmark("old-town", "generic", generic.old_town),
    Landmark("zwentendorf", "signature", signature.zwentendorf, shadow_radius=1.5),
    Landmark("palace", "generic", generic.palace, shadow_radius=1.5),
    Landmark("pass-road", "generic", generic.pass_road, shadow_radius=1.5),
    Landmark("bridge", "generic", generic.bridge, shadow_radius=1.6),
    Landmark("cave", "generic", generic.cave, shadow_radius=1.5),
    Landmark("ski-jump", "generic", generic.ski_jump, shadow_radius=1.6),
]

BY_ID = {lm.id: lm for lm in LANDMARKS}
