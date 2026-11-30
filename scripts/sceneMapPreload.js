import { MODULE_ID } from "./settings.js";
import { getAssignedSceneMap } from "./sceneMapData.js";
import { getSceneBackground } from "./sceneBackground.js";
import { waitForTransitionResource } from "./animation.js";

const PRELOAD_CACHE_MS = 60000;
const preloads = new Map();
let registered = false;
let refreshTimer;
let generation = 0;
let queue = Promise.resolve();

function linkedPreloads(scene) {
  const { map, node } = getAssignedSceneMap(scene);
  if (!map || !node) return [];
  const neighbors = new Set(map.links.flatMap((link) =>
    link.from === node.id ? [link.to] : link.to === node.id ? [link.from] : []));
  const tasks = new Map();
  const image = (path) => {
    if (!path || typeof foundry.canvas?.loadTexture !== "function") return;
    tasks.set(`image:${path}`, { label: path, load: async () => {
      if (!await foundry.canvas.loadTexture(path)) throw new Error("The image could not be loaded.");
    } });
  };
  for (const target of map.nodes.filter((entry) => neighbors.has(entry.id))) {
    const destination = target.sceneId ? game.scenes.get(target.sceneId) : null;
    if (target.sceneId && !destination) continue;
    if (destination && destination.id !== scene.id && typeof game.scenes.preload === "function") {
      const key = `scene:${destination.id}:${destination._stats?.modifiedTime ?? 0}`;
      // Every client runs this locally. No broadcast is needed in v13 or v14.
      tasks.set(key, { label: destination.name || destination.id, load: () => game.scenes.preload(destination.id) });
    }
    image(target.sceneState?.background.src || (destination ? getSceneBackground(destination)?.path : target.path));
    for (const token of target.tokens) image(token.tokenData?.texture?.src || token.img);
  }
  return Array.from(tasks, ([key, task]) => ({ key, ...task }));
}

function preload(task) {
  const now = Date.now();
  for (const [key, entry] of preloads) if (entry.expires <= now) preloads.delete(key);
  const cached = preloads.get(task.key);
  if (cached) return cached.promise;
  const promise = waitForTransitionResource(Promise.resolve().then(task.load)).catch((error) => {
    preloads.delete(task.key);
    console.warn(`${MODULE_ID} | Could not preload linked destination: ${task.label}`, error);
  });
  preloads.set(task.key, { promise, expires: now + PRELOAD_CACHE_MS });
  return promise;
}

export function preloadLinkedSceneMapDestinations() {
  const scene = globalThis.canvas?.ready ? globalThis.canvas.scene : null;
  if (!scene) return Promise.resolve();
  const tasks = linkedPreloads(scene);
  const request = ++generation;
  const operation = async () => {
    // Keep background loading bounded, and stop old queues after another arrival.
    for (let index = 0; index < tasks.length; index += 2) {
      if (request !== generation || globalThis.canvas?.scene?.id !== scene.id) return;
      await Promise.all(tasks.slice(index, index + 2).map(preload));
    }
  };
  const result = queue.then(operation, operation);
  queue = result.catch(() => {});
  return result;
}

function schedulePreload() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    const activeCanvas = globalThis.canvas;
    if (!activeCanvas?.ready) return;
    // Let the transition finish before competing for image decoding resources.
    if (activeCanvas.loading || document.querySelector(".mg-scene-transition")) {
      schedulePreload();
      return;
    }
    void preloadLinkedSceneMapDestinations().catch((error) => {
      console.warn(`${MODULE_ID} | Could not preload connected Scene Map destinations`, error);
    });
  }, 250);
}

export function registerSceneMapPreloadHooks() {
  if (registered) return;
  registered = true;
  for (const hook of ["canvasReady", "updateScene", "updateLevel", "deleteScene"]) Hooks.on(hook, schedulePreload);
  Hooks.on("updateSetting", (setting) => {
    if (setting.key === `${MODULE_ID}.sceneMaps`) schedulePreload();
  });
  Hooks.on("canvasTearDown", () => {
    clearTimeout(refreshTimer);
    generation++;
  });
  schedulePreload();
}
