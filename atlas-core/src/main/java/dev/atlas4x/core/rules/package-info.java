/**
 * Ruleset logic (ruleset 0.x, docs/ruleset.md): facts → game view. Pure, deterministic and framework-free; the
 * parameters come from {@code rulesets/<name>/ruleset.yaml}, which {@code atlas derive} parses into the records here.
 *
 * <ul>
 *   <li>{@link dev.atlas4x.core.rules.TerrainClassifier}: tile facts → {@link dev.atlas4x.core.rules.TerrainClass}
 *       by area shares (valley floor, steep, glacier, water) and, for narrow valleys, the neighbours' floors;</li>
 *   <li>{@link dev.atlas4x.core.rules.CorridorRules}: road/rail crossings of an edge → corridor kind and cost;</li>
 *   <li>{@link dev.atlas4x.core.rules.Passability}: passable tiles and edges, connected components.</li>
 * </ul>
 */
package dev.atlas4x.core.rules;
