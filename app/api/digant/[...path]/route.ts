import { NextRequest, NextResponse } from "next/server";

const BACKEND_URL = process.env.DIGANT_BACKEND_URL || "http://127.0.0.1:8000";
const SERVER_API_KEY = process.env.DIGANT_API_KEY || "";

// Strict allow-list of upstream endpoints (prevents SSRF / arbitrary forwarding)
const ALLOWED_EXACT = new Map<string, { method: string; upstream: string; auth: boolean; binary?: boolean }>([
  ["health", { method: "GET", upstream: "/health", auth: false }],
  ["catalog/status", { method: "GET", upstream: "/catalog/status", auth: false }],
  ["conjunctions/high-risk", { method: "GET", upstream: "/conjunctions/high-risk", auth: false }],
  ["catalog/refresh", { method: "POST", upstream: "/catalog/refresh", auth: true }],
  ["analyze/pair", { method: "POST", upstream: "/analyze/pair", auth: true }],
  ["analyze/cdm", { method: "POST", upstream: "/analyze/cdm", auth: true }],
  ["simulate/avoid", { method: "POST", upstream: "/simulate/avoid", auth: true }],
  ["simulate/sensor", { method: "POST", upstream: "/simulate/sensor", auth: true }],
  ["simulate/shatter", { method: "POST", upstream: "/simulate/shatter", auth: true }],
  ["tasks/screen", { method: "POST", upstream: "/tasks/screen", auth: true }],
  ["negotiate", { method: "POST", upstream: "/negotiate/", auth: true }],
  ["history", { method: "GET", upstream: "/history", auth: true }],
  ["report/pdf", { method: "POST", upstream: "/report/pdf", auth: true, binary: true }],
  ["export/cdm", { method: "POST", upstream: "/export/cdm", auth: true, binary: true }],
  ["export/oem", { method: "POST", upstream: "/export/oem", auth: true, binary: true }],
  ["watchlist", { method: "GET", upstream: "/watchlist", auth: true }],
  ["watchlist:POST", { method: "POST", upstream: "/watchlist", auth: true }],
  ["alerts", { method: "GET", upstream: "/alerts", auth: true }],
]);

// Simple per-client-IP rate limit on proxy (60 req/min)
const rateBuckets = new Map<string, { minute: number; count: number }>();

function checkProxyRateLimit(request: NextRequest): boolean {
  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip") ||
    "local";
  const minute = Math.floor(Date.now() / 60_000);
  const existing = rateBuckets.get(ip);
  if (!existing || existing.minute !== minute) {
    rateBuckets.set(ip, { minute, count: 1 });
    return true;
  }
  existing.count += 1;
  return existing.count <= 60;
}

function resolveRoute(method: string, slug: string[]) {
  const path = slug.join("/");
  if (path === "watchlist" && method === "POST") {
    return ALLOWED_EXACT.get("watchlist:POST") ?? null;
  }
  const exact = ALLOWED_EXACT.get(path);
  if (exact && exact.method === method) return exact;

  // Dynamic routes: GET /tasks/{id} and DELETE /watchlist/{satId}
  if (method === "GET" && slug.length === 2 && slug[0] === "tasks" && /^[a-zA-Z0-9-]{4,80}$/.test(slug[1])) {
    return { method: "GET", upstream: `/tasks/${slug[1]}`, auth: true };
  }
  if (method === "DELETE" && slug.length === 2 && slug[0] === "watchlist" && /^\d{1,9}$/.test(slug[1])) {
    return { method: "DELETE", upstream: `/watchlist/${slug[1]}`, auth: true };
  }
  return null;
}

async function handle(
  request: NextRequest,
  ctx: { params: Promise<{ path: string[] }> }
) {
  if (!checkProxyRateLimit(request)) {
    return NextResponse.json({ detail: "Too many requests. Please slow down." }, { status: 429 });
  }

  const { path } = await ctx.params;
  const route = resolveRoute(request.method, path);
  if (!route) {
    return NextResponse.json({ detail: "Endpoint not found or method not allowed." }, { status: 404 });
  }

  if (route.auth && !SERVER_API_KEY) {
    return NextResponse.json(
      { detail: "Server is missing DIGANT_API_KEY in .env. Configure it on the server and restart." },
      { status: 503 }
    );
  }

  const targetUrl = new URL(route.upstream, BACKEND_URL);
  request.nextUrl.searchParams.forEach((value, key) => {
    targetUrl.searchParams.set(key, value);
  });

  const headers = new Headers();
  if (route.auth) {
    headers.set("X-API-Key", SERVER_API_KEY);
  }

  let body: BodyInit | undefined;
  if (request.method === "POST" || request.method === "PUT" || request.method === "PATCH") {
    const contentType = request.headers.get("content-type") || "";
    if (contentType.includes("multipart/form-data")) {
      body = await request.formData();
    } else if (contentType.includes("application/json")) {
      headers.set("Content-Type", "application/json");
      body = await request.text();
    }
  }

  try {
    const upstream = await fetch(targetUrl, {
      method: route.method,
      headers,
      body,
      redirect: "error",
      cache: "no-store",
    });

    if (route.binary && upstream.ok) {
      const buf = await upstream.arrayBuffer();
      const resHeaders = new Headers();
      const ct = upstream.headers.get("content-type");
      const cd = upstream.headers.get("content-disposition");
      if (ct) resHeaders.set("Content-Type", ct);
      if (cd) resHeaders.set("Content-Disposition", cd);
      return new Response(buf, { status: upstream.status, headers: resHeaders });
    }

    const text = await upstream.text();
    const resHeaders = new Headers();
    const ct = upstream.headers.get("content-type") || "application/json";
    resHeaders.set("Content-Type", ct);
    return new Response(text, { status: upstream.status, headers: resHeaders });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Backend unavailable";
    return NextResponse.json(
      { detail: `Could not reach DIGANT Python backend at ${BACKEND_URL}: ${msg}` },
      { status: 503 }
    );
  }
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  return handle(req, ctx);
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  return handle(req, ctx);
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  return handle(req, ctx);
}
