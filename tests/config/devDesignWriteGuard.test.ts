import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isLocalDesignWriteRequest, createDesignWriterPlugin } from "../../vite.config";

// ---------------------------------------------------------------------------
// Test doubles for the connect req/res pair the Vite dev middleware receives.
// ---------------------------------------------------------------------------

interface FakeReq {
  method: string;
  headers: Record<string, string>;
  bodyConsumed: boolean;
  [Symbol.asyncIterator]: () => AsyncGenerator<Buffer>;
}

const fakeReq = (method: string, headers: Record<string, string>, body = ""): FakeReq => {
  const req: FakeReq = {
    method,
    headers,
    bodyConsumed: false,
    [Symbol.asyncIterator]: async function* () {
      req.bodyConsumed = true;
      yield Buffer.from(body, "utf-8");
    },
  };
  return req;
};

interface FakeRes {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
  setHeader: (k: string, v: string) => void;
  end: (b: string) => void;
}

const fakeRes = (): FakeRes => ({
  statusCode: 0,
  headers: {},
  body: "",
  setHeader(k, v) {
    this.headers[k] = v;
  },
  end(b) {
    this.body = b;
  },
});

/** Build the plugin, capture the middleware it registers, and return it. */
const middlewareFor = (target: string) => {
  const plugin = createDesignWriterPlugin({
    name: "test-writer",
    route: "/api/test-design",
    target,
    validate: (parsed: unknown) => (Array.isArray(parsed) ? null : "Expected array"),
  });
  let captured: ((req: unknown, res: unknown, next: () => void) => Promise<void>) | null = null;
  plugin.configureServer({
    middlewares: {
      use: (_route: string, fn: never) => {
        captured = fn;
      },
    },
  } as never);
  if (!captured) throw new Error("plugin registered no middleware");
  return captured as unknown as (req: unknown, res: unknown, next: () => void) => Promise<void>;
};

const LOCAL = { host: "localhost:5173" };

describe("isLocalDesignWriteRequest", () => {
  it("accepts every loopback Host form, with and without a port", () => {
    for (const host of [
      "localhost",
      "localhost:5173",
      "LOCALHOST:5173",
      "127.0.0.1",
      "127.0.0.1:5173",
      "[::1]",
      "[::1]:5173",
    ]) {
      expect(isLocalDesignWriteRequest({ host }), host).toBe(true);
    }
  });

  it("rejects a missing or non-string Host header", () => {
    expect(isLocalDesignWriteRequest({})).toBe(false);
    expect(isLocalDesignWriteRequest({ host: undefined })).toBe(false);
  });

  it("rejects non-loopback hosts, including lookalikes", () => {
    for (const host of [
      "artdle.loca.lt",
      "evil.com",
      "evil.com:5173",
      "localhost.evil.com",
      "127.0.0.1.evil.com",
      "192.168.1.15:5173",
      "127.0.0.2:5173",
      "[::2]:5173",
    ]) {
      expect(isLocalDesignWriteRequest({ host }), host).toBe(false);
    }
  });

  it("accepts an Origin whose host matches Host", () => {
    expect(
      isLocalDesignWriteRequest({ host: "127.0.0.1:5173", origin: "http://127.0.0.1:5173" }),
    ).toBe(true);
    expect(
      isLocalDesignWriteRequest({ host: "localhost:5173", origin: "http://localhost:5173" }),
    ).toBe(true);
  });

  it("rejects an Origin whose host differs from Host", () => {
    expect(isLocalDesignWriteRequest({ host: "localhost:5173", origin: "http://evil.com" })).toBe(
      false,
    );
    // Same host, different port is still a different origin host.
    expect(
      isLocalDesignWriteRequest({ host: "localhost:5173", origin: "http://localhost:4173" }),
    ).toBe(false);
  });

  it("rejects an unparseable Origin (opaque `null`, garbage)", () => {
    expect(isLocalDesignWriteRequest({ ...LOCAL, origin: "null" })).toBe(false);
    expect(isLocalDesignWriteRequest({ ...LOCAL, origin: "" })).toBe(false);
    expect(isLocalDesignWriteRequest({ ...LOCAL, origin: "not a url" })).toBe(false);
  });

  it("rejects anything carrying proxy-injected forwarding headers", () => {
    // A tunnel client that rewrites Host to the local target would otherwise
    // sail through the Host check; the forwarding headers give it away.
    for (const header of [
      "x-forwarded-host",
      "x-forwarded-for",
      "x-forwarded-proto",
      "forwarded",
    ]) {
      expect(isLocalDesignWriteRequest({ ...LOCAL, [header]: "whatever" }), header).toBe(false);
    }
  });
});

