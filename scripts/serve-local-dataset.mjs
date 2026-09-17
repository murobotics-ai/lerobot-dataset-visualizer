#!/usr/bin/env node
// Serve local LeRobot dataset folders over HTTP so the visualizer can read them.
//
// The app builds every URL as `${DATASET_URL}/{org}/{dataset}/resolve/main/{path}`,
// so this mounts each directory at that shape. Two things a plain static server
// (e.g. `python -m http.server`) gets wrong and this one handles:
//
//   1. Range requests — hyparquet reads parquet footers/column chunks with
//      `Range: bytes=...`, and <video> seeking needs 206 responses.
//   2. CORS — the player sets crossOrigin="anonymous" so the canvas colormap
//      pass can read pixels; without ACAO the videos never load.
//
// Usage:
//   node scripts/serve-local-dataset.mjs <dir> [<dir>...] [--port 8000] [--org local]
//
// Each <dir> is mounted at /{org}/{basename(dir)}/resolve/{any-rev}/...

import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { join, resolve, basename, sep } from "node:path";

const args = process.argv.slice(2);
const dirs = [];
let port = 8000;
let org = "local";

for (let i = 0; i < args.length; i++) {
  if (args[i] === "--port") port = Number(args[++i]);
  else if (args[i] === "--org") org = args[++i];
  else dirs.push(resolve(args[i]));
}

if (dirs.length === 0) {
  console.error(
    "usage: node scripts/serve-local-dataset.mjs <dataset-dir> [...] [--port 8000] [--org local]",
  );
  process.exit(1);
}

// repoId -> absolute root on disk
const mounts = new Map(dirs.map((d) => [`${org}/${basename(d)}`, d]));

const MIME = {
  ".json": "application/json",
  ".jsonl": "application/x-ndjson",
  ".parquet": "application/octet-stream",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".wav": "audio/wav",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".urdf": "application/xml",
  ".stl": "model/stl",
  ".dae": "model/vnd.collada+xml",
};

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "range, authorization, accept, content-type",
  "Access-Control-Expose-Headers":
    "content-length, content-range, accept-ranges, content-type",
};

function mimeFor(p) {
  const dot = p.lastIndexOf(".");
  return (
    (dot >= 0 && MIME[p.slice(dot).toLowerCase()]) || "application/octet-stream"
  );
}

// /{org}/{dataset}/resolve/{rev}/{path...} -> absolute file path, or null.
function resolveTarget(urlPath) {
  const decoded = decodeURIComponent(urlPath.replace(/^\/+/, ""));
  const parts = decoded.split("/");
  if (parts.length < 5 || parts[2] !== "resolve") return null;

  const repoId = `${parts[0]}/${parts[1]}`;
  const root = mounts.get(repoId);
  if (!root) return null;

  // parts[3] is the revision (main, v3.0, ...) — every mount is a single
  // checkout on disk, so the revision is accepted and ignored.
  const rel = parts.slice(4).join("/");
  const target = resolve(join(root, rel));
  // Traversal guard: the resolved path must stay inside the mount.
  if (target !== root && !target.startsWith(root + sep)) return null;
  return target;
}

const server = createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, CORS);
    return res.end();
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, CORS);
    return res.end();
  }

  const urlPath = new URL(req.url, "http://localhost").pathname;

  if (urlPath === "/") {
    const body = JSON.stringify(
      { datasets: [...mounts.keys()], root: Object.fromEntries(mounts) },
      null,
      2,
    );
    res.writeHead(200, { ...CORS, "Content-Type": "application/json" });
    return res.end(req.method === "HEAD" ? undefined : body);
  }

  const target = resolveTarget(urlPath);
  if (!target) {
    res.writeHead(404, CORS);
    return res.end();
  }

  let info;
  try {
    info = await stat(target);
  } catch {
    // 404 is load-bearing: the v3 metadata walker stops on the first missing
    // file-000, and several optional-file lookups rely on a clean miss.
    res.writeHead(404, CORS);
    return res.end();
  }
  if (!info.isFile()) {
    res.writeHead(404, CORS);
    return res.end();
  }

  const size = info.size;
  const headers = {
    ...CORS,
    "Content-Type": mimeFor(target),
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
  };

  const range = req.headers.range;
  const match = range && /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (match) {
    const [, rawStart, rawEnd] = match;
    let start, end;
    if (rawStart === "") {
      // Suffix range: `bytes=-N` means the last N bytes (hyparquet's footer read).
      const suffix = Number(rawEnd);
      if (!suffix) {
        res.writeHead(416, { ...headers, "Content-Range": `bytes */${size}` });
        return res.end();
      }
      start = Math.max(0, size - suffix);
      end = size - 1;
    } else {
      start = Number(rawStart);
      end = rawEnd === "" ? size - 1 : Math.min(Number(rawEnd), size - 1);
    }

    if (start > end || start >= size) {
      res.writeHead(416, { ...headers, "Content-Range": `bytes */${size}` });
      return res.end();
    }

    res.writeHead(206, {
      ...headers,
      "Content-Range": `bytes ${start}-${end}/${size}`,
      "Content-Length": end - start + 1,
    });
    if (req.method === "HEAD") return res.end();
    return createReadStream(target, { start, end }).pipe(res);
  }

  res.writeHead(200, { ...headers, "Content-Length": size });
  if (req.method === "HEAD") return res.end();
  createReadStream(target).pipe(res);
});

server.listen(port, () => {
  console.log(`local dataset server → http://localhost:${port}`);
  for (const [repoId, root] of mounts) {
    console.log(`  ${repoId}  ←  ${root}`);
    console.log(`    visualizer: http://localhost:3000/${repoId}/episode_0`);
  }
  console.log(`\nSet DATASET_URL=http://localhost:${port} in .env.local`);
});
