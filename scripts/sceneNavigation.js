import { MODULE_ID } from "./settings.js";
import { getAssignedSceneMap, getSceneMapDirection, getSceneMapNodeLabel } from "./sceneMapData.js";
import { travelSceneMap } from "./sceneMapTravel.js";
import { getSceneMapBoundaryPoint } from "./sceneMapGeometry.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
let navigation;
let registered = false;

function activeRoutes() {
  const scene = globalThis.canvas?.scene;
  if (!globalThis.canvas?.ready || !scene?.active) return [];
  const { map, node } = getAssignedSceneMap(scene);
  if (!map || !node) return [];
  return map.links.flatMap((link) => {
    if (!game.user.isGM && !link.playerVisible) return [];
    const targetId = link.from === node.id ? link.to : link.to === node.id ? link.from : null;
    const target = map.nodes.find((entry) => entry.id === targetId);
    if (!target || (target.sceneId && !game.scenes.has(target.sceneId))) return [];
    const direction = getSceneMapDirection(node, target);
    if (!direction) return [];
    return [{
      sceneId: scene.id, mapId: map.id, fromNodeId: node.id, nodeId: target.id,
      label: getSceneMapNodeLabel(target), direction,
      angle: Math.atan2(direction.y, direction.x) * 180 / Math.PI,
      hiddenRoute: !link.playerVisible, canTravel: game.user.isGM
    }];
  });
}

export class SceneNavigation extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-navigation`, tag: "nav", classes: ["mg-scene-navigation"],
    window: { frame: false, positioned: false },
    actions: {
      travel: async function (event, target) {
        event.preventDefault();
        event.stopPropagation();
        if (!game.user.isGM || this._pending) return;
        const route = this._routes?.find((entry) => entry.nodeId === target.dataset.nodeId);
        if (!route) return;
        this._pending = true;
        this._setDisabled();
        try {
          await travelSceneMap({ ...route, scene: game.scenes.get(route.sceneId) });
          ui.notifications.info(`Group moved to ${route.label}.`);
        } catch (error) {
          console.error(`${MODULE_ID} | Could not travel through the Scene marker`, error);
          ui.notifications.error(error.message || "Could not travel to this place.");
        } finally {
          this._pending = false;
          await this.render({ force: false });
        }
      }
    }
  };

  static PARTS = { markers: { template: `modules/${MODULE_ID}/templates/scene-navigation.hbs` } };

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    this._routes = activeRoutes();
    return { ...context, routes: this._routes };
  }

  _onRender(context, options) {
    super._onRender(context, options);
    this.element.setAttribute("aria-label", "Connected Scene routes");
    this._setDisabled();
    this.positionMarkers();
  }

  _setDisabled() {
    for (const button of this.element?.querySelectorAll("button") ?? []) {
      button.disabled = !!this._pending || !game.user.isGM;
    }
  }

  positionMarkers() {
    const canvas = globalThis.canvas;
    const rect = canvas?.dimensions?.sceneRect;
    const stage = canvas?.stage;
    const view = canvas?.app?.view?.getBoundingClientRect();
    if (!rect || !stage || !view || !this.element) return;
    // toGlobal refreshes transforms even when canvasPan fires before rendering.
    const topLeft = stage.toGlobal({ x: rect.x, y: rect.y });
    const bottomRight = stage.toGlobal({ x: rect.x + rect.width, y: rect.y + rect.height });
    const sidebar = ui.sidebar?.element;
    const sidebarRect = (sidebar?.[0] ?? sidebar)?.getBoundingClientRect?.();
    const right = sidebarRect?.width > 50 && sidebarRect.left > view.left
      ? Math.min(view.right, sidebarRect.left) : view.right;
    const available = {
      x: view.left + 90, y: view.top + 85,
      width: Math.max(1, right - view.left - 180), height: Math.max(1, view.bottom - view.top - 155)
    };
    const left = Math.max(available.x, view.left + topLeft.x);
    const top = Math.max(available.y, view.top + topLeft.y);
    const visibleRight = Math.min(available.x + available.width, view.left + bottomRight.x);
    const bottom = Math.min(available.y + available.height, view.top + bottomRight.y);
    const bounds = visibleRight > left && bottom > top
      ? { x: left, y: top, width: visibleRight - left, height: bottom - top } : available;
    const center = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
    const placed = [];
    for (const route of this._routes ?? []) {
      const button = this.element.querySelector(`[data-node-id="${CSS.escape(route.nodeId)}"]`);
      const point = getSceneMapBoundaryPoint(bounds, route.direction);
      if (!button || !point) continue;
      const size = button.getBoundingClientRect();
      const width = size.width || 44;
      const height = size.height || 44;
      let distance = Math.hypot(point.x - center.x, point.y - center.y);
      const step = Math.min(
        route.direction.x ? (width + 8) / Math.abs(route.direction.x) : Infinity,
        route.direction.y ? (height + 8) / Math.abs(route.direction.y) : Infinity
      );
      // Nearby routes can stack inward along their ray without changing bearing.
      while (distance > 0 && placed.some((other) => Math.abs(other.x - point.x) < (other.width + width) / 2 + 8
        && Math.abs(other.y - point.y) < (other.height + height) / 2 + 8)) {
        distance = Math.max(0, distance - step);
        point.x = center.x + route.direction.x * distance;
        point.y = center.y + route.direction.y * distance;
      }
      placed.push({ ...point, width, height });
      button.style.left = `${point.x}px`;
      button.style.top = `${point.y}px`;
    }
  }
}

export function registerSceneNavigationHooks() {
  if (registered) return;
  registered = true;
  navigation = new SceneNavigation();
  let refreshTimer;
  const refresh = () => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      navigation.render({ force: true }).catch((error) => {
        console.error(`${MODULE_ID} | Could not show Scene route markers`, error);
        ui.notifications.error("Could not show Scene route markers.");
      });
    }, 50);
  };
  for (const hook of ["canvasReady", "updateScene", "updateLevel", "deleteScene", "updateUser"]) Hooks.on(hook, refresh);
  Hooks.on("updateSetting", (setting) => {
    if (["sceneMaps", "imageMetadata", "imageTitles"].some((key) => setting.key === `${MODULE_ID}.${key}`)) refresh();
  });
  Hooks.on("canvasPan", () => navigation.positionMarkers());
  Hooks.on("canvasTearDown", () => {
    clearTimeout(refreshTimer);
    void navigation.close();
  });
  globalThis.addEventListener("resize", () => navigation.positionMarkers());
  refresh();
}
