import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, act } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * The /dev/* designers must be dev-only. They used to be gated on the URL path
 * alone, which shipped them to production and let anyone open
 * /dev/skill-designer on the deployed site (vercel.json rewrites every path to
 * index.html). They are now gated on `import.meta.env.DEV` as well, and pulled
 * in with React.lazy() so the production build folds the branch away and drops
 * the whole designer subtree.
 *
 * What these tests can and cannot prove: under Vitest `import.meta.env` is a
 * runtime object (Vitest never inlines DEV as a literal), so `vi.stubEnv` only
 * exercises the RUNTIME gate. Removal from the shipped bundle is a build-time
 * property, verified by grepping dist/, not here. The source-shape test at the
 * bottom is the CI-visible guard that keeps the build-time property reachable.
 */

// Mounting the real <App /> and lazily pulling in a designer is slow enough to
// blow the 5s default when the whole suite runs in parallel. A timeout here
// aborts mid-act() and leaks the rendered tree into the next test, so give
// these tests room instead.
const SLOW = 30_000;

// jsdom implements neither HTMLMediaElement.play() nor .pause(); TopBar's
// useMusic hook calls play() and chains .catch() on the result. Stubbed for
// this file only.
beforeAll(() => {
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
});
afterAll(() => {
  vi.restoreAllMocks();
});

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function renderAppAt(path: string) {
  // Imported dynamically (never statically) so each test picks up the
  // import.meta.env stub in force when the module is first evaluated.
  const { App } = await import("@/App");
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

// Let the React.lazy() dynamic import settle and the Suspense update commit.
// `findBy*` is not enough here: its waitFor loop does not flush the React
// update that the resolved lazy chunk schedules, so the wait has to happen
// inside act(). One pass is usually enough, but the module transform can take
// longer than a tick when the whole suite runs in parallel, so poll when the
// caller tells us what to wait for.
async function flushLazy(done?: () => unknown): Promise<void> {
  for (let i = 0; i < 100; i++) {
    await act(async () => {
      await vi.dynamicImportSettled();
      await new Promise((r) => setTimeout(r, 10));
    });
    if (!done || done()) return;
  }
}

describe("App /dev/* gate", () => {
  it(
    "renders the designer at /dev/skill-designer when DEV is true",
    async () => {
      vi.stubEnv("DEV", true);
      vi.resetModules();
      await renderAppAt("/dev/skill-designer");
      await flushLazy(() => screen.queryByRole("button", { name: /save to file/i }));

      expect(screen.getByRole("button", { name: /save to file/i })).toBeInTheDocument();
      // The designer replaces the app shell entirely.
      expect(screen.queryByRole("navigation", { name: /primary/i })).toBeNull();
    },
    SLOW,
  );

  it(
    "falls through to the app shell at /dev/skill-designer when DEV is false",
    async () => {
      vi.stubEnv("DEV", false);
      vi.resetModules();
      await renderAppAt("/dev/skill-designer");
      await flushLazy();

      // The app shell rendered instead of the designer...
      expect(screen.getByRole("navigation", { name: /primary/i })).toBeInTheDocument();
      // ...and the catch-all route redirected to /tree.
      expect(screen.getByRole("link", { name: "Tree" })).toHaveAttribute("aria-current", "page");

      // No designer UI anywhere, and nothing lazily arrives later either.
      expect(screen.queryByRole("button", { name: /save to file/i })).toBeNull();
      expect(screen.queryByRole("link", { name: /skill designer/i })).toBeNull();
      expect(screen.queryByText(/export design as json/i)).toBeNull();
    },
    SLOW,
  );

  it(
    "keeps every other /dev/* path on the app shell when DEV is false",
    async () => {
      vi.stubEnv("DEV", false);
      vi.resetModules();
      await renderAppAt("/dev/achievement-designer");
      await flushLazy();

      expect(screen.getByRole("navigation", { name: /primary/i })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /save to file/i })).toBeNull();
    },
    SLOW,
  );
});

describe("DevRoutes module", () => {
  it("default-exports a component (the shape React.lazy requires)", async () => {
    const mod = await import("@/dev/DevRoutes");
    expect(typeof mod.default).toBe("function");
  });

  it(
    "routes /dev/skill-designer to the Skill Designer",
    async () => {
      const DevRoutes = (await import("@/dev/DevRoutes")).default;
      render(
        <MemoryRouter initialEntries={["/dev/skill-designer"]}>
          <DevRoutes />
        </MemoryRouter>,
      );
      expect(screen.getByRole("button", { name: /save to file/i })).toBeInTheDocument();
    },
    SLOW,
  );
});

describe("App.tsx source shape", () => {
  it("never imports the designers statically", () => {
    const source = readFileSync(resolve(__dirname, "../src/App.tsx"), "utf-8");

    // A static import would pull the designers into the production bundle no
    // matter what the runtime gate says.
    expect(source).not.toMatch(/^\s*import\s[^\n]*["']@\/dev\//m);
    // The dynamic import must stay behind the build-time DEV flag so the
    // bundler can fold the branch away.
    expect(source).toMatch(
      /import\.meta\.env\.DEV\s*\?\s*lazy\(\(\)\s*=>\s*import\(["']@\/dev\/DevRoutes["']\)\)\s*:\s*null/,
    );
  });
});
