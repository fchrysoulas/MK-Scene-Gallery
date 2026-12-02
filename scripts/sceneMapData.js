import { normalizeSceneMapState } from "./sceneMapState.js";
import { MODULE_ID, RETURN_IMAGE_FLAG } from "./settings.js";
import { getSceneBackground, getSceneBackgroundDocument } from "./sceneBackground.js";
import { normalizeSceneMapDirection } from "./sceneMapGeometry.js";

let saveQueue = Promise.resolve();

// All map writers share one queue, including travel initiated by the GM.
export function writeSceneMaps(change) {
  const operation = saveQueue.then(async () => {
    if (!game.user?.isGM) throw new Error("Only Game Masters can edit Scene Maps.");
    const maps = normalizeSceneMaps(game.settings.get(MODULE_ID, "sceneMaps"));
    await change(maps);
    await game.settings.set(MODULE_ID, "sceneMaps", normalizeSceneMaps(maps));
  });
  saveQueue = operation.catch(() => {});
  return operation;
}

export function getAssignedSceneMap(scene) {
  const assignment = scene?.getFlag(MODULE_ID, "sceneMap");
  const map = normalizeSceneMaps(game.settings.get(MODULE_ID, "sceneMaps"))
    .find((entry) => entry.id === assignment?.mapId);
  if (!map) return { map: null, node: null };
  const path = getSceneBackground(scene)?.path ?? "";
  const matches = (node) => node.sceneId ? node.sceneId === scene.id
    : !!path && getSceneMapImagePath(node) === path;
  // Explicit identity distinguishes places which happen to use the same image.
  const node = map.nodes.find((entry) => entry.id === assignment.nodeId
    && (matches(entry) || isDisplayedBeforeReplacement(entry, path, assignment)))
    ?? map.nodes.find((entry) => entry.id === map.partyNodeId && matches(entry))
    ?? map.nodes.find(matches) ?? null;
  return { map, node };
}

function isDisplayedBeforeReplacement(node, live, assignment) {
  // Editing the current place leaves its previous artwork on the canvas until travel.
  return !node.sceneId && !!node.imageOverride && !!live
    && live === (assignment.imagePath ?? node.sceneState?.background.src ?? node.path);
}

export function getSceneMapDirection(from, to) {
  return normalizeSceneMapDirection({ x: to.x - from.x, y: to.y - from.y });
}

// Keep return artwork on the document whose background is temporarily replaced
// (a Scene in v13 or a particular Level in v14). An empty string is valid art.
export function getSceneMapImagePath(node, scene, map) {
  if (node.imageOverride) return node.imageOverride;
  if (node.sceneState) return node.sceneState.background.src || "";
  if (!node.sceneId || !scene) return node.path;
  const document = getSceneBackgroundDocument(scene);
  const original = document?.getFlag(MODULE_ID, RETURN_IMAGE_FLAG);
  if (typeof original === "string") return original;
  const live = document?.background?.src || "";
  // Older single-level maps already visiting an image have no departure flag.
  // Recover the native node's recorded path only if that image is still live.
  const assignment = scene.getFlag(MODULE_ID, "sceneMap");
  if (map && assignment?.mapId === map.id && assignment.nodeId !== node.id && (scene.levels?.size ?? 1) <= 1) {
    const current = map.nodes.find((entry) => entry.id === assignment.nodeId);
    if (current && !current.sceneId && (live === getSceneMapImagePath(current)
      || isDisplayedBeforeReplacement(current, live, assignment))) return node.path;
  }
  return live;
}

export function getSceneMapNodeLabel(node) {
  if (node.mapLabel) return node.mapLabel;
  const scene = node.sceneId && game.scenes.get(node.sceneId);
  if (scene) return (!game.user.isGM && scene.navName?.trim()) || scene.name;
  const path = getSceneMapImagePath(node) || node.path;
  const metadata = game.settings.get(MODULE_ID, "imageMetadata")?.[path];
  const title = game.settings.get(MODULE_ID, "imageTitles")?.[path];
  let name = path.split("/").pop() || "Scene";
  try { name = decodeURIComponent(name); } catch { /* Keep the original file name. */ }
  return metadata?.title || title || name;
}

