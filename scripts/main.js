import { MODULE_ID, migrateLegacySettings, registerSettings } from "./settings.js";
import { registerHbsHelpers } from "./hbsHelpers.js";
import { MediaGalleryApp } from "./app.js";
import { registerBackgroundTransitionHooks } from "./backgroundTransitions.js";
import { activateSceneWithTransition, registerSceneTransitionHooks } from "./sceneTransitions.js";
import { renderSceneMapToolbar } from "./sceneMapToolbar.js";
import { registerSceneNavigationHooks } from "./sceneNavigation.js";
import { registerSceneBackdropHooks } from "./sceneBackdrop.js";
import { registerSceneViewHooks } from "./sceneView.js";
import { registerSceneMapPreloadHooks } from "./sceneMapPreload.js";

const HUB_METADATA_FLAG = "mk-module-hub";

function openGallery() {
  if (!game.user?.isGM) {
    ui.notifications?.warn?.("Only Game Masters can open MK-Scene-Gallery.");
    return null;
  }

  return new MediaGalleryApp().render({ force: true });
}

async function openSceneMaps({ mapId } = {}) {
  if (!game.user?.isGM) {
    ui.notifications?.warn?.("Only Game Masters can open Scene Maps.");
    return null;
  }
  try {
    const { openSceneMap } = await import("./sceneMap.js");
    return await openSceneMap({ gallery: new MediaGalleryApp(), mapId });
  } catch (error) {
    console.error(`${MODULE_ID} | Could not open Scene Maps`, error);
    ui.notifications?.error?.("Could not open Scene Maps.");
    return null;
  }
}

const API = Object.freeze({
  open: openGallery,
  openSceneMap: openSceneMaps,
  activateScene: activateSceneWithTransition
});

function registerModuleHubIntegration(hub) {
  if (!hub || typeof hub.register !== "function") return;

  try {
    const metadata = game.modules.get(MODULE_ID)?.flags?.[HUB_METADATA_FLAG];
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
      console.warn(`${MODULE_ID} | Could not register with MK Module Hub: metadata is missing.`);
      return;
    }

    hub.register(MODULE_ID, {
      ...metadata,
      open: API.open
    });
  } catch (error) {
    console.warn(`${MODULE_ID} | Could not register with MK Module Hub`, error);
  }
}

Hooks.once("mkModuleHubReady", registerModuleHubIntegration);

function addSceneControlButton(controls) {
  const tokenControls = controls.tokens;
  if (!tokenControls) return;

  tokenControls.tools[MODULE_ID] = {
    name: MODULE_ID,
    title: "MK-Scene-Gallery",
    icon: "fas fa-images",
    order: Object.keys(tokenControls.tools).length,
    visible: game.user.isGM,
    button: true,
    onChange: openGallery
  };
}

Hooks.once("init", () => {
  const module = game.modules.get(MODULE_ID);
  if (module) module.api = API;

  registerSettings();
  registerSceneViewHooks();
  registerHbsHelpers();
  Hooks.on("getSceneControlButtons", addSceneControlButton);
});

Hooks.once("ready", async () => {
  registerBackgroundTransitionHooks();
  registerSceneTransitionHooks();
  registerSceneNavigationHooks();
  registerSceneBackdropHooks();
  registerSceneMapPreloadHooks();
  await migrateLegacySettings();
  try {
    await renderSceneMapToolbar();
  } catch (error) {
    console.error(`${MODULE_ID} | Could not render Scene Map toolbar`, error);
    ui.notifications.error("Could not show the Scene Map toolbar.");
  }
});
