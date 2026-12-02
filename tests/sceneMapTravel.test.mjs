import assert from "node:assert/strict";
import test from "node:test";
import { MODULE_ID, RETURN_IMAGE_FLAG } from "../scripts/settings.js";
import { getAssignedSceneMap, getSceneMapImagePath, getSceneMapNodeLabel, writeSceneMaps } from "../scripts/sceneMapData.js";
import { preloadLinkedSceneMapDestinations } from "../scripts/sceneMapPreload.js";
import { getSceneBackgroundDocument, setSceneBackground } from "../scripts/sceneBackground.js";
import { travelSceneMap } from "../scripts/sceneMapTravel.js";

function documentWithFlags(id, documentName, src) {
  const flags = new Map();
  return {
    id, documentName, background: { src },
    getFlag: (_, key) => flags.get(key),
    setFlag: async (_, key, value) => flags.set(key, value),
    unsetFlag: async (_, key) => flags.delete(key),
    async update(changes) {
      if ("background.src" in changes) this.background.src = changes["background.src"];
      const field = `flags.${MODULE_ID}.${RETURN_IMAGE_FLAG}`;
      if (field in changes) flags.set(RETURN_IMAGE_FLAG, changes[field]);
      if (`flags.${MODULE_ID}.-=${RETURN_IMAGE_FLAG}` in changes) flags.delete(RETURN_IMAGE_FLAG);
      return this;
    }
  };
}

function fixture(generation = 14) {
  const nodes = [
    { id: "gate", sceneId: "A", path: "old-gate.webp", x: 0, y: 0 },
    { id: "river", path: "river.webp", x: 50, y: 100 },
    { id: "hill", path: "hill.webp", x: 80, y: 100 },
    { id: "cave", sceneId: "B", path: "cave.webp", x: -70, y: 40 }
  ];
  const links = [["gate", "river"], ["river", "hill"], ["hill", "gate"], ["gate", "cave"]];
  const map = { id: "map", name: "Review", nodes, partyNodeId: "gate",
    links: links.map(([from, to]) => ({ from, to, playerVisible: true })) };
  const settings = new Map([["sceneMaps", [map]], ["tokenLayerTransitionMs", 0]]);
  const messages = [];
  globalThis.game = { user: { id: "gm", isGM: true }, release: { generation }, scenes: new Map(), actors: new Map(),
    socket: { emit: (_, message) => messages.push(message) },
    settings: { get: (_, key) => settings.get(key), set: async (_, key, value) => settings.set(key, value) } };
  globalThis.foundry = { utils: { randomID: () => "id", deepClone: structuredClone, fromUuid: async () => null },
    canvas: { loadTexture: async () => ({}) } };
  function addScene(id, src) {
    const scene = Object.assign(documentWithFlags(id, "Scene", src), {
      tokens: [], isOwner: true, name: id, width: 600, height: 400,
      async activate() { for (const entry of game.scenes.values()) entry.active = entry === this; },
      async view() { globalThis.canvas = { ready: true, scene: this, level: this.initialLevel }; }
    });
    if (generation >= 14) {
      scene.initialLevel = documentWithFlags(id + "-level", "Level", src);
      scene.levels = new Map([[scene.initialLevel.id, scene.initialLevel]]);
    }
    game.scenes.set(id, scene);
    return scene;
  }
  const gate = addScene("A", "current-gate.webp");
  const cave = addScene("B", "cave.webp");
  gate.active = true;
  gate.setFlag(MODULE_ID, "sceneMap", { mapId: map.id, nodeId: "gate" });
  gate.view();
  const gallery = { _displayImage: (path, scene, options) => setSceneBackground(scene, path, options),
    _recordRecentlyDisplayed: async () => {} };
  const travel = (fromNodeId, nodeId) => travelSceneMap({ mapId: map.id, scene: canvas.scene, fromNodeId, nodeId, gallery });
  return { gate, cave, map, settings, messages, travel, background: getSceneBackgroundDocument(gate) };
}

