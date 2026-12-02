import { MODULE_ID } from "./settings.js";
import { getBackgroundTransitionDuration, getBackgroundTransitionEffect, getFadeToBlackBeforeTransition, resolveTransitionDuration } from "./backgroundTransitions.js";
import { createTransitionFilter, normalizeTransitionEffect, setTransitionProgress } from "./transitionEffects.js";
import { animateProgress, waitForRenderFrames, waitForTransitionResource } from "./animation.js";
import { getSceneMapTravelOffset, normalizeSceneMapDirection } from "./sceneMapGeometry.js";
import { createBlurredSceneImage, refreshSceneBackdrop, withBlackSceneBackdrop } from "./sceneBackdrop.js";
import { getSceneBackgroundDocument } from "./sceneBackground.js";

const SOCKET_EVENT = `module.${MODULE_ID}`;
const TRANSITION_TIMEOUT_MS = 40000;
const SCENE_READY_TIMEOUT_MS = 15000;
const SCENE_FRAME_OPTIONS = { maxFrameStep: 1000 / 30 };
const transitions = new Map();
let hooksRegistered = false;
let activationQueue = Promise.resolve();

function destroyTransition(record) {
  if (!record || record.destroyed) return;
  record.destroyed = true;
  clearTimeout(record.timeoutId);
  if (record.frameId) cancelAnimationFrame(record.frameId);
  for (const animation of record.animations) animation.cancel();
  transitions.delete(record.id);
  try {
    if (record.container) record.container.remove();
    else {
      record.sprite.filters = null;
      if (record.incoming) record.incoming.filters = null;
      record.filter?.destroy();
      record.application.destroy(true, { children: true, texture: true, baseTexture: true });
    }
  } catch (error) {
    console.warn(`${MODULE_ID} | Could not clean up the Scene transition`, error);
    record.application?.view?.remove();
  } finally {
    record.backdrop?.remove();
    record.resolve();
    Hooks.callAll(`${MODULE_ID}.transitionEnded`, record.id);
  }
}

// Adapted from Battle Transitions' createSnapshot. The independent overlay
// renderer survives Foundry tearing down the outgoing Scene's canvas objects.
function createSceneSnapshot({ refreshBackdrop = true } = {}) {
  const activeCanvas = globalThis.canvas;
  const renderer = activeCanvas?.app?.renderer;
  if (!activeCanvas?.ready || !renderer || !activeCanvas.stage || !globalThis.PIXI) return null;
  // canvasReady's debounced backdrop refresh can otherwise miss this capture.
  if (refreshBackdrop) refreshSceneBackdrop();
  const width = Math.max(1, Math.round(renderer.screen.width));
  const height = Math.max(1, Math.round(renderer.screen.height));
  const texture = PIXI.RenderTexture.create({ width, height, resolution: 1 });
  try {
    renderer.render(activeCanvas.stage, { renderTexture: texture, clear: true });
    const snapshot = renderer.extract.canvas(texture);
    const context = snapshot.getContext("2d");
    if (!context) throw new Error("Could not create a Scene transition snapshot.");
    context.globalCompositeOperation = "destination-over";
    context.fillStyle = "#000000";
    context.fillRect(0, 0, width, height);
    return snapshot;
  } finally {
    texture.destroy(true);
  }
}

function createSlideLayer(snapshot, direction) {
  const layer = document.createElement("div");
  layer.classList.add("mg-scene-transition-layer");
  snapshot.classList.add("mg-scene-transition-layer");
  layer.appendChild(snapshot);
  // The second capture changes only the blur: native images, tokens, lighting,
  // and player fog remain identical. Keep this cover through the slide, then
  // crossfade only the destination's gradient back in after movement finishes.
  const background = direction ? withBlackSceneBackdrop(() => createSceneSnapshot({ refreshBackdrop: false })) : null;
  if (background) {
    background.classList.add("mg-scene-transition-layer");
    layer.appendChild(background);
  }
  return { layer, background };
}

function warmTransitionSprite(application, sprite) {
  const textures = application.renderer.texture;
  // An alpha-zero sprite is skipped by PIXI's renderer. Upload it explicitly
  // before starting the animation clock, including on slower player GPUs.
  if (typeof textures?.bind === "function") textures.bind(sprite.texture.baseTexture);
}

