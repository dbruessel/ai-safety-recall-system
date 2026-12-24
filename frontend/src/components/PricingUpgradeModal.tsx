import React, { useState, useEffect } from 'react';
import { supabase } from '../supabaseClient';
import { trackEvent, trackAction, getSessionAttribution } from '../utils/telemetry';

const CAMPAIGN_G_ID = 'campaign_g_warm_brokers_pilot';
const BOOKING_URL =
  import.meta.env.VITE_BOOKING_URL ||
  'https://calendar.app.google/vH4ZoHkb7Yev7mQr6';

export interface PricingUpgradeModalProps {
  isOpen: boolean;
  onClose: () => void;
  portal?: 'broker' | 'fleet' | 'evidence_locker';
  onSelectTier?: (tierId: 'growth' | 'enterprise' | 'broker') => void;
}

interface TierPlan {
  id: 'growth' | 'enterprise' | 'broker' | 'custom_enterprise';
  name: string;
  subtitle: string;
  price: string;
  billing: string;
  badge?: string;
  badgeClass?: string;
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

export const PricingUpgradeModal: React.FC<PricingUpgradeModalProps> = ({
  isOpen,
  onClose,
  portal = 'fleet',
  onSelectTier,
}) => {
  const [loadingTier, setLoadingTier] = useState<string | null>(null);
  const [checkoutEmail, setCheckoutEmail] = useState<string>('');
  const [checkoutCompany, setCheckoutCompany] = useState<string>('');
  const [pendingPlan, setPendingPlan] = useState<TierPlan | null>(null);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setCheckoutError(null);
    setPendingPlan(null);

    try {
      localStorage.removeItem('rl_utm_campaign');
      localStorage.removeItem('rl_utm_source');
      localStorage.removeItem('rl_utm_medium');
      localStorage.removeItem('rl_referring_broker');
    } catch {
      // Ignore storage restrictions
    }

    const hydrateIdentity = async () => {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      const attribution = getSessionAttribution();
      const params = new URLSearchParams(window.location.search);
      const urlFleet = (params.get('fleet') || params.get('org') || '').trim();
      const persistedEmail = (
        sessionStorage.getItem('rl_prospect_email') ||
        attribution.prospect_email ||
        ''
      ).trim();
      const persistedCompany = (
        sessionStorage.getItem('rl_prospect_company') ||
        attribution.prospect_company ||
        ''
      ).trim();

      const resolvedEmail = user?.email || persistedEmail || '';
      const resolvedCompany =
        user?.user_metadata?.company_name || urlFleet || persistedCompany || '';

      if (resolvedEmail) setCheckoutEmail(resolvedEmail);
      if (resolvedCompany) setCheckoutCompany(resolvedCompany);
    };

    hydrateIdentity();
  }, [isOpen]);

  if (!isOpen) return null;

  const activeAttr = getActiveCampaignAttribution();
  const isBrokerView = portal === 'broker';
  // Only show the $99 fleet intro offer if explicitly on the fleet portal
  const showFleetIntro99 = !isBrokerView && activeAttr.isCampaignG;

  const plans: TierPlan[] = [
    {
      id: 'growth',
      name: 'Growth Fleet',
      subtitle: 'Compliance Essentials',
      price: showFleetIntro99 ? '$99' : '$495',
      billing: showFleetIntro99 ? '/ 30-day pilot' : '/mo',
      badge: showFleetIntro99 ? '30-DAY PILOT OFFER' : undefined,
      badgeClass: showFleetIntro99 ? 'bg-emerald-400 text-slate-950' : undefined,
      buttonText: showFleetIntro99
        ? 'Activate $99 30-Day Pilot →'
        : 'Select Growth Fleet',
      buttonClass: showFleetIntro99
        ? 'bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-bold'
        : 'bg-slate-800 hover:bg-slate-700 text-slate-200',
      cardClass: showFleetIntro99
        ? 'border-emerald-400/80 bg-gradient-to-b from-emerald-950/40 to-slate-900/90'
        : 'border-slate-800 bg-slate-900/90',
      features: [
        'Up to 100 Power Units',
        'Continuous NHTSA Defect Feed',
        'CSV & Bulk VIN Roster Sync',
        '2-Way Fleetio Work-Order Sync',
        'Underwriter Evidence Locker',
      ],
    },
    {
      id: 'enterprise',
      name: 'Enterprise Fleet',
      subtitle: 'Multi-Hub Risk Defense',
      price: '$1,450',
      billing: '/mo',
      badge: !isBrokerView ? 'MOST POPULAR' : undefined,
      badgeClass: 'bg-[#06B6D4] text-slate-950',
      popular: !isBrokerView,
      buttonText: 'Select Enterprise Fleet',
      buttonClass: !isBrokerView
        ? 'bg-[#06B6D4] hover:bg-cyan-400 text-slate-950 font-bold'
        : 'bg-slate-800 hover:bg-slate-700 text-slate-200',
      cardClass: !isBrokerView
        ? 'border-cyan-500/80 bg-gradient-to-b from-cyan-950/40 to-slate-900/90 shadow-xl shadow-cyan-950/50'
        : 'border-slate-800 bg-slate-900/90',
      features: [
        'Up to 250 Power Units',
        'API & Webhook Roster Ingestion',
        'Multi-Terminal Division Rollups',
        'Unmasked PDF Underwriter Reports',
        'Carrier Submission & Audit Evidence',
      ],
    },
    {
      id: 'broker',
      name: 'Brokerage Practice',
      subtitle: 'White-Label Command',
      price: '$995',
      billing: '/mo',
      badge: isBrokerView ? 'RECOMMENDED FOR BROKERS' : 'AGENCY PARTNER',
      badgeClass: isBrokerView
        ? 'bg-emerald-400 text-slate-950'
        : 'bg-amber-500 text-slate-950',
      popular: isBrokerView,
      buttonText: 'Select Brokerage Practice',
      buttonClass: isBrokerView
        ? 'bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-bold'
        : 'bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold',
      cardClass: isBrokerView
        ? 'border-emerald-400/80 bg-gradient-to-b from-emerald-950/40 to-slate-900/90 shadow-xl shadow-emerald-950/50'
        : 'border-amber-500/40 bg-slate-900/90',
      features: [
        '10 Client Fleet Workspaces',
        'Unlimited Pre-Bind VIN Scrubs',
        'Co-Branded Agency Audit PDFs',
        'Unlimited Producer Seats',
        '$100/mo credit per referred paid fleet (up to 5)',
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
      buttonText: 'Book Enterprise Walkthrough',
      buttonClass: 'bg-purple-600 hover:bg-purple-500 text-white font-bold',
      cardClass:
        'border-purple-500/50 bg-gradient-to-b from-purple-950/30 to-slate-900/90',
      features: [
        '10+ Client Fleets or 500+ Power Units',
        'Priority Telematics Rollout & ERP Webhooks',
        'Dedicated Loss Control Onboarding',
        'Custom Domain & Carrier Portal',
        'Custom MSA & Enterprise SLA',
      ],
    },
  ];

  const executeStripeCheckout = async (
    plan: TierPlan,
    emailToUse: string,
    companyToUse: string
  ) => {
    const attribution = getActiveCampaignAttribution();
    const isFleetIntro99Checkout =
      portal !== 'broker' && attribution.isCampaignG && plan.id === 'growth';
    const backendTierKey = plan.id as 'growth' | 'enterprise' | 'broker';

    setLoadingTier(plan.id);
    setCheckoutError(null);

    const cleanEmail = emailToUse.trim().toLowerCase();
    const cleanCompany = companyToUse.trim() || `${portal.toUpperCase()} Workspace`;

    sessionStorage.setItem('rl_prospect_email', cleanEmail);
    sessionStorage.setItem('rl_prospect_company', cleanCompany);

    await Promise.race([
      trackEvent({
        event: 'checkout_session_started',
        portal,
        metadata: {
          plan_id: backendTierKey,
          ui_plan_id: plan.id,
          plan_name: plan.name,
          price: isFleetIntro99Checkout ? '$99' : plan.price,
          prospect_email: cleanEmail,
          prospect_company: cleanCompany,
          customer_email: cleanEmail,
          company_name: cleanCompany,
          utm_campaign: attribution.utm_campaign || undefined,
          referring_broker: attribution.referringBroker || undefined,
        },
      }),
      new Promise((resolve) => setTimeout(resolve, 350)),
    ]);

    try {
      if (onSelectTier) {
        onSelectTier(backendTierKey);
      }

      if (cleanEmail && cleanEmail.includes('@')) {
        await supabase.from('broker_leads').upsert(
          {
            email: cleanEmail,
            brokerage_name: cleanCompany,
            portfolio_size: `Checkout: ${plan.name} (${
              isFleetIntro99Checkout ? '$99 intro' : plan.price
            })${
              attribution.referringBroker
                ? ` [via ${attribution.referringBroker}]`
                : ''
            }`,
          },
          { onConflict: 'email' }
        );
      }

      const encodedCompany = encodeURIComponent(cleanCompany);
      const encodedEmail = encodeURIComponent(cleanEmail);
      const successUrl =
        portal === 'broker' || plan.id === 'broker'
          ? `${window.location.origin}/broker?checkout=success&tier=${backendTierKey}&broker_name=${encodedCompany}&company=${encodedCompany}&email=${encodedEmail}`
          : `${window.location.origin}/fleet?checkout=success&tier=${backendTierKey}&company=${encodedCompany}&email=${encodedEmail}`;

      const cancelUrl =
        portal === 'broker' || plan.id === 'broker'
          ? `${window.location.origin}/broker?checkout=cancel`
          : `${window.location.origin}/fleet?checkout=cancel`;

      const apiBaseUrl =
        import.meta.env.VITE_API_URL ||
        'https://ai-safety-recall-system.onrender.com';

      const response = await fetch(
        `${apiBaseUrl}/api/stripe/create-checkout-session`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: cleanEmail,
            customer_email: cleanEmail,
            tier: backendTierKey,
            ui_plan: plan.id,
            company_name: cleanCompany,
            utm_campaign:
              attribution.utm_campaign ||
              (attribution.isCampaignG ? CAMPAIGN_G_ID : undefined),
            campaign:
              attribution.utm_campaign ||
              (attribution.isCampaignG ? CAMPAIGN_G_ID : undefined),
            utm_source: attribution.utm_source || undefined,
            utm_medium: attribution.utm_medium || undefined,
            referring_broker: attribution.referringBroker || undefined,
            offer_type: isFleetIntro99Checkout ? 'fleet_intro_99' : undefined,
            success_url: successUrl,
            cancel_url: cancelUrl,
          }),
        }
      );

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
        `Could not connect to Stripe checkout (${
          err.message || 'network timeout'
        }). Please retry or email dennis@recalllogic.ai for instant invoice activation.`
      );
    } finally {
      setLoadingTier(null);
    }
  };

  const handlePlanAction = async (plan: TierPlan) => {
    if (plan.id === 'custom_enterprise') {
      await trackAction(portal, 'plan_tier_selected', {
        plan_id: 'custom_enterprise',
        plan_name: plan.name,
        billing_cycle: 'annual_custom',
        price: 'Custom',
      });
      await trackAction(portal, 'book_demo_clicked', {
        source: 'custom_enterprise_card',
      });
      window.open(BOOKING_URL, '_blank', 'noopener,noreferrer');
      return;
    }

    await trackAction(portal, 'plan_tier_selected', {
      plan_id: plan.id,
      plan_name: plan.name,
      price: plan.price,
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
              RecallLogic Enterprise Risk &amp; Compliance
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
                Provision {pendingPlan.name} ({pendingPlan.price}
                {pendingPlan.billing ? ` ${pendingPlan.billing}` : ''})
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
                : `Continue to Secure Stripe Checkout (${pendingPlan.price}${
                    pendingPlan.billing ? ` ${pendingPlan.billing}` : ''
                  }) →`}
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

                  <div className="flex items-baseline gap-0.5">
                    <span className="text-2xl font-black text-white font-mono">{plan.price}</span>
                    {plan.billing && (
                      <span className="text-[10px] text-slate-400 font-mono">{plan.billing}</span>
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

        <p className="text-[10px] text-slate-400 text-center border-t border-slate-800 pt-3">
          Annual invoicing, ACH wire settlement, and multi-entity MSA terms available —{' '}
          <a
            href={BOOKING_URL}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() =>
              trackAction(portal, 'book_demo_clicked', {
                source: 'pricing_modal_footer',
              })
            }
            className="text-cyan-400 hover:text-cyan-300 underline font-bold"
          >
            Book a 10-min live deployment &amp; MSA walkthrough with Dennis →
          </a>
        </p>
      </div>
    </div>
  );
};

export default PricingUpgradeModal;