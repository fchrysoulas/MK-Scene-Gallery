import { MODULE_ID } from "./settings.js";
import { getMediaType } from "./fileIndex.js";
import { getSceneBackground } from "./sceneBackground.js";
import { getAssignedSceneMap, getSceneMapImagePath, normalizeSceneMaps, removeSceneMapNode, toggleSceneMapLink, writeSceneMaps } from "./sceneMapData.js";
import { captureSceneMapState } from "./sceneMapState.js";
import { parseSceneMapFile, serializeSceneMap } from "./sceneMapFile.js";
import { buildSceneMapBundle, restoreSceneMapFile } from "./sceneMapBundle.js";
import { travelSceneMap } from "./sceneMapTravel.js";
import {
  getSceneMapTokenSource,
  markSceneMapTokens,
  makeSceneMapAttachment
} from "./sceneMapTokens.js";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;
const NODE_WIDTH = 180;
const NODE_HEIGHT = 188;
const MEDIA_DRAG_TYPE = `application/x-${MODULE_ID}`;
let sceneMapApp;

function action(method) {
  return async function (event, target) {
    event.preventDefault();
    event.stopPropagation();
    try {
      await this[method](target, event);
    } catch (error) {
      console.error(`${MODULE_ID} | Scene Map action failed: ${method}`, error);
      ui.notifications.error("Could not update Scene Map. See the console for details.");
    }
  };
}

export async function openSceneMap({ gallery, paths = [], mapId } = {}) {
  if (!game.user?.isGM) {
    ui.notifications.warn("Only Game Masters can open Scene Maps.");
    return null;
  }
  if (mapId && !normalizeSceneMaps(game.settings.get(MODULE_ID, "sceneMaps")).some((map) => map.id === mapId)) {
    ui.notifications.warn("This Scene Map no longer exists. Choose another map.");
    return null;
  }
  if (!sceneMapApp) sceneMapApp = new SceneMapApp({ gallery });
  if (gallery) sceneMapApp.gallery = gallery;
  if (mapId) await sceneMapApp._selectMap(mapId);
  await sceneMapApp.render({ force: true });
  if (sceneMapApp.minimized) await sceneMapApp.maximize();
  sceneMapApp.bringToFront();
  if (paths.length) await sceneMapApp.chooseDestination(paths);
  // Fit after restoring the window and adding any requested places.
  sceneMapApp._fitMap();
  return sceneMapApp;
}

