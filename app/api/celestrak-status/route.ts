import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";

export async function GET() {
  const dataDir = path.join(process.cwd(), "public", "data");
  const metaPath = path.join(dataDir, "active-meta.json");
  const activePath = path.join(dataDir, "active.txt");

  if (fs.existsSync(metaPath)) {
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
      return NextResponse.json(meta);
    } catch {
      // fall through to mtime
    }
  }

  if (fs.existsSync(activePath)) {
    const mtime = fs.statSync(activePath).mtime;
    return NextResponse.json({
      lastUpdated: mtime.toISOString(),
      nextUpdate: new Date(mtime.getTime() + 72 * 60 * 60 * 1000).toISOString(),
      count: null,
    });
  }

  return NextResponse.json({ lastUpdated: null, nextUpdate: null, count: null });
}
