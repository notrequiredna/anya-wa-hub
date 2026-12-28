import fsp from "node:fs/promises";
import path from "node:path";
import { ASSETS_DIR } from "#core/paths.js";

const CONNECTED_IMAGE_PATH = path.join(ASSETS_DIR, "CONNECTED_BANNER.jpg");

export async function connectedThumbnail() {
  try {
    return await fsp.readFile(CONNECTED_IMAGE_PATH);
  } catch {
    return await fsp.readFile(path.join(ASSETS_DIR, "THUMBNAIL.jpg"));
  }
}
