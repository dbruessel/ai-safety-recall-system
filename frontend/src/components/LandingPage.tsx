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
import { CustodyChainWrapper } from './CustodyChainWrapper';

const CAMPAIGN_G_ID = 'campaign_g_warm_brokers_pilot';
const BOOKING_URL =
  import.meta.env.VITE_BOOKING_URL ||
  'https://calendar.app.google/vH4ZoHkb7Yev7mQr6';

const SAMPLE_COMMERCIAL_VINS =
  '3AKJHHDR5KSKB7190\n1FTBW2CM5KKA84112\n4V4NC9EHXKN904821';

const SAMPLE_AUDIT_PRESETS: Array<{
  id: 'demo_3' | 'critical_3' | 'cleared_3';
  label: string;
  vins: string;
  account: string;
}> = [
  {
    id: 'demo_3',
    label: '3-VIN Demo Fleet',
    vins: SAMPLE_COMMERCIAL_VINS,
    account: 'Vanguard Freight Lines (Demo)',
  },
  {
    id: 'critical_3',
    label: 'Steering & Brake Focus',
    vins: '3AKJHHDR5KSKB7190\n1XKAD49X6KJ219843\n3HSDJAPR9KN741205',
    account: 'Apex Heavy Haul (Demo)',
  },
  {
    id: 'cleared_3',
    label: 'Cleared Baseline',
    vins: '4V4NC9EHXKN904821\n1FTBW2CM5KKA84112\n1FUJGLDR5KLBC9912',
    account: 'Greenway Carriers (Demo)',
  },
];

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

const sanitizeInboundQueryValue = (raw?: string | null): string => {
  if (!raw) return '';
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    decoded = raw;
  }
  return decoded
    .replace(/\]\(https?:.*$/i, '')
    .replace(/[\]\)]+$/g, '')
    .trim();
};

const isValidResolvedEmail = (val?: string | null): boolean => {
  const clean = (val || '').trim().toLowerCase();
  if (!clean || !clean.includes('@')) return false;
  if (clean.includes('{{') || clean.includes('}}') || clean.includes('{') || clean.includes('}')) {
    return false;
  }
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean);
};

const isValidResolvedCompany = (val?: string | null): boolean => {
  const clean = (val || '').trim();
  if (!clean) return false;
  if (clean.includes('{{') || clean.includes('}}') || clean.includes('{') || clean.includes('}')) {
    return false;
  }
  const lower = clean.toLowerCase();
  if (lower === 'undefined' || lower === 'null' || lower === 'company' || lower === 'email') {
    return false;
  }
  return true;
};

const parseCleanSearchParams = (): URLSearchParams => {
  const normalized = (window.location.search || '')
    .replace(/&;+/g, '&')
    .replace(/^\?&;+/, '?')
    .replace(/\]\(https?:.*$/i, '');
  const params = new URLSearchParams(normalized);
  const entries = Array.from(params.entries());
  for (const [k, v] of entries) {
    if (k.startsWith(';')) {
      const cleanKey = k.replace(/^;+/, '');
      if (cleanKey && !params.get(cleanKey)) {
        params.set(cleanKey, v);
      }
    }
  }
  return params;
};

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
    isCampaignG: isPilotParam || utmCampaign.toLowerCase() === CAMPAIGN_G_ID,
  };
}

