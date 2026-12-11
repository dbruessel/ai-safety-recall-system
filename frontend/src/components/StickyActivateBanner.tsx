// src/components/StickyActivateBanner.tsx
import React, { useState } from 'react';
import { ShieldCheck, ArrowRight, X, Sparkles } from 'lucide-react';
import { trackAction } from '../utils/telemetry';

interface StickyActivateBannerProps {
  portal: 'broker' | 'fleet';
  companyName?: string;
  onActivateClick: () => void;
  isPaidActive?: boolean;
  className?: string;
}

export const StickyActivateBanner: React.FC<StickyActivateBannerProps> = ({
  portal,
  companyName,
  onActivateClick,
  isPaidActive = false,
  className = '',
}) => {
  const [dismissed, setDismissed] = useState(false);

  if (isPaidActive || dismissed) return null;

  const isBroker = portal === 'broker';
  const displayOrg = companyName?.trim();

  const handleClick = () => {
    trackAction(portal, 'pricing_modal_opened', {
      source: 'sticky_activate_banner',
      plan_featured: isBroker ? 'brokerage_practice_995' : 'fleet_custody_495_1450',
      company_shown: displayOrg || 'generic_demo',
    });
    onActivateClick();
  };

  return (
    <div
      className={`sticky top-0 z-40 border-b border-cyan-500/30 bg-slate-950/95 backdrop-blur-md shadow-lg shadow-cyan-950/20 ${className}`}
    >
      <div className="mx-auto flex max-w-7xl flex-col items-start justify-between gap-2.5 px-4 py-2.5 sm:flex-row sm:items-center sm:px-6">
        <div className="flex items-start gap-2.5 sm:items-center">
          <span className="mt-0.5 inline-flex shrink-0 items-center gap-1 rounded-full border border-cyan-400/30 bg-cyan-500/10 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-cyan-300 sm:mt-0">
            <Sparkles className="h-3 w-3" />
            {displayOrg ? `${displayOrg} Sandbox` : 'Live Preview'}
          </span>

          <p className="text-xs leading-snug text-slate-200 sm:text-sm">
            {isBroker ? (
              <>
                <span className="font-semibold text-white">
                  10 Client Workspaces + Unlimited Producer Seats
                </span>{' '}
                — <span className="font-semibold text-cyan-300">\$995/mo</span>{' '}
                <span className="text-slate-400">
                  (\$100/mo credit per active client fleet = \$0/mo net at 10 fleets)
                </span>
              </>
            ) : (
              <>
                <span className="font-semibold text-white">
                  Live NHTSA Recall Monitoring + Certified Underwriter PDFs
                </span>{' '}
                — <span className="font-semibold text-cyan-300">From \$495/mo</span>{' '}
                <span className="text-slate-400">
                  (Instant CSV onboarding · Zero telematics hardware required)
                </span>
              </>
            )}
          </p>
        </div>

        <div className="flex w-full items-center justify-end gap-2 sm:w-auto">
          <button
            type="button"
            onClick={handleClick}
            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-cyan-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 shadow-sm shadow-cyan-500/25 transition hover:bg-cyan-400 focus:outline-none focus:ring-2 focus:ring-cyan-400 focus:ring-offset-2 focus:ring-offset-slate-950 sm:flex-initial sm:text-sm cursor-pointer"
          >
            <ShieldCheck className="h-4 w-4 shrink-0" />
            <span>{isBroker ? 'Activate Brokerage (\$995/mo)' : 'Activate Fleet Custody'}</span>
            <ArrowRight className="h-3.5 w-3.5 shrink-0" />
          </button>

          <button
            type="button"
            onClick={() => {
              trackAction(portal, 'sticky_banner_dismissed', { source: 'sticky_activate_banner' });
              setDismissed(true);
            }}
            aria-label="Dismiss activation banner"
            className="rounded-md p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-200 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
};