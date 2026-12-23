import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  ShieldAlert,
  Building2,
  FileText,
  Share2,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  TrendingUp,
  DollarSign,
  Info,
  X,
  CheckCircle2,
  Wrench,
  Radio,
  Plug,
  Mail,
  Sparkles,
  Search,
  Loader2,
  Copy,
  Check,
  ClipboardList,
  Upload,
  Truck,
  ExternalLink,
  FolderCheck,
  Clock,
  AlertTriangle,
  Send,
} from "lucide-react";
import { FleetioIntegrationModal } from "./FleetioIntegrationModal";
import { PricingUpgradeModal } from "./PricingUpgradeModal";
import { BrokerScheduleImportModal } from "./BrokerScheduleImportModal";
import { StickyActivateBanner } from "./StickyActivateBanner";
import { CustodyChainWrapper } from "./CustodyChainWrapper";
import { useAuth } from "../context/AuthContext";
import { trackEvent, trackAction, initEngagementFlushListeners } from "../utils/telemetry";
import { supabase } from "../supabaseClient";
import {
  exportLossControlPdf,
  parseVinBatch,
  scrubVinsAndExportPdf,
} from "../utils/exportLossControlPdf";

interface ClientAccount {
  id: string;
  name: string;
  tier: string;
  totalVins: number;
  openRecalls: number;
  clearedRecalls: number;
  safetyScore: number;
  riskTier?: string;
  nuclearLiabilityCount?: number;
  financialExposureUsd?: number;
  underwriterDiscount?: string;
  hasNuclearRecall: boolean;
  nuclearCampaign?: string;
  nuclearComponent?: string;
  recallPenalty?: number;
  maintenancePenalty?: number;
  telematicsPenalty?: number;
  renewalDays?: number;
  oldestOpenDefectDays?: number;
  staleOpenUnits?: number;
  remediationStage?: string;
}

interface TeaserAuditResult {
  prospectName: string;
  dotNumber: string;
  powerUnits: number;
  flaggedUnits: number;
  openCampaigns: {
    nhtsaId: string;
    component: string;
    severity: "CRITICAL" | "HIGH";
    summary: string;
    affectedUnits: number;
  }[];
  estimatedExposure: string;
  shareUrl: string;
}

interface BrokerPortalProps {
  onAuditClient?: (clientName: string) => void;
}

const API_BASE_URL =
  import.meta.env.VITE_API_URL || "https://ai-safety-recall-system.onrender.com";

const CAMPAIGN_G_ID = "campaign_g_warm_brokers_pilot";
const DEMO_BROKER_PROFILE_ID = "a65b6eb7-8cf0-438d-ae82-a791dc455825";
const FREE_SANDBOX_VIN_CAP = 5;

const MESSY_LOSS_RUN_SAMPLE = `Carrier Loss Run / Endorsement Extract — Policy #CA-8841209
Row 14 | ADD 10/14 | Unit #402 (Swap for sold #311) | 3AKJHHDR5KSKB7190 | 2021 FRHT CASCADIA | Odo 418,920 | Domicile: Dallas TX
Clm #2025-9912 ($0 Med / Backing) -- Veh VIN: 1FTBW2CM5KKA84112 -- 2023 Ford Transit 250 -- Active
Endt #04 Mid-Term Add: 4V4NC9EHXKN904821 (Volvo VNL 860, Unit 309) | DUP ROW CHECK: 3AKJHHDR5KSKB7190`;

const SAMPLE_TEASER_PROSPECTS = [
  { name: "Desert Linehaul Carriers LLC", dot: "3190448", units: 48 },
  { name: "Apex Intermodal Freight", dot: "2849102", units: 112 },
  { name: "Sierra Cold Chain Transport", dot: "3512890", units: 34 },
];

const SAMPLE_ACCOUNT_VINS: Record<
  string,
  Array<{
    vin: string;
    unit: string;
    status: "OPEN" | "CLEARED";
    severity: string;
    recall: string;
    daysOpen?: number;
  }>
> = {
  "vanguard-freight": [
    {
      vin: "3AKJHHDR5KSKB7190",
      unit: "Unit #104 · '21 Freightliner Cascadia",
      status: "OPEN",
      severity: "EXPOSED ($250k)",
      recall: "#23V-891 Steering Drag Link",
      daysOpen: 19,
    },
    {
      vin: "1FTBW2CM5KKA84112",
      unit: "Unit #219 · '23 Ford Transit 250",
      status: "OPEN",
      severity: "EXPOSED ($50k)",
      recall: "#24V-012 Driveshaft Flex Coupling",
      daysOpen: 11,
    },
    {
      vin: "4V4NC9EHXKN904821",
      unit: "Unit #088 · '20 Volvo VNL 860",
      status: "CLEARED",
      severity: "VERIFIED",
      recall: "No Open NHTSA Recalls",
      daysOpen: 0,
    },
  ],
  "apex-logistics": [
    {
      vin: "3AKJHHDR8NSLM4410",
      unit: "Unit #302 · '22 Freightliner Cascadia",
      status: "OPEN",
      severity: "EXPOSED ($250k)",
      recall: "#23V-891 Steering Drag Link",
      daysOpen: 22,
    },
    {
      vin: "1XPWD49X1ND778912",
      unit: "Unit #315 · '22 Peterbilt 579",
      status: "CLEARED",
      severity: "VERIFIED",
      recall: "Remedy #23V-402 Closed",
      daysOpen: 0,
    },
  ],
  "titan-hauling": [
    {
      vin: "1XKDD49X5PJ901234",
      unit: "Unit #501 · '23 Kenworth T680",
      status: "OPEN",
      severity: "EXPOSED ($250k)",
      recall: "#23V-838 Air Brake Diaphragm",
      daysOpen: 34,
    },
    {
      vin: "2NKHHM6X7PM883412",
      unit: "Unit #518 · '23 Peterbilt 567",
      status: "OPEN",
      severity: "EXPOSED ($250k)",
      recall: "#23V-838 Air Brake Diaphragm",
      daysOpen: 27,
    },
  ],
  "summit-regional": [
    {
      vin: "1FUJHHDR6PLNB6651",
      unit: "Unit #701 · '23 Freightliner M2",
      status: "CLEARED",
      severity: "VERIFIED",
      recall: "0 Open Recalls · Cert Ready",
      daysOpen: 0,
    },
  ],
  "metro-delivery": [
    {
      vin: "1F66F5KY4N0A11920",
      unit: "Unit #12 · '22 Ford Strip Chassis",
      status: "OPEN",
      severity: "EXPOSED ($10k)",
      recall: "#24E-019 Instrument Cluster",
      daysOpen: 16,
    },
  ],
};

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
  // Also normalize keys with leading semicolon such as ";email" or ";company"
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

function formatExportVin(vin: string, isPaid: boolean): string {
  const clean = (vin || "").trim().toUpperCase();
  if (isPaid) return clean;
  return clean.length >= 11 ? `${clean.slice(0, 11)}******` : "***********";
}

function getWatermarkHtml(isPaid: boolean): string {
  if (isPaid) return "";
  return `
    <div style="
      position: fixed;
      top: 42%;
      left: 50%;
      transform: translate(-50%, -50%) rotate(-32deg);
      font-size: 42px;
      font-weight: 900;
      color: rgba(220, 38, 38, 0.14);
      border: 6px solid rgba(220, 38, 38, 0.18);
      padding: 16px 32px;
      border-radius: 12px;
      white-space: nowrap;
      pointer-events: none;
      z-index: 9999;
      text-transform: uppercase;
      letter-spacing: 0.08em;
    ">
      SAMPLE PREVIEW • ACTIVATE TO BIND
    </div>
    <div style="background:#fef2f2;border:1px solid #fecaca;color:#b91c1c;padding:8px 12px;border-radius:6px;font-size:11px;font-weight:700;margin-bottom:14px;text-align:center;">
      WATERMARKED SANDBOX PREVIEW — Last 6 VIN digits masked. Activate your RecallLogic Brokerage Practice to unlock unmasked VINs and carrier-valid Underwriter Certificates.
    </div>
  `;
}

function getRenewalUrgencyMeta(days?: number) {
  const d = days ?? 60;
  if (d <= 30) {
    return {
      bucket: "30D" as const,
      label: `30D CRITICAL • Renews in ${d}d`,
      badgeClass: "bg-red-950/90 text-red-300 border-red-600/80",
    };
  }
  if (d <= 60) {
    return {
      bucket: "60D" as const,
      label: `60D WINDOW • Renews in ${d}d`,
      badgeClass: "bg-amber-950/80 text-amber-300 border-amber-600/70",
    };
  }
  return {
    bucket: "90D" as const,
    label: `90D WATCH • Renews in ${d}d`,
    badgeClass: "bg-sky-950/80 text-sky-300 border-sky-700/70",
  };
}

interface BrokerCustodyStageItem {
  id: string;
  timestamp: string;
  stageLabel: string;
  title: string;
  detail: string;
  source: string;
  tone: "amber" | "sky" | "emerald";
}

function getAccountCustodyCompleteness(account: ClientAccount) {
  const isRawScheduleImport = account.tier.includes("ACORD 127");
  const hasNotice = account.totalVins > 0;
  const hasExposure = account.totalVins > 0 && !isRawScheduleImport;
  const hasFieldContext =
    account.totalVins > 0 &&
    !isRawScheduleImport &&
    (account.telematicsPenalty ?? 0) === 0;
  const hasCloseout = account.totalVins > 0 && account.openRecalls === 0;

  const missing: Array<"notice" | "exposure" | "field_context" | "closeout"> = [];
  if (!hasNotice) missing.push("notice");
  if (!hasExposure) missing.push("exposure");
  if (!hasFieldContext) missing.push("field_context");
  if (!hasCloseout) missing.push("closeout");

  const score =
    (hasNotice ? 1 : 0) +
    (hasExposure ? 1 : 0) +
    (hasFieldContext ? 1 : 0) +
    (hasCloseout ? 1 : 0);

  const tier: "UNLINKED" | "PARTIAL" | "COMPLETE" =
    score === 0 ? "UNLINKED" : score === 4 ? "COMPLETE" : "PARTIAL";

  return {
    score,
    max: 4 as const,
    tier,
    missing,
    hasNotice,
    hasExposure,
    hasFieldContext,
    hasCloseout,
    labels: {
      notice: {
        present: hasNotice,
        label: "Notice",
        reason: "Missing VIN schedule",
      },
      exposure: {
        present: hasExposure,
        label: "Exposure",
        reason: isRawScheduleImport
          ? "Pending baseline meter / post-notice mileage sync"
          : "Missing VIN schedule",
      },
      field_context: {
        present: hasFieldContext,
        label: "Field Context (DVIR & Faults)",
        reason: "Pending DVIR/fault log or no-fault window attestation",
      },
      closeout: {
        present: hasCloseout,
        label: "Closeout",
        reason: `${account.openRecalls} open recall(s) pending shop closeout`,
      },
    },
  };
}

function buildBrokerAccountCustodyTrail(
  account: ClientAccount,
  vinsList: Array<{
    vin: string;
    unit: string;
    status: "OPEN" | "CLEARED";
    severity: string;
    recall: string;
    daysOpen?: number;
  }>
): BrokerCustodyStageItem[] {
  const openCount = vinsList.filter((v) => v.status === "OPEN").length;
  const primaryOpen = vinsList.find((v) => v.status === "OPEN");
  const renewalDays = account.renewalDays ?? 30;
  const staleDays = account.oldestOpenDefectDays ?? 0;
  const chain = getAccountCustodyCompleteness(account);

  const items: BrokerCustodyStageItem[] = [
    {
      id: `${account.id}-stage-1`,
      timestamp:
        staleDays > 0
          ? `${staleDays}d Since Notice`
          : `Renewal in ${renewalDays}d`,
      stageLabel: "01 · NOTICE & SCHEDULE AUDIT",
      title:
        openCount > 0 || account.openRecalls > 0
          ? `${account.openRecalls} Open Recall(s) Flagged (${
              account.nuclearCampaign || primaryOpen?.recall || "NHTSA Campaign"
            })`
          : "Zero Open NHTSA Safety Recalls Detected",
      detail:
        openCount > 0 || account.openRecalls > 0
          ? `Audited ${account.totalVins} schedule VINs; ${
              staleDays > 0 ? `oldest open campaign has sat ${staleDays} days` : "active campaigns tracked"
            } ahead of the ${renewalDays}-day renewal window.`
          : `All ${account.totalVins} monitored VINs verified free of open federal NHTSA defect campaigns.`,
      source: "NHTSA & Schedule Audit",
      tone: openCount > 0 || account.openRecalls > 0 ? "amber" : "emerald",
    },
    {
      id: `${account.id}-stage-2`,
      timestamp: chain.hasExposure ? "Baseline Linked" : "Pending Meter Sync",
      stageLabel: "02 · EXPOSURE & OPERATING WINDOW",
      title:
        openCount > 0 || account.openRecalls > 0
          ? `$${(account.financialExposureUsd || 0).toLocaleString()} Est. Open Recall Exposure`
          : "$0 Est. Unmitigated Recall Exposure",
      detail:
        openCount > 0 || account.openRecalls > 0
          ? `Modeled at the $250k/open safety unit benchmark across flagged vehicles until shop closeout is verified.`
          : `Baseline schedule and operating window clear of unaddressed federal safety recall exposure.`,
      source: "Exposure Ledger",
      tone: openCount > 0 || account.openRecalls > 0 ? "amber" : "emerald",
    },
    {
      id: `${account.id}-stage-3`,
      timestamp: chain.hasFieldContext ? "Context Linked" : "Attestation Needed",
      stageLabel: "03 · FIELD CONTEXT (DVIR & FAULTS)",
      title: chain.hasFieldContext
        ? `DVIR & Operating Context Logged • Score ${account.safetyScore}/100`
        : `Pending DVIR / No-Fault Window Attestation • Score ${account.safetyScore}/100`,
      detail: chain.hasFieldContext
        ? `Inspection and fault-window context paired to monitored VINs to support underwriting review.`
        : `Pair DVIR defect logs, fault codes, or an explicit no-fault operating window attestation prior to carrier submission.`,
      source: "DVIR & Telemetry Context",
      tone: chain.hasFieldContext ? "sky" : "amber",
    },
    {
      id: `${account.id}-stage-4`,
      timestamp: `${account.clearedRecalls}/${account.totalVins} Units Clear${
        account.openRecalls > 0 ? ` · ${account.openRecalls} Open` : ""
      }`,
      stageLabel: "04 · CLOSEOUT & UNDERWRITER PROOF",
      title:
        account.underwriterDiscount ||
        "Loss-Control Evidence Ready (Subject to Carrier Filing)",
      detail:
        openCount > 0 || account.openRecalls > 0
          ? `Package verified closeouts alongside open-defect remediation dates in the Underwriter Submission Packet to support schedule-rating / loss-control credit review.`
          : `Clean 4-link custody chain ready for carrier submission and renewal rate-credit defense.`,
      source: "Underwriter Packet",
      tone: account.openRecalls === 0 ? "emerald" : "sky",
    },
  ];

  return items;
}