function slideTransform(x, y, record) {
  return `translate3d(${100 * x / record.width}%, ${100 * y / record.height}%, 0)`;
}

function animateSlideLayer(record, layer, keyframes, duration) {
  const animation = layer.animate(keyframes, {
    duration, easing: "cubic-bezier(0.33, 0, 0.67, 1)", fill: "forwards"
  });
  record.animations.push(animation);
  return animation.finished.then(() => true, (error) => {
    if (record.destroyed) return false;
    throw error;
  });
}

async function waitForSceneView(record) {
  const started = performance.now();
  let stableFrames = 0;
  while (!record.destroyed && performance.now() - started < SCENE_READY_TIMEOUT_MS) {
    const activeCanvas = globalThis.canvas;
    if (record.levelId && activeCanvas?.ready && !activeCanvas.loading
      && activeCanvas.scene?.id === record.sceneId && activeCanvas.level?.id !== record.levelId) {
      destroyTransition(record);
      return null;
    }
    // In v14 canvasReady fires before Foundry's native transition unhides root.
    if (activeCanvas?.ready && !activeCanvas.loading && activeCanvas.scene?.id === record.sceneId
      && activeCanvas.root?.visible !== false && matchesTransitionTarget(record, activeCanvas)) {
      if (++stableFrames >= 3) return activeCanvas;
    } else stableFrames = 0;
    await waitForRenderFrames(1);
  }
  return null;
}

function matchesTransitionTarget(record, activeCanvas) {
  const target = record.target;
  if (record.levelId && activeCanvas.level?.id !== record.levelId) return false;
  if (target.width && activeCanvas.dimensions?.sceneWidth !== target.width) return false;
  if (target.height && activeCanvas.dimensions?.sceneHeight !== target.height) return false;
  // On a native Scene switch, Foundry can choose a different destination
  // Level for each user. Its ready canvas supplies that user's incoming view.
  if (target.levelId && activeCanvas.level?.id !== target.levelId) return true;
  if (target.path === undefined) return true;
  const document = getSceneBackgroundDocument(activeCanvas.scene);
  if ((document?.background?.src || null) !== target.path) return false;
  const source = activeCanvas.primary?.backgroundSource;
  if (!target.path) return !source;
  // A replicated document and a preloaded asset do not mean that Foundry has
  // drawn it yet, especially for two places sharing the same Scene document.
  const expected = record.expectedTexture?.baseTexture?.resource?.source;
  return !!expected && (source === expected
    || activeCanvas.primary?.background?.texture?.baseTexture === record.expectedTexture.baseTexture);
}

function setTransitionTarget(record, target) {
  if (!record || !target || typeof target !== "object") return;
  if (typeof target.levelId === "string") record.target.levelId = target.levelId;
  for (const key of ["width", "height"]) {
    if (Number.isFinite(target[key]) && target[key] > 0) record.target[key] = target[key];
  }
  if (target.path !== null && typeof target.path !== "string") return;
  const path = target.path || null;
  record.target.path = path;
  if (record.path === path) return;
  record.path = path;
  record.expectedTexture = null;
  record.resourceReady = path && typeof foundry.canvas?.loadTexture === "function"
    ? waitForTransitionResource(foundry.canvas.loadTexture(path)).then((texture) => {
      if (record.path === path) record.expectedTexture = texture;
    }).catch((error) => {
      console.warn(`${MODULE_ID} | Could not preload the destination image`, error);
    }) : Promise.resolve();
}

function getTransitionTarget(scene, path) {
  const document = getSceneBackgroundDocument(scene);
  return { path: document ? document.background?.src || null : path, width: scene.width, height: scene.height,
    levelId: document?.documentName === "Level" ? document.id : null };
}

