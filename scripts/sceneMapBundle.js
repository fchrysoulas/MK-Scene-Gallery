import { MODULE_ID } from "./settings.js";
import { getSceneMapImagePath, writeSceneMaps } from "./sceneMapData.js";
import { appendImportedSceneMap } from "./sceneMapFile.js";
import { collectSceneMapMedia, installSceneMapMedia, transformMedia, transformStrings, validateSceneMapMedia } from "./sceneMapMedia.js";

function documentSource(document) {
  const data = document.toObject();
  delete data.folder;
  delete data._stats;
  delete data.sort;
  // User IDs and per-user camera positions belong to the source world.
  delete data._viewPosition;
  if (data.ownership) data.ownership = { default: data.ownership.default ?? 0 };
  return data;
}

function galleryEntries(map) {
  const paths = new Set();
  for (const node of map.nodes) {
    for (const path of [node.path, node.imageOverride, node.sceneState?.background?.src,
      getSceneMapImagePath(node, node.sceneId ? game.scenes.get(node.sceneId) : null, map)]) {
      if (path) paths.add(path);
    }
  }
  const metadata = game.settings.get(MODULE_ID, "imageMetadata") ?? {};
  const titles = game.settings.get(MODULE_ID, "imageTitles") ?? {};
  return Array.from(paths, (path) => {
    let filename = path.split("/").pop();
    try { filename = decodeURIComponent(filename); } catch { /* Preserve the source name. */ }
    return { path, metadata: { ...metadata[path], title: metadata[path]?.title || titles[path] || filename } };
  });
}

function linkedContent(map, scenes, gallery) {
  const journals = new Set();
  const playlists = new Set();
  const presets = [...map.nodes.map((node) => node.sceneState?.preset), ...gallery.map((entry) => entry.metadata.scenePreset)];
  for (const source of [...scenes, ...presets]) {
    if (source?.journal) journals.add(source.journal);
    if (source?.playlist) playlists.add(source.playlist);
  }
  for (const scene of scenes) {
    for (const note of scene.notes ?? []) if (note.entryId) journals.add(note.entryId);
  }
  return { journals, playlists };
}

export async function buildSceneMapBundle(map) {
  const sceneIds = new Set();
  const actorUuids = new Set();
  for (const scene of game.scenes.values()) {
    if (scene.getFlag(MODULE_ID, "sceneMap")?.mapId === map.id) sceneIds.add(scene.id);
  }
  for (const node of map.nodes) {
    if (node.sceneId) sceneIds.add(node.sceneId);
    for (const token of node.tokens) {
      actorUuids.add(token.actorUuid);
      const source = /^Scene\.([^.]+)\.Token\./.exec(token.sourceTokenUuid);
      if (source && game.scenes.has(source[1])) sceneIds.add(source[1]);
    }
  }
  const scenes = [];
  for (const id of sceneIds) {
    const scene = game.scenes.get(id);
    if (!scene) throw new Error(`The linked Scene ${id} is missing.`);
    const data = documentSource(scene);
    for (const token of data.tokens ?? []) if (token.actorId) actorUuids.add(`Actor.${token.actorId}`);
    scenes.push(data);
  }
  const actorsByUuid = new Map();
  const localCopies = new Map();
  for (const actor of game.actors.values()) {
    const source = actor._stats?.compendiumSource ?? actor.getFlag?.("core", "sourceId");
    if (source && !localCopies.has(source)) localCopies.set(source, actor);
  }
  const wildcardFiles = new Map();
  for (const uuid of actorUuids) {
    // Travel uses the world's copy of a compendium Actor when one exists.
    const actor = localCopies.get(uuid) ?? await foundry.utils.fromUuid(uuid);
    if (actor?.documentName !== "Actor") throw new Error(`The linked Actor ${uuid} is missing.`);
    const canonical = actor.uuid;
    const existing = actorsByUuid.get(canonical);
    if (existing) {
      if (uuid !== canonical) existing.aliases.push(uuid);
      continue;
    }
    const data = documentSource(actor);
    const pattern = data.prototypeToken?.texture?.src;
    if (pattern?.includes("*") && data.prototypeToken.randomImg && actor.getTokenImages && !wildcardFiles.has(pattern)) {
      wildcardFiles.set(pattern, await actor.getTokenImages());
    }
    actorsByUuid.set(canonical, { uuid: canonical, aliases: uuid === canonical ? [] : [uuid], data });
  }
  const actors = Array.from(actorsByUuid.values());
  const gallery = galleryEntries(map);
  const { journals, playlists } = linkedContent(map, scenes, gallery);
  const linkedDocuments = (ids, collection, type) => Array.from(ids, (id) => {
    const doc = collection?.get(id);
    if (!doc) throw new Error(`The linked ${type} ${id} is missing.`);
    return documentSource(doc);
  });
  const sources = { actors, scenes, gallery, journals: linkedDocuments(journals, game.journal, "Journal"),
    playlists: linkedDocuments(playlists, game.playlists, "Playlist") };
  const files = await collectSceneMapMedia({ map, ...sources }, wildcardFiles);
  return { system: game.system.id, ...sources, ...files };
}

