import { expect, test } from "bun:test";
import { serve } from "./index";

test("serves custom models in the v2 catalog only on the catalog route", async () => {
  const server = await serve(import.meta.dir + "/examples", 0, "127.0.0.1");
  try {
    const url = new URL("/experimental/v2.0/api.json", server.url);
    const response = await fetch(url);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      demo: { id: "demo", models: {
        "demo-chat": { id: "demo-chat", limit: { context: 32768 },
          cost: { text: { input: { price: 0.5 }, output: { price: 1.5 } } } },
      } },
    });
    expect((await fetch(url, { method: "POST" })).ok).toBe(false);
    expect((await fetch(new URL("/provider.toml", url))).status).toBe(404);
    expect((await fetch(new URL("/health", url))).ok).toBe(true);
  } finally {
    server.stop(true);
  }
});
