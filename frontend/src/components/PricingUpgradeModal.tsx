import React, { useState, useEffect } from 'react';
import { supabase } from '../supabaseClient';
import { trackEvent, getSessionAttribution } from '../utils/telemetry';

const CAMPAIGN_G_ID = 'campaign_g_warm_brokers_pilot';

export interface PricingUpgradeModalProps {
  isOpen: boolean;
  onClose: () => void;
  portal?: 'broker' | 'fleet' | 'evidence_locker';
  onSelectTier?: (tierId: 'standard' | 'professional' | 'enterprise' | 'broker') => void;
}

interface TierPlan {
  id: 'standard' | 'professional' | 'broker_practice' | 'custom_enterprise';
  name: string;
  subtitle: string;
  price: string;
  billing: string;
  badge?: string;
  badgeClass?: string;
  incentiveCallout?: string;
  popular?: boolean;
  buttonText: string;
  buttonClass: string;
  cardClass: string;
  features: string[];
}

function getActiveCampaignAttribution() {
  const attribution = getSessionAttribution();
  const params = new URLSearchParams(window.location.search);

  const utmCampaign = (
    params.get('utm_campaign') ||
    params.get('campaign') ||
    sessionStorage.getItem('rl_utm_campaign') ||
    localStorage.getItem('rl_utm_campaign') ||
    attribution.utm_campaign ||
    ''
  ).trim();

  const utmSource = (
    params.get('utm_source') ||
    sessionStorage.getItem('rl_utm_source') ||
    localStorage.getItem('rl_utm_source') ||
    attribution.utm_source ||
    ''
  ).trim();

  const utmMedium = (
    params.get('utm_medium') ||
    sessionStorage.getItem('rl_utm_medium') ||
    localStorage.getItem('rl_utm_medium') ||
    attribution.utm_medium ||
    ''
  ).trim();

  return {
    ...attribution,
    utm_campaign: utmCampaign,
    utm_source: utmSource,
    utm_medium: utmMedium,
    isCampaignG: utmCampaign.toLowerCase() === CAMPAIGN_G_ID,
  };
}

