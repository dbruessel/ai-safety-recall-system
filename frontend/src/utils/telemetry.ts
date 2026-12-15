// src/utils/telemetry.ts
import { supabase } from '../supabaseClient';

export type TelemetryPortal = 'broker' | 'fleet' | 'evidence_locker' | 'landing';

export interface TelemetryPayload {
  event: string;
  portal: TelemetryPortal;
  metadata?: Record<string, any>;
}

const VISITOR_STORAGE_KEY = 'rl_visitor_id';
const ATTRIBUTION_STORAGE_KEY = 'rl_utm_attribution';
const LOCAL_EVENT_LOG_KEY = 'rl_telemetry_events';
const DEBUG_FLAG_KEY = 'rl_debug_tracking';
const SESSION_START_KEY = 'rl_session_start_ms';
const ACTIVE_DWELL_KEY = 'rl_active_dwell_ms';
const LAST_ACTIVE_TICK_KEY = 'rl_last_active_tick_ms';
const PORTAL_DWELL_KEY = 'rl_portal_dwell_ms';
const LAST_EXIT_SENT_KEY = 'rl_last_exit_sent_ms';
const CURRENT_PORTAL_KEY = 'rl_current_portal';

const HIGH_INTENT_EVENTS = new Set([
  // Existing core events
  'vin_audit_submitted',
  'live_vin_scanned',
  'certificate_exported',
  'broker_lead_captured',
  'pricing_modal_opened',
  'claim_partner_portal_clicked',
  'broker_client_drilled_down',
  'sync_fleetio_modal_opened',
  'human_verified_visit',
  // Pricing & Checkout Funnel
  'pricing_section_viewed',
  'plan_tier_selected',
  'checkout_session_started',
  'checkout_completed',
  // New /broker Feature Actions
  'broker_acord_imported',
  'broker_bor_teaser_generated',
  'broker_closeout_nudge_sent',
  'broker_underwriter_packet_exported',
  // New /fleet Feature Actions
  'fleet_csv_batch_scrubbed',
  'fleet_single_vin_checked',
  'fleet_custody_pdf_exported',
  'fleet_shop_workorder_routed',
]);

const BOT_UA_PATTERNS = [
  /headlesschrome/i,
  /phantomjs/i,
  /puppeteer/i,
  /playwright/i,
  /selenium/i,
  /proofpoint/i,
  /mimecast/i,
  /barracuda/i,
  /safelinks/i,
  /urldefense/i,
  /defender/i,
  /bot\b/i,
  /crawler/i,
  /spider/i,
  /curl\//i,
  /wget\//i,
  /python-requests/i,
  /aiohttp/i,
  /go-http-client/i,
  /lighthouse/i,
  /pagespeed/i,
  /meta-webindexer/i,
  /dataprovider/i,
];

const recentActionTimestamps = new Map<string, number>();

function isDebugEnabled(): boolean {
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('debug_tracking') === 'true') {
      sessionStorage.setItem(DEBUG_FLAG_KEY, 'true');
      return true;
    }
    return sessionStorage.getItem(DEBUG_FLAG_KEY) === 'true';
  } catch {
    return false;
  }
}

function getCurrentPortal(fallback?: TelemetryPortal): TelemetryPortal {
  if (fallback) {
    try {
      sessionStorage.setItem(CURRENT_PORTAL_KEY, fallback);
    } catch {
      // Ignore storage errors
    }
    return fallback;
  }

  try {
    const stored = sessionStorage.getItem(CURRENT_PORTAL_KEY) as TelemetryPortal | null;
    if (stored) return stored;
  } catch {
    // Ignore storage errors
  }

  if (typeof window !== 'undefined') {
    const path = window.location.pathname.toLowerCase();
    if (path.includes('broker')) return 'broker';
    if (path.includes('fleet')) return 'fleet';
    if (path.includes('evidence') || path.includes('locker')) return 'evidence_locker';
  }
  return 'landing';
}

