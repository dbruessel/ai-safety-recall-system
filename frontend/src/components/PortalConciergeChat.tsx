import React, { useState, useMemo, useEffect } from 'react';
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
  onTriggerAction?: (
    actionKey: 'dispatch_wo' | 'export_packet' | 'import_schedule' | 'scrub_vins'
  ) => void;
}

interface ConciergeQaItem {
  id: string;
  question: string;
  answer: string;
  actionKey?: 'dispatch_wo' | 'export_packet' | 'import_schedule' | 'scrub_vins';
  ctaLabel: string;
  opensPricing: boolean;
}

const BOOKING_URL =
  import.meta.env.VITE_BOOKING_URL ||
  'https://calendar.app.google/vH4ZoHkb7Yev7mQr6';

const BROKER_QA_ITEMS: ConciergeQaItem[] = [
  {
    id: 'broker_credits',
    question: 'How do the $100/mo fleet credits work?',
    answer:
      'Brokerage Practice starts at $995/mo and includes a $100/mo credit per active client fleet—bringing net cost down to $0/mo at 10 active fleets.',
    actionKey: undefined,
    ctaLabel: 'Compare Plans & Credits →',
    opensPricing: true,
  },
  {
    id: 'broker_acord_scrub',
    question: 'How do I scrub renewal VINs or import ACORD 127 schedules?',
    answer:
      'Use the ACORD 127 / schedule importer or VIN scrub tools in /broker to validate VINs, surface open NHTSA safety recalls, and catch stale defects before policy binding or BOR pitches.',
    actionKey: 'import_schedule',
    ctaLabel: 'Open Schedule Importer →',
    opensPricing: false,
  },
  {
    id: 'broker_packet',
    question: 'What is in the Underwriter Submission Packet?',
    answer:
      'It packages an executive risk summary, cleared vs. open recall VIN breakdown, rate-credit posture, and shop closeout milestones. Free previews show a sample watermark; activating Brokerage Practice unlocks unmasked certificates.',
    actionKey: 'export_packet',
    ctaLabel: 'Export / Preview Packet →',
    opensPricing: false,
  },
  {
    id: 'broker_bor_teaser',
    question: 'How do I win a new BOR with a prospect risk teaser?',
    answer:
      'Use "Win New BOR Teaser" in /broker with a prospect fleet name, USDOT number, and unit count to highlight open NHTSA recall exposure and share a co-branded workspace link.',
    actionKey: 'scrub_vins',
    ctaLabel: 'Open VIN Audit Tool →',
    opensPricing: false,
  },
];

const FLEET_QA_ITEMS: ConciergeQaItem[] = [
  {
    id: 'fleet_remediate',
    question: 'How do I close out open recalls and lower exposure?',
    answer:
      'Open recalls remain flagged until routed to a shop work order and verified completed. Dispatching work orders and logging closeout updates the vehicle custody record and lowers open exposure.',
    actionKey: 'dispatch_wo',
    ctaLabel: 'Route Shop Work Order →',
    opensPricing: false,
  },
  {
    id: 'fleet_vin_csv',
    question: 'How do I run a VIN or CSV roster check?',
    answer:
      'Paste VINs or upload/drop a CSV/TXT roster to decode vehicles and check federal NHTSA recalls right away—no telematics integration is required to start.',
    actionKey: 'scrub_vins',
    ctaLabel: 'Jump to VIN / CSV Scrub →',
    opensPricing: false,
  },
  {
    id: 'fleet_fleetio_sync',
    question: 'How does Fleetio work-order sync work?',
    answer:
      'Once Fleetio is connected on an active plan, you can pull vehicles/work orders, dispatch recall work orders to Fleetio, and track repair progress alongside your NHTSA custody log.',
    actionKey: 'dispatch_wo',
    ctaLabel: 'Check Work Order Flow →',
    opensPricing: false,
  },
  {
    id: 'fleet_plans',
    question: 'Which Fleet plan fits my fleet size?',
    answer:
      'Growth Fleet ($495/mo) covers up to 100 monitored power units, while Enterprise Fleet ($1,450/mo) covers up to 250 power units with shop handoff and audit certificates.',
    actionKey: undefined,
    ctaLabel: 'Compare Fleet Plans →',
    opensPricing: true,
  },
];

