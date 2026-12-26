import React from 'react';
import { Wrench, Truck, FileText, ShieldCheck, ArrowDown, Plus } from 'lucide-react';

export interface FourthLayerStackProps {
  portal: 'landing' | 'broker' | 'fleet';
  variant?: 'full' | 'compact';
  className?: string;
}

export const FourthLayerStack: React.FC<FourthLayerStackProps> = ({
  portal,
  variant = 'full',
  className = '',
}) => {
  const insurtechTools =
    portal === 'broker'
      ? 'Certificial / TrustLayer / ACORD'
      : 'Certificial / TrustLayer / myCOI';

  const pillars = [
    {
      id: 'maintenance',
      category: '1. Maintenance',
      tools: 'Fleetio',
      promise: 'The wrench turned',
      status: '2-WAY LIVE',
      statusClass: 'bg-emerald-950/90 text-emerald-300 border-emerald-700/70',
      Icon: Wrench,
      iconClass: 'text-sky-400',
      iconBg: 'bg-sky-500/10 border-sky-500/30',
      cardClass: 'bg-slate-950/85 border-slate-800/90',
    },
    {
      id: 'telematics',
      category: '2. Telematics',
      tools: 'Samsara / Motive / Geotab',
      promise: 'The truck moved',
      status: 'UPCOMING SYNC',
      statusClass: 'bg-amber-950/90 text-amber-300 border-amber-700/70',
      Icon: Truck,
      iconClass: 'text-amber-400',
      iconBg: 'bg-amber-500/10 border-amber-500/30',
      cardClass: 'bg-slate-950/85 border-slate-800/90',
    },
    {
      id: 'insurtech',
      category: '3. Insurtech',
      tools: insurtechTools,
      promise: 'The policy is active',
      status: 'ACORD / COI READY',
      statusClass: 'bg-slate-900 text-slate-300 border-slate-700',
      Icon: FileText,
      iconClass: 'text-purple-400',
      iconBg: 'bg-purple-500/10 border-purple-500/30',
      cardClass: 'bg-slate-950/85 border-slate-800/90',
    },
  ];

  // COMPACT RIBBON FOR /BROKER AND /FLEET WORKSPACES
  if (variant === 'compact') {
    return (
      <div
        className={`rounded-2xl bg-[#070D19] border border-cyan-500/35 p-4 shadow-lg font-mono ${className}`}
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2 pb-3 mb-3 border-b border-slate-800/80">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[10px] font-bold uppercase tracking-widest text-cyan-400 bg-cyan-950/70 border border-cyan-800/70 px-2 py-0.5 rounded">
              Not A Replacement — The Missing 4th Layer
            </span>
            <span className="text-xs font-bold text-white font-sans">
              You already have the wrench, the truck, and the paperwork.{' '}
              <span className="text-cyan-300">RecallLogic is the shield.</span>
            </span>
          </div>
          <span className="text-[10px] text-slate-400 shrink-0">
            Notice → Exposure Miles → Verified Closeout
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
          {pillars.map((item) => {
            const IconComponent = item.Icon;
            return (
              <div
                key={item.id}
                className={`rounded-xl border p-3 flex items-start gap-2.5 ${item.cardClass}`}
              >
                <div className={`p-2 rounded-lg border shrink-0 ${item.iconBg}`}>
                  <IconComponent className={`w-4 h-4 ${item.iconClass}`} />
                </div>
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[10px] text-slate-400 uppercase font-bold truncate">
                      {item.category}
                    </span>
                    <span
                      className={`text-[8px] px-1.5 py-0.5 rounded border font-bold whitespace-nowrap ${item.statusClass}`}
                    >
                      {item.status}
                    </span>
                  </div>
                  <div className="text-white font-bold text-[11px] truncate">{item.tools}</div>
                  <div className="text-[11px] text-slate-300 font-sans italic">
                    &ldquo;{item.promise}&rdquo;
                  </div>
                </div>
              </div>
            );
          })}

          {/* 4TH LAYER: RECALLLOGIC SHIELD */}
          <div className="rounded-xl border border-cyan-400/70 bg-gradient-to-br from-cyan-950/60 via-slate-900 to-emerald-950/30 p-3 flex items-start gap-2.5 shadow-md shadow-cyan-950/40">
            <div className="p-2 rounded-lg border border-cyan-400/50 bg-cyan-500/15 shrink-0">
              <ShieldCheck className="w-4 h-4 text-cyan-300" />
            </div>
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex items-center justify-between gap-1">
                <span className="text-[10px] text-cyan-300 uppercase font-extrabold truncate">
                  4. Risk Defensibility
                </span>
                <span className="text-[8px] px-1.5 py-0.5 rounded border border-emerald-500/50 bg-emerald-500/15 text-emerald-300 font-bold whitespace-nowrap">
                  4TH LAYER
                </span>
              </div>
              <div className="text-white font-extrabold text-[11px] truncate">RecallLogic</div>
              <div className="text-[11px] text-emerald-300 font-sans font-semibold">
                &ldquo;The fleet is protected&rdquo;
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // FULL HERO BILLBOARD FOR /LANDING
  return (
    <div
      className={`rounded-2xl bg-gradient-to-b from-[#08101E] to-[#070D19] border border-cyan-500/40 p-5 sm:p-6 shadow-2xl space-y-5 font-mono ${className}`}
    >
      {/* EYEBROW, HEADLINE & SUBHEAD */}
      <div className="text-center max-w-3xl mx-auto space-y-2">
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-cyan-950/80 border border-cyan-700/60 text-[10px] font-bold uppercase tracking-widest text-cyan-300">
          Not A Replacement — The Missing 4th Layer
        </div>

        <h2 className="text-lg sm:text-2xl font-extrabold text-white tracking-tight font-sans leading-snug">
          You already have the{' '}
          <span className="inline-flex items-center gap-1 text-sky-300">
            <Wrench className="w-4 h-4 sm:w-5 sm:h-5 inline" /> wrench
          </span>
          , the{' '}
          <span className="inline-flex items-center gap-1 text-amber-300">
            <Truck className="w-4 h-4 sm:w-5 sm:h-5 inline" /> truck
          </span>
          , and the{' '}
          <span className="inline-flex items-center gap-1 text-purple-300">
            <FileText className="w-4 h-4 sm:w-5 sm:h-5 inline" /> paperwork
          </span>
          .{' '}
          <span className="text-cyan-300">
            RecallLogic is the{' '}
            <span className="inline-flex items-center gap-1 text-emerald-300">
              <ShieldCheck className="w-4 h-4 sm:w-5 sm:h-5 inline" /> shield
            </span>
            .
          </span>
        </h2>

        <p className="text-xs sm:text-sm text-slate-300 font-sans leading-relaxed">
          Your existing tools run operations and track policies. RecallLogic connects them into one
          append-only NHTSA recall chain of custody—built to survive a claim, renewal, or audit.
        </p>
      </div>

      {/* TOP 3 EXISTING OPERATIONAL TOOLS */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 relative">
        {pillars.map((item, idx) => {
          const IconComponent = item.Icon;
          return (
            <div key={item.id} className="relative flex items-stretch">
              <div
                className={`w-full rounded-xl border p-4 flex flex-col justify-between space-y-3 ${item.cardClass}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className={`p-2 rounded-lg border ${item.iconBg}`}>
                      <IconComponent className={`w-4 h-4 ${item.iconClass}`} />
                    </div>
                    <div>
                      <div className="text-[10px] text-slate-400 uppercase font-bold">
                        {item.category}
                      </div>
                      <div className="text-xs font-extrabold text-white">{item.tools}</div>
                    </div>
                  </div>
                  <span
                    className={`text-[9px] px-2 py-0.5 rounded border font-bold whitespace-nowrap ${item.statusClass}`}
                  >
                    {item.status}
                  </span>
                </div>

                <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between text-xs">
                  <span className="text-[10px] text-slate-500 uppercase">3-Word Promise</span>
                  <span className="text-slate-200 font-sans font-semibold italic">
                    &ldquo;{item.promise}&rdquo;
                  </span>
                </div>
              </div>

              {idx < 2 && (
                <div className="hidden md:flex items-center justify-center -right-2.5 top-1/2 -translate-y-1/2 absolute z-10 w-5 h-5 rounded-full bg-slate-900 border border-slate-700 text-slate-400">
                  <Plus className="w-3 h-3" />
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* VISUAL FUNNEL CONNECTOR */}
      <div className="flex flex-col items-center justify-center -my-1">
        <div className="hidden md:block w-2/3 h-3 border-b-2 border-l-2 border-r-2 border-cyan-500/35 rounded-b-xl" />
        <div className="w-7 h-7 rounded-full bg-cyan-950 border border-cyan-400/60 flex items-center justify-center text-cyan-300 shadow-md shadow-cyan-950/60 -mt-1">
          <ArrowDown className="w-3.5 h-3.5" />
        </div>
      </div>

      {/* 4TH LAYER: RECALLLOGIC SHIELD */}
      <div className="rounded-2xl border-2 border-cyan-400/70 bg-gradient-to-r from-cyan-950/60 via-[#0A1426] to-emerald-950/45 p-4 sm:p-5 shadow-[0_0_28px_rgba(6,182,212,0.16)]">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start sm:items-center gap-3.5">
            <div className="p-3 rounded-xl bg-cyan-500/15 border border-cyan-400/50 shrink-0">
              <ShieldCheck className="w-6 h-6 text-emerald-300" />
            </div>
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[10px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded bg-emerald-400 text-slate-950">
                  4th Layer · Vehicle Risk Defensibility
                </span>
                <span className="text-xs font-bold text-cyan-300">
                  RecallLogic — &ldquo;The fleet is protected&rdquo;
                </span>
              </div>
              <div className="text-xs sm:text-sm font-bold text-white">
                NHTSA Notice → Exposure Miles → Field Attestation → Verified Fleetio Closeout
              </div>
              <p className="text-[11px] text-slate-300 font-sans leading-snug">
                Connects maintenance logs, mileage context, and insurance schedules when an
                underwriter or attorney asks what happened between a recall notice and the repair.
              </p>
            </div>
          </div>

          <div className="shrink-0 flex lg:flex-col items-center lg:items-end justify-between gap-1.5 border-t lg:border-t-0 pt-2.5 lg:pt-0 border-slate-800/80 text-[11px]">
            <span className="text-slate-400 uppercase text-[10px]">Audit Deliverable</span>
            <span className="px-3 py-1.5 rounded-lg bg-slate-950/90 border border-emerald-500/40 text-emerald-300 font-bold whitespace-nowrap">
              Underwriter &amp; Claim Custody PDF
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};

export default FourthLayerStack;