for (const generation of [13, 14]) {
  test(`v${generation} native artwork survives multiple image stops and refreshes after returning`, async () => {
    const { gate, map, travel, messages, background } = fixture(generation);
    await travel("gate", "river");
    assert.equal(background.getFlag(MODULE_ID, RETURN_IMAGE_FLAG), "current-gate.webp");
    assert.equal(getSceneMapImagePath(map.nodes[0], gate, map), "current-gate.webp");
    assert.equal(messages[0].levelId, generation === 14 ? background.id : null);
    await travel("river", "hill");
    await travel("hill", "gate");
    assert.equal(background.background.src, "current-gate.webp");
    assert.equal(background.getFlag(MODULE_ID, RETURN_IMAGE_FLAG), undefined);
    assert.equal(getAssignedSceneMap(gate).node.id, "gate");
    background.background.src = "";
    await travel("gate", "river");
    await travel("river", "gate");
    assert.equal(background.background.src || "", "");
  });
}

test("saved native artwork wins over a remembered departure and legacy image visits can return", async () => {
  const { gate, map, travel, background } = fixture();
  background.background.src = "river.webp";
  await gate.setFlag(MODULE_ID, "sceneMap", { mapId: map.id, nodeId: "river" });
  await travel("river", "gate");
  assert.equal(background.background.src, "old-gate.webp");
  await travel("gate", "river");
  game.settings.get(MODULE_ID, "sceneMaps")[0].nodes[0].sceneState = { background: { src: "saved.webp" } };
  await travel("river", "gate");
  assert.equal(background.background.src, "saved.webp");
  assert.equal(background.getFlag(MODULE_ID, RETURN_IMAGE_FLAG), undefined);
});

test("a missing image preserves the Scene and group, and can be retried", async () => {
  const { gate, background, travel, messages } = fixture();
  foundry.canvas.loadTexture = async () => null;
  await assert.rejects(travel("gate", "river"), /Could not load the destination image: river.webp/);
  assert.equal(messages.length, 0);
  assert.equal(background.background.src, "current-gate.webp");
  assert.equal(background.getFlag(MODULE_ID, RETURN_IMAGE_FLAG), undefined);
  assert.equal(getAssignedSceneMap(gate).map.partyNodeId, "gate");
  foundry.canvas.loadTexture = async () => ({});
  await travel("gate", "river");
  assert.equal(background.background.src, "river.webp");
});

test("a missing attached Actor leaves both the group marker and active Scene at the origin", async () => {
  const { gate, cave, map, travel, messages } = fixture();
  map.nodes[3].tokens = [{ id: "npc", actorUuid: "Actor.removed", name: "Ferryman" }];
  await assert.rejects(travel("gate", "cave"), /Ferryman.*Actor\.removed/);
  assert.deepEqual(messages, []);
  assert.equal(gate.active, true);
  assert.equal(canvas.scene, gate);
  assert.equal(getAssignedSceneMap(gate).map.partyNodeId, "gate");
  assert.equal(cave.getFlag(MODULE_ID, "sceneMap"), undefined);
});

test("arrival replaces a deleted map assignment and respects another existing assignment", async () => {
  const { cave, settings, travel } = fixture();
  await cave.setFlag(MODULE_ID, "sceneMap", { mapId: "deleted", nodeId: "obsolete" });
  await travel("gate", "cave");
  assert.equal(getAssignedSceneMap(cave).node.id, "cave");
  await travel("cave", "gate");
  const other = { id: "other", name: "Other map", nodes: [{ id: "home", sceneId: cave.id }], links: [] };
  settings.get("sceneMaps").push(other);
  await cave.setFlag(MODULE_ID, "sceneMap", { mapId: other.id, nodeId: "home" });
  await travel("gate", "cave");
  assert.equal(getAssignedSceneMap(cave).map.id, other.id);
});

