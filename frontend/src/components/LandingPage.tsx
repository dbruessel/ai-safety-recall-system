import React, { useState, useEffect } from 'react';
import { supabase } from '../supabaseClient';
import {
  captureOutboundLead,
  getSessionAttribution,
  trackEvent,
  trackAction,
  initEngagementFlushListeners,
} from '../utils/telemetry';
import {
  exportLossControlPdf,
  parseVinBatch,
  PdfVehicleTask,
  scrubVinsAndExportPdf,
} from '../utils/exportLossControlPdf';
import { StickyActivateBanner } from './StickyActivateBanner';

const CAMPAIGN_G_ID = 'campaign_g_warm_brokers_pilot';
const BOOKING_URL =
  import.meta.env.VITE_BOOKING_URL ||
  'https://calendar.app.google/vH4ZoHkb7Yev7mQr6';

const SAMPLE_COMMERCIAL_VINS =
  '3AKJHHDR5KSKB7190\n1FTBW2CM5KKA84112\n4V4NC9EHXKN904821';

const VIN_17_REGEX = /\b[A-HJ-NPR-Z0-9]{17}\b/g;
const FREE_SANDBOX_VIN_CAP = 5;

function extractSmartVinsFromText(raw: string): string[] {
  const fromParser = parseVinBatch(raw);
  const regexMatches = raw.toUpperCase().match(VIN_17_REGEX) || [];
  const combined = Array.from(new Set([...fromParser, ...regexMatches]));
  return combined.slice(0, 25);
}

export interface LandingPageProps {
  onSignIn: () => void;
  onSelectTier?: (
    tierId: 'growth' | 'enterprise' | 'broker',
    email?: string,
    companyName?: string
  ) => void;
  totalGlobalRecalls?: number;
}

