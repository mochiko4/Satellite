import Link from "next/link";
import { BarChart3, Globe2, Satellite } from "lucide-react";

interface AppHeaderProps {
  active: "radar" | "hpc";
  status?: string;
  timestamp?: string;
}

export default function AppHeader({ active, status, timestamp }: AppHeaderProps) {
  return (
    <header className="app-topbar md:grid md:grid-cols-[1fr_auto_1fr]">
      <Link href="/radar" className="app-brand justify-self-start" aria-label="digant orbital monitor home">
        <span className="app-brand-mark">
          <Globe2 className="h-5 w-5" />
        </span>
        <span>
          <span className="flex items-baseline gap-2 leading-none">
            <span className="text-xl font-extrabold tracking-tight text-teal-300/95 sm:text-2xl">
              दिगंत
            </span>
            {/* <span className="text-lg font-bold tracking-wide text-white sm:text-xl">
              digant
            </span> */}
          </span>
          <span className="mt-1 block text-[11px] tracking-wide text-slate-300/85">
            Orbital monitor &amp; benchmarks
          </span>
        </span>
      </Link>

      <nav className="app-nav md:justify-self-center" aria-label="Main navigation">
        <Link
          className="app-nav-link"
          aria-current={active === "radar" ? "page" : undefined}
          href="/radar#visualization"
        >
          <Satellite className="h-4 w-4" />
          Earth &amp; satellites
        </Link>

        <Link
          className="app-nav-link"
          aria-current={active === "hpc" ? "page" : undefined}
          href="/hpc"
        >
          <BarChart3 className="h-4 w-4" />
          HPC results
        </Link>
      </nav>

      <div className="hidden items-center gap-2.5 text-xs md:flex md:justify-self-end">
        {status && (
          <span className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.07] px-3 py-1.5 text-[11px] font-medium tracking-wide text-slate-100">
            <span className="app-status-dot" />
            {status}
          </span>
        )}
        {timestamp && (
          <span className="rounded-md border border-white/10 bg-white/[0.04] px-2.5 py-1 font-mono text-[11px] tabular-nums text-slate-300">
            {timestamp}
          </span>
        )}
      </div>
    </header>
  );
}
