import { eciToGeodetic, degreesLat, degreesLong, gstime, propagate, twoline2satrec } from "./satellite";
import { getSatelliteCategory } from "./catalogFilters";
import type { Tle } from "./types";

const EARTH_RADIUS_KM = 6378.137;
const MU_KM3_S2 = 398600.4418;

export interface SatelliteDetails {
  name: string;
  noradId: string;
  category: string;
  description: string;
  latitudeDeg: number | null;
  longitudeDeg: number | null;
  altitudeKm: number | null;
  speedKmS: number | null;
  orbitType: string;
  periodMin: number | null;
  perigeeKm: number | null;
  apogeeKm: number | null;
  inclinationDeg: number | null;
  dataAgeHours: number | null;
  epochIso: string;
}

function classifyOrbit(perigeeKm: number | null, apogeeKm: number | null, inclinationDeg: number | null): string {
  if (perigeeKm === null || apogeeKm === null) return "Unknown";
  const meanAlt = (perigeeKm + apogeeKm) / 2;
  const eccLike = apogeeKm - perigeeKm;
  if (eccLike > 10000 && inclinationDeg !== null && inclinationDeg > 55 && inclinationDeg < 75) {
    return "HEO (Molniya/Elliptical)";
  }
  if (apogeeKm > 35000 && perigeeKm > 34500 && apogeeKm < 37000) return "GEO";
  if (meanAlt < 2000) return "LEO";
  if (meanAlt < 35786) return "MEO";
  return "HEO / Deep Space";
}

function parseIntlDesignator(line1: string): string | null {
  const raw = line1.slice(9, 17).trim();
  if (!raw || raw.length < 3) return null;
  const yy = Number(raw.slice(0, 2));
  if (!Number.isFinite(yy)) return null;
  const year = yy >= 57 ? 1900 + yy : 2000 + yy;
  return `${year}-${raw.slice(2)}`;
}

function buildFactualDescription(
  name: string,
  category: string,
  orbitType: string,
  intlDes: string | null
): string {
  const categoryLabels: Record<string, string> = {
    STATION: "Crewed/orbital station object",
    STARLINK: "Starlink communications satellite",
    COMM: "Communications spacecraft",
    NAV: "Navigation constellation satellite",
    SCIENCE: "Science / Earth observation mission",
    MILITARY: "Defense / government catalog object",
    DEBRIS: "Rocket body or orbital debris fragment",
    OTHER: "Active cataloged orbital object",
  };
  const label = categoryLabels[category] ?? "Cataloged orbital object";
  const launchPart = intlDes ? `, launch ID ${intlDes}` : "";
  return `${label} (${name}) operating in ${orbitType}${launchPart}. Telemetry derived from real TLE orbital elements.`;
}

export function computeSatelliteDetails(tle: Tle, simTimeMs: number): SatelliteDetails {
  const category = getSatelliteCategory(tle.name);
  const intlDes = parseIntlDesignator(tle.line1);
  const epochIso = new Date(tle.epochMs).toISOString().replace(".000Z", "Z");
  const dataAgeHours = Number.isFinite(tle.epochMs)
    ? Math.max(0, (Date.now() - tle.epochMs) / 3_600_000)
    : null;

  let latitudeDeg: number | null = null;
  let longitudeDeg: number | null = null;
  let altitudeKm: number | null = null;
  let speedKmS: number | null = null;
  let periodMin: number | null = null;
  let perigeeKm: number | null = null;
  let apogeeKm: number | null = null;
  let inclinationDeg: number | null = null;

  try {
    const satrec = twoline2satrec(tle.line1, tle.line2);
    if (satrec && satrec.error === 0) {
      const meanMotionRadMin = satrec.no; // rad/min
      if (meanMotionRadMin > 0) {
        periodMin = (2 * Math.PI) / meanMotionRadMin;
        const nRadSec = meanMotionRadMin / 60;
        const aKm = Math.cbrt(MU_KM3_S2 / (nRadSec * nRadSec));
        const ecc = satrec.ecco;
        perigeeKm = aKm * (1 - ecc) - EARTH_RADIUS_KM;
        apogeeKm = aKm * (1 + ecc) - EARTH_RADIUS_KM;
      }
      inclinationDeg = (satrec.inclo * 180) / Math.PI;

      const simDate = new Date(simTimeMs);
      const pv = propagate(satrec, simDate);
      if (
        pv &&
        pv.position &&
        typeof pv.position !== "boolean" &&
        Number.isFinite(pv.position.x)
      ) {
        const gmst = gstime(simDate);
        const geo = eciToGeodetic(pv.position, gmst);
        latitudeDeg = degreesLat(geo.latitude);
        longitudeDeg = degreesLong(geo.longitude);
        altitudeKm = geo.height;
      }
      if (
        pv &&
        pv.velocity &&
        typeof pv.velocity !== "boolean" &&
        Number.isFinite(pv.velocity.x)
      ) {
        const v = pv.velocity;
        speedKmS = Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
      }
    }
  } catch {
    // Leave unavailable fields as null — never fabricate values
  }

  const orbitType = classifyOrbit(perigeeKm, apogeeKm, inclinationDeg);
  return {
    name: tle.name,
    noradId: tle.noradId,
    category,
    description: buildFactualDescription(tle.name, category, orbitType, intlDes),
    latitudeDeg,
    longitudeDeg,
    altitudeKm,
    speedKmS,
    orbitType,
    periodMin,
    perigeeKm,
    apogeeKm,
    inclinationDeg,
    dataAgeHours,
    epochIso,
  };
}