function validateBundle(map, bundle) {
  if (![bundle.gallery, bundle.patterns, bundle.journals, bundle.playlists].every(Array.isArray)) throw new Error("Incomplete Scene Map bundle.");
  if (bundle.actors.length && bundle.system !== game.system.id) {
    throw new Error(`The bundled Actors require the ${bundle.system} game system.`);
  }
  const actors = new Set();
  for (const actor of bundle.actors) {
    if (!actor?.data?._id || !actor.data.name || !Array.isArray(actor.aliases)) {
      throw new Error("Invalid or duplicate bundled Actor.");
    }
    for (const uuid of [actor.uuid, ...actor.aliases]) {
      if (typeof uuid !== "string" || !uuid || actors.has(uuid)) throw new Error("Invalid or duplicate bundled Actor reference.");
      actors.add(uuid);
    }
  }
  const scenes = new Set();
  for (const scene of bundle.scenes) {
    if (!scene?._id || !scene.name || scenes.has(scene._id) || !Array.isArray(scene.tokens)) {
      throw new Error("Invalid or duplicate bundled Scene.");
    }
    scenes.add(scene._id);
    for (const token of scene.tokens) {
      if (token.actorId && !actors.has(`Actor.${token.actorId}`)) throw new Error("A Scene token's Actor is missing from the bundle.");
    }
  }
  for (const node of map.nodes) {
    if (node.sceneId && !scenes.has(node.sceneId)) throw new Error("A linked Scene is missing from the bundle.");
    if (node.tokens.some((token) => !actors.has(token.actorUuid))) throw new Error("An attached Actor is missing from the bundle.");
  }
  for (const entry of bundle.gallery) {
    if (typeof entry?.path !== "string" || !entry.path || ["__proto__", "constructor", "prototype"].includes(entry.path)
      || typeof entry.metadata !== "object" || !entry.metadata) throw new Error("Invalid bundled image metadata.");
  }
  const required = linkedContent(map, bundle.scenes, bundle.gallery);
  for (const key of ["journals", "playlists"]) {
    const docs = bundle[key];
    const ids = new Set(docs.map((doc) => doc?._id));
    if (docs.some((doc) => !doc?._id || !doc.name) || ids.size !== docs.length || [...required[key]].some((id) => !ids.has(id))) {
      throw new Error("Invalid linked Journal or Playlist.");
    }
  }
  const { actors: actorData, scenes: sceneData, gallery, journals, playlists } = bundle;
  validateSceneMapMedia(bundle, { map, actors: actorData, scenes: sceneData, gallery, journals, playlists });
}

