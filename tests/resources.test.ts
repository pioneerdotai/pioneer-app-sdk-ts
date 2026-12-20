import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readAppResources } from "../src/server/index.js";

test("resource grants reject cross-installation keys and never echo credentials", async t => {
  const dir = await mkdtemp(join(tmpdir(), "pioneer-grants-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "resources.json");
  const installationId = "pa_" + "1".repeat(32);
  const credentials = installationId + ":" + "f".repeat(64) + "@host.microsandbox.internal";
  const pg = { url: "postgresql://" + credentials + ":4321/" + installationId, maxConnections: 8, poolSize: 4 };
  const kv = { url: "redis://" + credentials + ":4322/0", prefix: "app:" + installationId, lua: true };
  const base = { version: 1, installationId };
  for (const grant of [{ postgres: pg }, { kividb: kv }, { postgres: pg, kividb: kv }]) {
    await writeFile(file, JSON.stringify({ ...base, ...grant }));
    assert.deepEqual(await readAppResources(file), { installationId, ...grant });
  }
  for (const bad of [{}, { version: 2, postgres: pg }, { kividb: { ...kv, prefix: "*" } },
      { postgres: { ...pg, poolSize: 12 } }, { postgres: { ...pg, url: pg.url + "_other" } }]) {
    await writeFile(file, JSON.stringify({ ...base, ...bad }));
    await assert.rejects(readAppResources(file), { code: "sdk.invalid_resources" });
  }
});