export interface PricingTier {
  id: 'growth' | 'enterprise' | 'broker' | 'custom_enterprise';
  backendTierId?: 'growth' | 'enterprise' | 'broker';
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

function getActiveCampaignAttribution() {
  const attribution = getSessionAttribution();
  const params = new URLSearchParams(window.location.search);

  const utmCampaign = (
    params.get('utm_campaign') ||
    params.get('campaign') ||
    sessionStorage.getItem('rl_utm_campaign') ||
    attribution.utm_campaign ||
    ''
  ).trim();

  const utmSource = (
    params.get('utm_source') ||
    sessionStorage.getItem('rl_utm_source') ||
    attribution.utm_source ||
    ''
  ).trim();

  const utmMedium = (
    params.get('utm_medium') ||
    sessionStorage.getItem('rl_utm_medium') ||
    attribution.utm_medium ||
    ''
  ).trim();

  const referringBroker = (
    params.get('broker_name') ||
    params.get('broker') ||
    sessionStorage.getItem('rl_referring_broker') ||
    ''
  ).trim();

  const isPilotParam = params.get('pilot') === 'true';

  return {
    ...attribution,
    utm_campaign: utmCampaign,
    utm_source: utmSource,
    utm_medium: utmMedium,
    referringBroker,
    isCampaignG:
      isPilotParam ||
      utmCampaign.toLowerCase() === CAMPAIGN_G_ID,
  };
}

const CUSTODY_STAGES = [
  {
    step: '01',
    stage: 'CUSTODY CREATED',
    title: 'Recall & VIN Match',
    system: 'NHTSA Recalls + RecallLogic',
    detail:
      'Matches active VINs against federal NHTSA recall campaigns and timestamps initial discovery for pre-bind, renewal, and fleet custody records.',
  },
  {
    step: '02',
    stage: 'LIVE EXPOSURE TRACKED',
    title: 'Exposure & Mileage Context',
    system: 'VIN Roster + Optional Telemetry',
    detail:
      'Tracks active unit operation, mileage context, and open recall duration so exposure is clear—working right away from VINs or optional telematics feeds.',
  },
  {
    step: '03',
    stage: 'HANDOFF TO REMEDIATION',
    title: 'Shop & Work-Order Routing',
    system: 'Custody Log + Optional Shop Sync',
    detail:
      'Routes open recall items into shop work orders and remediation tracking (including optional Fleetio workflows) so repair progress is logged.',
  },
  {
    step: '04',
    stage: 'CUSTODY VERIFIED',
    title: 'Closeout & Underwriting Proof',
    system: 'RecallLogic Audit Certificates',
    detail:
      'Packages verified closeout timestamps and open vs. cleared status into audit-ready records for renewals, BOR reviews, and underwriting.',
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
  const [selectedTier] = useState<'growth' | 'enterprise' | 'broker'>('enterprise');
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

  // DUAL-MODE VIN SCANNER STATE
  const [ingestMode, setIngestMode] = useState<'paste' | 'upload'>('paste');
  const [auditAccountName, setAuditAccountName] = useState<string>('');
  const [auditBrokerName, setAuditBrokerName] = useState<string>('');
  const [pastedText, setPastedText] = useState<string>(SAMPLE_COMMERCIAL_VINS);
  const [auditedTasks, setAuditedTasks] = useState<PdfVehicleTask[] | null>(null);
  const [lockedVinCount, setLockedVinCount] = useState<number>(0);
  const [isAuditing, setIsAuditing] = useState<boolean>(false);
  const [scanError, setScanError] = useState<string>('');
  const [isDragging, setIsDragging] = useState<boolean>(false);

  const parsedVins = extractSmartVinsFromText(pastedText);
  const attribution = getActiveCampaignAttribution();

  useEffect(() => {
    // Purge any legacy localStorage campaign keys so promo pricing never persists across sessions
    try {
      localStorage.removeItem('rl_utm_campaign');
      localStorage.removeItem('rl_utm_source');
      localStorage.removeItem('rl_utm_medium');
      localStorage.removeItem('rl_referring_broker');
    } catch {
      // Ignore storage restrictions
    }

    initEngagementFlushListeners('landing');

    trackEvent({
      event: 'landing_opened',
      portal: 'landing',
    });

    // Populate static sample preview rows on load without invoking PDF export or NHTSA requests until user clicks
    setAuditedTasks((prev) =>
      prev || [
        {
          unit_number: 'UNIT-101',
          vin: '3AKJHHDR5KSKB7190',
          make_model: 'FREIGHTLINER CASCADIA 2019',
          campaign_number: '23V-891 — STEERING AXLE DRAG LINK',
          severity: 'NUCLEAR',
          compliance_status: 'OPEN',
        },
        {
          unit_number: 'UNIT-204',
          vin: '1FTBW2CM5KKA84112',
          make_model: 'FORD TRANSIT 250 2019',
          campaign_number: '24V-012 — REAR DRIVESHAFT FLEX COUPLING',
          severity: 'HIGH',
          compliance_status: 'OPEN',
        },
        {
          unit_number: 'UNIT-309',
          vin: '4V4NC9EHXKN904821',
          make_model: 'VOLVO VNL 860 2019',
          campaign_number: 'NHTSA MONITORED • ZERO OPEN RECALLS',
          severity: 'LOW',
          compliance_status: 'CLEARED',
        },
      ]
    );

    const rawSearch = window.location.search.replace(/&;/g, '&').replace(/\]\(https?:.*$/i, '');
    const fallbackParams = new URLSearchParams(rawSearch);

    const urlCampaign = (
      fallbackParams.get('utm_campaign') || fallbackParams.get('campaign') || ''
    ).trim();
    const urlSource = (fallbackParams.get('utm_source') || '').trim();
    const urlMedium = (fallbackParams.get('utm_medium') || '').trim();
    const urlBroker = decodeURIComponent(
      fallbackParams.get('broker_name') || fallbackParams.get('broker') || ''
    ).trim();
    const urlFleet = decodeURIComponent(
      fallbackParams.get('fleet') || fallbackParams.get('org') || ''
    ).trim();

    if (urlCampaign) {
      sessionStorage.setItem('rl_utm_campaign', urlCampaign);
    }
    if (urlSource) {
      sessionStorage.setItem('rl_utm_source', urlSource);
    }
    if (urlMedium) {
      sessionStorage.setItem('rl_utm_medium', urlMedium);
    }
    if (urlBroker) {
      sessionStorage.setItem('rl_referring_broker', urlBroker);
      sessionStorage.setItem('broker_name', urlBroker);
      setAuditBrokerName(urlBroker);
      setActivePersona('broker');
    }
    if (urlFleet && !urlFleet.includes('{{')) {
      setAuditAccountName(urlFleet);
      setCompanyName(urlFleet);
      if (!urlBroker) {
        setActivePersona('fleet');
      }
    }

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
      if (!urlBroker) {
        setAuditBrokerName(fallbackCompany);
      }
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
          setAuditBrokerName((prev) => prev || cleanCompany);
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

    if (fallbackParams.get('checkout') === 'success') {
      const successTier = fallbackParams.get('tier') || 'unknown';
      void trackAction('landing', 'checkout_completed', {
        is_high_intent: true,
        plan_id: successTier,
        persona: activePersona,
        checkout_status: 'success',
      });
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

  const handleOpenBooking = (source: string) => {
    trackEvent({
      event: 'book_demo_clicked',
      portal: 'landing',
      metadata: { is_high_intent: true, source, persona: activePersona },
    });
    window.open(BOOKING_URL, '_blank', 'noopener,noreferrer');
  };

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

  const effectiveAuditPersona = React.useMemo<'broker' | 'fleet'>(() => {
    const hasBroker = Boolean(auditBrokerName.trim());
    const hasFleet = Boolean(auditAccountName.trim());
    if (hasBroker && !hasFleet) return 'broker';
    if (hasFleet && !hasBroker) return 'fleet';
    return activePersona;
  }, [auditBrokerName, auditAccountName, activePersona]);

  const workspaceHandoff = React.useMemo(() => {
    const targetBroker = auditBrokerName.trim() || brokerageName.trim();
    const rawAccount = auditAccountName.trim();
    const fallbackCompany =
      companyName.trim() && companyName.trim().toLowerCase() !== targetBroker.toLowerCase()
        ? companyName.trim()
        : '';
    const targetFleet = rawAccount || fallbackCompany || 'Prospective Commercial Fleet';
    const cleanEmail = (email || brokerEmail || '').trim().toLowerCase();

    if (effectiveAuditPersona === 'broker') {
      const url = new URL('/broker', window.location.origin);
      if (targetBroker) {
        url.searchParams.set('company', targetBroker);
      }
      if (cleanEmail && cleanEmail.includes('@')) {
        url.searchParams.set('email', cleanEmail);
      }
      return {
        label: 'Open in Live /broker Command →',
        href: `${url.pathname}${url.search}`,
      };
    }

    const url = new URL('/fleet', window.location.origin);
    url.searchParams.set('demo', 'true');
    url.searchParams.set('org', targetFleet);
    if (targetBroker) {
      url.searchParams.set('broker', targetBroker);
    }
    if (cleanEmail && cleanEmail.includes('@')) {
      url.searchParams.set('email', cleanEmail);
    }
    return {
      label: 'Open in Live /fleet Workspace →',
      href: `${url.pathname}${url.search}`,
    };
  }, [
    effectiveAuditPersona,
    auditBrokerName,
    brokerageName,
    auditAccountName,
    companyName,
    email,
    brokerEmail,
  ]);

  const jumpToPersonaAndAudit = (persona: 'broker' | 'fleet') => {
    setActivePersona(persona);
    document.getElementById('live-vin-audit')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const scrollToPricing = (personaContext: 'broker' | 'fleet', source: string) => {
    setActivePersona(personaContext);
    trackEvent({
      event: 'pricing_section_jumped',
      portal: 'landing',
      metadata: { persona: personaContext, source },
    });
    document.getElementById('pricing')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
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
          auditBrokerName.trim() || undefined,
          false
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
    setLockedVinCount(0);
    const uniqueVins = extractSmartVinsFromText(rawInput);

    if (uniqueVins.length === 0) {
      setScanError('No valid 17-character VINs found. Paste or upload up to 5 VINs for a free snapshot.');
      return;
    }

    const vinsToAudit = uniqueVins.slice(0, FREE_SANDBOX_VIN_CAP);
    const truncated = Math.max(0, uniqueVins.length - vinsToAudit.length);

    if (auditAccountName.trim() && !auditBrokerName.trim()) {
      setActivePersona('fleet');
    } else if (auditBrokerName.trim() && !auditAccountName.trim()) {
      setActivePersona('broker');
    }

    setIsAuditing(true);
    setAuditedTasks(null);

    const targetBroker = auditBrokerName.trim() || brokerageName.trim() || undefined;
    const rawAccount = auditAccountName.trim();
    const fallbackCompany =
      companyName.trim() && companyName.trim().toLowerCase() !== (targetBroker || '').toLowerCase()
        ? companyName.trim()
        : '';
    const targetAccount = rawAccount || fallbackCompany || 'Prospective Commercial Fleet';

    const vinPortalContext =
      effectiveAuditPersona === 'broker'
        ? 'broker'
        : effectiveAuditPersona === 'fleet'
        ? 'fleet'
        : 'landing';

    const vinMetadata = {
      is_high_intent: true,
      vin_count: vinsToAudit.length,
      total_detected_vins: uniqueVins.length,
      gated_vin_count: truncated,
      persona: effectiveAuditPersona,
      account_name: targetAccount,
      brokerage_name: targetBroker || 'direct',
      export_pdf: exportPdfImmediately,
      vin_last4_list: vinsToAudit.map((v) => v.slice(-4)),
    };

    trackEvent({
      event: 'vin_audit_submitted',
      portal: 'landing',
      metadata: vinMetadata,
    });

    // Emit dedicated VIN check / scan signals so landing, fleet, and broker journeys all record intent
    void trackAction('landing', 'vin_audit_submitted', {
      ...vinMetadata,
      route_context: '/home',
    });
    void trackAction('fleet', 'fleet_single_vin_checked', {
      ...vinMetadata,
      route_context: '/home_to_fleet',
      active_portal_context: vinPortalContext,
    });
    void trackAction('broker', 'live_vin_scanned', {
      ...vinMetadata,
      route_context: '/home_to_broker',
      active_portal_context: vinPortalContext,
    });

    try {
      const tasks = await scrubVinsAndExportPdf({
        vins: vinsToAudit,
        accountName: targetAccount,
        preparedBy: targetBroker,
        isPaid: false,
      });

      setAuditedTasks(tasks);
      setLockedVinCount(truncated);

      if (truncated > 0) {
        setScanError(
          `Free snapshot audited the first ${FREE_SANDBOX_VIN_CAP} of ${uniqueVins.length} VINs (sample watermark applied). Activate a plan below to audit all ${uniqueVins.length} VINs and unlock unwatermarked Underwriter PDFs.`
        );
      }

      const openCount = tasks.filter((t) => t.compliance_status === 'OPEN').length;

      trackEvent({
        event: 'certificate_exported',
        portal: 'landing',
        metadata: {
          is_high_intent: true,
          vin_count: vinsToAudit.length,
          open_recalls: openCount,
          watermarked_preview: true,
          account_name: targetAccount,
          brokerage_name: targetBroker || 'direct',
        },
      });

      supabase
        .from('vin_searches')
        .insert([
          {
            email: email ? email.trim().toLowerCase() : null,
            vins: vinsToAudit,
            open_recalls_found: openCount,
            ref_source: 'landing_5vin_preview_audit',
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
      setScanError('Please paste up to 5 17-character VINs for a free preview.');
      return;
    }
    runLiveVinBatchAudit(pastedText, true);
  };

  const processVinFile = async (file: File) => {
    try {
      const text = await file.text();
      const extracted = extractSmartVinsFromText(text);
      void trackAction('fleet', 'fleet_csv_batch_scrubbed', {
        is_high_intent: true,
        file_name: file.name,
        file_size_bytes: file.size,
        detected_vin_count: extracted.length,
        persona: effectiveAuditPersona,
      });
      if (extracted.length > 0) {
        setPastedText(extracted.join('\n'));
      } else {
        setPastedText(text.toUpperCase());
      }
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
    const activeAttr = getActiveCampaignAttribution();
    const isBrokerOffer = tier.id === 'broker' || tier.backendTierId === 'broker';
    const backendTier = (tier.backendTierId || tier.id) as 'growth' | 'enterprise' | 'broker';

    setIsRedirectingStripe(true);
    try {
      const cleanEmail = customerEmail.trim().toLowerCase();
      const cleanCompany = customerCompany.trim() || 'RecallLogic Partner Workspace';

      sessionStorage.setItem('rl_prospect_email', cleanEmail);
      sessionStorage.setItem('rl_prospect_company', cleanCompany);

      await supabase.from('broker_leads').upsert(
        {
          email: cleanEmail,
          brokerage_name: cleanCompany,
          portfolio_size: `Landing Checkout: ${tier.name} (${tier.price})${activeAttr.referringBroker ? ` [via ${activeAttr.referringBroker}]` : ''}`,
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
            prospect_email: cleanEmail,
            prospect_company: cleanCompany,
            customer_email: cleanEmail,
            company_name: cleanCompany,
            utm_campaign: activeAttr.utm_campaign || undefined,
            referring_broker: activeAttr.referringBroker || undefined,
          },
        }),
        new Promise((resolve) => setTimeout(resolve, 350)),
      ]);

      const encodedCompany = encodeURIComponent(cleanCompany);
      const encodedEmail = encodeURIComponent(cleanEmail);
      const successUrl = isBrokerOffer
        ? `${window.location.origin}/broker?checkout=success&tier=${backendTier}&broker_name=${encodedCompany}&company=${encodedCompany}&email=${encodedEmail}`
        : `${window.location.origin}/fleet?tier=${backendTier}&checkout=success&company=${encodedCompany}&email=${encodedEmail}`;

      const apiBaseUrl =
        import.meta.env.VITE_API_URL || 'https://ai-safety-recall-system.onrender.com';

      const response = await fetch(`${apiBaseUrl}/api/stripe/create-checkout-session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: cleanEmail,
          customer_email: cleanEmail,
          tier: backendTier,
          ui_plan: tier.id,
          company_name: cleanCompany,
          utm_campaign: activeAttr.utm_campaign || undefined,
          campaign: activeAttr.utm_campaign || undefined,
          utm_source: activeAttr.utm_source || undefined,
          utm_medium: activeAttr.utm_medium || undefined,
          referring_broker: activeAttr.referringBroker || undefined,
          offer_type: undefined,
          success_url: successUrl,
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
    const activeAttr = getActiveCampaignAttribution();
    const effectivePrice = tier.price;

    void trackAction('landing', 'plan_tier_selected', {
      is_high_intent: true,
      plan_id: tier.backendTierId || tier.id,
      ui_plan_id: tier.id,
      plan_name: tier.name,
      price: effectivePrice,
      persona: activePersona,
      utm_campaign: activeAttr.utm_campaign || undefined,
    });

    if (tier.id === 'custom_enterprise') {
      handleOpenBooking('custom_enterprise_card');
      return;
    }

    const {
      data: { user },
    } = await supabase.auth.getUser();

    const persistedEmail = (sessionStorage.getItem('rl_prospect_email') || '').trim();
    const persistedCompany = (sessionStorage.getItem('rl_prospect_company') || '').trim();

    const resolvedEmail = email.trim() || user?.email || persistedEmail || '';
    const resolvedCompany =
      companyName.trim() ||
      brokerageName.trim() ||
      user?.user_metadata?.company_name ||
      persistedCompany ||
      '';

    if (!resolvedEmail || !resolvedEmail.includes('@')) {
      void trackAction('landing', 'pricing_modal_opened', {
        is_high_intent: true,
        plan_id: tier.backendTierId || tier.id,
        ui_plan_id: tier.id,
        plan_name: tier.name,
        price: tier.price,
        persona: activePersona,
        source: 'missing_identity_checkout_modal',
      });
      setPendingCheckoutTier(tier);
      return;
    }

    await executeStripeCheckout(tier, resolvedEmail, resolvedCompany);
  };

  const pricingTiers: PricingTier[] = [
    {
      id: 'growth',
      backendTierId: 'growth',
      stripePriceId: import.meta.env.VITE_STRIPE_PRICE_STANDARD || '',
      name: 'Growth Fleet',
      subtitle: 'Core Custody & Recall Tracking',
      price: '$495',
      billing: '/ mo',
      badge: 'CHAIN OF CUSTODY',
      color: 'border-slate-800 bg-slate-900/50',
      buttonText: 'Start Custody Tracking ($495/mo)',
      buttonStyle: 'bg-slate-800 text-slate-200 hover:bg-slate-700 font-bold',
      features: [
        'Up to 100 Monitored Power Units',
        'Continuous NHTSA Recall Detection & Timestamps',
        'CSV & Bulk VIN Roster Ingestion',
        'Open Recall & Exposure Liability Alerts',
        'Standard Custody & Audit Summary',
      ],
    },
    {
      id: 'enterprise',
      backendTierId: 'enterprise',
      stripePriceId: import.meta.env.VITE_STRIPE_PRICE_PRO || '',
      name: 'Enterprise Fleet',
      subtitle: 'Full Custody, Shop & Underwriting Proof',
      price: '$1,450',
      billing: '/ mo',
      badge: 'MOST POPULAR',
      badgeStyle: 'bg-[#06B6D4] text-slate-950',
      popular: true,
      color:
        'border-[#06B6D4] bg-gradient-to-b from-[#06B6D4]/10 to-slate-900/80 shadow-[0_0_30px_rgba(6,182,212,0.15)]',
      buttonText: 'Activate Fleet Custody ($1,450/mo)',
      buttonStyle: 'bg-[#06B6D4] text-slate-950 hover:bg-cyan-400 font-bold',
      features: [
        'Up to 250 Monitored Power Units',
        'Shop Work-Order Handoff & Optional Syncs',
        'Exposure & Closeout Timeline Tracking',
        'Verified Closeout & Underwriter PDF Certs',
        'Audit-Ready Remediation Evidence Locker',
      ],
    },
    {
      id: 'broker',
      backendTierId: 'broker',
      stripePriceId: import.meta.env.VITE_STRIPE_PRICE_BROKER || '',
      name: 'Brokerage Practice',
      subtitle: 'Renewals, BOR Pitches & Underwriting Proof',
      price: '$995',
      billing: '/ mo',
      badge: 'AGENCY PARTNER',
      badgeStyle: 'bg-amber-500 text-slate-950',
      popular: true,
      incentiveCallout: '$100/mo credit per active fleet — drops to $0/mo at 10 fleets',
      color: 'border-amber-500/40 bg-gradient-to-b from-amber-500/10 to-slate-900/80',
      buttonText: 'Launch Brokerage Custody ($995/mo)',
      buttonStyle: 'bg-amber-500 text-slate-950 hover:bg-amber-400 font-bold',
      features: [
        '10 Client Fleet Workspaces Included',
        'Drag-and-Drop ACORD 127 PDF & AMS Schedule Importer',
        '49 CFR 565 VIN Check-Digit Hygiene Audit',
        'Co-Branded Agency Risk Portal & PDF Certs',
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
      buttonText: 'Book Enterprise Walkthrough →',
      buttonStyle: 'bg-purple-600 text-white hover:bg-purple-500 font-bold',
      features: [
        '500+ Power Units / Unlimited Book Capacity',
        'Custom Workflow & Optional Partner Pipelines',
        'Dedicated Loss Control & Custody Reporting',
        'Custom Domain & Insurtech / Carrier Views',
        'SOC2 & Custom MSA / SLA Terms',
      ],
    },
  ];

  const activeTierRecommendation =
    effectiveAuditPersona === 'broker'
      ? {
          tierName: 'Brokerage Practice ($995/mo)',
          detail:
            '$100/mo credit per active fleet ($0/mo at 10 fleets) — built for renewals, BOR pitches & underwriting proof.',
          targetTier: pricingTiers[2],
        }

      : {
          tierName: 'Enterprise Fleet ($1,450/mo) / Growth Fleet ($495/mo)',
          detail:
            'Continuous VIN custody, shop closeout tracking & audit certificates — no telematics or integration bottleneck required.',
          targetTier: pricingTiers[1],
        };

  const previewCount = Math.min(parsedVins.length, FREE_SANDBOX_VIN_CAP);

  return (
    <div className="min-h-screen bg-[#0B0F17] text-slate-100 font-sans selection:bg-[#06B6D4] selection:text-black overflow-x-clip relative">
      <div className="fixed inset-0 pointer-events-none z-0">
        <div className="absolute top-0 left-1/2 -translate-x-1/2 w-[1000px] h-[350px] bg-gradient-to-b from-[#06B6D4]/10 via-[#EF4444]/5 to-transparent blur-3xl opacity-60" />
      </div>

      {/* PINNED TOP STICKY PRICING & CONVERSION BAR */}
      <StickyActivateBanner
        portal="landing"
        companyName={companyName || brokerageName || auditAccountName}
        isPilotOffer={attribution.isCampaignG}
        exposedCount={auditSummary?.openUnits || 0}
        onActivateClick={() => scrollToPricing(activePersona, 'sticky_top_bar')}
      />

      {/* GLOBAL NAV BAR */}
      <nav className="border-b border-slate-800/80 bg-[#0B0F17]/90 backdrop-blur-md sticky top-[44px] z-40 px-4 sm:px-8 py-2.5">
        <div className="max-w-7xl mx-auto flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 shrink-0">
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
                  Links federal NHTSA safety recall matches to vehicle exposure timelines, maintenance closeouts, and underwriting proof.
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

          <div className="shrink-0 flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleOpenBooking('navbar_book_demo')}
              className="hidden md:inline-block px-3.5 py-1.5 bg-slate-900 hover:bg-slate-800 text-cyan-300 border border-cyan-500/40 font-bold text-xs rounded-lg transition-all cursor-pointer font-mono whitespace-nowrap"
            >
              Book 10-Min Setup
            </button>
            <button
              type="button"
              onClick={() => scrollToPricing(activePersona, 'navbar_plans')}
              className="hidden sm:inline-block px-3.5 py-1.5 bg-slate-900 hover:bg-slate-800 text-emerald-300 border border-emerald-600/50 font-bold text-xs rounded-lg transition-all cursor-pointer font-mono whitespace-nowrap"
            >
              Plans &amp; Pricing
            </button>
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

      {/* HERO SECTION: SINGLE CHAIN OF CUSTODY & LIVE 5-VIN PREVIEW AUDIT ENGINE */}
      <section className="relative pt-8 pb-10 px-4 max-w-6xl mx-auto space-y-8">
        <div className="text-center space-y-4 max-w-4xl mx-auto">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-cyan-950/80 border border-cyan-800/80 text-xs font-mono text-cyan-300 font-bold uppercase tracking-wider">
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
            SINGLE CHAIN OF CUSTODY • RECALL DETECTION TO VERIFIED CLOSEOUT PROOF
          </div>

          <h1 className="text-3xl sm:text-5xl font-extrabold text-white font-mono tracking-tight leading-tight">
            A Single Chain of Custody for Fleet Safety Recalls.
          </h1>

          <p className="text-sm sm:text-base text-slate-300 max-w-3xl mx-auto leading-relaxed">
            RecallLogic connects federal NHTSA recall detection, active vehicle exposure, shop closeout tracking, and underwriting proof into one unbroken chain—supporting renewals, BOR pitches, and fleet safety without waiting on external integrations. Start with a free 5-VIN snapshot or sample PDF preview, then unlock full-fleet monitoring, unmasked certificates, and shop dispatch on our monthly plans.
          </p>

          {/* TWO-PATH CUE: /BROKER VS /FLEET */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-left font-mono pt-1">
            <button
              type="button"
              onClick={() => jumpToPersonaAndAudit('broker')}
              className="p-3.5 rounded-xl bg-slate-900/70 hover:bg-slate-900 border border-slate-800 hover:border-cyan-500/60 transition text-left cursor-pointer space-y-2"
            >
              <div className="flex items-center justify-between text-[11px] font-bold text-cyan-400 uppercase">
                <span>/broker — Renewals, BOR Pitches &amp; Underwriting Proof</span>
                <span>Inspect Custody →</span>
              </div>
              <p className="text-xs text-slate-300 leading-snug">
                Catch open recalls before renewal or BOR pitches, prove repair closeout to underwriters, and offset Brokerage Practice ($995/mo) with $100/mo active fleet credits ($0/mo net at 10 fleets).
              </p>
              <div className="pt-1.5 border-t border-slate-800/80 flex items-center gap-1.5 text-[11px] text-sky-300">
                <span className="px-1.5 py-0.5 rounded bg-sky-950 border border-sky-500/50 text-[9px] font-extrabold text-sky-300 uppercase shrink-0">
                  NEW
                </span>
                <span>
                  Drag-and-Drop ACORD 127 PDF &amp; AMS Schedule Importer with 49 CFR 565 VIN Hygiene Audit.
                </span>
              </div>
            </button>

            <button
              type="button"
              onClick={() => jumpToPersonaAndAudit('fleet')}
              className="p-3.5 rounded-xl bg-slate-900/70 hover:bg-slate-900 border border-slate-800 hover:border-emerald-500/60 transition text-left cursor-pointer space-y-1"
            >
              <div className="flex items-center justify-between text-[11px] font-bold text-emerald-400 uppercase">
                <span>/fleet — VIN Recall Tracking &amp; Shop Closeout</span>
                <span>Trace Custody →</span>
              </div>
              <p className="text-xs text-slate-300 leading-snug">
                Eliminate blind spots between recall detection and shop repair closeout from day one using VINs/CSVs—with optional Fleetio syncs and Growth ($495/mo) or Enterprise ($1,450/mo) custody plans.
              </p>
            </button>
          </div>

          {/* STREAMLINED PRIMARY FUNNEL CTAS */}
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2 font-mono text-xs">
            <a
              href="/broker"
              className="px-5 py-2.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold transition shadow-lg shadow-cyan-950"
            >
              Launch /broker Sandbox →
            </a>
            <a
              href="/fleet"
              className="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold transition shadow-lg shadow-emerald-950"
            >
              Launch /fleet Sandbox →
            </a>
            <button
              type="button"
              onClick={() => scrollToPricing(activePersona, 'hero_compare_tiers')}
              className="px-5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-amber-300 border border-amber-500/40 font-bold transition cursor-pointer"
            >
              Compare Plans ($495–$1,450) ↓
            </button>
          </div>
        </div>

        {/* LIVE 5-VIN PREVIEW SCRUB & WATERMARKED PDF GENERATOR CARD */}
        <div
          id="live-vin-audit"
          className="rounded-2xl bg-[#0B101D] border border-cyan-500/40 p-6 shadow-2xl space-y-4 text-left backdrop-blur-xl scroll-mt-24"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse" />
              <span className="text-xs font-bold text-white font-mono uppercase tracking-wider">
                STEP 1: LIVE 5-VIN NHTSA CUSTODY SNAPSHOT &amp; SAMPLE CERTIFICATE PREVIEW
              </span>
            </div>
            <span className="px-3 py-1 rounded-full bg-amber-950/80 border border-amber-500/50 text-[11px] font-mono text-amber-300 font-bold">
              FREE 5-VIN PREVIEW • ACTIVATE FOR UNMASKED PDFS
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
                Paste VINs ({previewCount}/{FREE_SANDBOX_VIN_CAP} Free Preview
                {parsedVins.length > FREE_SANDBOX_VIN_CAP
                  ? ` · ${parsedVins.length} detected`
                  : ''}
                )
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
                onClick={() => setPastedText(SAMPLE_COMMERCIAL_VINS)}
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
                placeholder="Paste commercial VINs (free preview scrubs up to 5 VINs with a sample watermark; activate for full fleet)..."
                value={pastedText}
                onChange={(e) => setPastedText(e.target.value.toUpperCase())}
                disabled={isAuditing}
                className="w-full bg-[#070B14] border border-slate-800 rounded-xl p-3 font-mono text-xs uppercase text-white placeholder-slate-600 focus:outline-none focus:border-[#06B6D4] transition"
              />
              <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2">
                <span className="text-[11px] text-slate-400 font-mono">
                  Checks live federal <strong className="text-cyan-300">NHTSA vPIC &amp; ODI</strong> recall data and generates a watermarked sample preview PDF. <em>Step 1 (Preview):</em> Spot open recalls and see how the custody certificate is structured before committing.
                </span>
                <div className="flex flex-wrap items-center gap-2 self-end sm:self-auto">
                  <button
                    type="button"
                    disabled={isAuditing || (!auditedTasks && parsedVins.length === 0)}
                    onClick={() =>
                      exportLossControlPdf(
                        auditAccountName.trim() || 'Sample Commercial Fleet (25+ Units)',
                        auditedTasks || undefined,
                        auditBrokerName.trim() || undefined,
                        false
                      )
                    }
                    className="px-4 py-2.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-cyan-300 border border-cyan-500/50 font-bold text-xs font-mono rounded-xl transition cursor-pointer whitespace-nowrap"
                  >
                    Preview Sample PDF ↗
                  </button>
                  <button
                    type="submit"
                    disabled={isAuditing || parsedVins.length === 0}
                    className="px-6 py-2.5 bg-emerald-500 hover:bg-emerald-400 disabled:bg-slate-800 disabled:text-slate-600 text-slate-950 font-bold text-xs font-mono rounded-xl transition cursor-pointer whitespace-nowrap shadow-lg shadow-emerald-950"
                  >
                    {isAuditing
                      ? 'QUERYING NHTSA & BUILDING PREVIEW...'
                      : `RUN LIVE NHTSA SCRUB (${previewCount} VIN${previewCount === 1 ? '' : 'S'}) →`}
                  </button>
                </div>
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
                  Supports Fleetio, Samsara, Geotab &amp; DOT .csv/.txt exports (free preview scrubs first 5 VINs)
                </p>
              </label>
            </div>
          )}

          {scanError && (
            <div className="p-3 rounded-xl bg-amber-950/60 border border-amber-500/50 text-amber-200 text-xs font-mono flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <span>{scanError}</span>
              {lockedVinCount > 0 && (
                <button
                  type="button"
                  onClick={() => scrollToPricing(effectiveAuditPersona, 'vin_cap_gate_notice')}
                  className="px-3 py-1.5 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-bold text-[11px] whitespace-nowrap cursor-pointer"
                >
                  Unlock Full Fleet →
                </button>
              )}
            </div>
          )}

          {/* STEP 2 VALUE-TO-CHECKOUT BRIDGE */}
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
                  {auditSummary.totalUnits} Power Unit(s) Previewed
                  {lockedVinCount > 0 ? ` (+${lockedVinCount} locked)` : ''} •{' '}
                  {auditSummary.totalExposure > 0
                    ? `$${auditSummary.totalExposure.toLocaleString()} Open Liability Exposure`
                    : '$0 Open Recall Exposure Identified'}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={workspaceHandoff.href}
                    className="px-3.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-cyan-500/40 font-bold text-xs rounded-lg transition"
                  >
                    {workspaceHandoff.label}
                  </a>
                  <button
                    type="button"
                    onClick={() =>
                      exportLossControlPdf(
                        auditAccountName.trim() || 'Prospective Commercial Fleet',
                        auditedTasks,
                        auditBrokerName.trim() || undefined,
                        false
                      )
                    }
                    className="px-3.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 font-bold text-xs rounded-lg cursor-pointer"
                  >
                    Re-Open Watermarked Sample PDF ↗
                  </button>
                </div>
              </div>

              <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-3 bg-slate-950/90 p-4 rounded-xl border border-emerald-500/40">
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400">
                    STEP 2: CLOSEOUT PROOF &amp; PLAN UPGRADE (WHY UPGRADE)
                  </span>
                  <p className="text-[11px] text-slate-300 mt-0.5">
                    Moving from spot checks to verified repair closeout gives underwriters and safety audits a clean chain of custody—unlocking full rosters, unwatermarked PDFs, and live Fleetio dispatch.
                  </p>
                  <p className="text-sm font-bold text-white mt-0.5">
                    {activeTierRecommendation.tierName}
                  </p>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    {activeTierRecommendation.detail}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => scrollToPricing(effectiveAuditPersona, 'audit_result_view_plans')}
                    className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-cyan-300 font-bold text-xs rounded-lg transition cursor-pointer"
                  >
                    Compare Tiers ↓
                  </button>
                  <button
                    type="button"
                    onClick={() => handleTierCheckout(activeTierRecommendation.targetTier)}
                    className="px-5 py-2.5 bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-extrabold text-xs rounded-lg transition cursor-pointer shadow-lg shadow-emerald-950"
                  >
                    {activeTierRecommendation.targetTier.buttonText}
                  </button>
                </div>
              </div>
            </div>
          )}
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
      </section>

      {/* SECTION 2: HOW THE CUSTODY CHAIN CONNECTS */}
      <section className="py-14 bg-slate-950/80 border-y border-slate-800/80">
        <div className="max-w-6xl mx-auto px-4 sm:px-6">
          <div className="text-center max-w-3xl mx-auto mb-10 space-y-2">
            <span className="text-xs font-mono font-bold tracking-widest text-cyan-400 uppercase">
              HOW THE CUSTODY CHAIN CONNECTS
            </span>
            <h2 className="text-2xl sm:text-3xl font-bold text-white font-mono">
              One Unbroken Recall-to-Closeout Custody Chain
            </h2>
            <p className="text-slate-400 text-xs sm:text-sm leading-relaxed">
              RecallLogic matches active VINs against NHTSA recalls, links exposure and repair closeout across fleet and shop workflows, and packages verified custody proof—whether external telematics and shop tools are connected or not.
            </p>
          </div>

          <div className="grid md:grid-cols-3 gap-5 items-stretch font-mono">
            <div className="p-6 rounded-2xl bg-slate-900/50 border border-slate-800 space-y-3 flex flex-col justify-between">
              <div className="space-y-3">
                <div className="flex items-center justify-between border-b border-slate-800 pb-2.5 gap-2">
                  <span className="text-[11px] font-bold text-slate-300 uppercase">
                    1. VIN &amp; EXPOSURE TRACKING
                  </span>
                  <span className="text-[10px] bg-slate-800 text-slate-300 px-2 py-0.5 rounded whitespace-nowrap">
                    VINs + Optional Telemetry
                  </span>
                </div>
                <h3 className="text-base font-bold text-white">Active VINs &amp; Exposure Signal</h3>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Starts from any VIN roster or NHTSA check and adds mileage or operating context—working immediately without waiting on optional telematics syncs.
                </p>
              </div>
              <div className="pt-2 text-[11px] text-cyan-400">
                ✓ Works standalone from VINs or CSV
              </div>
            </div>

            <div className="p-6 rounded-2xl bg-slate-900/50 border border-slate-800 space-y-3 flex flex-col justify-between">
              <div className="space-y-3">
                <div className="flex items-center justify-between border-b border-slate-800 pb-2.5 gap-2">
                  <span className="text-[11px] font-bold text-slate-300 uppercase">
                    2. REMEDIATION &amp; CLOSEOUT
                  </span>
                  <span className="text-[10px] bg-slate-800 text-slate-300 px-2 py-0.5 rounded whitespace-nowrap">
                    Shop Log · Optional Fleetio
                  </span>
                </div>
                <h3 className="text-base font-bold text-white">Work Orders &amp; Repair Proof</h3>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Routes open recall items into shop remediation and tracks repair completion timestamps—with optional Fleetio workflow sync when desired.
                </p>
              </div>
              <div className="pt-2 text-[11px] text-cyan-400">
                ✓ Tracks open vs. completed repairs
              </div>
            </div>

            <div className="p-6 rounded-2xl bg-gradient-to-b from-cyan-950/50 to-slate-900/90 border border-cyan-500/60 space-y-3 shadow-xl shadow-cyan-950/40 flex flex-col justify-between">
              <div className="space-y-3">
                <div className="flex items-center justify-between border-b border-cyan-800/60 pb-2.5 gap-2">
                  <span className="text-[11px] font-bold text-cyan-400 uppercase">
                    3. CUSTODY &amp; RENEWAL PROOF
                  </span>
                  <span className="text-[10px] bg-cyan-500 text-slate-950 px-2 py-0.5 rounded font-extrabold whitespace-nowrap">
                    RECALLLOGIC
                  </span>
                </div>
                <h3 className="text-base font-bold text-white">Unbroken Audit &amp; Risk Record</h3>
                <p className="text-xs text-slate-200 leading-relaxed">
                  Unifies recall detection, exposure status, repair closeout, and compliance certificates into one verifiable chain for renewals, BORs, and underwriting.
                </p>
              </div>
              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => scrollToPricing('broker', 'custody_chain_card_3')}
                  className="text-[11px] font-bold text-emerald-400 hover:text-emerald-300 underline cursor-pointer"
                >
                  See Plans &amp; Agency Fleet Credits ↓
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* SECTION 3: INTERACTIVE PERSONA TOGGLE TABS (/BROKER VS /FLEET) */}
      <section className="py-14 bg-[#0B0F17]">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-8">
          <div className="text-center space-y-3">
            <span className="text-xs font-mono font-bold text-cyan-400 uppercase tracking-widest">
              CUSTODY &amp; TIER FIT BY ROLE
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
                /broker — Brokers &amp; Renewals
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
                /fleet — Fleet &amp; Safety Operations
              </button>
            </div>
          </div>

          {activePersona === 'broker' ? (
            <div className="p-8 rounded-2xl bg-slate-900/60 border border-slate-800 space-y-6">
              <div className="rounded-xl bg-sky-950/60 border border-sky-400/50 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 font-mono">
                <div className="flex items-start sm:items-center gap-3">
                  <span className="px-2 py-0.5 rounded bg-sky-400 text-slate-950 font-black text-[10px] uppercase tracking-wider shrink-0 mt-0.5 sm:mt-0">
                    NEW FEATURE
                  </span>
                  <p className="text-xs text-sky-100 leading-snug">
                    <strong>Drag-and-Drop ACORD 127 PDF &amp; AMS Schedule Importer</strong> with instant{' '}
                    <span className="text-sky-300 font-bold">49 CFR 565 VIN Hygiene Audit</span> — supports Applied Epic, AMS360, HawkSoft &amp; NowCerts exports.
                  </p>
                </div>
                <a
                  href="/broker"
                  className="px-3.5 py-2 rounded-lg bg-sky-400 hover:bg-sky-300 text-slate-950 font-bold text-xs whitespace-nowrap shrink-0 text-center transition"
                >
                  Try Schedule Importer →
                </a>
              </div>

              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="max-w-2xl space-y-2">
                  <h3 className="text-xl font-bold text-white font-mono">
                    Renewal Defense, BOR Pitches &amp; Underwriting Proof
                  </h3>
                  <p className="text-xs text-slate-400 leading-relaxed font-mono">
                    Show underwriters and commercial accounts which VINs have open recalls versus verified closeout custody across pre-bind reviews, renewals, and BOR pitches—with Brokerage Practice at $995/mo ($100/mo credit per active fleet, $0/mo at 10 fleets).
                  </p>
                </div>
                <div className="flex flex-wrap gap-2 shrink-0">
                  <a
                    href="/broker"
                    className="px-4 py-2.5 bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs font-mono rounded-xl text-center"
                  >
                    Open /broker Workspace →
                  </a>
                  <button
                    type="button"
                    onClick={() => handleTierCheckout(pricingTiers[2])}
                    className="px-4 py-2.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs font-mono rounded-xl text-center cursor-pointer"
                  >
                    Brokerage Plan ($995/mo) →
                  </button>
                </div>
              </div>

              <div className="grid md:grid-cols-3 gap-4 font-mono text-xs">
                <div className="p-4 rounded-xl bg-slate-950 border border-slate-800/80 space-y-2">
                  <div className="text-xs font-bold text-amber-400 uppercase">
                    01 • ACORD 127 &amp; AMS Schedule Import
                  </div>
                  <h4 className="font-bold text-white">Zero Re-Keying + 49 CFR 565 VIN Audit</h4>
                  <p className="text-slate-400 text-[11px] leading-relaxed">
                    Drop raw ACORD 127/129 PDFs or Excel/CSV rosters to catch check-digit typos and scrub open NHTSA recalls before carrier submission.
                  </p>
                </div>
                <div className="p-4 rounded-xl bg-slate-950 border border-slate-800/80 space-y-2">
                  <div className="text-xs font-bold text-emerald-400 uppercase">
                    02 • Underwriting &amp; Rate-Credit Proof
                  </div>
                  <h4 className="font-bold text-white">Documented Closeout for Carriers</h4>
                  <p className="text-slate-400 text-[11px] leading-relaxed">
                    Share co-branded custody certificates and remediation records that support underwriting submissions and rate-credit reviews.
                  </p>
                </div>
                <div className="p-4 rounded-xl bg-slate-950 border border-slate-800/80 space-y-2">
                  <div className="text-xs font-bold text-cyan-400 uppercase">
                    03 • $995/mo + $100 Fleet Credits
                  </div>
                  <h4 className="font-bold text-white">$0/mo Net at 10 Active Fleets</h4>
                  <p className="text-slate-400 text-[11px] leading-relaxed">
                    Brokerage Practice starts at $995/mo with a $100/mo credit per active client fleet—reaching $0/mo net at 10 fleets.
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
                    Keep an unbroken record when a recall is detected, routed to repair, and verified closed—starting immediately from VIN rosters or CSVs without waiting on integrations.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2 shrink-0">
                  <a
                    href="/fleet"
                    className="px-4 py-2.5 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs font-mono rounded-xl text-center"
                  >
                    Open /fleet Workspace →
                  </a>
                  <button
                    type="button"
                    onClick={() => scrollToPricing('fleet', 'fleet_tab_view_plans')}
                    className="px-4 py-2.5 bg-slate-800 hover:bg-slate-700 text-cyan-300 font-bold text-xs font-mono rounded-xl text-center cursor-pointer"
                  >
                    See Fleet Plans ↓
                  </button>
                </div>
              </div>

              <div className="grid md:grid-cols-3 gap-4 font-mono text-xs">
                <div className="p-4 rounded-xl bg-slate-950 border border-slate-800/80 space-y-2">
                  <div className="text-xs font-bold text-cyan-400 uppercase">
                    01 • Instant VIN &amp; CSV Onboarding
                  </div>
                  <h4 className="font-bold text-white">Start Without Integration Delays</h4>
                  <p className="text-slate-400 text-[11px] leading-relaxed">
                    Paste or upload VIN rosters right away to check federal NHTSA recalls and build a custody baseline immediately.
                  </p>
                </div>
                <div className="p-4 rounded-xl bg-slate-950 border border-slate-800/80 space-y-2">
                  <div className="text-xs font-bold text-amber-400 uppercase">
                    02 • Severity &amp; Exposure Triage
                  </div>
                  <h4 className="font-bold text-white">Prioritize Open Liability First</h4>
                  <p className="text-slate-400 text-[11px] leading-relaxed">
                    Surface open safety recalls, days/miles exposed, and shop handoff status so high-priority repairs get closed out fast.
                  </p>
                </div>
                <div className="p-4 rounded-xl bg-slate-950 border border-slate-800/80 space-y-2">
                  <div className="text-xs font-bold text-emerald-400 uppercase">
                    03 • Auditable Closeout History
                  </div>
                  <h4 className="font-bold text-white">Proof Ready for Audits &amp; Renewals</h4>
                  <p className="text-slate-400 text-[11px] leading-relaxed">
                    Maintain clear timestamps from recall match to verified completion for safety audits, brokers, and underwriters.
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* STEP 3: SELF-SERVE PRICING GRID */}
      <section id="pricing" className="relative z-10 py-14 bg-slate-950 border-t border-slate-800/80 scroll-mt-24">
        <div className="max-w-7xl mx-auto px-4 sm:px-6">
          <div className="text-center max-w-2xl mx-auto mb-10 space-y-1.5">
            <h2 className="text-[10px] font-bold text-[#06B6D4] uppercase tracking-widest font-mono">
              Step 3 • Instant Stripe Checkout &amp; Workspace Activation
            </h2>
            <p className="text-xl sm:text-2xl font-extrabold text-white font-mono">
              Choose Your Chain of Custody Plan
            </p>
            <p className="text-xs text-slate-400 font-mono">
              Step 3 (Activate): Pick the tier that matches your workflow—Brokerage Practice ($995/mo, $100/mo credit per active fleet, $0/mo net at 10 fleets) for renewals/BORs, or Growth ($495/mo) / Enterprise ($1,450/mo) for full fleet custody and shop closeout.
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

          <p className="mt-8 text-center text-xs text-slate-400 font-mono">
            Want to see your live VINs or ACORD 127 schedule loaded before activating?{' '}
            <button
              type="button"
              onClick={() => handleOpenBooking('pricing_section_footer')}
              className="text-cyan-400 hover:text-cyan-300 underline font-bold cursor-pointer"
            >
              Book a 10-min live setup walkthrough with Dennis →
            </button>
          </p>
        </div>
      </section>

      {/* STRATEGIC QUOTE BANNER */}
      <section className="py-12 bg-black/60 border-t border-slate-900 text-center px-4">
        <p className="font-mono text-cyan-400 text-sm sm:text-base max-w-3xl mx-auto leading-relaxed">
          &ldquo;One unbroken chain of custody for fleet safety recalls—linking recall detection, active exposure, shop closeout, and underwriting proof.&rdquo;
        </p>
      </section>

      {/* INLINE STRIPE CHECKOUT IDENTITY MODAL */}
      {pendingCheckoutTier && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md font-mono">
          <div className="bg-[#0D1322] border border-cyan-500/40 rounded-2xl p-6 max-w-md w-full shadow-2xl space-y-4">
            <div className="flex justify-between items-center border-b border-slate-800 pb-3">
              <h3 className="text-sm font-bold text-white uppercase">
                Activate {pendingCheckoutTier.name} ({pendingCheckoutTier.price}
                {pendingCheckoutTier.billing ? ` ${pendingCheckoutTier.billing}` : ''})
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
                  : `Continue to Secure Stripe Checkout (${pendingCheckoutTier.price}) →`}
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
                  href={`/broker?company=${encodeURIComponent(
                    brokerageName
                  )}&email=${encodeURIComponent(brokerEmail)}`}
                  className="inline-block px-6 py-2.5 bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-bold rounded-lg transition mt-2"
                >
                  Open /broker Workspace →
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
                      <option value="vin_csv">VIN Roster / CSV Upload (Immediate)</option>
                      <option value="api_webhook">REST API / Webhook Ingestion</option>
                      <option value="fleetio">Optional Fleetio Maintenance Sync</option>
                      <option value="telematics">Optional Telematics Roster Sync</option>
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