export async function restoreSceneMapFile({ map, bundle }) {
  if (!game.user?.isGM) throw new Error("Only Game Masters can import Scene Maps.");
  const id = foundry.utils.randomID();
  const commit = async (data) => {
    let imported;
    await writeSceneMaps((maps) => { imported = appendImportedSceneMap(maps, data, id); });
    return imported;
  };
  if (!bundle) return commit(map);
  validateBundle(map, bundle);
  const directory = `worlds/${game.world.id}/${MODULE_ID}-${id}`;
  const uuids = new Map();
  for (const actor of bundle.actors) {
    const uuid = `Actor.${foundry.utils.randomID()}`;
    for (const source of [actor.uuid, ...actor.aliases]) uuids.set(source, uuid);
  }
  for (const scene of bundle.scenes) uuids.set(`Scene.${scene._id}`, `Scene.${foundry.utils.randomID()}`);
  for (const doc of bundle.journals) uuids.set(`JournalEntry.${doc._id}`, `JournalEntry.${foundry.utils.randomID()}`);
  for (const doc of bundle.playlists) uuids.set(`Playlist.${doc._id}`, `Playlist.${foundry.utils.randomID()}`);
  const importedUuids = new Set(uuids.values());
  const created = [];
  const addedMetadata = [];
  try {
    const paths = await installSceneMapMedia(bundle, directory);
    const rewrite = (source) => transformStrings(transformMedia(source, (path) => paths.get(path) ?? path), (text, key) => {
      if (uuids.has(text)) return uuids.get(text);
      if (key === "actorId") return uuids.get(`Actor.${text}`)?.slice(6) ?? text;
      if (key === "sceneId") return uuids.get(`Scene.${text}`)?.slice(6) ?? text;
      if (key === "journal" || key === "entryId") return uuids.get(`JournalEntry.${text}`)?.split(".")[1] ?? text;
      if (key === "playlist") return uuids.get(`Playlist.${text}`)?.split(".")[1] ?? text;
      // UUID links can occur inside rich text and can address embedded items or tokens.
      return text.replace(/\b(?:Compendium\.[\w-]+\.[\w-]+\.(?:Actor\.)?[\w-]+|(?:Actor|Scene|JournalEntry|Playlist)\.[\w-]+)\b/g,
        (uuid) => uuids.get(uuid) ?? uuid);
    });
    const create = async (collection, data, uuid) => {
      data._id = uuid.split(".")[1];
      delete data.folder;
      const doc = await collection.documentClass.create(data, { keepId: true, keepEmbeddedIds: true, renderSheet: false });
      if (!doc) throw new Error(`Could not create ${data.name}.`);
      created.push(doc);
      if (doc.uuid !== uuid) throw new Error(`Foundry did not retain the imported ID for ${data.name}.`);
    };
    for (const actor of bundle.actors) {
      const data = rewrite(actor.data);
      const uuid = uuids.get(actor.uuid);
      if (data.prototypeToken?.actorId) data.prototypeToken.actorId = uuid.slice(6);
      await create(game.actors, data, uuid);
    }
    for (const doc of bundle.journals) await create(game.journal, rewrite(doc), uuids.get(`JournalEntry.${doc._id}`));
    for (const doc of bundle.playlists) {
      const playlist = rewrite(doc);
      for (const sound of playlist.sounds ?? []) sound.playing = false;
      await create(game.playlists, playlist, uuids.get(`Playlist.${doc._id}`));
    }
    for (const source of bundle.scenes) {
      const scene = rewrite(source);
      scene.active = false;
      scene.flags ??= {};
      const flags = scene.flags[MODULE_ID] ??= {};
      const node = map.nodes.find((entry) => entry.sceneId === source._id);
      if (flags.sceneMap?.mapId === map.id) flags.sceneMap.mapId = id;
      else if (node) flags.sceneMap = { mapId: id, nodeId: node.id };
      else delete flags.sceneMap;
      for (const token of scene.tokens) {
        const tokenFlags = token.flags?.[MODULE_ID];
        if (tokenFlags?.sceneMapToken?.mapId === map.id) tokenFlags.sceneMapToken.mapId = id;
        else if (tokenFlags) delete tokenFlags.sceneMapToken;
      }
      await create(game.scenes, scene, uuids.get(`Scene.${source._id}`));
    }
    const importedMap = rewrite(map);
    for (const node of importedMap.nodes) {
      for (const token of node.tokens) {
        if (token.tokenData) token.tokenData.actorId = token.actorUuid.slice(6);
        if (token.sourceTokenUuid && !importedUuids.has(token.sourceTokenUuid.split(".").slice(0, 2).join("."))) {
          token.sourceTokenUuid = "";
        }
      }
    }
    const metadata = { ...game.settings.get(MODULE_ID, "imageMetadata") };
    for (const entry of bundle.gallery) {
      const path = paths.get(entry.path) ?? entry.path;
      if (Object.hasOwn(metadata, path)) continue;
      metadata[path] = rewrite(entry.metadata);
      addedMetadata.push(path);
    }
    if (addedMetadata.length) await game.settings.set(MODULE_ID, "imageMetadata", metadata);
    return await commit(importedMap);
  } catch (cause) {
    const cleanupErrors = [];
    for (const doc of created.reverse()) {
      try { await doc.delete(); } catch (error) { cleanupErrors.push(error); }
    }
    if (addedMetadata.length) {
      try {
        const metadata = { ...game.settings.get(MODULE_ID, "imageMetadata") };
        for (const key of addedMetadata) delete metadata[key];
        await game.settings.set(MODULE_ID, "imageMetadata", metadata);
      } catch (error) { cleanupErrors.push(error); }
    }
    if (cleanupErrors.length) console.error(`${MODULE_ID} | Could not clean up incomplete Scene Map import`, cleanupErrors);
    const files = bundle.media.length ? ` Any uploaded files are in ${directory}.` : "";
    throw new Error(`Scene Map import failed. ${cause.message}${files}`, { cause });
  }
}
