// src/utils/telemetry.ts
import { supabase } from '../supabaseClient';

export type TelemetryPortal = 'broker' | 'fleet' | 'evidence_locker' | 'landing';

export type FunnelStage =
  | 'entry'
  | 'sizing'
  | 'proof'
  | 'gate'
  | 'pilot_trial'
  | 'checkout'
  | 'revenue'
  | 'engagement';

export interface TelemetryPayload {
  event: string;
  portal: TelemetryPortal;
  metadata?: Record<string, any>;
}

const VISITOR_STORAGE_KEY = 'rl_visitor_id';
const SESSION_STORAGE_KEY = 'rl_session_id';
const ATTRIBUTION_STORAGE_KEY = 'rl_utm_attribution';
const LOCAL_EVENT_LOG_KEY = 'rl_telemetry_events';
const DEBUG_FLAG_KEY = 'rl_debug_tracking';
const SESSION_START_KEY = 'rl_session_start_ms';
const ACTIVE_DWELL_KEY = 'rl_active_dwell_ms';
const LAST_ACTIVE_TICK_KEY = 'rl_last_active_tick_ms';
const PORTAL_DWELL_KEY = 'rl_portal_dwell_ms';
const LAST_EXIT_SENT_KEY = 'rl_last_exit_sent_ms';
const CURRENT_PORTAL_KEY = 'rl_current_portal';

const API_BASE_URL =
  import.meta.env.VITE_API_URL || 'https://ai-safety-recall-system.onrender.com';

const HIGH_INTENT_EVENTS = new Set([
  // Entry & sizing
  'landing_lane_selected',
  'estimator_interacted',
  'pricing_section_viewed',
  // Proof, AMS workflow & ingestion
  'vin_audit_submitted',
  'live_vin_scanned',
  'vin_preview_audited',
  'certificate_exported',
  'broker_acord_imported',
  'broker_bor_teaser_generated',
  'broker_underwriter_packet_exported',
  'broker_sample_packet_opened',
  'broker_ams_cover_note_copied',
  'broker_ams_csv_exported',
  'broker_conditional_bind_toggled',
  'broker_messy_parser_tested',
  'broker_prospect_teaser_link_copied',
  'broker_prospect_teaser_preview_opened',
  'portfolio_pdf_exported',
  'fleet_csv_batch_scrubbed',
  'fleet_csv_batch_provisioned',
  'fleet_single_vin_checked',
  'fleet_custody_pdf_exported',
  'fleet_shop_workorder_routed',
  'fleet_wo_closeout_simulated',
  'fleet_wo_closeout_jumped',
  'fleet_window_attested',
  'fleetio_oauth_started',
  'fleetio_oauth_connected',
  'fleetio_manual_sync_triggered',
  'fleetio_wo_dispatched',
  // Gates, pilot & leads
  'broker_lead_captured',
  'broker_pilot_cta_clicked',
  'pricing_modal_opened',
  'paywall_gate_triggered',
  'escalation_dispatch_gated',
  'gated_feature_clicked',
  'claim_partner_portal_clicked',
  'broker_client_drilled_down',
  'broker_closeout_nudge_sent',
  'sync_fleetio_modal_opened',
  'share_underwriter_modal_opened',
  'underwriter_link_copied',
  'live_evidence_portal_opened',
  'human_verified_visit',
  // Pilot -> $99 trial -> checkout -> revenue
  'pilot_started',
  'trial_99_started',
  'trial_99_converted',
  'plan_tier_selected',
  'checkout_session_started',
  'checkout_completed',
]);

