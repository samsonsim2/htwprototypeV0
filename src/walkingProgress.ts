type Point = { lat: number; lng: number };
export function projectWalkingProgress(route: Point[], position: [number, number]) {
  const scale = Math.cos(position[0] * Math.PI / 180);
  const xy = (p: Point) => [(p.lng - position[1]) * 111320 * scale, (p.lat - position[0]) * 111320];
  let total = 0, along = 0, closest = Infinity;
  for (let i = 1; i < route.length; i++) {
    const [ax, ay] = xy(route[i - 1]);
    const [bx, by] = xy(route[i]);
    const dx = bx - ax, dy = by - ay, length = Math.hypot(dx, dy);
    if (!length) continue;
    const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (length * length)));
    const distance = Math.hypot(ax + t * dx, ay + t * dy);
    if (distance < closest) { closest = distance; along = total + t * length; }
    total += length;
  }
  return { along, total, distance: closest, fraction: total ? along / total : 0 };
}

export function advanceWalkingProgress(previous: number, along: number, distance: number) {
  // Ignore off-route fixes and large GPS jumps. Backtracking never un-fills dots.
  return distance <= 35 && along <= previous + 100 ? Math.max(previous, along) : previous;
}
