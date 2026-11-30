import { TRANSITION_EFFECTS } from "./transitionEffects.js";

export const MODULE_ID = "mk-scene-gallery";
export const RETURN_IMAGE_FLAG = "sceneMapReturnImage";
export const LEGACY_MODULE_ID = "share-media-gallery";
export const DEFAULT_PAGE_SIZE = 30;
export const DEFAULT_GRID_SIZE_MAX = 300;
export const DEFAULT_IMAGE_TITLE_FONT_SIZE = 12;
export const DEFAULT_BACKGROUND_TRANSITION_MS = 500;

const DEFAULTS = {
  baseDir: "uploads/",
  recursive: true,
  pageSize: DEFAULT_PAGE_SIZE,
  pinnedFolders: [],
  favoriteImages: [],
  recentImages: [],
  virtualFolders: [],
  windowPosition: {},
  sidebarCollapsed: false,
  imageTitles: {},
  imageMetadata: {},
  imageTitleFontSize: DEFAULT_IMAGE_TITLE_FONT_SIZE,
  backgroundTransitionMs: DEFAULT_BACKGROUND_TRANSITION_MS,
  gridSizeMax: DEFAULT_GRID_SIZE_MAX
};

export function registerSettings() {
  game.settings.register(MODULE_ID, "sceneMaps", {
    name: "Scene Maps",
    hint: "Named layouts, connections, and group locations shared by the world's GMs.",
    scope: "world",
    config: false,
    type: Array,
    default: []
  });

  game.settings.register(MODULE_ID, "lastSceneMap", {
    name: "Last Scene Map",
    scope: "client",
    config: false,
    type: String,
    default: ""
  });

  game.settings.register(MODULE_ID, "constrainSceneView", {
    name: "Keep view within Scene",
    hint: "Prevent GMs and players from panning or zooming out beyond Scene bounds, including padding. Override this default in each Scene's configuration.",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });

  game.settings.register(MODULE_ID, "sceneMapToolbarPosition", {
    name: "Scene Map toolbar position",
    scope: "client",
    config: false,
    type: Object,
    default: {}
  });

  game.settings.register(MODULE_ID, "baseDir", {
    name: "Base directory",
    hint: "Folder to scan for images (relative to your data source).",
    scope: "world",
    config: false,
    type: String,
    default: DEFAULTS.baseDir
  });

  game.settings.register(MODULE_ID, "recursive", {
    name: "Include subfolders",
    hint: "Walk subfolders by making multiple FilePicker.browse calls (cached).",
    scope: "world",
    config: false,
    type: Boolean,
    default: DEFAULTS.recursive
  });

  game.settings.register(MODULE_ID, "pageSize", {
    name: "Page size",
    hint: "Maximum number of thumbnails to add per automatic scroll batch.",
    scope: "world",
    config: false,
    type: Number,
    default: DEFAULTS.pageSize
  });

  game.settings.register(MODULE_ID, "pinnedFolders", {
    name: "Pinned gallery folders",
    hint: "Folders pinned to the top of the MK-Scene-Gallery folder tree.",
    scope: "client",
    config: false,
    type: Array,
    default: DEFAULTS.pinnedFolders
  });

  game.settings.register(MODULE_ID, "favoriteImages", {
    name: "Favorite gallery images",
    hint: "Image paths marked as Favorites by this client.",
    scope: "client",
    config: false,
    type: Array,
    default: DEFAULTS.favoriteImages
  });

  game.settings.register(MODULE_ID, "recentImages", {
    name: "Recently displayed gallery images",
    hint: "Image paths most recently set as Scene backgrounds by this client.",
    scope: "client",
    config: false,
    type: Array,
    default: DEFAULTS.recentImages
  });

  game.settings.register(MODULE_ID, "windowPosition", {
    name: "Gallery window position",
    hint: "Last position and size of the gallery window for this client.",
    scope: "client",
    config: false,
    type: Object,
    default: DEFAULTS.windowPosition
  });

  game.settings.register(MODULE_ID, "sidebarCollapsed", {
    name: "Collapsed folder panel",
    hint: "Remember whether the gallery folder panel is collapsed for this client.",
    scope: "client",
    config: false,
    type: Boolean,
    default: DEFAULTS.sidebarCollapsed
  });

  game.settings.register(MODULE_ID, "imageTitles", {
    name: "Image titles",
    hint: "Custom gallery titles keyed by image path.",
    scope: "world",
    config: false,
    type: Object,
    default: DEFAULTS.imageTitles
  });

  game.settings.register(MODULE_ID, "virtualFolders", {
    name: "Virtual gallery folders",
    hint: "World-wide image groups. Media files remain in their original data folders.",
    scope: "world",
    config: false,
    type: Array,
    default: DEFAULTS.virtualFolders
  });

  game.settings.register(MODULE_ID, "imageMetadata", {
    name: "Image metadata",
    hint: "Names, descriptions, tags, and Scene presets keyed by image path.",
    scope: "world",
    config: false,
    type: Object,
    default: DEFAULTS.imageMetadata
  });

  game.settings.register(MODULE_ID, "imageTitleFontSize", {
    name: "Image title font size",
    hint: "Font size, in pixels, used for image titles in the gallery.",
    scope: "client",
    config: true,
    type: Number,
    default: DEFAULTS.imageTitleFontSize,
    range: {
      min: 8,
      max: 24,
      step: 1
    }
  });

  game.settings.register(MODULE_ID, "backgroundTransitionEffect", {
    name: "Scene transition effect",
    hint: "Built-in Battle Transitions effects for background changes and Scene Map travel.",
    scope: "world",
    config: true,
    type: String,
    choices: TRANSITION_EFFECTS,
    default: "fade"
  });

  game.settings.register(MODULE_ID, "tokenLayerTransitionMs", {
    name: "Scene transition duration",
    hint: "Transition duration in milliseconds. GM-started transitions share the GM's timing with players. Set to 0 to disable effects on this client.",
    scope: "client",
    config: true,
    type: Number,
    default: DEFAULTS.backgroundTransitionMs,
    range: {
      min: 0,
      max: 3000,
      step: 100
    }
  });

  // Preserve the saved option when replacing the black fade with a blurred backdrop.
  game.settings.register(MODULE_ID, "fadeToBlackBeforeTransition", {
    name: "Fade to blurred background before Scene transitions",
    hint: "For route travel, fade out only the decorative blur while keeping the current image visible, move both images against black, then fade in the destination's blur. Other transitions fade the current view into its blurred background before revealing the destination. Uses the client's transition duration, split between phases.",
    scope: "world",
    config: true,
    type: Boolean,
    default: false
  });

  game.settings.register(MODULE_ID, "gridSizeMax", {
    name: "Maximum grid slider size",
    hint: "The maximum Scene grid size, in pixels, available in the gallery slider.",
    scope: "world",
    config: true,
    type: Number,
    default: DEFAULTS.gridSizeMax,
    range: {
      min: 50,
      max: 1000,
      step: 25
    }
  });

  game.settings.register(MODULE_ID, "legacyMigrationComplete", {
    name: "Legacy migration complete",
    scope: "world",
    config: false,
    type: Boolean,
    default: false
  });
}

