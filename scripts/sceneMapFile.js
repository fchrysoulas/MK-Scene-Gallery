import { MODULE_ID } from "./settings.js";
import { normalizeSceneMaps } from "./sceneMapData.js";

const FILE_TYPE = `${MODULE_ID}.scene-map`;
export function serializeSceneMap(map, bundle) {
  return JSON.stringify(bundle ? { type: FILE_TYPE, version: 2, map, bundle } : { type: FILE_TYPE, version: 1, map });
}

export function parseSceneMapFile(text) {
  let file;
  try {
    file = JSON.parse(text.replace(/^\uFEFF/, ""), (key, value) => {
      if (key === "__proto__" || key === "prototype" || key === "constructor") {
        throw new Error("Unsupported object key.");
      }
      return value;
    });
  } catch (cause) {
    throw new Error("Choose a valid Scene Map JSON file.", { cause });
  }
  if (file?.type !== FILE_TYPE) throw new Error("This file is not a Scene Map export.");
  if (file.version !== 1 && file.version !== 2) throw new Error("This Scene Map file version is not supported.");
  if (file.version === 2 && (!file.bundle || !Array.isArray(file.bundle.scenes)
    || !Array.isArray(file.bundle.actors) || !Array.isArray(file.bundle.media))) {
    throw new Error("This Scene Map file is missing its version 2 bundle.");
  }
  const source = file.map;
  if (!Array.isArray(source?.nodes) || !Array.isArray(source.links)) {
    throw new Error("The Scene Map file is missing its places or routes.");
  }

  // World settings tolerate damaged legacy entries. Reject an incomplete import
  // before saving so the GM never gets a partial copy of the exported map.
  const [map] = normalizeSceneMaps([source]);
  if (!map || map.nodes.length !== source.nodes.length || map.links.length !== source.links.length
    || map.partyNodeId !== source.partyNodeId) {
    throw new Error("The Scene Map file contains an invalid place, route, or group location.");
  }
  for (const [index, node] of map.nodes.entries()) {
    const raw = source.nodes[index];
    if (!Array.isArray(raw.tokens) || node.tokens.length !== raw.tokens.length
      || (raw.sceneState !== null && !node.sceneState)) {
      throw new Error("A place in this file has invalid characters or saved Scene data.");
    }
  }
  return { map, bundle: file.version === 2 ? file.bundle : null };
}

export function appendImportedSceneMap(maps, map, id = foundry.utils.randomID()) {
  const names = new Set(maps.map((entry) => entry.name));
  let name = map.name;
  for (let copy = 1; names.has(name); copy++) {
    const suffix = copy === 1 ? " (imported)" : ` (imported ${copy})`;
    name = map.name.slice(0, 100 - suffix.length) + suffix;
  }
  const imported = { ...map, id, name };
  maps.push(imported);
  return imported;
}