describe("design-writer middleware guard", () => {
  let dir: string;
  let target: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "artdle-design-"));
    target = path.join(dir, "out.json");
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("passes non-POST requests through to the next handler", async () => {
    const mw = middlewareFor(target);
    const res = fakeRes();
    let nexted = false;
    await mw(fakeReq("GET", LOCAL), res, () => {
      nexted = true;
    });
    expect(nexted).toBe(true);
    expect(res.statusCode).toBe(0);
  });

  it("403s a remote-host POST without reading the body or writing the file", async () => {
    const mw = middlewareFor(target);
    const req = fakeReq("POST", { host: "artdle.loca.lt" }, "[]");
    const res = fakeRes();
    await mw(req, res, () => {
      throw new Error("must not call next()");
    });
    expect(res.statusCode).toBe(403);
    expect(JSON.parse(res.body)).toEqual({ ok: false, error: "Forbidden" });
    expect(req.bodyConsumed).toBe(false);
    await expect(fs.access(target)).rejects.toThrow();
  });

  it("403s a cross-origin POST that spoofs a loopback Host", async () => {
    const mw = middlewareFor(target);
    const req = fakeReq("POST", { ...LOCAL, origin: "http://evil.com" }, "[]");
    const res = fakeRes();
    await mw(req, res, () => {
      throw new Error("must not call next()");
    });
    expect(res.statusCode).toBe(403);
    expect(req.bodyConsumed).toBe(false);
    await expect(fs.access(target)).rejects.toThrow();
  });

  it("keeps the payload validation and its original 400 message", async () => {
    const mw = middlewareFor(target);
    const res = fakeRes();
    await mw(fakeReq("POST", LOCAL, '{"nope":1}'), res, () => {
      throw new Error("must not call next()");
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body)).toEqual({ ok: false, error: "Expected array" });
    await expect(fs.access(target)).rejects.toThrow();
  });

  it("writes the file for a valid loopback POST", async () => {
    const mw = middlewareFor(target);
    const res = fakeRes();
    await mw(
      fakeReq("POST", { ...LOCAL, origin: "http://localhost:5173" }, '[{"id":"a"}]'),
      res,
      () => {
        throw new Error("must not call next()");
      },
    );
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ ok: true });
    expect(JSON.parse(await fs.readFile(target, "utf-8"))).toEqual([{ id: "a" }]);
  });

  it("500s on malformed JSON rather than throwing", async () => {
    const mw = middlewareFor(target);
    const res = fakeRes();
    await mw(fakeReq("POST", LOCAL, "{not json"), res, () => {
      throw new Error("must not call next()");
    });
    expect(res.statusCode).toBe(500);
    expect(JSON.parse(res.body).ok).toBe(false);
  });
});

describe("the three real design-writer routes are all guarded", () => {
  it("registers exactly the three known routes, each behind the guard", async () => {
    const config = (await import("../../vite.config")).default as {
      plugins: Array<unknown>;
    };
    const routes: string[] = [];
    const guarded: string[] = [];
    const pending: Array<Promise<void>> = [];
    for (const p of config.plugins.flat(Infinity as never) as Array<{
      configureServer?: (server: never) => void;
    }>) {
      if (typeof p?.configureServer !== "function") continue;
      p.configureServer({
        middlewares: {
          use: (
            route: string,
            fn: (req: unknown, res: unknown, next: () => void) => Promise<void>,
          ) => {
            if (!route.startsWith("/api/")) return;
            routes.push(route);
            // A remote-host POST must be refused by every one of them.
            const req = fakeReq("POST", { host: "artdle.loca.lt" }, "[]");
            const res = fakeRes();
            pending.push(
              Promise.resolve(fn(req, res, () => {})).then(() => {
                if (res.statusCode === 403) guarded.push(route);
              }),
            );
          },
        },
      } as never);
    }
    // Await the handlers rather than a timer: still correct if a future edit
    // puts an `await` ahead of the guard.
    await Promise.all(pending);
    expect(routes.sort()).toEqual([
      "/api/achievement-design",
      "/api/school-design",
      "/api/skill-design",
    ]);
    expect(guarded.sort()).toEqual(routes.sort());
  });
});