export class SceneMapApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "mk-scene-gallery-scene-map",
    classes: ["mk-scene-gallery", "mg-glass-window", "mg-scene-map-window"],
    position: { width: 1120, height: 760 },
    window: {
      title: "Scene Maps", icon: "fas fa-diagram-project", resizable: true, minimizable: true,
      controls: [
        { action: "import-map", label: "Import Scene Map", icon: "fas fa-file-import" },
        { action: "export-map", label: "Export Scene Map", icon: "fas fa-file-export" }
      ]
    },
    actions: {
      "import-map": action("_importMap"),
      "export-map": action("_exportMap"),
      "new-map": action("_createMap"),
      "rename-map": action("_renameMap"),
      "duplicate-map": action("_duplicateMap"),
      "delete-map": action("_deleteMap"),
      "open-gallery": action("_openGallery"),
      "add-scene": action("_addScene"),
      "assign-map": action("_assignMap"),
      "edit-route": action("_openRouteMenu"),
      "close-route": action("_closeRouteMenu"),
      "link-mode": action("_toggleLinkMode"),
      "fit-map": action("_fitMap"),
      "zoom-in": action("_zoomIn"),
      "zoom-out": action("_zoomOut"),
      "visit-node": action("_visitNode"),
      "change-place-image": action("_choosePlaceImage"),
      "edit-place-text": action("_editPlaceText"),
      "save-node-scene": action("_saveNodeScene"),
      "node-characters": action("_showCharacters"),
      "close-characters": action("_hideCharacters"),
      "attach-selected-tokens": action("_attachSelectedTokens"),
      "remove-character": action("_removeCharacter"),
      "remove-node": action("_removeNode")
    }
  };

  static PARTS = {
    map: { template: `modules/${MODULE_ID}/templates/scene-map.hbs` }
  };

  async maximize(options) {
    const result = await super.maximize(options);
    this._fitMap();
    return result;
  }

  constructor({ gallery, ...options } = {}) {
    super(options);
    this.gallery = gallery;
    this.mapId = game.settings.get(MODULE_ID, "lastSceneMap");
    this._views = new Map();
    this._saveQueue = Promise.resolve();
    this._linkMode = false;
    this._linkFrom = "";
    this._routeMenu = null;
    this._travelPending = false;
    this._tokenNodeId = "";
    const refresh = () => {
      if (!this.rendered || this._drag || this._saving || this._refreshTimer) return;
      this._refreshTimer = setTimeout(() => {
        this._refreshTimer = null;
        if (this.rendered && !this._drag && !this._saving) this.render({ force: false });
      }, 50);
    };
    this._hookIds = [["updateSetting", Hooks.on("updateSetting", (setting) => {
      if (setting.key === `${MODULE_ID}.sceneMaps`) {
        this._mapsSource = null;
        this._mapsCache = null;
      }
      if (["sceneMaps", "imageMetadata", "imageTitles"].some((key) => setting.key === `${MODULE_ID}.${key}`)) refresh();
    })]];
    for (const hook of ["updateScene", "deleteScene", "updateLevel", "deleteLevel", "canvasReady"]) {
      this._hookIds.push([hook, Hooks.on(hook, refresh)]);
    }
  }

  _maps() {
    const source = game.settings.get(MODULE_ID, "sceneMaps");
    if (!this._mapsCache || this._mapsSource !== source) {
      this._mapsSource = source;
      this._mapsCache = normalizeSceneMaps(source);
      const ids = new Set(this._mapsCache.map((map) => map.id));
      for (const id of this._views.keys()) if (!ids.has(id)) this._views.delete(id);
    }
    return this._mapsCache;
  }

  _map() {
    const maps = this._maps();
    return maps.find((map) => map.id === this.mapId) ?? maps[0] ?? null;
  }

  _view() {
    if (!this._views.has(this.mapId)) this._views.set(this.mapId, { x: 40, y: 40, scale: 1 });
    return this._views.get(this.mapId);
  }

  // Read the latest setting inside the queue so rapid edits do not overwrite one another.
  _write(change) {
    this._saveQueue = this._saveQueue.then(async () => {
      if (!game.user?.isGM) throw new Error("Only Game Masters can edit Scene Maps.");
      // Writes use an independent copy so a failed save cannot mutate the
      // cached read model used for rendering and pointer movement.
      this._saving = true;
      try {
        await writeSceneMaps(change);
      } finally {
        this._saving = false;
      }
      if (this.rendered) await this.render({ force: false });
      return true;
    }).catch((error) => {
      console.error(`${MODULE_ID} | Could not save Scene Maps`, error);
      ui.notifications.error("Could not save Scene Map. Your last change was not saved.");
      if (this.rendered) this.render({ force: false });
      return false;
    });
    return this._saveQueue;
  }

  _editMap(id, change) {
    return this._write((maps) => {
      const map = maps.find((entry) => entry.id === id);
      if (!map) throw new Error("This Scene Map was removed. Choose another map.");
      change(map);
    });
  }

  async _selectMap(id) {
    this._dismissRouteMenu();
    this.mapId = id;
    this._views.delete(id);
    this._linkFrom = "";
    this._tokenNodeId = "";
    try {
      await game.settings.set(MODULE_ID, "lastSceneMap", id);
    } catch (error) {
      console.warn(`${MODULE_ID} | Could not remember the selected Scene Map`, error);
    }
    if (this.rendered) await this.render({ force: false });
  }

  async _prompt(title, data, label, callback) {
    const content = await foundry.applications.handlebars.renderTemplate(
      `modules/${MODULE_ID}/templates/scene-map-dialog.hbs`, data
    );
    return DialogV2.prompt({
      window: { title }, position: { width: 440 }, content,
      modal: true, rejectClose: false, ok: { label, callback }
    });
  }

  async _name(title, name = "") {
    return this._prompt(title, { editName: true, name }, "Save", (_event, button) =>
      button.form.elements.mapName.value.trim().slice(0, 100));
  }

  async _createMap() {
    const name = await this._name("Create Scene Map");
    if (!name) return null;
    const id = foundry.utils.randomID();
    const saved = await this._write((maps) => maps.push({ id, name, nodes: [], links: [], partyNodeId: "" }));
    if (!saved) return null;
    await this._selectMap(id);
    ui.notifications.info(`Created Scene Map: ${name}.`);
    return id;
  }

  async _renameMap() {
    const map = this._map();
    if (!map) return;
    const name = await this._name("Rename Scene Map", map.name);
    if (name && await this._editMap(map.id, (entry) => { entry.name = name; })) {
      ui.notifications.info(`Renamed Scene Map to ${name}.`);
    }
  }

  async _duplicateMap() {
    const map = this._map();
    if (!map) return;
    const name = await this._name("Duplicate Scene Map", `${map.name} (copy)`);
    if (!name) return;
    // Node IDs are local to a map, so all copied links and the marker remain valid.
    const copy = { ...map, id: foundry.utils.randomID(), name };
    if (await this._write((maps) => maps.push(copy))) {
      await this._selectMap(copy.id);
      ui.notifications.info(`Duplicated Scene Map: ${name}.`);
    }
  }

  async _exportMap() {
    if (!game.user?.isGM || this._exporting) return;
    this._exporting = true;
    try {
      const id = this._map()?.id;
      await this._saveQueue;
      const map = this._maps().find((entry) => entry.id === id);
      if (!map) {
        ui.notifications.warn("Select a Scene Map to export.");
        return;
      }
      const name = map.name.replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "") || map.id;
      ui.notifications.info("Collecting Scene Map documents and media…");
      const bundle = await buildSceneMapBundle(map);
      foundry.utils.saveDataToFile(serializeSceneMap(map, bundle), "application/json", `scene-map-${name}.json`);
      ui.notifications.info("Scene Map download started.");
    } catch (error) {
      console.error(`${MODULE_ID} | Could not package Scene Map`, error);
      ui.notifications.error(error.message || "Could not export the Scene Map.");
    } finally {
      this._exporting = false;
    }
  }

  async _importMap() {
    if (!game.user?.isGM || this._importing) return;
    this._importing = true;
    try {
      const file = await this._prompt("Import Scene Map", { importMap: true }, "Import",
        (_event, button) => button.form.elements.mapFile.files[0]);
      if (!file) return;
      const parsed = parseSceneMapFile(await file.text());
      if (parsed.bundle) ui.notifications.info("Restoring Scene Map documents and media…");
      const imported = await restoreSceneMapFile(parsed);
      await this._selectMap(imported.id);
      ui.notifications.info("Scene Map imported.");
    } catch (error) {
      console.error(`${MODULE_ID} | Could not import Scene Map`, error);
      ui.notifications.error(error.message || "Could not read the Scene Map file.");
    } finally {
      this._importing = false;
    }
  }

  async _deleteMap() {
    const map = this._map();
    if (!map) return;
    const confirmed = await this._prompt("Delete Scene Map", { deleteMap: true, name: map.name },
      "Delete map", () => true);
    if (!confirmed) return;
    if (await this._write((maps) => {
      const index = maps.findIndex((entry) => entry.id === map.id);
      if (index >= 0) maps.splice(index, 1);
    })) {
      this._views.delete(map.id);
      await this._selectMap(this._maps()[0]?.id ?? "");
      ui.notifications.info(`Deleted Scene Map: ${map.name}.`);
    }
  }

  async chooseDestination(paths) {
    let maps = this._maps();
    if (!maps.length && !await this._createMap()) return;
    maps = this._maps();
    let id = this._map()?.id;
    if (maps.length > 1) {
      id = await this._prompt("Add to Scene Map", {
        chooseMap: true, count: paths.length,
        maps: maps.map((map) => ({ ...map, selected: map.id === id }))
      }, "Add", (_event, button) => button.form.elements.mapId.value);
    }
    if (!id) return;
    await this._selectMap(id);
    await this.addImages(paths);
    this._fitMap();
  }

  async addImages(paths, position) {
    const map = this._map();
    if (!map) {
      ui.notifications.warn("Create a Scene Map before adding images.");
      return;
    }
    const unique = [...new Set(paths)].filter((path) => typeof path === "string" && getMediaType(path));
    if (!unique.length) return;
    let added = 0;
    const saved = await this._editMap(map.id, (entry) => {
      const origin = position ?? this._visibleOrigin();
      for (const path of unique) {
        if (entry.nodes.some((node) => !node.sceneId && getSceneMapImagePath(node) === path)) continue;
        let index = added++;
        if (!position) {
          while (entry.nodes.some((node) =>
            Math.abs(node.x - (origin.x + (index % 4) * (NODE_WIDTH + 40))) < NODE_WIDTH + 20
            && Math.abs(node.y - (origin.y + Math.floor(index / 4) * (NODE_HEIGHT + 40))) < NODE_HEIGHT + 20)) index++;
        }
        entry.nodes.push({
          id: foundry.utils.randomID(), path, sceneId: "",
          x: origin.x + (index % 4) * (NODE_WIDTH + 40),
          y: origin.y + Math.floor(index / 4) * (NODE_HEIGHT + 40)
        });
      }
    });
    if (saved) ui.notifications.info(added
      ? `Added ${added} media item${added === 1 ? "" : "s"} to ${map.name}.`
      : "These images are already on this Scene Map.");
  }

  async _openGallery() {
    game.modules.get(MODULE_ID)?.api?.open();
    ui.notifications.info("Drop a gallery image on a place to replace its artwork, or on empty map space to add a place.");
  }

  async _addScene() {
    const mapId = this._map()?.id;
    if (!mapId) return;
    const scenes = Array.from(game.scenes ?? []).map((scene) => ({ id: scene.id, name: scene.name }))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (!scenes.length) {
      ui.notifications.warn("Create a Foundry Scene first.");
      return;
    }
    const sceneId = await this._prompt("Add Foundry Scene", { addScene: true, scenes }, "Add",
      (_event, button) => button.form.elements.sceneId.value);
    if (sceneId) await this._insertScene(sceneId, this._visibleOrigin(), mapId);
  }

  async _assignMap() {
    const scene = this.gallery?._getSelectedScene();
    if (!scene) {
      ui.notifications.warn("Open a Foundry Scene before assigning its Scene Map.");
      return;
    }
    const assignment = scene.getFlag(MODULE_ID, "sceneMap");
    const maps = this._maps().map((map) => ({ ...map, selected: map.id === (assignment?.mapId || this.mapId) }));
    const mapId = await this._prompt(`Scene Map for ${scene.name}`, { assignMap: true, maps }, "Save",
      (_event, button) => button.form.elements.mapId.value);
    if (mapId === null || mapId === undefined) return;
    if (!mapId) await scene.unsetFlag(MODULE_ID, "sceneMap");
    else {
      await scene.setFlag(MODULE_ID, "sceneMap", { mapId, nodeId: "", imagePath: null });
      const { node } = getAssignedSceneMap(scene);
      if (node) await scene.setFlag(MODULE_ID, "sceneMap", {
        mapId, nodeId: node.id, imagePath: node.sceneId ? null : getSceneMapImagePath(node)
      });
    }
    ui.notifications.info(mapId ? `Assigned one Scene Map to ${scene.name}.` : `Removed the Scene Map from ${scene.name}.`);
    await this.render({ force: false });
  }

  _routeLink(map = this._map(), route = this._routeMenu) {
    if (!route || map?.id !== route.mapId) return null;
    return map.links.find((link) => (link.from === route.from && link.to === route.to)
      || (link.from === route.to && link.to === route.from));
  }

  async _openRouteMenu(target, event) {
    if (this._suppressClick || this._travelPending || !game.user?.isGM) return;
    const route = { mapId: this.mapId, from: target.dataset.from, to: target.dataset.to };
    if (!this._routeLink(this._map(), route)) return;
    if (this._routeLink(this._map(), this._routeMenu) === this._routeLink(this._map(), route)) {
      this._closeRouteMenu();
      return;
    }
    const viewport = this.element.querySelector(".mg-map-viewport").getBoundingClientRect();
    const rect = target.getBoundingClientRect();
    const pointer = event?.detail > 0 && Number.isFinite(event.clientX);
    this._routeMenu = {
      ...route,
      x: (pointer ? event.clientX : rect.left + rect.width / 2) - viewport.left + 8,
      y: (pointer ? event.clientY : rect.top + rect.height / 2) - viewport.top + 8
    };
    this._focusRouteMenu = true;
    await this.render({ force: false });
  }

  _dismissRouteMenu({ restoreFocus = false } = {}) {
    const route = this._routeMenu;
    this._routeMenu = null;
    this._focusRouteMenu = false;
    // Keep the rest of the canvas intact so an outside click can start a drag.
    this.element?.querySelector(".mg-map-route-menu")?.remove();
    for (const link of this.element?.querySelectorAll(".mg-map-link") ?? []) {
      link.setAttribute("aria-expanded", "false");
      if (restoreFocus && route && link.dataset.from === route.from && link.dataset.to === route.to) link.focus();
    }
  }

  _closeRouteMenu() {
    this._dismissRouteMenu({ restoreFocus: true });
  }

  async _changeRouteVisibility(event) {
    const route = this._routeMenu;
    if (!route || !game.user?.isGM) return;
    const playerVisible = event.target.checked;
    event.target.disabled = true;
    this._focusRouteMenu = true;
    if (await this._editMap(route.mapId, (map) => {
      const link = this._routeLink(map, route);
      if (!link) throw new Error("This route was removed. Choose another connection.");
      link.playerVisible = playerVisible;
    })) ui.notifications.info(playerVisible ? "Route visible to players." : "Route hidden from players.");
  }

  async _insertScene(sceneId, position, mapId = this._map()?.id) {
    const scene = game.scenes.get(sceneId);
    if (!scene || !mapId) return;
    const saved = await this._editMap(mapId, (map) => {
      if (map.nodes.some((node) => node.sceneId === sceneId)) return;
      map.nodes.push({
        id: foundry.utils.randomID(), sceneId,
        path: getSceneBackground(scene)?.path ?? "", ...position
      });
    });
    if (saved) ui.notifications.info(`${scene.name} is on the Scene Map.`);
  }

  _nodeData(node, map) {
    const scene = node.sceneId ? game.scenes.get(node.sceneId) : null;
    const path = getSceneMapImagePath(node, scene, map);
    const metadata = game.settings.get(MODULE_ID, "imageMetadata")?.[path];
    const titles = game.settings.get(MODULE_ID, "imageTitles");
    let fileName = path.split("/").pop() || "Scene";
    try { fileName = decodeURIComponent(fileName); } catch { /* Keep the original file name. */ }
    const defaultLabel = scene?.name || metadata?.title || titles?.[path] || fileName;
    const defaultCaption = typeof metadata?.description === "string" ? metadata.description.trim() : "";
    return {
      ...node, path, defaultLabel, defaultCaption,
      label: node.mapLabel || defaultLabel, caption: node.mapCaption || defaultCaption,
      isScene: !!node.sceneId, missing: !!node.sceneId && !scene,
      url: path ? this.gallery?._toServedUrl(path) ?? path : "",
      isVideo: getMediaType(path) === "video",
      party: node.id === map.partyNodeId,
      hasSavedScene: !!node.sceneState,
      canSaveScene: node.sceneId ? !!scene : !!this.gallery?._getSelectedScene(),
      tokenCount: node.tokens.length,
      linkSource: this._linkFrom === node.id
    };
  }

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const maps = this._maps();
    const map = maps.find((entry) => entry.id === this.mapId) ?? maps[0];
    this.mapId = map?.id ?? "";
    if (!map?.nodes.some((node) => node.id === this._linkFrom)) this._linkFrom = "";
    const nodes = map?.nodes.map((node) => this._nodeData(node, map)) ?? [];
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const characterNode = byId.get(this._tokenNodeId);
    const routeLink = this._routeLink(map);
    if (!routeLink) this._routeMenu = null;
    return {
      ...context, hasMap: !!map, hasNodes: !!nodes.length,
      maps: maps.map((entry) => ({ id: entry.id, name: entry.name, selected: entry.id === this.mapId })),
      mapName: map?.name, nodes, nodeCount: nodes.length, linkCount: map?.links.length ?? 0,
      partyLabel: byId.get(map?.partyNodeId)?.label ?? "Not placed",
      selectedScene: this.gallery?._getSelectedScene()?.name ?? "No selected Scene",
      assignedMapName: getAssignedSceneMap(this.gallery?._getSelectedScene()).map?.name ?? "None",
      characterNode,
      routeMenu: routeLink ? {
        ...this._routeMenu, playerVisible: routeLink.playerVisible,
        label: `${byId.get(routeLink.from).label} ↔ ${byId.get(routeLink.to).label}`
      } : null,
      linkMode: this._linkMode,
      instruction: this._linkMode
        ? (this._linkFrom ? "Choose another image to add or remove its link. Escape cancels." : "Click two images to add or remove a connection.")
        : "Click an image to travel or a link line for route settings. Drag titles to arrange; empty space to pan; scroll to zoom.",
      links: (map?.links ?? []).map((link) => {
        const from = byId.get(link.from);
        const to = byId.get(link.to);
        return {
          ...link, label: `${from.label} ↔ ${to.label}`,
          menuOpen: routeLink === link,
          x1: from.x + NODE_WIDTH / 2, y1: from.y + NODE_HEIGHT / 2,
          x2: to.x + NODE_WIDTH / 2, y2: to.y + NODE_HEIGHT / 2,
          traveled: from.party || to.party
        };
      })
    };
  }

  _toggleLinkMode() {
    this._linkMode = !this._linkMode;
    this._linkFrom = "";
    this.render({ force: false });
  }

  async _choosePlaceImage(target) {
    const map = this._map();
    const node = map?.nodes.find((entry) => entry.id === target.dataset.nodeId);
    if (!node || !game.user?.isGM) return;
    const { MediaGalleryApp } = await import("./app.js");
    if (this._imagePicker?.rendered) await this._imagePicker.close();
    this._imagePicker = new MediaGalleryApp({
      id: `${MODULE_ID}-image-picker`,
      window: { title: `Change image for ${this._nodeData(node, map).label}` },
      pickImage: (path) => this._replacePlaceImage(map.id, node.id, path)
    });
    await this._imagePicker.render({ force: true });
  }

  async _replacePlaceImage(mapId, nodeId, path) {
    if (typeof path !== "string" || !getMediaType(path)) {
      ui.notifications.warn("Choose a gallery image or video for this place.");
      return false;
    }
    const saved = await this._editMap(mapId, (map) => {
      const node = map.nodes.find((entry) => entry.id === nodeId);
      if (!node) throw new Error("The place was removed from the Scene Map.");
      node.imageOverride = path;
    });
    if (saved) ui.notifications.info("Place image updated.");
    return saved;
  }

  async _editPlaceText(target) {
    const map = this._map();
    const node = map?.nodes.find((entry) => entry.id === target.dataset.nodeId);
    if (!node || !game.user?.isGM) return;
    const place = this._nodeData(node, map);
    const text = await this._prompt("Edit place text", { editPlaceText: true, place },
      "Save", (_event, button) => ({
        mapLabel: button.form.elements.mapLabel.value.trim(),
        mapCaption: button.form.elements.mapCaption.value.trim()
      }));
    if (!text) return;
    // Saving one field should leave the other free to follow its source text.
    const changes = {};
    if (text.mapLabel !== place.label) changes.mapLabel = text.mapLabel === place.defaultLabel ? "" : text.mapLabel;
    if (text.mapCaption !== place.caption) changes.mapCaption = text.mapCaption === place.defaultCaption ? "" : text.mapCaption;
    if (!Object.keys(changes).length) return;
    const saved = await this._editMap(map.id, (latest) => {
      const current = latest.nodes.find((entry) => entry.id === node.id);
      if (!current) throw new Error("This place was removed from the Scene Map.");
      Object.assign(current, changes);
    });
    if (saved) ui.notifications.info("Place text saved.");
  }

  async _visitNode(target) {
    if (this._suppressClick || this._travelPending) return;
    const map = this._map();
    const id = target.dataset.nodeId;
    const node = map?.nodes.find((entry) => entry.id === id);
    if (!node) return;
    if (this._linkMode) {
      const from = this._linkFrom;
      this._linkFrom = from === id ? "" : id;
      if (from && from !== id) {
        this._linkFrom = "";
        await this._editMap(map.id, (entry) => toggleSceneMapLink(entry, from, id));
      } else this.render({ force: false });
      return;
    }
    await this._groupHere(target);
  }

  async _groupHere(target) {
    if (this._suppressClick || this._travelPending) return;
    await this._saveQueue;
    if (this._travelPending) return;
    const map = this._map();
    const id = target.dataset.nodeId;
    const node = map?.nodes.find((entry) => entry.id === id);
    if (!node) return;
    this._travelPending = true;
    this.element?.classList.add("is-traveling");
    try {
      const moved = await travelSceneMap({
        mapId: map.id, nodeId: id, scene: this.gallery?._getSelectedScene(), gallery: this.gallery
      });
      if (moved) ui.notifications.info(`Group moved to ${this._nodeData(node, map).label}.`);
    } catch (error) {
      console.error(`${MODULE_ID} | Could not travel to the Scene Map place`, error);
      ui.notifications.error(error.message || "Could not travel to this place.");
    } finally {
      this._travelPending = false;
      this.element?.classList.remove("is-traveling");
    }
  }

  async _saveNodeScene(target) {
    if (this._suppressClick || this._travelPending) return;
    await this._saveQueue;
    if (this._travelPending) return;
    const map = this._map();
    const node = map?.nodes.find((entry) => entry.id === target.dataset.nodeId);
    if (!node) return;
    const scene = node.sceneId ? game.scenes.get(node.sceneId) : this.gallery?._getSelectedScene();
    if (!scene) {
      ui.notifications.warn("Open a Foundry Scene before saving this place.");
      return;
    }
    if (!game.user?.isGM || !scene.isOwner) throw new Error("You cannot save this Scene.");
    this._travelPending = true;
    target.disabled = true;
    try {
      const sceneState = captureSceneMapState(scene);
      const tokens = Array.from(scene.tokens ?? []).filter((token) => token.baseActor ?? token.actor);
      const attachments = await Promise.all(tokens.map(async (token) => {
        const attachment = await makeSceneMapAttachment({ uuid: token.uuid });
        const source = getSceneMapTokenSource(token);
        const existing = node.tokens.find((entry) => entry.sourceTokenUuid === token.uuid
          || (source?.mapId === map.id && source?.nodeId === node.id && source?.id === entry.id));
        if (existing) attachment.id = existing.id;
        return attachment;
      }));
      const saved = await this._editMap(map.id, (entry) => {
        const place = entry.nodes.find((candidate) => candidate.id === node.id);
        if (!place) throw new Error("The place for this Scene was removed.");
        place.sceneState = sceneState;
        place.imageOverride = "";
        place.path = sceneState.background.src || place.path;
        place.tokens = attachments;
      });
      if (!saved) return;
      // Include original canvas tokens in place swapping, without creating duplicates.
      await markSceneMapTokens(scene, map.id, node.id, attachments);
      ui.notifications.info(`Scene saved: background, grid, view, and ${attachments.length} character${attachments.length === 1 ? "" : "s"}.`);
    } finally {
      this._travelPending = false;
      target.disabled = false;
      if (this.rendered) await this.render({ force: false });
    }
  }

  _showCharacters(target) {
    this._tokenNodeId = target.dataset.nodeId;
    this.render({ force: false });
  }

  _hideCharacters() {
    this._tokenNodeId = "";
    this.render({ force: false });
  }

  async _attachCharacters(mapId, nodeId, data) {
    if (this._travelPending) {
      ui.notifications.warn("Wait for the Scene to finish loading before attaching characters.");
      return;
    }
    const attachments = await Promise.all(data.map((entry) => makeSceneMapAttachment(entry)));
    if (!attachments.length) return;
    this._tokenNodeId = nodeId;
    const saved = await this._editMap(mapId, (map) => {
      const node = map.nodes.find((entry) => entry.id === nodeId);
      if (!node) throw new Error("The place for these characters was removed.");
      node.tokens.push(...attachments);
    });
    if (saved) ui.notifications.info(`Attached ${attachments.length} character${attachments.length === 1 ? "" : "s"}. Load this place to use them.`);
  }

  async _attachSelectedTokens() {
    const selected = globalThis.canvas?.tokens?.controlled ?? [];
    if (!selected.length) {
      ui.notifications.warn("Select tokens on the Foundry canvas first, or drop Actors onto a place.");
      return;
    }
    await this._attachCharacters(this.mapId, this._tokenNodeId,
      selected.map((token) => ({ uuid: token.document.uuid })));
  }

  async _removeCharacter(target) {
    if (this._travelPending) return;
    const saved = await this._editMap(this.mapId, (map) => {
      const node = map.nodes.find((entry) => entry.id === this._tokenNodeId);
      if (node) node.tokens = node.tokens.filter((entry) => entry.id !== target.dataset.tokenId);
    });
    if (saved) ui.notifications.info("Character detached. Load this place again to update its tokens.");
  }

  async _removeNode(target) {
    const map = this._map();
    if (!map) return;
    const id = target.dataset.nodeId;
    await this._editMap(map.id, (entry) => removeSceneMapNode(entry, id));
  }

  _onRender(context, options) {
    super._onRender(context, options);
    const firstView = !this._views.has(this.mapId);
    this._events?.abort();
    this._events = new AbortController();
    const signal = this._events.signal;
    const root = this.element;
    root.querySelector("[data-role='map-select']")?.addEventListener("change", (event) => {
      this._selectMap(event.target.value);
    }, { signal });
    const viewport = root.querySelector(".mg-map-viewport");
    root.querySelector("[data-role='route-visibility']")?.addEventListener("change", (event) => {
      this._changeRouteVisibility(event);
    }, { signal });
    root.ownerDocument.addEventListener("pointerdown", (event) => {
      if (this._routeMenu && !event.target.closest(".mg-map-route-menu, .mg-map-link")) this._dismissRouteMenu();
    }, { signal, capture: true });
    viewport.addEventListener("pointerdown", (event) => this._pointerDown(event), { signal });
    viewport.addEventListener("pointermove", (event) => this._pointerMove(event), { signal });
    viewport.addEventListener("pointerup", (event) => this._pointerUp(event), { signal });
    viewport.addEventListener("pointercancel", () => this._cancelDrag(), { signal });
    viewport.addEventListener("lostpointercapture", () => this._cancelDrag(), { signal });
    viewport.addEventListener("wheel", (event) => {
      if (event.target.closest(".mg-map-route-menu")) return;
      event.preventDefault();
      this._zoom(Math.exp(-event.deltaY * 0.001), event.clientX, event.clientY);
    }, { signal, passive: false });
    root.addEventListener("dragover", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    }, { signal });
    root.addEventListener("drop", (event) => this._drop(event), { signal });
    root.addEventListener("keydown", (event) => {
      const link = event.target.closest(".mg-map-link");
      if (link && ["Enter", " "].includes(event.key)) {
        event.preventDefault();
        event.stopPropagation();
        this._openRouteMenu(link, event);
        return;
      }
      if (event.key === "Escape" && this._routeMenu) {
        event.preventDefault();
        event.stopPropagation();
        this._closeRouteMenu();
        return;
      }
      if (event.key !== "Escape" || !this._linkMode) return;
      event.preventDefault();
      event.stopPropagation();
      this._linkMode = false;
      this._linkFrom = "";
      this.render({ force: false });
    }, { signal });
    if (firstView) this._fitMap();
    else this._applyView();
    const menu = root.querySelector(".mg-map-route-menu");
    if (menu) {
      menu.style.left = `${Math.max(8, Math.min(this._routeMenu.x, viewport.clientWidth - menu.offsetWidth - 8))}px`;
      menu.style.top = `${Math.max(8, Math.min(this._routeMenu.y, viewport.clientHeight - menu.offsetHeight - 8))}px`;
      if (this._focusRouteMenu) menu.querySelector("input")?.focus();
    }
    this._focusRouteMenu = false;
  }

  _point(clientX, clientY) {
    const rect = this.element.querySelector(".mg-map-viewport").getBoundingClientRect();
    const view = this._view();
    return { x: (clientX - rect.left - view.x) / view.scale, y: (clientY - rect.top - view.y) / view.scale };
  }

  _visibleOrigin() {
    const view = this._view();
    return { x: (30 - view.x) / view.scale, y: (30 - view.y) / view.scale };
  }

  _applyView() {
    const view = this._view();
    const world = this.element?.querySelector(".mg-map-world");
    if (world) world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
    const output = this.element?.querySelector("[data-role='map-zoom']");
    if (output) output.textContent = `${Math.round(view.scale * 100)}%`;
  }

  _zoom(factor, clientX, clientY) {
    const viewport = this.element?.querySelector(".mg-map-viewport");
    if (!viewport || this._drag) return;
    const rect = viewport.getBoundingClientRect();
    const x = clientX ?? rect.left + rect.width / 2;
    const y = clientY ?? rect.top + rect.height / 2;
    const point = this._point(x, y);
    const view = this._view();
    view.scale = Math.min(2, Math.max(Math.min(0.05, view.scale), view.scale * factor));
    view.x = x - rect.left - point.x * view.scale;
    view.y = y - rect.top - point.y * view.scale;
    this._applyView();
  }

  _zoomIn() { this._zoom(1.2); }
  _zoomOut() { this._zoom(1 / 1.2); }

  _fitMap() {
    const map = this._map();
    const viewport = this.element?.querySelector(".mg-map-viewport");
    if (!viewport) return;
    const view = this._view();
    if (!map?.nodes.length) {
      Object.assign(view, { x: 40, y: 40, scale: 1 });
    } else {
      const minX = Math.min(...map.nodes.map((node) => node.x));
      const minY = Math.min(...map.nodes.map((node) => node.y));
      const width = Math.max(...map.nodes.map((node) => node.x)) + NODE_WIDTH - minX;
      const height = Math.max(...map.nodes.map((node) => node.y)) + NODE_HEIGHT - minY;
      view.scale = Math.min(1.2,
        Math.max(1, viewport.clientWidth - 80) / width,
        Math.max(1, viewport.clientHeight - 80) / height);
      view.x = (viewport.clientWidth - width * view.scale) / 2 - minX * view.scale;
      view.y = (viewport.clientHeight - height * view.scale) / 2 - minY * view.scale;
    }
    this._applyView();
  }

  _pointerDown(event) {
    if (this._drag || ![0, 1].includes(event.button) || event.target.closest("button")) return;
    const handle = event.target.closest("[data-role='node-handle']");
    if (!handle && event.target.closest(".mg-map-node, .mg-map-link, .mg-map-route-menu, input, select, .mg-map-empty")) return;
    const map = this._map();
    if (!map) return;
    event.preventDefault();
    event.stopPropagation();
    const id = handle?.closest(".mg-map-node")?.dataset.nodeId;
    const node = map.nodes.find((entry) => entry.id === id);
    const links = this.element.querySelectorAll(".mg-map-link");
    this._drag = {
      id, mapId: this.mapId, pointerId: event.pointerId,
      startX: event.clientX, startY: event.clientY,
      x: node?.x ?? this._view().x, y: node?.y ?? this._view().y,
      moved: false,
      card: handle?.closest(".mg-map-node"),
      lines: map.links.flatMap((link, index) => {
        if (!links[index]) return [];
        return [["1", link.from], ["2", link.to]]
          .filter(([, nodeId]) => nodeId === id)
          .flatMap(([suffix]) => Array.from(links[index].querySelectorAll("line"), (element) => ({ element, suffix })));
      })
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.classList.add("is-dragging");
  }

  _pointerMove(event) {
    const drag = this._drag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    if (drag.id) {
      drag.position = {
        x: Math.min(100000, Math.max(-100000, drag.x + dx / this._view().scale)),
        y: Math.min(100000, Math.max(-100000, drag.y + dy / this._view().scale))
      };
      const card = drag.card;
      if (card) {
        card.style.left = `${drag.position.x}px`;
        card.style.top = `${drag.position.y}px`;
      }
      for (const { element, suffix } of drag.lines) {
        element.setAttribute(`x${suffix}`, drag.position.x + NODE_WIDTH / 2);
        element.setAttribute(`y${suffix}`, drag.position.y + NODE_HEIGHT / 2);
      }
    } else {
      Object.assign(this._view(), { x: drag.x + dx, y: drag.y + dy });
      this._applyView();
    }
  }

  async _pointerUp(event) {
    const drag = this._drag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    this._drag = null;
    this._suppressClick = drag.moved;
    clearTimeout(this._clickTimer);
    this._clickTimer = setTimeout(() => { this._suppressClick = false; }, 100);
    event.currentTarget.classList.remove("is-dragging");
    event.currentTarget.releasePointerCapture(event.pointerId);
    if (drag.id && drag.position) {
      await this._editMap(drag.mapId, (map) => {
        const node = map.nodes.find((entry) => entry.id === drag.id);
        if (node) Object.assign(node, drag.position);
      });
    }
  }

  _cancelDrag() {
    if (!this._drag) return;
    this._drag = null;
    this.element?.querySelector(".mg-map-viewport")?.classList.remove("is-dragging");
    if (this.rendered) this.render({ force: false });
  }

  async _drop(event) {
    event.preventDefault();
    event.stopPropagation();
    const position = this._point(event.clientX, event.clientY);
    const mapId = this._map()?.id;
    if (!mapId) {
      ui.notifications.warn("Create a Scene Map before dropping media or Scenes.");
      return;
    }
    try {
      const media = event.dataTransfer?.getData(MEDIA_DRAG_TYPE);
      if (media) {
        const paths = JSON.parse(media);
        if (!Array.isArray(paths)) return;
        const nodeId = event.target.closest(".mg-map-node")?.dataset.nodeId;
        if (!nodeId) await this.addImages(paths, position);
        else if (paths.length === 1) await this._replacePlaceImage(mapId, nodeId, paths[0]);
        else ui.notifications.warn("Drop one gallery image to replace this place's artwork.");
        return;
      }
      const raw = event.dataTransfer?.getData("text/plain");
      if (!raw) return;
      const data = JSON.parse(raw);
      if (["Actor", "Token"].includes(data.type) && typeof data.uuid === "string") {
        const nodeId = event.target.closest("[data-node-id]")?.dataset.nodeId;
        if (!nodeId) {
          ui.notifications.warn("Drop characters onto a Scene Map place or its Characters panel.");
          return;
        }
        await this._attachCharacters(mapId, nodeId, [data]);
        return;
      }
      if (data.type !== "Scene" || typeof data.uuid !== "string") return;
      const scene = await fromUuid(data.uuid);
      if (scene?.documentName === "Scene" && game.scenes.get(scene.id) === scene) {
        await this._insertScene(scene.id, position, mapId);
      } else ui.notifications.warn("Add a Scene from this world to the Scene Map.");
    } catch (error) {
      console.error(`${MODULE_ID} | Could not drop onto Scene Map`, error);
      ui.notifications.error("Could not add this item to the Scene Map.");
    }
  }

  async close(options = {}) {
    if (this._imagePicker?.rendered) await this._imagePicker.close();
    await this._saveQueue;
    return super.close(options);
  }

  _onClose(options) {
    for (const [hook, id] of this._hookIds) Hooks.off(hook, id);
    this._events?.abort();
    clearTimeout(this._clickTimer);
    clearTimeout(this._refreshTimer);
    this._drag = null;
    this._routeMenu = null;
    this._views.clear();
    this._mapsCache = null;
    this._mapsSource = null;
    this.gallery = null;
    if (sceneMapApp === this) sceneMapApp = null;
    super._onClose(options);
  }
}
