import { MODULE_ID } from "./settings.js";
import { getAssignedSceneMap, getSceneMapDirection, normalizeSceneMaps, writeSceneMaps } from "./sceneMapData.js";
import { applySceneMapState, restoreSceneMapView } from "./sceneMapState.js";
import { cleanSceneMapToken, getSceneMapTokenSource, loadSceneMapTokens } from "./sceneMapTokens.js";
import { withSceneTransition } from "./sceneTransitions.js";
import { waitForTransitionResource } from "./animation.js";
import { getSceneBackground } from "./sceneBackground.js";
import { getFadeToBlackBeforeTransition } from "./backgroundTransitions.js";

let travelQueue = Promise.resolve();

export async function captureSceneMapTokens(scene) {
  const tokens = Array.from(scene?.tokens ?? []).filter((token) => getSceneMapTokenSource(token));
  if (!tokens.length) return;
  await writeSceneMaps((maps) => {
    for (const token of tokens) {
      const source = getSceneMapTokenSource(token);
      const node = maps.find((entry) => entry.id === source.mapId)?.nodes.find((entry) => entry.id === source.nodeId);
      const attachment = node?.tokens.find((entry) => entry.id === source.id);
      if (attachment) {
        attachment.tokenData = cleanSceneMapToken(token.toObject());
        attachment.name = token.name;
        attachment.img = token.texture?.src ?? attachment.img;
      }
    }
  });
}

// Revalidate queued clicks against the current Scene and connection at execution.
export function travelSceneMap({ mapId, nodeId, scene, gallery, fromNodeId }) {
  const operation = async () => {
    if (!game.user?.isGM) throw new Error("Only Game Masters can move the group.");
    scene = game.scenes.get(scene?.id);
    const map = normalizeSceneMaps(game.settings.get(MODULE_ID, "sceneMaps")).find((entry) => entry.id === mapId);
    const node = map?.nodes.find((entry) => entry.id === nodeId);
    if (!node) throw new Error("This Scene Map place no longer exists.");
    const assigned = getAssignedSceneMap(scene);
    const from = assigned.map?.id === mapId ? assigned.node : null;
    const link = from && map.links.find((entry) => (entry.from === from.id && entry.to === nodeId)
      || (entry.to === from.id && entry.from === nodeId));
    const validateRoute = () => {
      if (!fromNodeId) return;
      const current = getAssignedSceneMap(scene);
      const route = current.map?.links.find((entry) => (entry.from === fromNodeId && entry.to === nodeId)
        || (entry.to === fromNodeId && entry.from === nodeId));
      if (!scene?.active || current.map?.id !== mapId || current.node?.id !== fromNodeId || !route) {
        throw new Error("This route is no longer available from the active Scene.");
      }
    };
    validateRoute();
    const direction = link ? getSceneMapDirection(from, node) : null;
    const destination = node.sceneId ? game.scenes.get(node.sceneId) : scene;
    if (!destination) throw new Error("Open a Foundry Scene before traveling to this place.");
    // A Scene's explicit assignment is never silently replaced by travel.
    const destinationMapId = destination.getFlag(MODULE_ID, "sceneMap")?.mapId;
    if (!gallery) {
      const { MediaGalleryApp } = await import("./app.js");
      gallery = new MediaGalleryApp();
    }
    const imagePath = node.sceneState?.background.src || (node.sceneId ? getSceneBackground(destination)?.path : node.path);
    if (imagePath && typeof foundry.canvas?.loadTexture === "function") {
      await waitForTransitionResource(foundry.canvas.loadTexture(imagePath));
    }
    await captureSceneMapTokens(scene);
    if (destination.id !== scene?.id) await captureSceneMapTokens(destination);
    validateRoute();
    const useSceneTransition = !!(direction || node.sceneId || getFadeToBlackBeforeTransition());
    const updateOptions = useSceneTransition ? { [MODULE_ID]: { skipBackgroundTransition: true } } : {};
    const load = async () => {
      if (node.sceneId) {
        await destination.activate();
        await destination.view();
      }
      if (node.sceneState) {
        await applySceneMapState(destination, node.sceneState, { updateOptions });
        if (node.sceneState.background.src) await gallery._recordRecentlyDisplayed(node.sceneState.background.src);
      } else if (!node.sceneId && !await gallery._displayImage(node.path, destination, updateOptions)) {
        throw new Error("The destination image could not be displayed.");
      }
      const latestNode = normalizeSceneMaps(game.settings.get(MODULE_ID, "sceneMaps"))
        .find((entry) => entry.id === mapId)?.nodes.find((entry) => entry.id === nodeId);
      if (!latestNode) throw new Error("This Scene Map place was removed while traveling.");
      await loadSceneMapTokens(destination, mapId, latestNode);
      if (node.sceneState) await restoreSceneMapView(destination, node.sceneState);
      if (destinationMapId === mapId || (fromNodeId && !destinationMapId)) {
        await destination.setFlag(MODULE_ID, "sceneMap", { mapId, nodeId });
      }
      await writeSceneMaps((maps) => {
        const latest = maps.find((entry) => entry.id === mapId);
        if (latest?.nodes.some((entry) => entry.id === nodeId)) latest.partyNodeId = nodeId;
      });
      return true;
    };
    return useSceneTransition
      ? withSceneTransition(destination, load, {
        direction, sourceSceneId: direction ? scene?.id : null, path: imagePath, allowSameScene: !node.sceneId
      }) : load();
  };
  const result = travelQueue.then(operation, operation);
  travelQueue = result.catch(() => {});
  return result;
}