// Scene Maps store Foundry data paths and Scene IDs, never operating-system paths.
const coordinate = (value) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(100000, Math.max(-100000, number)) : 0;
};

function normalizeTokens(value) {
  const ids = new Set();
  return (Array.isArray(value) ? value : []).flatMap((token) => {
    if (!token || typeof token.id !== "string" || !token.id || ids.has(token.id)
      || typeof token.actorUuid !== "string" || !token.actorUuid) return [];
    ids.add(token.id);
    return [{
      id: token.id, actorUuid: token.actorUuid,
      sourceTokenUuid: typeof token.sourceTokenUuid === "string" ? token.sourceTokenUuid : "",
      name: typeof token.name === "string" ? token.name : "Character",
      img: typeof token.img === "string" ? token.img : "",
      tokenData: token.tokenData && typeof token.tokenData === "object" && !Array.isArray(token.tokenData)
        ? token.tokenData : null
    }];
  });
}

export function normalizeSceneMaps(value) {
  const mapIds = new Set();
  return (Array.isArray(value) ? value : []).flatMap((map) => {
    if (!map || typeof map.id !== "string" || !map.id || mapIds.has(map.id)) return [];
    const name = typeof map.name === "string" ? map.name.trim().slice(0, 100) : "";
    if (!name) return [];
    mapIds.add(map.id);
    const nodeIds = new Set();
    const nodes = (Array.isArray(map.nodes) ? map.nodes : []).flatMap((node) => {
      if (!node || typeof node.id !== "string" || !node.id || nodeIds.has(node.id)) return [];
      const path = typeof node.path === "string" ? node.path.trim() : "";
      const sceneId = typeof node.sceneId === "string" ? node.sceneId : "";
      if (!path && !sceneId) return [];
      nodeIds.add(node.id);
      return [{ id: node.id, path, sceneId, x: coordinate(node.x), y: coordinate(node.y),
        imageOverride: typeof node.imageOverride === "string" ? node.imageOverride.trim() : "",
        mapLabel: typeof node.mapLabel === "string" ? node.mapLabel.trim() : "",
        mapCaption: typeof node.mapCaption === "string" ? node.mapCaption.trim() : "",
        tokens: normalizeTokens(node.tokens), sceneState: normalizeSceneMapState(node.sceneState) }];
    });
    const pairs = new Set();
    const links = (Array.isArray(map.links) ? map.links : []).flatMap((link) => {
      if (!link || link.from === link.to || !nodeIds.has(link.from) || !nodeIds.has(link.to)) return [];
      const key = JSON.stringify([link.from, link.to].sort());
      if (pairs.has(key)) return [];
      pairs.add(key);
      return [{ from: link.from, to: link.to, playerVisible: link.playerVisible === true }];
    });
    return [{
      id: map.id, name, nodes, links,
      partyNodeId: nodeIds.has(map.partyNodeId) ? map.partyNodeId : ""
    }];
  });
}

export function toggleSceneMapLink(map, from, to) {
  if (from === to || !map.nodes.some((node) => node.id === from)
    || !map.nodes.some((node) => node.id === to)) return;
  const index = map.links.findIndex((link) =>
    (link.from === from && link.to === to) || (link.from === to && link.to === from));
  if (index >= 0) map.links.splice(index, 1);
  else map.links.push({ from, to, playerVisible: false });
}

export function removeSceneMapNode(map, id) {
  map.nodes = map.nodes.filter((node) => node.id !== id);
  map.links = map.links.filter((link) => link.from !== id && link.to !== id);
  if (map.partyNodeId === id) map.partyNodeId = "";
}
