import type { PlaceSummary } from '../core/release/map-view';
import type { AdminUnit, Corridor, MetricData } from '../core/release/release';
import {
  readCorridors,
  checkReleaseHash,
  type EdgeColumns,
} from '../core/release/release-validation';
import { closureImpact, validClosure } from './closure-impact';
import { kleinwalsertal } from './kleinwalsertal';
import { buildMovementGraph, reachability, townBetweenness } from './movement-graph';
import { strategyPlaces, strategyTowns, type StrategyFragments } from './strategy-data';
import type { Edition, StrategyJob, StrategyRequest, StrategyResponse } from './worker-messages';

function retryable<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined;
  return () =>
    (pending ??= load().catch((error: unknown) => {
      pending = undefined;
      throw error;
    }));
}

function openEdition(edition: Edition) {
  async function read<T>(path: string): Promise<T> {
    const url =
      '/releases/' +
      encodeURIComponent(edition.releaseId) +
      '/' +
      path.split('/').map(encodeURIComponent).join('/');
    const response = await fetch(url);
    if (!response.ok || response.headers.get('content-type')?.startsWith('text/html')) {
      throw new Error(path);
    }
    const bytes = await response.arrayBuffer();
    const hash = Object.hasOwn(edition.files, path) ? edition.files[path] : undefined;
    await checkReleaseHash(path, hash, bytes, edition.strictHashes);
    return JSON.parse(new TextDecoder().decode(bytes));
  }
  const optional = <T>(path: string) =>
    Object.hasOwn(edition.files, path) ? read<T>(path) : undefined;
  const loadUnits = retryable(async () => (await optional<AdminUnit[]>('admin/units.json')) ?? []);
  const loadFragments = () => optional<StrategyFragments>('tiles/fragments.json');
  const loadSummary = retryable(async () =>
    edition.placesPath ? read<PlaceSummary>(edition.placesPath) : undefined,
  );
  const corridorPath = 'edges/corridors.json';
  const loadGraph = retryable(async () => {
    const [terrain, passability, corridors] = await Promise.all([
      read<MetricData>('tiles/terrain.class.json'),
      read<MetricData>('tiles/terrain.passable.json'),
      optional<EdgeColumns<Corridor>>(corridorPath),
    ]);
    if (
      terrain.values.length !== edition.q.length ||
      passability.values.length !== edition.q.length
    ) {
      throw new Error('Rules column size');
    }
    return buildMovementGraph(
      edition.q,
      edition.r,
      terrain.values,
      passability.values,
      corridors ? readCorridors(corridors, edition.q.length, corridorPath) : [],
    );
  });
  const loadTowns = retryable(async () => {
    const [units, fragments, summary] = await Promise.all([
      loadUnits(),
      loadFragments(),
      loadSummary(),
    ]);
    const places = strategyPlaces(units, edition.countries, edition.q.length, fragments, summary);
    const towns = (includeFog: boolean) =>
      strategyTowns(units, places, edition.q.length, includeFog);
    return { places, domestic: towns(false), all: towns(true).chokepoints };
  });
  const loadValley = retryable(async () => {
    if (!edition.countries.some(({ iso }) => iso === 'AT')) return null;
    const [graph, units, summary] = await Promise.all([loadGraph(), loadUnits(), loadSummary()]);
    const fragments = summary ? undefined : await loadFragments();
    const places = strategyPlaces(units, edition.countries, edition.q.length, fragments, summary);
    return kleinwalsertal(graph, edition.country, units, places, fragments, summary);
  });

  return async (job: StrategyJob, id: number): Promise<[StrategyResponse, Transferable[]]> => {
    if (job.type === 'reach') {
      const [graph, valley] = await Promise.all([loadGraph(), loadValley().catch(() => null)]);
      const bands = reachability(graph, job.origin);
      const valleyNote = valley?.(job.origin, bands) ?? null;
      return [{ id, type: 'reach', bands, valleyNote }, [bands.buffer]];
    }

    const [graph, { places, domestic, all }] = await Promise.all([loadGraph(), loadTowns()]);
    if (job.type === 'chokepoints') {
      const started = performance.now();
      const towns = job.includeFog ? all : domestic.chokepoints;
      const scores = townBetweenness(
        graph,
        towns.map(({ tile }) => tile),
      );
      performance.measure('atlas:chokepoints', { start: started, end: performance.now() });
      const corridors = graph.corridor.slice();
      return [
        {
          id,
          type: 'chokepoints',
          scores,
          corridors,
          townCount: towns.filter(({ tile }) => graph.usable[tile]).length,
          fogTownCount: all.filter(({ full, tile }) => !full && graph.usable[tile]).length,
        },
        [scores.tiles.buffer, scores.edges.buffer, corridors.buffer],
      ];
    }

    const impact = validClosure(graph, job.closure)
      ? closureImpact(
          graph,
          job.closure,
          domestic.chokepoints,
          domestic.major,
          places.filter(({ full }) => full),
        )
      : null;
    return [{ id, type: 'closure', impact }, []];
  };
}

let run: ReturnType<typeof openEdition> | undefined;
addEventListener('message', async ({ data }: MessageEvent<StrategyRequest>) => {
  if (data.type === 'edition') {
    run = openEdition(data.edition);
    return;
  }
  try {
    if (!run) throw new Error('Missing edition');
    const [result, transfer] = await run(data, data.id);
    postMessage(result, { transfer });
  } catch {
    postMessage({ id: data.id, type: 'error' } satisfies StrategyResponse);
  }
});
