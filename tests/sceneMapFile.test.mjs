import assert from "node:assert/strict";
import test from "node:test";
import { normalizeSceneMaps } from "../scripts/sceneMapData.js";
import { appendImportedSceneMap, parseSceneMapFile, serializeSceneMap } from "../scripts/sceneMapFile.js";

function exampleMap() {
  const [map] = normalizeSceneMaps([{
    id: "original", name: "Harbor", partyNodeId: "pier",
    nodes: [
      { id: "pier", path: "art/pier.webp", x: -180, y: 82, mapLabel: "Old pier", mapCaption: "At dusk",
        imageOverride: "art/dusk.webp", tokens: [{ id: "merchant", actorUuid: "Actor.merchant",
          tokenData: { x: 70, y: 30, flags: { example: { key: true } } } }],
        sceneState: { width: 900, height: 600, background: { src: "art/pier.webp", alpha: 0.6 }, preset: { gridSize: 75 } } },
      { id: "gates", sceneId: "scene-gates", x: 70, y: 50 },
      { id: "inn", path: "art/inn.webm", x: 10, y: 240 }
    ],
    links: [{ from: "pier", to: "gates", playerVisible: true }, { from: "pier", to: "inn", playerVisible: false }]
  }]);
  return map;
}

test("a Scene Map export round-trips the saved map and imports as an independent copy", () => {
  let sequence = 0;
  globalThis.foundry = { utils: { randomID: () => `new-${++sequence}` } };
  const original = exampleMap();
  const text = serializeSceneMap(original);
  const { map: parsed, bundle } = parseSceneMapFile(text);
  assert.equal(bundle, null);
  assert.deepEqual(parsed, original);
  const maps = [original];
  const imported = appendImportedSceneMap(maps, parsed);
  assert.notEqual(imported.id, original.id);
  assert.equal(imported.name, "Harbor (imported)");
  imported.nodes[0].tokens[0].tokenData.x = 0;
  assert.equal(original.nodes[0].tokens[0].tokenData.x, 70);
  assert.equal(appendImportedSceneMap(maps, parseSceneMapFile(text).map).name, "Harbor (imported 2)");
  assert.equal(appendImportedSceneMap([], parseSceneMapFile(text).map).name, "Harbor");
  const empty = { ...original, nodes: [], links: [], partyNodeId: "" };
  assert.deepEqual(parseSceneMapFile(serializeSceneMap(empty)).map, empty);
});

test("invalid files, unsupported versions and broken references are rejected before import", () => {
  assert.throws(() => parseSceneMapFile("{"), /valid Scene Map JSON/);
  assert.throws(() => parseSceneMapFile('{"name":"Foundry Scene"}'), /not a Scene Map export/);
  const file = JSON.parse(serializeSceneMap(exampleMap()));
  assert.throws(() => parseSceneMapFile(JSON.stringify({ ...file, version: 3 })), /version/);
  for (const corrupt of [
    (map) => { map.nodes.push(map.nodes[0]); },
    (map) => { map.links[1].to = "missing"; },
    (map) => { map.partyNodeId = "missing"; },
    (map) => { delete map.nodes[0].tokens[0].actorUuid; },
    (map) => { map.nodes[0].sceneState = {}; }
  ]) {
    const changed = structuredClone(file);
    corrupt(changed.map);
    assert.throws(() => parseSceneMapFile(JSON.stringify(changed)), /invalid/i);
  }
});
