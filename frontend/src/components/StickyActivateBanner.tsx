import React from 'react';
import { Sparkles, ShieldCheck, ArrowRight } from 'lucide-react';
import { trackAction } from '../utils/telemetry';

export interface StickyActivateBannerProps {
  portal: 'landing' | 'broker' | 'fleet';
  companyName?: string;
  isPaidActive?: boolean;
  isPilotOffer?: boolean;
  exposedCount?: number;
  onActivateClick: () => void;
  className?: string;
}

export const StickyActivateBanner: React.FC<StickyActivateBannerProps> = ({
  portal,
  companyName,
  isPaidActive = false,
  isPilotOffer = false,
  exposedCount = 0,
  onActivateClick,
  className = '',
}) => {
  if (isPaidActive) return null;

  const badgeLabel = companyName?.trim()
    ? `${companyName.trim().toUpperCase()} SANDBOX`
    : 'LIVE CUSTODY MODE';

  const handleClick = () => {
    trackAction(portal, 'pricing_modal_opened', {
      source: 'sticky_activate_banner',
      plan_featured: isPilotOffer ? 'pilot_99' : 'standard_495_995',
      company_shown: companyName || 'default',
    });
    onActivateClick();
  };

  return (
    <div
      className={`sticky top-0 z-50 w-full bg-gradient-to-r from-[#07111F] via-[#0B192C] to-[#07111F] border-b border-cyan-500/40 px-4 py-2 font-mono text-xs shadow-lg backdrop-blur-md ${className}`}
    >
      <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-cyan-950/90 border border-cyan-500/50 text-[10px] font-extrabold text-cyan-300 uppercase tracking-wider">
            <Sparkles className="w-3 h-3 text-cyan-400" />
            {badgeLabel}
          </span>

          {isPilotOffer ? (
            <span className="text-slate-200">
              <strong className="text-white">
                30-Day Full Custody Pilot + Certified Underwriter PDFs
              </strong>{' '}
              — <strong className="text-emerald-400">$99 flat</strong>{' '}
              <span className="hidden md:inline text-slate-400">
                (No telematics hardware • Instant activation)
              </span>
            </span>
          ) : portal === 'broker' ? (
            <span className="text-slate-200">
              <strong className="text-white">
                Brokerage Practice + Unlimited Pre-Bind VIN Scrubs
              </strong>{' '}
              — <strong className="text-emerald-400">$995/mo</strong>{' '}
              <span className="hidden md:inline text-slate-400">
                (Credits up to 5 fleets · 10+ active fleets graduate to Custom Brokerage)
              </span>
            </span>
          ) : (
            <span className="text-slate-200">
              <strong className="text-white">
                Continuous NHTSA Fleet Custody + Certified Underwriter PDFs
              </strong>{' '}
              — <strong className="text-emerald-400">From $495/mo</strong>{' '}
              <span className="hidden md:inline text-slate-400">
                {exposedCount > 0
                  ? `(${exposedCount} exposed unit${exposedCount === 1 ? '' : 's'} flagged • Instant activation)`
                  : '(No telematics hardware required • Instant activation)'}
              </span>
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={handleClick}
          className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-extrabold text-xs transition cursor-pointer shadow-md shadow-emerald-950/60 whitespace-nowrap"
        >
          <ShieldCheck className="w-3.5 h-3.5" />
          <span>
            {isPilotOffer
              ? 'Activate $99 Pilot Now'
              : portal === 'broker'
              ? 'Activate Brokerage Plan'
              : 'Activate Fleet Custody'}
          </span>
          <ArrowRight className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};

export default StickyActivateBanner;