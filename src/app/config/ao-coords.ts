import {LatLng} from 'src/app/util/geo';

/**
 * Where each AO meets, keyed by its backblast name with everything but
 * letters and digits dropped. The workout list carries a street address and
 * a short maps link but no coordinates, so these were read off the AOs'
 * locations in F3 Nation (Dec 2026). An AO that isn't here just shows no
 * distance and no pin: Black Ops and 1st F move around.
 */
const AO_COORDS: Record<string, [number, number]> = {
  backyard: [43.58471, -116.4031],
  bellagio: [43.62485, -116.34904],
  blackcanyon: [43.87774, -116.49385],
  blackdiamond: [43.62313, -116.34785],
  bleach: [43.5975, -116.26239],
  camelsback: [43.63414, -116.2022],
  coop: [43.68773, -116.34913],
  darkstride: [43.63705, -116.43182],
  duckhunt: [43.5924, -116.69225],
  emmettgemisland: [43.87611, -116.50595],
  gem: [43.63529, -116.39567],
  goosedynasty: [43.57841, -116.2967],
  interceptor: [43.49023, -116.41449],
  ironmann: [43.66576, -116.2575],
  ironmountain: [43.65762, -116.6398],
  liberty: [43.61747, -116.19999],
  oldglory: [43.65512, -116.43217],
  otblibertypark: [43.55226, -116.56619],
  rafo: [43.75016, -116.45345],
  rebel: [43.55891, -116.34683],
  rise: [43.55641, -116.12835],
  sentinels: [43.68319, -116.48773],
  sundayruck: [43.69094, -116.35411],
  theedge: [44.00471, -116.91756],
  tower: [43.54394, -116.36746],
  warhorse: [43.61925, -116.55158],
};

/** Where an AO meets, by its backblast name; undefined when it isn't mapped. */
export function aoCoords(ao: string): LatLng|undefined {
  const hit = AO_COORDS[ao.toLowerCase().replace(/[^a-z0-9]/g, '')];
  return hit ? {lat: hit[0], lng: hit[1]} : undefined;
}
