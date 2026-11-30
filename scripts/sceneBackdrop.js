import { MODULE_ID } from "./settings.js";

let registered = false;
let backdrop;
let refreshTimer;

export function createBlurredSceneImage(source, width, height) {
  const image = document.createElement("canvas");
  const scale = Math.min(1, 1280 / Math.max(width, height));
  image.width = Math.max(1, Math.round(width * scale));
  image.height = Math.max(1, Math.round(height * scale));
  const context = image.getContext("2d");
  if (!context) throw new Error("Could not create the blurred Scene background.");
  const sourceWidth = source.videoWidth || source.naturalWidth || source.width;
  const sourceHeight = source.videoHeight || source.naturalHeight || source.height;
  if (!(sourceWidth > 0) || !(sourceHeight > 0)) return null;

  const cover = Math.max(image.width / sourceWidth, image.height / sourceHeight) * 1.2;
  const drawWidth = sourceWidth * cover;
  const drawHeight = sourceHeight * cover;
  context.fillStyle = "#000000";
  context.fillRect(0, 0, image.width, image.height);
  context.filter = `blur(${Math.max(12, Math.min(image.width, image.height) * 0.04)}px)`;
  context.drawImage(source, (image.width - drawWidth) / 2, (image.height - drawHeight) / 2, drawWidth, drawHeight);
  context.filter = "none";

  // Normalize to an ellipse so every viewport edge reaches solid black.
  context.save();
  context.translate(image.width / 2, image.height / 2);
  context.scale(image.width / 2, image.height / 2);
  const fade = context.createRadialGradient(0, 0, 0.15, 0, 0, 1);
  fade.addColorStop(0, "rgba(0, 0, 0, 0.08)");
  fade.addColorStop(0.65, "rgba(0, 0, 0, 0.45)");
  fade.addColorStop(1, "#000000");
  context.fillStyle = fade;
  context.fillRect(-1, -1, 2, 2);
  context.restore();
  return image;
}

function clearBackdrop() {
  if (!backdrop) return;
  const record = backdrop;
  backdrop = null;
  if (!record.sprite.destroyed) record.sprite.destroy({ texture: true, baseTexture: true });
  record.primary.renderDirty = true;
}

function positionBackdrop() {
  const activeCanvas = globalThis.canvas;
  if (!backdrop || !activeCanvas?.ready || backdrop.primary !== activeCanvas.primary || backdrop.sprite.destroyed) return;
  const screen = activeCanvas.app.renderer.screen;
  const topLeft = activeCanvas.stage.toLocal({ x: 0, y: 0 });
  const bottomRight = activeCanvas.stage.toLocal({ x: screen.width, y: screen.height });
  backdrop.sprite.position.set(topLeft.x, topLeft.y);
  backdrop.sprite.width = bottomRight.x - topLeft.x;
  backdrop.sprite.height = bottomRight.y - topLeft.y;
  backdrop.primary.renderDirty = true;
}

export function refreshSceneBackdrop() {
  const activeCanvas = globalThis.canvas;
  const primary = activeCanvas?.ready ? activeCanvas.primary : null;
  const source = primary?.backgroundSource;
  if (!primary || !source || !globalThis.PIXI) {
    clearBackdrop();
    return;
  }
  const { width, height } = activeCanvas.app.renderer.screen;
  if (backdrop?.primary === primary && backdrop.source === source && backdrop.width === width
    && backdrop.height === height && !backdrop.sprite.destroyed) {
    positionBackdrop();
    return;
  }

  const image = createBlurredSceneImage(source, width, height);
  if (!image) { clearBackdrop(); return; }
  const sprite = new PIXI.Sprite(PIXI.Texture.from(image));
  sprite.name = `${MODULE_ID}.scene-backdrop`;
  sprite.eventMode = "none";
  sprite.interactive = false;
  // The primary group keeps lighting and player fog above this decoration.
  sprite.elevation = -Infinity;
  sprite.sortLayer = -1;
  sprite.sort = -Infinity;
  sprite.zIndex = -Infinity;
  try {
    primary.addChild(sprite);
    primary.sortChildren?.();
    clearBackdrop();
    backdrop = { primary, sprite, source, width, height };
    positionBackdrop();
  } catch (error) {
    if (!sprite.destroyed) sprite.destroy({ texture: true, baseTexture: true });
    throw error;
  }
}

// Capture the client's normal Scene and fog with only the decorative blur black.
// Both renders are synchronous, so the temporary tint never reaches the screen.
export function withBlackSceneBackdrop(capture) {
  const record = backdrop;
  if (!record || record.sprite.destroyed || record.primary !== globalThis.canvas?.primary) return null;
  const tint = record.sprite.tint;
  try {
    record.sprite.tint = 0x000000;
    record.primary.renderDirty = true;
    return capture();
  } finally {
    record.sprite.tint = tint;
    record.primary.renderDirty = true;
  }
}

function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    try {
      refreshSceneBackdrop();
    } catch (error) {
      clearBackdrop();
      console.error(`${MODULE_ID} | Could not show the blurred Scene background`, error);
      ui.notifications.error("Could not show the blurred Scene background.");
    }
  }, 100);
}

export function registerSceneBackdropHooks() {
  if (registered) return;
  registered = true;
  Hooks.on("canvasReady", scheduleRefresh);
  Hooks.on("drawPrimaryCanvasGroup", scheduleRefresh);
  Hooks.on("canvasPan", positionBackdrop);
  Hooks.on("updateScene", (scene) => {
    if (scene.id === globalThis.canvas?.scene?.id) scheduleRefresh();
  });
  Hooks.on("updateLevel", (level) => {
    if (level.id === globalThis.canvas?.level?.id) scheduleRefresh();
  });
  Hooks.on("canvasTearDown", () => {
    clearTimeout(refreshTimer);
    clearBackdrop();
  });
  globalThis.addEventListener("resize", scheduleRefresh);
  scheduleRefresh();
}
