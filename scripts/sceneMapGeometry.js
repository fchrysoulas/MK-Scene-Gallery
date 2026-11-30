export function normalizeSceneMapDirection(value) {
  if (!value || typeof value !== "object") return null;
  const { x, y } = value;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const length = Math.hypot(x, y);
  return Number.isFinite(length) && length > 0 ? { x: x / length, y: y / length } : null;
}

// Intersect a ray from a rectangle's center with its boundary, preserving angle.
export function getSceneMapBoundaryPoint(rect, direction) {
  const vector = normalizeSceneMapDirection(direction);
  if (!vector || !(rect.width > 0) || !(rect.height > 0)) return null;
  const distance = Math.min(
    vector.x ? rect.width / (2 * Math.abs(vector.x)) : Infinity,
    vector.y ? rect.height / (2 * Math.abs(vector.y)) : Infinity
  );
  return {
    x: rect.x + rect.width / 2 + vector.x * distance,
    y: rect.y + rect.height / 2 + vector.y * distance
  };
}

// Move far enough along the same ray to put the whole snapshot offscreen.
export function getSceneMapTravelOffset(direction, width, height) {
  const vector = normalizeSceneMapDirection(direction);
  if (!vector || !(width > 0) || !(height > 0)) return null;
  const distance = Math.min(
    vector.x ? width / Math.abs(vector.x) : Infinity,
    vector.y ? height / Math.abs(vector.y) : Infinity
  );
  return { x: vector.x * distance, y: vector.y * distance };
}
