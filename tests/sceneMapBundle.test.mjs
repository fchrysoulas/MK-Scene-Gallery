import assert from "node:assert/strict";
import test from "node:test";
import { MODULE_ID } from "../scripts/settings.js";
import { normalizeSceneMaps } from "../scripts/sceneMapData.js";
import { parseSceneMapFile, serializeSceneMap } from "../scripts/sceneMapFile.js";
import { buildSceneMapBundle, restoreSceneMapFile } from "../scripts/sceneMapBundle.js";

function collection(type, records = []) {
  const docs = new Map();
  function add(data) {
    const doc = { id: data._id, uuid: type + "." + data._id, name: data.name, documentName: type,
      toObject: () => structuredClone(data), getFlag: (scope, key) => data.flags?.[scope]?.[key], delete: () => docs.delete(doc.id) };
    docs.set(doc.id, doc);
    return doc;
  }
  docs.documentClass = { create: async (data, options) => {
    assert.ok(options.keepId && options.keepEmbeddedIds);
    assert.ok(!docs.has(data._id));
    return add(data);
  } };
  records.forEach(add);
  return docs;
}

async function fixture(t, { localCopy = false } = {}) {
  const path = "worlds/source/maps/gate.webp";
  const portrait = "worlds/source/actors/gate.webp";
  const [map] = normalizeSceneMaps([{ id: "route", name: "Route", partyNodeId: "gate", nodes: [
    { id: "gate", sceneId: "city", path, x: -40, y: 80 },
    { id: "inn", path, x: 222, y: 25, tokens: [{ id: "friend", actorUuid: "Compendium.pack.npcs.Actor.a",
      sourceTokenUuid: "Scene.city.Token.t", img: portrait, tokenData: { actorId: "a", texture: { src: portrait } } }] }
  ], links: [{ from: "gate", to: "inn", playerVisible: true }] }]);
  const settings = new Map([["imageMetadata", { [path]: { title: "Gate", description: "At dusk", scenePreset: { journal: "j", playlist: "p" } } }]]);
  globalThis.game = { user: { isGM: true }, system: { id: "system" }, world: { id: "source" }, release: { generation: 14 },
    settings: { get: (_, k) => settings.get(k), set: async (_, k, v) => settings.set(k, v) },
    actors: collection("Actor", [{ _id: "a", name: "Locals", img: portrait, items: [{ _id: "blade", img: portrait }] }]),
    journal: collection("JournalEntry", [{ _id: "j", name: "Notes", pages: [{ _id: "page", text: { content: '<img src="' + path + '">' } }] }]),
    playlists: collection("Playlist", [{ _id: "p", name: "Theme", sounds: [{ _id: "s", playing: true, path: "audio/music.ogg" }] }]),
    scenes: collection("Scene", [{ _id: "city", name: "City", active: true, levels: [{ _id: "level", background: { src: path } }],
      notes: [{ _id: "note1", entryId: "j", pageId: "page" }], tokens: [{ _id: "t", actorId: "a", level: "level", flags: {
        [MODULE_ID]: { sceneMapToken: { mapId: map.id, nodeId: "gate", id: "npc" } } } } ] },
      { _id: "assigned", name: "Image canvas", tokens: [], flags: { [MODULE_ID]: { sceneMap: { mapId: map.id, nodeId: "inn", imagePath: path } } } }]) };
  const compendium = { documentName: "Actor", uuid: "Compendium.pack.npcs.Actor.a", toObject: () => ({ _id: "a", name: "Compendium actor", prototypeToken: { texture: { src: "art/crow*.png" } } }) };
  if (localCopy) game.actors.get("a")._stats = { compendiumSource: compendium.uuid };
  const uploads = new Map();
  let serial = 0;
  globalThis.foundry = { utils: { randomID: () => "id" + ++serial, getRoute: (p) => "/" + p,
    fromUuid: async (uuid) => uuid.startsWith("Compendium.") ? compendium : game.actors.get(uuid.slice(6)) }, applications: { apps: {
    FilePicker: { implementation: { browse: async () => ({ files: ["art/crow1.png", "art/crow2.png"] }), createDirectory: async () => {},
      upload: async (_, dir, file) => { const name = dir + "/" + file.name; uploads.set(name, await file.text()); return { path: name }; } } } } } };
  globalThis.location = { origin: "https://source.example" };
  globalThis.FileReader = class {
    async readAsDataURL(blob) { this.result = "data:;base64," + Buffer.from(await blob.arrayBuffer()).toString("base64"); this.onload(); }
  };
  t.mock.method(globalThis, "fetch", async (url) => new Response("contents of " + url.pathname, { headers: { "content-type": "application/octet-stream" } }));
  const bundle = await buildSceneMapBundle(map);
  const file = parseSceneMapFile(serializeSceneMap(map, bundle));
  // The target has unrelated documents using the same source IDs.
  game.world.id = "destination";
  game.actors = collection("Actor", [{ _id: "a", name: "Existing actor" }]);
  game.scenes = collection("Scene", [{ _id: "city", name: "Existing scene" }]);
  game.journal = collection("JournalEntry"); game.playlists = collection("Playlist");
  settings.clear();
  return { file, settings, uploads, path, portrait };
}

