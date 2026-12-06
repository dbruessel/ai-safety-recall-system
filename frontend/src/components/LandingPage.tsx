import React, { useState, useEffect } from 'react';
import { supabase } from '../supabaseClient';
import { captureOutboundLead, getSessionAttribution, trackEvent } from '../utils/telemetry';
import {
  exportLossControlPdf,
  parseVinBatch,
  PdfVehicleTask,
  scrubVinsAndExportPdf,
} from '../utils/exportLossControlPdf';

export interface LandingPageProps {
  onSignIn: () => void;
  onSelectTier?: (
    tierId: 'standard' | 'professional' | 'enterprise',
    email?: string,
    companyName?: string
  ) => void;
  totalGlobalRecalls?: number;
}

export interface PricingTier {
  id: 'standard' | 'professional' | 'enterprise' | 'custom_enterprise';
  backendTierId?: 'standard' | 'professional' | 'enterprise';
  stripePriceId: string;
  name: string;
  subtitle: string;
  price: string;
  billing: string;
  badge: string;
  badgeStyle?: string;
  incentiveCallout?: string;
  popular?: boolean;
  color: string;
  buttonText: string;
  buttonStyle: string;
  features: string[];
}

const CUSTODY_STAGES = [
  {
    step: '01',
    stage: 'CUSTODY CREATED',
    title: 'Recall Detected on VIN',
    system: 'NHTSA Recalls + RecallLogic',
    detail:
      'Matches active vehicle VINs against federal recall campaigns and timestamps when open recall exposure became known.',
  },
  {
    step: '02',
    stage: 'LIVE EXPOSURE TRACKED',
    title: 'Telematics & Mileage Context',
    system: 'Samsara / Fleet Telemetry',
    detail:
      'Tracks whether affected units remain active, accumulate mileage since detection, or show related fault/safety signals.',
  },
  {
    step: '03',
    stage: 'HANDOFF TO SHOP',
    title: 'Maintenance & Work Order',
    system: 'Fleetio / Shop Workflow',
    detail:
      'Carries campaign, VIN, and defect details into maintenance execution so open repairs are tracked rather than stalled.',
  },
  {
    step: '04',
    stage: 'CUSTODY VERIFIED',
    title: 'Closeout & Insurtech Record',
    system: 'Audit Log & Certificates',
    detail:
      'Records repair completion and ongoing status to give safety teams, brokers, and underwriters an unbroken audit trail.',
  },
];

