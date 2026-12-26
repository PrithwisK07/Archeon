import { memo } from "react";
import { EdgeProps, EdgeLabelRenderer, getSmoothStepPath } from "reactflow";
import { useArchitectureStore } from "../../store/architectureStore";
import type { UIEdgeData } from "../../lib/reactFlowAdapter";
import type { Relation } from "@zero-dollar/ir-core";

const CARDINALITY_SHORT: Record<Relation["type"], string> = {
  ONE_TO_ONE: "1:1",
  ONE_TO_MANY: "1:N",
  MANY_TO_MANY: "N:M",
};

export const RelationEdge = memo(
  ({
    id,
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    data,
    selected,
  }: EdgeProps<UIEdgeData>) => {
    const openInspector = useArchitectureStore((s) => s.openInspector);

    const [edgePath, labelX, labelY] = getSmoothStepPath({
      sourceX,
      sourceY,
      sourcePosition,
      targetPosition,
      targetX,
      targetY,
      borderRadius: 12,
    });

    const relation = data?.relation;
    const strokeColor = data?.colorHex ?? "#8b7ff0";

    // Clicking the wire or badge opens the right-hand Inspector for the child FK column
    const handleOpenInSidebar = (e: React.MouseEvent) => {
      e.stopPropagation();
      if (relation?.targetField) openInspector(relation.targetEntity, relation.targetField);
    };

    return (
      <>
        {/* Wider invisible click target */}
        <path
          d={edgePath}
          fill="none"
          stroke="transparent"
          strokeWidth={16}
          onClick={handleOpenInSidebar}
          className="react-flow__edge-interaction cursor-pointer"
        />

        {/* Clean Stepped Edge Path (No glow) */}
        <path
          id={id}
          d={edgePath}
          fill="none"
          stroke={strokeColor}
          strokeWidth={selected ? 2.2 : 1.65}
          strokeOpacity={selected ? 1 : 0.78}
          onClick={handleOpenInSidebar}
          className="transition-colors duration-150 cursor-pointer"
        />

        {/* Endpoint Dots */}
        <circle cx={sourceX} cy={sourceY} r={3} fill={strokeColor} />
        <circle cx={targetX} cy={targetY} r={3} fill={strokeColor} />

        <EdgeLabelRenderer>
          <div
            style={{
              position: "absolute",
              transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
              pointerEvents: "all",
              borderColor: selected ? strokeColor : "rgba(255, 255, 255, 0.09)",
            }}
            onClick={handleOpenInSidebar}
            title="Click to configure relation in sidebar"
            className="nodrag nopan flex items-center gap-1.5 bg-[#14161d] hover:bg-[#1a1d26] border rounded-full px-2 py-0.5 text-[9.5px] font-mono text-[#e8e8ee] cursor-pointer transition-colors"
          >
            <span
              className="w-1.5 h-1.5 rounded-full flex-none"
              style={{ backgroundColor: strokeColor }}
            />

            <span style={{ color: strokeColor }} className="font-semibold">
              {relation ? CARDINALITY_SHORT[relation.type] : "1:N"}
            </span>
          </div>
        </EdgeLabelRenderer>
      </>
    );
  },
);

RelationEdge.displayName = "RelationEdge";