function prepareSceneTransition(id, sceneId, effect, direction = null, sourceSceneId = null, path = null, {
  fadeToBlack = getFadeToBlackBeforeTransition(), allowSameScene = false, levelId = null, duration: requestedDuration
} = {}) {
  direction = normalizeSceneMapDirection(direction);
  const duration = resolveTransitionDuration(requestedDuration);
  if (duration <= 0 || (!direction && effect === "none") || globalThis.document?.hidden
    || globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches
    || (sourceSceneId && globalThis.canvas?.scene?.id !== sourceSceneId)
    || (levelId && globalThis.canvas?.level?.id !== levelId)
    || (!direction && !allowSameScene && globalThis.canvas?.scene?.id === sceneId)) return null;
  // Only one screen cover can be visible on this client.
  for (const record of transitions.values()) destroyTransition(record);
  let application;
  let container;
  let filter;
  let backdrop;
  try {
    const snapshot = createSceneSnapshot();
    if (!snapshot) return null;
    const useCompositor = !!direction || effect === "fade";
    if (useCompositor && !direction && fadeToBlack) {
      // Hold the outgoing blur behind ordinary fades. Route slides stay black
      // behind both images until movement finishes.
      // Each client uses its own view, preserving player vision and fog.
      backdrop = createBlurredSceneImage(snapshot, snapshot.width, snapshot.height);
      if (!backdrop) throw new Error("Could not create the Scene transition background.");
      backdrop.classList.add("mg-scene-transition-backdrop");
      backdrop.setAttribute("aria-hidden", "true");
    }
    let sprite;
    let fadeBackdrop;
    let outgoing;
    let outgoingBackground;
    if (useCompositor) {
      // Moving cached canvases uses the browser compositor instead of a second
      // WebGL context competing with Foundry's scene loading on player GPUs.
      container = document.createElement("div");
      container.classList.add("mg-scene-slide");
      container.classList.toggle("is-route", !!direction);
      ({ layer: outgoing, background: outgoingBackground } = createSlideLayer(snapshot, direction));
      container.appendChild(outgoing);
    } else {
      application = new PIXI.Application({
        width: snapshot.width, height: snapshot.height, resolution: 1,
        backgroundAlpha: 0, autoStart: false, antialias: false
      });
      sprite = new PIXI.Sprite(PIXI.Texture.from(snapshot));
      sprite.eventMode = "none";
      application.stage.addChild(sprite);
      try {
        filter = createTransitionFilter(effect);
        if (filter) sprite.filters = [filter];
      } catch (error) {
        console.warn(`${MODULE_ID} | Could not create ${effect}; using Fade`, error);
      }
      setTransitionProgress(sprite, filter, 1);
      if (fadeToBlack) {
        // Blur this client's visible view so player fog and vision stay intact.
        const blurred = createBlurredSceneImage(snapshot, snapshot.width, snapshot.height);
        if (!blurred) throw new Error("Could not create the Scene transition background.");
        fadeBackdrop = new PIXI.Sprite(PIXI.Texture.from(blurred));
        fadeBackdrop.width = snapshot.width;
        fadeBackdrop.height = snapshot.height;
        fadeBackdrop.alpha = 0;
        fadeBackdrop.eventMode = "none";
        application.stage.addChild(fadeBackdrop);
        warmTransitionSprite(application, fadeBackdrop);
      }
      application.renderer.render(application.stage);
    }
    const view = container ?? application.view;
    view.classList.add("mg-scene-transition");
    view.setAttribute("aria-hidden", "true");
    if (backdrop) document.body.appendChild(backdrop);
    document.body.appendChild(view);
    let resolve;
    const done = new Promise((complete) => { resolve = complete; });
    const record = {
      id, sceneId, application, container, outgoing, outgoingBackground, width: snapshot.width, height: snapshot.height,
      sprite, filter, backdrop, fadeBackdrop, duration, direction, resolve, done, animations: [],
      fadeToBlack, levelId, target: {},
      completeRequested: false, revealing: false, destroyed: false
    };
    // Warm the destination on every client before taking its incoming snapshot.
    record.resourceReady = Promise.resolve();
    if (path) setTransitionTarget(record, { path });
    record.timeoutId = setTimeout(() => destroyTransition(record), TRANSITION_TIMEOUT_MS);
    transitions.set(id, record);
    Hooks.callAll(`${MODULE_ID}.transitionStarted`, id);
    let fadeReady = Promise.resolve();
    if (fadeToBlack) {
      if (direction) {
        if (outgoingBackground) {
          // Keep the current image intact while fading only its blur to black.
          outgoingBackground.style.opacity = "0";
          fadeReady = animateSlideLayer(record, outgoingBackground, [{ opacity: 0 }, { opacity: 1 }], duration / 4);
        }
      } else if (container) {
        fadeReady = animateSlideLayer(record, outgoing, [{ opacity: 1 }, { opacity: 0 }], duration / 2);
      } else {
        fadeReady = animateProgress(duration / 2, (progress) => {
          const eased = progress * progress * (3 - 2 * progress);
          fadeBackdrop.alpha = eased;
          application.renderer.render(application.stage);
        }, () => !record.destroyed, SCENE_FRAME_OPTIONS);
      }
    }
    record.backdropReady = fadeReady.catch((error) => {
      console.warn(`${MODULE_ID} | Could not fade the Scene transition background`, error);
      destroyTransition(record);
    });
    return record;
  } catch (error) {
    const record = transitions.get(id);
    if (record) destroyTransition(record);
    else {
      container?.remove();
      backdrop?.remove();
      filter?.destroy();
      application?.destroy(true, { children: true, texture: true, baseTexture: true });
    }
    console.warn(`${MODULE_ID} | Could not prepare the Scene transition; switching immediately`, error);
    return null;
  }
}

