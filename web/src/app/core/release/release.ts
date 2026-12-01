import type { WonderFeature } from './wonder-features';
import type { YieldTrace } from './yield-trace';
import type { ExplorerData } from './explorer-data';
import type { LineFiles } from './line-files';
import type { MapViewExtension, PlaceSummary } from './map-view';
import type { Bbox, CanonicalDirection, Point } from '../grid/grid';

export interface Label {
  de: string;
  en: string;
}
export interface ReleaseChoice {
  id: string;
  title: Label | string;
  target?: string;
}
export type TileRole = 'full' | 'fog';
export interface ReferenceArea {
  scope: TileRole;
  iso: string;
  date: string;
}
export type MetricValue = string | number | null;
export type ValueStatus = 'suppressed' | 'not_reported' | 'missing' | 'outside';
export const VALUE_STATUSES: ReadonlySet<string> = new Set<ValueStatus>([
  'suppressed',
  'not_reported',
  'missing',
  'outside',
]);
export type Palette = 'categorical' | 'sequential' | 'diverging';
export interface Category {
  code: string;
  label: Label;
  color: string;
}
export type MetricScale =
  | { type: 'categorical'; categories: Category[] }
  | { type: 'quantile' | 'linear'; breaks?: number[] };

export interface Metric {
  id: string;
  label: Label;
  unit: string;
  kind: 'extensive' | 'intensive' | 'categorical';
  comparability: 'EU' | 'NATIONAL';
  method: 'measured' | 'modelled' | 'rule';
  methodText: Label;
  referencePeriod: string;
  referencePeriodByArea?: ReferenceArea[];
  sources: string[];
  scale: MetricScale;
}

export interface MetricData {
  metric: string;
  values: MetricValue[];
  status?: Partial<Record<string, ValueStatus>>;
}

export interface Lens {
  id: string;
  label: Label;
  metric: string;
  palette: Palette;
  perCapitaOf?: string | null;
}

export interface Manifest {
  formatVersion: 1;
  releaseId: string;
  releaseRevision?: number;
  title: Label;
  grid: {
    id: string;
    crs: string;
    orientation: string;
    widthMeters: number;
    originX: number;
    originY: number;
  };
  facts: string;
  ruleset: string;
  audience: string;
  databaseLicence?: string;
  bbox: Bbox;
  countries: { iso: string; role: TileRole }[];
  defaultLens: string;
  files: Record<string, string>;
  sizes?: Record<string, number>;
  extensions?: { mapView?: MapViewExtension; relief?: { scheme: string; index: string } };
  inputs: { source: string; sha256: string }[];
  toolchain: Record<string, string>;
}

export interface TileIndex {
  count: number;
  q: Int32Array;
  r: Int32Array;
  country: (string | null)[];
  /** `null` exactly when `country` is `null` (tile mostly outside all known countries). */
  role: (TileRole | null)[];
  byKey: ReadonlyMap<string, number>;
}

export interface CountryShares {
  tile: number[];
  iso: string[];
  share: number[];
}

export interface LineFeature {
  name?: string | null;
  class: number;
  coords: Point[];
  previous?: Point;
}
export interface LineLayer {
  layer: string;
  features: LineFeature[];
}
interface EdgeAddress {
  tile: number;
  dir: CanonicalDirection;
}
export interface Crossing extends EdgeAddress {
  road: string | null;
  rail: boolean;
  tunnel: boolean;
  bridge: boolean;
  count: number;
}
export interface Corridor extends EdgeAddress {
  kind: 'road' | 'rail' | 'road+rail';
  cost: number;
}
export type MunicipalityStatus = 'statutory-city' | 'town' | 'market' | 'municipality';

export interface AdminUnit {
  id: string;
  iso: string;
  level: 'country' | 'state' | 'district' | 'municipality' | 'nuts3';
  code: string;
  name: string;
  status?: MunicipalityStatus;
  label?: Partial<Label>;
  parents: string[];
  centroid: Point;
  tile: number | null;
}
export interface Fragments {
  tile: number[];
  unit: string[];
  areaShare: number[];
  popWeight: number[];
  pop?: (number | null)[];
}
export interface Credit {
  source: string;
  name: string;
  licence: string;
  licenceUrl?: string;
  attribution: string;
  notices?: string[];
  changes?: string;
  url: string;
}

export interface UnescoFeature {
  id: string;
  qid: string;
  tile: number;
  name: Label;
  x: number;
  y: number;
}

export interface LakeFeature {
  tile: number;
  name: string;
  areaKm2: number;
}

export interface Release {
  manifest: Manifest;
  tiles: TileIndex;
  fogTiles: readonly boolean[];
  metrics: Metric[];
  explorer?: ExplorerData;
  metricsById: ReadonlyMap<string, Metric>;
  lenses: Lens[];
  lines: LineFiles;
  hasEdges: boolean;
  edges(): Promise<{ crossings: Crossing[] | null; corridors: Corridor[] }>;
  overviewFeatures?: { wonders: boolean; unesco: boolean };
  wonders?: readonly WonderFeature[];
  unesco?: ReadonlyMap<number, readonly UnescoFeature[]>;
  lakes?: ReadonlyMap<number, readonly LakeFeature[]>;
  lakeShapes?: readonly import('./lake-shapes').LakeShape[];
  units: AdminUnit[];
  fragments?: Fragments;
  loadFragments?(): Promise<Fragments | undefined>;
  placeSummary?: PlaceSummary;
  credits: Credit[];
  hasOsmAttribution?: boolean;
  loadCredits?(): Promise<Credit[]>;
  loadSupplement?(): Promise<Pick<Release, 'wonders' | 'unesco' | 'fogTiles'>>;
  metric(id: string): Promise<MetricData>;
  /**
   * The lineage of a yield pip column (`yield.<name>` → `yields/<name>.json`), when the manifest lists it.
   * Read on first use and cached; nothing is fetched at startup.
   */
  yieldTrace?(metric: string): Promise<YieldTrace>;
  /** The optional shaded relief extension; nothing is fetched until a layer asks for it. */
  relief?: ReliefSource;
}

/** Lazy access to `manifest.extensions.relief`. The relief module validates the index. */
export interface ReliefSource {
  /** `relief/index.json` (read once, on first use). */
  index(signal?: AbortSignal): Promise<unknown>;
  /** Whether the manifest lists a release path. */
  has(path: string): boolean;
  /** Encoded size of a listed path from `manifest.sizes`. */
  size(path: string): number | undefined;
  read(path: string, signal?: AbortSignal): Promise<ArrayBuffer>;
}
