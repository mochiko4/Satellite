export interface Tle {
  name: string;
  line1: string;
  line2: string;
}

export interface Conjunction {
  a: number;
  b: number;
  distKm: number;
}

export type RiskLevel = "critical" | "high" | "medium" | "low";

export function riskOf(distKm: number): RiskLevel {
  if (distKm < 10) return "critical";
  if (distKm < 25) return "high";
  if (distKm < 50) return "medium";
  return "low";
}