test("portable file imports across worlds with fresh documents, embedded IDs, assignments, images and actor links", async (t) => {
  const { file, uploads, settings, path, portrait } = await fixture(t);
  assert.equal(file.bundle.media.length, 5);
  const result = await restoreSceneMapFile(file);
  const [gate, inn] = result.nodes;
  const city = game.scenes.get(gate.sceneId).toObject();
  const assigned = [...game.scenes.values()].find((doc) => doc.name === "Image canvas");
  assert.equal(game.scenes.get("city").name, "Existing scene");
  assert.equal(game.actors.get("a").name, "Existing actor");
  assert.equal(city.active, false);
  assert.equal(city.levels[0].background.src, gate.path);
  assert.equal(city.tokens[0].level, city.levels[0]._id);
  assert.equal(city.tokens[0].flags[MODULE_ID].sceneMapToken.mapId, result.id);
  assert.equal(game.actors.get(city.tokens[0].actorId).name, "Locals");
  assert.deepEqual(assigned.getFlag(MODULE_ID, "sceneMap"), { mapId: result.id, nodeId: "inn", imagePath: gate.path });
  assert.equal(city.flags[MODULE_ID].sceneMap.nodeId, gate.id);
  const token = inn.tokens[0];
  assert.equal(token.sourceTokenUuid, `Scene.${gate.sceneId}.Token.t`);
  assert.equal(token.actorUuid, `Actor.${token.tokenData.actorId}`);
  const actor = game.actors.get(token.tokenData.actorId).toObject();
  assert.equal(actor.name, "Compendium actor");
  const wildcard = actor.prototypeToken.texture.src;
  assert.ok(wildcard.endsWith("/*.png"));
  assert.equal([...uploads.keys()].filter((p) => p.startsWith(wildcard.split("*")[0])).length, 2);
  assert.equal(uploads.get(gate.path), "contents of /" + path);
  assert.equal(uploads.get(token.img), "contents of /" + portrait);
  const metadata = settings.get("imageMetadata")[gate.path];
  assert.equal(metadata.description, "At dusk");
  assert.equal(city.notes[0].entryId, metadata.scenePreset.journal);
  assert.equal(game.journal.get(city.notes[0].entryId).toObject().pages[0].text.content, '<img src="' + gate.path + '">');
  const sound = game.playlists.get(metadata.scenePreset.playlist).toObject().sounds[0];
  assert.equal(sound.playing, false);
  assert.equal(uploads.get(sound.path), "contents of /audio/music.ogg");
  assert.deepEqual(result.links, file.map.links);
  assert.equal(result.partyNodeId, gate.id);
});

test("incomplete media and incompatible Actors are rejected before writes", async (t) => {
  const { file, uploads, settings } = await fixture(t);
  game.system.id = "other";
  await assert.rejects(restoreSceneMapFile(file), /game system/);
  game.system.id = file.bundle.system;
  file.bundle.media = file.bundle.media.filter((item) => item.path !== file.map.nodes[0].path);
  await assert.rejects(restoreSceneMapFile(file), /missing media/);
  assert.equal(uploads.size, 0);
  assert.equal(settings.size, 0);
  assert.equal(game.actors.size, 1);
});

test("a compendium attachment and a native token referring to the same world Actor stay linked to one copy", async (t) => {
  const { file } = await fixture(t, { localCopy: true });
  assert.equal(file.bundle.actors.length, 1);
  const map = await restoreSceneMapFile(file);
  const actorId = game.scenes.get(map.nodes[0].sceneId).toObject().tokens[0].actorId;
  assert.equal(map.nodes[1].tokens[0].actorUuid, "Actor." + actorId);
  assert.equal(game.actors.get(actorId).name, "Locals");
});

test("legacy map-only imports do not create documents or require uploads", async (t) => {
  const { file, uploads } = await fixture(t);
  const imported = await restoreSceneMapFile(parseSceneMapFile(serializeSceneMap(file.map)));
  assert.deepEqual(imported.nodes, file.map.nodes);
  assert.deepEqual(imported.links, file.map.links);
  assert.equal(game.actors.size, 1);
  assert.equal(game.scenes.size, 1);
  assert.equal(uploads.size, 0);
});

test("a failed final save rolls back only documents and metadata created by this import", async (t) => {
  const { file, settings } = await fixture(t);
  settings.set("imageMetadata", { existing: { title: "Original" } });
  game.settings.set = async (_, key, value) => {
    if (key === "sceneMaps") throw new Error("Write failed");
    settings.set(key, value);
  };
  await assert.rejects(restoreSceneMapFile(file), /Write failed/);
  assert.deepEqual([...game.actors.keys()], ["a"]);
  assert.deepEqual([...game.scenes.keys()], ["city"]);
  assert.equal(game.journal.size + game.playlists.size, 0);
  assert.deepEqual(settings.get("imageMetadata"), { existing: { title: "Original" } });
});
