"use client";

import React, { useEffect, useState } from "react";
import { Orbit, Radio, Shield, Menu, X } from "lucide-react";

interface NavbarProps {
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
}

export default function Navbar({ sidebarOpen, onToggleSidebar }: NavbarProps) {
  const [utcTime, setUtcTime] = useState<string>("");

  useEffect(() => {
    const updateTime = () => {
      const now = new Date();
      setUtcTime(now.toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour12: false }) + " IST");
    };
    updateTime();
    const interval = setInterval(updateTime, 1000);
    return () => clearInterval(interval);
  }, []);

  return (
    <header className="sticky top-0 z-30 fl16 h-50 w-full items-center justify-between border-b border-cyan-950/80 bg-slate-950/80 px-4 backdrop-blur-md md:px-6">
      {/* Brand & Mobile Hamburger */}
      <div className="flex items-center gap-3">
        <button
          onClick={onToggleSidebar}
          aria-label="Toggle navigation sidebar"
          className="rounded-lg border border-slate-800 p-1.5 text-slate-400 transition-colors hover:border-cyan-500/40 hover:bg-slate-900 hover:text-cyan-400 lg:hidden"
        >
          {sidebarOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
        </button>

        <div className="flex items-center gap-2.5">
          <div className="flex h-10 w-9 items-center justify-center rounded-lg border border-cyan-500/40 bg-cyan-950/50 shadow-[0_0_15px_rgba(6,182,212,0.25)]">
            <Orbit className="h-5 w-5 text-cyan-400 animate-spin [animation-duration:12s]" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="font-mono text-base font-extrabold tracking-widest text-slate-100">
                DIGANT
              </span>
              <span className="hidden rounded bg-cyan-950/80 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-cyan-400 ring-1 ring-cyan-500/30 sm:inline-block">
                ORBITAL DEFENSE
              </span>
            </div>
            <p className="hidden text-[10px] text-slate-400 sm:block">
              Satellite Collision Risk Assessment Engine
            </p>
          </div>
        </div>
      </div>

      {/* Center / Right Status Indicators */}
      <div className="flex items-center gap-3 sm:gap-4">
        {/* Status indicator badge */}
        <div className="flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-950/50 px-3 py-1 text-xs font-medium text-emerald-400">
          <span className="relative flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
          </span>
          <span className="font-mono tracking-wide">LIVE DEMO</span>
        </div>

        {/* Telemetry clock */}
        <div className="hidden items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/60 px-3 py-1 font-mono text-xs text-slate-300 md:flex">
          <Radio className="h-3.5 w-3.5 text-cyan-400" />
          <span>{utcTime || "SYNCING..."}</span>
        </div>

        {/* Security / Defense clearance badge */}
        <div className="hidden items-center gap-1.5 rounded-lg border border-cyan-900/40 bg-slate-900/40 px-2.5 py-1 text-[11px] font-mono text-slate-400 xl:flex">
          <Shield className="h-3 w-3 text-cyan-400" />
          <span>DEF-SPACE LEVEL 2</span>
        </div>
      </div>
    </header>
  );
}

