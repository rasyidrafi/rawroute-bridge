import { join } from "node:path";
import { readdirSync } from "node:fs";

async function readEntry(path: string) {
  const entry = Bun.TOML.parse(await Bun.file(path).text()) as Record<string, unknown>;
  if (typeof entry.name !== "string" || !entry.name.trim()) {
    throw new Error(`Missing name in ${path}`);
  }
  return entry;
}

export async function loadCatalog(root: string) {
  const catalog: Record<string, unknown> = Object.create(null);
  for (const dir of readdirSync(root, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const path = join(root, dir.name);
    const provider = await readEntry(join(path, "provider.toml"));
    const models: Record<string, unknown> = Object.create(null);
    const modelDir = join(path, "models");
    for (const file of readdirSync(modelDir).sort()) {
      if (!file.endsWith(".toml")) continue;
      const model = await readEntry(join(modelDir, file));
      const id = model.id;
      if (typeof id !== "string" || !id.trim() || Object.hasOwn(models, id)) {
        throw new Error(`Missing or duplicate model ID in ${dir.name}/models/${file}`);
      }
      models[id] = model;
    }
    catalog[dir.name] = { ...provider, id: dir.name, models };
  }
  return catalog;
}

export async function serve(root: string, port: number, hostname: string) {
  const catalog = JSON.stringify(await loadCatalog(root));
  return Bun.serve({
    port, hostname,
    routes: {
      "/experimental/v2.0/api.json": { GET: () => new Response(catalog, { headers: { "Content-Type": "application/json" } }) },
      "/health": { GET: () => Response.json({ ok: true }) },
    },
    fetch: () => new Response("Not found", { status: 404 }),
  });
}

if (import.meta.main) {
  const server = await serve(join(import.meta.dir, "providers"),
    Number(process.env.PORT ?? 3000), process.env.HOST ?? "127.0.0.1");
  console.log(new URL("/experimental/v2.0/api.json", server.url).href);
}