function getLegacyWorldValue(key) {
  const storage = game.settings.storage.get("world");
  const setting = storage?.get(`${LEGACY_MODULE_ID}.${key}`);
  return setting?.value;
}

function normalizeLegacyValue(key, value) {
  if (value === undefined || value === null) return undefined;

  switch (key) {
    case "baseDir":
      return String(value).trim();
    case "recursive":
      return value === true || value === "true";
    case "pageSize": {
      const number = Number(value);
      return Number.isFinite(number) && number > 0 ? number : undefined;
    }
    default:
      return value;
  }
}

export async function migrateLegacySettings() {
  if (!game.user.isGM) return;
  if (game.settings.get(MODULE_ID, "legacyMigrationComplete")) return;

  const keys = ["baseDir", "recursive", "pageSize"];
  let migrated = false;

  for (const key of keys) {
    const legacyValue = normalizeLegacyValue(key, getLegacyWorldValue(key));
    if (legacyValue === undefined || legacyValue === "") continue;

    await game.settings.set(MODULE_ID, key, legacyValue);
    migrated = true;
  }

  await game.settings.set(MODULE_ID, "legacyMigrationComplete", true);

  if (migrated) {
    console.info(`${MODULE_ID} | Migrated world settings from ${LEGACY_MODULE_ID}.`);
  }
}
