"use client";

import React from "react";
import {
  AlertTriangle,
  Layers,
  Activity,
  Radar,
  ShieldCheck,
  ChevronLeft,
  ChevronRight,
  Database,
  Radio,
} from "lucide-react";

interface SidebarProps {
  isOpen: boolean;
  onToggle: () => void;
  activeCount: number;
}

export default function Sidebar({ isOpen, onToggle, activeCount }: SidebarProps) {
  const navItems = [
    {
      name: "Conjunctions",
      icon: AlertTriangle,
      active: true,
      badge: `${activeCount}`,
      badgeColor: "bg-rose-500/20 text-rose-300 border-rose-500/30",
    },
    {
      name: "Tracked Constellations",
      icon: Layers,
      active: false,
      badge: "200",
      badgeColor: "bg-cyan-500/20 text-cyan-300 border-cyan-500/30",
    },
    {
      name: "Avoidance Maneuvers",
      icon: ShieldCheck,
      active: false,
      badge: "NOMINAL",
      badgeColor: "bg-emerald-500/20 text-emerald-300 border-emerald-500/30",
    },
    {
      name: "Sensor Network",
      icon: Radar,
      active: false,
      badge: "14/14",
      badgeColor: "bg-slate-800 text-slate-300 border-slate-700",
    },
    {
      name: "Ephemeris Feed",
      icon: Database,
      active: false,
      badge: "TLE v4",
      badgeColor: "bg-slate-800 text-slate-300 border-slate-700",
    },
  ];

  return (
    <>
      {/* Mobile Backdrop */}
      {isOpen && (
        <div
          onClick={onToggle}
          className="fixed inset-0 z-20 bg-slate-950/80 backdrop-blur-sm lg:hidden"
        />
      )}

      {/* Sidebar Container */}
      <aside
        className={`fixed top-16 bottom-0 left-0 z-20 flex flex-col border-r border-cyan-950/70 bg-slate-950/95 transition-all duration-300 backdrop-blur-xl lg:static lg:z-10 ${
          isOpen ? "w-64 translate-x-0" : "-translate-x-full lg:w-16 lg:translate-x-0"
        }`}
      >
        {/* Toggle Bar on Desktop */}
        <div className="hidden items-center justify-end px-3 py-2 border-b border-cyan-950/40 lg:flex">
          <button
            onClick={onToggle}
            aria-label={isOpen ? "Collapse sidebar" : "Expand sidebar"}
            className="flex h-7 w-7 items-center justify-center rounded-md border border-slate-800 bg-slate-900/60 text-slate-400 hover:border-cyan-500/30 hover:text-cyan-400"
          >
            {isOpen ? <ChevronLeft className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          </button>
        </div>

        {/* Navigation list */}
        <nav className="flex-1 space-y-1.5 p-3">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.name}
                type="button"
                className={`group flex w-full items-center rounded-lg px-3 py-2.5 text-xs font-medium transition-all ${
                  item.active
                    ? "bg-cyan-950/40 text-cyan-300 border border-cyan-500/30 shadow-[0_0_12px_rgba(6,182,212,0.12)]"
                    : "text-slate-400 hover:bg-slate-900/60 hover:text-slate-200 border border-transparent"
                }`}
              >
                <Icon
                  className={`h-4 w-4 shrink-0 transition-colors ${
                    item.active ? "text-cyan-400" : "text-slate-400 group-hover:text-cyan-300"
                  }`}
                />

                {isOpen && (
                  <div className="ml-3 flex flex-1 items-center justify-between overflow-hidden">
                    <span className="truncate">{item.name}</span>
                    <span
                      className={`ml-2 rounded border px-1.5 py-0.5 text-[10px] font-mono font-medium ${item.badgeColor}`}
                    >
                      {item.badge}
                    </span>
                  </div>
                )}
              </button>
            );
          })}
        </nav>

        {/* Telemetry Health Widget at bottom */}
        {isOpen ? (
          <div className="m-3 rounded-lg border border-cyan-950/80 bg-slate-900/40 p-3 font-mono text-[11px] text-slate-400">
            <div className="flex items-center gap-1.5 text-cyan-400 font-semibold mb-2">
              <Activity className="h-3.5 w-3.5" />
              <span>SUBSYSTEM HEALTH</span>
            </div>
            <div className="space-y-1.5 text-[10px]">
              <div className="flex justify-between">
                <span className="text-slate-400">SSN Radar Array:</span>
                <span className="text-emerald-400 font-medium">ONLINE</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Orbital Covariance:</span>
                <span className="text-cyan-300 font-medium">99.98%</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Collision Threshold:</span>
                <span className="text-amber-400 font-medium">Pc ≥ 1e-4</span>
              </div>
            </div>
          </div>
        ) : (
          <div className="hidden lg:flex justify-center p-3 text-cyan-400">
            <Radio className="h-4 w-4 animate-pulse" />
          </div>
        )}
      </aside>
    </>
  );
}