export const BrokerPortal: React.FC<BrokerPortalProps> = ({ onAuditClient }) => {
  const { user, userProfile } = useAuth();
  const activeMasterProfileId =
    user?.id || userProfile?.id || DEMO_BROKER_PROFILE_ID;

  const isPaidActive = Boolean(
    userProfile &&
      (userProfile as any).subscription_status === "active"
  );

  const isPilotOffer = React.useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    const campaign = (
      params.get("utm_campaign") ||
      params.get("campaign") ||
      sessionStorage.getItem("rl_utm_campaign") ||
      ""
    )
      .trim()
      .toLowerCase();
    return params.get("pilot") === "true" || campaign === CAMPAIGN_G_ID;
  }, []);

  const [clientAccounts, setClientAccounts] = useState<ClientAccount[]>([]);
  const [importedAccountVins, setImportedAccountVins] = useState<
    Record<
      string,
      Array<{
        vin: string;
        unit: string;
        status: "OPEN" | "CLEARED";
        severity: string;
        recall: string;
        daysOpen?: number;
      }>
    >
  >({});
  const [showScoreTooltip, setShowScoreTooltip] = useState<boolean>(false);
  const [showLiabilityTooltip, setShowLiabilityTooltip] = useState<boolean>(false);
  const [isFleetioModalOpen, setIsFleetioModalOpen] = useState<boolean>(false);
  const [isScheduleImportOpen, setIsScheduleImportOpen] = useState<boolean>(false);
  const [isPricingOpen, setIsPricingOpen] = useState<boolean>(false);
  const [isCopied, setIsCopied] = useState<boolean>(false);
  const [activeSelectedClient, setActiveSelectedClient] = useState<{ id: string; name: string }>({
    id: "vanguard-freight",
    name: "Vanguard Freight Lines",
  });

  // Top 3-step workflow bar state
  const radarSectionRef = useRef<HTMLDivElement | null>(null);
  const workflowWorkspaceRef = useRef<HTMLDivElement | null>(null);
  const triageSectionRef = useRef<HTMLDivElement | null>(null);
  const quickVinInputRef = useRef<HTMLTextAreaElement | null>(null);

  // Daily workflow triage & inspector states
  const [triageFilter, setTriageFilter] = useState<"ALL" | "ACTION" | "RENEWAL_30">("ALL");
  const [inspectedClientId, setInspectedClientId] = useState<string>("titan-hauling");
  const [quickVinInput, setQuickVinInput] = useState<string>("");
  const [quickScrubNote, setQuickScrubNote] = useState<string>("");
  const [copiedAccountId, setCopiedAccountId] = useState<string | null>(null);
  const [escalatedAccountIds, setEscalatedAccountIds] = useState<Record<string, boolean>>({});

  // Broker Lead Capture Modal State
  const [isLeadModalOpen, setIsLeadModalOpen] = useState<boolean>(false);
  const [leadEmail, setLeadEmail] = useState<string>("");
  const [leadBrokerage, setLeadBrokerage] = useState<string>("");
  const [leadPortfolioSize, setLeadPortfolioSize] = useState<string>("50-250");
  const [leadSubmitted, setLeadSubmitted] = useState<boolean>(false);
  const [isSubmittingLead, setIsSubmittingLead] = useState<boolean>(false);

  // Instant 25-VIN Renewal Scrub Modal State
  const [isVinScrubModalOpen, setIsVinScrubModalOpen] = useState<boolean>(false);
  const [scrubAccountName, setScrubAccountName] = useState<string>("");
  const [rawVinInput, setRawVinInput] = useState<string>(
    "3AKJHHDR5KSKB7190\n1FTBW2CM5KKA84112\n4V4NC9EHXKN904821"
  );
  const [isScrubbingVins, setIsScrubbingVins] = useState<boolean>(false);

  // Prospect Risk Teaser (BOR Door-Opener) Modal State
  const [isTeaserModalOpen, setIsTeaserModalOpen] = useState<boolean>(false);
  const [teaserProspectName, setTeaserProspectName] = useState<string>("");
  const [teaserDotNumber, setTeaserDotNumber] = useState<string>("");
  const [teaserUnitEstimate, setTeaserUnitEstimate] = useState<string>("45");
  const [isGeneratingTeaser, setIsGeneratingTeaser] = useState<boolean>(false);
  const [teaserResult, setTeaserResult] = useState<TeaserAuditResult | null>(null);
  const [copiedTeaserLink, setCopiedTeaserLink] = useState<boolean>(false);
  const [isPilotModalOpen, setIsPilotModalOpen] = useState<boolean>(false);
  const [copiedAmsAccountId, setCopiedAmsAccountId] = useState<string | null>(null);
  const [copiedCsvAccountId, setCopiedCsvAccountId] = useState<string | null>(null);
  const [conditionalCommitments, setConditionalCommitments] = useState<Record<string, boolean>>({});
  const [messyTestSummary, setMessyTestSummary] = useState<string>("");
  const [isAccountTrailExpanded, setIsAccountTrailExpanded] = useState<boolean>(false);
  const [dealDeskSpotlight, setDealDeskSpotlight] = useState<"none" | "scrub" | "ams">("none");
  const [chainScopeMode, setChainScopeMode] = useState<"account" | "portfolio">("account");
  const [isChainExplainerOpen, setIsChainExplainerOpen] = useState<boolean>(false);

  const openPricingWithTelemetry = useCallback(
    (
      source: string,
      opts?: {
        planId?: string;
        planName?: string;
        price?: string;
        startCheckoutSession?: boolean;
      }
    ) => {
      const resolvedPlanId = opts?.planId || "broker";
      const resolvedPlanName = opts?.planName || "Brokerage Practice";
      const resolvedPrice = opts?.price || "$995";

      void trackAction("broker", "pricing_modal_opened", {
        is_high_intent: true,
        source,
        plan_id: resolvedPlanId,
        plan_name: resolvedPlanName,
        price: resolvedPrice,
      });

      if (opts?.startCheckoutSession) {
        void trackAction("broker", "checkout_session_started", {
          is_high_intent: true,
          source,
          plan_id: resolvedPlanId,
          ui_plan_id: resolvedPlanId,
          plan_name: resolvedPlanName,
          price: resolvedPrice,
          prospect_email: leadEmail || user?.email || null,
          prospect_company: leadBrokerage || null,
        });
      }

      setIsPricingOpen(true);
    },
    [leadEmail, leadBrokerage, user?.email]
  );

  const loadImportedSupabaseFleets = useCallback(async (): Promise<ClientAccount[]> => {
    try {
      const { data, error } = await supabase
        .from("managed_fleets")
        .select("*")
        .eq("master_profile_id", activeMasterProfileId)
        .contains("ecosystem_feeds", ["ACORD_127_IMPORT"])
        .order("created_at", { ascending: false });

      if (error || !data) return [];

      return data.map((row: any) => {
        const vinCount = Number(row.vin_count || 0);
        const exposure = Number(row.punitive_exposure || 0);
        const openRecalls = Math.round(exposure / 250000);
        const score = Number(row.safety_score ?? 100);
        const hasFlag = row.status === "review_required" || openRecalls > 0 || score < 70;

        return {
          id: row.id,
          name: row.fleet_name,
          tier: row.dot_number ? `ACORD 127 • DOT-${row.dot_number}` : "ACORD 127 IMPORT",
          totalVins: vinCount,
          openRecalls,
          clearedRecalls: Math.max(0, vinCount - Math.min(vinCount, openRecalls)),
          safetyScore: score,
          riskTier: hasFlag ? "OPEN EXPOSURE • ACORD 127" : "VERIFIED CUSTODY • ACORD 127",
          nuclearLiabilityCount: hasFlag ? 1 : 0,
          financialExposureUsd: exposure,
          underwriterDiscount: hasFlag
            ? "Conditional File • Remediation Scheduled Prior to Bind"
            : "Loss-Control Evidence Ready (Subject to Carrier Filing)",
          hasNuclearRecall: hasFlag,
          nuclearCampaign: hasFlag ? "NHTSA Active Recall Flag" : undefined,
          nuclearComponent: hasFlag ? "ACORD 127 SCHEDULE AUDIT" : undefined,
          recallPenalty: hasFlag ? Math.max(0, 100 - score) : 0,
          maintenancePenalty: 0,
          telematicsPenalty: 0,
          renewalDays: 28,
          oldestOpenDefectDays: hasFlag ? 16 : 0,
          staleOpenUnits: hasFlag ? Math.max(1, openRecalls) : 0,
          remediationStage: hasFlag
            ? "ACORD 127 Scrubbed • Closeout Needed"
            : "ACORD 127 Verified • Renewal Ready",
        };
      });
    } catch {
      return [];
    }
  }, [activeMasterProfileId]);

  useEffect(() => {
    document.title = "RecallLogic — Survive a Claim, Renewal, or Audit";

    // Purge legacy localStorage campaign keys so promo pricing never persists across sessions
    try {
      localStorage.removeItem("rl_utm_campaign");
      localStorage.removeItem("rl_utm_source");
      localStorage.removeItem("rl_utm_medium");
      localStorage.removeItem("rl_referring_broker");
    } catch {
      // Ignore storage restrictions
    }

    initEngagementFlushListeners("broker");

    trackEvent({
      event: "sandbox_opened",
      portal: "broker",
      metadata: { framing: "single_chain_of_custody" },
    });

    const urlParams = parseCleanSearchParams();

    if (urlParams.get("openTeaser") === "true") {
      setIsTeaserModalOpen(true);
    }

    const urlCampaign = sanitizeInboundQueryValue(
      urlParams.get("utm_campaign") || urlParams.get("campaign") || ""
    );
    if (isValidResolvedCompany(urlCampaign)) {
      sessionStorage.setItem("rl_utm_campaign", urlCampaign);
    }

    const paramEmail = sanitizeInboundQueryValue(urlParams.get("email") || "").toLowerCase();
    const rawCompany = sanitizeInboundQueryValue(
      urlParams.get("company") || urlParams.get("brokerage") || ""
    );

    const sanitizedCompany = isValidResolvedCompany(rawCompany) ? rawCompany : "";
    const isUnreplacedTemplateVar = !sanitizedCompany;

    const formatDomainToBrokerage = (emailStr: string): string => {
      const domain = emailStr.split("@")[1]?.toLowerCase() || "";
      const freeDomains = new Set([
        "gmail.com",
        "yahoo.com",
        "outlook.com",
        "hotmail.com",
        "aol.com",
        "icloud.com",
        "live.com",
        "msn.com",
      ]);
      if (!domain || freeDomains.has(domain)) return "";

      const root = domain.split(".")[0].replace(/[-_]+/g, " ").trim();
      if (!root) return "";

      return root.length <= 5
        ? root.toUpperCase()
        : root.replace(/\b\w/g, (c) => c.toUpperCase());
    };

    const sessionCompany = sanitizeInboundQueryValue(sessionStorage.getItem("rl_prospect_company") || "");
    const sessionEmail = sanitizeInboundQueryValue(sessionStorage.getItem("rl_prospect_email") || "").toLowerCase();

    if (isValidResolvedCompany(sanitizedCompany)) {
      setLeadBrokerage(sanitizedCompany);
      sessionStorage.setItem("rl_prospect_company", sanitizedCompany);
    } else if (isValidResolvedCompany(sessionCompany)) {
      setLeadBrokerage(sessionCompany);
    }

    if (isValidResolvedEmail(sessionEmail)) {
      setLeadEmail(sessionEmail);
    }

    if (isValidResolvedEmail(paramEmail)) {
      const cleanEmail = paramEmail;
      setLeadEmail(cleanEmail);
      sessionStorage.setItem("rl_prospect_email", cleanEmail);

      (async () => {
        const { data: existingLead } = await supabase
          .from("broker_leads")
          .select("brokerage_name")
          .eq("email", cleanEmail)
          .maybeSingle();

        const storedName = sanitizeInboundQueryValue(existingLead?.brokerage_name || "");
        const hasStoredRealName =
          isValidResolvedCompany(storedName) &&
          storedName !== "Independent Brokerage / MGA" &&
          storedName !== "Independent Brokerage";

        const derivedFromDomain = formatDomainToBrokerage(cleanEmail);
        const resolvedCompany = !isUnreplacedTemplateVar
          ? sanitizedCompany
          : hasStoredRealName
          ? storedName
          : isValidResolvedCompany(sessionCompany)
          ? sessionCompany
          : derivedFromDomain || "Independent Brokerage / MGA";

        setLeadBrokerage(resolvedCompany);
        if (resolvedCompany !== "Independent Brokerage / MGA") {
          sessionStorage.setItem("rl_prospect_company", resolvedCompany);
        }

        const { error } = await supabase.from("broker_leads").upsert(
          {
            email: cleanEmail,
            brokerage_name: resolvedCompany,
            portfolio_size: "Sandbox Click",
          },
          { onConflict: "email" }
        );

        if (error) {
          console.error("Auto broker_leads capture failed:", error);
        } else {
          trackEvent({
            event: "broker_lead_auto_captured",
            portal: "broker",
            metadata: { email: cleanEmail, brokerage_name: resolvedCompany },
          });
        }
      })();
    }

    const fetchBrokerPortfolio = async () => {
      const mockClients = [
        { id: "titan-hauling", name: "Titan Heavy Hauling Co.", tier: "PROFESSIONAL TIER" },
        { id: "vanguard-freight", name: "Vanguard Freight Lines", tier: "ENTERPRISE TIER" },
        { id: "apex-logistics", name: "Apex Logistics & Freight", tier: "ENTERPRISE TIER" },
        { id: "metro-delivery", name: "Metro Last-Mile Delivery", tier: "GROWTH TIER" },
        { id: "summit-regional", name: "Summit Regional Transport", tier: "PROFESSIONAL TIER" },
      ];

      const getFallbackAccount = (client: { id: string; name: string; tier: string }): ClientAccount => ({
        id: client.id,
        name: client.name,
        tier: client.tier,
        totalVins:
          client.id === "vanguard-freight"
            ? 84
            : client.id === "apex-logistics"
            ? 142
            : client.id === "titan-hauling"
            ? 210
            : client.id === "summit-regional"
            ? 68
            : 45,
        openRecalls:
          client.id === "vanguard-freight"
            ? 2
            : client.id === "apex-logistics"
            ? 3
            : client.id === "titan-hauling"
            ? 14
            : client.id === "metro-delivery"
            ? 1
            : 0,
        clearedRecalls:
          client.id === "vanguard-freight"
            ? 82
            : client.id === "apex-logistics"
            ? 139
            : client.id === "titan-hauling"
            ? 196
            : client.id === "summit-regional"
            ? 68
            : 44,
        safetyScore:
          client.id === "vanguard-freight"
            ? 82
            : client.id === "apex-logistics"
            ? 82
            : client.id === "titan-hauling"
            ? 58
            : client.id === "metro-delivery"
            ? 90
            : 98,
        riskTier:
          client.id === "titan-hauling"
            ? "OPEN EXPOSURE • HIGH PRIORITY"
            : client.id === "vanguard-freight" || client.id === "apex-logistics"
            ? "STANDARD CUSTODY"
            : "VERIFIED CUSTODY",
        nuclearLiabilityCount:
          client.id === "vanguard-freight" ||
          client.id === "apex-logistics" ||
          client.id === "titan-hauling"
            ? 1
            : 0,
        financialExposureUsd:
          client.id === "vanguard-freight"
            ? 250000
            : client.id === "apex-logistics"
            ? 250000
            : client.id === "titan-hauling"
            ? 500000
            : 0,
        underwriterDiscount:
          client.id === "vanguard-freight" ||
          client.id === "apex-logistics" ||
          client.id === "titan-hauling"
            ? "Conditional File • Remediation Scheduled Prior to Bind"
            : "Loss-Control Evidence Ready (Subject to Carrier Filing)",
        hasNuclearRecall:
          client.id === "vanguard-freight" ||
          client.id === "apex-logistics" ||
          client.id === "titan-hauling",
        nuclearCampaign:
          client.id === "vanguard-freight" || client.id === "apex-logistics"
            ? "Campaign #23V-891"
            : client.id === "titan-hauling"
            ? "Campaign #23V-838"
            : undefined,
        nuclearComponent:
          client.id === "vanguard-freight" || client.id === "apex-logistics"
            ? "STEERING AXLE DRAG LINK"
            : client.id === "titan-hauling"
            ? "AIR BRAKE ACTUATOR DIAPHRAGM"
            : undefined,
        recallPenalty:
          client.id === "vanguard-freight"
            ? 11
            : client.id === "apex-logistics"
            ? 11
            : client.id === "titan-hauling"
            ? 28
            : client.id === "metro-delivery"
            ? 2
            : 0,
        maintenancePenalty:
          client.id === "vanguard-freight"
            ? 7
            : client.id === "apex-logistics"
            ? 7
            : client.id === "titan-hauling"
            ? 6
            : 0,
        telematicsPenalty:
          client.id === "titan-hauling"
            ? 8
            : client.id === "metro-delivery"
            ? 6
            : 0,
        renewalDays:
          client.id === "titan-hauling"
            ? 19
            : client.id === "vanguard-freight"
            ? 24
            : client.id === "apex-logistics"
            ? 44
            : client.id === "metro-delivery"
            ? 56
            : 78,
        oldestOpenDefectDays:
          client.id === "titan-hauling"
            ? 34
            : client.id === "apex-logistics"
            ? 22
            : client.id === "vanguard-freight"
            ? 19
            : client.id === "metro-delivery"
            ? 16
            : 0,
        staleOpenUnits:
          client.id === "titan-hauling"
            ? 6
            : client.id === "apex-logistics"
            ? 2
            : client.id === "vanguard-freight"
            ? 1
            : client.id === "metro-delivery"
            ? 1
            : 0,
        remediationStage:
          client.id === "titan-hauling"
            ? "Open Custody • Shop Closeout Needed"
            : client.id === "vanguard-freight" || client.id === "apex-logistics"
            ? "Custody In Shop • Remedy Scheduled"
            : client.id === "metro-delivery"
            ? "Minor Notice Queued"
            : "Custody Verified • Renewal Ready",
      });

      const importedRows = await loadImportedSupabaseFleets();

      if (urlParams.get("demo") === "true") {
        setClientAccounts([...importedRows, ...mockClients.map(getFallbackAccount)]);
        return;
      }

      const updatedAccounts = await Promise.all(
        mockClients.map(async (client) => {
          try {
            const res = await fetch(`${API_BASE_URL}/dashboard/actuarial-score/${client.id}`);
            if (!res.ok) throw new Error("Failed to fetch actuarial metrics");
            const data = await res.json();
            const fallback = getFallbackAccount(client);

            return {
              ...fallback,
              totalVins: data.total_vins || fallback.totalVins,
              openRecalls: data.open_recalls ?? fallback.openRecalls,
              clearedRecalls: Math.max(0, (data.total_vins || fallback.totalVins) - (data.open_recalls ?? fallback.openRecalls)),
              safetyScore: data.safety_score ?? fallback.safetyScore,
              riskTier: data.risk_tier || fallback.riskTier,
              nuclearLiabilityCount: data.nuclear_liability_count ?? fallback.nuclearLiabilityCount,
              financialExposureUsd: data.financial_exposure_usd ?? fallback.financialExposureUsd,
              underwriterDiscount: data.underwriter_discount_eligibility || fallback.underwriterDiscount,
              hasNuclearRecall: (data.nuclear_liability_count ?? fallback.nuclearLiabilityCount ?? 0) > 0,
              recallPenalty: data.breakdown?.recall_penalty ?? fallback.recallPenalty,
              maintenancePenalty: data.breakdown?.maintenance_penalty ?? fallback.maintenancePenalty,
              telematicsPenalty: data.breakdown?.telematics_penalty ?? fallback.telematicsPenalty ?? 0,
            };
          } catch {
            return getFallbackAccount(client);
          }
        })
      );

      setClientAccounts([...importedRows, ...updatedAccounts]);
    };

    fetchBrokerPortfolio();
  }, [loadImportedSupabaseFleets]);

  const handleScheduleImportSuccess = (result: any) => {
    trackAction("broker", "broker_acord_imported", {
      import_mode: result.import_mode || "create",
      fleet_id: result.fleet_id,
      fleet_name: result.fleet_name,
      vehicles_imported: result.vehicles_imported,
      total_open_recalls: result.total_open_recalls,
      diff_metrics: result.diff_metrics || undefined,
    });

    const hasFlag = result.fleet_status === "review_required" || (result.total_open_recalls || 0) > 0;
    const firstRecall = result.vehicles?.find((v: any) => v.open_recalls_count > 0)?.recalls?.[0];

    const newAccount: ClientAccount = {
      id: result.fleet_id,
      name: result.fleet_name,
      tier: result.import_mode === "diff_update" ? "MID-TERM DIFF SYNCED" : "ACORD 127 IMPORT",
      totalVins: result.vehicles_imported || 0,
      openRecalls: result.total_open_recalls || 0,
      clearedRecalls: Math.max(
        0,
        (result.vehicles_imported || 0) -
          (result.vehicles?.filter((v: any) => v.open_recalls_count > 0).length || 0)
      ),
      safetyScore: result.safety_score ?? 100,
      riskTier: hasFlag ? "OPEN EXPOSURE • ACORD 127" : "VERIFIED CUSTODY • ACORD 127",
      nuclearLiabilityCount: hasFlag ? 1 : 0,
      financialExposureUsd: result.punitive_exposure || 0,
      underwriterDiscount: hasFlag
        ? "Conditional File • Remediation Scheduled Prior to Bind"
        : "Loss-Control Evidence Ready (Subject to Carrier Filing)",
      hasNuclearRecall: hasFlag,
      nuclearCampaign: firstRecall?.campaign_number
        ? `Campaign #${firstRecall.campaign_number}`
        : undefined,
      nuclearComponent: firstRecall?.component || undefined,
      recallPenalty: Math.max(0, 100 - (result.safety_score ?? 100)),
      maintenancePenalty: 0,
      telematicsPenalty: 0,
      renewalDays: 28,
      oldestOpenDefectDays: hasFlag ? 16 : 0,
      staleOpenUnits: hasFlag ? Math.max(1, result.total_open_recalls || 1) : 0,
      remediationStage:
        result.import_mode === "diff_update" && result.diff_metrics
          ? `Mid-Term Diff (+${result.diff_metrics.added_count} / −${result.diff_metrics.removed_count}) • ${
              hasFlag ? "Closeout Needed" : "Verified"
            }`
          : hasFlag
          ? "ACORD 127 Scrubbed • Closeout Needed"
          : "ACORD 127 Verified • Renewal Ready",
    };

    if (Array.isArray(result.vehicles)) {
      setImportedAccountVins((prev) => ({
        ...prev,
        [result.fleet_id]: result.vehicles.map((ev: any) => ({
          vin: formatExportVin(ev.vin, isPaidActive),
          unit: `${ev.is_newly_added ? "[+ ADDED] " : ""}${
            ev.unit_number ? `${ev.unit_number} · ` : ""
          }${ev.year || ""} ${ev.make || ""} ${ev.model || ""}`.trim(),
          status: ev.open_recalls_count > 0 ? "OPEN" : "CLEARED",
          severity:
            ev.open_recalls_count > 0
              ? `EXPOSED ($${(ev.open_recalls_count * 250).toLocaleString()}k)`
              : "VERIFIED",
          recall:
            ev.open_recalls_count > 0
              ? `#${ev.recalls?.[0]?.campaign_number || "NHTSA"} (${ev.open_recalls_count} open)`
              : "0 Open NHTSA Recalls",
          daysOpen: ev.open_recalls_count > 0 ? 16 : 0,
        })),
      }));
    }

    setClientAccounts((prev) => [newAccount, ...prev.filter((a) => a.id !== result.fleet_id)]);
    setInspectedClientId(result.fleet_id);

    if (!isPaidActive) {
      setTimeout(() => {
        openPricingWithTelemetry("acord_import_upgrade_prompt", {
          startCheckoutSession: true,
        });
      }, 600);
    }
  };
  const totalManagedVins = clientAccounts.reduce((acc, curr) => acc + curr.totalVins, 0);
  const totalFinancialExposure = clientAccounts.reduce((acc, curr) => acc + (curr.financialExposureUsd || 0), 0);
  const nuclearAlerts = clientAccounts.filter(a => a.hasNuclearRecall);
  const actionNeededCount = clientAccounts.filter(a => a.openRecalls > 0 || a.hasNuclearRecall).length;
  const hasImportedAccounts = clientAccounts.some(
    (a) => a.tier.includes("ACORD") || a.tier.includes("DIFF")
  );
  const isSampleDemoBook = !isPaidActive && !hasImportedAccounts;
  const pendingFieldContextCount = clientAccounts.filter(
    (a) => !getAccountCustodyCompleteness(a).hasFieldContext
  ).length;
  const portfolioHasFieldContext =
    clientAccounts.length > 0 && pendingFieldContextCount === 0;
  const portfolioHasCloseout =
    clientAccounts.length > 0 && actionNeededCount === 0;
  const portfolioMissingLinks: Array<"exposure" | "field_context" | "closeout"> = [
    ...(!portfolioHasFieldContext ? (["field_context"] as const) : []),
    ...(!portfolioHasCloseout ? (["closeout"] as const) : []),
  ];

  const renewal30Accounts = clientAccounts.filter((a) => (a.renewalDays ?? 60) <= 30);
  const renewal60Accounts = clientAccounts.filter(
    (a) => (a.renewalDays ?? 60) > 30 && (a.renewalDays ?? 60) <= 60
  );
  const renewal90Accounts = clientAccounts.filter(
    (a) => (a.renewalDays ?? 60) > 60 && (a.renewalDays ?? 60) <= 90
  );
  const staleEscalationAccounts = clientAccounts.filter(
    (a) => a.openRecalls > 0 && ((a.oldestOpenDefectDays ?? 0) >= 14 || (a.renewalDays ?? 60) <= 30)
  );
  const totalStaleOpenUnits = clientAccounts.reduce(
    (sum, acc) => sum + (acc.staleOpenUnits ?? (acc.openRecalls > 0 ? 1 : 0)),
    0
  );

  const avgRecallDeduction = Math.round(clientAccounts.reduce((acc, curr) => acc + (curr.recallPenalty || 0), 0) / (clientAccounts.length || 1));
  const avgMaintDeduction = Math.round(clientAccounts.reduce((acc, curr) => acc + (curr.maintenancePenalty || 0), 0) / (clientAccounts.length || 1));

  const displayBrokerageName =
    leadBrokerage && leadBrokerage !== "Independent Brokerage / MGA" ? leadBrokerage : "Apex Risk Brokers";

  const brokerSlug = displayBrokerageName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "broker-partner";

  const buildBrokerInviteUrl = () => {
    const inviteUrl = new URL("/signup", window.location.origin);
    inviteUrl.searchParams.set("broker", brokerSlug);
    inviteUrl.searchParams.set("broker_name", displayBrokerageName);
    return inviteUrl.toString();
  };

  const buildFleetCustodyUrl = (accountName: string) => {
    const fleetUrl = new URL("/fleet", window.location.origin);
    fleetUrl.searchParams.set("demo", "true");
    fleetUrl.searchParams.set("org", accountName);
    fleetUrl.searchParams.set("company", displayBrokerageName);
    fleetUrl.searchParams.set("from", "broker");
    return fleetUrl.toString();
  };

  const buildAmsCoverNote = (
    account: ClientAccount,
    vinsList: Array<{
      vin: string;
      unit: string;
      status: "OPEN" | "CLEARED";
      severity: string;
      recall: string;
      daysOpen?: number;
    }>,
    hasConditionalCommitment: boolean
  ) => {
    const postureLine =
      account.openRecalls === 0
        ? "All monitored schedule VINs verified clear of open federal NHTSA safety recalls."
        : hasConditionalCommitment
        ? `${account.openRecalls} open NHTSA campaign(s) logged under a 14-Day Conditional Pre-Bind Remediation Schedule (dealer/shop bay reserved; live closeout link attached).`
        : `${account.openRecalls} open NHTSA campaign(s) flagged in active remediation tracking prior to policy binding.`;

    const vinSummary = vinsList
      .slice(0, 6)
      .map(
        (v) =>
          `  - ${formatExportVin(v.vin, isPaidActive)} (${v.unit}): ${v.status} — ${v.recall}`
      )
      .join("\n");

    return [
      `COMMERCIAL AUTO LOSS-CONTROL & RECALL CUSTODY SUPPLEMENT (ACORD 125 / 127 ATTACHMENT)`,
      `Insured: ${account.name} | Renewal Window: ${account.renewalDays ?? 30} Days | Monitored Schedule: ${account.totalVins} VINs`,
      `Prepared by: ${displayBrokerageName} via RecallLogic Chain-of-Custody`,
      `Custody Completeness Index: ${account.safetyScore}/100 (${account.clearedRecalls} Cleared / ${account.openRecalls} Open)`,
      `Underwriting Posture: ${postureLine}`,
      `Sample Schedule Audit:`,
      vinSummary,
      `Live Carrier Verification URL: ${buildFleetCustodyUrl(account.name)}`,
      `E&O / Underwriting Note: Supporting loss-control & NHTSA remediation documentation only; any schedule-rating or loss-control credit remains subject to carrier filing and underwriter review.`,
    ].join("\n");
  };

  const handleCopyAmsCoverNote = async (account: ClientAccount) => {
    const vinsList =
      importedAccountVins[account.id] ||
      SAMPLE_ACCOUNT_VINS[account.id] ||
      SAMPLE_ACCOUNT_VINS["vanguard-freight"];
    const hasCond = Boolean(conditionalCommitments[account.id]);
    const text = buildAmsCoverNote(account, vinsList, hasCond);

    try {
      await navigator.clipboard.writeText(text);
      setCopiedAmsAccountId(account.id);
      setTimeout(() => setCopiedAmsAccountId((prev) => (prev === account.id ? null : prev)), 2600);
    } catch {
      // Clipboard fallback
    }

    void trackAction("broker", "broker_ams_cover_note_copied", {
      is_high_intent: true,
      brokerage_name: displayBrokerageName,
      account_name: account.name,
      open_recalls: account.openRecalls,
      conditional_commitment: hasCond,
    });
  };

  const handleDownloadAmsCsv = (account: ClientAccount) => {
    const vinsList =
      importedAccountVins[account.id] ||
      SAMPLE_ACCOUNT_VINS[account.id] ||
      SAMPLE_ACCOUNT_VINS["vanguard-freight"];
    const hasCond = Boolean(conditionalCommitments[account.id]);

    const header =
      "account_name,vin,equipment_unit,custody_status,nhtsa_campaign,remediation_posture,acord_supplement_ref";
    const rows = vinsList.map((v) => {
      const posture =
        v.status === "CLEARED"
          ? "Verified Clear"
          : hasCond
          ? "14-Day Conditional Pre-Bind Shop Commitment"
          : "Open - Shop Closeout Requested";
      const safeAcct = `"${account.name.replace(/"/g, '""')}"`;
      const safeUnit = `"${v.unit.replace(/"/g, '""')}"`;
      const safeRecall = `"${v.recall.replace(/"/g, '""')}"`;
      return `${safeAcct},${formatExportVin(v.vin, isPaidActive)},${safeUnit},${v.status},${safeRecall},"${posture}","ACORD 125/127 Loss-Control Supplement"`;
    });

    const csvContent = [header, ...rows].join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `AMS_ACORD127_Custody_${account.name.replace(/[^a-z0-9]+/gi, "_")}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    setCopiedCsvAccountId(account.id);
    setTimeout(() => setCopiedCsvAccountId((prev) => (prev === account.id ? null : prev)), 2500);

    void trackAction("broker", "broker_ams_csv_exported", {
      is_high_intent: true,
      brokerage_name: displayBrokerageName,
      account_name: account.name,
      vin_count: vinsList.length,
    });
  };

  const handleToggleConditionalCommitment = (account: ClientAccount) => {
    const nextVal = !conditionalCommitments[account.id];
    setConditionalCommitments((prev) => ({ ...prev, [account.id]: nextVal }));
    void trackAction("broker", "broker_conditional_bind_toggled", {
      is_high_intent: true,
      brokerage_name: displayBrokerageName,
      account_name: account.name,
      enabled: nextVal,
    });
  };

  const buildEscalationDraft = (account: ClientAccount) => {
    const fleetLink = buildFleetCustodyUrl(account.name);
    return `Hi ${account.name} Safety & Risk Team — we are ${account.renewalDays ?? 30} days out from your commercial auto renewal. ${displayBrokerageName} audited your ${account.totalVins}-VIN custody log and flagged ${account.openRecalls} open NHTSA safety recall(s)${account.nuclearCampaign ? ` (${account.nuclearCampaign})` : ""}${(account.oldestOpenDefectDays ?? 0) >= 14 ? ` — oldest open defect now at ${account.oldestOpenDefectDays} days` : ""}.\n\nPlease verify shop closeout in your co-branded RecallLogic Custody Workspace so we can lock in your Underwriter Submission Packet and attach verified loss-control documentation for carrier underwriting review (or log a scheduled shop appointment date if parts are pending):\n${fleetLink}\n\nBest regards,\nCommercial Risk Division · ${displayBrokerageName}`;
  };

  const handleOneClickEscalationDispatch = async (
    account: ClientAccount,
    mode: "email" | "copy" = "email"
  ) => {
    setInspectedClientId(account.id);

    if (!isPaidActive) {
      void trackAction("broker", "escalation_dispatch_gated", {
        is_high_intent: true,
        dispatch_mode: mode,
        brokerage_name: displayBrokerageName,
        account_name: account.name,
        renewal_days: account.renewalDays ?? 30,
        oldest_open_defect_days: account.oldestOpenDefectDays ?? 0,
        open_recalls: account.openRecalls,
      });
      setQuickScrubNote(
        `Escalation dispatch & copy are gated in sandbox preview. Activate Brokerage Practice ($995/mo) to send pre-filled client nudges for ${account.name}.`
      );
      openPricingWithTelemetry("escalation_dispatch_gate", {
        planId: "broker",
        planName: "Brokerage Practice",
        price: "$995",
        startCheckoutSession: true,
      });
      return;
    }

    const draftBody = buildEscalationDraft(account);

    try {
      await navigator.clipboard.writeText(draftBody);
      setCopiedAccountId(account.id);
      setTimeout(() => setCopiedAccountId((prev) => (prev === account.id ? null : prev)), 2500);
    } catch {
      // Clipboard permission fallback
    }

    setEscalatedAccountIds((prev) => ({ ...prev, [account.id]: true }));

    trackAction("broker", "broker_closeout_nudge_sent", {
      dispatch_mode: mode,
      brokerage_name: displayBrokerageName,
      account_name: account.name,
      renewal_days: account.renewalDays ?? 30,
      oldest_open_defect_days: account.oldestOpenDefectDays ?? 0,
      open_recalls: account.openRecalls,
    });

    if (mode === "email") {
      const subject = encodeURIComponent(
        `ACTION REQUIRED (${account.renewalDays ?? 30}d to Renewal): Open NHTSA Recall Closeout — ${account.name}`
      );
      const body = encodeURIComponent(draftBody);
      window.location.href = `mailto:?subject=${subject}&body=${body}`;
    }
  };

  const handleExportUnderwriterPacket = (
    account: ClientAccount,
    source: "account_card" | "underwriter_tab" | "hero_sample_strip"
  ) => {
    const accountVins =
      importedAccountVins[account.id] ||
      SAMPLE_ACCOUNT_VINS[account.id] ||
      SAMPLE_ACCOUNT_VINS["vanguard-freight"];

    trackAction("broker", "broker_underwriter_packet_exported", {
      source,
      brokerage_name: displayBrokerageName,
      broker_email: leadEmail || user?.email || null,
      account_name: account.name,
      safety_score: account.safetyScore,
      open_recalls: account.openRecalls,
      total_vins: account.totalVins,
      watermarked_preview: !isPaidActive,
    });

    const packetWindow = window.open("", "_blank", "width=960,height=1150");
    if (!packetWindow) return;

    const today = new Date().toLocaleDateString("en-US", {
      year: "numeric",
      month: "long",
      day: "numeric",
    });

    const fleetAuditUrl = buildFleetCustodyUrl(account.name);

    const openVinRows = accountVins.filter((v) => v.status === "OPEN");
    const hasCondBind = Boolean(conditionalCommitments[account.id]);
    const creditPosture =
      account.safetyScore >= 85 && !account.hasNuclearRecall
        ? "VERIFIED LOSS-CONTROL DOCUMENTATION — READY FOR CARRIER SCHEDULE / CREDIT REVIEW"
        : hasCondBind
        ? "CONDITIONAL PRE-BIND REMEDIATION COMMITMENT (14-DAY SHOP SCHEDULE ATTACHED)"
        : "ACTIVE REMEDIATION IN CUSTODY — SUPPORTING UNDERWRITING SUBMISSION";

    packetWindow.document.write(`
      <!DOCTYPE html>
      <html>
        <head>
          <title>Underwriter Submission Packet - ${account.name} (${displayBrokerageName})</title>
          <style>
            @page { size: letter; margin: 0.55in; }
            body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; margin: 0; padding: 32px; line-height: 1.45; font-size: 13px; position: relative; }
            .top-banner { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 3px solid #0f172a; padding-bottom: 16px; margin-bottom: 20px; }
            .pill { display: inline-block; background: #0f172a; color: #38bdf8; font-weight: 700; font-size: 10px; padding: 4px 10px; border-radius: 4px; text-transform: uppercase; letter-spacing: 0.06em; }
            h1 { font-size: 22px; margin: 8px 0 4px; color: #0f172a; }
            .meta { color: #475569; font-size: 12px; }
            .section-title { font-size: 13px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.05em; color: #0f172a; border-bottom: 1.5px solid #cbd5e1; padding-bottom: 6px; margin: 22px 0 12px; }
            .kpi-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 18px; }
            .kpi { border: 1px solid #cbd5e1; border-radius: 8px; padding: 12px; background: #f8fafc; }
            .kpi-label { font-size: 10px; text-transform: uppercase; color: #64748b; font-weight: 700; }
            .kpi-val { font-size: 20px; font-weight: 800; margin-top: 4px; color: #0f172a; }
            .kpi-val.good { color: #059669; }
            .kpi-val.warn { color: #dc2626; }
            .credit-box { background: #f0fdf4; border: 1px solid #86efac; border-left: 4px solid #16a34a; padding: 12px 14px; border-radius: 6px; margin-bottom: 16px; }
            .credit-box.pending { background: #fffbeb; border-color: #fde68a; border-left-color: #d97706; }
            table { width: 100%; border-collapse: collapse; margin-top: 8px; font-size: 12px; }
            th, td { border: 1px solid #cbd5e1; padding: 8px 10px; text-align: left; }
            th { background: #0f172a; color: #ffffff; font-size: 10px; text-transform: uppercase; letter-spacing: 0.04em; }
            tr:nth-child(even) td { background: #f8fafc; }
            .tag-open { background: #fef2f2; color: #dc2626; font-weight: 700; padding: 2px 6px; border-radius: 4px; border: 1px solid #fecaca; font-size: 10px; }
            .tag-clear { background: #ecfdf5; color: #059669; font-weight: 700; padding: 2px 6px; border-radius: 4px; border: 1px solid #a7f3d0; font-size: 10px; }
            .footer { margin-top: 28px; padding-top: 12px; border-top: 1px solid #cbd5e1; font-size: 11px; color: #475569; display: flex; justify-content: space-between; }
          </style>
        </head>
        <body>
          ${getWatermarkHtml(isPaidActive)}
          <div class="top-banner">
            <div>
              <span class="pill">Commercial Auto Underwriting Submission Packet</span>
              <h1>${account.name}</h1>
              <div class="meta">
                Submitted by <strong>${displayBrokerageName}</strong> • Renewal Window: <strong>${account.renewalDays ?? 30} Days</strong> • Classification: ${account.tier}
              </div>
            </div>
            <div style="text-align: right;">
              <div style="font-weight: 800; font-size: 15px;">RecallLogic</div>
              <div class="meta">Defensibility &amp; Chain of Custody Certificate</div>
              <div class="meta">Issued: ${today}</div>
            </div>
          </div>

          <div class="section-title">1. Executive Risk Summary &amp; ACORD 125 / 127 Loss-Control Supplement</div>
          <div class="kpi-grid">
            <div class="kpi">
              <div class="kpi-label">Custody Score</div>
              <div class="kpi-val ${account.safetyScore >= 85 ? "good" : ""}">${account.safetyScore} / 100</div>
            </div>
            <div class="kpi">
              <div class="kpi-label">Monitored Schedule</div>
              <div class="kpi-val">${account.totalVins} VINs</div>
            </div>
            <div class="kpi">
              <div class="kpi-label">Cleared / Verified</div>
              <div class="kpi-val good">${account.clearedRecalls} Units</div>
            </div>
            <div class="kpi">
              <div class="kpi-label">Open Safety Recalls</div>
              <div class="kpi-val ${account.openRecalls > 0 ? "warn" : "good"}">${account.openRecalls} Open</div>
            </div>
          </div>

          <div class="credit-box ${account.hasNuclearRecall ? "pending" : ""}">
            <strong>Underwriting &amp; Loss-Control Documentation Posture:</strong> ${creditPosture}<br/>
            <span style="font-size: 12px; color: #334155;">
              Attached as a VIN-level NHTSA recall &amp; maintenance closeout supplement alongside ACORD 125 / 127 / loss-run submissions. ${
                hasCondBind
                  ? "Open items carry a documented 14-day conditional shop appointment commitment so underwriting review can proceed without holding marketing."
                  : "All open safety campaigns are logged in a timestamped Single Chain of Custody."
              } <em>Note: Provided as supporting risk-control evidence; schedule-rating or loss-control credits remain strictly subject to carrier filing and underwriter discretion.</em>
            </span>
          </div>

          <div class="section-title">2. VIN Custody Certificate &amp; Federal NHTSA Audit Sample</div>
          <table>
            <thead>
              <tr>
                <th>VIN</th>
                <th>Equipment / Unit</th>
                <th>Federal NHTSA Campaign</th>
                <th>Custody State</th>
                <th>Audit Posture</th>
              </tr>
            </thead>
            <tbody>
              ${accountVins
                .map(
                  (v) => `
                <tr>
                  <td style="font-family: monospace; font-weight: 700;">${formatExportVin(v.vin, isPaidActive)}</td>
                  <td>${v.unit}</td>
                  <td>${v.recall}</td>
                  <td><span class="${v.status === "OPEN" ? "tag-open" : "tag-clear"}">${v.status}</span></td>
                  <td>${v.severity}</td>
                </tr>`
                )
                .join("")}
            </tbody>
          </table>

          <div class="section-title">3. Open-Recall Remediation &amp; Shop Closeout Schedule</div>
          ${
            openVinRows.length > 0
              ? `<table>
                  <thead>
                    <tr>
                      <th>Flagged VIN</th>
                      <th>Campaign &amp; Defect</th>
                      <th>Active Custody Control</th>
                      <th>Target Closeout Window</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${openVinRows
                      .map(
                        (v) => `
                      <tr>
                        <td style="font-family: monospace; font-weight: 700;">${formatExportVin(v.vin, isPaidActive)}</td>
                        <td>${v.recall}</td>
                        <td>Routed to dealer/shop work order; mileage &amp; repair verification tracked in RecallLogic</td>
                        <td>Prior to Binding (${Math.min(14, account.renewalDays ?? 14)} Days)</td>
                      </tr>`
                      )
                      .join("")}
                  </tbody>
                </table>`
              : `<p style="color: #059669; font-weight: 600;">Zero open NHTSA safety recalls remain on this schedule. All units verified clean for carrier binding.</p>`
          }

          <div style="margin-top: 20px; padding: 12px 14px; background: #f1f5f9; border-radius: 6px; font-size: 12px;">
            <strong>Live Underwriter Verification Portal:</strong> Carriers and loss-control engineers may inspect real-time closeout status at:<br/>
            <span style="font-family: monospace; color: #0369a1;">${fleetAuditUrl}</span>
          </div>

          <div class="footer">
            <span>Underwriter Submission Packet • Prepared by ${displayBrokerageName}</span>
            <span>Last mile of defensibility — proves whether a fleet can survive a claim, renewal, or audit</span>
          </div>
          <script>window.onload = () => { window.print(); };</script>
        </body>
      </html>
    `);
    packetWindow.document.close();

    if (!isPaidActive && source !== "hero_sample_strip") {
      setTimeout(() => {
        setIsPricingOpen(true);
      }, 600);
    } else if (!isPaidActive && source === "hero_sample_strip") {
      setDealDeskSpotlight("ams");
      setTimeout(() => {
        workflowWorkspaceRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 150);
    }
  };

  // Prospect Risk Teaser Generators
  const handleGenerateTeaser = (
    e?: React.FormEvent,
    preset?: { name: string; dot: string; units: number }
  ) => {
    if (e) e.preventDefault();
    const targetName = (preset?.name || teaserProspectName).trim();
    const targetDot = (preset?.dot || teaserDotNumber).trim() || "3481920";
    const units = preset?.units || Math.max(5, parseInt(teaserUnitEstimate, 10) || 45);

    if (!targetName) return;

    setTeaserProspectName(targetName);
    setTeaserDotNumber(targetDot);
    setTeaserUnitEstimate(String(units));
    setIsGeneratingTeaser(true);

    setTimeout(() => {
      const flagged = Math.max(2, Math.round(units * 0.14));
      const exposureDollars = (flagged * 250000).toLocaleString("en-US");
      const fleetUrl = new URL("/fleet", window.location.origin);
      fleetUrl.searchParams.set("demo", "true");
      fleetUrl.searchParams.set("org", targetName);
      fleetUrl.searchParams.set("company", displayBrokerageName);
      fleetUrl.searchParams.set("dot", targetDot);
      fleetUrl.searchParams.set("from", "broker");

      const result: TeaserAuditResult = {
        prospectName: targetName,
        dotNumber: targetDot,
        powerUnits: units,
        flaggedUnits: flagged,
        estimatedExposure: `$${exposureDollars}`,
        shareUrl: fleetUrl.toString(),
        openCampaigns: [
          {
            nhtsaId: "25V-418",
            component: "STEERING / TIE ROD ASSEMBLY",
            severity: "CRITICAL",
            summary:
              "Loss of steering control under highway load; immediate dealer inspection & torque verification required.",
            affectedUnits: Math.max(1, Math.ceil(flagged * 0.5)),
          },
          {
            nhtsaId: "25V-291",
            component: "SERVICE BRAKES, AIR / ABS VALVE",
            severity: "HIGH",
            summary:
              "Delayed pneumatic brake release increasing stopping distance and roadside OOS violation risk.",
            affectedUnits: Math.max(1, Math.floor(flagged * 0.5)),
          },
        ],
      };

      setTeaserResult(result);
      setIsGeneratingTeaser(false);

      trackAction("broker", "broker_bor_teaser_generated", {
        brokerage_name: displayBrokerageName,
        broker_email: leadEmail || user?.email || null,
        target_fleet: targetName,
        usdot_number: targetDot,
        estimated_units: units,
      });
    }, 400);
  };

  const handleCopyTeaserLink = async () => {
    if (!teaserResult) return;
    try {
      await navigator.clipboard.writeText(teaserResult.shareUrl);
      setCopiedTeaserLink(true);
      trackEvent({
        event: "broker_prospect_teaser_link_copied",
        portal: "broker",
        metadata: {
          is_high_intent: true,
          brokerage_name: displayBrokerageName,
          prospect_company: teaserResult.prospectName,
          usdot_number: teaserResult.dotNumber,
        },
      });
      setTimeout(() => setCopiedTeaserLink(false), 2500);
    } catch (err) {
      console.error("Failed to copy teaser link:", err);
    }
  };

  const handleDownloadTeaserPdf = () => {
    if (!teaserResult) return;

    trackAction("broker", "broker_underwriter_packet_exported", {
      source: "bor_teaser_pdf",
      brokerage_name: displayBrokerageName,
      prospect_company: teaserResult.prospectName,
      usdot_number: teaserResult.dotNumber,
      watermarked_preview: !isPaidActive,
    });

    const reportWindow = window.open("", "_blank", "width=900,height=1100");
    if (!reportWindow) return;

    const today = new Date().toLocaleDateString("en-US", {
      year: "numeric",
      month: "long",
      day: "numeric",
    });

    reportWindow.document.write(`
      <!DOCTYPE html>
      <html>
        <head>
          <title>Pre-Renewal Recall & Exposure Audit - ${teaserResult.prospectName}</title>
          <style>
            body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; padding: 40px; line-height: 1.5; position: relative; }
            .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 3px solid #0f172a; padding-bottom: 18px; margin-bottom: 24px; }
            .badge { display: inline-block; background: #eff6ff; color: #1d4ed8; font-weight: 700; font-size: 11px; padding: 4px 10px; border-radius: 4px; text-transform: uppercase; letter-spacing: 0.05em; }
            h1 { font-size: 22px; margin: 8px 0 4px; }
            .sub { color: #475569; font-size: 13px; }
            .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; margin-bottom: 24px; }
            .card { border: 1px solid #cbd5e1; border-radius: 8px; padding: 14px; background: #f8fafc; }
            .card-label { font-size: 11px; text-transform: uppercase; color: #64748b; font-weight: 700; }
            .card-val { font-size: 22px; font-weight: 800; margin-top: 4px; color: #0f172a; }
            .card-val.danger { color: #dc2626; }
            table { width: 100%; border-collapse: collapse; margin-top: 12px; font-size: 13px; }
            th, td { border: 1px solid #cbd5e1; padding: 10px 12px; text-align: left; }
            th { background: #0f172a; color: #ffffff; font-size: 11px; text-transform: uppercase; }
            .footer { margin-top: 32px; padding-top: 16px; border-top: 1px solid #cbd5e1; font-size: 12px; color: #475569; display: flex; justify-content: space-between; }
          </style>
        </head>
        <body>
          ${getWatermarkHtml(isPaidActive)}
          <div class="header">
            <div>
              <span class="badge">Pre-Renewal Risk &amp; BOR Briefing</span>
              <h1>${teaserResult.prospectName}</h1>
              <div class="sub">USDOT #${teaserResult.dotNumber} • Prepared Exclusively by <strong>${displayBrokerageName}</strong></div>
            </div>
            <div style="text-align: right;">
              <div style="font-weight: 800; font-size: 14px;">RecallLogic</div>
              <div class="sub">Single Chain of Custody</div>
              <div class="sub">${today}</div>
            </div>
          </div>

          <div class="grid">
            <div class="card">
              <div class="card-label">Estimated Power Units</div>
              <div class="card-val">${teaserResult.powerUnits} Units</div>
            </div>
            <div class="card">
              <div class="card-label">Open Safety Recall Flags</div>
              <div class="card-val danger">${teaserResult.flaggedUnits} Units Flagged</div>
            </div>
            <div class="card">
              <div class="card-label">Unmitigated Liability Exposure</div>
              <div class="card-val danger">${teaserResult.estimatedExposure}</div>
            </div>
          </div>

          <h2 style="font-size: 15px; margin-bottom: 6px;">Federal NHTSA Safety Campaigns Identified (Pre-Submission Scrub)</h2>
          <p class="sub" style="margin-top: 0;">Operating commercial vehicles with unresolved safety recalls creates immediate CSA Vehicle Maintenance exposure and heightened post-accident plaintiff liability.</p>

          <table>
            <thead>
              <tr>
                <th>NHTSA ID</th>
                <th>Safety System</th>
                <th>Severity</th>
                <th>Flagged Units</th>
                <th>Remediation &amp; Underwriter Requirement</th>
              </tr>
            </thead>
            <tbody>
              ${teaserResult.openCampaigns
                .map(
                  (c) => `
                <tr>
                  <td><strong>${c.nhtsaId}</strong></td>
                  <td>${c.component}</td>
                  <td><strong style="color:#dc2626;">${c.severity}</strong></td>
                  <td>${c.affectedUnits}</td>
                  <td>${c.summary}</td>
                </tr>`
                )
                .join("")}
            </tbody>
          </table>

          <div style="margin-top: 24px; padding: 16px; background: #eff6ff; border-left: 4px solid #2563eb; border-radius: 4px; font-size: 13px;">
            <strong>Next Step for Commercial Auto Renewal:</strong> ${displayBrokerageName} has provisioned an interactive Fleet Custody Workspace for ${teaserResult.prospectName} to verify active VINs, route open defects to shop work orders, and generate a 2-page Underwriter Custody Certificate prior to carrier marketing:<br/>
            <span style="color: #1d4ed8; font-family: monospace;">${teaserResult.shareUrl}</span>
          </div>

          <div class="footer">
            <span>Co-Branded Risk Control Brief • ${displayBrokerageName} × RecallLogic</span>
            <span>Single Chain of Custody Audit Proof</span>
          </div>
          <script>window.onload = () => { window.print(); };</script>
        </body>
      </html>
    `);
    reportWindow.document.close();

    if (!isPaidActive) {
      setTimeout(() => {
        setIsTeaserModalOpen(false);
        setIsPricingOpen(true);
      }, 600);
    }
  };

  const visibleAccounts = clientAccounts.filter((a) => {
    if (triageFilter === "ACTION") return a.openRecalls > 0 || a.hasNuclearRecall;
    if (triageFilter === "RENEWAL_30") return (a.renewalDays ?? 60) <= 30;
    return true;
  });

  const inspectedAccount =
    clientAccounts.find((a) => a.id === inspectedClientId) || clientAccounts[0];

  const inspectedSampleVins =
    (inspectedAccount && importedAccountVins[inspectedAccount.id]) ||
    (inspectedAccount && SAMPLE_ACCOUNT_VINS[inspectedAccount.id]) ||
    SAMPLE_ACCOUNT_VINS["vanguard-freight"];

  const parsedVinList = parseVinBatch(rawVinInput);
  const parsedQuickVinList = parseVinBatch(quickVinInput);

  const handleOpenIntegrationModal = (clientId: string, clientName: string) => {
    trackAction("broker", "sync_fleetio_modal_opened", {
      client_id: clientId,
      client_name: clientName,
    });
    setActiveSelectedClient({ id: clientId, name: clientName });
    setIsFleetioModalOpen(true);
  };

  const handleAuditClient = async (clientName: string, source: "alert_banner" | "account_card") => {
    await Promise.race([
      trackEvent({
        event: "broker_client_drilled_down",
        portal: "broker",
        metadata: { client_name: clientName, source },
      }),
      new Promise((resolve) => setTimeout(resolve, 350)),
    ]);

    if (onAuditClient) {
      onAuditClient(clientName);
    } else {
      window.location.href = buildFleetCustodyUrl(clientName);
    }
  };

  const handleQuickAccountScrub = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inspectedAccount) return;
    const allVins = parseVinBatch(quickVinInput);
    if (allVins.length === 0) {
      setQuickScrubNote("Enter at least one valid 17-character VIN to scrub this account.");
      return;
    }

    const vinsToCheck = isPaidActive ? allVins : allVins.slice(0, FREE_SANDBOX_VIN_CAP);
    const lockedCount = allVins.length - vinsToCheck.length;

    setQuickScrubNote("Checking NHTSA recall records for entered VINs...");
    const quickVinMeta = {
      is_high_intent: true,
      brokerage_name: displayBrokerageName,
      account_name: inspectedAccount.name,
      vin_count: vinsToCheck.length,
      gated_vin_count: lockedCount,
      vin_last4_list: vinsToCheck.map((v) => v.slice(-4)),
      source: "broker_workflow_inspector",
    };

    trackAction("broker", "vin_audit_submitted", quickVinMeta);
    void trackAction("broker", "live_vin_scanned", quickVinMeta);

    const tasks = await scrubVinsAndExportPdf({
      vins: vinsToCheck,
      accountName: inspectedAccount.name,
      preparedBy: displayBrokerageName,
      isPaid: isPaidActive,
    });
    const openCount = tasks.filter((t) => t.compliance_status === "OPEN").length;

    if (lockedCount > 0) {
      setQuickScrubNote(
        `Free sandbox previewed ${vinsToCheck.length} of ${allVins.length} VINs (${openCount} open recall(s) found; watermarked PDF exported). Activate Brokerage Practice to scrub all ${allVins.length} VINs.`
      );
      openPricingWithTelemetry("quick_vin_scrub_cap_gate", {
        startCheckoutSession: true,
      });
    } else {
      setQuickScrubNote(
        `Scrubbed ${vinsToCheck.length} VIN(s) for ${inspectedAccount.name}: ${openCount} open recall(s) found. ${
          isPaidActive ? "Underwriter certificate exported." : "Watermarked sample certificate exported."
        }`
      );
      if (!isPaidActive) {
        setTimeout(() => {
          openPricingWithTelemetry("quick_vin_scrub_preview");
        }, 500);
      }
    }
  };

  const handleSubmitBrokerLead = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!leadEmail.trim() || !leadEmail.includes("@")) return;

    setIsSubmittingLead(true);
    const cleanEmail = leadEmail.trim().toLowerCase();
    const cleanBrokerage = leadBrokerage.trim() || "Independent Brokerage";

    const { error } = await supabase.from("broker_leads").upsert(
      {
        email: cleanEmail,
        brokerage_name: cleanBrokerage,
        portfolio_size: leadPortfolioSize,
      },
      { onConflict: "email" }
    );

    setIsSubmittingLead(false);

    if (error) {
      console.error("Failed to save broker lead:", error);
      alert("Could not submit your request right now. Please try again.");
      return;
    }

    void trackAction("broker", "plan_tier_selected", {
      is_high_intent: true,
      plan_id: "broker",
      ui_plan_id: "broker",
      plan_name: "Brokerage Practice",
      price: "$995",
      brokerage_name: cleanBrokerage,
      portfolio_size: leadPortfolioSize,
      source: "broker_lead_activation_form",
    });

    trackAction("broker", "broker_lead_captured", {
      email: cleanEmail,
      brokerage_name: cleanBrokerage,
      portfolio_size: leadPortfolioSize,
    });

    trackAction("broker", "broker_underwriter_packet_exported", {
      brokerage_name: cleanBrokerage,
      source: "lead_modal_portfolio_pdf",
    });

    await exportLossControlPdf(
      "Vanguard Freight Lines",
      undefined,
      cleanBrokerage,
      isPaidActive
    );

    setLeadSubmitted(true);
    setTimeout(() => {
      setIsLeadModalOpen(false);
      setLeadSubmitted(false);
      if (!isPaidActive) {
        openPricingWithTelemetry("broker_lead_submitted_upgrade", {
          planId: "broker",
          planName: "Brokerage Practice",
          price: "$995",
          startCheckoutSession: true,
        });
      }
    }, 1400);
  };

  const handleRunInstantVinScrub = async (e: React.FormEvent) => {
    e.preventDefault();
    if (parsedVinList.length === 0) {
      alert("Please enter at least one valid 17-character VIN.");
      return;
    }

    const vinsToScrub = isPaidActive
      ? parsedVinList
      : parsedVinList.slice(0, FREE_SANDBOX_VIN_CAP);
    const lockedCount = parsedVinList.length - vinsToScrub.length;

    setIsScrubbingVins(true);
    const targetAccount = scrubAccountName.trim() || "Prospective Commercial Account";

    const batchVinMeta = {
      is_high_intent: true,
      brokerage_name: displayBrokerageName,
      account_name: targetAccount,
      vin_count: vinsToScrub.length,
      gated_vin_count: lockedCount,
      vin_last4_list: vinsToScrub.map((v) => v.slice(-4)),
      source: "25_vin_scrub_modal",
    };

    trackAction("broker", "vin_audit_submitted", batchVinMeta);
    void trackAction("broker", "live_vin_scanned", batchVinMeta);

    try {
      const tasks = await scrubVinsAndExportPdf({
        vins: vinsToScrub,
        accountName: targetAccount,
        preparedBy: displayBrokerageName,
        isPaid: isPaidActive,
      });

      const openCount = tasks.filter((t) => t.compliance_status === "OPEN").length;

      trackAction("broker", "broker_underwriter_packet_exported", {
        brokerage_name: displayBrokerageName,
        account_name: targetAccount,
        vin_count: vinsToScrub.length,
        open_recalls: openCount,
        watermarked_preview: !isPaidActive,
        source: "25_vin_scrub_modal",
      });

      setIsVinScrubModalOpen(false);
      if (!isPaidActive) {
        if (lockedCount > 0) {
          setQuickScrubNote(
            `Free sandbox previewed ${vinsToScrub.length} of ${parsedVinList.length} VINs with a sample watermark. Activate Brokerage Practice to scrub all ${parsedVinList.length} VINs and remove watermarks.`
          );
        }
        setTimeout(() => {
          openPricingWithTelemetry("25_vin_scrub_modal_preview", {
            startCheckoutSession: lockedCount > 0,
          });
        }, 500);
      }
    } finally {
      setIsScrubbingVins(false);
    }
  };

  const getTierBadgeDetails = (score: number, hasNuclear: boolean) => {
    if (hasNuclear || score < 60) {
      return {
        label: "OPEN CUSTODY EXPOSURE • High Priority Review",
        colorClass: "bg-red-950 text-red-300 border-red-700/80"
      };
    } else if (score >= 85) {
      return {
        label: "VERIFIED CUSTODY • Loss-Control Evidence Ready",
        colorClass: "bg-emerald-950 text-emerald-300 border-emerald-700/80"
      };
    } else if (score >= 70) {
      return {
        label: "PARTIAL CUSTODY • Baseline Underwriting",
        colorClass: "bg-amber-950 text-amber-300 border-amber-700/80"
      };
    } else {
      return {
        label: "ELEVATED EXPOSURE • Closeout Tracking Needed",
        colorClass: "bg-orange-950 text-orange-300 border-orange-700/80"
      };
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 px-6 pb-6 md:px-8 relative">
      {/* PINNED TOP STICKY ACTIVATE WORKSPACE BANNER */}
      <StickyActivateBanner
        portal="broker"
        companyName={displayBrokerageName}
        isPaidActive={isPaidActive}
        isPilotOffer={isPilotOffer}
        exposedCount={actionNeededCount}
        onActivateClick={() =>
          openPricingWithTelemetry("sticky_activate_banner", {
            startCheckoutSession: true,
          })
        }
        className="w-full mb-4 top-2 z-30 rounded-xl border border-cyan-500/40 shadow-lg overflow-hidden [&>div]:flex-nowrap [&>div]:items-center [&>div]:justify-between [&>div]:gap-3 [&_button]:shrink-0 [&_button]:whitespace-nowrap"
      />

      {/* STREAMLINED HEADER COMMAND BAR */}
      <div className="mb-5 border-b border-slate-800/90 pb-4 space-y-3.5">
        {/* ROW 1: Clean Title + Live Status + Primary BOR & Share Actions */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <Building2 className="w-6 h-6 text-cyan-400 shrink-0" />
              <h1 className="text-2xl font-bold tracking-tight text-white">
                {displayBrokerageName}
              </h1>
              <span className="inline-flex items-center gap-1.5 text-emerald-400 text-[11px] font-mono bg-emerald-950/50 border border-emerald-800/60 px-2.5 py-0.5 rounded-full whitespace-nowrap">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                NHTSA Custody Active
              </span>
            </div>
            <p className="text-cyan-200 font-semibold text-xs sm:text-sm mt-1.5">
              RecallLogic proves whether your accounts can survive a claim, renewal, or audit—so you can focus on renewals and BOR wins.
            </p>
            <p className="text-slate-400 text-xs mt-0.5">
              Pre-bind &amp; renewal VIN scrubs, 1-click escalations, and VIN-level closeout proof across Fleetio, Geotab, and Samsara (rolling out in phases).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                trackEvent({
                  event: "prospect_teaser_modal_opened",
                  portal: "broker",
                  metadata: { source: "header_button", brokerage_name: displayBrokerageName },
                });
                setIsTeaserModalOpen(true);
              }}
              className="flex items-center gap-1.5 bg-sky-500 hover:bg-sky-400 text-slate-950 px-3.5 py-2 rounded-lg text-xs font-bold transition shadow-md shadow-sky-500/20 cursor-pointer whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5 shrink-0" /> Win New BOR Teaser
            </button>

            <div className="flex items-center bg-slate-900 border border-slate-700/90 rounded-lg p-0.5 whitespace-nowrap">
              <button
                type="button"
                onClick={async () => {
                  const onboardingLink = buildBrokerInviteUrl();
                  trackEvent({
                    event: "broker_onboarding_link_copied",
                    portal: "broker",
                    metadata: { brokerage_name: displayBrokerageName },
                  });
                  try {
                    await navigator.clipboard.writeText(onboardingLink);
                    setIsCopied(true);
                    setTimeout(() => setIsCopied(false), 2500);
                  } catch (err) {
                    console.error("Clipboard copy failed:", err);
                  }
                }}
                className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:text-white hover:bg-slate-800 rounded transition cursor-pointer"
                title="Copy client onboarding URL to clipboard"
              >
                <Share2 className={`w-3.5 h-3.5 ${isCopied ? "text-emerald-400" : "text-cyan-400"}`} />
                <span>{isCopied ? "Copied" : "Share"}</span>
              </button>

              <span className="text-slate-700">|</span>

              <button
                type="button"
                onClick={() => {
                  trackEvent({
                    event: "broker_email_draft_opened",
                    portal: "broker",
                    metadata: { brokerage_name: displayBrokerageName },
                  });
                  const onboardingLink = buildBrokerInviteUrl();
                  const subject = encodeURIComponent("Single Chain of Custody Review & Renewal Readiness");
                  const body = encodeURIComponent(
`Hi Team,

Ahead of upcoming commercial auto renewal and BOR discussions, ${displayBrokerageName} has prepared a Single Chain of Custody recall review for your fleet.

Unaddressed safety recalls and unverified shop closeouts create clear renewal and underwriting friction. Please review your fleet custody workspace to verify open vs. closed recall status and support your renewal packet:
${onboardingLink}

Best regards,
Commercial Transportation Risk Division
${displayBrokerageName}`
                  );
                  window.location.href = `mailto:?subject=${subject}&body=${body}`;
                }}
                className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-cyan-300 hover:text-cyan-200 hover:bg-cyan-950/40 rounded transition cursor-pointer"
                title="Open pre-drafted client email invitation in Outlook / Gmail"
              >
                <Mail className="w-3.5 h-3.5 text-cyan-400" />
                <span>Invite Client ↗</span>
              </button>
            </div>
          </div>
        </div>

      </div>

      {/* BEFORE / AFTER PROOF & 30-DAY CREDIT-APPLIED PILOT STRIP */}
      <div className="mb-5 rounded-2xl bg-gradient-to-r from-slate-900 via-[#0B1424] to-amber-950/25 border border-amber-500/40 p-5 shadow-xl space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-800/90 pb-3.5">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[10px] font-mono font-bold uppercase tracking-widest text-amber-300">
                First-10-Seconds Proof · Zero Manual Re-Keying
              </span>
              <span className="px-2 py-0.5 rounded bg-slate-950 text-cyan-300 border border-cyan-500/30 text-[10px] font-mono">
                AMS / ACORD 125 &amp; 127 Supplement Ready Below ↓
              </span>
            </div>
            <h2 className="text-base sm:text-lg font-extrabold text-white font-mono mt-1">
              Drop In a Messy Schedule or Loss Run — Get an AMS Cover Note &amp; Carrier Supplement
            </h2>
            <p className="text-[11px] font-mono text-slate-400 mt-1">
              Test the live VIN schedule scrubber &amp; AMS supplement builder directly below (no pop-up modal blocking the workspace).
            </p>
          </div>
          <div className="flex flex-col items-stretch sm:items-end gap-1.5 font-mono text-xs shrink-0">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setQuickVinInput(MESSY_LOSS_RUN_SAMPLE);
                  setQuickScrubNote(
                    "✓ Loaded 4 noisy loss-run & mid-term swap rows → 3 unique 17-char VINs extracted (1 duplicate auto-merged). Click 'Scrub VINs' or test Copy AMS Note on the right."
                  );
                  setDealDeskSpotlight("scrub");
                  void trackAction("broker", "broker_messy_parser_tested", {
                    is_high_intent: true,
                    source: "hero_inline_deal_desk",
                    brokerage_name: displayBrokerageName,
                  });
                  workflowWorkspaceRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
                  setTimeout(() => {
                    quickVinInputRef.current?.focus({ preventScroll: true });
                  }, 350);
                }}
                className="px-3 py-2 rounded-lg bg-slate-950 hover:bg-slate-800 text-emerald-300 border border-emerald-500/50 font-bold cursor-pointer transition whitespace-nowrap"
              >
                Test Messy Loss-Run Inline ↓
              </button>
              <button
                type="button"
                onClick={() => {
                  void trackAction("broker", "broker_sample_packet_opened", {
                    source: "before_after_strip",
                    brokerage_name: displayBrokerageName,
                  });
                  handleExportUnderwriterPacket(
                    inspectedAccount || {
                      id: "vanguard-freight",
                      name: "Vanguard Freight Lines",
                      tier: "ENTERPRISE TIER",
                      totalVins: 84,
                      openRecalls: 2,
                      clearedRecalls: 82,
                      safetyScore: 82,
                      financialExposureUsd: 250000,
                      hasNuclearRecall: true,
                      renewalDays: 24,
                    },
                    "hero_sample_strip"
                  );
                }}
                className="px-3.5 py-2 rounded-lg bg-slate-950 hover:bg-slate-800 text-cyan-300 border border-cyan-500/50 font-bold cursor-pointer transition whitespace-nowrap"
              >
                Open Sample Packet ↗
              </button>
              <button
                type="button"
                onClick={() => {
                  void trackAction("broker", "broker_pilot_cta_clicked", {
                    pilot_price: "$495",
                    credited_to: "Brokerage Practice ($995/mo)",
                    brokerage_name: displayBrokerageName,
                  });
                  setIsPilotModalOpen(true);
                }}
                className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold cursor-pointer transition whitespace-nowrap"
              >
                Start 30-Day Credit Pilot ($495) →
              </button>
            </div>
            <span className="text-[10px] text-amber-200/90">
              $495 pilot applies toward Month 1 ($995/mo) · Invoice-first or card options inside
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 font-mono text-xs">
          <button
            type="button"
            onClick={() => {
              setDealDeskSpotlight("ams");
              workflowWorkspaceRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
            }}
            className="text-left rounded-xl bg-rose-950/20 hover:bg-rose-950/35 border border-rose-500/30 hover:border-rose-400/60 p-3.5 space-y-1 transition cursor-pointer"
          >
            <div className="text-[10px] font-bold uppercase text-rose-300 flex items-center justify-between">
              <span>1 · AMS &amp; CSR Friction Solved</span>
              <span className="text-rose-200/80">Try Below ↓</span>
            </div>
            <p className="text-slate-300 leading-snug">
              No manual re-typing into Applied Epic or AMS360: 1-click <strong>Copy AMS Submission Note</strong> + <strong>AMS CSV</strong> + printable ACORD 125/127 supplement.
            </p>
          </button>
          <button
            type="button"
            onClick={() => {
              setDealDeskSpotlight("ams");
              workflowWorkspaceRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
            }}
            className="text-left rounded-xl bg-sky-950/25 hover:bg-sky-950/40 border border-sky-500/35 hover:border-sky-400/60 p-3.5 space-y-1 transition cursor-pointer"
          >
            <div className="text-[10px] font-bold uppercase text-sky-300 flex items-center justify-between">
              <span>2 · Insured Shop Delay Fallback</span>
              <span className="text-sky-200/80">Try Below ↓</span>
            </div>
            <p className="text-slate-200 leading-snug">
              When fleets stall on repairs days before bind, toggle a <strong>14-Day Conditional Pre-Bind Commitment</strong> so underwriters see a documented remediation plan instead of radio silence.
            </p>
          </button>
          <button
            type="button"
            onClick={() => {
              setQuickVinInput(MESSY_LOSS_RUN_SAMPLE);
              setQuickScrubNote(
                "✓ Loaded 4 noisy loss-run & mid-term swap rows → 3 unique 17-char VINs extracted (1 duplicate auto-merged)."
              );
              setDealDeskSpotlight("scrub");
              workflowWorkspaceRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
            }}
            className="text-left rounded-xl bg-emerald-950/20 hover:bg-emerald-950/35 border border-emerald-500/35 hover:border-emerald-400/60 p-3.5 space-y-1 transition cursor-pointer"
          >
            <div className="text-[10px] font-bold uppercase text-emerald-300 flex items-center justify-between">
              <span>3 · E&amp;O-Clean &amp; Messy-File Ready</span>
              <span className="text-emerald-200/80">Load Sample ↓</span>
            </div>
            <p className="text-slate-100 leading-snug">
              Extracts &amp; deduplicates VINs from ugly loss runs or mid-term swaps, and frames all scores as <strong>supporting underwriting evidence</strong> (never guaranteed carrier discounts).
            </p>
          </button>
        </div>
      </div>

      {/* ABOVE-THE-FOLD 2-COLUMN DEAL DESK: SCRUB VIN SCHEDULE + AMS & CARRIER SUBMISSION SUPPLEMENT */}
      {inspectedAccount && (
        <div
          ref={workflowWorkspaceRef}
          className="mb-6 bg-[#0A101D] border border-cyan-500/50 rounded-2xl p-5 sm:p-6 space-y-5 scroll-mt-24 shadow-2xl"
        >
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-800 pb-4">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="px-2 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/40 text-[10px] font-mono text-cyan-300 uppercase tracking-wider font-bold">
                  LIVE SUBMISSION DEAL DESK
                </span>
                <span className="text-[11px] font-mono text-slate-300 uppercase tracking-wider font-semibold">
                  {inspectedAccount.remediationStage || "Custody Monitoring Active"}
                </span>
                {clientAccounts.length > 1 && (
                  <div className="inline-flex items-center gap-1.5 font-mono text-[11px]">
                    <button
                      type="button"
                      onClick={() => {
                        const idx = clientAccounts.findIndex((a) => a.id === inspectedAccount.id);
                        const prevIdx =
                          idx <= 0 ? clientAccounts.length - 1 : idx - 1;
                        setInspectedClientId(clientAccounts[prevIdx].id);
                      }}
                      className="px-2.5 py-0.5 rounded bg-slate-900 hover:bg-slate-800 text-cyan-300 border border-slate-700 font-bold transition cursor-pointer"
                    >
                      ← Prev Account
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const idx = clientAccounts.findIndex((a) => a.id === inspectedAccount.id);
                        const nextIdx =
                          idx < 0 || idx >= clientAccounts.length - 1 ? 0 : idx + 1;
                        setInspectedClientId(clientAccounts[nextIdx].id);
                      }}
                      className="px-2.5 py-0.5 rounded bg-slate-900 hover:bg-slate-800 text-cyan-300 border border-slate-700 font-bold transition cursor-pointer"
                    >
                      Next Account →
                    </button>
                  </div>
                )}
              </div>
              <h2 className="text-xl font-bold text-white mt-1.5">
                {inspectedAccount.name}{" "}
                <span className="text-xs font-mono font-normal text-slate-400">
                  · Renewal in {inspectedAccount.renewalDays ?? 30} days · {inspectedAccount.openRecalls} Open Recall(s)
                  {(inspectedAccount.oldestOpenDefectDays ?? 0) > 0
                    ? ` · Oldest defect open ${inspectedAccount.oldestOpenDefectDays}d`
                    : ""}
                </span>
              </h2>
              <p className="text-xs font-mono text-amber-300/90 mt-1">
                Why This Account Matters at Renewal:{" "}
                {inspectedAccount.openRecalls > 0
                  ? `${inspectedAccount.openRecalls} open recall(s) ($${(inspectedAccount.financialExposureUsd || 0).toLocaleString()} est. exposure) need closeout proof or a 14-day pre-bind schedule before carrier review.`
                  : "Verified clean custody posture—ready to package alongside ACORD 125/127 for underwriting review."}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => handleAuditClient(inspectedAccount.name, "account_card")}
                className="px-3.5 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-semibold transition cursor-pointer whitespace-nowrap"
              >
                Open Fleet Custody View →
              </button>
            </div>
          </div>

          {/* PRIMARY 2-COLUMN WORKSPACE: SCRUB VIN SCHEDULE (LEFT) + AMS & CARRIER SUPPLEMENT (RIGHT) */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* LEFT: SCRUB VIN CUSTODY SCHEDULE */}
            <div
              onClick={() => {
                if (dealDeskSpotlight === "scrub") setDealDeskSpotlight("none");
              }}
              className={`lg:col-span-7 rounded-xl p-4 bg-slate-950/65 border transition space-y-3 ${
                dealDeskSpotlight === "scrub"
                  ? "border-emerald-400 ring-2 ring-emerald-400/40"
                  : "border-slate-800/90"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-mono font-bold text-white uppercase flex items-center gap-1.5">
                  <ClipboardList className="w-4 h-4 text-cyan-400" />
                  Scrub VIN Custody Schedule
                </h3>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setQuickVinInput(MESSY_LOSS_RUN_SAMPLE);
                      setQuickScrubNote(
                        "✓ Extracted 3 unique 17-char VINs from 4 noisy loss-run & swap lines (1 duplicate merged)."
                      );
                      void trackAction("broker", "broker_messy_parser_tested", {
                        is_high_intent: true,
                        source: "inline_schedule_pill",
                        brokerage_name: displayBrokerageName,
                      });
                    }}
                    className="text-[11px] font-mono font-bold text-emerald-300 hover:text-emerald-200 bg-emerald-950/60 border border-emerald-500/40 px-2.5 py-1 rounded-md cursor-pointer transition"
                  >
                    + Load Messy Loss-Run Sample
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsScheduleImportOpen(true)}
                    className="text-[11px] font-mono font-bold text-sky-300 hover:text-sky-200 bg-sky-950/70 border border-sky-500/40 px-2.5 py-1 rounded-md cursor-pointer transition flex items-center gap-1"
                  >
                    <Upload className="w-3 h-3 text-sky-400" /> Import ACORD 127 / Diff
                  </button>
                </div>
              </div>

              <div className="rounded-lg border border-slate-800 bg-slate-950/90 divide-y divide-slate-800/80 text-xs font-mono">
                {inspectedSampleVins.map((row) => (
                  <div key={row.vin} className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <p className="text-white font-bold">
                        {formatExportVin(row.vin, isPaidActive)}{" "}
                        <span className="text-slate-400 font-normal">· {row.unit}</span>
                      </p>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        {row.recall}
                        {row.status === "OPEN" && (row.daysOpen ?? 0) > 0
                          ? ` • Open ${row.daysOpen}d (Stale Escalation)`
                          : ""}
                      </p>
                    </div>
                    <span
                      className={`px-2.5 py-1 rounded text-[10px] font-bold shrink-0 ${
                        row.status === "OPEN"
                          ? "bg-red-950 text-red-300 border border-red-700/70"
                          : "bg-emerald-950 text-emerald-300 border border-emerald-700/70"
                      }`}
                    >
                      {row.status} · {row.severity}
                    </span>
                  </div>
                ))}
              </div>

              <form onSubmit={handleQuickAccountScrub} className="space-y-2 pt-1">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
                  <span className="text-slate-400">
                    Paste raw loss-run lines, mid-term swaps, or ACORD 127 VINs (up to 5 free in preview):
                  </span>
                  {quickVinInput.trim().length > 0 && (
                    <span className="text-emerald-400 font-bold">
                      {parsedQuickVinList.length} unique 17-char VIN(s) detected
                    </span>
                  )}
                </div>
                <textarea
                  ref={quickVinInputRef}
                  rows={3}
                  value={quickVinInput}
                  onChange={(e) => setQuickVinInput(e.target.value)}
                  placeholder={
                    isPaidActive
                      ? "Paste raw loss-run rows, mid-term vehicle swaps, or 17-char VINs..."
                      : "Paste up to 5 VINs or click '+ Load Messy Loss-Run Sample' above..."
                  }
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-white placeholder-slate-500 focus:border-cyan-400 outline-none"
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {quickVinInput.trim().length > 0 ? (
                    <button
                      type="button"
                      onClick={() => {
                        setQuickVinInput("");
                        setQuickScrubNote("");
                      }}
                      className="text-[11px] font-mono text-slate-400 hover:text-white cursor-pointer"
                    >
                      Clear Input
                    </button>
                  ) : (
                    <span className="text-[10px] font-mono text-slate-500">
                      Auto-strips claim numbers, policy headers &amp; duplicate VINs
                    </span>
                  )}
                  <button
                    type="submit"
                    className="px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-mono font-bold transition cursor-pointer whitespace-nowrap"
                  >
                    Scrub VINs &amp; Preview PDF →
                  </button>
                </div>
              </form>
              {quickScrubNote && (
                <div className="rounded-lg bg-cyan-950/40 border border-cyan-500/40 px-3 py-2 text-[11px] font-mono text-cyan-200">
                  {quickScrubNote}
                </div>
              )}
            </div>

            {/* RIGHT: AMS & CARRIER SUBMISSION SUPPLEMENT */}
            <div
              onClick={() => {
                if (dealDeskSpotlight === "ams") setDealDeskSpotlight("none");
              }}
              className={`lg:col-span-5 bg-slate-950/85 border rounded-xl p-5 flex flex-col justify-between space-y-4 transition ${
                dealDeskSpotlight === "ams"
                  ? "border-cyan-400 ring-2 ring-cyan-400/40"
                  : "border-slate-800"
              }`}
            >
              <div className="space-y-3 font-mono">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-emerald-400 uppercase tracking-wider">
                    AMS &amp; Carrier Submission Supplement
                  </span>
                  <span className="text-[11px] text-slate-400">
                    Index {inspectedAccount.safetyScore}/100
                  </span>
                </div>

                <p className="text-xs text-slate-300 leading-relaxed">
                  Attach directly alongside <strong>ACORD 125 / 127 / 132 &amp; loss runs</strong> without CSR re-keying—bundles{" "}
                  <strong className="text-white">{inspectedAccount.clearedRecalls} cleared</strong> vs.{" "}
                  <strong className="text-red-300">{inspectedAccount.openRecalls} open</strong> VINs plus AMS copy-paste notes (supporting underwriting evidence; carrier credits subject to filing).
                </p>

                {inspectedAccount.openRecalls > 0 && (
                  <div className="p-3 rounded-lg bg-sky-950/30 border border-sky-500/40 space-y-1.5 text-[11px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-sky-300">
                        Insured Shop Delay? Log Pre-Bind Schedule
                      </span>
                      <button
                        type="button"
                        onClick={() => handleToggleConditionalCommitment(inspectedAccount)}
                        className={`px-2 py-0.5 rounded text-[10px] font-bold border cursor-pointer transition ${
                          conditionalCommitments[inspectedAccount.id]
                            ? "bg-emerald-500/20 text-emerald-300 border-emerald-400/60"
                            : "bg-slate-900 hover:bg-slate-800 text-amber-300 border-amber-500/50"
                        }`}
                      >
                        {conditionalCommitments[inspectedAccount.id]
                          ? "✓ 14d Commitment Attached"
                          : "+ Attach 14d Shop Commitment"}
                      </button>
                    </div>
                    <p className="text-slate-300 text-[10px] leading-snug">
                      Stamps a 14-day conditional dealer/shop remediation window into the packet &amp; AMS note so marketing isn&apos;t stalled waiting on shop bays.
                    </p>
                  </div>
                )}

                <div className="p-3 rounded-lg bg-slate-900 border border-slate-800 space-y-1.5 text-[11px]">
                  <div className="text-[10px] uppercase text-slate-400 font-bold">
                    Ready for Applied Epic / AMS360 / Carrier Portal:
                  </div>
                  <div className="text-slate-300">• ACORD 125/127 VIN recall &amp; closeout supplement PDF</div>
                  <div className="text-slate-300">• 1-click AMS / underwriter email cover-note summary</div>
                  <div className="text-slate-300">• E&amp;O-clean loss-control evidence posture</div>
                  <div className="flex justify-between pt-1.5 border-t border-slate-800 gap-2">
                    <span className="text-slate-400 shrink-0">File Posture:</span>
                    <span className="text-cyan-300 font-bold text-right">
                      {conditionalCommitments[inspectedAccount.id]
                        ? "14d Conditional Pre-Bind Schedule"
                        : inspectedAccount.underwriterDiscount || "Standard Underwriting Review"}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Renewal Window:</span>
                    <span className="text-amber-300 font-bold">
                      {inspectedAccount.renewalDays ?? 30} Days Remaining
                    </span>
                  </div>
                </div>
              </div>

              <div className="space-y-2 pt-2 border-t border-slate-800/80 font-mono">
                <button
                  type="button"
                  onClick={() => handleExportUnderwriterPacket(inspectedAccount, "underwriter_tab")}
                  className="w-full py-2.5 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold flex items-center justify-center gap-2 cursor-pointer transition shadow-lg shadow-emerald-950/40"
                >
                  <FolderCheck className="w-4 h-4" />{" "}
                  {isPaidActive
                    ? "Export ACORD Supplement Packet PDF ↗"
                    : "Preview Supplement Packet (Watermarked) ↗"}
                </button>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => handleCopyAmsCoverNote(inspectedAccount)}
                    className="py-2 px-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-cyan-500/40 text-cyan-300 text-[11px] font-bold flex items-center justify-center gap-1.5 cursor-pointer transition"
                    title="Copy structured narrative for Applied Epic, AMS360, or underwriter submission email"
                  >
                    {copiedAmsAccountId === inspectedAccount.id ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" /> AMS Note Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5 text-cyan-400" /> Copy AMS Note
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => handleDownloadAmsCsv(inspectedAccount)}
                    className="py-2 px-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 text-[11px] font-bold flex items-center justify-center gap-1.5 cursor-pointer transition"
                    title="Download normalized VIN custody CSV for agency management system attachment"
                  >
                    {copiedCsvAccountId === inspectedAccount.id ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" /> CSV Downloaded
                      </>
                    ) : (
                      <>
                        <FileText className="w-3.5 h-3.5 text-emerald-400" /> Export AMS CSV
                      </>
                    )}
                  </button>
                </div>

                {!isPaidActive && (
                  <div className="space-y-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        void trackAction("broker", "broker_pilot_cta_clicked", {
                          is_high_intent: true,
                          source: "deal_desk_ams_card",
                          pilot_price: "$495",
                          credited_to: "Brokerage Practice ($995/mo)",
                          brokerage_name: displayBrokerageName,
                          account_name: inspectedAccount.name,
                        });
                        setIsPilotModalOpen(true);
                      }}
                      className="w-full py-2.5 px-3 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-extrabold flex items-center justify-center gap-1.5 cursor-pointer transition shadow-md shadow-amber-950/30"
                    >
                      Start 30-Day Credit Pilot ($495 · Applies to Month 1) →
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        openPricingWithTelemetry("broker_packet_card_checkout", {
                          planId: "broker",
                          planName: "Brokerage Practice",
                          price: "$995",
                          startCheckoutSession: true,
                        })
                      }
                      className="w-full py-1.5 px-3 rounded-lg bg-slate-900/90 hover:bg-slate-800 border border-amber-500/30 text-amber-200 hover:text-amber-100 text-[11px] font-bold flex items-center justify-center gap-1.5 cursor-pointer transition"
                    >
                      Or Activate Full Brokerage Practice ($995/mo · Up to 5 Fleets) →
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => handleOneClickEscalationDispatch(inspectedAccount, "copy")}
                  className="w-full py-1.5 px-3 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 hover:text-white text-[11px] flex items-center justify-center gap-1.5 cursor-pointer transition"
                >
                  {copiedAccountId === inspectedAccount.id ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-400" /> Copied Client Escalation
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5 text-cyan-400" /> Copy Client Escalation Draft
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>

          {/* UNIFIED 4-LINK CHAIN OF CUSTODY (ACCOUNT VS. BOOK TOGGLE — ZERO DUPLICATION) */}
          <div className="pt-3 border-t border-slate-800/80 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 font-mono text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[10px] font-bold uppercase tracking-widest text-cyan-400">
                  4-Link Defensibility Chain
                </span>
                {isSampleDemoBook && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/40">
                    SAMPLE DEMO BOOK · 5 FLEETS
                  </span>
                )}
              </div>

              <div className="inline-flex items-center rounded-lg bg-slate-950 border border-slate-800 p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setChainScopeMode("account")}
                  className={`px-2.5 py-1 rounded-md font-bold transition cursor-pointer ${
                    chainScopeMode === "account"
                      ? "bg-cyan-500/20 text-cyan-200 border border-cyan-500/40"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  This Account ({inspectedAccount.totalVins} VINs)
                </button>
                <button
                  type="button"
                  onClick={() => setChainScopeMode("portfolio")}
                  className={`px-2.5 py-1 rounded-md font-bold transition cursor-pointer ${
                    chainScopeMode === "portfolio"
                      ? "bg-cyan-500/20 text-cyan-200 border border-cyan-500/40"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  Full Book Rollup ({clientAccounts.length} Fleets · {totalManagedVins} VINs)
                </button>
              </div>
            </div>

            {chainScopeMode === "account" ? (
              <CustodyChainWrapper
                sealLabel={`${inspectedAccount.name.toUpperCase()} · RENEWAL ${inspectedAccount.renewalDays ?? 30}D · ${inspectedAccount.totalVins} VINS`}
                completeness={getAccountCustodyCompleteness(inspectedAccount)}
              />
            ) : (
              <CustodyChainWrapper
                sealLabel={`${isSampleDemoBook ? "SAMPLE BOOK · " : ""}${clientAccounts.length} ACCOUNTS · ${totalManagedVins} VINS · ${actionNeededCount} OPEN`}
                onSelectLink={(link) => {
                  if (link === "notice" || link === "exposure") {
                    setTriageFilter("ACTION");
                    radarSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
                  } else if (link === "field_context") {
                    setIsVinScrubModalOpen(true);
                  } else {
                    workflowWorkspaceRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
                  }
                }}
                completeness={{
                  score:
                    (clientAccounts.length > 0 ? 1 : 0) +
                    (totalManagedVins > 0 ? 1 : 0) +
                    (portfolioHasFieldContext ? 1 : 0) +
                    (portfolioHasCloseout ? 1 : 0),
                  max: 4,
                  tier:
                    clientAccounts.length === 0
                      ? "UNLINKED"
                      : portfolioHasFieldContext && portfolioHasCloseout
                      ? "COMPLETE"
                      : "PARTIAL",
                  missing: portfolioMissingLinks,
                  labels: {
                    notice: { present: clientAccounts.length > 0, label: "Notice" },
                    exposure: { present: totalManagedVins > 0, label: "Exposure" },
                    field_context: {
                      present: portfolioHasFieldContext,
                      label: "Field Context (DVIR & Faults)",
                      reason: `${pendingFieldContextCount} account(s) pending DVIR / no-fault attestation`,
                    },
                    closeout: {
                      present: portfolioHasCloseout,
                      label: "Closeout",
                      reason: `${actionNeededCount} account(s) pending shop closeout`,
                    },
                  },
                }}
              />
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              <div className="rounded-xl bg-slate-950/75 border border-slate-800/90 px-4 py-2.5">
                <button
                  type="button"
                  onClick={() => setIsAccountTrailExpanded((prev) => !prev)}
                  className="w-full flex items-center justify-between gap-2 font-mono text-xs cursor-pointer text-left"
                >
                  <span className="text-[10px] font-bold uppercase tracking-wider text-cyan-300 flex items-center gap-1.5">
                    {isAccountTrailExpanded ? (
                      <ChevronUp className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                    )}
                    {isAccountTrailExpanded
                      ? "Hide 4-Stage Account Audit Trail"
                      : "Inspect 4-Stage Account Audit Trail"}
                  </span>
                  <span className="text-[10px] text-slate-400">
                    Index {inspectedAccount.safetyScore}/100
                  </span>
                </button>
              </div>

              <div className="rounded-xl bg-slate-950/75 border border-slate-800/90 px-4 py-2.5">
                <button
                  type="button"
                  onClick={() => setIsChainExplainerOpen((prev) => !prev)}
                  className="w-full flex items-center justify-between gap-2 font-mono text-xs cursor-pointer text-left"
                >
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
                    {isChainExplainerOpen ? (
                      <ChevronUp className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                    )}
                    {isChainExplainerOpen
                      ? "Hide How the 4 Links Win Renewals"
                      : "Why Carriers Care: How the 4 Links Win Renewals"}
                  </span>
                  <span className="text-[10px] text-cyan-400">Notice → Closeout</span>
                </button>
              </div>
            </div>

            {isAccountTrailExpanded && (
              <div className="rounded-xl bg-slate-950/80 border border-slate-800 p-4">
                <div className="space-y-2.5 border-l-2 border-slate-800 ml-2 pl-4">
                  {buildBrokerAccountCustodyTrail(inspectedAccount, inspectedSampleVins).map((stage) => (
                    <div
                      key={stage.id}
                      className="relative bg-slate-900/85 border border-slate-800 rounded-lg p-3"
                    >
                      <span
                        className={`absolute -left-[23px] top-3.5 w-2.5 h-2.5 rounded-full border-2 border-[#0A101D] ${
                          stage.tone === "emerald"
                            ? "bg-emerald-400"
                            : stage.tone === "sky"
                            ? "bg-sky-400"
                            : "bg-amber-400"
                        }`}
                      />
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-slate-400">
                        <span>
                          {stage.stageLabel} • {stage.timestamp}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 text-cyan-300">
                          {stage.source}
                        </span>
                      </div>
                      <div className="text-xs font-bold text-white mt-1">{stage.title}</div>
                      <p className="text-[11px] text-slate-400 mt-0.5 leading-relaxed">
                        {stage.detail}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {isChainExplainerOpen && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-[11px] font-mono">
                <div className="rounded-xl bg-slate-950/90 border border-slate-800 p-3">
                  <div className="text-cyan-300 font-bold">01 · Notice</div>
                  <div className="text-slate-400 mt-1 leading-snug">
                    Anchors the federal NHTSA campaign, component, and issue date against every schedule VIN.
                  </div>
                </div>
                <div className="rounded-xl bg-slate-950/90 border border-slate-800 p-3">
                  <div className="text-cyan-300 font-bold">02 · Exposure</div>
                  <div className="text-slate-400 mt-1 leading-snug">
                    Tracks post-notice miles and modeled recall exposure so renewal risk surfaces early.
                  </div>
                </div>
                <div className="rounded-xl bg-slate-950/90 border border-slate-800 p-3">
                  <div className="text-cyan-300 font-bold">03 · Field Context (DVIR &amp; Faults)</div>
                  <div className="text-slate-400 mt-1 leading-snug">
                    Pairs DVIR defect logs, telematics fault codes, or no-fault window attestations with the recall.
                  </div>
                </div>
                <div className="rounded-xl bg-slate-950/90 border border-slate-800 p-3">
                  <div className="text-emerald-300 font-bold">04 · Closeout</div>
                  <div className="text-slate-400 mt-1 leading-snug">
                    Verifies shop work-order completion &amp; meter proof as supporting loss-control documentation (carrier credits subject to underwriter review).
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* SECTION 3: BROKER ACTIONS HUB (INGEST, BOR TEASER & 90/60/30-DAY ESCALATIONS) */}
      <div
        ref={radarSectionRef}
        className="mb-6 rounded-2xl bg-gradient-to-r from-amber-950/35 via-slate-900/95 to-slate-900/95 border border-amber-500/40 p-5 shadow-xl space-y-4 scroll-mt-28"
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-800/90 pb-3.5">
          <div className="flex items-start gap-3">
            <div className="p-2 rounded-lg bg-amber-500/15 border border-amber-500/40 text-amber-300 shrink-0 mt-0.5">
              <Clock className="w-5 h-5" />
            </div>
            <div>
              <span className="text-[10px] font-mono font-bold uppercase tracking-widest text-amber-300">
                Broker Actions · Schedule Scrubs, BORs &amp; 90 / 60 / 30-Day Escalations
              </span>
              <h2 className="text-base sm:text-lg font-extrabold text-white font-mono mt-0.5">
                Import Schedules, Scrub VINs &amp; Dispatch Renewal Alerts ({totalStaleOpenUnits} Stale &gt;14d)
              </h2>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 font-mono text-xs shrink-0">
            <button
              type="button"
              onClick={() => {
                trackEvent({ event: "schedule_import_modal_opened", portal: "broker", metadata: { source: "actions_hub" } });
                setIsScheduleImportOpen(true);
              }}
              className="flex items-center gap-1.5 bg-slate-950 hover:bg-slate-800 border border-sky-500/40 text-sky-300 px-3 py-1.5 rounded-lg font-semibold transition cursor-pointer whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5 text-sky-400 shrink-0" /> Import ACORD 127
            </button>
            <button
              type="button"
              onClick={() => {
                trackEvent({ event: "vin_scrub_modal_opened", portal: "broker", metadata: { source: "actions_hub" } });
                setIsVinScrubModalOpen(true);
              }}
              className="flex items-center gap-1.5 bg-slate-950 hover:bg-slate-800 border border-emerald-500/40 text-emerald-300 px-3 py-1.5 rounded-lg font-semibold transition cursor-pointer whitespace-nowrap"
            >
              <Search className="w-3.5 h-3.5 text-emerald-400 shrink-0" /> Scrub 25 VINs
            </button>
            <button
              type="button"
              onClick={() => handleOpenIntegrationModal("vanguard-freight", "Vanguard Freight Lines")}
              className="flex items-center gap-1.5 bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-300 hover:text-white px-3 py-1.5 rounded-lg font-medium transition cursor-pointer whitespace-nowrap"
            >
              <Plug className="w-3.5 h-3.5 text-cyan-400 shrink-0" /> Upload CSV / API
            </button>
            <button
              type="button"
              onClick={() => {
                trackEvent({ event: "portfolio_pdf_exported", portal: "broker" });
                void trackAction("broker", "pricing_modal_opened", { is_high_intent: true, source: "export_portfolio_pdf_cta", brokerage_name: displayBrokerageName });
                setIsLeadModalOpen(true);
              }}
              className="flex items-center gap-1.5 bg-slate-950 hover:bg-slate-800 border border-cyan-500/50 text-cyan-300 hover:text-cyan-200 px-3 py-1.5 rounded-lg font-semibold transition cursor-pointer whitespace-nowrap"
            >
              <FileText className="w-3.5 h-3.5 text-cyan-400 shrink-0" /> Export Portfolio PDF
            </button>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 font-mono text-[11px]">
          <p className="text-slate-300 text-xs">
            One-click renewal dispatch opens a pre-filled client escalation email with the live `/fleet` closeout link and copies the notice.
          </p>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                setTriageFilter("RENEWAL_30");
                triageSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
              }}
              className="px-3 py-1 rounded-lg bg-red-950/80 hover:bg-red-900/80 text-red-300 border border-red-600/70 font-bold cursor-pointer transition"
            >
              ≤30d Critical ({renewal30Accounts.length})
            </button>
            <span className="px-3 py-1 rounded-lg bg-amber-950/70 text-amber-300 border border-amber-700/60 font-bold">
              31–60d Window ({renewal60Accounts.length})
            </span>
            <span className="px-3 py-1 rounded-lg bg-sky-950/70 text-sky-300 border border-sky-700/60 font-bold">
              61–90d Watch ({renewal90Accounts.length})
            </span>
          </div>
        </div>

        {staleEscalationAccounts.length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 font-mono text-xs">
            {staleEscalationAccounts.slice(0, 3).map((acc) => {
              const urgency = getRenewalUrgencyMeta(acc.renewalDays);
              const isEscalated = Boolean(escalatedAccountIds[acc.id]);
              const isJustCopied = copiedAccountId === acc.id;

              return (
                <div
                  key={acc.id}
                  onClick={() => setInspectedClientId(acc.id)}
                  className={`p-3.5 rounded-xl bg-slate-950/90 border transition flex flex-col justify-between gap-3 cursor-pointer ${
                    acc.id === inspectedAccount?.id
                      ? "border-cyan-400/80"
                      : "border-slate-800 hover:border-amber-500/50"
                  }`}
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${urgency.badgeClass}`}>
                        {urgency.label}
                      </span>
                      <span className="text-[10px] text-rose-400 font-bold flex items-center gap-1">
                        <AlertTriangle className="w-3 h-3" /> {acc.oldestOpenDefectDays ?? 15}d Stale
                      </span>
                    </div>
                    <p className="font-bold text-white text-xs truncate">{acc.name}</p>
                    <p className="text-[11px] text-slate-400 leading-snug">
                      {acc.openRecalls} open recall(s) · {acc.nuclearCampaign || "NHTSA Defect"} · ${(acc.financialExposureUsd || 0).toLocaleString()} est. exposure
                    </p>
                  </div>

                  {/* Single-Step Action Bar: 1-Click Email Dispatch + Instant Copy + Packet */}
                  <div
                    className="flex items-center gap-1.5"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => handleOneClickEscalationDispatch(acc, "email")}
                      className={`flex-1 py-1.5 px-2.5 rounded-lg border font-bold text-[11px] flex items-center justify-center gap-1.5 cursor-pointer transition ${
                        isEscalated
                          ? "bg-emerald-950/80 border-emerald-500/60 text-emerald-300"
                          : "bg-amber-500 hover:bg-amber-400 border-amber-400 text-slate-950"
                      }`}
                      title="Opens pre-filled email draft + copies escalation notice"
                    >
                      {isEscalated ? (
                        <>
                          <Check className="w-3 h-3" /> Escalation Sent ↗
                        </>
                      ) : (
                        <>
                          <Send className="w-3 h-3" /> Send Escalation ↗
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => handleOneClickEscalationDispatch(acc, "copy")}
                      className="p-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 hover:text-white cursor-pointer transition"
                      title="Copy escalation notice + workspace link to clipboard"
                    >
                      {isJustCopied ? (
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="w-3.5 h-3.5 text-cyan-400" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => handleExportUnderwriterPacket(acc, "account_card")}
                      className="p-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-emerald-300 hover:text-emerald-200 cursor-pointer transition"
                      title="Export Underwriter Submission Packet PDF"
                    >
                      <FolderCheck className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* MACRO PORTFOLIO KPI METRICS */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
        <div className="bg-slate-900/95 border border-cyan-500/40 p-5 rounded-xl shadow-lg">
          <span className="text-slate-400 text-xs font-mono uppercase tracking-wider">ACTIVE FLEETS</span>
          <p className="text-3xl font-bold text-white mt-2">{clientAccounts.length}</p>
          <p className="text-[11px] text-slate-400 font-mono mt-1">
            {isSampleDemoBook ? "Sample demo book (5 fleets)" : "Monitored client schedules"}
          </p>
        </div>
        <div className="bg-slate-900/95 border border-cyan-500/40 p-5 rounded-xl shadow-lg">
          <span className="text-slate-400 text-xs font-mono uppercase tracking-wider">MANAGED VINS</span>
          <p className="text-3xl font-bold text-white mt-2">{totalManagedVins}</p>
          <p className="text-[11px] text-slate-400 font-mono mt-1">Continuous NHTSA VIN tracking</p>
        </div>

        {/* BOOK CUSTODY SCORE */}
        <div className="bg-slate-900/95 border border-cyan-500/40 p-5 rounded-xl shadow-lg relative">
          <div className="flex items-center justify-between">
            <span className="text-slate-400 text-xs font-mono uppercase tracking-wider">BOOK CUSTODY SCORE</span>
            <button
              onClick={() => {
                const next = !showScoreTooltip;
                setShowScoreTooltip(next);
                if (next) {
                  trackEvent({ event: "actuarial_score_tooltip_opened", portal: "broker" });
                }
              }}
              className="text-slate-400 hover:text-cyan-400 p-1 transition cursor-pointer"
              title="Click to view custody score breakdown"
            >
              <Info className="w-4 h-4" />
            </button>
          </div>

          <div className="flex items-baseline gap-2 mt-2">
            <p className="text-3xl font-bold text-emerald-400">82</p>
            <span className="text-slate-500 text-sm font-mono">/ 100</span>
          </div>
          <p className="text-[11px] text-slate-400 font-mono mt-1">Notice → closeout readiness</p>

          {showScoreTooltip && (
            <div className="absolute top-16 left-0 right-0 z-50 p-5 bg-slate-900 border border-cyan-500/60 rounded-xl shadow-2xl shadow-cyan-950/80 text-xs w-[320px] md:w-[380px] backdrop-blur-lg">
              <div className="flex justify-between items-center border-b border-slate-800 pb-2 mb-3">
                <span className="font-bold text-cyan-400 flex items-center gap-1.5 text-sm">
                  <Info className="w-4 h-4" /> Custody Score Breakdown
                </span>
                <button onClick={() => setShowScoreTooltip(false)} className="text-slate-400 hover:text-white cursor-pointer">
                  <X className="w-4 h-4" />
                </button>
              </div>

              <p className="text-slate-300 mb-3 leading-relaxed">
                Reflects portfolio recall custody completeness across detection, shop remediation, and verified closeout (<strong>NOT</strong> crash probability).
              </p>

              <div className="space-y-2 font-mono text-[11px] bg-slate-950 p-3 rounded-lg border border-slate-800">
                <div className="flex justify-between text-slate-400 border-b border-slate-800 pb-1">
                  <span>BASELINE CUSTODY SCORE:</span>
                  <span className="text-emerald-400 font-bold">100 PTS</span>
                </div>
                <div className="flex justify-between text-red-400">
                  <span className="flex items-center gap-1"><ShieldAlert className="w-3 h-3" /> Open Recall Exposure (40% Wt):</span>
                  <span>-{avgRecallDeduction} PTS</span>
                </div>
                <div className="flex justify-between text-amber-400">
                  <span className="flex items-center gap-1"><Wrench className="w-3 h-3" /> Pending Shop Closeout (35% Wt):</span>
                  <span>-{avgMaintDeduction} PTS</span>
                </div>
                <div className="flex justify-between text-slate-400">
                  <span className="flex items-center gap-1"><Radio className="w-3 h-3" /> Roster &amp; Audit Alignment (25% Wt):</span>
                  <span>-0 PTS</span>
                </div>
                <div className="flex justify-between text-cyan-300 border-t border-slate-800 pt-1 font-bold">
                  <span>CURRENT POSTURE:</span>
                  <span>STANDARD CUSTODY (82/100)</span>
                </div>
              </div>

              <div className="mt-3 p-2 bg-cyan-950/50 border border-cyan-800/60 rounded text-[11px] text-cyan-200">
                <strong>E&amp;O &amp; Underwriting Note:</strong> Operational documentation index only (not an actuarial rate or guaranteed discount). Verifying closeouts strengthens loss-control files submitted for carrier review.
              </div>
            </div>
          )}
        </div>

        {/* EST. OPEN RECALL EXPOSURE */}
        <div className="bg-slate-900/95 border border-cyan-500/40 p-5 rounded-xl shadow-lg relative">
          <div className="flex items-center justify-between">
            <span className="text-slate-400 text-xs font-mono uppercase tracking-wider">EST. OPEN RECALL EXPOSURE</span>
            <button
              onClick={() => {
                const next = !showLiabilityTooltip;
                setShowLiabilityTooltip(next);
                if (next) {
                  trackEvent({ event: "punitive_liability_tooltip_opened", portal: "broker" });
                }
              }}
              className="text-slate-400 hover:text-red-400 p-1 transition cursor-pointer"
              title="Click to view liability exposure breakdown"
            >
              <Info className="w-4 h-4" />
            </button>
          </div>

          <p className="text-3xl font-bold text-red-400 mt-2">
            ${totalFinancialExposure.toLocaleString()}
          </p>
          <p className="text-[11px] text-slate-400 font-mono mt-1">$250k/open safety unit benchmark</p>

          {showLiabilityTooltip && (
            <div className="absolute top-16 right-0 z-50 p-5 bg-slate-900 border border-red-500/60 rounded-xl shadow-2xl shadow-red-950/90 text-xs w-[320px] md:w-[380px] backdrop-blur-lg">
              <div className="flex justify-between items-center border-b border-slate-800 pb-2 mb-3">
                <span className="font-bold text-red-400 flex items-center gap-1.5 text-sm">
                  <ShieldAlert className="w-4 h-4 text-red-500" /> Unverified Recall Exposure
                </span>
                <button onClick={() => setShowLiabilityTooltip(false)} className="text-slate-400 hover:text-white cursor-pointer">
                  <X className="w-4 h-4" />
                </button>
              </div>

              <p className="text-slate-300 mb-3 leading-relaxed">
                Estimated exposure tied to safety-critical recalls that remain open or lack verified shop closeout in the custody chain.
              </p>

              <div className="space-y-2 font-mono text-[11px] bg-slate-950 p-3 rounded-lg border border-slate-800">
                <div className="flex justify-between text-slate-400 border-b border-slate-800 pb-1">
                  <span>ACCOUNTS WITH OPEN ALERTS:</span>
                  <span className="text-red-400 font-bold">{nuclearAlerts.length} ACTIVE</span>
                </div>
                <div className="flex justify-between text-slate-300">
                  <span>Titan Heavy Hauling (Campaign #23V-838):</span>
                  <span className="text-red-400 font-bold">$500,000</span>
                </div>
                <div className="flex justify-between text-slate-300">
                  <span>Vanguard Freight (Campaign #23V-891):</span>
                  <span className="text-red-400 font-bold">$250,000</span>
                </div>
                <div className="flex justify-between text-slate-300">
                  <span>Apex Logistics (Campaign #23V-891):</span>
                  <span className="text-red-400 font-bold">$250,000</span>
                </div>
                <div className="flex justify-between text-red-400 border-t border-slate-800 pt-1 font-bold">
                  <span>TOTAL OPEN EXPOSURE:</span>
                  <span>${totalFinancialExposure.toLocaleString()} USD</span>
                </div>
              </div>

              <div className="mt-3 p-2 bg-red-950/60 border border-red-800/80 rounded text-[11px] text-red-200">
                <strong>Custody Impact:</strong> Linking recall detection to maintenance work orders and verified completion creates an auditable record of remediation.
              </div>
            </div>
          )}
        </div>
      </div>

      {/* CLIENT ACCOUNTS GRID WITH DAILY TRIAGE & RENEWAL FILTERS */}
      <div ref={triageSectionRef} className="mb-4 scroll-mt-28">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
          <h2 className="text-sm font-mono text-slate-400 uppercase tracking-wider">
            {displayBrokerageName.toUpperCase()} — CLIENT ACCOUNTS &amp; RENEWAL TRIAGE
          </h2>
          <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
            <button
              type="button"
              onClick={() => setTriageFilter("ALL")}
              className={`px-3 py-1.5 rounded-lg border cursor-pointer transition ${
                triageFilter === "ALL"
                  ? "bg-cyan-500 text-slate-950 border-cyan-400 font-bold"
                  : "bg-slate-900 text-slate-300 border-slate-800 hover:border-slate-700"
              }`}
            >
              All Accounts ({clientAccounts.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setTriageFilter("ACTION");
              }}
              className={`px-3 py-1.5 rounded-lg border cursor-pointer transition ${
                triageFilter === "ACTION"
                  ? "bg-amber-400 text-slate-950 border-amber-300 font-bold"
                  : "bg-slate-900 text-amber-300 border-slate-800 hover:border-amber-500/50"
              }`}
            >
              Needs Action Today ({actionNeededCount})
            </button>
            <button
              type="button"
              onClick={() => {
                setTriageFilter("RENEWAL_30");
              }}
              className={`px-3 py-1.5 rounded-lg border cursor-pointer transition ${
                triageFilter === "RENEWAL_30"
                  ? "bg-red-500 text-white border-red-400 font-bold"
                  : "bg-slate-900 text-red-300 border-slate-800 hover:border-red-500/50"
              }`}
            >
              ≤30d Renewal Window ({renewal30Accounts.length})
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {visibleAccounts.map((account) => {
            const tierBadge = getTierBadgeDetails(account.safetyScore, account.hasNuclearRecall);
            const renewalUrgency = getRenewalUrgencyMeta(account.renewalDays);
            const isInspected = account.id === inspectedAccount?.id;
            const isEscalated = Boolean(escalatedAccountIds[account.id]);

            return (
              <div
                key={account.id}
                className={`bg-slate-900/90 border rounded-xl p-6 transition-all ${
                  isInspected
                    ? "border-cyan-400 ring-1 ring-cyan-500/40"
                    : account.hasNuclearRecall
                    ? "border-red-600/70 shadow-lg shadow-red-950/30"
                    : "border-slate-800 hover:border-slate-700"
                }`}
              >
                <div className="flex justify-between items-start mb-2 gap-2">
                  <div>
                    <h3 className="text-lg font-bold text-white">{account.name}</h3>
                    <div className="flex flex-wrap items-center gap-2 mt-1">
                      <span className="text-slate-400 text-xs font-mono uppercase">{account.tier}</span>
                      <span className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded border ${renewalUrgency.badgeClass}`}>
                        {renewalUrgency.label}
                      </span>
                      {(account.oldestOpenDefectDays ?? 0) >= 14 && (
                        <span className="text-[10px] font-mono font-bold text-rose-300 bg-rose-950/80 border border-rose-700/70 px-2 py-0.5 rounded">
                          Stale Defect: {account.oldestOpenDefectDays}d Open
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="text-right shrink-0">
                    <span className={`text-xs font-bold px-3 py-1 rounded-full border whitespace-nowrap ${
                      account.safetyScore >= 85 && !account.hasNuclearRecall
                        ? "bg-emerald-950 text-emerald-400 border-emerald-800"
                        : account.safetyScore >= 70 && !account.hasNuclearRecall
                        ? "bg-amber-950 text-amber-400 border-amber-800"
                        : "bg-red-950 text-red-400 border-red-800"
                    }`}>
                      Custody Score: {account.safetyScore}/100
                    </span>
                  </div>
                </div>

                <div className="mb-4">
                  <span className={`inline-block text-[11px] font-mono font-semibold px-2.5 py-0.5 rounded border ${tierBadge.colorClass}`}>
                    {tierBadge.label}
                  </span>
                </div>

                <div className="my-4 p-3.5 bg-slate-950 rounded-lg border border-slate-800/80 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-400 flex items-center gap-1.5">
                      <DollarSign className="w-4 h-4 text-red-400" /> Est. Open Recall Exposure:
                    </span>
                    <span className={`font-mono font-bold ${
                      (account.financialExposureUsd || 0) > 0 ? "text-red-400" : "text-emerald-400"
                    }`}>
                      ${(account.financialExposureUsd || 0).toLocaleString()} USD
                    </span>
                  </div>

                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-400 flex items-center gap-1.5">
                      <TrendingUp className="w-4 h-4 text-emerald-400" /> Underwriter Custody Status:
                    </span>
                    <span className={`font-mono font-medium ${
                      account.hasNuclearRecall ? "text-amber-400" : "text-emerald-400"
                    }`}>
                      {account.underwriterDiscount}
                    </span>
                  </div>
                </div>

                {account.hasNuclearRecall && (
                  <div className="mb-4 p-3 bg-red-950/40 border border-red-800/50 rounded-lg text-xs">
                    <div className="flex items-start gap-2">
                      <CheckCircle2 className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
                      <div>
                        <span className="font-bold text-cyan-300">Custody &amp; Renewal Action:</span>
                        <p className="text-slate-300 mt-0.5 leading-normal">
                          Completing and verifying <strong className="text-white font-mono">{account.nuclearCampaign || "active recall"}</strong> before the <strong className="text-amber-300">{account.renewalDays ?? 30}-day renewal deadline</strong> closes <strong className="text-red-300">${(account.financialExposureUsd || 0).toLocaleString()}</strong> in open recall exposure.
                        </p>
                      </div>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-3 gap-4 my-4 p-3 bg-slate-950/60 rounded-lg border border-slate-800/50 text-center">
                  <div>
                    <span className="text-slate-500 text-[10px] font-mono uppercase">TOTAL VINS</span>
                    <p className="text-slate-200 font-bold text-sm">{account.totalVins}</p>
                  </div>
                  <div>
                    <span className="text-slate-500 text-[10px] font-mono uppercase">OPEN RECALLS</span>
                    <p className={`font-bold text-sm ${account.openRecalls > 0 ? "text-red-400" : "text-emerald-400"}`}>
                      {account.openRecalls}
                    </p>
                  </div>
                  <div>
                    <span className="text-slate-500 text-[10px] font-mono uppercase">CLEARED</span>
                    <p className="text-emerald-400 font-bold text-sm">{account.clearedRecalls}</p>
                  </div>
                </div>

                <div className="flex flex-wrap justify-between items-center mt-4 pt-3 border-t border-slate-800/60 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setInspectedClientId(account.id);
                      workflowWorkspaceRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
                    }}
                    className="text-xs font-mono font-bold text-slate-300 hover:text-cyan-300 cursor-pointer"
                  >
                    {isInspected ? "• Inspecting Above" : "Inspect VINs"}
                  </button>
                  <div className="flex flex-wrap gap-2">
                    {account.openRecalls > 0 && (
                      <button
                        type="button"
                        onClick={() => handleOneClickEscalationDispatch(account, "email")}
                        className={`text-xs font-mono font-bold px-2.5 py-1 rounded border transition flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                          isEscalated
                            ? "bg-emerald-950/80 border-emerald-500/50 text-emerald-300"
                            : "bg-amber-950/80 hover:bg-amber-900/80 border-amber-500/50 text-amber-200"
                        }`}
                      >
                        {isEscalated ? (
                          <>
                            <Check className="w-3 h-3" /> Escalated
                          </>
                        ) : (
                          <>
                            <Send className="w-3 h-3 text-amber-300" /> 1-Click Escalate ↗
                          </>
                        )}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleExportUnderwriterPacket(account, "account_card")}
                      className="text-xs font-mono font-bold text-emerald-300 hover:text-emerald-200 bg-emerald-950/70 border border-emerald-600/60 px-2.5 py-1 rounded transition flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      title="Generate Underwriter Submission Packet PDF"
                    >
                      <FolderCheck className="w-3 h-3 text-emerald-400" /> Submission Packet
                    </button>
                    <button
                      onClick={() => handleAuditClient(account.name, "account_card")}
                      className="text-xs font-medium text-cyan-400 hover:text-cyan-300 flex items-center gap-1 transition cursor-pointer whitespace-nowrap"
                    >
                      Audit Fleet Custody <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* PROSPECT RISK TEASER (BOR DOOR-OPENER GENERATOR) MODAL */}
      {isTeaserModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4">
          <div className="w-full max-w-2xl rounded-2xl border border-sky-500/50 bg-slate-900 text-slate-100 shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between border-b border-slate-800 px-6 py-4 bg-slate-900/90">
              <div>
                <div className="flex items-center gap-2 text-xs font-mono font-bold uppercase tracking-wider text-sky-400">
                  <Sparkles className="h-3.5 w-3.5" />
                  BOR Door-Opener • Co-Branded for {displayBrokerageName}
                </div>
                <h2 className="text-lg font-bold text-white mt-0.5">
                  Prospect Risk Teaser Generator
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setIsTeaserModalOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white transition cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="p-6 space-y-5 max-h-[82vh] overflow-y-auto">
              <p className="text-sm text-slate-300">
                Generate an instant, co-branded <strong>Pre-Renewal Recall &amp; Exposure Audit</strong> to win new commercial fleet BOR letters—or send the prospect directly into their pre-branded Fleet Custody workspace.
              </p>

              {/* 1-Click Sample Presets */}
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-mono text-slate-400">1-Click Test Prospect:</span>
                {SAMPLE_TEASER_PROSPECTS.map((sample) => (
                  <button
                    key={sample.dot}
                    type="button"
                    onClick={() => handleGenerateTeaser(undefined, sample)}
                    className="rounded-full border border-slate-700 bg-slate-800/80 px-3 py-1 text-xs font-medium text-sky-300 hover:border-sky-500 hover:bg-slate-800 transition cursor-pointer"
                  >
                    {sample.name} (DOT #{sample.dot})
                  </button>
                ))}
              </div>

              {/* Input Form */}
              <form onSubmit={(e) => handleGenerateTeaser(e)} className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                <div className="sm:col-span-6">
                  <label className="block text-xs font-mono uppercase tracking-wider text-slate-400 mb-1">
                    Prospect Fleet Name *
                  </label>
                  <div className="relative">
                    <Building2 className="h-4 w-4 text-slate-500 absolute left-3 top-2.5" />
                    <input
                      type="text"
                      required
                      value={teaserProspectName}
                      onChange={(e) => setTeaserProspectName(e.target.value)}
                      placeholder="e.g., Desert Linehaul Carriers"
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 pl-9 pr-3 py-2 text-sm text-white placeholder-slate-500 focus:border-sky-500 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="sm:col-span-3">
                  <label className="block text-xs font-mono uppercase tracking-wider text-slate-400 mb-1">
                    USDOT #
                  </label>
                  <input
                    type="text"
                    value={teaserDotNumber}
                    onChange={(e) => setTeaserDotNumber(e.target.value)}
                    placeholder="3190448"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-sky-500 focus:outline-none font-mono"
                  />
                </div>

                <div className="sm:col-span-3">
                  <label className="block text-xs font-mono uppercase tracking-wider text-slate-400 mb-1">
                    Power Units
                  </label>
                  <div className="relative">
                    <Truck className="h-4 w-4 text-slate-500 absolute left-3 top-2.5" />
                    <input
                      type="number"
                      min={1}
                      max={5000}
                      value={teaserUnitEstimate}
                      onChange={(e) => setTeaserUnitEstimate(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 pl-9 pr-2 py-2 text-sm text-white focus:border-sky-500 focus:outline-none font-mono"
                    />
                  </div>
                </div>

                <div className="sm:col-span-12">
                  <button
                    type="submit"
                    disabled={isGeneratingTeaser || !teaserProspectName.trim()}
                    className="w-full rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 px-4 py-2.5 text-sm font-bold text-slate-950 transition shadow-lg shadow-sky-500/20 cursor-pointer"
                  >
                    {isGeneratingTeaser
                      ? "Scrubbing Federal NHTSA Campaigns..."
                      : teaserResult
                      ? "Update Co-Branded Prospect Risk Teaser"
                      : "Generate Co-Branded Prospect Risk Teaser"}
                  </button>
                </div>
              </form>

              {/* Generated Audit Preview */}
              {teaserResult && (
                <div className="rounded-xl border border-rose-500/40 bg-slate-950/90 p-5 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-800 pb-3">
                    <div>
                      <span className="inline-flex items-center gap-1.5 rounded bg-rose-500/15 px-2.5 py-0.5 text-xs font-mono font-bold text-rose-400">
                        <ShieldAlert className="h-3.5 w-3.5" />
                        {teaserResult.flaggedUnits} OF {teaserResult.powerUnits} UNITS FLAGGED ({teaserResult.estimatedExposure} EXPOSURE)
                      </span>
                      <h3 className="text-base font-bold text-white mt-1.5">
                        {teaserResult.prospectName}{" "}
                        <span className="text-slate-400 font-mono text-xs font-normal">
                          • DOT #{teaserResult.dotNumber}
                        </span>
                      </h3>
                      <p className="text-xs text-slate-400">
                        Co-branded brief:{" "}
                        <span className="text-sky-300 font-semibold">Prepared by {displayBrokerageName}</span>
                      </p>
                    </div>
                  </div>

                  <div className="space-y-2">
                    {teaserResult.openCampaigns.map((c) => (
                      <div key={c.nhtsaId} className="rounded-lg border border-slate-800 bg-slate-900/70 p-3 text-xs">
                        <div className="flex items-center justify-between font-mono font-bold">
                          <span className="text-amber-300">NHTSA {c.nhtsaId} — {c.component}</span>
                          <span className="text-rose-400">{c.affectedUnits} Units Affected</span>
                        </div>
                        <p className="text-slate-300 mt-1">{c.summary}</p>
                      </div>
                    ))}
                  </div>

                  {/* Broker Conversion Actions */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    <button
                      type="button"
                      onClick={handleDownloadTeaserPdf}
                      className="flex items-center justify-center gap-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 px-4 py-2.5 text-xs font-bold text-slate-950 transition cursor-pointer"
                    >
                      <FileText className="h-4 w-4" />
                      {isPaidActive ? "Export Co-Branded BOR PDF" : "Preview BOR PDF (Watermarked)"}
                    </button>

                    <button
                      type="button"
                      onClick={handleCopyTeaserLink}
                      className="flex items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 px-4 py-2.5 text-xs font-semibold text-white transition cursor-pointer"
                    >
                      {copiedTeaserLink ? (
                        <Check className="h-4 w-4 text-emerald-400" />
                      ) : (
                        <Copy className="h-4 w-4 text-sky-400" />
                      )}
                      {copiedTeaserLink ? "Prospect Workspace Link Copied!" : "Copy Prospect /fleet Link"}
                    </button>
                  </div>

                  <div className="flex items-center justify-between rounded-lg bg-slate-900 px-3 py-2 text-xs text-slate-400 border border-slate-800">
                    <span className="truncate mr-2 font-mono text-[11px] text-sky-300">
                      {teaserResult.shareUrl}
                    </span>
                    <a
                      href={teaserResult.shareUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() =>
                        trackEvent({
                          event: "broker_prospect_teaser_preview_opened",
                          portal: "broker",
                          metadata: {
                            is_high_intent: true,
                            brokerage_name: displayBrokerageName,
                            prospect_company: teaserResult.prospectName,
                          },
                        })
                      }
                      className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300 font-semibold shrink-0"
                    >
                      Preview <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* INSTANT 25-VIN RENEWAL SCRUB & CO-BRANDED PDF MODAL */}
      {isVinScrubModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4">
          <div className="bg-slate-900 border border-emerald-500/50 rounded-xl max-w-lg w-full p-6 shadow-2xl">
            <div className="flex justify-between items-center border-b border-slate-800 pb-3 mb-4 gap-2">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <Search className="w-4 h-4 text-emerald-400" /> Co-Branded VIN Custody Audit
              </h3>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setQuickVinInput(rawVinInput);
                    setIsVinScrubModalOpen(false);
                    setDealDeskSpotlight("ams");
                    workflowWorkspaceRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
                  }}
                  className="text-[11px] font-mono text-cyan-300 hover:text-cyan-200 underline cursor-pointer"
                >
                  Use Inline AMS Builder ↑
                </button>
                <button
                  onClick={() => setIsVinScrubModalOpen(false)}
                  className="text-slate-400 hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <form onSubmit={handleRunInstantVinScrub} className="space-y-4 text-xs">
              <p className="text-slate-300 leading-relaxed">
                {isPaidActive ? (
                  <>
                    Paste up to <strong>25 commercial VINs</strong> (one per line or comma-separated) to check federal NHTSA recall records and generate an unmasked{" "}
                    <strong className="text-emerald-400">{displayBrokerageName}</strong> Custody Certificate PDF.
                  </>
                ) : (
                  <>
                    Free sandbox previews up to <strong>{FREE_SANDBOX_VIN_CAP} VINs</strong> with a sample watermark. Activate your{" "}
                    <strong className="text-emerald-400">Brokerage Practice</strong> to scrub 25+ VINs at once and export unmasked Underwriter PDFs.
                  </>
                )}
              </p>

              <div>
                <label className="block text-slate-400 font-mono uppercase mb-1">
                  Insured / Prospect Account Name (Optional)
                </label>
                <input
                  type="text"
                  value={scrubAccountName}
                  onChange={(e) => setScrubAccountName(e.target.value)}
                  placeholder="e.g., Vanguard Freight Lines (or leave blank)"
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-white focus:border-emerald-400 outline-none"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-950 border border-slate-800 px-3 py-2">
                <span className="text-[11px] font-mono text-slate-300">
                  Skeptical of clean demos? Test raw claim lines, mid-term swaps &amp; duplicates:
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setRawVinInput(MESSY_LOSS_RUN_SAMPLE);
                    if (!scrubAccountName.trim()) {
                      setScrubAccountName("Mid-Term Endorsement & Loss-Run Test");
                    }
                    setMessyTestSummary(
                      "Extracted 3 unique 17-char VINs from noisy loss-run & endorsement text (1 duplicate VIN automatically deduplicated)."
                    );
                  }}
                  className="px-2.5 py-1 rounded bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/40 font-mono text-[11px] font-bold cursor-pointer transition"
                >
                  Load Messy Loss-Run &amp; Swap Sample
                </button>
              </div>

              {messyTestSummary && (
                <div className="rounded-lg bg-emerald-950/35 border border-emerald-500/40 px-3 py-2 text-[11px] font-mono text-emerald-200">
                  ✓ {messyTestSummary}
                </div>
              )}

              <div>
                <div className="flex justify-between items-center mb-1">
                  <label className="text-slate-400 font-mono uppercase">
                    Paste Raw Loss-Run Text, ACORD Rows, or 17-Char VINs *
                  </label>
                  <span className="font-mono text-emerald-400 font-bold">
                    {isPaidActive
                      ? `${parsedVinList.length} / 25 valid VINs detected`
                      : `${Math.min(parsedVinList.length, FREE_SANDBOX_VIN_CAP)} / ${FREE_SANDBOX_VIN_CAP} free preview${
                          parsedVinList.length > FREE_SANDBOX_VIN_CAP
                            ? ` (${parsedVinList.length} detected)`
                            : ""
                        }`}
                  </span>
                </div>
                <textarea
                  rows={5}
                  required
                  value={rawVinInput}
                  onChange={(e) => setRawVinInput(e.target.value)}
                  placeholder="Paste 17-character VINs here..."
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-white font-mono text-xs focus:border-emerald-400 outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={isScrubbingVins || parsedVinList.length === 0}
                className="w-full bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-bold py-2.5 rounded-lg transition cursor-pointer flex items-center justify-center gap-2"
              >
                {isScrubbingVins ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Scanning NHTSA Database &amp; Building PDF...
                  </>
                ) : (
                  <>
                    <FileText className="w-4 h-4" />
                    {isPaidActive
                      ? `Run Live NHTSA Scrub & Export Certificate PDF (${parsedVinList.length} VINs)`
                      : `Run Free Preview Scrub (${Math.min(
                          parsedVinList.length,
                          FREE_SANDBOX_VIN_CAP
                        )} VINs)`}
                  </>
                )}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* BROKER LEAD CAPTURE & PARTNER ACTIVATION MODAL */}
      {isLeadModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4">
          <div className="bg-slate-900 border border-cyan-500/50 rounded-xl max-w-md w-full p-6 shadow-2xl">
            <div className="flex justify-between items-center border-b border-slate-800 pb-3 mb-4">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <FileText className="w-4 h-4 text-cyan-400" /> Activate Brokerage Practice &amp; Custody PDF
              </h3>
              <button
                onClick={() => setIsLeadModalOpen(false)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {leadSubmitted ? (
              <div className="py-6 text-center text-emerald-400 font-semibold text-sm">
                Sample Custody PDF exported — opening Brokerage Practice activation...
              </div>
            ) : (
              <form onSubmit={handleSubmitBrokerLead} className="space-y-4 text-xs">
                <p className="text-slate-300 leading-relaxed">
                  Pick your defensibility tier—enter your brokerage details to preview a co-branded Custody PDF and unlock your{" "}
                  <strong className="text-emerald-400">
                    Brokerage Practice ($995/mo — capped pilot/fleet credits · 10+ active fleets graduate to Custom Brokerage)
                  </strong>{" "}
                  workspace.
                </p>
                <div>
                  <label className="block text-slate-400 font-mono uppercase mb-1">Work Email *</label>
                  <input
                    type="email"
                    required
                    value={leadEmail}
                    onChange={(e) => setLeadEmail(e.target.value)}
                    placeholder="you@brokerage.com"
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-white focus:border-cyan-400 outline-none"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 font-mono uppercase mb-1">Brokerage / Agency Name *</label>
                  <input
                    type="text"
                    required
                    value={leadBrokerage}
                    onChange={(e) => setLeadBrokerage(e.target.value)}
                    placeholder="Apex Risk Partners"
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-white focus:border-cyan-400 outline-none"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 font-mono uppercase mb-1">Commercial Auto Fleet Book Size</label>
                  <select
                    value={leadPortfolioSize}
                    onChange={(e) => setLeadPortfolioSize(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-white focus:border-cyan-400 outline-none"
                  >
                    <option value="1-50">1 – 50 Commercial Fleets</option>
                    <option value="50-250">50 – 250 Commercial Fleets</option>
                    <option value="250+">250+ Commercial Fleets</option>
                  </select>
                </div>
                <button
                  type="submit"
                  disabled={isSubmittingLead}
                  className="w-full bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white font-bold py-2.5 rounded-lg transition cursor-pointer"
                >
                  {isSubmittingLead ? "Generating Preview..." : "Preview Sample PDF & Continue to Activation →"}
                </button>
              </form>
            )}
          </div>
        </div>
      )}

      {/* UNIVERSAL ACORD 127 / VEHICLE SCHEDULE IMPORTER & MID-TERM DIFF MODAL */}
      <BrokerScheduleImportModal
        isOpen={isScheduleImportOpen}
        onClose={() => setIsScheduleImportOpen(false)}
        masterProfileId={activeMasterProfileId}
        underwriterRep={userProfile?.email || user?.email || undefined}
        apiBaseUrl={API_BASE_URL}
        existingFleets={clientAccounts.map((acc) => ({
          id: acc.id,
          name: acc.name,
        }))}
        onImportSuccess={handleScheduleImportSuccess}
      />

      <FleetioIntegrationModal
        isOpen={isFleetioModalOpen}
        onClose={() => setIsFleetioModalOpen(false)}
        organizationId={activeSelectedClient.id}
        clientName={activeSelectedClient.name}
      />

      {isPilotModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4 font-mono">
          <div className="bg-slate-900 border border-amber-500/50 rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <span className="text-[10px] font-bold uppercase text-amber-300">
                  Low-Friction Entry Point
                </span>
                <h3 className="text-base font-extrabold text-white mt-0.5">
                  30-Day Credit-Applied Pilot ($495)
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsPilotModalOpen(false)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <ul className="space-y-2 text-xs text-slate-300">
              <li>✓ 1 ACORD 127 schedule scrub + 1 co-branded BOR teaser</li>
              <li>✓ 1 unwatermarked underwriter submission packet</li>
              <li>✓ <strong>100% credited</strong> toward Month 1 of Brokerage Practice ($995/mo)</li>
              <li>✓ 10+ active fleets graduate to Custom Brokerage terms</li>
            </ul>
            <div className="flex flex-col gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setIsPilotModalOpen(false);
                  setIsLeadModalOpen(true);
                }}
                className="w-full py-2.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs cursor-pointer"
              >
                Request $495 Pilot Invoice &amp; Sample PDF →
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsPilotModalOpen(false);
                  openPricingWithTelemetry("broker_30d_credit_pilot_modal_anchor", {
                    planId: "broker",
                    planName: "Brokerage Practice ($995/mo)",
                    price: "$995",
                    startCheckoutSession: false,
                  });
                }}
                className="w-full py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 text-xs font-bold cursor-pointer"
              >
                Compare Full Plans ($995/mo Brokerage Practice)
              </button>
            </div>
          </div>
        </div>
      )}

      <PricingUpgradeModal
        isOpen={isPricingOpen}
        onClose={() => setIsPricingOpen(false)}
        portal="broker"
      />

    </div>
  );
};

export default BrokerPortal;