const EVENT_STAGE_MAP: Record<string, FunnelStage> = {
  sandbox_opened: 'entry',
  landing_opened: 'entry',
  portal_viewed: 'entry',
  landing_lane_selected: 'entry',
  human_verified_visit: 'entry',
  estimator_interacted: 'sizing',
  pricing_section_viewed: 'sizing',
  vin_audit_submitted: 'proof',
  live_vin_scanned: 'proof',
  vin_preview_audited: 'proof',
  certificate_exported: 'proof',
  broker_acord_imported: 'proof',
  broker_bor_teaser_generated: 'proof',
  broker_underwriter_packet_exported: 'proof',
  broker_sample_packet_opened: 'proof',
  broker_ams_cover_note_copied: 'proof',
  broker_ams_csv_exported: 'proof',
  broker_conditional_bind_toggled: 'proof',
  broker_messy_parser_tested: 'proof',
  broker_prospect_teaser_link_copied: 'proof',
  broker_prospect_teaser_preview_opened: 'proof',
  portfolio_pdf_exported: 'proof',
  broker_client_drilled_down: 'proof',
  broker_closeout_nudge_sent: 'proof',
  fleet_csv_batch_scrubbed: 'proof',
  fleet_csv_batch_provisioned: 'proof',
  fleet_single_vin_checked: 'proof',
  fleet_custody_pdf_exported: 'proof',
  fleet_shop_workorder_routed: 'proof',
  fleet_wo_closeout_simulated: 'proof',
  fleet_wo_closeout_jumped: 'proof',
  fleet_window_attested: 'proof',
  fleetio_oauth_started: 'proof',
  fleetio_oauth_connected: 'proof',
  fleetio_manual_sync_triggered: 'proof',
  fleetio_wo_dispatched: 'proof',
  underwriter_link_copied: 'proof',
  live_evidence_portal_opened: 'proof',
  pricing_modal_opened: 'gate',
  paywall_gate_triggered: 'gate',
  escalation_dispatch_gated: 'gate',
  gated_feature_clicked: 'gate',
  broker_lead_captured: 'gate',
  sync_fleetio_modal_opened: 'gate',
  share_underwriter_modal_opened: 'gate',
  broker_pilot_cta_clicked: 'pilot_trial',
  pilot_started: 'pilot_trial',
  trial_99_started: 'pilot_trial',
  trial_99_converted: 'pilot_trial',
  plan_tier_selected: 'checkout',
  checkout_session_started: 'checkout',
  checkout_completed: 'revenue',
  session_engagement_recorded: 'engagement',
};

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

function sanitizeParamValue(raw?: string | null): string {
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
}

function parseSanitizedParams(): URLSearchParams {
  const normalized = (window.location.search || '')
    .replace(/&;+/g, '&')
    .replace(/^\?&;+/, '?')
    .replace(/\]\(https?:.*$/i, '');
  const params = new URLSearchParams(normalized);
  for (const [k, v] of Array.from(params.entries())) {
    if (k.startsWith(';')) {
      const cleanKey = k.replace(/^;+/, '');
      if (cleanKey && !params.get(cleanKey)) {
        params.set(cleanKey, v);
      }
    }
  }
  return params;
}

