import React, { useState, useMemo } from 'react';
import { MessageSquare, X, Send, Calendar, ArrowUpRight, Sparkles } from 'lucide-react';
import { trackAction } from '../utils/telemetry';

export interface PortalConciergeProps {
  portal: 'fleet' | 'broker';
  companyName: string;
  isPaid?: boolean;
  isPilotOffer?: boolean;
  openRecallCount?: number;
  exposureUsd?: number;
  selectedAccountName?: string;
  onOpenPricing?: (source: string, startCheckoutSession?: boolean) => void;
  onTriggerAction?: (actionKey: 'dispatch_wo' | 'export_packet' | 'import_schedule' | 'scrub_vins') => void;
}

const BOOKING_URL =
  import.meta.env.VITE_BOOKING_URL ||
  'https://calendar.app.google/vH4ZoHkb7Yev7mQr6';

export const PortalConciergeChat: React.FC<PortalConciergeProps> = ({
  portal,
  companyName,
  isPaid = false,
  isPilotOffer = false,
  openRecallCount = 0,
  exposureUsd = 0,
  selectedAccountName,
  onOpenPricing,
  onTriggerAction,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [draftNote, setDraftNote] = useState('');
  const [submittedNote, setSubmittedNote] = useState(false);
  const [selectedPromptId, setSelectedPromptId] = useState<string | null>(null);

  const quickPrompts = useMemo(() => {
    if (portal === 'broker') {
      const targetAcct = selectedAccountName || 'your commercial accounts';
      return [
        {
          id: 'broker_packet',
          label: `Export Underwriter Packet for ${targetAcct}`,
          reply: `You can generate a carrier-ready submission packet for ${targetAcct} with open vs. cleared VIN status and shop closeout milestones. ${
            isPaid
              ? 'Click below to export your packet now.'
              : 'Free previews include a sample watermark—activating Brokerage Practice ($995/mo, $100/mo credit per active fleet) unlocks unmasked certificates.'
          }`,
          actionKey: 'export_packet' as const,
          ctaLabel: isPaid ? 'Export Submission Packet →' : 'See Brokerage Plan ($995/mo) →',
          opensPricing: !isPaid,
        },
        {
          id: 'broker_scrub',
          label: 'Scrub renewal VINs or import ACORD 127',
          reply:
            'Run a VIN custody scrub or import an ACORD 127 / AMS schedule to catch open NHTSA safety recalls and stale defects before policy binding or BOR pitches.',
          actionKey: 'import_schedule' as const,
          ctaLabel: 'Open Schedule Importer →',
          opensPricing: false,
        },
        {
          id: 'broker_credits',
          label: 'How do the $100/mo fleet credits work?',
          reply:
            'Brokerage Practice starts at $995/mo and includes a $100/mo credit per active client fleet—bringing net cost down to $0/mo at 10 active fleets.',
          actionKey: undefined,
          ctaLabel: 'Compare Plans & Credits →',
          opensPricing: true,
        },
      ];
    }

    return [
      {
        id: 'fleet_remediate',
        label:
          openRecallCount > 0
            ? `Close out ${openRecallCount} open recall(s) (${exposureUsd > 0 ? `$${exposureUsd.toLocaleString()}` : 'exposure'})`
            : 'Check VIN recall & work-order status',
        reply:
          openRecallCount > 0
            ? `You currently have ${openRecallCount} open recall unit(s) showing$${exposureUsd.toLocaleString()} in exposure. Routing open items to shop work orders and logging verified completion closes exposure in your audit trail.`
            : 'Drop or paste VINs in the ingestion hub to run a live NHTSA recall check and keep an unbroken custody record.',
        actionKey: 'dispatch_wo' as const,
        ctaLabel: isPaid ? 'Route Shop Work Order →' : 'Unlock Live Work Orders & Monitoring →',
        opensPricing: !isPaid,
      },
      {
        id: 'fleet_batch_vin',
        label: 'Run a VIN or CSV roster scrub',
        reply:
          'Paste individual VINs or a CSV/TXT roster to decode vehicles and check federal NHTSA recalls right away—no telematics integration required to start.',
        actionKey: 'scrub_vins' as const,
        ctaLabel: 'Jump to VIN / CSV Scrub →',
        opensPricing: false,
      },
      {
        id: 'fleet_plans',
        label: isPilotOffer ? 'Review $99 30-day pilot vs. monthly plans' : 'Compare Fleet Custody plans ($495–$1,450/mo)',
        reply: isPilotOffer
          ? 'The $99 30-day pilot covers continuous NHTSA monitoring for up to 100 power units plus unwatermarked Underwriter Custody PDFs.'
          : 'Growth Fleet ($495/mo) covers up to 100 power units, and Enterprise Fleet ($1,450/mo) covers up to 250 units with shop handoff and audit certificates.',
        actionKey: undefined,
        ctaLabel: isPilotOffer ? 'Activate $99 Pilot →' : 'View Fleet Plans →',
        opensPricing: true,
      },
    ];
  }, [portal, selectedAccountName, isPaid, isPilotOffer, openRecallCount, exposureUsd]);

  const activePrompt = useMemo(
    () => quickPrompts.find((p) => p.id === selectedPromptId) || quickPrompts[0],
    [quickPrompts, selectedPromptId]
  );

  const handleToggleOpen = () => {
    const next = !isOpen;
    setIsOpen(next);
    setSubmittedNote(false);
    void trackAction(portal, next ? 'concierge_chat_opened' : 'concierge_chat_closed', {
      is_high_intent: next,
      portal,
      company_name: companyName,
      is_paid: isPaid,
    });
  };

  const handleSelectPrompt = (promptId: string, label: string) => {
    setSelectedPromptId(promptId);
    setSubmittedNote(false);
    void trackAction(portal, 'concierge_prompt_selected', {
      is_high_intent: true,
      portal,
      prompt_id: promptId,
      prompt_label: label,
      company_name: companyName,
    });
  };

  const handlePrimaryCta = () => {
    if (!activePrompt) return;
    void trackAction(portal, 'concierge_action_clicked', {
      is_high_intent: true,
      portal,
      prompt_id: activePrompt.id,
      opens_pricing: activePrompt.opensPricing,
      action_key: activePrompt.actionKey || null,
      company_name: companyName,
    });

    if (activePrompt.opensPricing && onOpenPricing) {
      onOpenPricing(`concierge_${activePrompt.id}`, true);
      return;
    }

    if (activePrompt.actionKey && onTriggerAction) {
      onTriggerAction(activePrompt.actionKey);
      setIsOpen(false);
      return;
    }

    if (onOpenPricing) {
      onOpenPricing(`concierge_${activePrompt.id}`, false);
    }
  };

  const handleBookSetup = () => {
    void trackAction(portal, 'concierge_book_setup_clicked', {
      is_high_intent: true,
      portal,
      company_name: companyName,
    });
    window.open(BOOKING_URL, '_blank', 'noopener,noreferrer');
  };

  const handleSendQuestion = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = draftNote.trim();
    if (!trimmed) return;

    void trackAction(portal, 'concierge_question_submitted', {
      is_high_intent: true,
      portal,
      company_name: companyName,
      selected_account: selectedAccountName || null,
      question_preview: trimmed.slice(0, 160),
    });

    setDraftNote('');
    setSubmittedNote(true);
  };

  return (
    <div className="fixed bottom-5 right-5 z-50 font-mono">
      {isOpen && (
        <div className="mb-3 w-[340px] sm:w-[380px] rounded-2xl bg-[#0B101D] border border-cyan-500/50 shadow-2xl overflow-hidden text-xs text-slate-100">
          <div className="flex items-center justify-between px-4 py-3 bg-slate-900/95 border-b border-slate-800">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              <div>
                <div className="font-bold text-white text-xs flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-cyan-400" />
                  <span>RecallLogic {portal === 'broker' ? 'Broker' : 'Fleet'} Concierge</span>
                </div>
                <div className="text-[10px] text-slate-400 truncate max-w-[230px]">
                  {selectedAccountName || companyName}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={handleToggleOpen}
              className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer transition"
              aria-label="Close help chat"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="p-4 space-y-3.5 max-h-[75vh] overflow-y-auto">
            <div className="space-y-1.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-400 font-bold">
                Quick Answers &amp; Next Steps
              </div>
              <div className="flex flex-col gap-1.5">
                {quickPrompts.map((item) => {
                  const isSelected = activePrompt?.id === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleSelectPrompt(item.id, item.label)}
                      className={`text-left px-3 py-2 rounded-xl border transition cursor-pointer leading-snug ${
                        isSelected
                          ? 'bg-cyan-950/70 border-cyan-500/70 text-cyan-100 font-semibold'
                          : 'bg-slate-950/80 border-slate-800 text-slate-300 hover:border-slate-700 hover:text-white'
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {activePrompt && (
              <div className="rounded-xl bg-slate-950 border border-slate-800 p-3 space-y-2.5">
                <p className="text-[11px] text-slate-200 leading-relaxed font-sans">
                  {activePrompt.reply}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handlePrimaryCta}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-bold text-[11px] cursor-pointer transition"
                  >
                    <span>{activePrompt.ctaLabel}</span>
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={handleBookSetup}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-cyan-300 border border-cyan-500/40 font-semibold text-[11px] cursor-pointer transition"
                  >
                    <Calendar className="w-3 h-3" />
                    <span>10-Min Setup</span>
                  </button>
                </div>
              </div>
            )}

            <form onSubmit={handleSendQuestion} className="space-y-2 pt-2 border-t border-slate-800/80">
              <label className="block text-[10px] uppercase tracking-wider text-slate-400 font-bold">
                Ask a Question or Request Help
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={draftNote}
                  onChange={(e) => {
                    setDraftNote(e.target.value);
                    if (submittedNote) setSubmittedNote(false);
                  }}
                  placeholder={
                    portal === 'broker'
                      ? 'e.g., How do credits apply to 10 fleets?'
                      : 'e.g., How does Fleetio work-order sync work?'
                  }
                  className="flex-1 bg-slate-950 border border-slate-800 focus:border-cyan-500 rounded-lg px-2.5 py-2 text-[11px] text-white placeholder-slate-600 outline-none"
                />
                <button
                  type="submit"
                  disabled={!draftNote.trim()}
                  className="p-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 disabled:opacity-40 text-slate-950 font-bold cursor-pointer transition shrink-0"
                  aria-label="Send question"
                >
                  <Send className="w-3.5 h-3.5" />
                </button>
              </div>
              {submittedNote && (
                <p className="text-[11px] text-emerald-400 font-sans">
                  Logged your question—you can also grab a 10-minute walkthrough above or start checkout whenever ready.
                </p>
              )}
            </form>
          </div>
        </div>
      )}

      <button
        type="button"
        onClick={handleToggleOpen}
        className="ml-auto flex items-center gap-2 px-4 py-2.5 rounded-full bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-extrabold text-xs shadow-xl shadow-cyan-950/70 transition cursor-pointer"
      >
        <MessageSquare className="w-4 h-4 shrink-0" />
        <span>{isOpen ? 'Hide Help' : 'Need Help?'}</span>
      </button>
    </div>
  );
};

export default PortalConciergeChat;
