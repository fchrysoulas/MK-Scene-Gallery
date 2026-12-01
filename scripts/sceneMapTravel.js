import { MODULE_ID, RETURN_IMAGE_FLAG } from "./settings.js";
import { getAssignedSceneMap, getSceneMapDirection, getSceneMapImagePath, normalizeSceneMaps, writeSceneMaps } from "./sceneMapData.js";
import { applySceneMapState, restoreSceneMapView } from "./sceneMapState.js";
import { cleanSceneMapToken, getSceneMapTokenSource, loadSceneMapTokens, prepareSceneMapTokens } from "./sceneMapTokens.js";
import { withSceneTransition } from "./sceneTransitions.js";
import { waitForTransitionResource } from "./animation.js";
import { getSceneBackgroundDocument } from "./sceneBackground.js";
import { getFadeToBlackBeforeTransition, updateBackgroundDocumentWithTransition } from "./backgroundTransitions.js";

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
    if (!gallery) {
      const { MediaGalleryApp } = await import("./app.js");
      gallery = new MediaGalleryApp();
    }
    const background = getSceneBackgroundDocument(destination);
    const imagePath = getSceneMapImagePath(node, destination, map);
    if (imagePath) {
      try {
        const texture = await waitForTransitionResource(foundry.canvas.loadTexture(imagePath));
        if (!texture) throw new Error("The texture loader returned no image.");
      } catch (cause) {
        throw new Error(`Could not load the destination image: ${imagePath}`, { cause });
      }
    }
    await captureSceneMapTokens(scene);
    if (destination.id !== scene?.id) await captureSceneMapTokens(destination);
    const latestNode = normalizeSceneMaps(game.settings.get(MODULE_ID, "sceneMaps"))
      .find((entry) => entry.id === mapId)?.nodes.find((entry) => entry.id === nodeId);
    if (!latestNode) throw new Error("This Scene Map place was removed while traveling.");
    if (latestNode.imageOverride !== node.imageOverride) throw new Error("The destination image changed. Choose the route again.");
    const tokens = await prepareSceneMapTokens(destination, latestNode);
    validateRoute();
    const useSceneTransition = !!(direction || node.sceneId || getFadeToBlackBeforeTransition());
    const updateOptions = useSceneTransition ? { [MODULE_ID]: { skipBackgroundTransition: true } } : {};
    const load = async () => {
      validateRoute();
      if (destination.id === scene?.id && getSceneBackgroundDocument(destination) !== background) {
        throw new Error("The viewed Level changed. Choose a route from the current Level.");
      }
      const departure = background?.getFlag(MODULE_ID, RETURN_IMAGE_FLAG);
      if (!node.sceneId && typeof departure !== "string") {
        const native = map.nodes.find((entry) => entry.sceneId === destination.id && !entry.sceneState);
        if (native) {
          updateOptions[MODULE_ID] ??= {};
          updateOptions[MODULE_ID][RETURN_IMAGE_FLAG] = getSceneMapImagePath(native, destination, map);
        }
      }
      if (node.sceneId) {
        await destination.activate();
        await destination.view();
      }
      if (node.sceneState) {
        const state = node.imageOverride
          ? { ...node.sceneState, background: { ...node.sceneState.background, src: imagePath } }
          : node.sceneState;
        await applySceneMapState(destination, state, { updateOptions });
        if (imagePath) await gallery._recordRecentlyDisplayed(imagePath);
        const restored = getSceneBackgroundDocument(destination);
        if (node.sceneId && typeof restored.getFlag(MODULE_ID, RETURN_IMAGE_FLAG) === "string") {
          await restored.unsetFlag(MODULE_ID, RETURN_IMAGE_FLAG);
        }
      } else if (node.sceneId) {
        const document = node.imageOverride ? getSceneBackgroundDocument(destination) : background;
        if (document && (typeof document.getFlag(MODULE_ID, RETURN_IMAGE_FLAG) === "string" || imagePath !== (document.background?.src || ""))) {
          // Clear the return image in the same native update that restores it.
          const restored = await updateBackgroundDocumentWithTransition(document, {
            "background.src": imagePath || (document.documentName === "Level" ? "" : null),
            [`flags.${MODULE_ID}.-=${RETURN_IMAGE_FLAG}`]: null
          }, updateOptions);
          if (!restored) throw new Error("The native Scene artwork could not be restored.");
        }
      } else if (!await gallery._displayImage(imagePath, destination, updateOptions)) {
        throw new Error("The destination image could not be displayed.");
      }
      await loadSceneMapTokens(destination, mapId, latestNode, tokens);
      if (node.sceneState) await restoreSceneMapView(destination, node.sceneState);
      const destinationMapId = getAssignedSceneMap(destination).map?.id;
      if (destinationMapId === mapId || (fromNodeId && !destinationMapId)) {
        await destination.setFlag(MODULE_ID, "sceneMap", { mapId, nodeId, imagePath: node.sceneId ? null : imagePath });
      }
      await writeSceneMaps((maps) => {
        const latest = maps.find((entry) => entry.id === mapId);
        if (latest?.nodes.some((entry) => entry.id === nodeId)) latest.partyNodeId = nodeId;
      });
      return true;
    };
    return useSceneTransition
      ? withSceneTransition(destination, load, {
        direction, sourceSceneId: direction || !node.sceneId ? scene?.id : null, path: imagePath, allowSameScene: !node.sceneId,
        levelId: destination.id === scene?.id && background?.documentName === "Level" ? background.id : null
      }) : load();
  };
  const result = travelQueue.then(operation, operation);
  travelQueue = result.catch(() => {});
  return result;
}
