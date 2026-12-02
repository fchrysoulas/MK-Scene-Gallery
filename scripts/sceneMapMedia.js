import { RETURN_IMAGE_FLAG } from "./settings.js";

const mimeTypes = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", avif: "image/avif",
  svg: "image/svg+xml", bmp: "image/bmp", apng: "image/apng", tiff: "image/tiff", tif: "image/tiff", ico: "image/x-icon",
  webm: "video/webm", mp4: "video/mp4", m4v: "video/mp4", ogv: "video/ogg", mp3: "audio/mpeg", ogg: "audio/ogg",
  oga: "audio/ogg", wav: "audio/wav", m4a: "audio/mp4", aac: "audio/aac", flac: "audio/flac", opus: "audio/ogg",
  mid: "audio/midi", basis: "application/octet-stream", ktx2: "image/ktx2", pdf: "application/pdf"
};
const extensions = new Set(Object.keys(mimeTypes));
const mediaKeys = new Set(["path", "src", "img", "icon", "thumb", "image", "imageOverride", "imagePath", "foreground",
  "background", "overlay", "overlayEffect", "texture", "subjectTexture", "effects", "sound", "poster", RETURN_IMAGE_FLAG]);

// Visit plain document sources and snapshots. Preserve embedded IDs and the
// structure of system and module data, including nested items and token deltas.
export function transformStrings(value, change, key = "") {
  if (typeof value === "string") return change(value, key);
  if (Array.isArray(value)) return value.map((entry) => transformStrings(entry, change, key));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([field, entry]) => [field, transformStrings(entry, change, field)]));
  }
  return value;
}

function extension(path) {
  return path.split(/[?#]/, 1)[0].split(".").pop().toLowerCase();
}

function fileReference(path) {
  return path && !/^(?:data:|#)/i.test(path) && (extensions.has(extension(path))
    || path.includes("*") || /^https?:\/\//i.test(path));
}

export function transformMedia(value, replace) {
  return transformStrings(value, (text, key) => {
    if (mediaKeys.has(key) && fileReference(text)) return replace(text);
    if (!text.includes("<")) return text;
    return text.replace(/<(?:img|video|audio|source)\b[^>]*>/gi, (tag) =>
      tag.replace(/(\s(?:src|poster)\s*=\s*)(["'])(.*?)\2/gi,
        (match, prefix, quote, src) => fileReference(src) ? prefix + quote + replace(src) + quote : match));
  });
}

function base64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(",") + 1));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export async function collectSceneMapMedia(data, wildcardFiles) {
  const paths = new Set();
  transformMedia(data, (path) => { paths.add(path); return path; });
  const media = [];
  const patterns = [];
  for (const path of paths) {
    try {
      if (path.includes("*")) {
        const files = wildcardFiles?.get(path)
          ?? (await foundry.applications.apps.FilePicker.implementation.browse("data", path, { wildcard: true })).files;
        if (!files?.length || files.some((file) => file.includes("*"))) throw new Error("No matching media.");
        patterns.push({ path, files });
        for (const file of files) paths.add(file);
        continue;
      }
      const url = new URL(/^(?:https?:)?\/\//i.test(path) ? path : foundry.utils.getRoute(path), location.origin);
      if (!["http:", "https:"].includes(url.protocol)) throw new Error("Unsupported media URL.");
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      const mime = blob.type.split(";")[0].toLowerCase();
      let ext = extension(path);
      if (!extensions.has(ext)) ext = Object.keys(mimeTypes).find((key) => mimeTypes[key] === mime);
      if (!blob.size || mime === "text/html" || !extensions.has(ext)) throw new Error("Unsupported or empty media file.");
      media.push({ path, ext, data: await base64(blob) });
    } catch (cause) {
      throw new Error(`Could not package media: ${path}`, { cause });
    }
  }
  return { media, patterns };
}

export function validateSceneMapMedia(bundle, sources) {
  const available = new Set();
  for (const item of bundle.media) {
    if (!item || typeof item.path !== "string" || !item.path || available.has(item.path) || !extensions.has(item.ext)
      || typeof item.data !== "string" || !item.data.length || item.data.length % 4
      || /[^A-Za-z0-9+/=]/.test(item.data) || item.data.slice(0, -2).includes("=")
      || /=([^=])/.test(item.data.slice(-2))) throw new Error("Invalid packaged media.");
    available.add(item.path);
  }
  for (const item of bundle.patterns) {
    if (!item?.path?.includes("*") || available.has(item.path) || !Array.isArray(item.files) || !item.files.length
      || item.files.some((path) => !available.has(path) || path.includes("*"))) throw new Error("Incomplete wildcard artwork.");
    available.add(item.path);
  }
  transformMedia(sources, (path) => {
    if (!available.has(path)) throw new Error(`The package is missing media: ${path}`);
    return path;
  });
}

export async function installSceneMapMedia(bundle, directory) {
  const picker = foundry.applications.apps.FilePicker.implementation;
  const paths = new Map();
  if (!bundle.media.length) return paths;
  await picker.createDirectory("data", directory);
  const media = new Map(bundle.media.map((item) => [item.path, item]));
  const upload = async (item, folder, name) => {
    const raw = atob(item.data);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    const file = new File([bytes], name, { type: mimeTypes[item.ext] });
    const result = await picker.upload("data", folder, file, {}, { notify: false });
    if (!result?.path || result.error) throw new Error(`Could not upload ${name} into ${folder}.`);
    return result.path;
  };
  for (const [index, pattern] of bundle.patterns.entries()) {
    const folder = `${directory}/tokens-${index + 1}`;
    const types = new Set(pattern.files.map((path) => media.get(path).ext));
    const glob = types.size === 1 ? `*.${media.get(pattern.files[0]).ext}` : "*";
    await picker.createDirectory("data", folder);
    for (const [number, path] of pattern.files.entries()) {
      const item = media.get(path);
      const uploaded = await upload(item, folder, `${number + 1}.${item.ext}`);
      paths.set(path, uploaded);
      paths.set(pattern.path, uploaded.slice(0, uploaded.lastIndexOf("/") + 1) + glob);
    }
  }
  const names = new Set();
  for (const item of bundle.media) {
    if (paths.has(item.path)) continue;
    let stem = item.path.split(/[?#]/, 1)[0].split("/").pop();
    try { stem = decodeURIComponent(stem); } catch { /* Use the literal filename. */ }
    stem = stem.replace(/\.[^.]*$/, "").replace(/[^\p{L}\p{N} _-]/gu, "-").trim().slice(0, 100) || "media";
    let name = `${stem}.${item.ext}`;
    for (let copy = 2; names.has(name.toLowerCase()); copy++) name = `${stem}-${copy}.${item.ext}`;
    names.add(name.toLowerCase());
    paths.set(item.path, await upload(item, directory, name));
  }
  return paths;
}
