import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import FormDataPkg from "form-data";

/**
 * Queries Cobalt-compatible social media download API (used by GURU-Ai fb/ig/tiktok plugins).
 */
export async function fetchCobaltMedia(url, extraBody = {}) {
  const apiUrl = process.env.COBALT_API_URL || "https://api.mobahub.com/";
  const headers = {
    Accept: "application/json",
    "Content-Type": "application/json",
  };
  if (process.env.COBALT_API_KEY) {
    headers.Authorization = `Api-Key ${process.env.COBALT_API_KEY}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const res = await fetch(apiUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({
        url,
        filenameStyle: "pretty",
        downloadMode: "auto",
        ...extraBody,
      }),
      signal: controller.signal,
    });
    const data = await res.json();
    if (!res.ok || data?.status === "error") {
      throw new Error(data?.error?.code || data?.error?.message || `HTTP ${res.status}`);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

async function getIloveImgCredentials() {
  const res = await fetch("https://www.iloveimg.com/upscale-image");
  if (!res.ok) throw new Error(`Failed to load upscaler page (${res.status})`);
  const html = await res.text();
  const taskId = html.match(/ilovepdfConfig\.taskId\s*=\s*['"]([^'"]+)['"]/)?.[1];
  const token =
    html.match(/ilovepdfConfig\.token\s*=\s*['"]([^'"]+)['"]/)?.[1] ||
    html.match(/"token"\s*:\s*"([^"]+)"/)?.[1];
  if (!taskId || !token) {
    throw new Error("Could not extract upscaler session token.");
  }
  return { taskId, token };
}

/**
 * Upscales an image buffer or URL by 2x or 4x using iLoveIMG (ported from GURU-Ai).
 */
export async function upscaleImageBuffer(inputBufferOrUrl, scale = 4) {
  const { taskId, token } = await getIloveImgCredentials();

  let buffer = inputBufferOrUrl;
  if (typeof inputBufferOrUrl === "string" && /^https?:\/\//i.test(inputBufferOrUrl)) {
    const imgRes = await fetch(inputBufferOrUrl);
    if (!imgRes.ok) throw new Error(`Failed to fetch image URL (${imgRes.status})`);
    buffer = Buffer.from(await imgRes.arrayBuffer());
  }

  const tmpPath = path.join(os.tmpdir(), `anya_upscale_${crypto.randomUUID()}.jpg`);
  await fs.promises.writeFile(tmpPath, buffer);

  try {
    const stats = await fs.promises.stat(tmpPath);
    const uploadForm = new FormDataPkg();
    uploadForm.append("name", path.basename(tmpPath));
    uploadForm.append("chunk", "0");
    uploadForm.append("chunks", "1");
    uploadForm.append("task", taskId);
    uploadForm.append("preview", "1");
    uploadForm.append("pdfinfo", "0");
    uploadForm.append("pdfforms", "0");
    uploadForm.append("pdfresetforms", "0");
    uploadForm.append("v", "web.0");
    uploadForm.append("file", fs.createReadStream(tmpPath), {
      filename: path.basename(tmpPath),
      contentType: "image/jpeg",
      knownLength: stats.size,
    });

    const uploadRes = await fetch("https://api1g.iloveimg.com/v1/upload", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json",
        Origin: "https://www.iloveimg.com",
        Referer: "https://www.iloveimg.com/",
        ...uploadForm.getHeaders(),
      },
      body: uploadForm,
    });
    if (!uploadRes.ok) {
      throw new Error(`Upscale upload failed (${uploadRes.status})`);
    }
    const uploadJson = await uploadRes.json();
    if (!uploadJson.server_filename) {
      throw new Error("Upscale server did not return server_filename.");
    }

    const procForm = new FormDataPkg();
    procForm.append("task", taskId);
    procForm.append("server_filename", uploadJson.server_filename);
    procForm.append("scale", String(scale === 2 ? 2 : 4));

    const procRes = await fetch("https://api1g.iloveimg.com/v1/upscale", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "*/*",
        Origin: "https://www.iloveimg.com",
        Referer: "https://www.iloveimg.com/",
        ...procForm.getHeaders(),
      },
      body: procForm,
    });
    if (!procRes.ok) {
      throw new Error(`Upscale processing failed (${procRes.status})`);
    }

    const ct = procRes.headers.get("content-type") || "";
    if (ct.includes("application/json")) {
      const json = await procRes.json();
      throw new Error(json?.error?.message || "Unexpected JSON response from upscaler");
    }
    return Buffer.from(await procRes.arrayBuffer());
  } finally {
    await fs.promises.unlink(tmpPath).catch(() => {});
  }
}