async function revealScene(record) {
  if (!record || record.destroyed || record.revealing || !record.completeRequested) return;
  record.revealing = true;
  try {
    await record.backdropReady;
    await record.resourceReady;
    const activeCanvas = await waitForSceneView(record);
    if (record.destroyed) return;
    if (!activeCanvas) {
      console.warn(`${MODULE_ID} | Destination Scene did not finish drawing before the transition timed out`, record.sceneId);
      destroyTransition(record);
      return;
    }
    let incoming;
    let offset;
    if (record.container || record.fadeToBlack) {
      const snapshot = createSceneSnapshot();
      if (!snapshot) { destroyTransition(record); return; }
      if (record.container) {
        const slide = createSlideLayer(snapshot, record.direction);
        incoming = slide.layer;
        record.incomingBackground = slide.background;
        incoming.classList.add("is-incoming");
        incoming.style.opacity = "0";
        if (record.direction) {
          offset = getSceneMapTravelOffset(record.direction, record.width, record.height);
          incoming.style.transform = slideTransform(offset.x, offset.y, record);
        }
        record.container.appendChild(incoming);
      } else {
        incoming = new PIXI.Sprite(PIXI.Texture.from(snapshot));
        incoming.eventMode = "none";
        incoming.width = record.width;
        incoming.height = record.height;
        record.application.stage.addChild(incoming);
        record.sprite.filters = null;
        if (record.filter) incoming.filters = [record.filter];
        setTransitionProgress(incoming, record.filter, 0);
        warmTransitionSprite(record.application, incoming);
      }
      record.incoming = incoming;
    }
    // Compile filters and finish texture setup while the outgoing cover is
    // still intact. The first movement frame then starts at zero progress.
    if (record.application) record.application.renderer.render(record.application.stage);
    await waitForRenderFrames(1);
    if (record.destroyed) return;
    const backgroundDuration = record.direction && record.incomingBackground ? record.duration / 4 : 0;
    const duration = record.direction
      ? record.duration - backgroundDuration - (record.fadeToBlack && record.outgoingBackground ? record.duration / 4 : 0)
      : record.fadeToBlack ? record.duration / 2 : record.duration;
    if (record.container) {
      const animations = [];
      if (record.direction) record.container.classList.add("is-moving");
      if (offset) animations.push(animateSlideLayer(record, record.outgoing, [
          { transform: slideTransform(0, 0, record) },
          { transform: slideTransform(-offset.x, -offset.y, record) }
        ], duration));
      animations.push(animateSlideLayer(record, incoming, [
        { transform: slideTransform(offset?.x ?? 0, offset?.y ?? 0, record), opacity: 0 },
        { transform: slideTransform(0, 0, record), opacity: 1 }
      ], duration));
      await Promise.all(animations);
      if (record.destroyed) return;
      if (record.direction) {
        record.container.classList.remove("is-moving");
        if (record.incomingBackground) {
          record.container.classList.add("is-restoring-background");
          await animateSlideLayer(record, record.incomingBackground, [{ opacity: 1 }, { opacity: 0 }], backgroundDuration);
        }
      }
      destroyTransition(record);
      return;
    }
    await animateProgress(duration, (progress) => {
      const eased = progress * progress * (3 - 2 * progress);
      if (incoming) setTransitionProgress(incoming, record.filter, eased);
      else setTransitionProgress(record.sprite, record.filter, 1 - eased);
      if (record.application) record.application.renderer.render(record.application.stage);
    }, () => !record.destroyed, SCENE_FRAME_OPTIONS);
    destroyTransition(record);
  } catch (error) {
    console.warn(`${MODULE_ID} | Could not render the Scene transition`, error);
    destroyTransition(record);
  }
}

