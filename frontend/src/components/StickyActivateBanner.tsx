// src/components/StickyActivateBanner.tsx
import React from 'react';
import { ShieldCheck, ArrowRight, Sparkles } from 'lucide-react';
import { trackAction } from '../utils/telemetry';

interface StickyActivateBannerProps {
  portal: 'landing' | 'broker' | 'fleet';
  companyName?: string;
  onActivateClick: () => void;
  isPaidActive?: boolean;
  isPilotOffer?: boolean;
  exposedCount?: number;
  className?: string;
}

export const StickyActivateBanner: React.FC<StickyActivateBannerProps> = ({
  portal,
  companyName,
  onActivateClick,
  isPaidActive = false,
  isPilotOffer = false,
  exposedCount = 0,
  className = '',
}) => {
  if (isPaidActive) return null;

  const isBroker = portal === 'broker';
  const isLanding = portal === 'landing';
  const displayOrg = companyName?.trim();

  const handleActivateClick = () => {
    trackAction(portal, 'pricing_modal_opened', {
      source: 'sticky_activate_banner',
      plan_featured: isPilotOffer
        ? 'pilot_99'
        : isBroker
        ? 'brokerage_practice_995'
        : 'fleet_custody_495_1450',
      company_shown: displayOrg || 'generic_demo',
    });
    onActivateClick();
  };

  return (
    <div
      role="region"
      aria-label="Pricing and Activation"
      className={`sticky top-0 z-50 w-full border-b border-cyan-500/40 bg-slate-950/95 backdrop-blur-md shadow-lg shadow-cyan-950/30 ${className}`}
    >
      <div className="mx-auto flex max-w-7xl flex-col items-start justify-between gap-2 px-4 py-2.5 sm:flex-row sm:items-center sm:px-6">
        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-cyan-400/40 bg-cyan-500/15 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-cyan-300">
            <Sparkles className="h-3 w-3" />
            {displayOrg ? `${displayOrg} Sandbox` : 'Live Custody Mode'}
          </span>

          <p className="text-xs leading-snug text-slate-200 sm:text-sm">
            {isPilotOffer ? (
              <>
                <span className="font-bold text-white">
                  30-Day Full Custody Pilot + Certified Underwriter PDFs
                </span>{' '}
                — <span className="font-extrabold text-emerald-400">$99 flat</span>{' '}
                <span className="hidden text-slate-400 md:inline">
                  (No telematics hardware · Instant activation)
                </span>
              </>
            ) : isBroker ? (
              <>
                <span className="font-bold text-white">
                  10 Client Workspaces + ACORD 127 VIN Scrubs
                </span>{' '}
                — <span className="font-extrabold text-cyan-300">$995/mo</span>{' '}
                <span className="hidden text-slate-400 md:inline">
                  ($100/mo credit per active fleet = $0/mo net at 10 fleets)
                </span>
              </>
            ) : isLanding ? (
              <>
                <span className="font-bold text-white">
                  24/7 NHTSA Recall Custody + Certified Underwriter PDFs
                </span>{' '}
                — <span className="font-extrabold text-cyan-300">From $495/mo</span>{' '}
                <span className="hidden text-slate-400 md:inline">
                  (Agency Partner Plan $995/mo with $100/fleet credits)
                </span>
              </>
            ) : (
              <>
                <span className="font-bold text-white">
                  {exposedCount > 0
                    ? `${exposedCount} Open Recall(s) Flagged — Lock In Continuous Monitoring`
                    : '24/7 NHTSA Recall Monitoring + Certified Underwriter PDFs'}
                </span>{' '}
                — <span className="font-extrabold text-cyan-300">From $495/mo</span>
              </>
            )}
          </p>
        </div>

        <button
          type="button"
          onClick={handleActivateClick}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-400 px-4 py-1.5 text-xs font-extrabold text-slate-950 shadow-md shadow-emerald-500/20 transition hover:bg-emerald-300 sm:w-auto sm:text-sm cursor-pointer whitespace-nowrap"
        >
          <ShieldCheck className="h-4 w-4 shrink-0" />
          <span>
            {isPilotOffer
              ? 'Activate $99 Pilot Now'
              : isBroker
              ? 'Activate Brokerage ($995/mo)'
              : isLanding
              ? 'See Plans & Activate'
              : 'Activate Fleet Custody'}
          </span>
          <ArrowRight className="h-3.5 w-3.5 shrink-0" />
        </button>
      </div>
    </div>
  );
};