export type Wildlife = 'Mynah-v5' | 'Monitor' | 'Five-v2';

export function wildlifeAt(stop: string | undefined, boarded: boolean, continued: boolean):
  {kind: Wildlife; label: string} | null {
  if (stop === 'pin-1' && !boarded) return {kind:'Mynah-v5', label:'Meet the mynah in AR'};
  if (continued) return null;
  if (stop === 'pin-11') return {kind:'Monitor', label:'See the water monitor in AR'};
  if (stop === 'pin-12') return {kind:'Five-v2', label:'Explore the $5 note in AR'};
  return null;
}
