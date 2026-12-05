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

      const returnPath = tier.id === 'enterprise' ? '/broker' : '/taskboard/demo';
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
          success_url: `${window.location.origin}${returnPath}?checkout=success&tier=${tier.id}`,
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
      subtitle: 'Compliance Essentials',
      price: '$495',
      billing: '/ mo',
      badge: 'COMPLIANCE SHIELD',
      color: 'border-slate-800 bg-slate-900/50',
      buttonText: 'Select Growth Fleet',
      buttonStyle: 'bg-slate-800 text-slate-200 hover:bg-slate-700 font-bold',
      features: [
        'Up to 100 Monitored Power Units',
        'Continuous Active NHTSA & OEM Defect Feed',
        'CSV & Bulk VIN Roster Ingestion',
        'Punitive Exposure Threshold Alerts ($250k Shield)',
        'Standard Underwriter Evidence Locker',
      ],
    },
    {
      id: 'professional',
      backendTierId: 'professional',
      stripePriceId: import.meta.env.VITE_STRIPE_PRICE_PRO || '',
      name: 'Enterprise Fleet',
      subtitle: 'Multi-Hub Risk Defense',
      price: '$1,450',
      billing: '/ mo',
      badge: 'MOST POPULAR',
      badgeStyle: 'bg-[#06B6D4] text-slate-950',
      popular: true,
      color:
        'border-[#06B6D4] bg-gradient-to-b from-[#06B6D4]/10 to-slate-900/80 shadow-[0_0_30px_rgba(6,182,212,0.15)]',
      buttonText: 'Select Enterprise Fleet',
      buttonStyle: 'bg-[#06B6D4] text-slate-950 hover:bg-cyan-400 font-bold',
      features: [
        'Up to 250 Monitored Power Units',
        'Automated API & Webhook Roster Sync',
        'Multi-Terminal & Division Rollups',
        'Signed PDF Underwriter Compliance Certs',
        '5%–15% Rate Credit Evidence Locker',
        'Eliminates $250k Punitive Lawsuit Exposure',
      ],
    },
    {
      id: 'enterprise',
      backendTierId: 'enterprise',
      stripePriceId: import.meta.env.VITE_STRIPE_PRICE_ENTERPRISE || '',
      name: 'Brokerage Practice',
      subtitle: 'White-Label Command',
      price: '$995',
      billing: '/ mo',
      badge: 'AGENCY PARTNER',
      badgeStyle: 'bg-amber-500 text-slate-950',
      popular: true,
      incentiveCallout: '$100/mo credit per active fleet — drops to $0/mo at 10 fleets',
      color: 'border-amber-500/40 bg-gradient-to-b from-amber-500/10 to-slate-900/80',
      buttonText: 'Select Brokerage Practice',
      buttonStyle: 'bg-amber-500 text-slate-950 hover:bg-amber-400 font-bold',
      features: [
        '10 Client Fleet Workspaces Included',
        'Unlimited Pre-Bind & Renewal 25-VIN Scrubs',
        'Co-Branded Agency Risk Portal & PDF Certs',
        'Carrier-Ready Submission Packets',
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
        'Custom Telematics & ERP Webhook Pipelines',
        'Dedicated Loss Control Engineer',
        'Custom Domain & Carrier Portal',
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
          <div className="flex items-center gap-3 shrink-0">
            <a href="/" className="flex items-center gap-3 hover:opacity-95 transition">
              <img
                src="/recall-logo.png"
                alt="RecallLogic Continuous Risk Defense"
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
                  Continuous Risk Defense Platform
                </span>
              </div>
            </a>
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
                      Uninsurable Punitive Exposure
                    </span>
                  </>
                )}
              </div>
            </button>

            {showMacroTooltip && (
              <div className="absolute top-10 left-1/2 -translate-x-1/2 z-50 p-4 bg-slate-900 border border-red-500/60 rounded-xl shadow-2xl shadow-red-950/90 text-xs w-80 font-mono backdrop-blur-lg">
                <div className="flex justify-between items-center border-b border-slate-800 pb-2 mb-2">
                  <span className="font-bold text-red-400 text-xs">🔴 LIVE NHTSA LIABILITY ENGINE</span>
                  <button
                    onClick={() => setShowMacroTooltip(false)}
                    className="text-slate-400 hover:text-white cursor-pointer"
                  >
                    ✕
                  </button>
                </div>
                <p className="text-[11px] text-slate-300 leading-relaxed mb-2">
                  Maps federal NHTSA vPIC &amp; ODI safety recalls directly to commercial auto punitive tort exposure ($250k/unit for Class-1 brake, steering, and fuel defects).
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
              Live Broker Sandbox &rarr;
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

      {/* HERO SECTION: OUTCOME-FIRST VALUE, TWO-PATH CUE & LIVE 25-VIN PDF ENGINE */}
      <section className="relative pt-8 pb-10 px-4 max-w-6xl mx-auto space-y-8">
        <div className="text-center space-y-4 max-w-4xl mx-auto">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-cyan-950/80 border border-cyan-800/80 text-xs font-mono text-cyan-300 font-bold uppercase tracking-wider">
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
            CONTINUOUS RISK DEFENSE PLATFORM
          </div>

          <h1 className="text-3xl sm:text-5xl font-extrabold text-white font-mono tracking-tight leading-tight">
            Reduce Mechanical Liability. Strengthen Underwriting Defense. Keep Fleets Safe.
          </h1>

          <p className="text-sm sm:text-base text-slate-300 max-w-3xl mx-auto leading-relaxed">
            RecallLogic continuously monitors commercial vehicle VINs for open safety recalls, routes closed-loop repairs across your fleet and telematics tools, and produces audit-ready compliance proof for renewals.
          </p>

          {/* TWO-PATH CUE: BROKERS/UNDERWRITERS VS. COMMERCIAL FLEET OPERATORS */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-left font-mono pt-1">
            <button
              type="button"
              onClick={() => jumpToPersonaAndAudit('broker')}
              className="p-3.5 rounded-xl bg-slate-900/70 hover:bg-slate-900 border border-slate-800 hover:border-cyan-500/60 transition text-left cursor-pointer space-y-1"
            >
              <div className="flex items-center justify-between text-[11px] font-bold text-cyan-400 uppercase">
                <span>Commercial Auto Brokers &amp; Underwriters</span>
                <span>Scrub VINs →</span>
              </div>
              <p className="text-xs text-slate-300 leading-snug">
                Scrub pre-bind and renewal VIN schedules, monitor active books mid-term, and share remediation proof for underwriting and renewal rate credits.
              </p>
            </button>

            <button
              type="button"
              onClick={() => jumpToPersonaAndAudit('fleet')}
              className="p-3.5 rounded-xl bg-slate-900/70 hover:bg-slate-900 border border-slate-800 hover:border-cyan-500/60 transition text-left cursor-pointer space-y-1"
            >
              <div className="flex items-center justify-between text-[11px] font-bold text-emerald-400 uppercase">
                <span>Commercial Fleet Operators</span>
                <span>Sync &amp; Audit →</span>
              </div>
              <p className="text-xs text-slate-300 leading-snug">
                Sync power-unit VINs from Samsara, Fleetio, CSVs, or APIs, triage high-severity recalls, track shop closeouts, and build audit-ready closeout records.
              </p>
            </button>
          </div>

          {/* DIRECT SANDBOX & PARTNER ENTRY CTAS */}
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2 font-mono text-xs">
            <a
              href="/broker?demo=true"
              className="px-5 py-2.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold transition shadow-lg shadow-cyan-950"
            >
              Launch Broker &amp; MGA Sandbox →
            </a>
            <a
              href="/taskboard/demo?role=fleet"
              className="px-5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-cyan-300 border border-cyan-500/40 font-bold transition"
            >
              Launch Fleet Safety Workspace →
            </a>
            <button
              type="button"
              onClick={() => {
                setBrokerLeadSuccess(false);
                setBrokerLeadError('');
                setIsBrokerModalOpen(true);
              }}
              className="px-5 py-2.5 rounded-xl bg-emerald-950/80 hover:bg-emerald-900/80 text-emerald-300 border border-emerald-500/50 font-bold transition cursor-pointer"
            >
              Claim Co-Branded Agency Portal
            </button>
          </div>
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
                LIVE 25-VIN NHTSA SCRUB &amp; CO-BRANDED PDF CERTIFICATE GENERATOR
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
                  Queries live federal <strong className="text-cyan-300">NHTSA vPIC &amp; ODI</strong> APIs, quantifies punitive dollar exposure, and opens your print-ready PDF certificate.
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
                    ? `$${auditSummary.totalExposure.toLocaleString()} Punitive Exposure`
                    : '$0 Shielded Exposure'}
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
                      ? 'Eliminate This Exposure & Unlock Your 15% Underwriter Rate Credit'
                      : 'Lock In Continuous NHTSA Surveillance & Your 15% Preferred Rate Credit'}
                  </p>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Deploy continuous automated monitoring across your entire fleet or brokerage book.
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
                    Activate Continuous Defense →
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* SECTION 2: WHERE WE FIT IN YOUR SAFETY STACK */}
      <section className="py-14 bg-slate-950/80 border-y border-slate-800/80">
        <div className="max-w-6xl mx-auto px-4 sm:px-6">
          <div className="text-center max-w-3xl mx-auto mb-10 space-y-2">
            <span className="text-xs font-mono font-bold tracking-widest text-cyan-400 uppercase">
              WHERE RECALLLOGIC FITS
            </span>
            <h2 className="text-2xl sm:text-3xl font-bold text-white font-mono">
              The Missing Half of Commercial Auto Loss Control
            </h2>
            <p className="text-slate-400 text-xs sm:text-sm leading-relaxed">
              ELD and dashcam platforms monitor <strong className="text-white">driver behavior</strong>, while shop software tracks <strong className="text-white">routine maintenance</strong>. Neither blocks unaddressed NHTSA safety recalls from triggering nuclear verdicts or underwriting surcharges.
            </p>
          </div>

          <div className="grid md:grid-cols-3 gap-5 items-stretch font-mono">
            {/* PILLAR 1: TELEMATICS */}
            <div className="p-6 rounded-2xl bg-slate-900/50 border border-slate-800 space-y-3">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
                <span className="text-[11px] font-bold text-slate-400 uppercase">1. DRIVER BEHAVIOR</span>
                <span className="text-[10px] bg-slate-800 text-slate-300 px-2 py-0.5 rounded">
                  Samsara / Motive / Lytx
                </span>
              </div>
              <h3 className="text-base font-bold text-white">Telematics &amp; Cameras</h3>
              <p className="text-xs text-slate-400 leading-relaxed">
                Tracks speeding, harsh braking, HOS logs, and distracted driving to defend against <em>Negligent Supervision</em> claims—but has zero visibility into OEM safety recall bulletins.
              </p>
            </div>

            {/* PILLAR 2: MAINTENANCE */}
            <div className="p-6 rounded-2xl bg-slate-900/50 border border-slate-800 space-y-3">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
                <span className="text-[11px] font-bold text-slate-400 uppercase">2. SHOP WORKFLOW</span>
                <span className="text-[10px] bg-slate-800 text-slate-300 px-2 py-0.5 rounded">
                  Fleetio / Fullbay / ERP
                </span>
              </div>
              <h3 className="text-base font-bold text-white">Preventive Maintenance</h3>
              <p className="text-xs text-slate-400 leading-relaxed">
                Manages oil changes, DVIRs, and work orders—but relies on manual dealer mailers for recalls and doesn&apos;t produce underwriter-ready actuarial risk certificates.
              </p>
            </div>

            {/* PILLAR 3: RECALLLOGIC */}
            <div className="p-6 rounded-2xl bg-gradient-to-b from-cyan-950/50 to-slate-900/90 border border-cyan-500/60 space-y-3 shadow-xl shadow-cyan-950/40">
              <div className="flex items-center justify-between border-b border-cyan-800/60 pb-2.5">
                <span className="text-[11px] font-bold text-cyan-400 uppercase">3. DEFECT &amp; TORT SHIELD</span>
                <span className="text-[10px] bg-cyan-500 text-slate-950 px-2 py-0.5 rounded font-extrabold">
                  RECALLLOGIC
                </span>
              </div>
              <h3 className="text-base font-bold text-white">Asset Defect &amp; Underwriting Defense</h3>
              <p className="text-xs text-slate-200 leading-relaxed">
                Continuously matches every VIN against NHTSA/OEM safety recalls, quantifies punitive liability dollars, and certifies closed-loop remediation for a <strong className="text-emerald-400">15% renewal rate credit</strong>.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* SECTION 3: INTERACTIVE PERSONA TOGGLE TABS */}
      <section className="py-14 bg-[#0B0F17]">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-8">
          <div className="text-center space-y-3">
            <span className="text-xs font-mono font-bold text-cyan-400 uppercase tracking-widest">
              THE NEED WE FILL
            </span>
            <h2 className="text-2xl sm:text-3xl font-bold text-white font-mono">
              Built for Commercial Auto Brokers, MGAs &amp; Fleet Operators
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
                🛡️ For Brokers, MGAs &amp; Underwriters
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
                🚛 For Fleet Owners &amp; Safety Directors
              </button>
            </div>
          </div>

          {activePersona === 'broker' ? (
            <div className="p-8 rounded-2xl bg-slate-900/60 border border-slate-800 space-y-6">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="max-w-2xl space-y-2">
                  <h3 className="text-xl font-bold text-white font-mono">
                    Win Renewals With Co-Branded Pre-Bind VIN Audits
                  </h3>
                  <p className="text-xs text-slate-400 leading-relaxed font-mono">
                    Plaintiffs&apos; counsel routinely subpoena NHTSA recall histories after commercial crashes to prove willful blindness and pierce policy limits with punitive damages. Give underwriters documented proof before they quote.
                  </p>
                </div>
                <a
                  href="/broker?demo=true"
                  className="px-4 py-2.5 bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs font-mono rounded-xl shrink-0 text-center"
                >
                  Open Live Broker Portfolio →
                </a>
              </div>

              <div className="grid md:grid-cols-3 gap-4 font-mono text-xs">
                <div className="p-4 rounded-xl bg-slate-950 border border-slate-800/80 space-y-2">
                  <div className="w-8 h-8 rounded-lg bg-amber-500/10 text-amber-400 flex items-center justify-center font-bold text-sm">
                    🔍
                  </div>
                  <h4 className="font-bold text-white">15-Second Pre-Bind VIN Scrubs</h4>
                  <p className="text-slate-400 text-[11px] leading-relaxed">
                    Paste up to 25 VINs from any prospect&apos;s vehicle schedule to surface Class-1 brake, steering, and fuel defects before submission.
                  </p>
                </div>
                <div className="p-4 rounded-xl bg-slate-950 border border-slate-800/80 space-y-2">
                  <div className="w-8 h-8 rounded-lg bg-emerald-500/10 text-emerald-400 flex items-center justify-center font-bold text-sm">
                    📜
                  </div>
                  <h4 className="font-bold text-white">Co-Branded Underwriter PDFs</h4>
                  <p className="text-slate-400 text-[11px] leading-relaxed">
                    Deliver 2-page Defect Defense Certificates carrying your agency&apos;s name to justify 5%–15% loss-control credits at renewal.
                  </p>
                </div>
                <div className="p-4 rounded-xl bg-slate-950 border border-slate-800/80 space-y-2">
                  <div className="w-8 h-8 rounded-lg bg-cyan-500/10 text-cyan-400 flex items-center justify-center font-bold text-sm">
                    💵
                  </div>
                  <h4 className="font-bold text-white">$0/Mo Agency Economics</h4>
                  <p className="text-slate-400 text-[11px] leading-relaxed">
                    Brokerage Practice starts at $995/mo with a $100/mo credit per active client fleet—dropping your agency fee to $0/mo at 10 fleets.
                  </p>
                </div>
              </div>
            </div>
          ) : (
            <div className="p-8 rounded-2xl bg-slate-900/60 border border-slate-800 space-y-6">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="max-w-2xl space-y-2">
                  <h3 className="text-xl font-bold text-white font-mono">
                    Shield Corporate Assets &amp; Cut Commercial Auto Premiums
                  </h3>
                  <p className="text-xs text-slate-400 leading-relaxed font-mono">
                    A single unrepaired Class-1 safety recall exposes your balance sheet to $250,000+ in uninsurable punitive damages. RecallLogic closes the loop automatically without adding hardware to your trucks.
                  </p>
                </div>
                <a
                  href="/taskboard/demo?role=fleet"
                  className="px-4 py-2.5 bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs font-mono rounded-xl shrink-0 text-center"
                >
                  Open Live Fleet Workspace →
                </a>
              </div>

              <div className="grid md:grid-cols-3 gap-4 font-mono text-xs">
                <div className="p-4 rounded-xl bg-slate-950 border border-slate-800/80 space-y-2">
                  <div className="w-8 h-8 rounded-lg bg-cyan-500/10 text-cyan-400 flex items-center justify-center font-bold text-sm">
                    ⚡
                  </div>
                  <h4 className="font-bold text-white">Zero Hardware Installation</h4>
                  <p className="text-slate-400 text-[11px] leading-relaxed">
                    Sync your VIN roster via REST API, webhook, CSV, or Fleetio/Samsara in under 60 seconds—no OBD dongles or cab cameras required.
                  </p>
                </div>
                <div className="p-4 rounded-xl bg-slate-950 border border-slate-800/80 space-y-2">
                  <div className="w-8 h-8 rounded-lg bg-cyan-500/10 text-cyan-400 flex items-center justify-center font-bold text-sm">
                    🔌
                  </div>
                  <h4 className="font-bold text-white">Prioritized Class-1 Triage</h4>
                  <p className="text-slate-400 text-[11px] leading-relaxed">
                    Separates critical brake, steering, and fire hazards from minor notices so your shop clears high-liability units first.
                  </p>
                </div>
                <div className="p-4 rounded-xl bg-slate-950 border border-slate-800/80 space-y-2">
                  <div className="w-8 h-8 rounded-lg bg-emerald-500/10 text-emerald-400 flex items-center justify-center font-bold text-sm">
                    💵
                  </div>
                  <h4 className="font-bold text-white">Up to 15% Renewal Rate Credit</h4>
                  <p className="text-slate-400 text-[11px] leading-relaxed">
                    Hand your broker a cryptographic Defect Defense Certificate proving zero open recalls at renewal.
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
              Self-Serve Deployment Tiers
            </h2>
            <p className="text-xl sm:text-2xl font-extrabold text-white font-mono">
              Choose Your Loss Control Tier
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
          &ldquo;You manage your drivers with telematics. You manage your maintenance with shop work orders. You defend your balance sheet and underwriter rate credits with RecallLogic.&rdquo;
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
              Enter your work email and organization name to provision your workspace immediately upon Stripe Checkout.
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
                  Protect portfolio loss ratios, prevent $250k punitive claim spikes, and unlock 12–15% renewal credits across your commercial accounts.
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
                  {authMode === 'signin' ? 'CLIENT ACCESS PORTAL' : 'LOSS CONTROL CERTIFICATE'}
                </span>
                <h3 className="text-sm font-bold text-white uppercase tracking-wider mt-1">
                  {authMode === 'signin'
                    ? 'Sign In to RecallLogic'
                    : 'Claim Continuous Defense Workspace'}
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
                      Primary Roster Ingestion Method
                    </label>
                    <select
                      value={selectedFeed}
                      onChange={(e) => setSelectedFeed(e.target.value)}
                      className="w-full bg-[#070B14] border border-slate-800 rounded-lg p-2.5 text-xs text-white focus:outline-none focus:border-[#06B6D4] font-mono"
                    >
                      <option value="api_webhook">🔌 REST API / Webhook Ingestion</option>
                      <option value="csv_bulk">📋 Bulk CSV / Spreadsheet Roster Upload</option>
                      <option value="fleetio">🛠️ Fleetio Maintenance Export / API</option>
                      <option value="telematics">📡 Samsara / Geotab / Motive Roster</option>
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