// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { VercelRequest, VercelResponse } from "@vercel/node";

type Handler = (req: VercelRequest, res: VercelResponse) => Promise<void>;

/** Fresh module per test: the rate limiter is module-level, per-instance state. */
async function loadHandler(): Promise<Handler> {
  vi.resetModules();
  const mod = await import("../../api/report-bug.js");
  return mod.default;
}

interface FakeRes {
  statusCode: number;
  body: unknown;
  status(code: number): FakeRes;
  json(body: unknown): FakeRes;
}

function fakeRes(): FakeRes {
  return {
    statusCode: 0,
    body: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

interface ReqOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  ip?: string;
}

function fakeReq(opts: ReqOptions = {}): VercelRequest {
  return {
    method: opts.method ?? "POST",
    headers: {
      host: "artdle-web.vercel.app",
      "x-forwarded-for": opts.ip ?? "203.0.113.7",
      ...opts.headers,
    },
    body: "body" in opts ? opts.body : { title: "Crash on ascend", body: "Steps to reproduce…" },
    socket: { remoteAddress: "127.0.0.1" },
  } as unknown as VercelRequest;
}

async function call(handler: Handler, opts: ReqOptions = {}): Promise<FakeRes> {
  const res = fakeRes();
  await handler(fakeReq(opts), res as unknown as VercelResponse);
  return res;
}

const ISSUE_URL = "https://github.com/mitoufle/Artdle-web/issues/1";
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.stubEnv("GITHUB_TOKEN", "test-token");
  vi.stubEnv("GITHUB_REPO", "");
  fetchMock = vi.fn(
    async () => new Response(JSON.stringify({ html_url: ISSUE_URL }), { status: 201 }),
  );
  vi.stubGlobal("fetch", fetchMock); // no request ever leaves the test
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("api/report-bug", () => {
  it("rejects non-POST with 405 and never calls GitHub", async () => {
    const res = await call(await loadHandler(), { method: "GET" });
    expect(res.statusCode).toBe(405);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a cross-origin browser POST with 403", async () => {
    const res = await call(await loadHandler(), { headers: { origin: "https://evil.example" } });
    expect(res.statusCode).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("accepts a same-origin POST", async () => {
    const res = await call(await loadHandler(), {
      headers: { origin: "https://artdle-web.vercel.app" },
    });
    expect(res.statusCode).toBe(200);
  });

  it("returns 500 when the server has no GITHUB_TOKEN", async () => {
    vi.stubEnv("GITHUB_TOKEN", "");
    const res = await call(await loadHandler());
    expect(res.statusCode).toBe(500);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns 400 for a missing or non-string title/body", async () => {
    const handler = await loadHandler();
    expect(
      (await call(handler, { body: { title: 123, body: "x" }, ip: "198.51.100.1" })).statusCode,
    ).toBe(400);
    expect((await call(handler, { body: { title: "t" }, ip: "198.51.100.2" })).statusCode).toBe(
      400,
    );
    expect((await call(handler, { body: undefined, ip: "198.51.100.3" })).statusCode).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns 413 when the title or body is too large", async () => {
    const handler = await loadHandler();
    expect(
      (await call(handler, { body: { title: "t", body: "x".repeat(30_001) }, ip: "198.51.100.4" }))
        .statusCode,
    ).toBe(413);
    expect(
      (await call(handler, { body: { title: "t".repeat(201), body: "x" }, ip: "198.51.100.5" }))
        .statusCode,
    ).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("creates the issue on the default repo with the token and labels, returns its URL", async () => {
    const res = await call(await loadHandler());
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true, url: ISSUE_URL });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.github.com/repos/mitoufle/Artdle-web/issues");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer test-token");
    expect(JSON.parse(init.body as string)).toEqual({
      title: "Crash on ascend",
      body: "Steps to reproduce…",
      labels: ["bug", "in-game-report"],
    });
  });

  it("honors GITHUB_REPO", async () => {
    vi.stubEnv("GITHUB_REPO", "someone/elsewhere");
    await call(await loadHandler());
    expect(fetchMock.mock.calls[0]![0]).toBe(
      "https://api.github.com/repos/someone/elsewhere/issues",
    );
  });

  it("returns 502 when GitHub refuses, without leaking the token", async () => {
    fetchMock.mockResolvedValueOnce(new Response("nope", { status: 500 }));
    const res = await call(await loadHandler());
    expect(res.statusCode).toBe(502);
    expect(JSON.stringify(res.body)).not.toContain("test-token");
  });

  it("rate-limits one IP to 5 reports per window; other IPs are unaffected", async () => {
    const handler = await loadHandler();
    for (let i = 0; i < 5; i++) {
      expect((await call(handler, { ip: "192.0.2.10" })).statusCode).toBe(200);
    }
    expect((await call(handler, { ip: "192.0.2.10" })).statusCode).toBe(429);
    expect((await call(handler, { ip: "192.0.2.11" })).statusCode).toBe(200);
  });

  it("counts malformed attempts toward the limit (probing is throttled too)", async () => {
    const handler = await loadHandler();
    for (let i = 0; i < 5; i++) {
      expect((await call(handler, { ip: "192.0.2.20", body: { title: 1 } })).statusCode).toBe(400);
    }
    expect((await call(handler, { ip: "192.0.2.20" })).statusCode).toBe(429);
  });

  it("enforces the global ceiling (60/hour across all IPs) to protect the token quota", async () => {
    const handler = await loadHandler();
    for (let i = 0; i < 60; i++) {
      expect(
        (await call(handler, { ip: `10.0.${Math.floor(i / 250)}.${i % 250}` })).statusCode,
      ).toBe(200);
    }
    expect((await call(handler, { ip: "10.9.9.9" })).statusCode).toBe(429);
  });
});
