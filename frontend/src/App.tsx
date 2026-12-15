import React, { useState, useEffect } from 'react';
import LandingPage from './components/LandingPage';
import Taskboard from './components/TaskBoard';
import BrokerPortal from './components/BrokerPortal';
import BrokerSignup from './components/BrokerSignup';
import AcceptInvite from './components/AcceptInvite';
import Footer from './components/Footer';
import AccountMenu from './components/AccountMenu';
import BrokerShareModal from './components/BrokerShareModal';
import { ShareUnderwriterModal } from './components/ShareUnderwriterModal';
import { UnderwriterReportView } from './components/UnderwriterReportView';
import UnderwriterEvidenceLocker from './components/UnderwriterEvidenceLocker';
import TeamManagementModal from './components/TeamManagementModal';
import BillingManagementModal from './components/BillingManagementModal';
import { FleetioIntegrationModal } from './components/FleetioIntegrationModal';
import { SamsaraIntegrationModal } from './components/SamsaraIntegrationModal';
import { FleetioDocs } from './components/FleetioDocs';
import { SamsaraDocs } from './components/SamsaraDocs';
import { PrivacyPolicy } from './components/PrivacyPolicy';
import { AuthProvider, useAuth } from './context/AuthContext';
import { exportLossControlPdf } from './utils/exportLossControlPdf';
import {
  trackEvent,
  initEngagementFlushListeners,
  type TelemetryPortal,
} from './utils/telemetry';
import { createClient } from '@supabase/supabase-js';

// Safe inline Supabase client initialization
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || '';
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || '';
const supabase = createClient(supabaseUrl, supabaseAnonKey);

const formatDomainToCompanyName = (emailStr: string): string => {
  const domain = emailStr.split('@')[1]?.toLowerCase() || '';
  const freeDomains = new Set([
    'gmail.com',
    'yahoo.com',
    'outlook.com',
    'hotmail.com',
    'aol.com',
    'icloud.com',
    'live.com',
    'msn.com',
  ]);
  if (!domain || freeDomains.has(domain)) return '';

  const root = domain.split('.')[0].replace(/[-_]+/g, ' ').trim();
  if (!root) return '';

  return root.length <= 5
    ? root.toUpperCase()
    : root.replace(/\b\w/g, (c) => c.toUpperCase());
};