function isDebugEnabled(): boolean {
  try {
    const params = parseSanitizedParams();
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
    if (path.includes('fleet') || path.includes('taskboard')) return 'fleet';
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

function getOrCreateSessionId(): string {
  try {
    let id = sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!id) {
      id = `ses_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      sessionStorage.setItem(SESSION_STORAGE_KEY, id);
    }
    return id;
  } catch {
    return `ses_anon_${Date.now().toString(36)}`;
  }
}

export function getSessionAttribution(): Record<string, string> {
  try {
    const params = parseSanitizedParams();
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
      'broker_name',
      'dot',
      'email',
      'company',
      'brokerage',
      'simulateCloseout',
      'pilot',
    ];

    let updated = false;
    keys.forEach((key) => {
      const val = sanitizeParamValue(params.get(key));
      if (val && existing[key] !== val) {
        existing[key] = val;
        updated = true;
      }
    });

    const rawEmail = sanitizeParamValue(params.get('email') || existing.email);
    if (rawEmail && rawEmail.includes('@') && !rawEmail.includes('{{')) {
      const cleanEmail = rawEmail.trim().toLowerCase();
      if (existing.prospect_email !== cleanEmail) {
        existing.prospect_email = cleanEmail;
        updated = true;
      }
    }

    const rawCompany = sanitizeParamValue(
      params.get('company') ||
        params.get('org') ||
        params.get('brokerage') ||
        params.get('broker_name') ||
        params.get('broker') ||
        existing.company ||
        existing.org ||
        existing.brokerage ||
        existing.broker_name ||
        existing.broker
    );
    if (rawCompany && !rawCompany.includes('{{')) {
      const cleanCompany = rawCompany.trim();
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

export async function trackAction(
  portal: TelemetryPortal,
  event: string,
  metadata: Record<string, any> = {}
): Promise<void> {
  const toggleState =
    typeof metadata.simulated_closed === 'boolean'
      ? `:${metadata.simulated_closed}`
      : typeof metadata.enabled === 'boolean'
      ? `:${metadata.enabled}`
      : typeof metadata.attested === 'boolean'
      ? `:${metadata.attested}`
      : '';
  const dedupeIdentity =
    (metadata.vin || metadata.account_name || metadata.source || metadata.plan_id || '') +
    toggleState;
  const key = `${portal}:${event}:${dedupeIdentity}`;
  const now = Date.now();
  const prev = recentActionTimestamps.get(key) || 0;
  if (now - prev < 800) return;

  if (recentActionTimestamps.size > 250) {
    const cutoff = now - 60_000;
    for (const [k, ts] of recentActionTimestamps.entries()) {
      if (ts < cutoff) recentActionTimestamps.delete(k);
    }
  }
  recentActionTimestamps.set(key, now);

  await trackEvent({ event, portal, metadata });
}

export async function trackFunnelStep(
  portal: TelemetryPortal,
  stage: FunnelStage,
  event: string,
  metadata: Record<string, any> = {}
): Promise<void> {
  await trackAction(portal, event, { funnel_stage: stage, ...metadata });
}

function buildTelemetryRecord({
  event,
  portal,
  metadata = {},
}: TelemetryPayload) {
  const visitorId = getOrCreateVisitorId();
  const sessionId = getOrCreateSessionId();
  const attribution = getSessionAttribution();
  const { activeDwellMs, totalDwellMs, portalDwellMs, portalDwellBreakdown } =
    syncActiveDwell(portal);
  const { botFiltered, botReason } = detectBotSignal(attribution);
  const isHighIntent =
    (Boolean(metadata.is_high_intent) || HIGH_INTENT_EVENTS.has(event)) && !botFiltered;
  const funnelStage = metadata.funnel_stage || EVENT_STAGE_MAP[event] || 'engagement';
  const timestamp = new Date().toISOString();

  const resolvedEmail =
    metadata.email || metadata.prospect_email || attribution.prospect_email || null;
  const resolvedCompany =
    metadata.company_name ||
    metadata.brokerage_name ||
    metadata.fleet_name ||
    metadata.org ||
    attribution.prospect_company ||
    null;

  return {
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
      session_id: sessionId,
      funnel_stage: funnelStage,
      email: resolvedEmail,
      company_name: resolvedCompany,
      referrer_domain: attribution.referrer
        ? (() => {
            try {
              return new URL(attribution.referrer).hostname;
            } catch {
              return attribution.referrer;
            }
          })()
        : 'direct',
      dwell_ms: activeDwellMs,
      active_dwell_ms: activeDwellMs,
      dwell_seconds: Number((activeDwellMs / 1000).toFixed(2)),
      total_dwell_ms: totalDwellMs,
      portal_dwell_ms: portalDwellMs,
      portal_dwell_breakdown: portalDwellBreakdown,
      bot_filtered: botFiltered,
      bot_reason: botReason,
      is_high_intent: isHighIntent,
      is_paid: Boolean(metadata.is_paid ?? false),
      visibility_state: typeof document !== 'undefined' ? document.visibilityState : 'unknown',
      user_agent: navigator.userAgent,
      screen_width: window.innerWidth,
    },
    created_at: timestamp,
  };
}

function sendUnloadBeacon(record: Record<string, any>): void {
  try {
    const endpoint = `${API_BASE_URL}/api/telemetry/beacon`;
    const body = JSON.stringify(record);
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const blob = new Blob([body], { type: 'application/json' });
      if (navigator.sendBeacon(endpoint, blob)) {
        return;
      }
    }
    void fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Ignore unload beacon failures
  }
}

export async function trackEvent({
  event,
  portal,
  metadata = {},
}: TelemetryPayload): Promise<void> {
  const debug = isDebugEnabled();
  const record = buildTelemetryRecord({ event, portal, metadata });
  const botFiltered = Boolean(record.metadata.bot_filtered);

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

  if ((event === 'sandbox_opened' || event === 'landing_opened') && !botFiltered) {
    window.setTimeout(() => {
      if (document.visibilityState === 'visible') {
        void trackEvent({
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

    const record = buildTelemetryRecord({
      event: 'session_engagement_recorded',
      portal,
      metadata: {
        funnel_stage: 'engagement',
        flush_reason: reason,
        active_dwell_ms: activeDwellMs,
        dwell_seconds: Number((activeDwellMs / 1000).toFixed(2)),
        total_dwell_ms: totalDwellMs,
        portal_dwell_ms: portalDwellMs,
        portal_dwell_breakdown: portalDwellBreakdown,
      },
    });

    sendUnloadBeacon(record);
    void supabase.from('sandbox_events').insert([record]).then(
      () => {},
      () => {}
    );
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