const ANSWER_LOOKUP = [
  {
    keywords: ['credit', '$100', '$0', '10 fleet', 'ten fleet', 'brokerage practice', '$995'],
    answer:
      'Brokerage Practice is $995/mo with a $100/mo credit per active client fleet (reaching $0/mo net at 10 active fleets) and includes client workspaces, ACORD 127 / schedule imports, and co-branded reports.',
    ctaLabel: 'See Brokerage Plan →',
    opensPricing: true,
  },
  {
    keywords: ['acord', '127', 'ams', 'schedule', 'bor', 'teaser', 'underwriter', 'packet'],
    answer:
      'In /broker, you can import ACORD 127 / schedules, generate BOR prospect teasers, and export underwriter submission packets showing open vs. cleared VIN custody and remediation progress.',
    ctaLabel: 'Open Schedule Importer →',
    opensPricing: false,
    actionKey: 'import_schedule' as const,
  },
  {
    keywords: ['fleetio', 'work order', 'wo', 'shop', 'closeout', 'remediat', 'dispatch'],
    answer:
      'Open recalls can be routed to shop work orders and tracked through closeout so vehicles move from exposed to verified in your custody record.',
    ctaLabel: 'Route Shop Work Order →',
    opensPricing: false,
    actionKey: 'dispatch_wo' as const,
  },
  {
    keywords: ['vin', 'csv', 'nhtsa', 'scan', 'check', 'upload', 'roster'],
    answer:
      'You can check individual VINs or upload/paste a CSV/TXT roster to run live NHTSA recall checks right away—no telematics feed is required to get started.',
    ctaLabel: 'Jump to VIN / CSV Scrub →',
    opensPricing: false,
    actionKey: 'scrub_vins' as const,
  },
  {
    keywords: ['price', 'pricing', 'cost', 'plan', 'pilot', '$99', '$495', '$1,450', '1450', 'stripe', 'checkout'],
    answer:
      'Fleet plans include Growth Fleet ($495/mo) and Enterprise Fleet ($1,450/mo), while Brokerage Practice is $995/mo with $100/mo fleet credits.',
    ctaLabel: 'View Plans & Pricing →',
    opensPricing: true,
  },
];