const MainApp: React.FC = () => {
  const {
    user,
    userTier,
    userRole,
    companyName,
    userProfile,
    signOut,
    signInDemo,
    demoAuthenticated,
  } = useAuth();

  // Standalone Subpath Route Checks (Bypasses Fleet/Broker Authentication)
  const pathname = window.location.pathname.toLowerCase();
  const rawSearch = window.location.search.replace(/&;/g, '&').replace(/\]\(https?:.*$/i, '');
  const searchParams = new URLSearchParams(rawSearch);
  const token = searchParams.get('token') || '';

  // Extract and persist outbound prospect company & email from URL params
  const rawUrlCompany =
    searchParams.get('company') ||
    searchParams.get(';company') ||
    searchParams.get('brokerage') ||
    searchParams.get(';brokerage');
  const sanitizedUrlCompany = rawUrlCompany
    ? decodeURIComponent(rawUrlCompany)
        .replace(/\]\(https?:.*$/i, '')
        .replace(/[\]\)]+$/g, '')
        .trim()
    : '';
  const validUrlCompany =
    sanitizedUrlCompany &&
    !sanitizedUrlCompany.includes('{{') &&
    !sanitizedUrlCompany.includes('}}')
      ? sanitizedUrlCompany
      : '';

  const rawUrlEmail = searchParams.get('email') || searchParams.get(';email') || '';
  const sanitizedUrlEmail = rawUrlEmail.replace(/[\]\)]+$/g, '').trim().toLowerCase();
  const validUrlEmail =
    sanitizedUrlEmail &&
    sanitizedUrlEmail.includes('@') &&
    !sanitizedUrlEmail.includes('{{')
      ? sanitizedUrlEmail
      : '';

  const isPrivacyPath = pathname.startsWith('/privacy');
  const isFleetioDocsPath =
    pathname.startsWith('/docs/fleetio') || pathname.startsWith('/fleetio-docs');
  const isSamsaraDocsPath =
    pathname.startsWith('/docs/samsara') || pathname.startsWith('/samsara-docs');
  const isSignupPath = pathname.startsWith('/signup');
  const isAcceptInvitePath = pathname.startsWith('/accept-invite');
  const isUnderwriterPortalPath = pathname.startsWith('/portal/audit');
  const isEvidenceLockerPath = pathname.startsWith('/audit/evidence-locker');

  // Dedicated role routes and demo aliases for Fleet & Broker flows
  const isFleetRoutePath =
    pathname === '/fleet' ||
    pathname.startsWith('/fleet/') ||
    pathname.includes('/taskboard/demo') ||
    searchParams.get('role') === 'fleet';
  const isBrokerRoutePath =
    pathname === '/broker' ||
    pathname.startsWith('/broker/') ||
    pathname === '/portal/broker' ||
    pathname.startsWith('/portal/broker/') ||
    pathname.includes('/audit/demo');
  const isDemoPath =
    isFleetRoutePath ||
    isBrokerRoutePath ||
    searchParams.get('demo') === 'true';

  // Check if invited client fleet or optional integration deep-link is present via query params
  const clientFleetParam = searchParams.get('org') || paramsOrNull(searchParams, 'fleet');
  const isFromBrokerParam = searchParams.get('from') === 'broker';
  const rawProviderParam = (searchParams.get('provider') || '')
    .replace(/\]\(https?:.*$/i, '')
    .replace(/[\]\)]+$/g, '')
    .trim()
    .toLowerCase();
  const isSamsaraInviteParam =
    rawProviderParam === 'samsara' || searchParams.get('connect_samsara') === 'true';
  const isClientInvitePath = Boolean(clientFleetParam) || isSamsaraInviteParam;

  // STRICT BROKER CHECK: Require explicit boolean or role
  const isBrokerUser = Boolean(
    userProfile?.is_broker === true || userProfile?.role === 'broker'
  );

  // Navigation state for active workspace view
  const [activeView, setActiveView] = useState<'workspace' | 'broker_portal'>(() => {
    if (clientFleetParam || isSamsaraInviteParam) return 'workspace';
    if (isBrokerRoutePath || isBrokerUser) return 'broker_portal';
    if (isFleetRoutePath) return 'workspace';
    return 'workspace';
  });

  // Track client fleet auditing drill-down
  const [auditingFleetId, setAuditingFleetId] = useState<string | null>(
    () => clientFleetParam || null
  );

  // Allow invite-flow guests into their isolated fleet workspace
  const isAuthenticated =
    Boolean(user?.email) || demoAuthenticated || isDemoPath || isClientInvitePath;

  const resolveActivePortal = (): TelemetryPortal => {
    if (isEvidenceLockerPath || isUnderwriterPortalPath) return 'evidence_locker';
    if (!isAuthenticated) return 'landing';
    if (activeView === 'broker_portal' && !auditingFleetId) return 'broker';
    return 'fleet';
  };

  // Modal display states for header controls
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);
  const [isFleetioModalOpen, setIsFleetioModalOpen] = useState(false);
  const [isSamsaraModalOpen, setIsSamsaraModalOpen] = useState(false);
  const [activeAdminModal, setActiveAdminModal] = useState<'team' | 'billing' | null>(null);

  // Optional Fleetio Connection State (persisted per fleet)
  const [isFleetioConnected, setIsFleetioConnected] = useState<boolean>(() => {
    const currentOrg = clientFleetParam || 'Vanguard Freight Lines';
    return (
      localStorage.getItem(`fleetio_connected_${currentOrg}`) === 'true' ||
      Boolean(localStorage.getItem('fleetio_org_id'))
    );
  });

  // Optional Samsara Connection State (persisted per fleet)
  const [isSamsaraConnected, setIsSamsaraConnected] = useState<boolean>(() => {
    const currentOrg = clientFleetParam || 'Vanguard Freight Lines';
    return localStorage.getItem(`samsara_connected_${currentOrg}`) === 'true';
  });

  const persistedProspectEmail = sessionStorage.getItem('rl_prospect_email') || '';
  const persistedProspectCompany = sessionStorage.getItem('rl_prospect_company') || '';

  const currentEmail =
    user?.email ||
    userProfile?.email ||
    validUrlEmail ||
    persistedProspectEmail ||
    (isBrokerRoutePath ? 'demo-broker@recalllogic.ai' : 'demo-fleet@recalllogic.ai');

  const getUserOrgName = (): string => {
    if (auditingFleetId) {
      return auditingFleetId;
    }
    const domainDerivedOrg =
      currentEmail && !currentEmail.includes('demo-')
        ? formatDomainToCompanyName(currentEmail)
        : '';

    if (isBrokerUser || isBrokerRoutePath) {
      return (
        validUrlCompany ||
        domainDerivedOrg ||
        persistedProspectCompany ||
        companyName ||
        userProfile?.company_name ||
        'Apex Risk Brokers'
      );
    }
    if (validUrlCompany) {
      return validUrlCompany;
    }
    if (domainDerivedOrg) {
      return domainDerivedOrg;
    }
    if (persistedProspectCompany) {
      return persistedProspectCompany;
    }
    if (companyName && companyName.trim() !== '') {
      return companyName;
    }
    if (userProfile?.company_name && userProfile.company_name.trim() !== '') {
      return userProfile.company_name;
    }
    return 'Vanguard Freight Lines';
  };

  // Initialize active dwell & exit/visibility flush listeners and keep current portal synced
  useEffect(() => {
    const currentPortal = resolveActivePortal();
    initEngagementFlushListeners(currentPortal);
    void trackEvent({
      event: 'portal_view_active',
      portal: currentPortal,
      metadata: {
        pathname: window.location.pathname,
        auditing_fleet_id: auditingFleetId || null,
        is_authenticated: isAuthenticated,
      },
    });
  }, [
    isAuthenticated,
    activeView,
    auditingFleetId,
    isEvidenceLockerPath,
    isUnderwriterPortalPath,
  ]);

  // Keep optional integration states synchronized whenever auditing fleet changes
  useEffect(() => {
    const currentOrg = auditingFleetId || clientFleetParam || '';
    if (currentOrg) {
      setIsFleetioConnected(
        localStorage.getItem(`fleetio_connected_${currentOrg}`) === 'true' ||
          Boolean(localStorage.getItem('fleetio_org_id'))
      );
      setIsSamsaraConnected(localStorage.getItem(`samsara_connected_${currentOrg}`) === 'true');
    }
  }, [auditingFleetId, clientFleetParam]);

  // Sync top-nav Fleetio pill with OAuth callback & live backend status
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const fleetioParam = params.get('fleetio');
    const returnedOrg = params.get('org');
    const currentOrg = auditingFleetId || getUserOrgName();
    const orgSlug =
      returnedOrg ||
      localStorage.getItem('fleetio_org_id') ||
      currentOrg.toLowerCase().replace(/[^a-z0-9]+/g, '-');

    if (fleetioParam === 'connected') {
      setIsFleetioConnected(true);
      localStorage.setItem(`fleetio_connected_${currentOrg}`, 'true');
      if (returnedOrg) {
        localStorage.setItem('fleetio_org_id', returnedOrg);
      }
      return;
    }

    const apiBaseUrl =
      import.meta.env.VITE_API_URL || 'https://ai-safety-recall-system.onrender.com';

    fetch(
      `${apiBaseUrl}/api/v1/integrations/fleetio/status?organization_id=${encodeURIComponent(orgSlug)}`
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.connected) {
          setIsFleetioConnected(true);
          localStorage.setItem(`fleetio_connected_${currentOrg}`, 'true');
        }
      })
      .catch(() => {});
  }, [auditingFleetId, companyName, userProfile]);

  // Handle URL parameter inspection, broker & UTM attribution capture, dynamic title, and strict view routing
  useEffect(() => {
    const cleanSearch = window.location.search.replace(/&;/g, '&').replace(/\]\(https?:.*$/i, '');
    const params = new URLSearchParams(cleanSearch);

    if (validUrlEmail) {
      sessionStorage.setItem('rl_prospect_email', validUrlEmail);
      const derivedCompany = formatDomainToCompanyName(validUrlEmail);
      if (validUrlCompany) {
        sessionStorage.setItem('rl_prospect_company', validUrlCompany);
      } else if (derivedCompany) {
        sessionStorage.setItem('rl_prospect_company', derivedCompany);
      }
    } else if (validUrlCompany) {
      sessionStorage.setItem('rl_prospect_company', validUrlCompany);
    }

    // 1. SAFE BROKER & CAMPAIGN ATTRIBUTION CAPTURE
    const brokerId = params.get('broker_id') || params.get('broker');
    const brokerName = params.get('broker_name');
    const utmCampaign = (params.get('utm_campaign') || params.get('campaign') || '').trim();
    const utmSource = (params.get('utm_source') || '').trim();
    const utmMedium = (params.get('utm_medium') || '').trim();

    if (brokerId) {
      sessionStorage.setItem('broker_id', brokerId);
      sessionStorage.setItem('recalllogic_referred_broker_id', brokerId);
    }
    if (brokerName) {
      sessionStorage.setItem('broker_name', brokerName);
      sessionStorage.setItem('recalllogic_referred_broker_name', brokerName);
    }
    if (utmCampaign) {
      sessionStorage.setItem('rl_utm_campaign', utmCampaign);
      localStorage.setItem('rl_utm_campaign', utmCampaign);
    }
    if (utmSource) {
      sessionStorage.setItem('rl_utm_source', utmSource);
      localStorage.setItem('rl_utm_source', utmSource);
    }
    if (utmMedium) {
      sessionStorage.setItem('rl_utm_medium', utmMedium);
      localStorage.setItem('rl_utm_medium', utmMedium);
    }

    // 2. VIEW ROUTING LOGIC & CLIENT WORKSPACE ISOLATION
    const auditedOrg = params.get('org') || params.get('fleet');
    const shouldConnectFleetio = params.get('connect_fleetio') === 'true';
    const cleanedProvider = (params.get('provider') || '')
      .replace(/\]\(https?:.*$/i, '')
      .replace(/[\]\)]+$/g, '')
      .trim()
      .toLowerCase();
    const shouldConnectSamsara =
      params.get('connect_samsara') === 'true' || cleanedProvider === 'samsara';

    if (isPrivacyPath) {
      document.title = 'RecallLogic — Privacy Policy';
    } else if (isSamsaraDocsPath) {
      document.title = 'RecallLogic — Optional Telematics Docs';
    } else if (isFleetioDocsPath) {
      document.title = 'RecallLogic — Optional Maintenance Docs';
    } else if (auditedOrg) {
      setAuditingFleetId(auditedOrg);
      setActiveView('workspace');
      sessionStorage.setItem('current_fleet_name', auditedOrg);
      document.title = `RecallLogic — ${auditedOrg} Single Chain of Custody`;
      if (shouldConnectFleetio) {
        setIsFleetioModalOpen(true);
      }
      if (shouldConnectSamsara) {
        setIsSamsaraModalOpen(true);
      }
    } else if (shouldConnectSamsara) {
      setActiveView('workspace');
      document.title = 'RecallLogic — Single Chain of Custody';
      setIsSamsaraModalOpen(true);
    } else if (isBrokerRoutePath || isBrokerUser) {
      setActiveView('broker_portal');
      document.title = 'RecallLogic — Broker Custody Command';
    } else if (isFleetRoutePath) {
      setActiveView('workspace');
      document.title = 'RecallLogic — Fleet Custody Workspace';
    } else {
      setActiveView('workspace');
      document.title = 'RecallLogic — Single Chain of Custody';
    }
  }, [
    validUrlCompany,
    validUrlEmail,
    isPrivacyPath,
    isSamsaraDocsPath,
    isFleetioDocsPath,
    isBrokerUser,
    isFleetRoutePath,
    isBrokerRoutePath,
  ]);

  // Clean URL parameters upon modal closure to avoid re-triggering modal on page reload
  const handleCloseFleetioModal = () => {
    setIsFleetioModalOpen(false);
    const url = new URL(window.location.href);
    if (url.searchParams.has('connect_fleetio')) {
      url.searchParams.delete('connect_fleetio');
      window.history.replaceState({}, '', url.toString());
    }
  };

  const handleCloseSamsaraModal = () => {
    setIsSamsaraModalOpen(false);
    const url = new URL(window.location.href);
    let changed = false;
    if (url.searchParams.has('connect_samsara')) {
      url.searchParams.delete('connect_samsara');
      changed = true;
    }
    if (url.searchParams.has('provider')) {
      url.searchParams.delete('provider');
      changed = true;
    }
    if (changed) {
      window.history.replaceState({}, '', url.toString());
    }
  };

  const handleFleetioSuccess = () => {
    const currentOrg = auditingFleetId || getUserOrgName();
    setIsFleetioConnected(true);
    localStorage.setItem(`fleetio_connected_${currentOrg}`, 'true');
  };

  const handleSamsaraSuccess = () => {
    const currentOrg = auditingFleetId || getUserOrgName();
    setIsSamsaraConnected(true);
    localStorage.setItem(`samsara_connected_${currentOrg}`, 'true');
  };

  // Sign out cleanly and redirect back to root landing page (stripping demo/invite query params)
  const handleSignOut = async () => {
    try {
      await signOut();
    } catch (err) {
      console.error('Sign out error:', err);
    } finally {
      sessionStorage.removeItem('rl_prospect_email');
      sessionStorage.removeItem('rl_prospect_company');
      sessionStorage.removeItem('current_fleet_name');
      window.location.href = '/';
    }
  };

  // AUTOMATIC POST-CHECKOUT SUPABASE SYNC
  useEffect(() => {
    const handlePostCheckoutSync = async () => {
      const urlParams = new URLSearchParams(window.location.search);
      if (urlParams.get('checkout') === 'success') {
        try {
          const {
            data: { session },
          } = await supabase.auth.getSession();
          const activeUser = session?.user || user;
          if (activeUser?.email) {
            const userEmail = activeUser.email;
            const domainOrg = formatDomainToCompanyName(userEmail);
            const fallbackName = domainOrg || 'Vanguard Freight Lines';
            const finalOrgName = companyName || fallbackName;

            await supabase.from('organizations').upsert(
              {
                name: finalOrgName,
                subscription_tier: 'professional',
              },
              { onConflict: 'name' }
            );

            await supabase
              .from('profiles')
              .update({ company_name: finalOrgName })
              .eq('email', userEmail);

            console.log('Supabase organization and profile provisioned post-checkout.');
          }
        } catch (err) {
          console.error('Post-checkout Supabase sync failed:', err);
        } finally {
          window.history.replaceState({}, document.title, window.location.pathname);
        }
      }
    };

    handlePostCheckoutSync();
  }, [user, companyName]);

  // UNRESTRICTED PUBLIC ACCESS: PRIVACY POLICY & INTEGRATION DOCS
  if (isPrivacyPath) {
    return <PrivacyPolicy />;
  }

  if (isSamsaraDocsPath) {
    return <SamsaraDocs />;
  }

  if (isFleetioDocsPath) {
    return <FleetioDocs />;
  }

  // UNRESTRICTED PUBLIC ACCESS: WHITE-LABELED UNDERWRITER EVIDENCE LOCKER
  if (isEvidenceLockerPath) {
    let decodedFleetName = 'Vanguard Freight Lines';
    if (token.startsWith('rl_live_')) {
      try {
        let base64Str = token.replace('rl_live_', '');
        while (base64Str.length % 4 !== 0) {
          base64Str += '=';
        }
        decodedFleetName = atob(base64Str);
      } catch {
        decodedFleetName = 'Vanguard Freight Lines';
      }
    }

    return (
      <UnderwriterEvidenceLocker
        fleetName={decodedFleetName}
        token={token || 'rl_live_demo_audit'}
        carrierName="Travelers Commercial Auto"
        brokerName="Apex Risk Brokers"
        onClosePreview={() => {
          window.location.href = '/';
        }}
      />
    );
  }

  // UNRESTRICTED PUBLIC ACCESS: LEGACY UNDERWRITER REPORT VIEW
  if (isUnderwriterPortalPath) {
    return <UnderwriterReportView />;
  }

  if (isSignupPath) {
    return <BrokerSignup />;
  }

  if (isAcceptInvitePath) {
    return <AcceptInvite />;
  }

  const effectiveTier =
    isDemoPath || isClientInvitePath
      ? 'professional'
      : userTier || userProfile?.subscription_tier || 'free';

  const handleCheckout = async (
    tierId: string,
    customEmail?: string,
    customCompany?: string
  ) => {
    const targetEmail = (customEmail || currentEmail || '').trim();
    const rawCompany = customCompany || companyName || 'Vanguard Freight Lines';
    const targetCompany =
      typeof rawCompany === 'string' ? rawCompany.trim() : 'Vanguard Freight Lines';

    const brokerId =
      sessionStorage.getItem('broker_id') ||
      sessionStorage.getItem('recalllogic_referred_broker_id') ||
      'direct';
    const brokerName =
      sessionStorage.getItem('broker_name') ||
      sessionStorage.getItem('recalllogic_referred_broker_name') ||
      '';

    const currentSearchParams = new URLSearchParams(window.location.search);
    const utmCampaign = (
      currentSearchParams.get('utm_campaign') ||
      currentSearchParams.get('campaign') ||
      sessionStorage.getItem('rl_utm_campaign') ||
      localStorage.getItem('rl_utm_campaign') ||
      ''
    ).trim();
    const utmSource = (
      currentSearchParams.get('utm_source') ||
      sessionStorage.getItem('rl_utm_source') ||
      localStorage.getItem('rl_utm_source') ||
      ''
    ).trim();
    const utmMedium = (
      currentSearchParams.get('utm_medium') ||
      sessionStorage.getItem('rl_utm_medium') ||
      localStorage.getItem('rl_utm_medium') ||
      ''
    ).trim();

    if (!targetEmail) {
      console.error('Checkout blocked: User email missing.');
      return;
    }

    const postCheckoutPath =
      tierId === 'enterprise' ? '/broker' : `/fleet?tier=${encodeURIComponent(tierId)}`;

    try {
      const apiBaseUrl =
        import.meta.env.VITE_API_URL || 'https://ai-safety-recall-system.onrender.com';
      const response = await fetch(`${apiBaseUrl}/api/stripe/create-checkout-session`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          email: targetEmail,
          customer_email: targetEmail,
          tier: tierId,
          company_name: targetCompany,
          broker_id: brokerId,
          broker_name: brokerName,
          utm_campaign: utmCampaign || undefined,
          campaign: utmCampaign || undefined,
          utm_source: utmSource || undefined,
          utm_medium: utmMedium || undefined,
          success_url: `${window.location.origin}${postCheckoutPath}${
            postCheckoutPath.includes('?') ? '&' : '?'
          }checkout=success`,
          cancel_url: `${window.location.origin}?checkout=cancel`,
        }),
      });

      if (!response.ok) {
        throw new Error(`Server returned status ${response.status}`);
      }

      const data = await response.json();
      if (data?.url) {
        window.location.href = data.url;
      } else if (data?.sessionId) {
        window.location.href = `https://checkout.stripe.com/c/pay/${data.sessionId}`;
      } else {
        console.error('No checkout URL returned:', data);
      }
    } catch (err: any) {
      console.error('Checkout execution error:', err);
    }
  };

  const handleCopyUnderwriterLink = () => {
    setIsShareModalOpen(true);
  };

  const handleDownloadRiskCard = async () => {
    const isBrokerContext = isBrokerUser || isBrokerRoutePath;
    const brokerCoBrand = isBrokerContext
      ? getUserOrgName()
      : validUrlCompany ||
        persistedProspectCompany ||
        sessionStorage.getItem('broker_name') ||
        undefined;
    const targetAccount = isBrokerContext
      ? auditingFleetId || 'Vanguard Freight Lines'
      : getUserOrgName();

    trackEvent({
      event: 'certificate_exported',
      portal: isBrokerContext ? 'broker' : 'fleet',
      metadata: {
        source: 'account_menu_download',
        account_name: targetAccount,
        brokerage_name: brokerCoBrand || 'direct',
      },
    });

    await exportLossControlPdf(targetAccount, undefined, brokerCoBrand);
  };

  const isBrokerSession = isBrokerUser || isBrokerRoutePath || isFromBrokerParam;

  return (
    <div className="min-h-screen bg-[#070B14] text-slate-100 flex flex-col font-sans selection:bg-cyan-500 selection:text-slate-950">
      {/* CONDITIONAL MAIN VIEW */}
      {!isAuthenticated ? (
        <LandingPage
          onSignIn={signInDemo}
          onSelectTier={(tierId, email, company) => handleCheckout(tierId, email, company)}
        />
      ) : (
        <>
          {/* TOP GLOBAL HEADER WITH BRAND LOGO */}
          <header className="border-b border-slate-800/80 bg-[#070B14]/95 backdrop-blur-md sticky top-0 z-30 px-4 lg:px-8 py-2.5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <a href="/home" className="flex items-center gap-3 hover:opacity-95 transition">
                <img
                  src="/recall-logo.png"
                  alt="RecallLogic Single Chain of Custody"
                  className="h-9 w-auto object-contain"
                  onError={(e) => {
                    (e.target as HTMLElement).style.display = 'none';
                  }}
                />
                <div className="flex flex-col">
                  <span className="text-[#06B6D4] font-extrabold tracking-wider font-mono text-sm sm:text-base leading-none">
                    RecallLogic
                  </span>
                  <span className="text-[10px] text-slate-400 font-mono tracking-widest uppercase mt-0.5">
                    Single Chain of Custody
                  </span>
                </div>
              </a>
              <span className="hidden md:inline-block text-slate-700 mx-1">|</span>
              <span className="hidden md:inline-block text-slate-400 font-mono text-xs">
                {isBrokerRoutePath
                  ? 'BROKER CUSTODY WORKSPACE'
                  : isFleetRoutePath
                  ? 'FLEET CUSTODY WORKSPACE'
                  : 'SINGLE CHAIN OF CUSTODY'}
              </span>
            </div>

            {/* UNIFIED ROLE-BASED HEADER INDICATOR, OPTIONAL SYNC PILLS & ACCOUNT MENU */}
            <div className="flex items-center gap-2.5">
              {activeView === 'workspace' && (
                <div className="hidden sm:flex items-center gap-1.5 font-mono text-[11px]">
                  <button
                    type="button"
                    onClick={() => setIsFleetioModalOpen(true)}
                    className={`px-2.5 py-1 rounded-lg border cursor-pointer transition flex items-center gap-1.5 ${
                      isFleetioConnected
                        ? 'bg-emerald-950/80 border-emerald-500/50 text-emerald-300'
                        : 'bg-slate-900 hover:bg-slate-800 text-slate-300 border-slate-700'
                    }`}
                    title="Optional Fleetio work-order sync"
                  >
                    {isFleetioConnected && (
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                    )}
                    <span>{isFleetioConnected ? 'Fleetio Synced' : 'Fleetio Sync'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setIsSamsaraModalOpen(true)}
                    className={`px-2.5 py-1 rounded-lg border cursor-pointer transition flex items-center gap-1.5 ${
                      isSamsaraConnected
                        ? 'bg-emerald-950/80 border-emerald-500/50 text-emerald-300'
                        : 'bg-slate-900 hover:bg-slate-800 text-slate-300 border-slate-700'
                    }`}
                    title="Optional Samsara telemetry sync"
                  >
                    {isSamsaraConnected && (
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                    )}
                    <span>{isSamsaraConnected ? 'Samsara Synced' : 'Samsara Sync'}</span>
                  </button>
                </div>
              )}

              {isBrokerUser || isBrokerRoutePath ? (
                <AccountMenu
                  userEmail={currentEmail}
                  orgName={getUserOrgName()}
                  userRole="broker"
                  subscriptionTier="Enterprise"
                  isBrokerPortal={true}
                  onOpenTeamModal={() => setActiveAdminModal('team')}
                  onOpenUpgradeModal={() => setActiveAdminModal('billing')}
                  onCopyUnderwriterLink={handleCopyUnderwriterLink}
                  onDownloadRiskCard={handleDownloadRiskCard}
                  onSignOut={handleSignOut}
                />
              ) : (
                <AccountMenu
                  userEmail={currentEmail}
                  orgName={getUserOrgName()}
                  userRole={userRole || 'admin'}
                  subscriptionTier={effectiveTier}
                  isBrokerPortal={false}
                  onOpenTeamModal={() => setActiveAdminModal('team')}
                  onOpenUpgradeModal={() => setActiveAdminModal('billing')}
                  onCopyUnderwriterLink={handleCopyUnderwriterLink}
                  onDownloadRiskCard={handleDownloadRiskCard}
                  onSignOut={handleSignOut}
                />
              )}
            </div>
          </header>

          {/* MAIN CONTENT ROUTER */}
          <main className="flex-1 px-4 sm:px-6 lg:px-8 py-6 max-w-[1680px] mx-auto w-full">
            {activeView === 'broker_portal' && !auditingFleetId ? (
              <BrokerPortal
                onAuditClient={(clientName: string) => {
                  setAuditingFleetId(clientName);
                  setActiveView('workspace');
                  const newUrl = new URL(window.location.href);
                  newUrl.searchParams.set('org', clientName);
                  newUrl.searchParams.set('from', 'broker');
                  window.history.pushState({}, '', newUrl.toString());
                }}
              />
            ) : (
              <Taskboard
                userCompany={auditingFleetId || getUserOrgName()}
                userRole={userRole || 'admin'}
                userTier={auditingFleetId ? 'enterprise' : (effectiveTier as any)}
                onOpenShareModal={handleCopyUnderwriterLink}
                onNavigatePortfolio={
                  isBrokerSession
                    ? () => {
                        window.history.pushState(
                          {},
                          '',
                          window.location.pathname.split('?')[0]
                        );
                        setAuditingFleetId(null);
                        setActiveView('broker_portal');
                      }
                    : undefined
                }
              />
            )}
          </main>
        </>
      )}

      {/* UNIVERSAL SITE FOOTER */}
      <Footer />

      {/* OPTIONAL FLEETIO INTEGRATION MODAL */}
      {isFleetioModalOpen && (
        <FleetioIntegrationModal
          isOpen={isFleetioModalOpen}
          onClose={handleCloseFleetioModal}
          onSuccess={handleFleetioSuccess}
          organizationId={auditingFleetId || getUserOrgName()}
          clientName={auditingFleetId || getUserOrgName()}
        />
      )}

      {/* OPTIONAL SAMSARA TELEMATICS INTEGRATION MODAL */}
      {isSamsaraModalOpen && (
        <SamsaraIntegrationModal
          isOpen={isSamsaraModalOpen}
          onClose={handleCloseSamsaraModal}
          onSuccess={handleSamsaraSuccess}
          organizationId={auditingFleetId || getUserOrgName()}
          profileId={user?.id}
          clientName={auditingFleetId || getUserOrgName()}
        />
      )}

      {/* TEAM MANAGEMENT MODAL */}
      {activeAdminModal === 'team' && (
        <TeamManagementModal
          isOpen={activeAdminModal === 'team'}
          onClose={() => setActiveAdminModal(null)}
        />
      )}

      {/* BILLING MANAGEMENT MODAL */}
      {activeAdminModal === 'billing' && isAuthenticated && currentEmail && (
        <BillingManagementModal
          isOpen={activeAdminModal === 'billing'}
          userEmail={currentEmail}
          subscriptionTier={effectiveTier}
          currentFleetCount={0}
          onClose={() => setActiveAdminModal(null)}
          onSelectTier={(tier) => handleCheckout(tier)}
        />
      )}

      {/* SHARE / UNDERWRITER LINK MODAL */}
      {isShareModalOpen &&
        (isBrokerUser || isBrokerRoutePath ? (
          <BrokerShareModal
            isOpen={isShareModalOpen}
            shareUrl={window.location.href}
            onClose={() => setIsShareModalOpen(false)}
          />
        ) : (
          <ShareUnderwriterModal
            isOpen={isShareModalOpen}
            userCompany={auditingFleetId || getUserOrgName()}
            brokerName={
              validUrlCompany ||
              persistedProspectCompany ||
              companyName ||
              userProfile?.company_name ||
              'Apex Risk Brokers'
            }
            onClose={() => setIsShareModalOpen(false)}
          />
        ))}
    </div>
  );
};

function paramsOrNull(params: URLSearchParams, key: string): string | null {
  return params.get(key);
}

export const App: React.FC = () => {
  return (
    <AuthProvider>
      <MainApp />
    </AuthProvider>
  );
};

export default App;