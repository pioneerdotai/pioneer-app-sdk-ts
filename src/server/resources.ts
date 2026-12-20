import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { failure } from "../error.js";

export interface AppResources {
  readonly installationId: string;
  readonly postgres?: Readonly<{ url: string; maxConnections: number; poolSize: number }>;
  readonly kividb?: Readonly<{ url: string; prefix: string; lua: boolean }>;
}

function fields(value: unknown, names: string[]): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).every(key => names.includes(key));
}

function endpoint(raw: unknown, scheme: string, id: string, path: string): raw is string {
  if (typeof raw !== "string") return false;
  const url = new URL(raw);
  return url.protocol === scheme && url.hostname === "host.microsandbox.internal"
    && url.username === id && /^[0-9a-f]{64}$/.test(url.password) && !!url.port
    && url.pathname === path && !url.search && !url.hash && url.href === raw;
}

/** Server processes only. Treat the returned URLs as passwords. */
export async function readAppResources(path = process.env.PIONEER_RESOURCES): Promise<AppResources> {
  if (!path || !isAbsolute(path)) throw failure("sdk.resources_missing");
  try {
    const file = await open(path, "r");
    let value: unknown;
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > 16384) throw Error();
      const bytes = Buffer.alloc(16385);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, null);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (offset > 16384) throw Error();
      value = JSON.parse(bytes.subarray(0, offset).toString("utf8"));
    } finally { await file.close(); }
    if (!fields(value, ["version", "installationId", "postgres", "kividb"])
        || value.version !== 1 || typeof value.installationId !== "string"
        || !/^pa_[a-f0-9]{32}$/.test(value.installationId)) throw Error();
    const { installationId: id, postgres: pg, kividb: kv } = value;
    if (pg === undefined && kv === undefined) throw Error();
    const resources: { installationId: string; postgres?: AppResources["postgres"]; kividb?: AppResources["kividb"] } = { installationId: id };
    if (pg !== undefined) {
      if (!fields(pg, ["url", "poolSize", "maxConnections"])
          || !endpoint(pg.url, "postgresql:", id, "/" + id)
          || typeof pg.poolSize !== "number" || !Number.isSafeInteger(pg.poolSize) || pg.poolSize < 1
          || typeof pg.maxConnections !== "number" || !Number.isSafeInteger(pg.maxConnections)
          || pg.maxConnections < pg.poolSize) throw Error();
      resources.postgres = Object.freeze({ url: pg.url, poolSize: pg.poolSize, maxConnections: pg.maxConnections });
    }
    if (kv !== undefined) {
      if (!fields(kv, ["url", "prefix", "lua"]) || !endpoint(kv.url, "redis:", id, "/0")
          || typeof kv.prefix !== "string" || kv.prefix !== "app:" + id || typeof kv.lua !== "boolean") throw Error();
      resources.kividb = Object.freeze({ url: kv.url, prefix: kv.prefix, lua: kv.lua });
    }
    return Object.freeze(resources);
  } catch { throw failure("sdk.invalid_resources"); }
}