function matchCustomQuestion(rawQuestion: string, activeMode: 'broker' | 'fleet') {
  const lower = rawQuestion.toLowerCase();
  for (const entry of ANSWER_LOOKUP) {
    if (entry.keywords.some((kw) => lower.includes(kw))) {
      return entry;
    }
  }

  if (activeMode === 'broker') {
    return {
      answer:
        'For /broker workflows, you can scrub renewal VINs, import ACORD 127 schedules, generate BOR teasers, or export underwriter packets. You can also click "10-Min Setup" to walk through your exact book with Dennis.',
      ctaLabel: 'Compare Plans & Credits →',
      opensPricing: true,
    };
  }

  return {
    answer:
      'For /fleet workflows, you can run live NHTSA VIN/CSV checks, route open recalls to shop work orders, and track closeout proof. You can also click "10-Min Setup" to walk through your fleet setup with Dennis.',
    ctaLabel: 'Compare Fleet Plans →',
    opensPricing: true,
  };
}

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
  const [selectedMode, setSelectedMode] = useState<'broker' | 'fleet'>(portal);
  const [draftNote, setDraftNote] = useState('');
  const [submittedNote, setSubmittedNote] = useState(false);
  const [selectedQaId, setSelectedQaId] = useState<string | null>(null);
  const [customAnswer, setCustomAnswer] = useState<{
    question: string;
    answer: string;
    ctaLabel: string;
    opensPricing: boolean;
    actionKey?: 'dispatch_wo' | 'export_packet' | 'import_schedule' | 'scrub_vins';
  } | null>(null);

  useEffect(() => {
    setSelectedMode(portal);
    setSelectedQaId(null);
    setCustomAnswer(null);
  }, [portal]);

  const qaList = useMemo(() => {
    if (selectedMode === 'broker') {
      return BROKER_QA_ITEMS.map((item) => {
        if (item.id === 'broker_packet' && selectedAccountName) {
          return {
            ...item,
            question: `What is in the Underwriter Packet for ${selectedAccountName}?`,
          };
        }
        return item;
      });
    }

    return FLEET_QA_ITEMS.map((item) => {
      if (item.id === 'fleet_remediate' && openRecallCount > 0) {
        return {
          ...item,
          question: `How do I close out ${openRecallCount} open recall(s)${
            exposureUsd > 0 ? ` ($${exposureUsd.toLocaleString()})` : ''
          }?`,
        };
      }
      return item;
    });
  }, [selectedMode, selectedAccountName, openRecallCount, exposureUsd, isPilotOffer]);

  const activeQaItem = useMemo(() => {
    if (customAnswer) return null;
    return qaList.find((q) => q.id === selectedQaId) || qaList[0];
  }, [qaList, selectedQaId, customAnswer]);

  const handleToggleMode = (nextMode: 'broker' | 'fleet') => {
    setSelectedMode(nextMode);
    setSelectedQaId(null);
    setCustomAnswer(null);
    setSubmittedNote(false);
    void trackAction(nextMode, 'concierge_mode_toggled', {
      is_high_intent: true,
      portal: nextMode,
      page_portal: portal,
      company_name: companyName,
    });
  };

  const handleToggleOpen = () => {
    const next = !isOpen;
    setIsOpen(next);
    setSubmittedNote(false);
    void trackAction(selectedMode, next ? 'concierge_chat_opened' : 'concierge_chat_closed', {
      is_high_intent: next,
      portal: selectedMode,
      page_portal: portal,
      company_name: companyName,
      is_paid: isPaid,
    });
  };

  const handleSelectQa = (item: ConciergeQaItem) => {
    setCustomAnswer(null);
    setSelectedQaId(item.id);
    setSubmittedNote(false);
    void trackAction(selectedMode, 'concierge_prompt_selected', {
      is_high_intent: true,
      portal: selectedMode,
      page_portal: portal,
      prompt_id: item.id,
      prompt_label: item.question,
      company_name: companyName,
    });
  };

  const handlePrimaryCta = () => {
    const target = customAnswer || activeQaItem;
    if (!target) return;

    void trackAction(selectedMode, 'concierge_action_clicked', {
      is_high_intent: true,
      portal: selectedMode,
      page_portal: portal,
      prompt_id: 'id' in target ? target.id : 'custom_question',
      opens_pricing: target.opensPricing,
      action_key: target.actionKey || null,
      company_name: companyName,
    });

    if (target.opensPricing && onOpenPricing) {
      onOpenPricing(`concierge_${selectedMode}`, true);
      return;
    }

    if (target.actionKey && onTriggerAction) {
      onTriggerAction(target.actionKey);
      setIsOpen(false);
      return;
    }

    if (onOpenPricing) {
      onOpenPricing(`concierge_${selectedMode}`, false);
    }
  };

  const handleBookSetup = () => {
    void trackAction(selectedMode, 'concierge_book_setup_clicked', {
      is_high_intent: true,
      portal: selectedMode,
      page_portal: portal,
      company_name: companyName,
    });
    window.open(BOOKING_URL, '_blank', 'noopener,noreferrer');
  };

  const handleSendQuestion = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = draftNote.trim();
    if (!trimmed) return;

    const matched = matchCustomQuestion(trimmed, selectedMode);
    setCustomAnswer({
      question: trimmed,
      answer: matched.answer,
      ctaLabel: matched.ctaLabel,
      opensPricing: matched.opensPricing,
      actionKey: 'actionKey' in matched ? matched.actionKey : undefined,
    });
    setSelectedQaId(null);

    void trackAction(selectedMode, 'concierge_question_submitted', {
      is_high_intent: true,
      portal: selectedMode,
      page_portal: portal,
      company_name: companyName,
      selected_account: selectedAccountName || null,
      question_preview: trimmed.slice(0, 160),
    });

    setDraftNote('');
    setSubmittedNote(true);
  };

  const displayedAnswer = customAnswer ? customAnswer.answer : activeQaItem?.answer;
  const displayedCtaLabel = customAnswer ? customAnswer.ctaLabel : activeQaItem?.ctaLabel;

  return (
    <div className="fixed bottom-5 right-5 z-50 font-mono">
      {isOpen && (
        <div className="mb-3 w-[340px] sm:w-[390px] rounded-2xl bg-[#0B101D] border border-cyan-500/50 shadow-2xl overflow-hidden text-xs text-slate-100">
          <div className="flex items-center justify-between px-4 py-3 bg-slate-900/95 border-b border-slate-800 gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" />
              <div className="min-w-0">
                <div className="font-bold text-white text-xs flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                  <span className="truncate">
                    RecallLogic {selectedMode === 'broker' ? '/broker' : '/fleet'} Help
                  </span>
                </div>
                <div className="text-[10px] text-slate-400 truncate">
                  {selectedAccountName || companyName}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <div className="inline-flex rounded-lg bg-slate-950 p-0.5 border border-slate-800 text-[10px]">
                <button
                  type="button"
                  onClick={() => handleToggleMode('broker')}
                  className={`px-2 py-1 rounded-md font-bold cursor-pointer transition ${
                    selectedMode === 'broker'
                      ? 'bg-cyan-500 text-slate-950'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  /broker
                </button>
                <button
                  type="button"
                  onClick={() => handleToggleMode('fleet')}
                  className={`px-2 py-1 rounded-md font-bold cursor-pointer transition ${
                    selectedMode === 'fleet'
                      ? 'bg-emerald-400 text-slate-950'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  /fleet
                </button>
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
          </div>

          <div className="p-4 space-y-3.5 max-h-[75vh] overflow-y-auto">
            <div className="space-y-1.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-400 font-bold">
                Common Questions ({selectedMode === 'broker' ? 'Broker' : 'Fleet'})
              </div>
              <div className="flex flex-col gap-1.5">
                {qaList.map((item) => {
                  const isSelected = !customAnswer && activeQaItem?.id === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleSelectQa(item)}
                      className={`text-left px-3 py-2 rounded-xl border transition cursor-pointer leading-snug ${
                        isSelected
                          ? 'bg-cyan-950/70 border-cyan-500/70 text-cyan-100 font-semibold'
                          : 'bg-slate-950/80 border-slate-800 text-slate-300 hover:border-slate-700 hover:text-white'
                      }`}
                    >
                      {item.question}
                    </button>
                  );
                })}
              </div>
            </div>

            {displayedAnswer && (
              <div className="rounded-xl bg-slate-950 border border-slate-800 p-3 space-y-2.5">
                {customAnswer && (
                  <div className="text-[10px] text-cyan-300 font-semibold">
                    You asked: &ldquo;{customAnswer.question}&rdquo;
                  </div>
                )}
                <p className="text-[11px] text-slate-200 leading-relaxed font-sans">
                  {displayedAnswer}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  {displayedCtaLabel && (
                    <button
                      type="button"
                      onClick={handlePrimaryCta}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-bold text-[11px] cursor-pointer transition"
                    >
                      <span>{displayedCtaLabel}</span>
                      <ArrowUpRight className="w-3.5 h-3.5" />
                    </button>
                  )}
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

            <form
              onSubmit={handleSendQuestion}
              className="space-y-2 pt-2 border-t border-slate-800/80"
            >
              <label className="block text-[10px] uppercase tracking-wider text-slate-400 font-bold">
                Ask Another Question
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
                    selectedMode === 'broker'
                      ? 'Ask about $100 credits, ACORD 127, or BOR teasers...'
                      : 'Ask about VIN checks, Fleetio sync, or fleet plans...'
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
                  Answered above and logged to your session activity. Need personal help? Use 10-Min Setup or try another question.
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