export const PricingUpgradeModal: React.FC<PricingUpgradeModalProps> = ({
  isOpen,
  onClose,
  portal = 'fleet',
  onSelectTier,
}) => {
  const [isCampaignG, setIsCampaignG] = useState<boolean>(() => {
    return getActiveCampaignAttribution().isCampaignG;
  });
  const [loadingTier, setLoadingTier] = useState<string | null>(null);
  const [checkoutEmail, setCheckoutEmail] = useState<string>('');
  const [checkoutCompany, setCheckoutCompany] = useState<string>('');
  const [pendingPlan, setPendingPlan] = useState<TierPlan | null>(null);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setCheckoutError(null);
    setPendingPlan(null);
    setIsCampaignG(getActiveCampaignAttribution().isCampaignG);

    const hydrateIdentity = async () => {
      const { data: { user } } = await supabase.auth.getUser();
      const persistedEmail = (sessionStorage.getItem('rl_prospect_email') || '').trim();
      const persistedCompany = (sessionStorage.getItem('rl_prospect_company') || '').trim();

      const resolvedEmail =
        user?.email ||
        persistedEmail ||
        '';
      const resolvedCompany =
        user?.user_metadata?.company_name ||
        persistedCompany ||
        '';

      if (resolvedEmail) setCheckoutEmail(resolvedEmail);
      if (resolvedCompany) setCheckoutCompany(resolvedCompany);
    };

    hydrateIdentity();
  }, [isOpen]);

  if (!isOpen) return null;

  const plans: TierPlan[] = [
    {
      id: 'standard',
      name: 'Growth Fleet',
      subtitle: 'Compliance Essentials',
      price: isCampaignG ? '$99' : '$495',
      billing: isCampaignG ? 'Mo 1 ($495/mo after)' : '/mo',
      badge: isCampaignG ? 'PILOT $99 INTRO' : undefined,
      badgeClass: 'bg-emerald-500 text-slate-950',
      buttonText: isCampaignG ? 'Start Pilot ($99 Mo 1)' : 'Select Growth Fleet',
      buttonClass: 'bg-slate-800 hover:bg-slate-700 text-slate-200',
      cardClass: 'border-slate-800 bg-slate-900/90',
      features: [
        'Up to 100 Power Units',
        'Continuous NHTSA Defect Feed',
        'CSV & Bulk VIN Roster Sync',
        'Punitive Risk Threshold Alerts',
        'Underwriter Evidence Locker',
      ],
    },
    {
      id: 'professional',
      name: 'Enterprise Fleet',
      subtitle: 'Multi-Hub Risk Defense',
      price: isCampaignG ? '$99' : '$1,450',
      billing: isCampaignG ? 'Mo 1 ($1,450/mo after)' : '/mo',
      badge: isCampaignG ? 'PILOT $99 INTRO' : 'MOST POPULAR',
      badgeClass: 'bg-[#06B6D4] text-slate-950',
      popular: true,
      buttonText: isCampaignG ? 'Start Pilot ($99 Mo 1)' : 'Select Enterprise Fleet',
      buttonClass: 'bg-[#06B6D4] hover:bg-cyan-400 text-slate-950 font-bold',
      cardClass:
        'border-cyan-500/80 bg-gradient-to-b from-cyan-950/40 to-slate-900/90 shadow-xl shadow-cyan-950/50',
      features: [
        'Up to 250 Power Units',
        'API & Webhook Roster Ingestion',
        'Multi-Terminal Division Rollups',
        'Signed PDF Underwriter Certs',
        '5%–15% Rate Credit Evidence',
      ],
    },
    {
      id: 'broker_practice',
      name: 'Brokerage Practice',
      subtitle: 'White-Label Command',
      price: isCampaignG ? '$99' : '$995',
      billing: isCampaignG ? 'Mo 1 ($995/mo after)' : '/mo',
      badge: isCampaignG ? 'HOLIDAY PILOT — $99 MO 1' : 'AGENCY PARTNER',
      badgeClass: 'bg-amber-500 text-slate-950',
      incentiveCallout: isCampaignG
        ? '$99 Month 1 → $995/mo Month 2, minus $100/mo per active fleet ($0/mo at 10 fleets)'
        : '$100/mo credit per active fleet — drops to $0/mo at 10 fleets',
      buttonText: isCampaignG
        ? 'Start Brokerage Pilot ($99 Mo 1)'
        : 'Select Brokerage Practice',
      buttonClass: 'bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold',
      cardClass: 'border-amber-500/40 bg-slate-900/90',
      features: [
        '10 Client Fleet Workspaces',
        'Unlimited Pre-Bind VIN Scrubs',
        'Co-Branded Agency Portal',
        'Carrier Submission Packets',
        'Unlimited Producer Seats',
      ],
    },
    {
      id: 'custom_enterprise',
      name: 'National Enterprise',
      subtitle: '500+ Units, MGAs & Carriers',
      price: 'Custom',
      billing: '',
      badge: 'CUSTOM SLA',
      badgeClass: 'bg-purple-500 text-white',
      buttonText: 'Request Enterprise Scope',
      buttonClass: 'bg-purple-600 hover:bg-purple-500 text-white font-bold',
      cardClass:
        'border-purple-500/50 bg-gradient-to-b from-purple-950/30 to-slate-900/90',
      features: [
        '500+ Power Units / Unlimited Books',
        'Custom Telematics & ERP Webhooks',
        'Dedicated Loss Control Engineer',
        'Custom Domain & Carrier Portal',
        'SOC2 & Custom MSA / SLA',
      ],
    },
  ];

  const executeStripeCheckout = async (plan: TierPlan, emailToUse: string, companyToUse: string) => {
    const attribution = getActiveCampaignAttribution();
    const campaignActive = attribution.isCampaignG;

    const backendTierKey: 'standard' | 'professional' | 'enterprise' | 'broker' =
      plan.id === 'broker_practice'
        ? (campaignActive ? 'broker' : 'enterprise')
        : (plan.id as 'standard' | 'professional' | 'enterprise');

    setLoadingTier(plan.id);
    setCheckoutError(null);

    await Promise.race([
      trackEvent({
        event: 'checkout_session_started',
        portal,
        metadata: {
          plan_id: backendTierKey,
          ui_plan_id: plan.id,
          plan_name: plan.name,
          price: plan.price,
          customer_email: emailToUse,
          company_name: companyToUse,
          utm_campaign: attribution.utm_campaign || undefined,
        },
      }),
      new Promise((resolve) => setTimeout(resolve, 350)),
    ]);

    try {
      if (onSelectTier) {
        onSelectTier(backendTierKey);
      }

      if (emailToUse && emailToUse.includes('@')) {
        await supabase.from('broker_leads').upsert(
          {
            email: emailToUse.trim().toLowerCase(),
            brokerage_name: companyToUse.trim() || `${portal.toUpperCase()} Workspace`,
            portfolio_size: `Checkout: ${plan.name} (${plan.price})`,
          },
          { onConflict: 'email' }
        );
      }

      const returnPortalPath =
        portal === 'broker' || plan.id === 'broker_practice' ? '/broker' : '/fleet';
      const apiBaseUrl =
        import.meta.env.VITE_API_URL || 'https://ai-safety-recall-system.onrender.com';

      const response = await fetch(`${apiBaseUrl}/api/stripe/create-checkout-session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: emailToUse,
          customer_email: emailToUse,
          tier: backendTierKey,
          ui_plan: plan.id,
          company_name: companyToUse || 'RecallLogic Partner Workspace',
          utm_campaign: attribution.utm_campaign || undefined,
          campaign: attribution.utm_campaign || undefined,
          utm_source: attribution.utm_source || undefined,
          utm_medium: attribution.utm_medium || undefined,
          offer_type: campaignActive ? 'fleet_intro_99' : undefined,
          success_url: `${window.location.origin}${returnPortalPath}?checkout=success&tier=${backendTierKey}`,
          cancel_url: `${window.location.origin}${returnPortalPath}?checkout=cancel`,
        }),
      });

      if (!response.ok) {
        const errBody = await response.text().catch(() => '');
        throw new Error(errBody || `Server responded with ${response.status}`);
      }

      const session = await response.json();

      if (session.url) {
        window.location.href = session.url;
      } else {
        throw new Error('Stripe Checkout URL not returned from backend.');
      }
    } catch (err: any) {
      console.error('Stripe Checkout Error:', err);
      setCheckoutError(
        `Could not connect to Stripe checkout (${err.message || 'network timeout'}). Please retry or email dennis@recalllogic.ai for instant invoice activation.`
      );
    } finally {
      setLoadingTier(null);
    }
  };

  const handlePlanAction = async (plan: TierPlan) => {
    if (plan.id === 'custom_enterprise') {
      await trackEvent({
        event: 'pricing_plan_selected',
        portal,
        metadata: {
          plan_id: 'custom_enterprise',
          plan_name: plan.name,
          billing_cycle: 'annual_custom',
          price: 'Custom',
        },
      });
      window.location.href =
        'mailto:dennis@recalllogic.ai?subject=RecallLogic%20National%20Enterprise%20%2F%20MGA%20Deployment&body=Hi%20Dennis%2C%0A%0AWe%20would%20like%20to%20scope%20an%20Enterprise%20deployment%20for%20our%20fleet%20%2F%20book.%0A%0ACompany%3A%20%0AEstimated%20Power%20Units%3A%20%0ACurrent%20Telematics%20%2F%20Maintenance%20System%3A%20';
      return;
    }

    await trackEvent({
      event: 'pricing_plan_selected',
      portal,
      metadata: {
        plan_id: plan.id,
        plan_name: plan.name,
        price: plan.price,
      },
    });

    if (!checkoutEmail || !checkoutEmail.includes('@')) {
      setPendingPlan(plan);
      return;
    }

    await executeStripeCheckout(plan, checkoutEmail, checkoutCompany);
  };

  const handleConfirmQuickCheckout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingPlan || !checkoutEmail.includes('@')) return;
    await executeStripeCheckout(pendingPlan, checkoutEmail, checkoutCompany);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md font-mono overflow-y-auto">
      <div className="bg-[#0D1322] border border-slate-800 rounded-2xl p-6 max-w-5xl w-full shadow-2xl space-y-6 relative my-auto">
        <div className="flex justify-between items-center border-b border-slate-800 pb-3">
          <div>
            <span className="text-[10px] text-cyan-400 font-bold uppercase tracking-widest">
              {isCampaignG
                ? 'RecallLogic Holiday Pilot — $99 First Month Intro'
                : 'RecallLogic Enterprise Risk & Compliance'}
            </span>
            <h3 className="text-lg font-bold text-white uppercase tracking-wider mt-0.5">
              Select Deployment Tier
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-white transition cursor-pointer text-sm"
          >
            ✕
          </button>
        </div>

        {checkoutError && (
          <div className="p-3 rounded-lg bg-red-950/70 border border-red-600/60 text-red-200 text-xs">
            ⚠️ {checkoutError}
          </div>
        )}

        {pendingPlan ? (
          <form
            onSubmit={handleConfirmQuickCheckout}
            className="max-w-md mx-auto bg-slate-900 border border-cyan-500/50 rounded-xl p-5 space-y-4"
          >
            <div className="flex justify-between items-center border-b border-slate-800 pb-2">
              <span className="text-xs font-bold text-cyan-400 uppercase">
                Provision {pendingPlan.name} ({pendingPlan.price} {pendingPlan.billing})
              </span>
              <button
                type="button"
                onClick={() => setPendingPlan(null)}
                className="text-xs text-slate-400 hover:text-white cursor-pointer"
              >
                ← Back
              </button>
            </div>
            <p className="text-[11px] text-slate-300 leading-relaxed">
              Enter your work email and organization name to provision your workspace immediately after Stripe Checkout.
            </p>
            <div>
              <label className="block text-[10px] text-slate-400 uppercase mb-1">
                Work Email *
              </label>
              <input
                type="email"
                required
                value={checkoutEmail}
                onChange={(e) => setCheckoutEmail(e.target.value)}
                placeholder="you@company.com"
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white focus:border-cyan-400 outline-none"
              />
            </div>
            <div>
              <label className="block text-[10px] text-slate-400 uppercase mb-1">
                Brokerage or Fleet Company Name *
              </label>
              <input
                type="text"
                required
                value={checkoutCompany}
                onChange={(e) => setCheckoutCompany(e.target.value)}
                placeholder="e.g., Brown & Brown / Vanguard Freight"
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white focus:border-cyan-400 outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={loadingTier === pendingPlan.id}
              className="w-full py-2.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs transition cursor-pointer"
            >
              {loadingTier === pendingPlan.id
                ? 'Connecting to Stripe...'
                : `Continue to Secure Stripe Checkout (${pendingPlan.price}) →`}
            </button>
          </form>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 items-stretch">
            {plans.map((plan) => (
              <div
                key={plan.name}
                className={`relative rounded-xl border p-4 flex flex-col justify-between ${plan.cardClass}`}
              >
                {plan.badge && (
                  <div
                    className={`absolute -top-2.5 left-1/2 -translate-x-1/2 px-2.5 py-0.5 rounded-full font-extrabold text-[8px] tracking-wider uppercase font-mono shadow-md whitespace-nowrap ${
                      plan.badgeClass || 'bg-[#06B6D4] text-slate-950'
                    }`}
                  >
                    {plan.badge}
                  </div>
                )}

                <div className="space-y-3">
                  <div>
                    <h4 className="text-sm font-bold text-white font-mono">{plan.name}</h4>
                    <p className="text-[10px] text-slate-400 mt-0.5">{plan.subtitle}</p>
                  </div>

                  <div>
                    <div className="flex items-baseline gap-1 flex-wrap">
                      <span className="text-2xl font-black text-white font-mono">{plan.price}</span>
                      {plan.billing && (
                        <span className="text-[10px] text-slate-400 font-mono">{plan.billing}</span>
                      )}
                    </div>
                    {plan.incentiveCallout && (
                      <p className="mt-1.5 text-[9px] leading-snug text-emerald-400 bg-emerald-950/50 border border-emerald-500/30 rounded px-2 py-1">
                        {plan.incentiveCallout}
                      </p>
                    )}
                  </div>

                  <ul className="space-y-1.5 text-[10px] text-slate-300">
                    {plan.features.map((feat, i) => (
                      <li key={i} className="flex items-start gap-1.5">
                        <span className="text-[#06B6D4] font-bold">✓</span>
                        <span>{feat}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <button
                  type="button"
                  onClick={() => handlePlanAction(plan)}
                  disabled={loadingTier === plan.id}
                  className={`w-full mt-4 py-2 rounded-lg text-xs transition-all font-mono cursor-pointer ${plan.buttonClass}`}
                >
                  {loadingTier === plan.id ? 'Redirecting...' : plan.buttonText}
                </button>
              </div>
            ))}
          </div>
        )}

        <p className="text-[10px] text-slate-500 text-center border-t border-slate-800 pt-3">
          Annual invoicing, ACH wire settlement, and multi-entity MSA terms available on Enterprise &amp; Brokerage tiers.
        </p>
      </div>
    </div>
  );
};

export default PricingUpgradeModal;