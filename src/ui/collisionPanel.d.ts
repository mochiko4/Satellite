import React from "react";
import { Tle } from "@/lib/types";

export interface CollisionPanelProps {
  positionsRef: React.MutableRefObject<Float32Array>;
  velocitiesRef?: React.MutableRefObject<Float32Array>;
  totalObjects?: number;
  tles?: Tle[];
  selectedPair?: [number, number] | null;
  onSelectPair?: (pair: [number, number] | null) => void;
  onSelectEvent?: (event: { objectA: number; objectB: number }) => void;
  isOpen?: boolean;
  onClose?: () => void;
}

declare function CollisionPanel(props: CollisionPanelProps): React.JSX.Element | null;
export default CollisionPanel;
