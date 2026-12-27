import type { Node, Edge } from "reactflow";
import type { CanonicalIR, Relation, Entity } from "@zero-dollar/ir-core";
import { columnLinksOf } from "./columnLinks";

export const NEXUS_COLORS = {
  violet: "#8b7ff0",
  cyan: "#3fc6d8",
  amber: "#e08a3c",
  rose: "#e0708f",
  lime: "#8fbf6b",
} as const;

export type ArcheonColorKey = keyof typeof NEXUS_COLORS;

const PALETTE_KEYS: ArcheonColorKey[] = [
  "violet",
  "cyan",
  "amber",
  "rose",
  "lime",
];

export interface UINodeData {
  entity: Entity;
  colorKey: ArcheonColorKey;
  colorHex: string;
  fkFields: string[];
}

export interface UIEdgeData {
  relation: Relation;
  colorHex: string;
}

export class ReactFlowAdapter {
  public static generateNodes(ir: CanonicalIR): Node<UINodeData>[] {
    const links = columnLinksOf(ir);

    return ir.entities.map((entity, index) => {
      const colorKey = PALETTE_KEYS[index % PALETTE_KEYS.length];
      const colorHex = NEXUS_COLORS[colorKey];

      const fkFields = links.filter((l) => l.child === entity.name).map((l) => l.childColumn);

      return {
        id: entity.name,
        type: "entityNode",
        position: {
          x: 60 + 290 * (index % 3),
          y: 60 + 260 * Math.floor(index / 3),
        },
        data: {
          entity,
          colorKey,
          colorHex,
          fkFields,
        },
        deletable: false,
      };
    });
  }

  public static generateEdges(ir: CanonicalIR): Edge<UIEdgeData>[] {
    const entityColorMap = new Map<string, string>();
    ir.entities.forEach((e, idx) => {
      const key = PALETTE_KEYS[idx % PALETTE_KEYS.length];
      entityColorMap.set(e.name, NEXUS_COLORS[key]);
    });

    return ir.relations.map((relation) => ({
      id: relation.id!,
      source: relation.sourceEntity,
      target: relation.targetEntity,
      sourceHandle: `source-${relation.sourceField}`,
      targetHandle: `target-${relation.targetField}`,
      type: "relationEdge",
      data: {
        relation,
        colorHex: entityColorMap.get(relation.sourceEntity) || NEXUS_COLORS.violet,
      },
    }));
  }
}
