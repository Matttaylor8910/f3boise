import {BreakdownData} from '../data/breakdown-data';

export type SceneId = 'count'|'ring'|'ridgeline'|'dawn'|'elements'|'roam'|
    'home'|'orbit'|'bestie'|'led'|'lineage'|'trophies'|'versus'|'finale'|
    'goal'|'encore';

export interface SceneDef {
  id: SceneId;
  /** Read out for the progress bar. */
  label: string;
  /** Left out of a man's story when this says no. Shown when absent. */
  available?: (data: BreakdownData) => boolean;
}

/** The story, in the order it is told. */
export const SCENES: SceneDef[] = [
  {id: 'count', label: 'Your posts'},
  {id: 'ring', label: 'Your year'},
  {id: 'ridgeline', label: 'Your rhythm'},
  {id: 'dawn', label: 'Before the sun'},
  {id: 'elements', label: 'The weather', available: data => !!data.weather},
  {id: 'roam', label: 'Where you posted'},
  {id: 'home', label: 'Your home AO'},
  {
    id: 'orbit',
    label: 'The men you posted with',
    available: data => data.crew.top.length >= 3,
  },
  {id: 'bestie', label: 'Your bestie', available: data => data.crew.bestieClear},
  {id: 'led', label: 'Leading'},
  {
    id: 'lineage',
    label: 'Your F3 family',
    available: data => data.lineage.ancestors.length > 0 ||
        data.lineage.recruits.length > 0 || !!data.lineage.origin,
  },
  {id: 'trophies', label: 'Your trophies'},
  {id: 'versus', label: 'This year and last'},
  {id: 'finale', label: 'Your year, in one card'},
  {id: 'goal', label: 'Next year'},
  {id: 'encore', label: 'One more thing'},
];
