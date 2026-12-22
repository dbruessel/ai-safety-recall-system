import React from 'react';
import { Link2, ShieldCheck, AlertTriangle, ChevronRight } from 'lucide-react';

export type CustodyLinkKey = 'notice' | 'exposure' | 'field_context' | 'closeout';

export interface CustodyLinkStatus {
  present: boolean;
  label: string;
  reason?: string;
}

export interface CustodyCompletenessSummary {
  score: number; // 0..4
  max: 4;
  tier: 'COMPLETE' | 'PARTIAL' | 'GAPPED' | 'UNLINKED';
  missing: CustodyLinkKey[];
  labels: Record<CustodyLinkKey, CustodyLinkStatus>;
}

export interface CustodyChainWrapperProps {
  completeness: CustodyCompletenessSummary;
  sealLabel?: string;
  compact?: boolean;
  activeLink?: CustodyLinkKey | null;
  onSelectLink?: (link: CustodyLinkKey) => void;
}

const LINK_ORDER: CustodyLinkKey[] = ['notice', 'exposure', 'field_context', 'closeout'];

const LINK_SUBTITLES: Record<CustodyLinkKey, string> = {
  notice: 'NHTSA campaign, component & date',
  exposure: 'Baseline + current odometer / miles',
  field_context: 'DVIR & Faults — or attest no-fault window',
  closeout: 'Fleetio WO + verified closeout meter',
};

export const CustodyChainWrapper: React.FC<CustodyChainWrapperProps> = ({
  completeness,
  sealLabel = 'APPEND-ONLY LEDGER',
  compact = false,
  activeLink = null,
  onSelectLink,
}) => {
  const isSealed = completeness.score === completeness.max && completeness.tier !== 'UNLINKED';

  return (
    <section
      aria-label="Chain of Custody"
      className="rounded-2xl border border-cyan-500/35 bg-[#070D19] overflow-hidden shadow-xl"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-slate-950/90 border-b border-slate-800/90 font-mono text-[11px]">
        <div className="flex items-center gap-2 text-cyan-300 font-bold uppercase tracking-wider">
          <Link2 className="w-3.5 h-3.5 text-cyan-400" />
          <span>Chain of Custody</span>
          <span className="text-slate-600">•</span>
          <span className="text-white">
            {completeness.score}/{completeness.max} Links
          </span>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-[10px] text-slate-400 hidden sm:inline">{sealLabel}</span>
          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${
              isSealed
                ? 'bg-emerald-950/80 text-emerald-300 border-emerald-600/60'
                : completeness.tier === 'UNLINKED'
                ? 'bg-amber-950/80 text-amber-300 border-amber-600/60'
                : 'bg-cyan-950/70 text-cyan-200 border-cyan-600/50'
            }`}
          >
            {isSealed ? (
              <ShieldCheck className="w-3 h-3" />
            ) : (
              <AlertTriangle className="w-3 h-3" />
            )}
            {completeness.tier}
          </span>
        </div>
      </div>

      <div className="p-3.5">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-2 items-stretch">
          {LINK_ORDER.map((key, idx) => {
            const link = completeness.labels[key];
            const ok = link.present;
            const isSelected = activeLink === key;
            const Tag = onSelectLink ? 'button' : 'div';

            return (
              <div key={key} className="relative flex items-center">
                <Tag
                  {...(onSelectLink
                    ? { type: 'button' as const, onClick: () => onSelectLink(key) }
                    : {})}
                  className={`w-full text-left rounded-xl border p-3 transition ${
                    onSelectLink ? 'cursor-pointer' : ''
                  } ${
                    isSelected ? 'ring-2 ring-cyan-400/70 ' : ''
                  }${
                    ok
                      ? 'bg-emerald-950/20 border-emerald-500/40 hover:border-emerald-400/70'
                      : 'bg-amber-950/20 border-amber-500/50 hover:border-amber-400/80'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1 font-mono text-[10px] uppercase tracking-wider">
                    <span className={ok ? 'text-emerald-300 font-bold' : 'text-amber-300 font-bold'}>
                      0{idx + 1} · {ok ? 'LINKED' : 'GAP'}
                    </span>
                    <span className="text-slate-500">{ok ? '✓' : '!'}</span>
                  </div>
                  <div className="text-xs font-bold text-white mt-1">
                    {key === 'field_context' && link.label === 'Field Context'
                      ? 'Field Context (DVIR & Faults)'
                      : link.label}
                  </div>
                  {!compact && (
                    <div className="text-[10px] text-slate-400 mt-0.5 leading-snug">
                      {ok ? LINK_SUBTITLES[key] : link.reason || LINK_SUBTITLES[key]}
                    </div>
                  )}
                </Tag>

                {idx < LINK_ORDER.length - 1 && (
                  <ChevronRight
                    aria-hidden="true"
                    className="hidden md:block w-4 h-4 text-cyan-500/60 -mr-3 ml-0.5 shrink-0 z-10"
                  />
                )}
              </div>
            );
          })}
        </div>

        <div className="mt-3 pt-2.5 border-t border-slate-800/80 flex flex-col sm:items-center sm:flex-row justify-between gap-1.5 text-[10px] font-mono text-slate-400">
          <span>
            <strong className="text-slate-200">Field Context (DVIR &amp; Faults)</strong> = telematics fault codes, DVIR defect reports, or an explicit no-fault operating window attestation.
          </span>
          <span>
            {completeness.missing.length === 0
              ? 'All 4 custody links present'
              : `Missing: ${completeness.missing.join(', ')}`}
          </span>
        </div>
      </div>
    </section>
  );
};

export default CustodyChainWrapper;