export const LandingPage: React.FC<LandingPageProps> = ({
  onSignIn,
  onSelectTier,
  totalGlobalRecalls,
}) => {
  const [realRecallCount, setRealRecallCount] = useState<number>(totalGlobalRecalls || 30381);

  // NAVBAR TICKER & POPOVER STATES
  const [tickerState, setTickerState] = useState<number>(0);
  const [showMacroTooltip, setShowMacroTooltip] = useState<boolean>(false);

  // BROKER LEAD CAPTURE MODAL STATE
  const [isBrokerModalOpen, setIsBrokerModalOpen] = useState<boolean>(false);
  const [brokerEmail, setBrokerEmail] = useState<string>('');
  const [brokerageName, setBrokerageName] = useState<string>('');
  const [portfolioSize, setPortfolioSize] = useState<string>('10-50');
  const [isSubmittingBrokerLead, setIsSubmittingBrokerLead] = useState<boolean>(false);
  const [brokerLeadSuccess, setBrokerLeadSuccess] = useState<boolean>(false);
  const [brokerLeadError, setBrokerLeadError] = useState<string>('');

  // AUTH / CERTIFICATE MODAL STATES
  const [isAuthModalOpen, setIsAuthModalOpen] = useState<boolean>(false);
  const [authMode, setAuthMode] = useState<'signin' | 'claim'>('claim');
  const [selectedTier, setSelectedTier] = useState<'standard' | 'professional' | 'enterprise'>(
    'professional'
  );
  const [email, setEmail] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [companyName, setCompanyName] = useState<string>('');
  const [selectedFeed, setSelectedFeed] = useState<string>('api_webhook');
  const [authError, setAuthError] = useState<string>('');
  const [isSubmittingAuth, setIsSubmittingAuth] = useState<boolean>(false);

  // INLINE CHECKOUT MODAL FOR UNAUTHENTICATED PRICING CLICKS
  const [pendingCheckoutTier, setPendingCheckoutTier] = useState<PricingTier | null>(null);
  const [isRedirectingStripe, setIsRedirectingStripe] = useState<boolean>(false);

  // AUDIENCE PERSONA TOGGLE STATE ('broker' | 'fleet')
  const [activePersona, setActivePersona] = useState<'broker' | 'fleet'>('broker');

  // DUAL-MODE 25-VIN SCANNER STATE
  const [ingestMode, setIngestMode] = useState<'paste' | 'upload'>('paste');
  const [auditAccountName, setAuditAccountName] = useState<string>('');
  const [auditBrokerName, setAuditBrokerName] = useState<string>('');
  const [pastedText, setPastedText] = useState<string>(
    '1FUJGLDR5MLKE1234\n1FT8W1Y85PKA54321\n4V4NC9EH5LN248192'
  );
  const [auditedTasks, setAuditedTasks] = useState<PdfVehicleTask[] | null>(null);
  const [isAuditing, setIsAuditing] = useState<boolean>(false);
  const [scanError, setScanError] = useState<string>('');
  const [isDragging, setIsDragging] = useState<boolean>(false);

  const parsedVins = parseVinBatch(pastedText);

  useEffect(() => {
    trackEvent({
      event: 'landing_opened',
      portal: 'landing',
    });

    const rawSearch = window.location.search.replace(/&;/g, '&').replace(/\]\(https?:.*$/i, '');
    const fallbackParams = new URLSearchParams(rawSearch);
    const fallbackEmail = (fallbackParams.get('email') || fallbackParams.get(';email') || '')
      .replace(/[\]\)]+$/g, '')
      .trim()
      .toLowerCase();
    const fallbackCompany = decodeURIComponent(
      fallbackParams.get('company') || fallbackParams.get(';company') || ''
    )
      .replace(/\]\(https?:.*$/i, '')
      .replace(/[\]\)]+$/g, '')
      .trim();

    if (fallbackEmail && fallbackEmail.includes('@') && !fallbackEmail.includes('{{')) {
      setBrokerEmail(fallbackEmail);
      setEmail(fallbackEmail);
    }
    if (fallbackCompany && !fallbackCompany.includes('{{')) {
      setBrokerageName(fallbackCompany);
      setCompanyName(fallbackCompany);
      setAuditBrokerName(fallbackCompany);
    }

    captureOutboundLead('landing', 'Landing Page Click').then(
      ({ email: capturedEmail, company: capturedCompany }) => {
        const cleanEmail = (capturedEmail || '').replace(/[\]\)]+$/g, '').trim();
        const cleanCompany = (capturedCompany || '')
          .replace(/\]\(https?:.*$/i, '')
          .replace(/[\]\)]+$/g, '')
          .trim();

        if (cleanEmail && cleanEmail.includes('@') && !cleanEmail.includes('{{')) {
          setBrokerEmail(cleanEmail);
          setEmail(cleanEmail);
        }
        if (cleanCompany && !cleanCompany.includes('{{')) {
          setBrokerageName(cleanCompany);
          setCompanyName(cleanCompany);
          setAuditBrokerName(cleanCompany);
        }
      }
    );

    let pricingTracked = false;
    const pricingEl = document.getElementById('pricing');
    if (pricingEl && typeof IntersectionObserver !== 'undefined') {
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries[0]?.isIntersecting && !pricingTracked) {
            pricingTracked = true;
            trackEvent({
              event: 'pricing_section_viewed',
              portal: 'landing',
            });
            observer.disconnect();
          }
        },
        { threshold: 0.35 }
      );
      observer.observe(pricingEl);
      return () => observer.disconnect();
    }
  }, []);

  useEffect(() => {
    const interval = setInterval(() => {
      setTickerState((prev) => (prev === 0 ? 1 : 0));
    }, 3500);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    async function fetchRecallCount() {
      try {
        const { count, error } = await supabase
          .from('recall_definitions')
          .select('*', { count: 'exact', head: true });

        if (!error && count !== null) {
          setRealRecallCount(count);
        }
      } catch (err) {
        console.warn('Could not fetch recall count from Supabase:', err);
      }
    }

    fetchRecallCount();
  }, []);

  const estimatedMacroExposureUsd = Math.round(realRecallCount * 0.18 * 250000);

  const auditSummary = React.useMemo(() => {
    if (!auditedTasks || auditedTasks.length === 0) return null;
    const exposureByVin = new Map<string, number>();
    let openUnits = 0;

    auditedTasks.forEach((t) => {
      if (t.compliance_status === 'OPEN') {
        openUnits += 1;
        const risk = t.severity === 'NUCLEAR' ? 250000 : t.severity === 'HIGH' ? 50000 : 10000;
        const prev = exposureByVin.get(t.vin) || 0;
        if (risk > prev) exposureByVin.set(t.vin, risk);
      }
    });

    let totalExposure = 0;
    exposureByVin.forEach((v) => {
      totalExposure += v;
    });

    return {
      totalUnits: auditedTasks.length,
      openUnits,
      clearedUnits: auditedTasks.length - openUnits,
      totalExposure,
    };
  }, [auditedTasks]);

  const jumpToPersonaAndAudit = (persona: 'broker' | 'fleet') => {
    setActivePersona(persona);
    document.getElementById('live-vin-audit')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleBrokerLeadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmittingBrokerLead(true);
    setBrokerLeadError('');

    try {
      const cleanEmail = brokerEmail.trim().toLowerCase();
      const cleanBrokerage = brokerageName.trim();

      const { error } = await supabase.from('broker_leads').upsert(
        {
          email: cleanEmail,
          brokerage_name: cleanBrokerage,
          portfolio_size: portfolioSize,
        },
        { onConflict: 'email' }
      );

      if (error) throw error;

      trackEvent({
        event: 'landing_broker_modal_submitted',
        portal: 'landing',
        metadata: {
          email: cleanEmail,
          brokerage_name: cleanBrokerage,
          portfolio_size: portfolioSize,
        },
      });

      setBrokerLeadSuccess(true);
    } catch (err: any) {
      console.error('Supabase broker lead submission error:', err);
      setBrokerLeadError(
        err.message || 'Failed to submit request. Please check database permissions.'
      );
    } finally {
      setIsSubmittingBrokerLead(false);
    }
  };

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    setIsSubmittingAuth(true);

    try {
      if (authMode === 'signin') {
        const { data, error } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password: password,
        });

        if (error) throw error;

        if (data.session) {
          setIsAuthModalOpen(false);
          onSignIn();
        }
      } else {
        const finalCompanyName =
          companyName.trim() || `${email.split('@')[0].toUpperCase()} Fleet Co.`;

        await supabase.from('leads').insert([
          {
            email: email.trim(),
            company_name: finalCompanyName,
            selected_tier: selectedTier,
            primary_feed: selectedFeed,
            created_at: new Date().toISOString(),
          },
        ]);

        trackEvent({
          event: 'landing_certificate_claimed',
          portal: 'landing',
          metadata: {
            email: email.trim().toLowerCase(),
            company_name: finalCompanyName,
            selected_tier: selectedTier,
          },
        });

        await exportLossControlPdf(
          auditAccountName.trim() || finalCompanyName,
          auditedTasks || undefined,
          auditBrokerName.trim() || undefined
        );

        setIsSubmittingAuth(false);
        setIsAuthModalOpen(false);

        if (onSelectTier) {
          onSelectTier(selectedTier, email.trim(), finalCompanyName);
        } else {
          onSignIn();
        }
      }
    } catch (err: any) {
      setAuthError(err.message || 'An error occurred during authentication.');
      setIsSubmittingAuth(false);
    }
  };

  const runLiveVinBatchAudit = async (rawInput: string, exportPdfImmediately: boolean) => {
    setScanError('');
    const uniqueVins = parseVinBatch(rawInput);

    if (uniqueVins.length === 0) {
      setScanError('No valid 17-character VINs found. Paste up to 25 VINs and try again.');
      return;
    }

    setIsAuditing(true);
    setAuditedTasks(null);

    const targetAccount =
      auditAccountName.trim() || companyName.trim() || 'Prospective Commercial Fleet';
    const targetBroker = auditBrokerName.trim() || brokerageName.trim() || undefined;

    trackEvent({
      event: 'vin_audit_submitted',
      portal: 'landing',
      metadata: {
        vin_count: uniqueVins.length,
        account_name: targetAccount,
        brokerage_name: targetBroker || 'direct',
        export_pdf: exportPdfImmediately,
      },
    });

    try {
      const tasks = await scrubVinsAndExportPdf({
        vins: uniqueVins,
        accountName: targetAccount,
        preparedBy: targetBroker,
      });

      setAuditedTasks(tasks);

      const openCount = tasks.filter((t) => t.compliance_status === 'OPEN').length;

      trackEvent({
        event: 'certificate_exported',
        portal: 'landing',
        metadata: {
          vin_count: uniqueVins.length,
          open_recalls: openCount,
          account_name: targetAccount,
          brokerage_name: targetBroker || 'direct',
        },
      });

      supabase
        .from('vin_searches')
        .insert([
          {
            email: email ? email.trim().toLowerCase() : null,
            vins: uniqueVins,
            open_recalls_found: openCount,
            ref_source: 'landing_25vin_pdf_audit',
            user_agent: typeof navigator !== 'undefined' ? navigator.userAgent : null,
          },
        ])
        .then(({ error }) => {
          if (error) console.warn('vin_searches insert skipped:', error.message);
        });
    } catch (err: any) {
      setScanError(err.message || 'Error connecting to federal NHTSA recall database.');
    } finally {
      setIsAuditing(false);
    }
  };

  const handlePasteSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!pastedText.trim()) {
      setScanError('Please paste up to 25 17-character VINs.');
      return;
    }
    runLiveVinBatchAudit(pastedText, true);
  };

  const processVinFile = async (file: File) => {
    try {
      const text = await file.text();
      setPastedText(text.toUpperCase());
      await runLiveVinBatchAudit(text, true);
    } catch {
      setScanError('Failed to parse file. Please upload a valid .csv or .txt VIN roster.');
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      processVinFile(e.dataTransfer.files[0]);
    }
  };

  const executeStripeCheckout = async (
    tier: PricingTier,
    customerEmail: string,
    customerCompany: string
  ) => {
    const backendTier =
      tier.backendTierId || (tier.id as 'standard' | 'professional' | 'enterprise');

    setIsRedirectingStripe(true);
    try {
      const cleanEmail = customerEmail.trim().toLowerCase();
      const cleanCompany = customerCompany.trim() || 'RecallLogic Partner Workspace';

      await supabase.from('broker_leads').upsert(
        {
          email: cleanEmail,
          brokerage_name: cleanCompany,
          portfolio_size: `Landing Checkout: ${tier.name} (${tier.price})`,
        },
        { onConflict: 'email' }
      );

      await Promise.race([
        trackEvent({
          event: 'checkout_session_started',
          portal: 'landing',
          metadata: {
            plan_id: backendTier,
            ui_plan_id: tier.id,
            plan_name: tier.name,
            price: tier.price,
            customer_email: cleanEmail,
            company_name: cleanCompany,
          },
        }),
        new Promise((resolve) => setTimeout(resolve, 350)),
      ]);

      const returnPath =
        tier.id === 'enterprise'
          ? '/broker?demo=true'
          : `/taskboard/demo?role=fleet&tier=${tier.id}`;
      const apiBaseUrl =
        import.meta.env.VITE_API_URL || 'https://ai-safety-recall-system.onrender.com';

      const response = await fetch(`${apiBaseUrl}/api/stripe/create-checkout-session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: cleanEmail,
          customer_email: cleanEmail,
          tier: backendTier,
          company_name: cleanCompany,
          success_url: `${window.location.origin}${returnPath}&checkout=success&tier=${tier.id}`,
          cancel_url: `${window.location.origin}?checkout=cancel`,
        }),
      });

      if (!response.ok) {
        const errData = await response
          .json()
          .catch(() => ({ detail: 'Checkout session creation failed' }));
        throw new Error(errData.detail || `Server returned ${response.status}`);
      }

      const session = await response.json();

      if (session.url) {
        window.location.href = session.url;
      } else {
        throw new Error('Stripe URL not returned from backend.');
      }
    } catch (err: any) {
      console.error('Stripe Checkout Error:', err);
      alert(
        `Stripe Checkout Error: ${err.message}. You can also email dennis@recalllogic.ai for immediate invoice activation.`
      );
    } finally {
      setIsRedirectingStripe(false);
    }
  };

  const handleTierCheckout = async (tier: PricingTier) => {
    if (tier.id === 'custom_enterprise') {
      trackEvent({
        event: 'landing_enterprise_scope_requested',
        portal: 'landing',
        metadata: { tier: 'custom_enterprise' },
      });
      window.location.href =
        'mailto:dennis@recalllogic.ai?subject=RecallLogic%20National%20Enterprise%20%2F%20MGA%20Deployment&body=Hi%20Dennis%2C%0A%0AWe%20would%20like%20to%20scope%20an%20Enterprise%20deployment%20for%20our%20fleet%20%2F%20book.%0A%0ACompany%3A%20%0AEstimated%20Power%20Units%3A%20%0ACurrent%20Telematics%20%2F%20Maintenance%20System%3A%20';
      return;
    }

    const attribution = getSessionAttribution();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    const resolvedEmail = email.trim() || user?.email || attribution.prospect_email || '';
    const resolvedCompany =
      companyName.trim() ||
      brokerageName.trim() ||
      user?.user_metadata?.company_name ||
      attribution.prospect_company ||
      '';

    if (!resolvedEmail || !resolvedEmail.includes('@')) {
      setPendingCheckoutTier(tier);
      return;
    }

    await executeStripeCheckout(tier, resolvedEmail, resolvedCompany);
  };

  const pricingTiers: PricingTier[] = [
    {
      id: 'standard',
      backendTierId: 'standard',
      stripePriceId: import.meta.env.VITE_STRIPE_PRICE_STANDARD || '',
      name: 'Growth Fleet',
      subtitle: 'Core Custody & Recall Tracking',
      price: '$495',
      billing: '/ mo',
      badge: 'CHAIN OF CUSTODY',
      color: 'border-slate-800 bg-slate-900/50',
      buttonText: 'Start Custody Tracking',
      buttonStyle: 'bg-slate-800 text-slate-200 hover:bg-slate-700 font-bold',
      features: [
        'Up to 100 Monitored Power Units',
        'Continuous NHTSA Recall Detection & Timestamps',
        'CSV & Bulk VIN Roster Ingestion',
        'Open Recall & Exposure Liability Alerts',
        'Standard Compliance & Audit Summary',
      ],
    },
    {
      id: 'professional',
      backendTierId: 'professional',
      stripePriceId: import.meta.env.VITE_STRIPE_PRICE_PRO || '',
      name: 'Enterprise Fleet',
      subtitle: 'Telematics + Maintenance Custody',
      price: '$1,450',
      billing: '/ mo',
      badge: 'MOST POPULAR',
      badgeStyle: 'bg-[#06B6D4] text-slate-950',
      popular: true,
      color:
        'border-[#06B6D4] bg-gradient-to-b from-[#06B6D4]/10 to-slate-900/80 shadow-[0_0_30px_rgba(6,182,212,0.15)]',
      buttonText: 'Activate Fleet Custody',
      buttonStyle: 'bg-[#06B6D4] text-slate-950 hover:bg-cyan-400 font-bold',
      features: [
        'Up to 250 Monitored Power Units',
        'Telematics & Maintenance Workflow Sync',
        'Mileage-Since-Detection & Severity Triage',
        'Verified Closeout & Underwriter PDF Certs',
        'Audit-Ready Remediation Evidence Locker',
      ],
    },
    {
      id: 'enterprise',
      backendTierId: 'enterprise',
      stripePriceId: import.meta.env.VITE_STRIPE_PRICE_ENTERPRISE || '',
      name: 'Brokerage Practice',
      subtitle: 'Portfolio Custody & Underwriting Proof',
      price: '$995',
      billing: '/ mo',
      badge: 'AGENCY PARTNER',
      badgeStyle: 'bg-amber-500 text-slate-950',
      popular: true,
      incentiveCallout: '$100/mo credit per active fleet — drops to $0/mo at 10 fleets',
      color: 'border-amber-500/40 bg-gradient-to-b from-amber-500/10 to-slate-900/80',
      buttonText: 'Launch Brokerage Custody',
      buttonStyle: 'bg-amber-500 text-slate-950 hover:bg-amber-400 font-bold',
      features: [
        '10 Client Fleet Workspaces Included',
        'Pre-Bind & Renewal VIN Custody Scrubs',
        'Co-Branded Agency Risk Portal & PDF Certs',
        'Open vs. Verified Remediation Snapshots',
        'Unlimited Producer & Account Exec Seats',
      ],
    },
    {
      id: 'custom_enterprise',
      stripePriceId: '',
      name: 'National Enterprise',
      subtitle: '500+ Units, MGAs & Carriers',
      price: 'Custom',
      billing: '',
      badge: 'CUSTOM SLA',
      badgeStyle: 'bg-purple-500 text-white',
      popular: true,
      color: 'border-purple-500/50 bg-gradient-to-b from-purple-950/30 to-slate-900/80',
      buttonText: 'Request Enterprise Scope',
      buttonStyle: 'bg-purple-600 text-white hover:bg-purple-500 font-bold',
      features: [
        '500+ Power Units / Unlimited Book Capacity',
        'Custom Telematics & Maintenance Pipelines',
        'Dedicated Loss Control & Custody Reporting',
        'Custom Domain & Insurtech / Carrier Views',
        'SOC2 & Custom MSA / SLA Terms',
      ],
    },
  ];

  return (
    <div className="min-h-screen bg-[#0B0F17] text-slate-100 font-sans selection:bg-[#06B6D4] selection:text-black overflow-x-hidden relative">
      <div className="fixed inset-0 pointer-events-none z-0">
        <div className="absolute top-0 left-1/2 -translate-x-1/2 w-[1000px] h-[350px] bg-gradient-to-b from-[#06B6D4]/10 via-[#EF4444]/5 to-transparent blur-3xl opacity-60" />
      </div>

      {/* GLOBAL NAV BAR */}
      <nav className="border-b border-slate-800/80 bg-[#0B0F17]/90 backdrop-blur-md sticky top-0 z-40 px-4 sm:px-8 py-2.5">
        <div className="max-w-7xl mx-auto flex items-center justify-between gap-4">
          <div className="flex items-center gap-4 shrink-0">
            <a href="/home" className="flex items-center gap-3 hover:opacity-95 transition">
              <img
                src="/recall-logo.png"
                alt="RecallLogic Single Chain of Custody"
                className="h-8 w-auto object-contain"
                onError={(e) => {
                  (e.target as HTMLElement).style.display = 'none';
                }}
              />
              <div className="flex flex-col">
                <span className="font-extrabold text-white text-base tracking-tight font-mono leading-none">
                  RecallLogic
                </span>
                <span className="text-[10px] text-cyan-400 font-mono tracking-widest uppercase mt-0.5">
                  Single Chain of Custody
                </span>
              </div>
            </a>

            <div className="hidden md:flex items-center gap-4 pl-3 border-l border-slate-800 text-xs font-mono">
              <a
                href="/fleet"
                className="text-slate-300 hover:text-emerald-400 font-semibold transition-colors"
              >
                /fleet
              </a>
              <a
                href="/broker"
                className="text-slate-300 hover:text-cyan-400 font-semibold transition-colors"
              >
                /broker
              </a>
              <a
                href="#pricing"
                className="text-slate-300 hover:text-white font-semibold transition-colors"
              >
                Pricing
              </a>
            </div>
          </div>

          {/* DYNAMIC FINANCIAL LIABILITY TICKER */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setShowMacroTooltip(!showMacroTooltip)}
              className="flex-1 max-w-md mx-2 px-3.5 py-1 rounded-xl bg-[#EF4444]/10 border border-[#EF4444]/40 flex items-center justify-center gap-2.5 shadow-[0_0_12px_rgba(239,68,68,0.12)] cursor-pointer hover:border-red-500/80 transition"
            >
              <span className="relative flex h-2 w-2 shrink-0">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#EF4444] opacity-75"></span>
                <span className="relative inline-flex rounded-full h-2 w-2 bg-[#EF4444]"></span>
              </span>

              <div className="text-center font-mono flex items-center gap-1.5 flex-wrap justify-center">
                {tickerState === 0 ? (
                  <>
                    <span className="text-[#EF4444] font-black text-sm sm:text-base tracking-wider">
                      {realRecallCount.toLocaleString()}
                    </span>
                    <span className="text-[#EF4444] font-bold text-[10px] sm:text-[11px] uppercase tracking-wide">
                      Active Federal NHTSA Recalls
                    </span>
                  </>
                ) : (
                  <>
                    <span className="text-red-400 font-black text-sm sm:text-base tracking-wider">
                      $250,000 / UNIT
                    </span>
                    <span className="text-red-300 font-bold text-[10px] sm:text-[11px] uppercase tracking-wide">
                      Unaddressed Recall Liability Risk
                    </span>
                  </>
                )}
              </div>
            </button>

            {showMacroTooltip && (
              <div className="absolute top-10 left-1/2 -translate-x-1/2 z-50 p-4 bg-slate-900 border border-red-500/60 rounded-xl shadow-2xl shadow-red-950/90 text-xs w-80 font-mono backdrop-blur-lg">
                <div className="flex justify-between items-center border-b border-slate-800 pb-2 mb-2">
                  <span className="font-bold text-red-400 text-xs">
                    LIVE NHTSA CUSTODY ENGINE
                  </span>
                  <button
                    onClick={() => setShowMacroTooltip(false)}
                    className="text-slate-400 hover:text-white cursor-pointer"
                  >
                    ✕
                  </button>
                </div>
                <p className="text-[11px] text-slate-300 leading-relaxed mb-2">
                  Links federal NHTSA safety recall matches to vehicle exposure timelines, maintenance closeouts, and commercial auto liability proof.
                </p>
                <div className="bg-slate-950 p-2.5 rounded border border-slate-800 text-[10px] space-y-1">
                  <div className="flex justify-between text-slate-400">
                    <span>Federal Defect Campaigns:</span>
                    <span className="text-white font-bold">{realRecallCount.toLocaleString()}</span>
                  </div>
                  <div className="flex justify-between text-red-400 font-bold">
                    <span>Macro Exposure Tracked:</span>
                    <span>${(estimatedMacroExposureUsd / 1000000000).toFixed(1)}B+ USD</span>
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="shrink-0 flex items-center gap-3">
            <a
              href="/broker?demo=true"
              className="hidden lg:inline-flex items-center gap-1.5 text-xs font-mono font-bold text-cyan-400 hover:text-cyan-300 transition-colors"
            >
              Broker Sandbox &rarr;
            </a>
            <button
              type="button"
              onClick={() => {
                setAuthMode('signin');
                setAuthError('');
                setIsAuthModalOpen(true);
              }}
              className="px-4 py-1.5 bg-[#06B6D4] hover:bg-cyan-400 text-slate-950 font-bold text-xs rounded-lg shadow-md shadow-cyan-500/10 transition-all cursor-pointer font-mono whitespace-nowrap"
            >
              Sign In
            </button>
          </div>
        </div>
      </nav>

      {/* HERO SECTION: SINGLE CHAIN OF CUSTODY & LIVE 25-VIN AUDIT ENGINE */}
      <section className="relative pt-8 pb-10 px-4 max-w-6xl mx-auto space-y-8">
        <div className="text-center space-y-4 max-w-4xl mx-auto">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-cyan-950/80 border border-cyan-800/80 text-xs font-mono text-cyan-300 font-bold uppercase tracking-wider">
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
            SINGLE CHAIN OF CUSTODY • TELEMATICS + MAINTENANCE + INSURTECH
          </div>

          <h1 className="text-3xl sm:text-5xl font-extrabold text-white font-mono tracking-tight leading-tight">
            A Single Chain of Custody for Fleet Safety Recalls.
          </h1>

          <p className="text-sm sm:text-base text-slate-300 max-w-3xl mx-auto leading-relaxed">
            RecallLogic connects NHTSA recall detection, live vehicle telematics exposure, shop repair execution, and compliance verification into one unbroken timeline—so liability is clear at every handoff from road to shop to underwriting.
          </p>

          {/* TWO-PATH CUE: /BROKER VS /FLEET */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-left font-mono pt-1">
            <button
              type="button"
              onClick={() => jumpToPersonaAndAudit('broker')}
              className="p-3.5 rounded-xl bg-slate-900/70 hover:bg-slate-900 border border-slate-800 hover:border-cyan-500/60 transition text-left cursor-pointer space-y-1"
            >
              <div className="flex items-center justify-between text-[11px] font-bold text-cyan-400 uppercase">
                <span>/broker — Brokers, MGAs &amp; Underwriters</span>
                <span>Inspect Custody →</span>
              </div>
              <p className="text-xs text-slate-300 leading-snug">
                Verify open vs. remediated recall custody across pre-bind and renewal VIN schedules, spot unaddressed exposure, and share clear risk documentation.
              </p>
            </button>

            <button
              type="button"
              onClick={() => jumpToPersonaAndAudit('fleet')}
              className="p-3.5 rounded-xl bg-slate-900/70 hover:bg-slate-900 border border-slate-800 hover:border-emerald-500/60 transition text-left cursor-pointer space-y-1"
            >
              <div className="flex items-center justify-between text-[11px] font-bold text-emerald-400 uppercase">
                <span>/fleet — Commercial Fleet &amp; Safety Teams</span>
                <span>Trace Handoffs →</span>
              </div>
              <p className="text-xs text-slate-300 leading-snug">
                Link VINs and mileage/telemetry context from Samsara, route shop work orders in workflows like Fleetio, and maintain a complete repair audit trail.
              </p>
            </button>
          </div>

          {/* DIRECT PAGE & SANDBOX ENTRY CTAS */}
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2 font-mono text-xs">
            <a
              href="/fleet"
              className="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold transition shadow-lg shadow-emerald-950"
            >
              Explore /fleet Custody →
            </a>
            <a
              href="/broker"
              className="px-5 py-2.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold transition shadow-lg shadow-cyan-950"
            >
              Explore /broker Custody →
            </a>
            <a
              href="/taskboard/demo?role=fleet"
              className="px-5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-cyan-300 border border-cyan-500/40 font-bold transition"
            >
              Open Live Sandbox →
            </a>
          </div>
        </div>

        {/* 4-STAGE SINGLE CHAIN OF CUSTODY STRIP */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 font-mono">
          {CUSTODY_STAGES.map((item) => (
            <div
              key={item.step}
              className="p-4 rounded-xl bg-slate-900/70 border border-slate-800/90 flex flex-col justify-between space-y-2"
            >
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[10px] font-bold uppercase">
                  <span className="text-cyan-400">{item.stage}</span>
                  <span className="text-slate-500">STEP {item.step}</span>
                </div>
                <h2 className="text-sm font-bold text-white">{item.title}</h2>
                <p className="text-xs text-slate-400 leading-relaxed">{item.detail}</p>
              </div>
              <div className="pt-2 border-t border-slate-800/70 text-[10px] text-emerald-400">
                {item.system}
              </div>
            </div>
          ))}
        </div>

        {/* LIVE 25-VIN SCRUB & 2-PAGE PDF GENERATOR CARD */}
        <div
          id="live-vin-audit"
          className="rounded-2xl bg-[#0B101D] border border-cyan-500/40 p-6 shadow-2xl space-y-4 text-left backdrop-blur-xl scroll-mt-20"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse" />
              <span className="text-xs font-bold text-white font-mono uppercase tracking-wider">
                LIVE 25-VIN NHTSA CUSTODY SNAPSHOT &amp; CERTIFICATE GENERATOR
              </span>
            </div>
            <span className="px-3 py-1 rounded-full bg-emerald-950/80 border border-emerald-500/50 text-[11px] font-mono text-emerald-300 font-bold">
              NO LOGIN REQUIRED • INSTANT 2-PAGE PDF
            </span>
          </div>

          {/* OPTIONAL CO-BRANDING INPUTS */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 font-mono text-xs">
            <div>
              <label className="block text-[10px] text-slate-400 uppercase mb-1">
                Brokerage / Agency Co-Brand Header (Optional)
              </label>
              <input
                type="text"
                value={auditBrokerName}
                onChange={(e) => setAuditBrokerName(e.target.value)}
                placeholder="e.g., Brown & Brown Insurance (or leave blank)"
                className="w-full bg-[#070B14] border border-slate-800 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-[#06B6D4]"
              />
            </div>
            <div>
              <label className="block text-[10px] text-slate-400 uppercase mb-1">
                Insured Fleet / Account Name (Optional)
              </label>
              <input
                type="text"
                value={auditAccountName}
                onChange={(e) => setAuditAccountName(e.target.value)}
                placeholder="e.g., Vanguard Freight Lines"
                className="w-full bg-[#070B14] border border-slate-800 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-[#06B6D4]"
              />
            </div>
          </div>

          <div className="flex border-b border-slate-800/80 font-mono text-xs gap-4 pt-1 justify-between items-center">
            <div className="flex gap-4">
              <button
                type="button"
                onClick={() => setIngestMode('paste')}
                className={`pb-2 font-bold transition-all border-b-2 cursor-pointer ${
                  ingestMode === 'paste'
                    ? 'border-[#06B6D4] text-[#06B6D4]'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                Paste Up to 25 VINs ({parsedVins.length}/25 Valid)
              </button>
              <button
                type="button"
                onClick={() => setIngestMode('upload')}
                className={`pb-2 font-bold transition-all border-b-2 cursor-pointer ${
                  ingestMode === 'upload'
                    ? 'border-[#06B6D4] text-[#06B6D4]'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                Upload .CSV / .TXT VIN Roster
              </button>
            </div>

            {ingestMode === 'paste' && (
              <button
                type="button"
                onClick={() =>
                  setPastedText('1FUJGLDR5MLKE1234\n1FT8W1Y85PKA54321\n4V4NC9EH5LN248192')
                }
                className="pb-2 text-[11px] font-mono text-cyan-400 hover:text-cyan-300 underline cursor-pointer"
              >
                ↻ Reset 3-Truck Sample
              </button>
            )}
          </div>

          {ingestMode === 'paste' ? (
            <form onSubmit={handlePasteSubmit} className="space-y-3">
              <textarea
                rows={3}
                placeholder="Paste up to 25 17-character commercial VINs (one per line or comma-separated)..."
                value={pastedText}
                onChange={(e) => setPastedText(e.target.value.toUpperCase())}
                disabled={isAuditing}
                className="w-full bg-[#070B14] border border-slate-800 rounded-xl p-3 font-mono text-xs uppercase text-white placeholder-slate-600 focus:outline-none focus:border-[#06B6D4] transition"
              />
              <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2">
                <span className="text-[11px] text-slate-400 font-mono">
                  Checks live federal <strong className="text-cyan-300">NHTSA vPIC &amp; ODI</strong> recall data, flags open liability exposure, and exports a 2-page custody certificate PDF.
                </span>
                <button
                  type="submit"
                  disabled={isAuditing || parsedVins.length === 0}
                  className="px-6 py-2.5 bg-emerald-500 hover:bg-emerald-400 disabled:bg-slate-800 disabled:text-slate-600 text-slate-950 font-bold text-xs font-mono rounded-xl transition cursor-pointer whitespace-nowrap self-end sm:self-auto shadow-lg shadow-emerald-950"
                >
                  {isAuditing
                    ? 'QUERYING NHTSA & BUILDING PDF...'
                    : `RUN LIVE NHTSA SCRUB & EXPORT PDF (${parsedVins.length} VINS) →`}
                </button>
              </div>
            </form>
          ) : (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              className={`border-2 border-dashed rounded-xl p-6 text-center transition-all cursor-pointer ${
                isDragging
                  ? 'border-[#06B6D4] bg-[#06B6D4]/10'
                  : 'border-slate-800 hover:border-slate-700 bg-slate-950/60'
              }`}
            >
              <input
                type="file"
                id="main-landing-file-upload"
                accept=".csv,.txt"
                className="hidden"
                onChange={(e) => e.target.files?.[0] && processVinFile(e.target.files[0])}
              />
              <label htmlFor="main-landing-file-upload" className="cursor-pointer space-y-2 block">
                <p className="text-xs font-semibold text-white">
                  Drop fleet VIN list here or{' '}
                  <span className="text-[#06B6D4] underline">browse files</span>
                </p>
                <p className="text-[11px] text-slate-500 font-mono">
                  Supported formats: .csv or .txt (automatically scrubs first 25 VINs &amp; exports PDF)
                </p>
              </label>
            </div>
          )}

          {scanError && <p className="text-red-400 text-xs font-mono">{scanError}</p>}

          {/* LIVE AUDIT SUMMARY BAR */}
          {auditedTasks && auditSummary && (
            <div
              className={`p-5 rounded-xl border text-xs font-mono space-y-4 shadow-2xl transition-all ${
                auditSummary.totalExposure > 0
                  ? 'bg-red-950/30 border-red-600/80 text-red-200'
                  : 'bg-emerald-950/30 border-emerald-600/80 text-emerald-200'
              }`}
            >
              <div className="flex flex-wrap justify-between items-center gap-2 border-b border-slate-800/80 pb-3">
                <span className="text-white text-sm font-bold">
                  {auditSummary.totalUnits} Power Unit(s) Audited •{' '}
                  {auditSummary.totalExposure > 0
                    ? `$${auditSummary.totalExposure.toLocaleString()} Open Liability Exposure`
                    : '$0 Open Recall Exposure Identified'}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    exportLossControlPdf(
                      auditAccountName.trim() || 'Prospective Commercial Fleet',
                      auditedTasks,
                      auditBrokerName.trim() || undefined
                    )
                  }
                  className="px-3.5 py-1.5 bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs rounded-lg cursor-pointer"
                >
                  Re-Open / Print 2-Page Certificate PDF ↗
                </button>
              </div>

              <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-3 bg-slate-950/80 p-3.5 rounded-xl border border-slate-800">
                <div>
                  <p className="text-xs font-bold text-white">
                    {auditSummary.totalExposure > 0
                      ? 'Establish Continuous Chain of Custody Across Your Fleet & Maintenance Stack'
                      : 'Keep an Unbroken Chain of Custody From Recall Detection to Verified Repair'}
                  </p>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Move from one-time VIN checks to ongoing telemetry exposure, work-order tracking, and audit records.
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedTier('professional');
                      setAuthMode('claim');
                      setIsAuthModalOpen(true);
                    }}
                    className="px-4 py-2 bg-[#06B6D4] hover:bg-cyan-400 text-slate-950 font-bold text-xs rounded-lg transition cursor-pointer"
                  >
                    Activate Continuous Custody →
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* SECTION 2: TELEMATICS + MAINTENANCE + INSURTECH FLYWHEEL */}
      <section className="py-14 bg-slate-950/80 border-y border-slate-800/80">
        <div className="max-w-6xl mx-auto px-4 sm:px-6">
          <div className="text-center max-w-3xl mx-auto mb-10 space-y-2">
            <span className="text-xs font-mono font-bold tracking-widest text-cyan-400 uppercase">
              HOW THE CUSTODY CHAIN CONNECTS
            </span>
            <h2 className="text-2xl sm:text-3xl font-bold text-white font-mono">
              Bridging Telematics, Maintenance, and Insurtech
            </h2>
            <p className="text-slate-400 text-xs sm:text-sm leading-relaxed">
              Telematics shows <strong className="text-white">active fleet movement and mileage</strong>, and shop tools track <strong className="text-white">work orders</strong>—RecallLogic connects recall detection, active exposure, repair execution, and compliance verification into one unbroken record.
            </p>
          </div>

          <div className="grid md:grid-cols-3 gap-5 items-stretch font-mono">
            {/* PILLAR 1: TELEMATICS */}
            <div className="p-6 rounded-2xl bg-slate-900/50 border border-slate-800 space-y-3">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
                <span className="text-[11px] font-bold text-slate-400 uppercase">
                  1. TELEMATICS &amp; EXPOSURE
                </span>
                <span className="text-[10px] bg-slate-800 text-slate-300 px-2 py-0.5 rounded">
                  Samsara / Fleet Telemetry
                </span>
              </div>
              <h3 className="text-base font-bold text-white">Active Fleet &amp; Mileage Signal</h3>
              <p className="text-xs text-slate-400 leading-relaxed">
                Provides active VINs, odometer/mileage context, and vehicle status so you see which recalled units are rolling and accumulating exposure while open.
              </p>
            </div>

            {/* PILLAR 2: MAINTENANCE */}
            <div className="p-6 rounded-2xl bg-slate-900/50 border border-slate-800 space-y-3">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
                <span className="text-[11px] font-bold text-slate-400 uppercase">
                  2. MAINTENANCE EXECUTION
                </span>
                <span className="text-[10px] bg-slate-800 text-slate-300 px-2 py-0.5 rounded">
                  Fleetio / Shop Workflows
                </span>
              </div>
              <h3 className="text-base font-bold text-white">Work Orders &amp; Repair Closeout</h3>
              <p className="text-xs text-slate-400 leading-relaxed">
                Carries open recall and VIN context into maintenance issues and work orders so repairs are scheduled, completed, and timestamped cleanly.
              </p>
            </div>

            {/* PILLAR 3: RECALLLOGIC CUSTODY & INSURTECH */}
            <div className="p-6 rounded-2xl bg-gradient-to-b from-cyan-950/50 to-slate-900/90 border border-cyan-500/60 space-y-3 shadow-xl shadow-cyan-950/40">
              <div className="flex items-center justify-between border-b border-cyan-800/60 pb-2.5">
                <span className="text-[11px] font-bold text-cyan-400 uppercase">
                  3. CUSTODY &amp; INSURTECH PROOF
                </span>
                <span className="text-[10px] bg-cyan-500 text-slate-950 px-2 py-0.5 rounded font-extrabold">
                  RECALLLOGIC
                </span>
              </div>
              <h3 className="text-base font-bold text-white">Unbroken Audit &amp; Risk Record</h3>
              <p className="text-xs text-slate-200 leading-relaxed">
                Ties detection, active exposure, repair completion, and compliance certificates into one auditable chain for safety leaders, brokers, and underwriters.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* SECTION 3: INTERACTIVE PERSONA TOGGLE TABS (/BROKER VS /FLEET) */}
      <section className="py-14 bg-[#0B0F17]">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-8">
          <div className="text-center space-y-3">
            <span className="text-xs font-mono font-bold text-cyan-400 uppercase tracking-widest">
              LIABILITY VISIBILITY BY ROLE
            </span>
            <h2 className="text-2xl sm:text-3xl font-bold text-white font-mono">
              Built for Brokers, Underwriters &amp; Fleet Safety Teams
            </h2>

            <div className="inline-flex p-1 rounded-xl bg-slate-900 border border-slate-800 font-mono text-xs mt-2">
              <button
                type="button"
                onClick={() => setActivePersona('broker')}
                className={`px-5 py-2 rounded-lg font-bold transition-all cursor-pointer ${
                  activePersona === 'broker'
                    ? 'bg-[#06B6D4] text-slate-950 shadow-md'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                🛡️ /broker — Brokers &amp; Underwriters
              </button>
              <button
                type="button"
                onClick={() => setActivePersona('fleet')}
                className={`px-5 py-2 rounded-lg font-bold transition-all cursor-pointer ${
                  activePersona === 'fleet'
                    ? 'bg-[#06B6D4] text-slate-950 shadow-md'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                🚛 /fleet — Fleet &amp; Safety Operations
              </button>
            </div>
          </div>

          {activePersona === 'broker' ? (
            <div className="p-8 rounded-2xl bg-slate-900/60 border border-slate-800 space-y-6">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="max-w-2xl space-y-2">
                  <h3 className="text-xl font-bold text-white font-mono">
                    Clear Recall Custody Before Bind, at Renewal, and Across Claims
                  </h3>
                  <p className="text-xs text-slate-400 leading-relaxed font-mono">
                    See which VINs carry open safety recalls, how long they have gone unaddressed, and whether remediation is documented—giving brokers and underwriters concrete risk context instead of guesswork.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2 shrink-0">
                  <a
                    href="/broker"
                    className="px-4 py-2.5 bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs font-mono rounded-xl text-center"
                  >
                    Go to /broker →
                  </a>
                  <a
                    href="/broker?demo=true"
                    className="px-4 py-2.5 bg-slate-950 hover:bg-slate-800 text-cyan-300 border border-cyan-500/40 font-bold text-xs font-mono rounded-xl text-center"
                  >
                    Demo Portfolio
                  </a>
                </div>
              </div>

              <div className="grid md:grid-cols-3 gap-4 font-mono text-xs">
                <div className="p-4 rounded-xl bg-slate-950 border border-slate-800/80 space-y-2">
                  <div className="text-xs font-bold text-amber-400 uppercase">
                    01 • Pre-Bind &amp; Renewal Scrubs
                  </div>
                  <h4 className="font-bold text-white">Spot Open Recall Exposure Early</h4>
                  <p className="text-slate-400 text-[11px] leading-relaxed">
                    Scrub VIN schedules to surface open recalls and severity tiers before quoting, binding, or renewing commercial auto policies.
                  </p>
                </div>
                <div className="p-4 rounded-xl bg-slate-950 border border-slate-800/80 space-y-2">
                  <div className="text-xs font-bold text-emerald-400 uppercase">
                    02 • Verified Remediation Trail
                  </div>
                  <h4 className="font-bold text-white">Co-Branded Custody Certificates</h4>
                  <p className="text-slate-400 text-[11px] leading-relaxed">
                    Generate 2-page PDF certificates carrying your agency branding and documented recall status for underwriting and loss-control files.
                  </p>
                </div>
                <div className="p-4 rounded-xl bg-slate-950 border border-slate-800/80 space-y-2">
                  <div className="text-xs font-bold text-cyan-400 uppercase">
                    03 • Scalable Agency Economics
                  </div>
                  <h4 className="font-bold text-white">Credits That Scale With Active Fleets</h4>
                  <p className="text-slate-400 text-[11px] leading-relaxed">
                    Brokerage Practice starts at $995/mo with a $100/mo credit per active client fleet—reaching $0/mo net at 10 active fleets.
                  </p>
                </div>
              </div>
            </div>
          ) : (
            <div className="p-8 rounded-2xl bg-slate-900/60 border border-slate-800 space-y-6">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="max-w-2xl space-y-2">
                  <h3 className="text-xl font-bold text-white font-mono">
                    Track Every VIN From Recall Match to Verified Shop Closeout
                  </h3>
                  <p className="text-xs text-slate-400 leading-relaxed font-mono">
                    Eliminate blind spots between fleet telematics, recall alerts, and shop repairs. Know when a recall was detected, whether the vehicle is operating, and when remediation was completed.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2 shrink-0">
                  <a
                    href="/fleet"
                    className="px-4 py-2.5 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs font-mono rounded-xl text-center"
                  >
                    Go to /fleet →
                  </a>
                  <a
                    href="/taskboard/demo?role=fleet"
                    className="px-4 py-2.5 bg-slate-950 hover:bg-slate-800 text-emerald-300 border border-emerald-500/40 font-bold text-xs font-mono rounded-xl text-center"
                  >
                    Demo Fleet Board
                  </a>
                </div>
              </div>

              <div className="grid md:grid-cols-3 gap-4 font-mono text-xs">
                <div className="p-4 rounded-xl bg-slate-950 border border-slate-800/80 space-y-2">
                  <div className="text-xs font-bold text-cyan-400 uppercase">
                    01 • Fast Roster &amp; Telemetry Sync
                  </div>
                  <h4 className="font-bold text-white">VINs, Mileage &amp; Status Together</h4>
                  <p className="text-slate-400 text-[11px] leading-relaxed">
                    Bring in fleet VINs via CSV, API/webhooks, or telematics/maintenance workflows like Samsara and Fleetio without hardware delays.
                  </p>
                </div>
                <div className="p-4 rounded-xl bg-slate-950 border border-slate-800/80 space-y-2">
                  <div className="text-xs font-bold text-amber-400 uppercase">
                    02 • Severity &amp; Exposure Triage
                  </div>
                  <h4 className="font-bold text-white">Prioritize High-Liability Units First</h4>
                  <p className="text-slate-400 text-[11px] leading-relaxed">
                    Surface critical recalls, open duration, and active mileage exposure so your team can route high-priority repairs first.
                  </p>
                </div>
                <div className="p-4 rounded-xl bg-slate-950 border border-slate-800/80 space-y-2">
                  <div className="text-xs font-bold text-emerald-400 uppercase">
                    03 • Auditable Closeout History
                  </div>
                  <h4 className="font-bold text-white">Proof Ready for Audits &amp; Renewals</h4>
                  <p className="text-slate-400 text-[11px] leading-relaxed">
                    Keep clear timestamps from recall detection to verified completion so safety and compliance records are always audit-ready.
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* PRICING GRID */}
      <section id="pricing" className="relative z-10 py-12 bg-slate-950 border-t border-slate-800/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6">
          <div className="text-center max-w-2xl mx-auto mb-10 space-y-1">
            <h2 className="text-[10px] font-bold text-[#06B6D4] uppercase tracking-widest font-mono">
              Self-Serve Custody &amp; Monitoring Tiers
            </h2>
            <p className="text-xl sm:text-2xl font-extrabold text-white font-mono">
              Choose Your Chain of Custody Plan
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5 items-stretch">
            {pricingTiers.map((tier) => (
              <div
                key={tier.id}
                className={`relative rounded-xl border p-5 flex flex-col justify-between ${tier.color}`}
              >
                {tier.popular && (
                  <div
                    className={`absolute -top-2.5 left-1/2 -translate-x-1/2 px-2.5 py-0.5 rounded-full font-black text-[9px] tracking-wider uppercase shadow-md font-mono whitespace-nowrap ${
                      tier.badgeStyle || 'bg-[#06B6D4] text-slate-950'
                    }`}
                  >
                    {tier.badge}
                  </div>
                )}
                <div className="space-y-4">
                  <div>
                    <h3 className="text-base font-bold text-white font-mono">{tier.name}</h3>
                    <p className="text-[11px] text-slate-400 mt-0.5">{tier.subtitle}</p>
                  </div>
                  <div>
                    <div className="flex items-baseline gap-1">
                      <span className="text-3xl font-extrabold text-white font-mono">{tier.price}</span>
                      {tier.billing && (
                        <span className="text-[11px] text-slate-400 font-mono">{tier.billing}</span>
                      )}
                    </div>
                    {tier.incentiveCallout && (
                      <p className="mt-2 text-[10px] leading-snug text-emerald-400 bg-emerald-950/60 border border-emerald-500/30 rounded px-2.5 py-1.5 font-mono">
                        {tier.incentiveCallout}
                      </p>
                    )}
                  </div>
                  <ul className="space-y-2 text-[11px] text-slate-300">
                    {tier.features.map((feat, i) => (
                      <li key={i} className="flex items-start gap-1.5">
                        <span className="text-[#06B6D4] font-bold">✓</span>
                        <span>{feat}</span>
                      </li>
                    ))}
                  </ul>
                </div>
                <button
                  type="button"
                  onClick={() => handleTierCheckout(tier)}
                  className={`w-full mt-5 py-2.5 rounded-lg transition-all text-xs cursor-pointer font-mono ${tier.buttonStyle}`}
                >
                  {tier.buttonText}
                </button>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* STRATEGIC QUOTE BANNER */}
      <section className="py-12 bg-black/60 border-t border-slate-900 text-center px-4">
        <p className="font-mono text-cyan-400 text-sm sm:text-base max-w-3xl mx-auto leading-relaxed">
          &ldquo;One unbroken chain of custody for fleet safety recalls—linking recall detection, telematics exposure, maintenance closeout, and underwriting proof.&rdquo;
        </p>
      </section>

      {/* INLINE STRIPE CHECKOUT IDENTITY MODAL */}
      {pendingCheckoutTier && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md font-mono">
          <div className="bg-[#0D1322] border border-cyan-500/40 rounded-2xl p-6 max-w-md w-full shadow-2xl space-y-4">
            <div className="flex justify-between items-center border-b border-slate-800 pb-3">
              <h3 className="text-sm font-bold text-white uppercase">
                Activate {pendingCheckoutTier.name} ({pendingCheckoutTier.price}/mo)
              </h3>
              <button
                type="button"
                onClick={() => setPendingCheckoutTier(null)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                ✕
              </button>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Enter your work email and organization name to provision your custody workspace immediately upon Stripe Checkout.
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!email.includes('@')) return;
                executeStripeCheckout(pendingCheckoutTier, email, companyName || brokerageName);
              }}
              className="space-y-3 text-xs"
            >
              <div>
                <label className="block text-slate-400 uppercase mb-1">Work Email *</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@company.com"
                  className="w-full bg-[#070B14] border border-slate-700 rounded-lg p-2.5 text-white focus:border-cyan-400 outline-none"
                />
              </div>
              <div>
                <label className="block text-slate-400 uppercase mb-1">
                  Brokerage or Fleet Company Name *
                </label>
                <input
                  type="text"
                  required
                  value={companyName}
                  onChange={(e) => setCompanyName(e.target.value)}
                  placeholder="e.g., Brown & Brown / Vanguard Freight"
                  className="w-full bg-[#070B14] border border-slate-700 rounded-lg p-2.5 text-white focus:border-cyan-400 outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={isRedirectingStripe}
                className="w-full py-2.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold cursor-pointer"
              >
                {isRedirectingStripe
                  ? 'Connecting to Stripe...'
                  : `Continue to Secure Stripe Checkout (${pendingCheckoutTier.price}/mo) →`}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* BROKER PARTNER REQUEST ACCESS MODAL */}
      {isBrokerModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
          <div className="bg-[#0D1322] border border-cyan-500/30 rounded-2xl p-6 max-w-md w-full shadow-2xl space-y-4 font-mono relative">
            <div className="flex justify-between items-start border-b border-slate-800 pb-3">
              <div>
                <span className="bg-cyan-950 text-cyan-400 border border-cyan-800 text-[9px] px-2 py-0.5 rounded font-bold uppercase">
                  AGENCY DISTRIBUTION PARTNER
                </span>
                <h3 className="text-sm font-bold text-white uppercase tracking-wider mt-1">
                  Request Co-Branded Agency Portal
                </h3>
                <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">
                  Track open recall custody across commercial accounts, surface liability exposure early, and share clear remediation documentation.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsBrokerModalOpen(false)}
                className="text-slate-400 hover:text-white transition cursor-pointer text-sm p-1"
              >
                ✕
              </button>
            </div>

            {brokerLeadSuccess ? (
              <div className="py-6 text-center space-y-3">
                <div className="w-12 h-12 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 flex items-center justify-center mx-auto text-xl">
                  ✓
                </div>
                <h4 className="text-sm font-bold text-white">Agency Access Provisioned!</h4>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Your co-branded portal preview is ready for{' '}
                  <span className="text-cyan-300 font-bold">{brokerageName}</span>.
                </p>
                <a
                  href={`/broker?demo=true&company=${encodeURIComponent(
                    brokerageName
                  )}&email=${encodeURIComponent(brokerEmail)}`}
                  className="inline-block px-6 py-2.5 bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-bold rounded-lg transition mt-2"
                >
                  Open Co-Branded Agency Sandbox →
                </a>
              </div>
            ) : (
              <form onSubmit={handleBrokerLeadSubmit} className="space-y-4">
                <div>
                  <label className="block text-xs text-slate-400 mb-1 font-bold">Work Email</label>
                  <input
                    type="email"
                    required
                    value={brokerEmail}
                    onChange={(e) => setBrokerEmail(e.target.value)}
                    className="w-full bg-[#070B14] border border-slate-800 rounded-lg p-2.5 text-xs text-white focus:outline-none focus:border-[#06B6D4] font-mono"
                    placeholder="broker@agency.com"
                  />
                </div>

                <div>
                  <label className="block text-xs text-slate-400 mb-1 font-bold">
                    Brokerage / Agency Name
                  </label>
                  <input
                    type="text"
                    required
                    value={brokerageName}
                    onChange={(e) => setBrokerageName(e.target.value)}
                    className="w-full bg-[#070B14] border border-slate-800 rounded-lg p-2.5 text-xs text-white focus:outline-none focus:border-[#06B6D4] font-mono"
                    placeholder="e.g. Brown & Brown Insurance"
                  />
                </div>

                <div>
                  <label className="block text-xs text-slate-400 mb-1 font-bold">
                    Commercial Fleet Book Size
                  </label>
                  <select
                    value={portfolioSize}
                    onChange={(e) => setPortfolioSize(e.target.value)}
                    className="w-full bg-[#070B14] border border-slate-800 rounded-lg p-2.5 text-xs text-white focus:outline-none focus:border-[#06B6D4] font-mono"
                  >
                    <option value="1-10">1 – 10 Commercial Accounts</option>
                    <option value="10-50">10 – 50 Commercial Accounts</option>
                    <option value="50-200">50 – 200 Commercial Accounts</option>
                    <option value="200+">200+ Accounts (Enterprise Agency)</option>
                  </select>
                </div>

                {brokerLeadError && (
                  <div className="p-2.5 rounded bg-red-950/40 border border-red-800/80 text-red-300 text-xs font-mono">
                    {brokerLeadError}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={isSubmittingBrokerLead}
                  className="w-full py-2.5 bg-[#06B6D4] hover:bg-cyan-400 text-slate-950 font-bold text-xs rounded-lg transition cursor-pointer font-mono shadow-lg shadow-cyan-950"
                >
                  {isSubmittingBrokerLead
                    ? 'Provisioning Agency Suite...'
                    : 'Launch Co-Branded Agency Portal →'}
                </button>
              </form>
            )}
          </div>
        </div>
      )}

      {/* CLIENT SIGN IN / CERTIFICATE CLAIM MODAL */}
      {isAuthModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm font-mono">
          <div className="bg-[#0D1322] border border-cyan-500/30 rounded-2xl p-6 max-w-md w-full shadow-2xl space-y-4 relative">
            <div className="flex justify-between items-start border-b border-slate-800 pb-3">
              <div>
                <span
                  className={`text-[9px] px-2 py-0.5 rounded font-bold uppercase border ${
                    authMode === 'signin'
                      ? 'bg-cyan-950 text-cyan-300 border-cyan-800'
                      : 'bg-emerald-950 text-emerald-300 border-emerald-800'
                  }`}
                >
                  {authMode === 'signin' ? 'CLIENT ACCESS PORTAL' : 'CHAIN OF CUSTODY CERTIFICATE'}
                </span>
                <h3 className="text-sm font-bold text-white uppercase tracking-wider mt-1">
                  {authMode === 'signin'
                    ? 'Sign In to RecallLogic'
                    : 'Claim Continuous Custody Workspace'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsAuthModalOpen(false)}
                className="text-slate-400 hover:text-white text-sm p-1 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleAuthSubmit} className="space-y-4">
              <div>
                <label className="block text-xs text-slate-400 mb-1 font-bold">Work Email</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full bg-[#070B14] border border-slate-800 rounded-lg p-2.5 text-xs text-white focus:outline-none focus:border-[#06B6D4]"
                  placeholder={authMode === 'signin' ? 'name@company.com' : 'safety@fleet.com'}
                />
              </div>

              {authMode === 'signin' ? (
                <div>
                  <label className="block text-xs text-slate-400 mb-1 font-bold">Password</label>
                  <input
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full bg-[#070B14] border border-slate-800 rounded-lg p-2.5 text-xs text-white focus:outline-none focus:border-[#06B6D4]"
                    placeholder="••••••••"
                  />
                </div>
              ) : (
                <>
                  <div>
                    <label className="block text-xs text-slate-400 mb-1 font-bold">
                      Company / Fleet Name
                    </label>
                    <input
                      type="text"
                      required
                      value={companyName}
                      onChange={(e) => setCompanyName(e.target.value)}
                      className="w-full bg-[#070B14] border border-slate-800 rounded-lg p-2.5 text-xs text-white focus:outline-none focus:border-[#06B6D4]"
                      placeholder="e.g. Vanguard Freight Lines"
                    />
                  </div>

                  <div>
                    <label className="block text-xs text-slate-400 mb-1 font-bold">
                      Primary Roster &amp; Custody Source
                    </label>
                    <select
                      value={selectedFeed}
                      onChange={(e) => setSelectedFeed(e.target.value)}
                      className="w-full bg-[#070B14] border border-slate-800 rounded-lg p-2.5 text-xs text-white focus:outline-none focus:border-[#06B6D4] font-mono"
                    >
                      <option value="api_webhook">REST API / Webhook Ingestion</option>
                      <option value="csv_bulk">Bulk CSV / Spreadsheet Roster Upload</option>
                      <option value="fleetio">Fleetio Maintenance Workflow</option>
                      <option value="telematics">Samsara / Telematics Roster</option>
                    </select>
                  </div>
                </>
              )}

              {authError && (
                <div className="p-2.5 rounded bg-red-950/40 border border-red-800/80 text-red-300 text-xs font-mono">
                  {authError}
                </div>
              )}

              <button
                type="submit"
                disabled={isSubmittingAuth}
                className="w-full py-2.5 bg-[#06B6D4] hover:bg-cyan-400 text-slate-950 font-bold text-xs rounded-lg transition font-mono shadow-lg shadow-cyan-950 cursor-pointer"
              >
                {isSubmittingAuth
                  ? 'Processing...'
                  : authMode === 'signin'
                  ? 'Sign In to Workspace →'
                  : 'Download PDF & Enter Workspace →'}
              </button>

              <div className="text-center pt-1 border-t border-slate-800/80">
                {authMode === 'signin' ? (
                  <p className="text-[11px] text-slate-400">
                    Need a fleet risk audit certificate?{' '}
                    <button
                      type="button"
                      onClick={() => {
                        setAuthMode('claim');
                        setAuthError('');
                      }}
                      className="text-cyan-400 font-bold hover:underline cursor-pointer ml-1"
                    >
                      Claim Certificate
                    </button>
                  </p>
                ) : (
                  <p className="text-[11px] text-slate-400">
                    Already an active client?{' '}
                    <button
                      type="button"
                      onClick={() => {
                        setAuthMode('signin');
                        setAuthError('');
                      }}
                      className="text-cyan-400 font-bold hover:underline cursor-pointer ml-1"
                    >
                      Sign In Here
                    </button>
                  </p>
                )}
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default LandingPage;