test("custom place names label Scene and image arrows for GMs and players", () => {
  const { map, settings } = fixture();
  const [scene, image] = map.nodes;
  settings.set("imageMetadata", { [image.path]: { title: "Gallery title" } });
  scene.mapLabel = "Town gate";
  image.mapLabel = "Old ferry";
  for (const isGM of [true, false]) {
    game.user.isGM = isGM;
    assert.equal(getSceneMapNodeLabel(scene), "Town gate");
    assert.equal(getSceneMapNodeLabel(image), "Old ferry");
  }
  image.mapLabel = "";
  assert.equal(getSceneMapNodeLabel(image), "Gallery title");
});

test("player marker labels use the Scene navigation name and fall back to the Scene name", () => {
  const { cave, map } = fixture();
  cave.name = "Ambush by Wolves";
  cave.navName = "Quiet Clearing";
  assert.equal(getSceneMapNodeLabel(map.nodes[3]), cave.name);
  game.user.isGM = false;
  assert.equal(getSceneMapNodeLabel(map.nodes[3]), "Quiet Clearing");
  cave.navName = "";
  assert.equal(getSceneMapNodeLabel(map.nodes[3]), "Ambush by Wolves");
});

test("replacing artwork at the current place keeps its routes usable and preloads the new image for the return trip", async () => {
  const { gate, travel, background, map } = fixture();
  await travel("gate", "river");
  // An existing world can have an assignment from before image replacement was supported.
  await gate.setFlag(MODULE_ID, "sceneMap", { mapId: map.id, nodeId: "river" });
  const replace = (path) => writeSceneMaps(([latest]) => {
    latest.nodes.find((node) => node.id === "river").imageOverride = path;
  });
  await replace("river-dusk.webp");
  assert.equal(background.background.src, "river.webp");
  assert.equal(getAssignedSceneMap(gate).node.id, "river");
  await travel("river", "hill");
  const textures = [];
  foundry.canvas.loadTexture = async (path) => { textures.push(path); return {}; };
  await preloadLinkedSceneMapDestinations();
  assert.ok(textures.includes("river-dusk.webp"));
  assert.ok(!textures.includes("river.webp"));
  await travel("hill", "river");
  assert.equal(background.background.src, "river-dusk.webp");
  await replace("river-night.webp");
  const current = getAssignedSceneMap(gate);
  assert.equal(current.node.id, "river");
  assert.equal(current.map.partyNodeId, "river");
  assert.deepEqual(current.map.links, map.links);
  await travel("river", "gate");
  assert.equal(background.background.src, "current-gate.webp");
});

for (const generation of [13, 14]) {
  test(`v${generation} linked and saved Scenes use replacement artwork on arrival`, async () => {
    const { cave, map, travel } = fixture(generation);
    const node = map.nodes.find((entry) => entry.id === "cave");
    node.imageOverride = "cave-night.webp";
    await travel("gate", "cave");
    assert.equal(canvas.scene, cave);
    assert.equal(getSceneBackgroundDocument(cave).background.src, "cave-night.webp");
    await travel("cave", "gate");
    await writeSceneMaps(([latest]) => {
      const saved = latest.nodes.find((entry) => entry.id === "cave");
      saved.sceneState = { width: 1000, background: { src: "snapshot.webp", alpha: 0.5 } };
      saved.imageOverride = "cave-sunrise.webp";
    });
    const updates = [];
    const document = getSceneBackgroundDocument(cave);
    const update = document.update.bind(document);
    document.update = (changes, options) => { updates.push(changes); return update(changes, options); };
    await travel("gate", "cave");
    assert.equal(document.background.src, "cave-sunrise.webp");
    assert.ok(updates.some((changes) => changes["background.alpha"] === 0.5));
    assert.equal(getAssignedSceneMap(cave).node.sceneId, cave.id);
  });
}