function readPortalDwellMap(): Record<string, number> {
  try {
    const raw = sessionStorage.getItem(PORTAL_DWELL_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function syncActiveDwell(currentPortal?: TelemetryPortal): {
  activeDwellMs: number;
  totalDwellMs: number;
  portalDwellMs: number;
  portalDwellBreakdown: Record<string, number>;
} {
  try {
    const now = Date.now();
    const activePortal = getCurrentPortal(currentPortal);

    const sessionStartRaw = sessionStorage.getItem(SESSION_START_KEY);
    const sessionStart = sessionStartRaw ? Number(sessionStartRaw) : now;
    if (!sessionStartRaw) {
      sessionStorage.setItem(SESSION_START_KEY, String(now));
    }

    let activeDwell = Number(sessionStorage.getItem(ACTIVE_DWELL_KEY) || '0');
    const lastTickRaw = sessionStorage.getItem(LAST_ACTIVE_TICK_KEY);
    const portalMap = readPortalDwellMap();

    const isVisible = typeof document !== 'undefined' && document.visibilityState === 'visible';
    const hasFocus =
      typeof document !== 'undefined' && typeof document.hasFocus === 'function'
        ? document.hasFocus()
        : true;

    if (lastTickRaw && isVisible && hasFocus) {
      const lastTick = Number(lastTickRaw);
      // Cap a single elapsed interval at 5 minutes to prevent huge jumps after sleep/hibernate
      const delta = Math.max(0, Math.min(now - lastTick, 5 * 60 * 1000));
      activeDwell += delta;
      portalMap[activePortal] = (portalMap[activePortal] || 0) + delta;
    }

    sessionStorage.setItem(ACTIVE_DWELL_KEY, String(activeDwell));
    sessionStorage.setItem(LAST_ACTIVE_TICK_KEY, String(now));
    sessionStorage.setItem(PORTAL_DWELL_KEY, JSON.stringify(portalMap));

    const roundedActive = Math.max(0, Math.round(activeDwell));
    const totalDwellMs = Math.max(0, now - sessionStart);
    const portalDwellMs = Math.max(0, Math.round(portalMap[activePortal] || 0));

    const roundedBreakdown: Record<string, number> = {};
    for (const [key, val] of Object.entries(portalMap)) {
      roundedBreakdown[key] = Math.max(0, Math.round(Number(val) || 0));
    }

    return {
      activeDwellMs: roundedActive,
      totalDwellMs,
      portalDwellMs,
      portalDwellBreakdown: roundedBreakdown,
    };
  } catch {
    return {
      activeDwellMs: 0,
      totalDwellMs: 0,
      portalDwellMs: 0,
      portalDwellBreakdown: {},
    };
  }
}

function getSessionDwellMs(currentPortal?: TelemetryPortal): number {
  return syncActiveDwell(currentPortal).activeDwellMs;
}

function detectBotSignal(attribution: Record<string, string>): {
  botFiltered: boolean;
  botReason: string | null;
} {
  try {
    const ua = navigator.userAgent || '';

    if ((navigator as any).webdriver) {
      return { botFiltered: true, botReason: 'navigator_webdriver' };
    }

    for (const pattern of BOT_UA_PATTERNS) {
      if (pattern.test(ua)) {
        return { botFiltered: true, botReason: `ua_match:${pattern.source}` };
      }
    }

    if (window.innerWidth === 0 || window.innerHeight === 0) {
      return { botFiltered: true, botReason: 'zero_viewport' };
    }

    // Detect ROT13 gateway-rewritten UTMs (e.g., utm_source=vafgbagyl)
    if (attribution.utm_source === 'vafgbagyl') {
      return { botFiltered: true, botReason: 'rot13_security_scanner' };
    }

    return { botFiltered: false, botReason: null };
  } catch {
    return { botFiltered: false, botReason: null };
  }
}

function getOrCreateVisitorId(): string {
  try {
    let id = localStorage.getItem(VISITOR_STORAGE_KEY);
    if (!id) {
      id = `vis_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
      localStorage.setItem(VISITOR_STORAGE_KEY, id);
    }
    return id;
  } catch {
    return `vis_anon_${Date.now().toString(36)}`;
  }
}

export function getSessionAttribution(): Record<string, string> {
  try {
    const params = new URLSearchParams(window.location.search);
    const existingRaw = sessionStorage.getItem(ATTRIBUTION_STORAGE_KEY);
    const existing: Record<string, string> = existingRaw ? JSON.parse(existingRaw) : {};

    const keys = [
      'utm_source',
      'utm_medium',
      'utm_campaign',
      'utm_content',
      'utm_term',
      'fleet',
      'org',
      'from',
      'demo',
      'broker',
      'email',
      'company',
      'brokerage',
    ];

    let updated = false;
    keys.forEach((key) => {
      const val = params.get(key);
      if (val) {
        existing[key] = val.trim();
        updated = true;
      }
    });

    // Normalize prospect identity across pages (even when URL params change on drill-down)
    const rawEmail = params.get('email') || existing.email;
    if (rawEmail && rawEmail.includes('@') && !rawEmail.includes('{{')) {
      const cleanEmail = rawEmail.trim().toLowerCase();
      if (existing.prospect_email !== cleanEmail) {
        existing.prospect_email = cleanEmail;
        updated = true;
      }
    }

    const rawCompany =
      params.get('company') ||
      params.get('org') ||
      params.get('brokerage') ||
      params.get('broker') ||
      existing.company ||
      existing.org ||
      existing.brokerage ||
      existing.broker;
    if (rawCompany && !rawCompany.includes('{{')) {
      const cleanCompany = decodeURIComponent(rawCompany).trim();
      if (existing.prospect_company !== cleanCompany) {
        existing.prospect_company = cleanCompany;
        updated = true;
      }
    }

    if (!existing.landing_path) {
      existing.landing_path = window.location.pathname + window.location.search;
      updated = true;
    }

    if (!existing.referrer && document.referrer) {
      existing.referrer = document.referrer;
      updated = true;
    }

    if (updated) {
      sessionStorage.setItem(ATTRIBUTION_STORAGE_KEY, JSON.stringify(existing));
    }

    return existing;
  } catch {
    return {};
  }
}

/**
 * Captures outbound prospect email + company from URL params (or sessionStorage)
 * and upserts into Supabase `broker_leads` across any portal page.
 */
export async function captureOutboundLead(
  portal: TelemetryPortal,
  defaultSourceLabel = 'Outbound Click'
): Promise<{ email?: string; company?: string }> {
  const attribution = getSessionAttribution();
  const { botFiltered } = detectBotSignal(attribution);
  if (botFiltered) {
    return { company: attribution.prospect_company };
  }

  const cleanEmail = attribution.prospect_email;
  const cleanCompany = attribution.prospect_company || `${portal.toUpperCase()} Prospect`;

  if (!cleanEmail || !cleanEmail.includes('@')) {
    return { company: attribution.prospect_company };
  }

  try {
    const { error } = await supabase.from('broker_leads').upsert(
      {
        email: cleanEmail,
        brokerage_name: cleanCompany,
        portfolio_size: defaultSourceLabel,
      },
      { onConflict: 'email', ignoreDuplicates: true }
    );

    if (!error) {
      await trackEvent({
        event: 'outbound_lead_captured',
        portal,
        metadata: { email: cleanEmail, brokerage_name: cleanCompany, source_label: defaultSourceLabel },
      });
    }
  } catch (err) {
    if (isDebugEnabled()) {
      console.error('[RecallLogic Telemetry] Outbound lead capture error:', err);
    }
  }

  return { email: cleanEmail, company: attribution.prospect_company };
}

/**
 * Deduplicated wrapper for interactive UI clicks (pricing modals, Stripe checkout, CSV/ACORD uploads, PDF exports).
 * Prevents duplicate rows if a user double-clicks within 1,500ms.
 */
export async function trackAction(
  portal: TelemetryPortal,
  event: string,
  metadata: Record<string, any> = {}
): Promise<void> {
  const key = `${portal}:${event}:${JSON.stringify(metadata)}`;
  const now = Date.now();
  const prev = recentActionTimestamps.get(key) || 0;
  if (now - prev < 1500) return;
  recentActionTimestamps.set(key, now);

  await trackEvent({ event, portal, metadata });
}

export async function trackEvent({
  event,
  portal,
  metadata = {},
}: TelemetryPayload): Promise<void> {
  const debug = isDebugEnabled();
  const visitorId = getOrCreateVisitorId();
  const attribution = getSessionAttribution();
  const { activeDwellMs, totalDwellMs, portalDwellMs, portalDwellBreakdown } =
    syncActiveDwell(portal);
  const { botFiltered, botReason } = detectBotSignal(attribution);
  const isHighIntent = HIGH_INTENT_EVENTS.has(event) && !botFiltered;
  const timestamp = new Date().toISOString();

  const record = {
    visitor_id: visitorId,
    event_name: event,
    portal,
    page_url: window.location.href,
    utm_source: attribution.utm_source || 'direct',
    utm_campaign: attribution.utm_campaign || 'untagged',
    utm_content: attribution.utm_content || '',
    metadata: {
      ...attribution,
      ...metadata,
      dwell_ms: activeDwellMs,
      active_dwell_ms: activeDwellMs,
      total_dwell_ms: totalDwellMs,
      portal_dwell_ms: portalDwellMs,
      portal_dwell_breakdown: portalDwellBreakdown,
      bot_filtered: botFiltered,
      bot_reason: botReason,
      is_high_intent: isHighIntent,
      visibility_state: typeof document !== 'undefined' ? document.visibilityState : 'unknown',
      user_agent: navigator.userAgent,
      screen_width: window.innerWidth,
    },
    created_at: timestamp,
  };

  // 1. Store locally in browser LocalStorage for instant inspection
  try {
    const prevRaw = localStorage.getItem(LOCAL_EVENT_LOG_KEY);
    const prev = prevRaw ? JSON.parse(prevRaw) : [];
    prev.unshift(record);
    localStorage.setItem(LOCAL_EVENT_LOG_KEY, JSON.stringify(prev.slice(0, 100)));
  } catch {
    // Ignore storage quota errors
  }

  if (debug) {
    console.info('[RecallLogic Telemetry] Firing event:', record);
  }

  // 2. Insert into Supabase `sandbox_events`
  try {
    const { error } = await supabase.from('sandbox_events').insert([record]);
    if (error && debug) {
      console.error('[RecallLogic Telemetry] Supabase insert error:', error.message, error);
    }
  } catch (err) {
    if (debug) {
      console.error('[RecallLogic Telemetry] Unexpected insert exception:', err);
    }
  }

  // 3. For initial page opens by non-bot browsers, verify human dwell (>2.2s visible)
  if ((event === 'sandbox_opened' || event === 'landing_opened') && !botFiltered) {
    window.setTimeout(() => {
      if (document.visibilityState === 'visible') {
        trackEvent({
          event: 'human_verified_visit',
          portal,
          metadata: {
            initial_event: event,
            verified_dwell_ms: getSessionDwellMs(portal),
          },
        });
      }
    }, 2200);
  }
}

/**
 * Registers visibilitychange, focus/blur, and pagehide listeners to accumulate
 * active visible time and record a `session_engagement_recorded` event when a
 * visitor leaves or backgrounds the tab.
 */
export function initEngagementFlushListeners(
  defaultPortal: TelemetryPortal = 'landing'
): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  getCurrentPortal(defaultPortal);
  syncActiveDwell(defaultPortal);

  if ((window as any).__rlEngagementFlushBound) return;
  (window as any).__rlEngagementFlushBound = true;

  const flushEngagement = (reason: 'visibility_hidden' | 'pagehide') => {
    const attribution = getSessionAttribution();
    const { botFiltered } = detectBotSignal(attribution);
    if (botFiltered) return;

    const portal = getCurrentPortal(defaultPortal);
    const { activeDwellMs, totalDwellMs, portalDwellMs, portalDwellBreakdown } =
      syncActiveDwell(portal);

    // Avoid noise on sub-second accidental hits
    if (activeDwellMs < 1000) return;

    const now = Date.now();
    const lastSentRaw = sessionStorage.getItem(LAST_EXIT_SENT_KEY);
    if (lastSentRaw) {
      const [lastSentAtStr, lastSentDwellStr] = lastSentRaw.split(':');
      const lastSentAt = Number(lastSentAtStr || '0');
      const lastSentDwell = Number(lastSentDwellStr || '0');
      if (now - lastSentAt < 1500 && Math.abs(activeDwellMs - lastSentDwell) < 1500) {
        return;
      }
    }
    sessionStorage.setItem(LAST_EXIT_SENT_KEY, `${now}:${activeDwellMs}`);

    void trackEvent({
      event: 'session_engagement_recorded',
      portal,
      metadata: {
        flush_reason: reason,
        active_dwell_ms: activeDwellMs,
        total_dwell_ms: totalDwellMs,
        portal_dwell_ms: portalDwellMs,
        portal_dwell_breakdown: portalDwellBreakdown,
      },
    });
  };

  document.addEventListener('visibilitychange', () => {
    const portal = getCurrentPortal(defaultPortal);
    if (document.visibilityState === 'hidden') {
      flushEngagement('visibility_hidden');
    } else if (document.visibilityState === 'visible') {
      syncActiveDwell(portal);
    }
  });

  window.addEventListener('focus', () => {
    syncActiveDwell(getCurrentPortal(defaultPortal));
  });

  window.addEventListener('blur', () => {
    syncActiveDwell(getCurrentPortal(defaultPortal));
  });

  window.addEventListener('pagehide', () => {
    flushEngagement('pagehide');
  });
}