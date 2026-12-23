import React from "react";
import { ShieldCheck, Sparkles, ArrowRight } from "lucide-react";
import type { TelemetryPortal } from "../utils/telemetry";

export interface StickyActivateBannerProps {
  portal: TelemetryPortal;
  companyName?: string;
  isPaidActive?: boolean;
  isPilotOffer?: boolean;
  exposedCount?: number;
  onActivateClick: () => void;
  className?: string;
  ctaLabel?: string;
}

export const StickyActivateBanner: React.FC<StickyActivateBannerProps> = ({
  portal,
  companyName = "",
  isPaidActive = false,
  isPilotOffer = false,
  exposedCount = 0,
  onActivateClick,
  className = "",
  ctaLabel,
}) => {
  if (isPaidActive) return null;

  const fallbackPortalLabel =
    portal === "broker"
      ? "Brokerage"
      : portal === "fleet"
      ? "Fleet"
      : portal === "evidence_locker"
      ? "Evidence Locker"
      : "RecallLogic";

  const badgeLabel = `${(companyName.trim() || fallbackPortalLabel).toUpperCase()} ${
    portal === "landing" ? "LIVE PREVIEW" : "SANDBOX"
  }`;

  const resolvedCtaLabel =
    ctaLabel ||
    (portal === "broker"
      ? isPilotOffer
        ? "Start $495 Credit Pilot"
        : "Activate Brokerage Plan"
      : portal === "landing"
      ? "Activate Recall Custody"
      : "Activate Fleet Custody");

  return (
    <div
      className={`sticky bg-slate-950/95 backdrop-blur-md px-3.5 py-2.5 ${className}`}
    >
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5">
        <div className="flex flex-wrap md:flex-nowrap items-center gap-2 min-w-0 text-xs font-mono">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-cyan-950/80 border border-cyan-500/40 text-cyan-300 text-[10px] font-bold uppercase tracking-wider shrink-0 whitespace-nowrap">
            <Sparkles className="w-3 h-3 text-cyan-400 shrink-0" />
            <span className="truncate max-w-[200px] sm:max-w-[260px]">{badgeLabel}</span>
          </span>

          {portal === "broker" ? (
            <p className="text-slate-200 text-[11px] sm:text-xs truncate min-w-0">
              <strong className="text-white">Brokerage Practice + Unlimited Pre-Bind VIN Scrubs</strong>{" "}
              —{" "}
              {isPilotOffer ? (
                <>
                  <strong className="text-amber-300">$495 30-Day Pilot</strong>{" "}
                  <span className="text-slate-400">
                    (100% credited to Month 1 · $995/mo up to 5 fleets · 10+ fleets Custom)
                  </span>
                </>
              ) : (
                <>
                  <strong className="text-emerald-400">$995/mo</strong>{" "}
                  <span className="text-slate-400">
                    (Credits up to 5 fleets · $495 30d pilot available · 10+ fleets Custom)
                  </span>
                </>
              )}
            </p>
          ) : portal === "landing" ? (
            <p className="text-slate-200 text-[11px] sm:text-xs truncate min-w-0">
              <strong className="text-white">Single Chain of Custody for Fleets &amp; Brokers</strong>{" "}
              — <strong className="text-emerald-400">Fleets from $495/mo · Brokers $995/mo</strong>{" "}
              <span className="text-slate-400">
                ($495 30-day credit-applied pilot available · Instant activation)
              </span>
            </p>
          ) : (
            <p className="text-slate-200 text-[11px] sm:text-xs truncate min-w-0">
              <strong className="text-white">Continuous NHTSA Fleet Custody + Underwriter PDFs</strong>{" "}
              — <strong className="text-emerald-400">From $495/mo</strong>{" "}
              <span className="text-slate-400">
                ({exposedCount > 0 ? `${exposedCount} exposed unit${exposedCount === 1 ? "" : "s"} flagged · ` : ""}
                Instant activation)
              </span>
            </p>
          )}
        </div>

        <button
          type="button"
          onClick={onActivateClick}
          className="inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-mono font-extrabold text-xs transition cursor-pointer shrink-0 whitespace-nowrap shadow-md shadow-emerald-950/40"
        >
          <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
          <span>{resolvedCtaLabel}</span>
          <ArrowRight className="w-3.5 h-3.5 shrink-0" />
        </button>
      </div>
    </div>
  );
};

export default StickyActivateBanner;
