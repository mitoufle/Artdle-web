import type { JSX } from "react";
import { Routes, Route } from "react-router-dom";
import { SkillDesignerRoute } from "@/dev/skill-designer/SkillDesignerRoute";
import { SchoolDesignerRoute } from "@/dev/school-designer/SchoolDesignerRoute";
import { AchievementDesignerRoute } from "@/dev/achievement-designer/AchievementDesignerRoute";

/**
 * The `/dev/*` designer routes. Default-exported so `App` can pull it in with
 * `React.lazy()` behind an `import.meta.env.DEV` check — that keeps the whole
 * designer subtree (and its UI strings) out of the production bundle, because
 * the dynamic import lives in a branch the production build statically folds
 * away. Do NOT import this module statically from any shipped code path.
 */
export default function DevRoutes(): JSX.Element {
  return (
    <Routes>
      <Route path="/dev/skill-designer" element={<SkillDesignerRoute />} />
      <Route path="/dev/school-designer" element={<SchoolDesignerRoute />} />
      <Route path="/dev/achievement-designer" element={<AchievementDesignerRoute />} />
    </Routes>
  );
}
