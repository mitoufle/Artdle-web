/// <reference types="vitest" />
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "node:path";
import fs from "node:fs/promises";

// ============================================================================
// Dev-only design-writer endpoints
//
// These middlewares OVERWRITE files in `src/config/` from an unauthenticated
// POST body. They exist so the in-app designers can round-trip a JSON spec back
// into the repo while working locally. `server.allowedHosts` is `true` and the
// dev server is regularly exposed through a tunnel, so without a guard anyone
// who learns the tunnel URL can rewrite repo files with arbitrary JSON.
//
// The guard below is deliberately strict: loopback `Host` only, no proxy
// forwarding headers, and a same-host `Origin` when one is present. Consequence
// worth knowing: the designers CANNOT be driven through a tunnel any more — use
// them from the machine running `vite dev`.
// ============================================================================

/** Exactly the three loopback authorities, with an optional port. */
const LOOPBACK_HOST_RE = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;

/**
 * Headers a reverse proxy / tunnel client injects. A direct browser hit to
 * localhost never sends them, so their mere presence is positive evidence the
 * request crossed a proxy — even when that proxy rewrote `Host` to the local
 * target (which several tunnel clients do, defeating a Host-only check).
 */
const PROXY_HEADERS = [
  "x-forwarded-host",
  "x-forwarded-for",
  "x-forwarded-proto",
  "forwarded",
] as const;

/**
 * True iff this request may drive a design-writer endpoint: it came from the
 * loopback interface, did not cross a proxy, and — if it declared an `Origin` —
 * that origin's host is the very host it addressed.
 *
 * Exported for `tests/config/devDesignWriteGuard.test.ts`.
 */
export const isLocalDesignWriteRequest = (
  headers: Record<string, string | string[] | undefined>,
): boolean => {
  const host = headers.host;
  if (typeof host !== "string" || !LOOPBACK_HOST_RE.test(host)) return false;

  for (const h of PROXY_HEADERS) {
    if (headers[h] !== undefined) return false;
  }

  const origin = headers.origin;
  if (origin !== undefined) {
    if (typeof origin !== "string") return false;
    let originHost: string;
    try {
      // Throws on the literal "null" opaque origin and on any garbage value.
      originHost = new URL(origin).host;
    } catch {
      return false;
    }
    if (originHost.toLowerCase() !== host.toLowerCase()) return false;
  }

  return true;
};

const sendJson = (res: any, statusCode: number, payload: unknown): void => {
  res.statusCode = statusCode;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(payload));
};

export interface DesignWriterOptions {
  /** Vite plugin name. */
  name: string;
  /** Middleware mount path, e.g. `/api/skill-design`. */
  route: string;
  /** Absolute path of the repo file this route overwrites. */
  target: string;
  /** Returns an error message for a rejected payload, or null when it is valid. */
  validate: (parsed: unknown) => string | null;
}

/**
 * Build one guarded design-writer plugin. The three real routes differ only in
 * their mount path, payload predicate, and target file — everything else
 * (method check, loopback guard, body read, error shapes) is shared here so the
 * guard cannot drift between them.
 *
 * Exported for `tests/config/devDesignWriteGuard.test.ts`.
 */
export const createDesignWriterPlugin = ({
  name,
  route,
  target,
  validate,
}: DesignWriterOptions) => ({
  name,
  configureServer(server: any) {
    server.middlewares.use(route, async (req: any, res: any, next: any) => {
      if (req.method !== "POST") return next();
      // Guard BEFORE the body is consumed — a rejected request must cost
      // nothing and leave the stream untouched.
      if (!isLocalDesignWriteRequest(req.headers ?? {})) {
        sendJson(res, 403, { ok: false, error: "Forbidden" });
        return;
      }
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = Buffer.concat(chunks).toString("utf-8");
        const parsed = JSON.parse(body);
        const error = validate(parsed);
        if (error !== null) {
          sendJson(res, 400, { ok: false, error });
          return;
        }
        await fs.writeFile(target, JSON.stringify(parsed, null, 2), "utf-8");
        sendJson(res, 200, { ok: true });
      } catch (e) {
        sendJson(res, 500, { ok: false, error: String(e) });
      }
    });
  },
});

const skillDesignWriterPlugin = createDesignWriterPlugin({
  name: "artdle-skill-design-writer",
  route: "/api/skill-design",
  target: path.resolve(__dirname, "src/config/skillTreeDesign.json"),
  validate: (parsed: any) => (parsed?.version !== 1 ? "Bad version" : null),
});

const schoolDesignWriterPlugin = createDesignWriterPlugin({
  name: "artdle-school-design-writer",
  route: "/api/school-design",
  target: path.resolve(__dirname, "src/config/schoolResearches.json"),
  validate: (parsed) => (Array.isArray(parsed) ? null : "Expected array"),
});

const achievementDesignWriterPlugin = createDesignWriterPlugin({
  name: "artdle-achievement-design-writer",
  route: "/api/achievement-design",
  target: path.resolve(__dirname, "src/config/achievementsDesign.json"),
  validate: (parsed) => (Array.isArray(parsed) ? null : "Expected array"),
});

export default defineConfig({
  plugins: [
    react(),
    skillDesignWriterPlugin,
    schoolDesignWriterPlugin,
    achievementDesignWriterPlugin,
  ],
  resolve: {
    alias: { "@": path.resolve(__dirname, "src") },
  },
  server: {
    allowedHosts: true,
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./vitest.setup.ts"],
    include: ["tests/**/*.test.{ts,tsx}"],
  },
});