function emitSceneTransition(type, id, sceneId, effect, cancelled = false, direction = null, sourceSceneId = null, path = null, options = {}) {
  game.socket?.emit(SOCKET_EVENT, { type, transitionId: id, sceneId, effect, cancelled, direction, sourceSceneId, path, ...options, userId: game.user.id });
}

export async function withSceneTransition(scene, operation, {
  direction = null, sourceSceneId = direction ? globalThis.canvas?.scene?.id : null, path = null,
  fadeToBlack = getFadeToBlackBeforeTransition(), allowSameScene = false, levelId = null
} = {}) {
  if (!game.user?.isGM) throw new Error("Only Game Masters can activate a Scene transition.");
  direction = normalizeSceneMapDirection(direction);
  const effect = getBackgroundTransitionEffect();
  const id = foundry.utils.randomID();
  const options = { fadeToBlack, allowSameScene, levelId, duration: getBackgroundTransitionDuration() };
  const record = prepareSceneTransition(id, scene.id, effect, direction, sourceSceneId, path, options);
  // Players may have effects enabled even if this GM disables them locally.
  let completed = false;
  try {
    emitSceneTransition("prepareSceneTransition", id, scene.id, effect, false, direction, sourceSceneId, path, options);
    if (record) await record.backdropReady;
    const result = await operation();
    const target = getTransitionTarget(scene, path);
    completed = true;
    emitSceneTransition("finishSceneTransition", id, scene.id, effect, false, null, null, null, { target });
    if (record) {
      setTransitionTarget(record, target);
      record.completeRequested = true;
      revealScene(record);
      await record.done;
    }
    return result;
  } finally {
    if (!completed) emitSceneTransition("finishSceneTransition", id, scene.id, effect, true);
    destroyTransition(record);
  }
}

export function activateSceneWithTransition(sceneOrId) {
  const operation = async () => {
    const scene = typeof sceneOrId === "string" ? game.scenes.get(sceneOrId) : sceneOrId;
    if (!scene) throw new Error("The selected Foundry Scene no longer exists.");
    return withSceneTransition(scene, async () => {
      await scene.activate();
      await scene.view();
      return scene;
    });
  };
  const result = activationQueue.then(operation, operation);
  activationQueue = result.catch(() => {});
  return result;
}

export function registerSceneTransitionHooks() {
  if (hooksRegistered) return;
  hooksRegistered = true;
  Hooks.on("canvasReady", () => {
    for (const record of transitions.values()) revealScene(record);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) for (const record of transitions.values()) destroyTransition(record);
  });
  game.socket?.on(SOCKET_EVENT, (message) => {
    if (!message || !["prepareSceneTransition", "finishSceneTransition"].includes(message.type)) return;
    if (typeof message.transitionId !== "string" || typeof message.sceneId !== "string") return;
    if (!game.users?.get(message.userId)?.isGM || message.userId === game.user.id) return;
    // Other GMs keep their own viewed Scene when a Scene is activated.
    if (game.user.isGM) return;
    if (message.type === "prepareSceneTransition") {
      if (!game.scenes?.get(message.sceneId)) return;
      prepareSceneTransition(message.transitionId, message.sceneId, normalizeTransitionEffect(message.effect),
        message.direction, message.sourceSceneId, typeof message.path === "string" ? message.path : null, {
          fadeToBlack: message.fadeToBlack === true, allowSameScene: message.allowSameScene === true,
          levelId: typeof message.levelId === "string" ? message.levelId : null, duration: message.duration
        });
      return;
    }
    const record = transitions.get(message.transitionId);
    if (!record || record.sceneId !== message.sceneId) return;
    if (message.cancelled) destroyTransition(record);
    else {
      setTransitionTarget(record, message.target);
      record.completeRequested = true;
      revealScene(record);
    }
  });
}
