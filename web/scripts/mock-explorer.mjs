/** Build aligned Explorer columns from the generated mock fragments. */
export function mockExplorer(units, districts, fragments, metrics, columns, tileArea) {
  const catalog = { levels: [], columns: [] };
  const files = { 'explorer/catalog.json': catalog };
  const metricDefs = new Map(metrics.map((metric) => [metric.id, metric]));
  const label = (de, en) => ({ de, en });
  const tileValues = (id, tile) => columns.get(id).values[tile];
  const stats = (members) => {
    const tiles = new Map();
    const terrain = new Map();
    let area = 0;
    let pop = 0;
    let gdp = 0;
    let built = 0;
    let builtArea = 0;
    let elev = 0;
    let elevArea = 0;
    for (const [row, tile] of fragments.tile.entries()) {
      if (!members.has(fragments.unit[row])) continue;
      const share = fragments.areaShare[row];
      const weight = fragments.popWeight[row];
      const people = (tileValues('pop.total', tile) ?? 0) * weight;
      const builtShare = tileValues('built.share', tile);
      const elevation = tileValues('elev.mean', tile);
      const code = tileValues('terrain.class', tile);
      tiles.set(tile, (tiles.get(tile) ?? 0) + people);
      terrain.set(code, (terrain.get(code) ?? 0) + share);
      area += share * tileArea;
      pop += people;
      gdp += (tileValues('gdp.total', tile) ?? 0) * weight;
      if (builtShare !== null) {
        built += builtShare * share;
        builtArea += share;
      }
      if (elevation !== null) {
        elev += elevation * share;
        elevArea += share;
      }
    }
    const values = {
      'pop.total': Math.round(pop),
      'pop.density': Number((pop / area).toFixed(1)),
      'area.km2': Number(area.toFixed(2)),
      'gdp.total': Number(gdp.toFixed(2)),
      'built.share': builtArea ? Number((built / builtArea).toFixed(4)) : null,
      'elev.mean': elevArea ? Number((elev / elevArea).toFixed(1)) : null,
      'terrain.dominant':
        [...terrain].sort(([a, x], [b, y]) => y - x || a.localeCompare(b))[0]?.[0] ?? null,
    };
    return {
      tiles: [...tiles.keys()].sort((a, b) => a - b),
      labelTile: [...tiles].sort(([a, x], [b, y]) => y - x || a - b)[0][0],
      values,
    };
  };

  const definitions = [
    ['pop.total', 'pop.total', 'sum'],
    ['pop.density', 'pop.density', 'area-mean'],
    ['area.km2', null, 'sum'],
    ['gdp.total', 'gdp.total', 'sum'],
    ['built.share', 'built.share', 'area-mean'],
    ['elev.mean', 'elev.mean', 'area-mean'],
    ['terrain.dominant', 'terrain.class', 'dominant'],
  ];
  for (const [level, title, entries] of [
    ['municipality', label('Gemeinden', 'Municipalities'), units],
    ['district', label('Bezirke', 'Districts'), districts],
  ]) {
    const rows = [...entries]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((unit) => ({
        ...unit,
        ...stats(
          new Set(
            level === 'municipality'
              ? [unit.id]
              : units.filter((member) => member.parents.includes(unit.id)).map(({ id }) => id),
          ),
        ),
      }));
    const prefix = `explorer/${level}/`;
    catalog.levels.push({ id: level, label: title, count: rows.length });
    files[prefix + 'units.json'] = Object.fromEntries(
      ['id', 'name', 'parents', 'tiles', 'labelTile'].map((key) => [
        key,
        rows.map((row) => row[key]),
      ]),
    );
    for (const [id, metric, aggregation] of definitions) {
      const {
        label: title,
        unit,
        kind,
        method,
        sources,
      } = metricDefs.get(metric) ?? {
        label: label('Fläche', 'Area'),
        unit: 'km²',
        kind: 'extensive',
        method: 'measured',
        sources: ['synthetic'],
      };
      const observation = level === 'municipality' && id === 'pop.total';
      catalog.columns.push({
        id,
        level,
        label:
          id === 'terrain.dominant' ? label('Vorherrschendes Gelände', 'Dominant terrain') : title,
        unit: kind === 'categorical' ? 'class' : unit,
        kind,
        method: observation ? 'measured' : method,
        aggregation: observation ? 'observation' : aggregation,
        sources,
      });
      const values = rows.map((row) => row.values[id]);
      files[prefix + id + '.json'] = {
        column: id,
        level,
        values,
        status: Object.fromEntries(
          values.flatMap((value, i) => (value === null ? [[i, 'missing']] : [])),
        ),
      };
    }
  }
  return files;
}
