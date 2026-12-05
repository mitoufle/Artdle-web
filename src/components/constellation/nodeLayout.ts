import design from "@/config/skillTreeDesign.json";
import {
  computeClusterLayout,
  constellationViewbox,
  paddedRegion,
  type LayoutCluster,
  type LayoutNode,
} from "@/core/clusterLayout";
import { SKILL_CLUSTERS, type SkillClusterConfig } from "@/config/skillClusters";
import { SKILL_NODES, type SkillNodeConfig, type SkillNodeId } from "@/config/skillTreeNodes";

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** No more FAME hub: edges run parent→child between real nodes only. */
export type EdgeFrom = SkillNodeId;

/** The only thing the runtime reads from the designer file: where each star sits. */
export interface DesignPositionNode {
  readonly id: string;
  readonly position?: { x: number; y: number } | null;
}

/**
 * The constellation's GRAPH — which stars exist, their cluster, their parent
 * edges — comes from the runtime table (`SKILL_NODES`, the same data the game
 * logic buys against). The designer file contributes star POSITIONS only, so a
 * designer save can move a star but can never make the drawn graph disagree
 * with what is purchasable. Designer-only nodes are ignored until wired.
 * Exported for tests.
 */
export function buildConstellationLayout(
  runtimeNodes: ReadonlyArray<Pick<SkillNodeConfig, "id" | "clusterId" | "parentIds">>,
  designNodes: ReadonlyArray<DesignPositionNode>,
  clusters: ReadonlyArray<LayoutCluster>,
): { positions: Record<string, Point>; edges: ReadonlyArray<{ from: SkillNodeId; to: SkillNodeId }> } {
  const authored = new Map<string, { x: number; y: number }>();
  for (const d of designNodes) if (d.position) authored.set(d.id, d.position);
  const layoutNodes: LayoutNode[] = runtimeNodes.map((n) => ({
    id: n.id,
    clusterId: n.clusterId,
    parentIds: n.parentIds,
    position: authored.get(n.id) ?? null,
  }));
  return {
    positions: computeClusterLayout(layoutNodes, clusters),
    edges: runtimeNodes.flatMap((n) => n.parentIds.map((from) => ({ from, to: n.id }))),
  };
}

const layout = buildConstellationLayout(
  SKILL_NODES,
  design.nodes as ReadonlyArray<DesignPositionNode>,
  SKILL_CLUSTERS,
);

/**
 * Positions live in the WORLD_PAD-padded space produced by computeClusterLayout.
 * The skill designer consumes the SAME function over the same cluster config, so
 * AUTHORED positions render identically in designer and game. A node without a
 * position gets a computed fallback, which can differ because the designer and
 * the game pass different node sets.
 */
export const NODE_POSITIONS: Record<string, Point> = layout.positions;

export const VIEWBOX = constellationViewbox(NODE_POSITIONS, SKILL_CLUSTERS);

/** Per-cluster region (in the shared padded space) + its completion art. */
export interface ClusterRegion {
  readonly id: string;
  readonly region: { x: number; y: number; w: number; h: number };
  readonly completionArtPath: string | null;
}

export const CLUSTER_REGIONS: ReadonlyArray<ClusterRegion> = SKILL_CLUSTERS.map(
  (c: SkillClusterConfig) => ({
    id: c.id,
    region: paddedRegion(c.region),
    completionArtPath: c.completionArtPath,
  }),
);

export const EDGES: ReadonlyArray<{ from: EdgeFrom; to: SkillNodeId }> = layout.edges;
