// Shared helpers for invoking Pi's native MCP client from local-inspection scripts.
import { existsSync } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

async function findPiMcpPackage(startDir) {
  let current = startDir;
  while (true) {
    const candidate = resolve(current, "node_modules/@earendil-works/pi-mcp/package.json");
    if (existsSync(candidate)) return candidate;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  throw new Error("Unable to locate @earendil-works/pi-mcp from installed @earendil-works/pi-coding-agent");
}

export async function loadPiMcp() {
  const piRoot = await realpath(
    new URL("../../packages/cli/node_modules/@earendil-works/pi-coding-agent", import.meta.url),
  );
  const pkgPath = await findPiMcpPackage(piRoot);
  const pkg = JSON.parse(await readFile(pkgPath, "utf8"));
  const rootExport = pkg.exports?.["."];
  const relEntry =
    (typeof rootExport === "string" ? rootExport : rootExport?.import) ?? pkg.main ?? "./dist/index.js";
  return import(pathToFileURL(resolve(dirname(pkgPath), relEntry)).href);
}

export function parseToolResponse(response) {
  if (response?.structuredContent !== undefined) return response.structuredContent;
  const textBlocks = (response?.content ?? [])
    .filter((item) => item?.type === "text" && typeof item.text === "string")
    .map((item) => item.text);
  const rawText = textBlocks.join("\n").trim();
  if (!rawText) return { rawText: "" };
  try {
    return JSON.parse(rawText);
  } catch {
    return { rawText };
  }
}