export const LandingPage: React.FC<LandingPageProps> = ({
  onSignIn,
  onSelectTier,
  totalGlobalRecalls,
}) => {
  const [realRecallCount, setRealRecallCount] = useState<number>(totalGlobalRecalls || 30381);

  const [tickerState, setTickerState] = useState<number>(0);
  const [showMacroTooltip, setShowMacroTooltip] = useState<boolean>(false);

  const [isBrokerModalOpen, setIsBrokerModalOpen] = useState<boolean>(false);
  const [brokerEmail, setBrokerEmail] = useState<string>('');
  const [brokerageName, setBrokerageName] = useState<string>('');
  const [portfolioSize, setPortfolioSize] = useState<string>('10-50');
  const [isSubmittingBrokerLead, setIsSubmittingBrokerLead] = useState<boolean>(false);
  const [brokerLeadSuccess, setBrokerLeadSuccess] = useState<boolean>(false);
  const [brokerLeadError, setBrokerLeadError] = useState<string>('');

  const [isAuthModalOpen, setIsAuthModalOpen] = useState<boolean>(false);
  const [authMode, setAuthMode] = useState<'signin' | 'claim'>('claim');
  const [selectedTier] = useState<'growth' | 'enterprise' | 'broker'>('enterprise');
  const [email, setEmail] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [companyName, setCompanyName] = useState<string>('');
  const [selectedFeed, setSelectedFeed] = useState<string>('api_webhook');
  const [authError, setAuthError] = useState<string>('');
  const [isSubmittingAuth, setIsSubmittingAuth] = useState<boolean>(false);

  const [pendingCheckoutTier, setPendingCheckoutTier] = useState<PricingTier | null>(null);
  const [isRedirectingStripe, setIsRedirectingStripe] = useState<boolean>(false);

  const [activePersona, setActivePersona] = useState<'broker' | 'fleet'>('fleet');
  const [hasUserRunScrub, setHasUserRunScrub] = useState<boolean>(false);

  const [estimatorUnits, setEstimatorUnits] = useState<number>(120);
  const [estimatorOpenRecalls, setEstimatorOpenRecalls] = useState<number>(14);
  const [estimatorSyncMode, setEstimatorSyncMode] = useState<'csv' | 'fleetio' | 'samsara'>('fleetio');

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
  const previewCount = Math.min(parsedVins.length, FREE_SANDBOX_VIN_CAP);

  useEffect(() => {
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

    const fallbackParams = parseCleanSearchParams();

    const urlCampaign = sanitizeInboundQueryValue(
      fallbackParams.get('utm_campaign') || fallbackParams.get('campaign') || ''
    );
    const urlSource = sanitizeInboundQueryValue(fallbackParams.get('utm_source') || '');
    const urlMedium = sanitizeInboundQueryValue(fallbackParams.get('utm_medium') || '');
    const urlBroker = sanitizeInboundQueryValue(
      fallbackParams.get('broker_name') || fallbackParams.get('broker') || ''
    );
    const urlFleet = sanitizeInboundQueryValue(
      fallbackParams.get('fleet') || fallbackParams.get('org') || ''
    );

    if (isValidResolvedCompany(urlCampaign)) {
      sessionStorage.setItem('rl_utm_campaign', urlCampaign);
    }
    if (isValidResolvedCompany(urlSource)) {
      sessionStorage.setItem('rl_utm_source', urlSource);
    }
    if (isValidResolvedCompany(urlMedium)) {
      sessionStorage.setItem('rl_utm_medium', urlMedium);
    }
    if (isValidResolvedCompany(urlBroker)) {
      sessionStorage.setItem('rl_referring_broker', urlBroker);
      sessionStorage.setItem('broker_name', urlBroker);
      setAuditBrokerName(urlBroker);
      setActivePersona('broker');
    }
    if (isValidResolvedCompany(urlFleet)) {
      setAuditAccountName(urlFleet);
      setCompanyName(urlFleet);
      if (!isValidResolvedCompany(urlBroker)) {
        setActivePersona('fleet');
      }
    }

    const fallbackEmail = sanitizeInboundQueryValue(
      fallbackParams.get('email') || ''
    ).toLowerCase();
    const fallbackCompany = sanitizeInboundQueryValue(
      fallbackParams.get('company') || ''
    );

    if (isValidResolvedEmail(fallbackEmail)) {
      setBrokerEmail(fallbackEmail);
      setEmail(fallbackEmail);
      sessionStorage.setItem('rl_prospect_email', fallbackEmail);
    }
    if (isValidResolvedCompany(fallbackCompany)) {
      setBrokerageName(fallbackCompany);
      setCompanyName(fallbackCompany);
      sessionStorage.setItem('rl_prospect_company', fallbackCompany);
      if (!isValidResolvedCompany(urlBroker)) {
        setAuditBrokerName(fallbackCompany);
      }
    }

    captureOutboundLead('landing', 'Landing Page Click').then(
      ({ email: capturedEmail, company: capturedCompany }) => {
        const cleanEmail = sanitizeInboundQueryValue(capturedEmail).toLowerCase();
        const cleanCompany = sanitizeInboundQueryValue(capturedCompany);

        if (isValidResolvedEmail(cleanEmail)) {
          setBrokerEmail(cleanEmail);
          setEmail(cleanEmail);
          sessionStorage.setItem('rl_prospect_email', cleanEmail);
        }
        if (isValidResolvedCompany(cleanCompany)) {
          setBrokerageName(cleanCompany);
          setCompanyName(cleanCompany);
          sessionStorage.setItem('rl_prospect_company', cleanCompany);
          setAuditBrokerName((prev) => prev || cleanCompany);
        }
      }
    );

    if (fallbackParams.get('checkout') === 'success') {
      const successTier = fallbackParams.get('tier') || 'unknown';
      void trackAction('landing', 'checkout_completed', {
        is_high_intent: true,
        plan_id: successTier,
        persona: activePersona,
        checkout_status: 'success',
      });
    }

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

  const handleOpenBooking = (source: string) => {
    trackEvent({
      event: 'book_demo_clicked',
      portal: 'landing',
      metadata: { is_high_intent: true, source, cta_location: source, persona: activePersona },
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

  const jumpToPersonaAndAudit = (persona: 'broker' | 'fleet', source = 'lane_audit_jump') => {
    setActivePersona(persona);
    void trackAction('landing', 'landing_lane_selected', {
      lane: persona,
      target_portal: persona === 'broker' ? '/broker' : '/fleet',
      source,
      cta_location: source,
    });
    document.getElementById('live-vin-audit')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const scrollToPricing = (personaContext: 'broker' | 'fleet', source: string) => {
    setActivePersona(personaContext);
    trackEvent({
      event: 'pricing_section_jumped',
      portal: 'landing',
      metadata: { persona: personaContext, source, cta_location: source },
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
      setScanError(
        `No valid 17-character VINs found. Paste or upload up to ${FREE_SANDBOX_VIN_CAP} VINs for a free preview.`
      );
      return;
    }

    const vinsToAudit = uniqueVins.slice(0, FREE_SANDBOX_VIN_CAP);
    const truncated = Math.max(0, uniqueVins.length - vinsToAudit.length);

    if (auditAccountName.trim() && !auditBrokerName.trim()) {
      setActivePersona('fleet');
    } else if (auditBrokerName.trim() && !auditAccountName.trim()) {
      setActivePersona('broker');
    }

    setHasUserRunScrub(true);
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
          `Free preview audited the first ${FREE_SANDBOX_VIN_CAP} of ${uniqueVins.length} VINs (sample watermark applied). Activate a plan below to audit all ${uniqueVins.length} VINs and unlock unwatermarked Underwriter PDFs.`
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

  const handleLoadPresetAndAudit = (preset: (typeof SAMPLE_AUDIT_PRESETS)[number]) => {
    setIngestMode('paste');
    setPastedText(preset.vins);
    if (!auditAccountName.trim()) {
      setAuditAccountName(preset.account);
    }
    void trackAction('landing', 'sample_audit_preset_loaded', {
      preset_id: preset.id,
      persona: activePersona,
    });
    void runLiveVinBatchAudit(preset.vins, false);
  };

  const handlePasteSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!pastedText.trim()) {
      setScanError(`Please paste up to ${FREE_SANDBOX_VIN_CAP} 17-character VINs for a free preview.`);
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

  const handleTierCheckout = async (tier: PricingTier, ctaLocation = 'pricing_card') => {
    const activeAttr = getActiveCampaignAttribution();
    const effectivePrice = tier.price;

    void trackAction('landing', 'plan_tier_selected', {
      is_high_intent: true,
      plan_id: tier.backendTierId || tier.id,
      ui_plan_id: tier.id,
      plan_name: tier.name,
      price: effectivePrice,
      persona: activePersona,
      cta_location: ctaLocation,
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
        cta_location: ctaLocation,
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
      subtitle: 'Core 4-link custody & Fleetio shop closeouts for single-hub commercial fleets.',
      price: '$495',
      billing: '/ mo',
      badge: 'CHAIN OF CUSTODY',
      color: 'border-slate-800 bg-slate-900/50',
      buttonText: 'Activate Growth Fleet ($495/mo)',
      buttonStyle: 'bg-slate-800 text-slate-200 hover:bg-slate-700 font-bold',
      features: [
        'Up to 100 Monitored Power Units',
        'Continuous NHTSA VIN watchdog',
        'CSV/roster + Fleetio 2-way WO sync (Live)',
        'Exposure aging alerts & custody state log',
        'Certified closeout PDF packets',
      ],
    },
    {
      id: 'enterprise',
      backendTierId: 'enterprise',
      stripePriceId: import.meta.env.VITE_STRIPE_PRICE_PRO || '',
      name: 'Enterprise Fleet',
      subtitle: 'Multi-terminal custody, carrier evidence locker, and priority telematics rollout.',
      price: '$1,450',
      billing: '/ mo',
      badge: 'MOST POPULAR',
      badgeStyle: 'bg-[#06B6D4] text-slate-950',
      popular: true,
      color:
        'border-[#06B6D4] bg-gradient-to-b from-[#06B6D4]/10 to-slate-900/80 shadow-[0_0_30px_rgba(6,182,212,0.15)]',
      buttonText: 'Activate Enterprise Fleet ($1,450/mo)',
      buttonStyle: 'bg-[#06B6D4] text-slate-950 hover:bg-cyan-400 font-bold',
      features: [
        'Up to 250 Monitored Power Units',
        'Fleetio 2-way WO sync + priority Samsara & Geotab rollout',
        'Post-notice mileage & closeout timelines',
        'Co-branded underwriter PDF certificates',
        'Shareable carrier evidence locker URL',
      ],
    },
    {
      id: 'broker',
      backendTierId: 'broker',
      stripePriceId: import.meta.env.VITE_STRIPE_PRICE_BROKER || '',
      name: 'Brokerage Practice',
      subtitle: 'BOR pitches, 90/60/30-day renewals, and underwriter submission packets.',
      price: '$995',
      billing: '/ mo',
      badge: 'AGENCY PARTNER',
      badgeStyle: 'bg-amber-500 text-slate-950',
      popular: true,
      incentiveCallout: 'Credits up to 5 fleets (max $500/mo) — 10+ active fleets graduate to Custom Brokerage',
      color: 'border-amber-500/40 bg-gradient-to-b from-amber-500/10 to-slate-900/80',
      buttonText: 'Activate Brokerage Practice ($995/mo)',
      buttonStyle: 'bg-amber-500 text-slate-950 hover:bg-amber-400 font-bold',
      features: [
        '10 client workspaces + BOR teaser generator',
        'ACORD 127 & mid-term diff schedule import',
        '90 / 60 / 30-day renewal escalation radar',
        'Co-branded agency portal & underwriter packets',
        'Unlimited producer / account manager seats',
      ],
    },
    {
      id: 'custom_enterprise',
      stripePriceId: '',
      name: 'National Enterprise',
      subtitle: 'Multi-fleet governance built to survive a claim, renewal, or audit at scale.',
      price: 'Custom',
      billing: '',
      badge: 'CUSTOM SLA',
      badgeStyle: 'bg-purple-500 text-white',
      popular: true,
      color: 'border-purple-500/50 bg-gradient-to-b from-purple-950/30 to-slate-900/80',
      buttonText: 'Book Enterprise Walkthrough →',
      buttonStyle: 'bg-purple-600 text-white hover:bg-purple-500 font-bold',
      features: [
        '10+ broker-referred fleets (graduation) / 500+ units',
        'Custom Fleetio, Samsara & Geotab pipelines',
        'Dedicated loss-control & custody reporting',
        'Custom domain & carrier views',
        'SOC2-aligned controls & custom MSA/SLA',
      ],
    },
  ];

  const estimatorOutput = React.useMemo(() => {
    const effectiveOpen = Math.min(estimatorOpenRecalls, estimatorUnits);
    const grossExposure = effectiveOpen * 250000;
    const syncMultiplier =
      estimatorSyncMode === 'fleetio' ? 0.65 : estimatorSyncMode === 'samsara' ? 0.6 : 0.78;
    const projectedResidualExposure = Math.round(grossExposure * syncMultiplier);

    if (activePersona === 'broker') {
      const activeFleets = Math.max(1, Math.round(estimatorUnits / 50));
      const creditedFleetsCapped = Math.min(5, activeFleets);
      const netBrokerMonthly = Math.max(495, 995 - creditedFleetsCapped * 100);
      const isCustomGraduation = activeFleets >= 10 || estimatorUnits >= 500;
      const recTier = isCustomGraduation ? pricingTiers[3] : pricingTiers[2];
      return {
        grossExposure,
        projectedResidualExposure,
        recommendedTier: recTier,
        ctaLabel:
          isCustomGraduation
            ? 'Request Custom Brokerage →'
            : 'Activate Brokerage Practice →',
        summaryLabel:
          isCustomGraduation
            ? `Graduation Trigger (${activeFleets} est. fleets) → Custom Brokerage Tier`
            : `Brokerage Practice ($${netBrokerMonthly}/mo est. · capped at 5 credited fleets; 10+ → Custom)`
      };
    }

    if (estimatorUnits <= 100) {
      return {
        grossExposure,
        projectedResidualExposure,
        recommendedTier: pricingTiers[0],
        ctaLabel: 'Activate Growth Fleet ($495/mo) →',
        summaryLabel: 'Recommended: Growth Fleet ($495/mo · ≤100 units)',
      };
    }
    if (estimatorUnits <= 250) {
      return {
        grossExposure,
        projectedResidualExposure,
        recommendedTier: pricingTiers[1],
        ctaLabel: 'Activate Enterprise Fleet ($1,450/mo) →',
        summaryLabel: 'Recommended: Enterprise Fleet ($1,450/mo · ≤250 units)',
      };
    }
    return {
      grossExposure,
      projectedResidualExposure,
      recommendedTier: pricingTiers[3],
      ctaLabel: 'Book Enterprise Walkthrough →',
      summaryLabel: 'Recommended: National Enterprise (Custom SLA · 250+ units)',
    };
  }, [activePersona, estimatorUnits, estimatorOpenRecalls, estimatorSyncMode, pricingTiers]);

  const activeTierRecommendation =
    effectiveAuditPersona === 'broker'
      ? {
          tierName: 'Brokerage Practice ($995/mo · 10+ active fleets graduate to Custom Brokerage)',
          ctaText: 'Activate Brokerage Practice ($995/mo)',
          detail:
            'Unlocks ACORD 127 schedule imports, 90/60/30-day renewal escalations, and unwatermarked Underwriter Submission Packets.',
          targetTier: pricingTiers[2],
        }
      : {
          tierName: 'Growth Fleet ($495/mo) & Enterprise Fleet ($1,450/mo)',
          ctaText:
            estimatorUnits <= 100
              ? 'Activate Growth Fleet ($495/mo)'
              : 'Activate Enterprise Fleet ($1,450/mo)',
          detail:
            'Unlocks Fleetio 2-way work-order closeouts today, unmasked custody PDFs, and upcoming Samsara & Geotab odometer/DVIR sync.',
          targetTier: estimatorUnits <= 100 ? pricingTiers[0] : pricingTiers[1],
        };

  return (
    <div className="min-h-screen bg-[#0B0F17] text-slate-100 font-sans selection:bg-[#06B6D4] selection:text-black overflow-x-clip relative">
      <div className="fixed inset-0 pointer-events-none z-0">
        <div className="absolute top-0 left-1/2 -translate-x-1/2 w-[1000px] h-[350px] bg-gradient-to-b from-[#06B6D4]/10 via-[#EF4444]/5 to-transparent blur-3xl opacity-60" />
      </div>

      <StickyActivateBanner
        portal="landing"
        companyName={companyName || brokerageName || auditAccountName}
        isPilotOffer={attribution.isCampaignG}
        exposedCount={hasUserRunScrub ? auditSummary?.openUnits || 0 : 0}
        onActivateClick={() => scrollToPricing(activePersona, 'sticky_top_bar')}
      />

      <nav className="border-b border-slate-800/80 bg-[#0B0F17]/90 backdrop-blur-md sticky top-12 sm:top-[44px] z-40 px-4 sm:px-8 py-2.5">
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
                      Underwriting Exposure Benchmark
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

      {/* HERO + ABOVE-THE-FOLD 4-LINK CHAIN OF CUSTODY & INTEGRATION ROADMAP */}
      <section className="relative z-10 pt-7 pb-6 px-4 max-w-6xl mx-auto space-y-6">
        <div className="text-center space-y-3 max-w-4xl mx-auto">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-cyan-950/80 border border-cyan-800/80 text-[11px] font-mono text-cyan-300 font-bold uppercase tracking-wider">
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
            Single Chain of Custody · Federal NHTSA Notice → Verified Shop Closeout
          </div>

          <h1 className="text-2xl sm:text-4xl font-extrabold text-white font-mono tracking-tight leading-tight">
            RecallLogic proves whether a commercial fleet can survive a claim, renewal, or audit.
          </h1>

          <p className="text-sm text-slate-300 max-w-3xl mx-auto leading-relaxed">
            Built for <strong className="text-cyan-300">Commercial Auto Brokers</strong> defending renewals &amp; BORs and <strong className="text-emerald-300">Fleet Safety &amp; Maintenance Teams</strong> closing recalls—live with CSV rosters &amp; <strong className="text-white">Fleetio 2-way work orders</strong> today, with <strong className="text-white">Samsara &amp; Geotab</strong> odometer, DVIR, and fault sync rolling out next.
          </p>

          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1 font-mono text-xs">
            <a
              href="/broker"
              onClick={() =>
                void trackAction('landing', 'landing_lane_selected', {
                  lane: 'broker',
                  target_portal: '/broker',
                  source: 'hero_open_broker',
                })
              }
              className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold cursor-pointer transition"
            >
              Explore /broker Workspace →
            </a>
            <a
              href="/fleet"
              onClick={() =>
                void trackAction('landing', 'landing_lane_selected', {
                  lane: 'fleet',
                  target_portal: '/fleet',
                  source: 'hero_open_fleet',
                })
              }
              className="px-4 py-2.5 rounded-xl bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-extrabold cursor-pointer transition"
            >
              Explore /fleet Workspace →
            </a>
            <button
              type="button"
              onClick={() => jumpToPersonaAndAudit(activePersona, 'hero_test_3_vins')}
              className="px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-cyan-300 border border-cyan-500/40 font-bold cursor-pointer transition"
            >
              Test 3-VIN Live Scrub ↓
            </button>
          </div>
        </div>

        {/* ABOVE-THE-FOLD 4-LINK CHAIN OF CUSTODY EXPLAINER */}
        <div className="rounded-2xl bg-[#070D19] border border-cyan-500/40 p-5 space-y-4 shadow-xl font-mono">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2 border-b border-slate-800/90 pb-3">
            <div>
              <span className="text-[10px] font-bold uppercase tracking-widest text-cyan-400">
                What RecallLogic Is · The 4-Link Defensibility Chain
              </span>
              <h2 className="text-sm sm:text-base font-extrabold text-white mt-0.5">
                One Append-Only Record From Recall Detection to Underwriter-Ready Closeout Proof
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[10px] shrink-0">
              <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/40 font-bold uppercase">
                Live Today: NHTSA + CSV + Fleetio 2-Way WOs
              </span>
              <span className="px-2 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/40 font-bold uppercase">
                Upcoming: Samsara &amp; Geotab Sync
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-[11px]">
            <div className="rounded-xl bg-slate-950/90 border border-emerald-500/35 p-3.5 space-y-1.5">
              <div className="flex items-center justify-between gap-1">
                <span className="text-cyan-300 font-bold">01 · Notice</span>
                <span className="text-[9px] px-1.5 py-0.5 rounded bg-emerald-950 text-emerald-300 border border-emerald-800 font-bold">
                  NHTSA LIVE
                </span>
              </div>
              <p className="text-slate-300 leading-snug">
                Matches federal NHTSA campaigns, components, and issue dates against ACORD 127 schedules or fleet VINs.
              </p>
            </div>

            <div className="rounded-xl bg-slate-950/90 border border-slate-800 p-3.5 space-y-1.5">
              <div className="flex items-center justify-between gap-1">
                <span className="text-cyan-300 font-bold">02 · Exposure</span>
                <span className="text-[9px] px-1.5 py-0.5 rounded bg-sky-950 text-sky-300 border border-sky-800 font-bold">
                  CSV / UPCOMING
                </span>
              </div>
              <p className="text-slate-300 leading-snug">
                Tracks baseline odometer &amp; post-notice miles today; automated Samsara &amp; Geotab meter sync rolling out next.
              </p>
            </div>

            <div className="rounded-xl bg-slate-950/90 border border-slate-800 p-3.5 space-y-1.5">
              <div className="flex items-center justify-between gap-1">
                <span className="text-cyan-300 font-bold">03 · Field Context</span>
                <span className="text-[9px] px-1.5 py-0.5 rounded bg-cyan-950 text-cyan-300 border border-cyan-800 font-bold">
                  UPCOMING
                </span>
              </div>
              <p className="text-slate-300 leading-snug">
                Pairs DVIR defect reports &amp; fault codes from Samsara/Geotab—or logs a no-fault operating window attestation.
              </p>
            </div>

            <div className="rounded-xl bg-slate-950/90 border border-emerald-500/35 p-3.5 space-y-1.5">
              <div className="flex items-center justify-between gap-1">
                <span className="text-emerald-300 font-bold">04 · Closeout</span>
                <span className="text-[9px] px-1.5 py-0.5 rounded bg-emerald-950 text-emerald-300 border border-emerald-800 font-bold">
                  FLEETIO LIVE
                </span>
              </div>
              <p className="text-slate-300 leading-snug">
                Syncs Fleetio shop work-order completion &amp; closeout meter proof into carrier-ready PDF submission packets.
              </p>
            </div>
          </div>
        </div>

        {/* TWO DEDICATED AUDIENCE DOORS: /BROKER VS /FLEET */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-left font-mono">
          <div className="rounded-2xl bg-slate-900/80 border border-amber-500/40 p-5 flex flex-col justify-between space-y-3">
            <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
              <div>
                <span className="text-[10px] font-bold uppercase tracking-widest text-amber-300">
                  /BROKER · RENEWALS, BORs &amp; SUBMISSIONS
                </span>
                <h2 className="text-lg font-extrabold text-white">
                  Commercial Auto Brokers
                </h2>
              </div>
              <a
                href="/broker"
                onClick={() =>
                  void trackAction('landing', 'landing_lane_selected', {
                    lane: 'broker',
                    target_portal: '/broker',
                    source: 'broker_lane_header_cta',
                    cta_location: 'broker_lane_header',
                  })
                }
                className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs whitespace-nowrap"
              >
                Open /broker →
              </a>
            </div>
            <div className="grid grid-cols-2 gap-2 text-[11px]">
              <div className="rounded-lg border border-rose-500/25 bg-rose-950/15 p-2.5 text-slate-300">
                <div className="text-[10px] font-bold uppercase text-rose-300 mb-1">Without</div>
                Late renewal surprises, manual ACORD 127 sorting &amp; missing closeout dates.
              </div>
              <div className="rounded-lg border border-emerald-400/30 bg-emerald-950/15 p-2.5 text-slate-100">
                <div className="text-[10px] font-bold uppercase text-emerald-300 mb-1">With</div>
                BOR teasers, 90/60/30d escalation radar &amp; Custom graduation at 10+ active fleets.
              </div>
            </div>
            <div className="flex items-center justify-between gap-2 text-xs pt-1">
              <button
                type="button"
                onClick={() => jumpToPersonaAndAudit('broker', 'broker_lane_test_vins')}
                className="text-amber-300 hover:text-amber-200 font-bold underline cursor-pointer"
              >
                Test Broker 3-VIN Scrub ↓
              </button>
              <button
                type="button"
                onClick={() => handleTierCheckout(pricingTiers[2], 'broker_lane_cta')}
                className="px-3.5 py-1.5 rounded-lg bg-slate-950 hover:bg-slate-800 text-amber-300 border border-amber-500/50 font-bold cursor-pointer"
              >
                Brokerage Practice ($995/mo) →
              </button>
            </div>
          </div>

          <div className="rounded-2xl bg-slate-900/80 border border-emerald-500/40 p-5 flex flex-col justify-between space-y-3">
            <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
              <div>
                <span className="text-[10px] font-bold uppercase tracking-widest text-emerald-400">
                  /FLEET · SHOP DISPATCH &amp; AUDIT DEFENSE
                </span>
                <h2 className="text-lg font-extrabold text-white">
                  Fleets &amp; Maintenance Teams
                </h2>
              </div>
              <a
                href="/fleet"
                onClick={() =>
                  void trackAction('landing', 'landing_lane_selected', {
                    lane: 'fleet',
                    target_portal: '/fleet',
                    source: 'fleet_lane_header_cta',
                    cta_location: 'fleet_lane_header',
                  })
                }
                className="px-3 py-1.5 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-bold text-xs whitespace-nowrap"
              >
                Open /fleet →
              </a>
            </div>
            <div className="grid grid-cols-2 gap-2 text-[11px]">
              <div className="rounded-lg border border-rose-500/25 bg-rose-950/15 p-2.5 text-slate-300">
                <div className="text-[10px] font-bold uppercase text-rose-300 mb-1">Without</div>
                Paper recall notices disconnected from shop WOs &amp; post-notice miles.
              </div>
              <div className="rounded-lg border border-emerald-400/30 bg-emerald-950/15 p-2.5 text-slate-100">
                <div className="text-[10px] font-bold uppercase text-emerald-300 mb-1">With</div>
                2-way Fleetio WO closeouts today + Samsara/Geotab sync rolling out next.
              </div>
            </div>
            <div className="flex items-center justify-between gap-2 text-xs pt-1">
              <button
                type="button"
                onClick={() => jumpToPersonaAndAudit('fleet', 'fleet_lane_test_vins')}
                className="text-emerald-400 hover:text-emerald-300 font-bold underline cursor-pointer"
              >
                Test Fleet 3-VIN Scrub ↓
              </button>
              <button
                type="button"
                onClick={() => handleTierCheckout(pricingTiers[0], 'fleet_lane_cta')}
                className="px-3.5 py-1.5 rounded-lg bg-slate-950 hover:bg-slate-800 text-emerald-300 border border-emerald-500/50 font-bold cursor-pointer"
              >
                Fleet Plans (From $495/mo) →
              </button>
            </div>
          </div>
        </div>

        {/* PERSONA-AWARE EXPOSURE & PLAN ESTIMATOR */}
        <div className="rounded-2xl bg-[#0B101D] border border-slate-800 p-4 font-mono text-xs space-y-3">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2 border-b border-slate-800/80 pb-2.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="text-[10px] font-bold uppercase tracking-widest text-cyan-400">
                Interactive Plan &amp; Exposure Estimator
              </span>
              <div className="inline-flex rounded-lg bg-slate-950 border border-slate-800 p-0.5 text-[10px]">
                <button
                  type="button"
                  onClick={() => setActivePersona('fleet')}
                  className={`px-2.5 py-1 rounded-md cursor-pointer transition ${
                    activePersona === 'fleet'
                      ? 'bg-emerald-400 text-slate-950 font-extrabold'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  For Fleets
                </button>
                <button
                  type="button"
                  onClick={() => setActivePersona('broker')}
                  className={`px-2.5 py-1 rounded-md cursor-pointer transition ${
                    activePersona === 'broker'
                      ? 'bg-amber-500 text-slate-950 font-extrabold'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  For Brokers
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-[10px] shrink-0">
              {(
                [
                  ['csv', 'CSV Roster (Live) · -22% est.', 'Baseline VIN & meter upload'],
                  ['fleetio', 'Fleetio 2-Way WO (Live) · -35% est.', 'Live shop work-order closeout sync'],
                  ['samsara', 'Samsara & Geotab (Upcoming) · -40% est.', 'Automated odometer, DVIR & fault sync'],
                ] as const
              ).map(([mode, label, title]) => (
                <button
                  key={mode}
                  type="button"
                  title={title}
                  onClick={() => {
                    setEstimatorSyncMode(mode);
                    void trackAction('landing', 'pricing_calculator_interacted', {
                      control: 'hero_sync_mode',
                      sync_mode: mode,
                    });
                  }}
                  className={`px-2.5 py-1 rounded-lg border cursor-pointer transition ${
                    estimatorSyncMode === mode
                      ? 'border-emerald-400 bg-emerald-950/70 text-emerald-200 font-bold'
                      : 'border-slate-800 bg-slate-950 text-slate-400 hover:text-white'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-center">
            <div className="lg:col-span-3 space-y-1.5">
              <div className="flex justify-between">
                <label htmlFor="hero-units" className="text-slate-400 font-bold">
                  {activePersona === 'broker' ? 'Managed Book VINs' : 'Fleet Size'}
                </label>
                <span className="text-cyan-300 font-extrabold">
                  {activePersona === 'broker'
                    ? `${estimatorUnits} VINs (~${Math.max(1, Math.round(estimatorUnits / 50))} fleets)`
                    : `${estimatorUnits} units`}
                </span>
              </div>
              <input
                id="hero-units"
                type="range"
                min={25}
                max={1000}
                step={25}
                value={estimatorUnits}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setEstimatorUnits(val);
                  void trackAction('landing', 'pricing_calculator_interacted', {
                    control: 'hero_units',
                    units: val,
                  });
                }}
                className="w-full accent-cyan-400 cursor-pointer"
              />
            </div>

            <div className="lg:col-span-3 space-y-1.5">
              <div className="flex justify-between items-center gap-2">
                <label htmlFor="hero-recalls" className="text-slate-400 font-bold">
                  Open Recall Units
                </label>
                <span className="text-rose-300 font-extrabold">
                  {Math.min(estimatorOpenRecalls, estimatorUnits)} units
                </span>
              </div>
              <input
                id="hero-recalls"
                type="range"
                min={0}
                max={100}
                step={1}
                value={estimatorOpenRecalls}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setEstimatorOpenRecalls(val);
                  void trackAction('landing', 'pricing_calculator_interacted', {
                    control: 'hero_recalls',
                    open_recalls: val,
                  });
                }}
                className="w-full accent-rose-400 cursor-pointer"
              />
            </div>

            <div className="lg:col-span-6 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 bg-slate-950/90 border border-slate-800 rounded-xl px-4 py-3">
              <div className="min-w-0 space-y-0.5">
                <div className="text-[10px] text-slate-400">
                  Modeled Benchmark ($250k/open unit):{' '}
                  <span className="text-emerald-400 font-bold">
                    ${estimatorOutput.projectedResidualExposure.toLocaleString()}
                  </span>{' '}
                  –{' '}
                  <span className="text-amber-300 font-bold">
                    ${estimatorOutput.grossExposure.toLocaleString()}
                  </span>
                </div>
                <div className="text-[11px] text-cyan-300 font-bold leading-snug">
                  {estimatorOutput.summaryLabel}
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleTierCheckout(estimatorOutput.recommendedTier, 'estimator_cta')}
                className={`px-4 py-2.5 rounded-lg font-extrabold text-xs cursor-pointer whitespace-nowrap shrink-0 ${
                  activePersona === 'broker'
                    ? 'bg-amber-500 hover:bg-amber-400 text-slate-950'
                    : 'bg-emerald-400 hover:bg-emerald-300 text-slate-950'
                }`}
              >
                {estimatorOutput.ctaLabel}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-2 pt-1 text-[10px] text-slate-400">
            <div
              className={`rounded-lg border px-3 py-2 ${
                estimatorSyncMode === 'csv'
                  ? 'border-emerald-500/50 bg-emerald-950/20 text-slate-200'
                  : 'border-slate-800/80 bg-slate-950/50'
              }`}
            >
              <strong className="text-white">CSV / ACORD 127 (Live):</strong> Immediate NHTSA VIN scrub &amp; baseline meter ingest (-22% est. residual).
            </div>
            <div
              className={`rounded-lg border px-3 py-2 ${
                estimatorSyncMode === 'fleetio'
                  ? 'border-emerald-500/50 bg-emerald-950/20 text-slate-200'
                  : 'border-slate-800/80 bg-slate-950/50'
              }`}
            >
              <strong className="text-cyan-300">Fleetio 2-Way Sync (Live):</strong> Routes recalls to shop work orders &amp; verifies completion (-35% est. residual).
            </div>
            <div
              className={`rounded-lg border px-3 py-2 ${
                estimatorSyncMode === 'samsara'
                  ? 'border-emerald-500/50 bg-emerald-950/20 text-slate-200'
                  : 'border-slate-800/80 bg-slate-950/50'
              }`}
            >
              <strong className="text-emerald-300">Samsara &amp; Geotab (Upcoming):</strong> Automated odometer, DVIR &amp; fault context for audit defense (-40% est. residual).
            </div>
          </div>
        </div>
      </section>

      {/* STEP 1 & STEP 2: LIVE 3-VIN DEMO SCRUB + ALWAYS-VISIBLE CUSTODY PROOF */}
      <section className="py-6 px-4 max-w-6xl mx-auto space-y-4">
        <div
          id="live-vin-audit"
          className="rounded-2xl bg-[#0B101D] border border-cyan-500/40 p-6 shadow-2xl space-y-4 text-left backdrop-blur-xl scroll-mt-36"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse" />
              <span className="text-xs font-bold text-white font-mono uppercase tracking-wider">
                Interactive NHTSA Custody Sandbox (Free 5-VIN Scrub · 3 Sample VINs Loaded)
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {SAMPLE_AUDIT_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  disabled={isAuditing}
                  onClick={() => handleLoadPresetAndAudit(preset)}
                  className="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-cyan-500/35 text-[10px] font-mono text-cyan-300 font-bold transition cursor-pointer"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 font-mono text-xs">
            <div>
              <label className="block text-[10px] text-slate-400 uppercase mb-1">
                Brokerage / Agency Co-Brand (Optional)
              </label>
              <input
                type="text"
                value={auditBrokerName}
                onChange={(e) => setAuditBrokerName(e.target.value)}
                placeholder="e.g., Brown & Brown Insurance"
                className="w-full bg-[#070B14] border border-slate-800 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-[#06B6D4]"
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
                className="w-full bg-[#070B14] border border-slate-800 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-[#06B6D4]"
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
                Upload .CSV / .TXT Roster
              </button>
            </div>
            {ingestMode === 'paste' && (
              <button
                type="button"
                onClick={() => setPastedText(SAMPLE_COMMERCIAL_VINS)}
                className="pb-2 text-[11px] font-mono text-cyan-400 hover:text-cyan-300 underline cursor-pointer"
              >
                ↻ Reset 3-VIN Demo
              </button>
            )}
          </div>

          {ingestMode === 'paste' ? (
            <form onSubmit={handlePasteSubmit} className="space-y-3">
              <textarea
                rows={3}
                placeholder={`Paste commercial VINs (up to ${FREE_SANDBOX_VIN_CAP} free preview, 3-VIN demo loaded)...`}
                value={pastedText}
                onChange={(e) => setPastedText(e.target.value.toUpperCase())}
                disabled={isAuditing}
                className="w-full bg-[#070B14] border border-slate-800 rounded-xl p-3 font-mono text-xs uppercase text-white placeholder-slate-500 focus:outline-none focus:border-[#06B6D4]"
              />
              <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2">
                <span className="text-[11px] text-slate-400 font-mono">
                  Live <strong className="text-cyan-300">NHTSA vPIC &amp; ODI</strong> check + watermarked preview PDF.
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={isAuditing || (!auditedTasks && parsedVins.length === 0)}
                    onClick={() =>
                      exportLossControlPdf(
                        auditAccountName.trim() || '3-VIN Demo Commercial Fleet',
                        auditedTasks || undefined,
                        auditBrokerName.trim() || undefined,
                        false
                      )
                    }
                    className="px-4 py-2 bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-cyan-300 border border-cyan-500/50 font-bold text-xs font-mono rounded-xl cursor-pointer whitespace-nowrap"
                  >
                    Preview Sample PDF ↗
                  </button>
                  <button
                    type="submit"
                    disabled={isAuditing || parsedVins.length === 0}
                    className="px-5 py-2 bg-emerald-500 hover:bg-emerald-400 disabled:bg-slate-800 disabled:text-slate-600 text-slate-950 font-bold text-xs font-mono rounded-xl cursor-pointer whitespace-nowrap"
                  >
                    {isAuditing
                      ? 'SCRUBBING NHTSA...'
                      : `RUN LIVE SCRUB (${previewCount} VIN${previewCount === 1 ? '' : 'S'}) →`}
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
              <label htmlFor="main-landing-file-upload" className="cursor-pointer space-y-1.5 block">
                <p className="text-xs font-semibold text-white">
                  Drop fleet VIN list here or <span className="text-[#06B6D4] underline">browse files</span>
                </p>
                <p className="text-[11px] text-slate-500 font-mono">
                  Fleetio, Samsara, Geotab &amp; DOT .csv/.txt (first {FREE_SANDBOX_VIN_CAP} VINs free)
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

          {/* STEP 2: ALWAYS-VISIBLE CUSTODY PROOF STRIP */}
          <div
            id="custody-proof"
            className={`rounded-xl border p-4 font-mono text-xs space-y-3 scroll-mt-36 ${
              auditSummary && auditSummary.totalExposure > 0
                ? 'bg-red-950/25 border-red-600/70'
                : 'bg-slate-950/90 border-emerald-500/35'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-2.5">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[10px] font-bold uppercase tracking-widest text-emerald-400">
                    4-Link Evidence Chain Diagnostic · {hasUserRunScrub ? 'Live NHTSA Scrub Result' : 'Pre-Loaded 3-VIN Demo Roster'}
                  </span>
                  <div className="inline-flex rounded-md bg-slate-900 border border-slate-800 p-0.5 text-[10px]">
                    <button
                      type="button"
                      onClick={() => setActivePersona('fleet')}
                      className={`px-2 py-0.5 rounded cursor-pointer transition ${
                        effectiveAuditPersona === 'fleet'
                          ? 'bg-emerald-400 text-slate-950 font-bold'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Fleet View
                    </button>
                    <button
                      type="button"
                      onClick={() => setActivePersona('broker')}
                      className={`px-2 py-0.5 rounded cursor-pointer transition ${
                        effectiveAuditPersona === 'broker'
                          ? 'bg-amber-500 text-slate-950 font-bold'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Broker View
                    </button>
                  </div>
                </div>
                <div className="text-sm font-bold text-white mt-0.5">
                  {auditSummary
                    ? `${hasUserRunScrub ? `${auditSummary.totalUnits} Audited VIN(s)` : `3 Sample Demo VINs (${auditSummary.totalUnits} Units)`} · ${
                        auditSummary.totalExposure > 0
                          ? `$${auditSummary.totalExposure.toLocaleString()} Est. Exposure Benchmark`
                          : '$0 Est. Open Exposure'
                      }`
                    : 'Recall Match → Fleetio Work-Order Closeout → Verified Custody Packet'}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={workspaceHandoff.href}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-cyan-500/40 font-bold text-[11px]"
                >
                  {workspaceHandoff.label}
                </a>
                <button
                  type="button"
                  onClick={() => handleTierCheckout(activeTierRecommendation.targetTier, 'custody_proof_cta')}
                  className={`px-4 py-1.5 rounded-lg font-extrabold text-[11px] cursor-pointer ${
                    effectiveAuditPersona === 'broker'
                      ? 'bg-amber-500 hover:bg-amber-400 text-slate-950'
                      : 'bg-emerald-400 hover:bg-emerald-300 text-slate-950'
                  }`}
                >
                  {activeTierRecommendation.ctaText}
                </button>
              </div>
            </div>

            <CustodyChainWrapper
              compact
              sealLabel="DEMO ROSTER · 3 PRE-LOADED VINS (1/4 EVIDENCE LINKS)"
              completeness={{
                score: auditSummary ? 1 : 0,
                max: 4,
                tier: 'PARTIAL',
                missing:
                  auditSummary && auditSummary.openUnits === 0
                    ? ['exposure', 'field_context']
                    : ['exposure', 'field_context', 'closeout'],
                labels: {
                  notice: {
                    present: Boolean(auditSummary),
                    label: 'Notice',
                    reason: 'Run NHTSA VIN scrub to anchor notice',
                  },
                  exposure: {
                    present: false,
                    label: 'Exposure',
                    reason: 'Pending sync (telematics/meter)',
                  },
                  field_context: {
                    present: false,
                    label: 'Field Context (DVIR & Faults)',
                    reason: 'Pending sync (DVIR/faults/attestation)',
                  },
                  closeout: {
                    present: Boolean(auditSummary && auditSummary.openUnits === 0),
                    label: 'Closeout',
                    reason: 'Pending Fleetio WO/closeout',
                  },
                },
              }}
            />

            <div className="rounded-lg bg-slate-900/80 border border-slate-800 px-3 py-2 text-[11px] text-slate-300 flex flex-col gap-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <strong className="text-cyan-300">What 1/4 means:</strong> Evidence-link completeness across the{' '}
                  <strong className="text-white">3 pre-populated demo VINs</strong> (
                  <span className="font-mono text-slate-200">3AKJHHDR5KSKB7190</span>,{' '}
                  <span className="font-mono text-slate-200">1FTBW2CM5KKA84112</span>,{' '}
                  <span className="font-mono text-slate-200">4V4NC9EHXKN904821</span>) — not 3 of 4 trucks.
                </span>
                <span className="text-cyan-300 font-bold whitespace-nowrap">
                  Watermarked PDF in preview · Unmasked on paid tiers
                </span>
              </div>
              <div className="text-[10px] text-slate-400">
                {activeTierRecommendation.detail} Recommended:{' '}
                <strong className="text-white">{activeTierRecommendation.tierName}</strong>.
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* STEP 3: PRICING & PLANS */}
      <section id="pricing" className="relative z-10 py-12 bg-slate-950 border-t border-slate-800/80 scroll-mt-36">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 space-y-8">
          <div className="text-center max-w-2xl mx-auto space-y-1.5">
            <p className="text-[10px] font-bold text-[#06B6D4] uppercase tracking-widest font-mono">
              Transparent Chain of Custody Plans · Instant Activation
            </p>
            <h2 className="text-xl sm:text-2xl font-extrabold text-white font-mono">
              Pick Your Defensibility Tier
            </h2>
            <p className="text-xs text-slate-400 font-mono">
              One record from recall alert to closeout proof—priced for fleets, agencies, and carriers.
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
                      <p className="mt-2.5 text-[10px] leading-snug text-emerald-200 bg-emerald-500/15 border border-emerald-400/40 rounded-md px-3 py-2 font-mono font-semibold">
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
                  onClick={() => handleTierCheckout(tier, `pricing_card_${tier.id}`)}
                  className={`w-full mt-5 py-2.5 rounded-lg transition-all text-xs cursor-pointer font-mono ${tier.buttonStyle}`}
                >
                  {tier.buttonText}
                </button>
              </div>
            ))}
          </div>

          <p className="mt-6 text-center text-xs text-slate-400 font-mono">
            Fleetio 2-way work-order sync is live today; Samsara &amp; Geotab odometer, DVIR, and fault connectors roll out next.{' '}
            <button
              type="button"
              onClick={() => handleOpenBooking('pricing_section_footer')}
              className="text-cyan-400 hover:text-cyan-300 underline font-bold cursor-pointer"
            >
              Book a 10-min setup walkthrough →
            </button>
          </p>
        </div>
      </section>

      <section className="py-12 bg-black/60 border-t border-slate-900 text-center px-4 space-y-2">
        <p className="font-mono text-cyan-400 text-sm sm:text-base max-w-3xl mx-auto leading-relaxed">
          &ldquo;Geotab and Samsara capture telemetry, Fleetio runs the shop—RecallLogic is the last mile of defensibility that proves whether the fleet can survive a claim, renewal, or audit.&rdquo;
        </p>
        <p className="font-mono text-slate-500 text-xs max-w-3xl mx-auto leading-relaxed">
          Keeps recall remediation out of &ldquo;he said, she said&rdquo; disputes by tying VIN exposure, work-order handoffs, and closeout artifacts into one exportable custody record across single- or dual-telematics fleets.
        </p>
      </section>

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
                  : `Continue to Stripe (${pendingCheckoutTier.name} · ${pendingCheckoutTier.price}) →`}
              </button>
            </form>
          </div>
        </div>
      )}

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
                  BOR pitches, renewals, and proof your accounts can survive a claim, renewal, or audit.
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
                      <option value="fleetio">Fleetio 2-Way Work-Order Sync (Live)</option>
                      <option value="telematics">Samsara &amp; Geotab Sync (Upcoming)</option>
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