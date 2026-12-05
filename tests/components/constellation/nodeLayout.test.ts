import { describe, it, expect } from "vitest";
import {
  NODE_POSITIONS,
  EDGES,
  VIEWBOX,
  CLUSTER_REGIONS,
  buildConstellationLayout,
} from "@/components/constellation/nodeLayout";
import { SKILL_NODES } from "@/config/skillTreeNodes";
import { SKILL_CLUSTERS } from "@/config/skillClusters";

describe("nodeLayout (hubless)", () => {
  it("has a position for every node", () => {
    for (const n of SKILL_NODES) {
      expect(NODE_POSITIONS[n.id]).toBeDefined();
    }
  });

  it("emits no fame edges — every edge is parent→child between real nodes", () => {
    const ids = new Set(SKILL_NODES.map((n) => n.id));
    for (const e of EDGES) {
      expect(e.from).not.toBe("fame");
      expect(ids.has(e.from)).toBe(true);
      expect(ids.has(e.to)).toBe(true);
    }
  });

  it("exposes one region per cluster for background art", () => {
    expect(CLUSTER_REGIONS.length).toBe(7);
    for (const r of CLUSTER_REGIONS) {
      expect(r.completionArtPath).toBeNull();
      expect(r.region.w).toBeGreaterThan(0);
    }
  });

  it("VIEWBOX covers all node positions", () => {
    for (const n of SKILL_NODES) {
      const p = NODE_POSITIONS[n.id]!;
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(VIEWBOX.width);
      expect(p.y).toBeLessThanOrEqual(VIEWBOX.height);
    }
  });
});

describe("buildConstellationLayout — graph from the runtime table, positions from the designer file", () => {
  const runtime = [
    { id: "root", clusterId: "inspiration", parentIds: [] as string[] },
    { id: "child", clusterId: "inspiration", parentIds: ["root"] },
    { id: "unplaced", clusterId: "inspiration", parentIds: ["root"] },
  ];
  const design = [
    { id: "root", position: { x: 111, y: 222 } },
    { id: "child", position: { x: 333, y: 444 } },
    // A JSON-only node (saved in the designer, not wired yet) and a JSON-only edge source.
    { id: "draft_only", position: { x: 9, y: 9 } },
  ];

  it("renders exactly the runtime nodes — designer-only nodes are ignored", () => {
    const { positions } = buildConstellationLayout(runtime, design, SKILL_CLUSTERS);
    expect(Object.keys(positions).sort()).toEqual(["child", "root", "unplaced"]);
  });

  it("uses authored positions verbatim and computes a fallback for unplaced nodes", () => {
    const { positions } = buildConstellationLayout(runtime, design, SKILL_CLUSTERS);
    expect(positions.root).toEqual({ x: 111, y: 222 });
    expect(positions.child).toEqual({ x: 333, y: 444 });
    expect(Number.isFinite(positions.unplaced!.x)).toBe(true);
    expect(Number.isFinite(positions.unplaced!.y)).toBe(true);
  });

  it("draws the runtime parent edges, never the designer's", () => {
    const { edges } = buildConstellationLayout(runtime, design, SKILL_CLUSTERS);
    expect(edges.map((e) => `${e.from}->${e.to}`).sort()).toEqual(["root->child", "root->unplaced"]);
  });
});

describe("nodeLayout — live tables", () => {
  it("NODE_POSITIONS covers exactly the SKILL_NODES ids", () => {
    expect(Object.keys(NODE_POSITIONS).sort()).toEqual(SKILL_NODES.map((n) => n.id).sort());
  });

  it("EDGES are exactly the SKILL_NODES parent edges", () => {
    const expected = SKILL_NODES.flatMap((n) => n.parentIds.map((p) => `${p}->${n.id}`)).sort();
    expect(EDGES.map((e) => `${e.from}->${e.to}`).sort()).toEqual(expected);
  });
});
