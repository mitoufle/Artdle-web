import type { JSX } from "react";
import { lazy, Suspense, useEffect } from "react";
import { Routes, Route, Navigate, useLocation } from "react-router-dom";
import { resumeTickLoop } from "@/core/tickLoop";
import { TopBar } from "@/components/shell/TopBar";
import { BottomBar } from "@/components/shell/BottomBar";
import { AchievementToast } from "@/components/shell/AchievementToast";
import { CanvasSoldSfx } from "@/components/shell/CanvasSoldSfx";
import { useSecretKeyAchievements } from "@/components/shell/useSecretKeyAchievements";
import { TreeRoute } from "@/routes/TreeRoute";
import { PaintingRoute } from "@/routes/PaintingRoute";
import { AscensionRoute } from "@/routes/AscensionRoute";
import { ConstellationRoute } from "@/routes/ConstellationRoute";
import { AchievementsRoute } from "@/routes/AchievementsRoute";
import styles from "./App.module.css";

// The /dev/* designers are a dev-only tool. `import.meta.env.DEV` is inlined as
// a literal at build time, so in production this ternary collapses to `null`
// and the dynamic import below becomes unreachable code the bundler drops --
// the designer subtree never reaches the shipped bundle. Guarding on the URL
// path alone (as this used to) shipped the designers to production and let
// anyone open them, since vercel.json rewrites every path to index.html.
const DevRoutes = import.meta.env.DEV ? lazy(() => import("@/dev/DevRoutes")) : null;

export function App(): JSX.Element {
  const location = useLocation();
  const isDev = location.pathname.startsWith("/dev/");

  // Pair with the pauseTickLoop() in TopBar's NavLink onClick: resume after
  // the new route commits + first paint. This effect fires AFTER React has
  // finished the heavy concurrent render that was previously being preempted
  // by store updates from the tick loop. Pause window is typically 20-200ms.
  // Measured improvement on /painting -> /constellation: 5028ms -> 61ms.
  useEffect(() => {
    resumeTickLoop();
  }, [location.pathname]);

  // Secret "press F" achievement — disabled on /dev/* so designer inputs are safe.
  useSecretKeyAchievements(!isDev);

  // In a production build `DevRoutes` is null, so /dev/* falls through to the
  // app shell below, where the `path="*"` catch-all redirects to /tree.
  if (DevRoutes && isDev) {
    return (
      <Suspense fallback={null}>
        <DevRoutes />
      </Suspense>
    );
  }

  return (
    <div className={styles.app}>
      <TopBar />
      <main className={styles.main}>
        <Routes>
          <Route path="/" element={<Navigate to="/tree" replace />} />
          <Route path="/tree" element={<TreeRoute />} />
          <Route path="/painting" element={<PaintingRoute />} />
          <Route path="/ascension" element={<AscensionRoute />} />
          <Route path="/constellation" element={<ConstellationRoute />} />
          <Route path="/achievements" element={<AchievementsRoute />} />
          <Route path="*" element={<Navigate to="/tree" replace />} />
        </Routes>
      </main>
      <BottomBar />
      <AchievementToast />
      <CanvasSoldSfx />
    </div>
  );
}
