import type { LocationPin } from './config';

// Each leg ends at the actual configured listening stop. Intermediate points
// follow the footpaths visible in the supplied OSM screenshots. These are a
// manual map trace, not geometry downloaded from OSM or a surveyed route.
type Coordinate = [number, number];
const WALKING_LEGS: { from: string; to: string; via: Coordinate[] }[] = [
  { from: 'pin-9', to: 'pin-10', via: [
    // Underpass, then the west-side pavement south to the fig tree.
    [1.34649, 103.83873], [1.34651, 103.83849],
    [1.34654, 103.83822], [1.34657, 103.83798],
    [1.34642, 103.83796], [1.34624, 103.83796],
    [1.34605, 103.83794],
  ] },
  { from: 'pin-10', to: 'pin-11', via: [
    // Trail entrance bends west, following the mapped path, not the water.
    [1.34591, 103.83778], [1.34593, 103.83759],
    [1.34593, 103.83739], [1.34590, 103.83720],
    [1.34585, 103.83704], [1.34578, 103.83688],
    [1.34570, 103.83673],
  ] },
  { from: 'pin-11', to: 'pin-11b', via: [
    [1.34558, 103.83648], [1.34553, 103.83641],
    [1.34546, 103.83636], [1.34540, 103.83632],
    [1.34535, 103.83624], [1.34531, 103.83612],
    [1.34528, 103.83599], [1.34525, 103.83586],
    [1.34522, 103.83573],
  ] },
  { from: 'pin-11b', to: 'pin-12', via: [
    // Reservoir-edge path around Paddle Lodge.
    [1.34516, 103.83549], [1.34512, 103.83537],
    [1.34508, 103.83525], [1.34504, 103.83514],
    [1.34500, 103.83505], [1.34495, 103.83499],
    [1.34489, 103.83496], [1.34483, 103.83497],
    [1.34476, 103.83500], [1.34468, 103.83504],
    [1.34459, 103.83509], [1.34448, 103.83515],
    [1.34436, 103.83522], [1.34424, 103.83528],
    [1.34412, 103.83534], [1.34400, 103.83539],
    [1.34390, 103.83542],
  ] },
  { from: 'pin-12', to: 'pin-12b', via: [
    // Continue south on the shore path to the end-of-walk stop.
    [1.34365, 103.83543], [1.34349, 103.83539],
    [1.34333, 103.83533], [1.34318, 103.83525],
    [1.34302, 103.83515], [1.34286, 103.83508],
    [1.34269, 103.83504],
  ] },
  { from: 'pin-12b', to: 'pin-13', via: [
    // Park-side approach, overhead bridge, then hospital-side pavement.
    [1.34238, 103.83513], [1.34225, 103.83529],
    [1.34212, 103.83548], [1.34200, 103.83568],
    [1.34191, 103.83588], [1.34183, 103.83601],
    [1.34179, 103.83602], [1.34174, 103.83608],
    [1.34163, 103.83616], [1.34151, 103.83624],
    [1.34139, 103.83632], [1.34127, 103.83640],
    [1.34120, 103.83647], [1.34122, 103.83656],
  ] },
];

export function macritchieWalkingRoute(pins: LocationPin[]): LocationPin[] {
  const result: LocationPin[] = [];
  for (const leg of WALKING_LEGS) {
    const from = pins.find(pin => pin.id === leg.from);
    const to = pins.find(pin => pin.id === leg.to);
    if (!from || !to) return [];
    if (!result.length) result.push({ ...from });
    for (const [index, [lat, lng]] of leg.via.entries()) {
      result.push({ ...from, id: `walking-path-${leg.from}-${index}`, name: 'MacRitchie footpath', lat, lng, radius: 0 });
    }
    result.push({ ...to });
  }
  return result;
}
