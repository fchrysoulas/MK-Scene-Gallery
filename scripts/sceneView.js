import { MODULE_ID } from "./settings.js";

let registered = false;
const OBSERVER_ID = "mk-observer";

export function isSceneViewConstrained(scene) {
  if (!scene) return false;
  const mode = scene.getFlag(MODULE_ID, "viewBounds");
  if (mode === "on") return true;
  if (mode === "off") return false;
  return game.settings.get(MODULE_ID, "constrainSceneView") === true;
}

// Keep the entire viewport inside the padded Scene rectangle, at any zoom.
export function constrainSceneView(view, bounds, viewport) {
  if (![bounds?.x, bounds?.y, bounds?.width, bounds?.height, viewport?.width, viewport?.height]
    .every(Number.isFinite) || bounds.width <= 0 || bounds.height <= 0
    || viewport.width <= 0 || viewport.height <= 0) return view;
  const scale = Math.max(Number.isFinite(view.scale) && view.scale > 0 ? view.scale : 1,
    viewport.width / bounds.width, viewport.height / bounds.height);
  const originX = Number.isFinite(viewport.originX) ? viewport.originX : viewport.width / 2;
  const originY = Number.isFinite(viewport.originY) ? viewport.originY : viewport.height / 2;
  const minX = bounds.x + originX / scale;
  const minY = bounds.y + originY / scale;
  const maxX = bounds.x + bounds.width - (viewport.width - originX) / scale;
  const maxY = bounds.y + bounds.height - (viewport.height - originY) / scale;
  const x = Number.isFinite(view.x) ? view.x : bounds.x + bounds.width / 2;
  const y = Number.isFinite(view.y) ? view.y : bounds.y + bounds.height / 2;
  return { ...view, x: Math.min(Math.max(x, minX), Math.max(minX, maxX)),
    y: Math.min(Math.max(y, minY), Math.max(minY, maxY)), scale };
}

function constrainCanvasView(activeCanvas, view) {
  if (!activeCanvas.scene || !isSceneViewConstrained(activeCanvas.scene)) return view;
  // Observer returns null for ordinary clients and when its own limit is off.
  const observer = game.modules?.get(OBSERVER_ID);
  const limited = observer?.active && observer.api?.constrainSceneView?.(view);
  if (limited && [limited.x, limited.y, limited.scale].every(Number.isFinite) && limited.scale > 0) return limited;
  const dimensions = activeCanvas.dimensions;
  const screen = activeCanvas.app?.renderer?.screen;
  // rect includes Foundry's rounded grid padding; sceneRect only covers the image.
  const bounds = dimensions?.rect;
  return constrainSceneView(view, bounds, {
    width: screen?.width, height: screen?.height,
    originX: activeCanvas.stage?.position.x, originY: activeCanvas.stage?.position.y
  });
}

function sameView(stage, view) {
  return stage?.pivot?.x === view.x && stage.pivot.y === view.y && stage.scale.x === view.scale;
}

function refreshSceneView() {
  const activeCanvas = globalThis.canvas;
  if (activeCanvas?.ready && isSceneViewConstrained(activeCanvas.scene)
    && !sameView(activeCanvas.stage, activeCanvas._constrainView({}))) activeCanvas.pan({});
}

function registerLegacyObserverPan() {
  const observer = game.modules?.get(OBSERVER_ID);
  if (!observer?.active || observer.api?.constrainSceneView || game.user?.isGM
    || !game.settings.settings.has(`${OBSERVER_ID}.observerUserId`)
    || game.settings.get(OBSERVER_ID, "observerUserId") !== game.user?.id) return;
  const CanvasClass = foundry.canvas?.Canvas ?? globalThis.Canvas;
  const original = CanvasClass?.prototype.pan;
  if (typeof original !== "function") return;
  // Older observer cameras can request the same unreachable target every frame.
  // v14 invalidates darkness and vision masks even when pan cannot move the view.
  function pan(wrapped, ...args) {
    const [view] = args;
    if (this.ready && !this.loading && [view?.x, view?.y, view?.scale].every(Number.isFinite)
      && !sameView(this.stage, view) && sameView(this.stage, this._constrainView(view))) return;
    return wrapped(...args);
  }
  if (globalThis.libWrapper?.register) {
    const path = foundry.canvas?.Canvas ? "foundry.canvas.Canvas.prototype.pan" : "Canvas.prototype.pan";
    libWrapper.register(MODULE_ID, path, pan, "MIXED");
  } else {
    CanvasClass.prototype.pan = function (...args) { return pan.call(this, original.bind(this), ...args); };
  }
}

async function renderSceneViewSettings(app, element) {
  if (!game.user?.isGM) return;
  const root = element?.querySelector ? element : element?.[0];
  // The navigation button has the same data-tab as its panel.
  const section = root?.querySelector('.tab[data-tab="basics"], .tab[data-tab="basic"]');
  if (!section || section.querySelector("[data-mg-scene-view-bounds]")) return;
  try {
    const mode = app.document.getFlag(MODULE_ID, "viewBounds");
    const content = await foundry.applications.handlebars.renderTemplate(
      `modules/${MODULE_ID}/templates/scene-view-settings.hbs`, {
        fieldName: `flags.${MODULE_ID}.viewBounds`,
        options: [
          { value: "inherit", label: `Use module setting (${game.settings.get(MODULE_ID, "constrainSceneView") ? "on" : "off"})`, selected: !["on", "off"].includes(mode) },
          { value: "on", label: "On", selected: mode === "on" },
          { value: "off", label: "Off", selected: mode === "off" }
        ]
      }
    );
    if (section.isConnected && !section.querySelector("[data-mg-scene-view-bounds]")) section.insertAdjacentHTML("beforeend", content);
  } catch (error) {
    console.error(`${MODULE_ID} | Could not render Scene view settings`, error);
    ui.notifications.error("Could not show Scene view settings.");
  }
}

export function registerSceneViewHooks() {
  if (registered) return;
  const CanvasClass = foundry.canvas?.Canvas ?? globalThis.Canvas;
  const prototype = CanvasClass?.prototype;
  if (typeof prototype?._constrainView !== "function") {
    console.error(`${MODULE_ID} | Canvas._constrainView is unavailable; Scene view limits could not be installed.`);
    ui.notifications.error("Could not enable Scene view limits.");
    return;
  }
  if (globalThis.libWrapper?.register) {
    const path = foundry.canvas?.Canvas ? "foundry.canvas.Canvas.prototype._constrainView" : "Canvas.prototype._constrainView";
    libWrapper.register(MODULE_ID, path, function (wrapped, view) {
      return constrainCanvasView(this, wrapped(view));
    }, "WRAPPER");
  } else {
    const original = prototype._constrainView;
    prototype._constrainView = function (view) {
      return constrainCanvasView(this, original.call(this, view));
    };
  }
  registered = true;
  Hooks.once("ready", registerLegacyObserverPan);
  Hooks.on("renderSceneConfig", renderSceneViewSettings);
  Hooks.on("canvasReady", refreshSceneView);
  Hooks.on("updateScene", (scene) => {
    if (scene.id === globalThis.canvas?.scene?.id) refreshSceneView();
  });
  Hooks.on("updateSetting", (setting) => {
    if (setting.key === `${MODULE_ID}.constrainSceneView`) refreshSceneView();
  });
  refreshSceneView();
}
