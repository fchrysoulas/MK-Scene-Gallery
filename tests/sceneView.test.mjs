import test from "node:test";
import assert from "node:assert/strict";

let fixtureId = 0;
async function setup({ userId = "observer", api = {}, wrapper = false } = {}) {
  const hooks = new Map();
  globalThis.Hooks = { on: (name, fn) => hooks.set(name, fn), once: (name, fn) => hooks.set(name, fn) };
  class Canvas {
    ready = true;
    loading = false;
    draws = 0;
    scene = { id: "scene", getFlag: () => "on" };
    app = { renderer: { screen: { width: 100, height: 100 } } };
    dimensions = { rect: { x: 0, y: 0, width: 200, height: 200 } };
    stage = { position: { x: 50, y: 50 }, pivot: { x: 50, y: 50 }, scale: { x: 1 } };
    _constrainView({ x = this.stage.pivot.x, y = this.stage.pivot.y, scale = this.stage.scale.x }) {
      return { x, y, scale };
    }
    pan(view = {}) {
      const { x, y, scale } = this._constrainView(view);
      this.stage.pivot = { x, y };
      this.stage.scale.x = scale;
      this.draws++;
    }
  }
  globalThis.canvas = new Canvas();
  globalThis.foundry = { canvas: { Canvas } };
  globalThis.libWrapper = wrapper ? { register(_id, path, fn) {
    const name = path.split(".").at(-1);
    const original = Canvas.prototype[name];
    Canvas.prototype[name] = function (...args) { return fn.call(this, original.bind(this), ...args); };
  } } : undefined;
  globalThis.game = {
    user: { id: userId, isGM: userId === "gm" },
    modules: new Map([["mk-observer", { active: true, api }]]),
    settings: { settings: new Map([["mk-observer.observerUserId", {}]]), get: () => "observer" }
  };
  const { registerSceneViewHooks } = await import(`../scripts/sceneView.js?fixture=${++fixtureId}`);
  registerSceneViewHooks();
  hooks.get("ready")();
  return { canvas, hooks };
}

for (const wrapper of [false, true]) {
  test(`legacy Observer skips blocked pans and keeps real movement (libWrapper ${wrapper})`, async () => {
    const { canvas, hooks } = await setup({ wrapper });
    for (let frame = 0; frame < 180; frame++) canvas.pan({ x: -20, y: -20, scale: 1 });
    hooks.get("updateScene")(canvas.scene);
    assert.equal(canvas.draws, 0);
    canvas.pan({ x: 70, y: 80, scale: 1 });
    assert.deepEqual(canvas.stage.pivot, { x: 70, y: 80 });
    canvas.pan({ x: -20, y: -20, scale: 1 });
    assert.deepEqual(canvas.stage.pivot, { x: 50, y: 50 });
    canvas.pan({});
    canvas.loading = true;
    canvas.pan({ x: -20, y: -20, scale: 1 });
    assert.equal(canvas.draws, 4);
  });
}

test("ordinary players and GMs keep native pan handling", async () => {
  for (const userId of ["player", "gm"]) {
    const { canvas } = await setup({ userId });
    canvas.pan({ x: -20, y: -20, scale: 1 });
    assert.equal(canvas.draws, 1);
    assert.deepEqual(canvas.stage.pivot, { x: 50, y: 50 });
  }
});

test("supported Observer margins take precedence only while supplied", async () => {
  const api = { constrainSceneView: () => ({ x: 35, y: 65, scale: 1 }) };
  const { canvas } = await setup({ api });
  canvas.pan({ x: -20, y: 65, scale: 1 });
  assert.deepEqual(canvas.stage.pivot, { x: 35, y: 65 });
  api.constrainSceneView = () => null;
  canvas.pan({ x: -20, y: 65, scale: 1 });
  assert.deepEqual(canvas.stage.pivot, { x: 50, y: 65 });
});
