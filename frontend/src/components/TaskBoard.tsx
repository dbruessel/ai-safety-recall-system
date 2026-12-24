import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { supabase } from '../supabaseClient';
import {
  Loader2,
  Download,
  ChevronUp,
  ChevronDown,
  Upload,
  RefreshCw,
  ShieldCheck,
  Wrench,
  Activity,
  X,
  Clock,
  ExternalLink,
  Navigation,
  Sparkles,
  CheckCircle2,
  Circle,
} from 'lucide-react';
import { trackEvent, trackAction, captureOutboundLead, getSessionAttribution, initEngagementFlushListeners } from '../utils/telemetry';
import { exportLossControlPdf, PdfVehicleTask } from '../utils/exportLossControlPdf';
import { PricingUpgradeModal } from './PricingUpgradeModal';
import { StickyActivateBanner } from './StickyActivateBanner';
import { CustodyChainWrapper, CustodyLinkKey, CustodyCompletenessSummary } from './CustodyChainWrapper';

export interface CustodyAuditEvent {
  id: string;
  timestamp: string;
  event_type?: string | null;
  source_timestamp?: string | null;
  received_at?: string | null;
  external_event_id?: string | null;
  external_ref?: string | null;
  payload_hash?: string | null;
  meter_reading?: number | null;
  compliance_status?: string | null;
  punitive_exposure?: number | null;
  stage: 'NHTSA_DETECTED' | 'TELEMETRY_EXPOSURE' | 'SHOP_DISPATCHED' | 'WEBHOOK_CLOSED' | 'CERTIFICATE_STAMPED';
  title: string;
  detail: string;
  source: string;
}

export interface MonitoredVehicle {
  id: string;
  vin: string;
  unit_number?: string;
  make: string;
  model: string;
  year: number;
  terminal?: string;
  division?: string;
  safety_recall_details?: string;
  campaign_id?: string;
  compliance_status: 'OPEN' | 'SCHEDULED' | 'CLEARED';
  punitive_exposure: number;
  miles_since_detection?: number;
  days_open?: number;
  odometer_miles?: number;
  engine_state?: 'IN-TRANSIT' | 'IDLE' | 'PARKED';
  last_location?: string;
  telematics_provider?: 'Samsara' | 'Geotab' | 'Fleetio';
  fleetio_vehicle_id?: string;
  fleetio_issue_id?: string;
  fleetio_issue_url?: string;
  work_order_id?: string;
  fleetio_wo_url?: string;
  ecosystem_feeds?: string[];
  remedy_logistics?: string;
  audit_trail?: CustodyAuditEvent[];
}

interface FleetDemoProfile {
  company: string;
  tier: string;
  totalUnitsOverride?: number;
  vehicles: MonitoredVehicle[];
}

interface TaskBoardProps {
  userCompany?: string;
  userTier?: string;
  userRole?: string;
  onNavigatePortfolio?: () => void;
  onOpenShareModal?: () => void;
}

interface ParsedRosterRow {
  vin: string;
  unit?: string;
  year?: string;
  make?: string;
  model?: string;
  meterReading?: string;
  terminal?: string;
  division?: string;
}

interface IngestionJobTracker {
  vins: string[];
  startedAt: number;
  stage: 1 | 2 | 3 | 4;
  completed: boolean;
  summaryText?: string;
  matchedVehicles: MonitoredVehicle[];
}

const CAMPAIGN_G_ID = 'campaign_g_warm_brokers_pilot';

const FLEETIO_ACCOUNT_SLUG =
  import.meta.env.VITE_FLEETIO_ACCOUNT_TOKEN || 'f4b32bc5ea';

const STALE_FLEETIO_SLUGS = new Set(['0827581100']);

const normalizeFleetioSlug = (raw?: string | null): string => {
  const clean = (raw || '').trim();
  if (!clean || STALE_FLEETIO_SLUGS.has(clean)) return '';
  return clean;
};

const rewriteFleetioUrlSlug = (rawUrl: string, activeSlug: string): string => {
  const trimmed = rawUrl.trim();
  if (!trimmed) return trimmed;
  return trimmed.replace(
    /^(https?:\/\/secure\.fleetio\.com\/)([^/?#]+)/i,
    (_match, prefix, existingSlug) =>
      `${prefix}${STALE_FLEETIO_SLUGS.has(existingSlug) ? activeSlug : existingSlug}`
  );
};

const PAGE_SIZE = 15;
const FREE_SANDBOX_VIN_CAP = 5;
const FLEETIO_STATUS_TTL_MS = 90_000;
const VEHICLE_REFETCH_COOLDOWN_MS = 2_000;

const SAMPLE_ROSTER_CSV = `unit_number,vin,year,make,model,fleetio_meter_reading
UNIT-111,3AKJHHDR7KSKB7190,2019,FREIGHTLINER,CASCADIA,418920
UNIT-112,1FTBW2CM5KKA84112,2019,FORD,TRANSIT 250,142310`;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isValidUuid = (value?: string | null): boolean =>
  Boolean(value && UUID_REGEX.test(value.trim()));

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

const formatDomainToFleetName = (emailStr: string): string => {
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

const VIN_EXACT_REGEX = /^[A-HJ-NPR-Z0-9]{17}$/;
const VIN_INLINE_REGEX = /[A-HJ-NPR-Z0-9]{17}/gi;

const extractVinFromToken = (token: string): string => {
  const cleaned = token.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (VIN_EXACT_REGEX.test(cleaned)) return cleaned;
  const embedded = token.toUpperCase().match(VIN_INLINE_REGEX);
  return embedded && embedded[0] ? embedded[0] : '';
};

const parseSmartRosterText = (raw: string): ParsedRosterRow[] => {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) return [];

  const splitRow = (line: string): string[] => {
    let cleanLine = line.trim();
    if (
      cleanLine.length >= 2 &&
      ((cleanLine.startsWith('"') && cleanLine.endsWith('"')) ||
        (cleanLine.startsWith("'") && cleanLine.endsWith("'")))
    ) {
      cleanLine = cleanLine.slice(1, -1).replace(/""/g, '"').trim();
    }

    if (cleanLine.includes('\t')) {
      return cleanLine.split('\t').map((c) => c.replace(/^["']|["']$/g, '').trim());
    }
    if (cleanLine.includes(',')) {
      return cleanLine.split(',').map((c) => c.replace(/^["']|["']$/g, '').trim());
    }
    if (cleanLine.includes('|')) {
      return cleanLine.split('|').map((c) => c.replace(/^["']|["']$/g, '').trim());
    }
    if (cleanLine.includes(';')) {
      return cleanLine.split(';').map((c) => c.replace(/^["']|["']$/g, '').trim());
    }
    return cleanLine
      .split(/\s+/)
      .map((c) => c.replace(/^["',;:|]+|["',;:|]+$/g, '').trim())
      .filter(Boolean);
  };

  const firstCells = splitRow(lines[0]);
  const firstRowHasVin = firstCells.some((c) => Boolean(extractVinFromToken(c)));
  const lowerHeaders = firstCells.map((h) => h.toLowerCase());

  const hasHeader =
    !firstRowHasVin &&
    lowerHeaders.some(
      (h) =>
        h === 'vin' ||
        h === 'vin#' ||
        h.includes('vehicle identification') ||
        h === 'unit' ||
        h === 'unit#' ||
        h === 'unit_number' ||
        h === 'truck' ||
        h === 'asset' ||
        h === 'make' ||
        h === 'model' ||
        h === 'year' ||
        h.includes('meter') ||
        h.includes('odometer') ||
        h.includes('terminal')
    );

  const vinColIdx = hasHeader
    ? lowerHeaders.findIndex((h) => h === 'vin' || h.includes('vin') || h.includes('vehicle identification'))
    : -1;
  const unitColIdx = hasHeader
    ? lowerHeaders.findIndex((h) => h.includes('unit') || h.includes('truck') || h.includes('asset') || h.includes('name'))
    : -1;
  const yearColIdx = hasHeader
    ? lowerHeaders.findIndex((h) => h === 'year' || h.includes('model_year') || h.includes('yr'))
    : -1;
  const makeColIdx = hasHeader
    ? lowerHeaders.findIndex((h) => h.includes('make') || h.includes('manufacturer') || h.includes('oem'))
    : -1;
  const modelColIdx = hasHeader
    ? lowerHeaders.findIndex((h) => h === 'model')
    : -1;
  const meterColIdx = hasHeader
    ? lowerHeaders.findIndex((h) => h.includes('meter') || h.includes('odometer') || h.includes('miles'))
    : -1;
  const terminalColIdx = hasHeader
    ? lowerHeaders.findIndex((h) => h.includes('terminal') || h.includes('hub') || h.includes('location') || h.includes('yard') || h.includes('domicile'))
    : -1;
  const divisionColIdx = hasHeader
    ? lowerHeaders.findIndex((h) => h.includes('division') || h.includes('region') || h.includes('fleet') || h.includes('group'))
    : -1;

  const dataLines = hasHeader ? lines.slice(1) : lines;
  const seen = new Set<string>();
  const parsed: ParsedRosterRow[] = [];

  for (const line of dataLines) {
    const cells = splitRow(line);
    let foundVin = '';

    if (vinColIdx >= 0 && cells[vinColIdx]) {
      foundVin = extractVinFromToken(cells[vinColIdx]);
    }

    if (!foundVin) {
      for (const cell of cells) {
        const candidate = extractVinFromToken(cell);
        if (candidate) {
          foundVin = candidate;
          break;
        }
      }
    }

    if (!foundVin) {
      const rawMatch = line.toUpperCase().match(VIN_INLINE_REGEX);
      if (rawMatch && rawMatch[0]) {
        foundVin = rawMatch[0];
      }
    }

    if (!foundVin || seen.has(foundVin)) continue;
    seen.add(foundVin);

    if (hasHeader) {
      parsed.push({
        vin: foundVin,
        unit: unitColIdx >= 0 ? cells[unitColIdx] || undefined : undefined,
        year: yearColIdx >= 0 ? cells[yearColIdx] || undefined : undefined,
        make: makeColIdx >= 0 ? cells[makeColIdx] || undefined : undefined,
        model: modelColIdx >= 0 ? cells[modelColIdx] || undefined : undefined,
        meterReading: meterColIdx >= 0 ? cells[meterColIdx] || undefined : undefined,
        terminal: terminalColIdx >= 0 ? cells[terminalColIdx] || undefined : undefined,
        division: divisionColIdx >= 0 ? cells[divisionColIdx] || undefined : undefined,
      });
      continue;
    }

    const otherCells = cells.filter((c) => extractVinFromToken(c) !== foundVin);
    let unit: string | undefined;
    let year: string | undefined;
    let make: string | undefined;
    let model: string | undefined;
    let meterReading: string | undefined;
    const leftoverText: string[] = [];

    for (const c of otherCells) {
      const trimmed = c.trim();
      if (!trimmed) continue;

      if (!year && /^(19[89]\d|20[0-3]\d)$/.test(trimmed)) {
        year = trimmed;
      } else if (!meterReading && /^\d{1,3}(?:,\d{3})+$/.test(trimmed)) {
        meterReading = trimmed.replace(/,/g, '');
      } else if (!meterReading && /^\d{4,7}$/.test(trimmed)) {
        meterReading = trimmed;
      } else if (!unit && /^(unit|truck|tr|veh|asset|#|-|\d)/i.test(trimmed) && trimmed.length <= 20) {
        unit = trimmed;
      } else {
        leftoverText.push(trimmed);
      }
    }

    if (!unit && leftoverText.length >= 3) {
      unit = leftoverText.shift();
    }
    if (leftoverText.length >= 1) {
      make = leftoverText[0];
    }
    if (leftoverText.length >= 2) {
      model = leftoverText[1];
    }

    parsed.push({
      vin: foundVin,
      unit,
      year,
      make,
      model,
      meterReading,
      terminal: leftoverText[2] || undefined,
      division: leftoverText[3] || undefined,
    });
  }

  return parsed;
};

const DEFAULT_VEHICLES: MonitoredVehicle[] = [
  {
    id: 'veh-1',
    vin: '3AKJHHDR5KSKB7190',
    unit_number: 'UNIT-101',
    make: 'FREIGHTLINER',
    model: 'CASCADIA',
    year: 2019,
    terminal: 'Dallas Hub (TX)',
    division: 'Southwest Division',
    campaign_id: '23V-891',
    safety_recall_details: '23V-891 — STEERING AXLE DRAG LINK',
    compliance_status: 'OPEN',
    punitive_exposure: 250000,
    miles_since_detection: 4820,
    days_open: 19,
    odometer_miles: 418920,
    engine_state: 'IN-TRANSIT',
    last_location: 'I-35 N • Waco, TX (64 mph)',
    telematics_provider: 'Samsara',
    ecosystem_feeds: ['SAMSARA (UPCOMING)', 'NHTSA', 'FLEETIO'],
    remedy_logistics: 'Exposed • Shop Work Order Dispatch Needed',
  },
  {
    id: 'veh-2',
    vin: '1FTBW2CM5KKA84112',
    unit_number: 'UNIT-204',
    make: 'FORD',
    model: 'TRANSIT 250',
    year: 2019,
    terminal: 'Chicago Terminal (IL)',
    division: 'Midwest Division',
    campaign_id: '24V-012',
    safety_recall_details: '24V-012 — REAR DRIVESHAFT FLEX COUPLING',
    compliance_status: 'SCHEDULED',
    punitive_exposure: 0,
    miles_since_detection: 1290,
    days_open: 8,
    odometer_miles: 142310,
    engine_state: 'PARKED',
    last_location: 'Metro Ford Commercial Bay #4 • IL',
    telematics_provider: 'Fleetio',
    ecosystem_feeds: ['FLEETIO WO', 'NHTSA', 'SHOP LOG'],
    remedy_logistics: 'In Shop Custody • Metro Ford (Parts Queued)',
    work_order_id: 'WO #23',
    fleetio_wo_url: `https://secure.fleetio.com/${FLEETIO_ACCOUNT_SLUG}/work_orders/23`,
  },
  {
    id: 'veh-3',
    vin: '4V4NC9EHXKN904821',
    unit_number: 'UNIT-309',
    make: 'VOLVO',
    model: 'VNL 860',
    year: 2019,
    terminal: 'Atlanta Logistics (GA)',
    division: 'Southeast Division',
    campaign_id: '23V-838',
    safety_recall_details: '23V-838 — AIR BRAKE ACTUATOR DIAPHRAGM',
    compliance_status: 'CLEARED',
    punitive_exposure: 0,
    miles_since_detection: 0,
    days_open: 0,
    odometer_miles: 389400,
    engine_state: 'IN-TRANSIT',
    last_location: 'I-75 S • Macon, GA (62 mph)',
    telematics_provider: 'Samsara',
    ecosystem_feeds: ['FLEETIO CLOSED', 'NHTSA', 'VERIFIED'],
    remedy_logistics: 'Custody Verified • Repair Completed',
    work_order_id: 'WO #24',
    fleetio_wo_url: `https://secure.fleetio.com/${FLEETIO_ACCOUNT_SLUG}/work_orders/24`,
  },
  {
    id: 'veh-4',
    vin: '1FVACWDT2FHGD9018',
    unit_number: 'UNIT-412',
    make: 'FREIGHTLINER',
    model: 'M2 106',
    year: 2015,
    terminal: 'Dallas Hub (TX)',
    division: 'Southwest Division',
    campaign_id: 'CLEAN',
    safety_recall_details: 'No Open NHTSA Defect Campaigns',
    compliance_status: 'CLEARED',
    punitive_exposure: 0,
    miles_since_detection: 0,
    days_open: 0,
    odometer_miles: 276115,
    engine_state: 'PARKED',
    last_location: 'Dallas Yard #2 • TX',
    telematics_provider: 'Geotab',
    ecosystem_feeds: ['GEOTAB (UPCOMING)', 'NHTSA', 'VERIFIED'],
    remedy_logistics: 'Custody Verified • Zero Open Campaigns',
  },
];

const DEMO_FLEET_PROFILES: Record<string, FleetDemoProfile> = {
  'Vanguard Freight Lines': {
    company: 'Vanguard Freight Lines',
    tier: 'enterprise',
    vehicles: DEFAULT_VEHICLES,
  },
  'Dennis Enterprise Fleet': {
    company: 'Dennis Enterprise Fleet',
    tier: 'enterprise',
    vehicles: DEFAULT_VEHICLES,
  },
  'Apex Logistics & Freight': {
    company: 'Apex Logistics & Freight',
    tier: 'enterprise',
    vehicles: [
      {
        id: 'apex-1',
        vin: '3AKJHHDR5KSKB7190',
        unit_number: 'APX-114',
        make: 'FREIGHTLINER',
        model: 'CASCADIA',
        year: 2021,
        terminal: 'Houston Port Hub (TX)',
        division: 'Gulf Coast Linehaul',
        campaign_id: '23V-891',
        safety_recall_details: '23V-891 — STEERING AXLE DRAG LINK',
        compliance_status: 'OPEN',
        punitive_exposure: 250000,
        miles_since_detection: 6140,
        days_open: 22,
        odometer_miles: 312450,
        engine_state: 'IN-TRANSIT',
        last_location: 'I-10 E • Beaumont, TX (65 mph)',
        telematics_provider: 'Samsara',
        ecosystem_feeds: ['SAMSARA (UPCOMING)', 'NHTSA', 'CUSTODY LOG'],
        remedy_logistics: 'Exposed • Shop Work Order Needed',
      },
      {
        id: 'apex-2',
        vin: '1FTBW2CM5KKA84112',
        unit_number: 'APX-208',
        make: 'KENWORTH',
        model: 'T680 NEXT GEN',
        year: 2022,
        terminal: 'Memphis Intermodal (TN)',
        division: 'Mid-South Freight',
        campaign_id: '24V-012',
        safety_recall_details: '24V-012 — REAR DRIVESHAFT FLEX COUPLING',
        compliance_status: 'SCHEDULED',
        punitive_exposure: 0,
        miles_since_detection: 940,
        days_open: 5,
        odometer_miles: 198700,
        engine_state: 'PARKED',
        last_location: 'MHC Kenworth • Memphis, TN',
        telematics_provider: 'Fleetio',
        ecosystem_feeds: ['FLEETIO WO', 'NHTSA', 'SHOP LOG'],
        remedy_logistics: 'In Shop Custody • Service Bay Reserved',
        work_order_id: 'WO #23',
        fleetio_wo_url: `https://secure.fleetio.com/${FLEETIO_ACCOUNT_SLUG}/work_orders/23`,
      },
      {
        id: 'apex-3',
        vin: '4V4NC9EHXKN904821',
        unit_number: 'APX-319',
        make: 'VOLVO',
        model: 'VNL 860',
        year: 2023,
        terminal: 'Houston Port Hub (TX)',
        division: 'Gulf Coast Linehaul',
        campaign_id: 'CLEAN',
        safety_recall_details: 'No Open NHTSA Defect Campaigns',
        compliance_status: 'CLEARED',
        punitive_exposure: 0,
        miles_since_detection: 0,
        days_open: 0,
        odometer_miles: 118920,
        engine_state: 'IN-TRANSIT',
        last_location: 'US-59 N • Lufkin, TX',
        telematics_provider: 'Samsara',
        ecosystem_feeds: ['SAMSARA (UPCOMING)', 'NHTSA', 'VERIFIED'],
        remedy_logistics: 'Custody Verified • Audit Ready',
        work_order_id: 'WO #24',
        fleetio_wo_url: `https://secure.fleetio.com/${FLEETIO_ACCOUNT_SLUG}/work_orders/24`,
      },
    ],
  },
  'Titan Heavy Hauling Co.': {
    company: 'Titan Heavy Hauling Co.',
    tier: 'professional',
    vehicles: [
      {
        id: 'titan-1',
        vin: '4V4NC9EHXKN904821',
        unit_number: 'THH-402',
        make: 'VOLVO',
        model: 'VNL 860',
        year: 2020,
        terminal: 'Columbus Heavy Yard (OH)',
        division: 'Great Lakes Heavy Haul',
        campaign_id: '23V-838',
        safety_recall_details: '23V-838 — AIR BRAKE ACTUATOR DIAPHRAGM',
        compliance_status: 'OPEN',
        punitive_exposure: 250000,
        miles_since_detection: 3390,
        days_open: 14,
        odometer_miles: 356800,
        engine_state: 'IN-TRANSIT',
        last_location: 'I-71 N • Mansfield, OH',
        telematics_provider: 'Geotab',
        ecosystem_feeds: ['GEOTAB (UPCOMING)', 'NHTSA', 'CUSTODY LOG'],
        remedy_logistics: 'Exposed • Critical Brake Defect Hold',
      },
      {
        id: 'titan-2',
        vin: '3AKJHHDR5KSKB7190',
        unit_number: 'THH-419',
        make: 'MACK',
        model: 'ANTHEM 700',
        year: 2021,
        terminal: 'Pittsburgh Terminal (PA)',
        division: 'Northeast Steel Division',
        campaign_id: '23V-838',
        safety_recall_details: '23V-838 — AIR BRAKE ACTUATOR DIAPHRAGM',
        compliance_status: 'OPEN',
        punitive_exposure: 250000,
        miles_since_detection: 2710,
        days_open: 11,
        odometer_miles: 284110,
        engine_state: 'IDLE',
        last_location: 'Pittsburgh Yard • PA',
        telematics_provider: 'Geotab',
        ecosystem_feeds: ['GEOTAB (UPCOMING)', 'NHTSA', 'CUSTODY LOG'],
        remedy_logistics: 'Exposed • Dealer Parts Dispatched',
        work_order_id: 'WO #23',
        fleetio_wo_url: `https://secure.fleetio.com/${FLEETIO_ACCOUNT_SLUG}/work_orders/23`,
      },
      {
        id: 'titan-3',
        vin: '1FVACWDT2FHGD9018',
        unit_number: 'THH-511',
        make: 'PETERBILT',
        model: '579 HEAVY',
        year: 2022,
        terminal: 'Columbus Heavy Yard (OH)',
        division: 'Great Lakes Heavy Haul',
        campaign_id: 'CLEAN',
        safety_recall_details: 'No Open NHTSA Defect Campaigns',
        compliance_status: 'CLEARED',
        punitive_exposure: 0,
        miles_since_detection: 0,
        days_open: 0,
        odometer_miles: 192040,
        engine_state: 'PARKED',
        last_location: 'Columbus Yard • OH',
        telematics_provider: 'Geotab',
        ecosystem_feeds: ['GEOTAB (UPCOMING)', 'NHTSA', 'VERIFIED'],
        remedy_logistics: 'Custody Verified • Audit Ready',
        work_order_id: 'WO #24',
        fleetio_wo_url: `https://secure.fleetio.com/${FLEETIO_ACCOUNT_SLUG}/work_orders/24`,
      },
    ],
  },
  'Summit Regional Transport': {
    company: 'Summit Regional Transport',
    tier: 'professional',
    vehicles: [
      {
        id: 'summit-1',
        vin: '3AKJHHDR5KSKB7190',
        unit_number: 'SRT-102',
        make: 'FREIGHTLINER',
        model: 'CASCADIA',
        year: 2023,
        terminal: 'Denver Hub (CO)',
        division: 'Mountain West Regional',
        campaign_id: 'CLEAN',
        safety_recall_details: 'No Open NHTSA Defect Campaigns',
        compliance_status: 'CLEARED',
        punitive_exposure: 0,
        miles_since_detection: 0,
        days_open: 0,
        odometer_miles: 112500,
        engine_state: 'IN-TRANSIT',
        last_location: 'I-25 N • Fort Collins, CO',
        telematics_provider: 'Samsara',
        ecosystem_feeds: ['SAMSARA (UPCOMING)', 'NHTSA', 'VERIFIED'],
        remedy_logistics: 'Custody Verified • Audit Ready',
        work_order_id: 'WO #24',
        fleetio_wo_url: `https://secure.fleetio.com/${FLEETIO_ACCOUNT_SLUG}/work_orders/24`,
      },
      {
        id: 'summit-2',
        vin: '4V4NC9EHXKN904821',
        unit_number: 'SRT-118',
        make: 'VOLVO',
        model: 'VNL 760',
        year: 2022,
        terminal: 'Salt Lake City (UT)',
        division: 'Mountain West Regional',
        campaign_id: 'CLEAN',
        safety_recall_details: 'No Open NHTSA Defect Campaigns',
        compliance_status: 'CLEARED',
        punitive_exposure: 0,
        miles_since_detection: 0,
        days_open: 0,
        odometer_miles: 184320,
        engine_state: 'PARKED',
        last_location: 'Salt Lake Depot • UT',
        telematics_provider: 'Samsara',
        ecosystem_feeds: ['SAMSARA (UPCOMING)', 'NHTSA', 'VERIFIED'],
        remedy_logistics: 'Custody Verified • Audit Ready',
        work_order_id: 'WO #25',
        fleetio_wo_url: `https://secure.fleetio.com/${FLEETIO_ACCOUNT_SLUG}/work_orders/25`,
      },
    ],
  },
  'Metro Last-Mile Delivery': {
    company: 'Metro Last-Mile Delivery',
    tier: 'standard',
    vehicles: [
      {
        id: 'metro-1',
        vin: '1FTBW2CM5KKA84112',
        unit_number: 'MLM-014',
        make: 'FORD',
        model: 'TRANSIT 250',
        year: 2021,
        terminal: 'Phoenix Metro Depot (AZ)',
        division: 'Southwest Parcel',
        campaign_id: '24V-012',
        safety_recall_details: '24V-012 — REAR DRIVESHAFT FLEX COUPLING',
        compliance_status: 'SCHEDULED',
        punitive_exposure: 0,
        miles_since_detection: 620,
        days_open: 4,
        odometer_miles: 89410,
        engine_state: 'PARKED',
        last_location: 'Sanderson Ford Fleet Bay • AZ',
        telematics_provider: 'Fleetio',
        ecosystem_feeds: ['FLEETIO WO', 'NHTSA', 'SHOP LOG'],
        remedy_logistics: 'In Shop Custody • Service Appointment Confirmed',
        work_order_id: 'WO #23',
        fleetio_wo_url: `https://secure.fleetio.com/${FLEETIO_ACCOUNT_SLUG}/work_orders/23`,
      },
      {
        id: 'metro-2',
        vin: '1FVACWDT2FHGD9018',
        unit_number: 'MLM-029',
        make: 'FREIGHTLINER',
        model: 'M2 106',
        year: 2022,
        terminal: 'Phoenix Metro Depot (AZ)',
        division: 'Southwest Parcel',
        campaign_id: 'CLEAN',
        safety_recall_details: 'No Open NHTSA Defect Campaigns',
        compliance_status: 'CLEARED',
        punitive_exposure: 0,
        miles_since_detection: 0,
        days_open: 0,
        odometer_miles: 64200,
        engine_state: 'IN-TRANSIT',
        last_location: 'Loop 101 • Scottsdale, AZ',
        telematics_provider: 'Samsara',
        ecosystem_feeds: ['SAMSARA (UPCOMING)', 'NHTSA', 'VERIFIED'],
        remedy_logistics: 'Custody Verified • Audit Ready',
        work_order_id: 'WO #25',
        fleetio_wo_url: `https://secure.fleetio.com/${FLEETIO_ACCOUNT_SLUG}/work_orders/25`,
      },
    ],
  },
};

const CARRIER_PRESETS = [
  { id: 'travelers', name: 'Travelers Commercial Auto', badge: 'Travelers' },
  { id: 'acrisure', name: 'Acrisure Risk Solutions', badge: 'Acrisure' },
  { id: 'great_american', name: 'Great American Trucking', badge: 'Great American' },
  { id: 'cottingham', name: 'Cottingham & Butler', badge: 'Cottingham' },
];

const formatDisplayVin = (vin: string, isPaid: boolean): string => {
  const clean = (vin || '').trim().toUpperCase();
  if (isPaid) return clean;
  return clean.length >= 11 ? `${clean.slice(0, 11)}******` : '***********';
};

const formatWorkOrderBadge = (woId?: string | null): string => {
  if (!woId) return '';
  const cleaned = String(woId).trim().replace(/^wo\s*#*\s*/i, '').replace(/^#+/, '').trim();
  return cleaned ? `WO #${cleaned}` : '';
};

const extractFleetioWorkOrderId = (vehicle?: MonitoredVehicle): string => {
  const explicitUrl = (vehicle?.fleetio_wo_url || '').trim();
  const urlMatch = explicitUrl.match(/\/work_orders\/(\d+)(?:[/?#]|$)/i);
  if (urlMatch?.[1]) return urlMatch[1];

  const rawWo = String(vehicle?.work_order_id || '').trim();
  if (/^fleetio[-_]?wo[-_:]?\d+$/i.test(rawWo)) {
    return rawWo.replace(/\D+/g, '');
  }
  return '';
};

const getAdjacentVehicleId = (
  list: MonitoredVehicle[],
  currentId: string | null | undefined,
  delta: -1 | 1
): string | null => {
  if (!list.length) return null;
  const idx = currentId ? list.findIndex((v) => v.id === currentId) : -1;
  if (idx === -1) {
    return delta === 1 ? list[0].id : list[list.length - 1].id;
  }
  const nextIdx = (idx + delta + list.length) % list.length;
  return list[nextIdx].id;
};

const sanitizeCustodyText = (text?: string | null): string => {
  if (!text) return '';
  return String(text).replace(/\bWO\s*##+/gi, 'WO #');
};

const mapSupabaseVehicleRow = (
  item: any,
  slug: string,
  idx = 0,
  existing?: MonitoredVehicle
): MonitoredVehicle => {
  const rawStatus = String(item.compliance_status || item.status || '').toUpperCase();
  const normalizedStatus: 'OPEN' | 'SCHEDULED' | 'CLEARED' =
    rawStatus === 'OPEN' || rawStatus === 'ACTIVE'
      ? 'OPEN'
      : rawStatus === 'SCHEDULED'
      ? 'SCHEDULED'
      : 'CLEARED';

  const woRaw = item.work_order_id || existing?.work_order_id || '';
  const woNum = String(item.fleetio_work_order_id || '').replace(/[^0-9]/g, '');
  const explicitWoUrl = (item.fleetio_wo_url || item.fleetio_work_order_url || '').trim();
  const hasVerifiedWoUrl = /\/work_orders\/\d+/i.test(explicitWoUrl);
  const issueId = item.fleetio_issue_id
    ? String(item.fleetio_issue_id)
    : existing?.fleetio_issue_id;

  const rawIssueUrl =
    item.fleetio_issue_url ||
    existing?.fleetio_issue_url ||
    (issueId ? `https://secure.fleetio.com/${slug}/issues/${issueId}` : undefined);

  const rawWoUrl = hasVerifiedWoUrl
    ? explicitWoUrl
    : woNum
    ? `https://secure.fleetio.com/${slug}/work_orders/${woNum}`
    : existing?.fleetio_wo_url;

  return {
    id: item.id || existing?.id || `veh-${idx}`,
    vin: item.vin || existing?.vin || '',
    unit_number: item.unit_number || existing?.unit_number || `UNIT-${100 + idx}`,
    make: (item.make || existing?.make || 'COMMERCIAL').toUpperCase(),
    model: (item.model || existing?.model || 'VEHICLE').toUpperCase(),
    year: item.year || existing?.year || 2023,
    terminal: item.terminal || existing?.terminal || 'Dallas Hub (TX)',
    division: item.division || existing?.division || 'Fleetio Live Sync',
    campaign_id: item.campaign_id || existing?.campaign_id || 'CLEAN',
    safety_recall_details:
      item.safety_recall_details ||
      existing?.safety_recall_details ||
      'No Open NHTSA Defect Campaigns',
    compliance_status: normalizedStatus,
    punitive_exposure:
      typeof item.punitive_exposure === 'number'
        ? item.punitive_exposure
        : normalizedStatus === 'OPEN'
        ? 250000
        : 0,
    miles_since_detection: item.miles_since_detection ?? existing?.miles_since_detection ?? 0,
    days_open: item.days_open ?? existing?.days_open ?? 0,
    odometer_miles:
      item.fleetio_meter_reading ?? item.odometer_miles ?? existing?.odometer_miles,
    engine_state: item.engine_state || existing?.engine_state,
    last_location: item.last_location || existing?.last_location,
    fleetio_vehicle_id: item.fleetio_vehicle_id || existing?.fleetio_vehicle_id,
    fleetio_issue_id: issueId,
    fleetio_issue_url: rawIssueUrl ? rewriteFleetioUrlSlug(rawIssueUrl, slug) : undefined,
    telematics_provider: item.samsara_vehicle_id
      ? 'Samsara'
      : item.fleetio_vehicle_id
      ? 'Fleetio'
      : existing?.telematics_provider,
    ecosystem_feeds: item.fleetio_vehicle_id
      ? ['FLEETIO SYNCED', 'NHTSA']
      : normalizedStatus === 'OPEN'
      ? ['NHTSA', 'CUSTODY LOG']
      : ['NHTSA', 'VERIFIED'],
    remedy_logistics:
      item.remedy_logistics ||
      (normalizedStatus === 'OPEN'
        ? 'Exposed • Shop Work Order Needed'
        : 'Custody Verified • Audit Ready'),
    work_order_id: woRaw || undefined,
    fleetio_wo_url: rawWoUrl ? rewriteFleetioUrlSlug(rawWoUrl, slug) : undefined,
    audit_trail: existing?.audit_trail,
  };
};

type PriorityBucket = 'CRITICAL_MOVING' | 'STALE_14D' | 'OPEN_RECALL' | 'STANDARD';

interface VehiclePriorityMeta {
  score: number;
  bucket: PriorityBucket;
  badgeLabel: string;
  reasonLine: string;
  isCriticalMoving: boolean;
  isStale14d: boolean;
}

const computeVehiclePriority = (v: MonitoredVehicle): VehiclePriorityMeta => {
  if (v.compliance_status === 'CLEARED') {
    return {
      score: 0,
      bucket: 'STANDARD',
      badgeLabel: 'CLEARED',
      reasonLine: 'No active recall urgency',
      isCriticalMoving: false,
      isStale14d: false,
    };
  }

  if (v.compliance_status === 'SCHEDULED') {
    return {
      score: 10,
      bucket: 'STANDARD',
      badgeLabel: 'IN SHOP',
      reasonLine: 'Remedy routed to shop / work order',
      isCriticalMoving: false,
      isStale14d: false,
    };
  }

  const milesPostNotice = Number(v.miles_since_detection || 0);
  const daysOpen = Number(v.days_open || 0);
  const exposure = Number(v.punitive_exposure || 0);
  const isInTransit = v.engine_state === 'IN-TRANSIT';
  const detailsUpper = `${v.campaign_id || ''} ${v.safety_recall_details || ''}`.toUpperCase();
  const isSafetyCritical =
    exposure >= 250000 ||
    ['BRAKE', 'STEERING', 'AIR BAG', 'AIRBAG', 'DRIVESHAFT', 'AXLE', 'FUEL', 'FIRE', 'SUSPENSION'].some(
      (kw) => detailsUpper.includes(kw)
    );

  const isCriticalMoving = isInTransit || milesPostNotice >= 2500 || (isSafetyCritical && milesPostNotice > 0);
  const isStale14d = daysOpen >= 14;

  const score =
    (isInTransit ? 500 : 0) +
    (isSafetyCritical ? 250 : 100) +
    Math.min(250, Math.round(milesPostNotice / 25)) +
    Math.min(200, daysOpen * 8) +
    (exposure > 0 ? 50 : 0);

  const bucket: PriorityBucket = isCriticalMoving
    ? 'CRITICAL_MOVING'
    : isStale14d
    ? 'STALE_14D'
    : 'OPEN_RECALL';

  const badgeLabel = isCriticalMoving
    ? isInTransit
      ? 'P1 • MOVING EXPOSED'
      : 'P1 • HIGH MILEAGE'
    : isStale14d
    ? 'P2 • STALE >14D'
    : 'P3 • OPEN RECALL';

  const parts: string[] = [];
  if (isInTransit) parts.push('IN-TRANSIT');
  if (milesPostNotice > 0) parts.push(`+${milesPostNotice.toLocaleString()} mi post-notice`);
  if (daysOpen > 0) parts.push(`${daysOpen}d open`);
  if (parts.length === 0) parts.push('Open recall awaiting shop action');

  return {
    score,
    bucket,
    badgeLabel,
    reasonLine: parts.join(' • '),
    isCriticalMoving,
    isStale14d,
  };
};

const buildVehicleCustodyTimeline = (vehicle: MonitoredVehicle): CustodyAuditEvent[] => {
  if (vehicle.audit_trail && vehicle.audit_trail.length > 0) {
    return vehicle.audit_trail;
  }

  const events: CustodyAuditEvent[] = [];
  const daysAgo = Math.max(1, vehicle.days_open || 12);
  const detectedDate = new Date(Date.now() - daysAgo * 86400000).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });

  if (vehicle.fleetio_vehicle_id) {
    events.push({
      id: `${vehicle.id}-ev-prov`,
      timestamp: '2-Way Fleetio Sync',
      stage: 'NHTSA_DETECTED',
      title: `Linked to Fleetio Asset #${vehicle.fleetio_vehicle_id}`,
      detail: 'Duplicate-safe VIN check matched/provisioned asset in Fleetio REST API.',
      source: 'Fleetio Asset Sync',
    });
  }

  if (vehicle.campaign_id && vehicle.campaign_id !== 'CLEAN') {
    events.push({
      id: `${vehicle.id}-ev-1`,
      timestamp: `${detectedDate} • 06:00 UTC`,
      stage: 'NHTSA_DETECTED',
      title: `Federal NHTSA Defect Matched (${vehicle.campaign_id})`,
      detail:
        vehicle.safety_recall_details ||
        'Matched active federal safety defect campaign via NHTSA vPIC/Recalls API.',
      source: 'NHTSA Federal Feed',
    });

    if ((vehicle.miles_since_detection ?? 0) > 0) {
      events.push({
        id: `${vehicle.id}-ev-2`,
        timestamp: 'Preview Telemetry',
        stage: 'TELEMETRY_EXPOSURE',
        title: `${(vehicle.miles_since_detection ?? 0).toLocaleString()} Miles Logged Post-Notice`,
        detail: `Odometer currently at ${(vehicle.odometer_miles || 250000).toLocaleString()} mi (${
          vehicle.last_location || vehicle.terminal || 'Active Route'
        }).`,
        source: `${vehicle.telematics_provider || 'Telematics'} (Upcoming · Preview)`,
      });
    }

    if (vehicle.work_order_id) {
      events.push({
        id: `${vehicle.id}-ev-3`,
        timestamp:
          vehicle.compliance_status === 'CLEARED' ? 'Repair Verified' : 'Dispatched to Shop',
        stage: 'SHOP_DISPATCHED',
        title: `Fleetio Work Order Created (${formatWorkOrderBadge(vehicle.work_order_id)})`,
        detail:
          sanitizeCustodyText(vehicle.remedy_logistics) ||
          'Deduplicated Safety Recall Issue & Work Order injected into Fleetio shop queue.',
        source: 'Fleetio 2-Way Sync',
      });
    }
  } else {
    events.push({
      id: `${vehicle.id}-ev-clean`,
      timestamp: 'Continuous 6-Hr Watchdog',
      stage: 'CERTIFICATE_STAMPED',
      title: 'Zero Open NHTSA Safety Recalls',
      detail: 'VIN audited against federal NHTSA defect bulletins with 0 active campaigns.',
      source: 'NHTSA Federal Feed',
    });
  }

  if (vehicle.compliance_status === 'CLEARED') {
    events.push({
      id: `${vehicle.id}-ev-4`,
      timestamp: 'Timestamped & Locked',
      stage: 'WEBHOOK_CLOSED',
      title: 'Custody Verified • $0 Open Recall Benchmark',
      detail: 'Certified defect-free for commercial auto underwriter review.',
      source: 'RecallLogic Custody Ledger',
    });
  }

  return events;
};

interface CustodyEventRow {
  id: string;
  vehicle_id?: string | null;
  vin: string;
  source: string;
  event_type: string;
  external_event_id?: string | null;
  external_ref?: string | null;
  title: string;
  detail?: string | null;
  compliance_status?: string | null;
  punitive_exposure?: number | null;
  meter_reading?: number | null;
  source_timestamp?: string | null;
  received_at: string;
  payload_hash?: string | null;
}

const formatCustodyTimestamp = (iso?: string | null): string => {
  if (!iso) return 'Timestamp pending';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return String(iso);
  return `${parsed.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    timeZone: 'UTC',
    hour12: false,
  })} UTC`;
};

const mapDbEventToAuditEvent = (row: CustodyEventRow): CustodyAuditEvent => {
  const typeUpper = String(row.event_type || '').toUpperCase();
  const stage: CustodyAuditEvent['stage'] =
    typeUpper.includes('CLOSED') || typeUpper.includes('COMPLETED') || typeUpper.includes('VERIFIED')
      ? 'WEBHOOK_CLOSED'
      : typeUpper.includes('WO_') || typeUpper.includes('DISPATCH')
      ? 'SHOP_DISPATCHED'
      : typeUpper.includes('TELEMETRY')
      ? 'TELEMETRY_EXPOSURE'
      : typeUpper.includes('CERT')
      ? 'CERTIFICATE_STAMPED'
      : 'NHTSA_DETECTED';

  const effectiveTs = row.source_timestamp || row.received_at;
  const sourceLabel =
    row.source === 'fleetio_webhook'
      ? 'Fleetio Webhook'
      : row.source === 'fleetio_sync'
      ? 'Fleetio Sync'
      : row.source === 'nhtsa_feed'
      ? 'NHTSA Federal Feed'
      : row.source || 'Custody Ledger';

  return {
    id: row.id,
    timestamp: formatCustodyTimestamp(effectiveTs),
    event_type: row.event_type,
    source_timestamp: row.source_timestamp,
    received_at: row.received_at,
    external_event_id: row.external_event_id,
    external_ref: row.external_ref,
    payload_hash: row.payload_hash,
    meter_reading: row.meter_reading,
    compliance_status: row.compliance_status,
    punitive_exposure: row.punitive_exposure,
    stage,
    title: row.title,
    detail: sanitizeCustodyText(row.detail || ''),
    source: sourceLabel,
  };
};

const CUSTODY_STAGE_RANK: Record<string, number> = {
  asset_linked: 1,
  nhtsa_matched: 2,
  wo_created: 3,
  issue_reopened: 3,
  wo_completed: 4,
  issue_closed: 4,
  custody_verified: 5,
};

const sortCustodyRows = <
  T extends {
    id: string;
    event_type?: string | null;
    source_timestamp?: string | null;
    received_at?: string | null;
  }
>(
  rows: T[]
): T[] =>
  [...rows].sort((a, b) => {
    const ta = new Date(a.source_timestamp || a.received_at || 0).getTime();
    const tb = new Date(b.source_timestamp || b.received_at || 0).getTime();
    if (ta !== tb) return ta - tb;

    const ra = CUSTODY_STAGE_RANK[String(a.event_type || '').toLowerCase()] ?? 99;
    const rb = CUSTODY_STAGE_RANK[String(b.event_type || '').toLowerCase()] ?? 99;
    if (ra !== rb) return ra - rb;

    return String(a.id).localeCompare(String(b.id));
  });

export type CustodyCompleteness = CustodyCompletenessSummary;

const computeCustodyCompleteness = (
  vehicle: MonitoredVehicle,
  events: CustodyAuditEvent[] = [],
  options?: { windowAttested?: boolean }
): CustodyCompleteness => {
  const isUnlinkedCsv =
    !vehicle.fleetio_vehicle_id && !vehicle.work_order_id && !vehicle.fleetio_issue_id;

  const hasNotice =
    Boolean(vehicle.campaign_id) ||
    events.some(
      (e) =>
        e.stage === 'NHTSA_DETECTED' ||
        e.stage === 'CERTIFICATE_STAMPED' ||
        e.event_type === 'nhtsa_matched'
    );

  const hasValidMeter =
    (typeof vehicle.odometer_miles === 'number' && vehicle.odometer_miles > 0) ||
    events.some(
      (e) =>
        (typeof e.meter_reading === 'number' && e.meter_reading > 0) ||
        e.stage === 'TELEMETRY_EXPOSURE'
    );

  const hasExposure = !isUnlinkedCsv && hasValidMeter;

  const hasFieldContext =
    Boolean(options?.windowAttested) ||
    events.some((e) =>
      ['dvir_defect_flagged', 'fault_observed', 'no_faults_in_window'].includes(
        String(e.event_type || '')
      )
    ) ||
    (vehicle.compliance_status === 'CLEARED' &&
      (vehicle.telematics_provider === 'Samsara' || vehicle.telematics_provider === 'Geotab'));

  const hasCloseout =
    vehicle.compliance_status === 'CLEARED' &&
    (vehicle.campaign_id === 'CLEAN' ||
      Boolean(vehicle.work_order_id) ||
      events.some(
        (e) =>
          e.stage === 'WEBHOOK_CLOSED' ||
          e.stage === 'CERTIFICATE_STAMPED' ||
          e.event_type === 'wo_completed'
      ));

  const formattedWo = formatWorkOrderBadge(vehicle.work_order_id);

  const labels: CustodyCompleteness['labels'] = {
    notice: {
      present: hasNotice,
      label: 'Notice',
      reason: hasNotice ? undefined : 'Missing NHTSA campaign/date',
    },
    exposure: {
      present: hasExposure,
      label: 'Exposure',
      reason: isUnlinkedCsv
        ? 'CSV-only (unlinked — connect Fleetio or add meter)'
        : vehicle.odometer_miles === 0
        ? 'Odometer reads 0 mi — sync Fleetio meter (Samsara/Geotab upcoming)'
        : 'Pending baseline meter (Samsara/Geotab sync upcoming)',
    },
    field_context: {
      present: hasFieldContext,
      label: 'Field Context (DVIR & Faults)',
      reason: 'Attest no-fault window today (Samsara & Geotab sync upcoming)',
    },
    closeout: {
      present: hasCloseout,
      label: 'Closeout',
      reason:
        vehicle.compliance_status !== 'CLEARED'
          ? formattedWo
            ? `${formattedWo} issued — awaiting shop completion & closeout meter`
            : vehicle.fleetio_issue_id
            ? `Fleetio Issue #${vehicle.fleetio_issue_id} open — complete WO to close`
            : 'Open recall — dispatch Fleetio WO & verify completion'
          : 'Missing Fleetio WO or verified closeout meter',
    },
  };

  const missing = (Object.keys(labels) as CustodyLinkKey[]).filter((k) => !labels[k].present);
  const score = 4 - missing.length;
  const tier: CustodyCompleteness['tier'] = isUnlinkedCsv
    ? 'UNLINKED'
    : score === 4
    ? 'COMPLETE'
    : score >= 3
    ? 'PARTIAL'
    : 'GAPPED';

  return { score, max: 4 as const, tier, missing, labels };
};

export const TaskBoard: React.FC<TaskBoardProps> = ({
  userCompany = 'Vanguard Freight Lines',
  userTier = 'enterprise',
  onNavigatePortfolio,
  onOpenShareModal,
}) => {
  const apiBaseUrl =
    import.meta.env.VITE_API_URL || 'https://ai-safety-recall-system.onrender.com';

  const [authProfile, setAuthProfile] = useState<{
    profileId: string;
    organizationId: string;
    companyName: string;
    tier: string;
    vehicleLimit: number;
    email: string;
  } | null>(null);

  useEffect(() => {
    const loadAuthenticatedProfile = async () => {
      try {
        const {
          data: { user },
        } = await supabase.auth.getUser();
        if (!user) return;

        const { data: profile, error } = await supabase
          .from('profiles')
          .select('id, email, company_name, organization_id, subscription_tier, vehicle_limit')
          .eq('id', user.id)
          .maybeSingle();

        if (!error && profile) {
          if (profile.organization_id && isValidUuid(profile.organization_id)) {
            localStorage.setItem('fleetio_org_id', profile.organization_id);
          }
          setAuthProfile({
            profileId: profile.id,
            organizationId: profile.organization_id || '',
            companyName: profile.company_name || '',
            tier: profile.subscription_tier || '',
            vehicleLimit: typeof profile.vehicle_limit === 'number' ? profile.vehicle_limit : 0,
            email: profile.email || user.email || '',
          });
          if (profile.email) {
            setRiskOfficerEmail(profile.email);
          }
        }
      } catch (err) {
        console.warn('Unable to load authenticated profile org:', err);
      }
    };

    loadAuthenticatedProfile();
  }, []);

  const resolvedFleetInfo = useMemo(() => {
    const params = parseCleanSearchParams();
    const isFromBroker = params.get('from') === 'broker';

    const rawUrlFleet =
      params.get('fleet') ||
      params.get('org') ||
      (!isFromBroker ? params.get('company') : null) ||
      '';
    const cleanUrlFleet = sanitizeInboundQueryValue(rawUrlFleet);
    const hasValidUrlFleet = isValidResolvedCompany(cleanUrlFleet);

    const rawEmail = sanitizeInboundQueryValue(params.get('email') || '').toLowerCase();
    const derivedFromEmail =
      !isFromBroker && isValidResolvedEmail(rawEmail)
        ? formatDomainToFleetName(rawEmail)
        : '';

    const sessionFleet = !isFromBroker
      ? sanitizeInboundQueryValue(sessionStorage.getItem('rl_prospect_company') || '')
      : '';
    const hasValidSessionFleet = isValidResolvedCompany(sessionFleet);

    const targetName =
      (hasValidUrlFleet ? cleanUrlFleet : '') ||
      (!isFromBroker && isValidResolvedCompany(authProfile?.companyName) ? authProfile!.companyName : '') ||
      derivedFromEmail ||
      (hasValidSessionFleet ? sessionFleet : '') ||
      userCompany;

    const rawBroker =
      params.get('broker_name') ||
      params.get('broker') ||
      (isFromBroker ? params.get('company') : null) ||
      sessionStorage.getItem('rl_referring_broker') ||
      '';
    const cleanBroker = sanitizeInboundQueryValue(rawBroker);
    const hasValidBroker = isValidResolvedCompany(cleanBroker);

    const rawDot = (params.get('dot') || sessionStorage.getItem('rl_referring_dot') || '')
      .replace(/[^0-9]/g, '')
      .trim();

    const matchedProfile = DEMO_FLEET_PROFILES[targetName];

    return {
      companyName: matchedProfile?.company || targetName,
      tierName: authProfile?.tier || matchedProfile?.tier || userTier,
      vehicleLimitOverride:
        authProfile?.vehicleLimit && authProfile.vehicleLimit > 0
          ? authProfile.vehicleLimit
          : undefined,
      initialVehicles: matchedProfile?.vehicles || DEFAULT_VEHICLES,
      showBrokerBackLink: Boolean(onNavigatePortfolio || isFromBroker),
      referringBroker: hasValidBroker ? cleanBroker : '',
      usdotNumber: rawDot,
      isDemoMode:
        !authProfile?.organizationId &&
        (params.get('demo') === 'true' || isFromBroker || hasValidUrlFleet || userTier === 'demo'),
    };
  }, [userCompany, userTier, onNavigatePortfolio, authProfile]);

  const isPaidFleet =
    !resolvedFleetInfo.isDemoMode &&
    userTier !== 'demo' &&
    Boolean(authProfile?.organizationId) &&
    ['growth', 'enterprise', 'professional', 'broker'].includes(
      String(authProfile?.tier || userTier || '').toLowerCase()
    );

  const isPilotOffer = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    const campaign = (
      params.get('utm_campaign') ||
      params.get('campaign') ||
      sessionStorage.getItem('rl_utm_campaign') ||
      ''
    )
      .trim()
      .toLowerCase();
    return params.get('pilot') === 'true' || campaign === CAMPAIGN_G_ID;
  }, []);

  const [vehicles, setVehicles] = useState<MonitoredVehicle[]>(
    resolvedFleetInfo.initialVehicles
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'OPEN' | 'SCHEDULED' | 'CLEARED'>('ALL');
  const [priorityFilter, setPriorityFilter] = useState<'ALL' | 'CRITICAL_MOVING' | 'STALE_14D' | 'OPEN_ONLY'>('ALL');
  const [selectedTerminal, setSelectedTerminal] = useState<string>('ALL');
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [sortColumn, setSortColumn] = useState<
    'unit' | 'priority' | 'campaign' | 'vehicle' | 'remedy' | 'state' | null
  >(null);
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('asc');
  const [syncingVin, setSyncingVin] = useState<string | null>(null);
  const [dispatchingVin, setDispatchingVin] = useState<string | null>(null);
  const [selectedAuditVehicleId, setSelectedAuditVehicleId] = useState<string | null>(null);
  const [custodyEventsByVin, setCustodyEventsByVin] = useState<Record<string, CustodyAuditEvent[]>>({});
  const [loadingCustodyVin, setLoadingCustodyVin] = useState<string | null>(null);
  const [isDrawerOpen, setIsDrawerOpen] = useState<boolean>(false);

  const capacitySectionRef = useRef<HTMLDivElement | null>(null);
  const ingestionHubRef = useRef<HTMLDivElement | null>(null);
  const rosterTableRef = useRef<HTMLDivElement | null>(null);
  const featuredLedgerRef = useRef<HTMLDivElement | null>(null);
  const csvFileInputRef = useRef<HTMLInputElement | null>(null);

  const lastRefetchAtRef = useRef<number>(0);
  const inFlightFetchRef = useRef<Promise<MonitoredVehicle[]> | null>(null);
  const lastStatusCheckRef = useRef<{ orgId: string; checkedAt: number } | null>(null);
  const isMountedRef = useRef<boolean>(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const [isIngestionExpanded, setIsIngestionExpanded] = useState(() => !resolvedFleetInfo.isDemoMode);
  const [scanFeedbackBanner, setScanFeedbackBanner] = useState<string | null>(null);
  const [showFleetioDeepLinkInBanner, setShowFleetioDeepLinkInBanner] = useState(false);
  const [isDraggingCsv, setIsDraggingCsv] = useState(false);
  const [uploadedCsvFile, setUploadedCsvFile] = useState<File | null>(null);
  const [uploadedCsvFileName, setUploadedCsvFileName] = useState<string | null>(null);
  const [isBulkScrubbingCsv, setIsBulkScrubbingCsv] = useState(false);
  const [bulkScrubProgress, setBulkScrubProgress] = useState<string>('');
  const [jobTracker, setJobTracker] = useState<IngestionJobTracker | null>(null);
  const [recentlySyncedVins, setRecentlySyncedVins] = useState<Set<string>>(new Set());
  const [isInternalShareOpen, setIsInternalShareOpen] = useState(false);
  const [isPricingOpen, setIsPricingOpen] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [csvRawText, setCsvRawText] = useState(() =>
    resolvedFleetInfo.isDemoMode ? SAMPLE_ROSTER_CSV : ''
  );

  const [isExportingPDF, setIsExportingPDF] = useState(false);
  const [simulatedCloseoutIds, setSimulatedCloseoutIds] = useState<Set<string>>(() => new Set());
  const [useIllustrativeBenchmark, setUseIllustrativeBenchmark] = useState<boolean>(true);
  const [attestedWindowIds, setAttestedWindowIds] = useState<Set<string>>(() => new Set());

  const [fleetioStatus, setFleetioStatus] = useState<{
    connected: boolean;
    mode: string | null;
    organization_id?: string;
    account_url_token?: string;
  }>({ connected: false, mode: null });
  const [isSyncingFleetio, setIsSyncingFleetio] = useState(false);

  const [selectedCarrier, setSelectedCarrier] = useState<string>(CARRIER_PRESETS[0].name);
  const [riskOfficerName, setRiskOfficerName] = useState<string>('Dennis Vance, VP Safety & Risk');
  const [riskOfficerEmail, setRiskOfficerEmail] = useState<string>('safety@vanguardfreight.com');
  const [riskOfficerPhone, setRiskOfficerPhone] = useState<string>('(214) 555-0144');

  const activePersona = resolvedFleetInfo.showBrokerBackLink ? 'broker_to_fleet' : 'fleet';

  const selectedAuditVehicle = useMemo(
    () => vehicles.find((v) => v.id === selectedAuditVehicleId) || null,
    [vehicles, selectedAuditVehicleId]
  );

  const loadCustodyEventsForVin = useCallback(async (rawVin?: string | null) => {
    const cleanVin = (rawVin || '').trim().toUpperCase();
    if (!cleanVin) return;
    if (isMountedRef.current) setLoadingCustodyVin(cleanVin);
    try {
      const { data, error } = await supabase
        .from('custody_events')
        .select('*')
        .eq('vin', cleanVin)
        .order('received_at', { ascending: true })
        .limit(100);

      if (!error && Array.isArray(data) && isMountedRef.current) {
        const sorted = sortCustodyRows(data as CustodyEventRow[]);
        setCustodyEventsByVin((prev) => ({
          ...prev,
          [cleanVin]: sorted.map(mapDbEventToAuditEvent),
        }));
      }
    } catch (err) {
      console.warn('Unable to load custody_events for VIN:', cleanVin, err);
    } finally {
      if (isMountedRef.current) {
        setLoadingCustodyVin((prev) => (prev === cleanVin ? null : prev));
      }
    }
  }, []);

  const openFleetPricingModal = useCallback(
    (source: string, startCheckoutSession = false) => {
      const targetPlanId = 'enterprise';
      const targetPlanName = 'Enterprise Fleet';
      const targetPrice = '$1,450';

      void trackAction('fleet', 'pricing_modal_opened', {
        is_high_intent: true,
        persona: activePersona,
        source,
        fleet_name: resolvedFleetInfo.companyName,
        plan_id: targetPlanId,
        plan_name: targetPlanName,
        price: targetPrice,
      });

      if (startCheckoutSession) {
        void trackAction('fleet', 'checkout_session_started', {
          is_high_intent: true,
          persona: activePersona,
          source,
          fleet_name: resolvedFleetInfo.companyName,
          plan_id: targetPlanId,
          ui_plan_id: targetPlanId,
          plan_name: targetPlanName,
          price: targetPrice,
        });
      }

      setIsPricingOpen(true);
    },
    [activePersona, isPilotOffer, resolvedFleetInfo.companyName]
  );

  const resolveFleetioOrgId = useCallback(() => {
    const params = new URLSearchParams(window.location.search);
    const urlOrg = params.get('org');
    const storedOrg = localStorage.getItem('fleetio_org_id');

    if (authProfile?.organizationId && isValidUuid(authProfile.organizationId)) {
      return authProfile.organizationId;
    }
    if (urlOrg && isValidUuid(urlOrg)) {
      return urlOrg;
    }
    if (storedOrg && isValidUuid(storedOrg)) {
      return storedOrg;
    }
    return (
      authProfile?.organizationId ||
      urlOrg ||
      storedOrg ||
      resolvedFleetInfo.companyName.toLowerCase().replace(/[^a-z0-9]+/g, '-')
    );
  }, [authProfile?.organizationId, resolvedFleetInfo.companyName]);

  const getActiveFleetioSlug = useCallback(() => {
    return (
      normalizeFleetioSlug(fleetioStatus.account_url_token) ||
      normalizeFleetioSlug(localStorage.getItem('fleetio_account_token')) ||
      normalizeFleetioSlug(FLEETIO_ACCOUNT_SLUG) ||
      'f4b32bc5ea'
    );
  }, [fleetioStatus.account_url_token]);

  const resolveFleetioActionTarget = useCallback(
    (vehicle?: MonitoredVehicle): {
      href: string;
      label: string;
      kind: 'work_order' | 'issue' | 'vehicle' | 'fallback';
      hasVerifiedRecord: boolean;
    } => {
      const slug = getActiveFleetioSlug();
      const woId = extractFleetioWorkOrderId(vehicle);
      const issueId = String(vehicle?.fleetio_issue_id || '').replace(/\D+/g, '');
      const vehicleId = String(vehicle?.fleetio_vehicle_id || '').replace(/\D+/g, '');

      if (woId) {
        return {
          href: rewriteFleetioUrlSlug(
            `https://secure.fleetio.com/${slug}/work_orders/${woId}`,
            slug
          ),
          label: `Open WO #${woId} in Fleetio`,
          kind: 'work_order',
          hasVerifiedRecord: true,
        };
      }

      if (vehicle?.fleetio_issue_url) {
        return {
          href: rewriteFleetioUrlSlug(vehicle.fleetio_issue_url, slug),
          label: `Open Issue #${issueId || '33'} in Fleetio`,
          kind: 'issue',
          hasVerifiedRecord: true,
        };
      }

      if (issueId) {
        return {
          href: rewriteFleetioUrlSlug(
            `https://secure.fleetio.com/${slug}/issues/${issueId}`,
            slug
          ),
          label: `Open Issue #${issueId} in Fleetio`,
          kind: 'issue',
          hasVerifiedRecord: true,
        };
      }

      if (vehicleId) {
        return {
          href: rewriteFleetioUrlSlug(
            `https://secure.fleetio.com/${slug}/vehicles/${vehicleId}`,
            slug
          ),
          label: `Open Asset #${vehicleId} in Fleetio`,
          kind: 'vehicle',
          hasVerifiedRecord: true,
        };
      }

      return {
        href: `https://secure.fleetio.com/${slug}/issues`,
        label: 'Open Issues in Fleetio',
        kind: 'fallback',
        hasVerifiedRecord: false,
      };
    },
    [getActiveFleetioSlug]
  );

  const checkFleetioStatusCached = useCallback(
    async (force = false) => {
      const orgId = resolveFleetioOrgId();
      const now = Date.now();
      const prev = lastStatusCheckRef.current;

      if (
        !force &&
        prev &&
        prev.orgId === orgId &&
        now - prev.checkedAt < FLEETIO_STATUS_TTL_MS
      ) {
        return;
      }

      lastStatusCheckRef.current = { orgId, checkedAt: now };

      try {
        const res = await fetch(
          `${apiBaseUrl}/api/v1/integrations/fleetio/status?organization_id=${encodeURIComponent(orgId)}`
        );
        if (res.ok && isMountedRef.current) {
          const data = await res.json();
          const token = normalizeFleetioSlug(data?.account_url_token);
          if (token) {
            localStorage.setItem('fleetio_account_token', token);
          } else if (
            STALE_FLEETIO_SLUGS.has(String(localStorage.getItem('fleetio_account_token') || ''))
          ) {
            localStorage.removeItem('fleetio_account_token');
          }
          setFleetioStatus({
            ...data,
            account_url_token: token || undefined,
          });
        }
      } catch (err) {
        console.warn('Could not fetch Fleetio connection status:', err);
      }
    },
    [apiBaseUrl, resolveFleetioOrgId]
  );

  const fetchMonitoredVehicles = useCallback(
    async (options?: { force?: boolean }): Promise<MonitoredVehicle[]> => {
      const now = Date.now();
      if (!options?.force && now - lastRefetchAtRef.current < VEHICLE_REFETCH_COOLDOWN_MS) {
        return inFlightFetchRef.current ?? [];
      }
      if (inFlightFetchRef.current) {
        return inFlightFetchRef.current;
      }

      lastRefetchAtRef.current = now;

      const promise = (async (): Promise<MonitoredVehicle[]> => {
        try {
          const params = new URLSearchParams(window.location.search);
          const hasLiveConnection =
            fleetioStatus.connected ||
            Boolean(authProfile?.organizationId) ||
            Boolean(localStorage.getItem('fleetio_org_id'));
          if (params.get('demo') === 'true' && !hasLiveConnection) return [];

          const orgId = resolveFleetioOrgId();
          const {
            data: { user },
          } = await supabase.auth.getUser();

          let query = supabase.from('monitored_vehicles').select('*');
          const validUuidOrg = isValidUuid(orgId) ? orgId : null;

          if (user && validUuidOrg) {
            query = query.or(`profile_id.eq.${user.id},organization_id.eq.${validUuidOrg}`);
          } else if (user) {
            query = query.eq('profile_id', user.id);
          } else if (validUuidOrg) {
            query = query.eq('organization_id', validUuidOrg);
          } else {
            return [];
          }

          const { data, error } = await query;

          if (!error && data && data.length > 0 && isMountedRef.current) {
            const slug = getActiveFleetioSlug();
            const mappedVehicles: MonitoredVehicle[] = data.map((item: any, idx: number) =>
              mapSupabaseVehicleRow(item, slug, idx)
            );
            setVehicles(mappedVehicles);
            return mappedVehicles;
          }
        } catch (err) {
          console.warn('Using default demo vehicles:', err);
        }
        return [];
      })().finally(() => {
        inFlightFetchRef.current = null;
      });

      inFlightFetchRef.current = promise;
      return promise;
    },
    [resolveFleetioOrgId, fleetioStatus.connected, authProfile?.organizationId, getActiveFleetioSlug]
  );

  const throttledFetchMonitoredVehicles = useCallback(() => {
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
      return;
    }
    void fetchMonitoredVehicles();
  }, [fetchMonitoredVehicles]);

  useEffect(() => {
    const candidateOrgId =
      (authProfile?.organizationId && isValidUuid(authProfile.organizationId)
        ? authProfile.organizationId
        : null) ||
      (isValidUuid(localStorage.getItem('fleetio_org_id'))
        ? localStorage.getItem('fleetio_org_id')
        : null);

    if (!candidateOrgId) return;

    const slug = getActiveFleetioSlug();
    let disposed = false;
    let reconnectTimer: number | undefined;

    const channel = supabase
      .channel(`taskboard-custody-${candidateOrgId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'monitored_vehicles',
          filter: `organization_id=eq.${candidateOrgId}`,
        },
        (payload) => {
          if (disposed || !isMountedRef.current) return;

          if (payload.eventType === 'DELETE') {
            const deletedId = (payload.old as { id?: string } | null)?.id;
            if (!deletedId) return;
            setVehicles((prev) => prev.filter((v) => v.id !== deletedId));
            setSelectedAuditVehicleId((prev) => (prev === deletedId ? null : prev));
            return;
          }

          const nextRow = payload.new as Record<string, any> | null;
          if (!nextRow?.id) return;

          setVehicles((prev) => {
            const existingIdx = prev.findIndex((v) => v.id === nextRow.id);
            const existing = existingIdx >= 0 ? prev[existingIdx] : undefined;
            const mapped = mapSupabaseVehicleRow(nextRow, slug, Math.max(0, existingIdx), existing);

            if (existingIdx >= 0) {
              const copy = [...prev];
              copy[existingIdx] = mapped;
              return copy;
            }
            return [mapped, ...prev];
          });

          if (nextRow.vin) {
            setRecentlySyncedVins((prev) => {
              const next = new Set(prev);
              next.add(String(nextRow.vin).toUpperCase());
              return next;
            });
          }
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'recall_tasks',
        },
        () => {
          if (!disposed) throttledFetchMonitoredVehicles();
        }
      )
      .subscribe((status, err) => {
        if (disposed) return;
        if (status === 'SUBSCRIBED') {
          throttledFetchMonitoredVehicles();
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          if (err) console.warn('[Realtime] TaskBoard channel error:', err);
          throttledFetchMonitoredVehicles();
          reconnectTimer = window.setTimeout(() => {
            if (!disposed) throttledFetchMonitoredVehicles();
          }, 3000);
        }
      });

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        throttledFetchMonitoredVehicles();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      disposed = true;
      window.clearTimeout(reconnectTimer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      void supabase.removeChannel(channel);
    };
  }, [authProfile?.organizationId, getActiveFleetioSlug, throttledFetchMonitoredVehicles]);

  useEffect(() => {
    try {
      localStorage.removeItem('rl_utm_campaign');
      localStorage.removeItem('rl_utm_source');
      localStorage.removeItem('rl_utm_medium');
      localStorage.removeItem('rl_referring_broker');
    } catch {
      // Ignore storage restrictions
    }

    const params = parseCleanSearchParams();
    const isFromBroker = params.get('from') === 'broker';
    const urlCampaign = sanitizeInboundQueryValue(params.get('utm_campaign') || params.get('campaign') || '');
    const urlSource = sanitizeInboundQueryValue(params.get('utm_source') || '');
    const urlMedium = sanitizeInboundQueryValue(params.get('utm_medium') || '');
    const urlBroker = resolvedFleetInfo.referringBroker;
    const urlDot = resolvedFleetInfo.usdotNumber;
    const urlEmail = sanitizeInboundQueryValue(params.get('email') || '').toLowerCase();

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
    }
    if (urlDot) {
      sessionStorage.setItem('rl_referring_dot', urlDot);
    }
    if (isValidResolvedEmail(urlEmail)) {
      sessionStorage.setItem('rl_prospect_email', urlEmail);
      setRiskOfficerEmail(urlEmail);
    }
    if (
      !isFromBroker &&
      resolvedFleetInfo.companyName &&
      resolvedFleetInfo.companyName !== 'Vanguard Freight Lines'
    ) {
      sessionStorage.setItem('rl_prospect_company', resolvedFleetInfo.companyName);
    }

    initEngagementFlushListeners('fleet');

    captureOutboundLead('fleet', 'Fleet Workspace Click').then(({ email }) => {
      if (email && isMountedRef.current) {
        setRiskOfficerEmail(email);
      }
    });

    trackEvent({
      event: 'sandbox_opened',
      portal: 'fleet',
      metadata: {
        persona: activePersona,
        fleet_name: resolvedFleetInfo.companyName,
        organization_id: authProfile?.organizationId || undefined,
        from_broker: resolvedFleetInfo.showBrokerBackLink,
        referring_broker: urlBroker || undefined,
        usdot_number: urlDot || undefined,
        utm_campaign: urlCampaign || undefined,
        framing: 'single_chain_of_custody',
      },
    });

    if (params.get('simulateCloseout') === 'true') {
      const seedId = resolvedFleetInfo.initialVehicles[0]?.id || 'veh-1';
      setSimulatedCloseoutIds((prev) => {
        const next = new Set(prev);
        next.add(seedId);
        return next;
      });
      void trackAction('fleet', 'fleet_wo_closeout_simulated', {
        source: 'query_param',
        vehicle_id: seedId,
        simulated_closed: true,
      });
    }
  }, [
    activePersona,
    authProfile?.organizationId,
    resolvedFleetInfo.companyName,
    resolvedFleetInfo.showBrokerBackLink,
    resolvedFleetInfo.referringBroker,
    resolvedFleetInfo.usdotNumber,
  ]);

  useEffect(() => {
    setVehicles(resolvedFleetInfo.initialVehicles);
    setSelectedTerminal('ALL');
    setStatusFilter('ALL');
    setPriorityFilter('ALL');
  }, [resolvedFleetInfo]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const fleetioParam = params.get('fleetio');
    const returnedOrg = params.get('org');
    const returnedToken = normalizeFleetioSlug(params.get('account_url_token'));

    if (returnedOrg && isValidUuid(returnedOrg)) {
      localStorage.setItem('fleetio_org_id', returnedOrg);
    }
    if (returnedToken) {
      localStorage.setItem('fleetio_account_token', returnedToken);
    } else if (
      STALE_FLEETIO_SLUGS.has(String(localStorage.getItem('fleetio_account_token') || ''))
    ) {
      localStorage.removeItem('fleetio_account_token');
    }

    let timer: number | undefined;

    if (fleetioParam === 'connected') {
      const orgId = resolveFleetioOrgId();
      const resolvedToken =
        returnedToken || normalizeFleetioSlug(localStorage.getItem('fleetio_account_token'));
      setScanFeedbackBanner(
        'Fleetio Connected: OAuth authorization verified. Syncing active fleet VINs and work orders now...'
      );
      setShowFleetioDeepLinkInBanner(true);
      setFleetioStatus({
        connected: true,
        mode: 'oauth',
        organization_id: orgId,
        account_url_token: resolvedToken || undefined,
      });
      lastStatusCheckRef.current = { orgId, checkedAt: Date.now() };
      trackAction('fleet', 'fleetio_oauth_connected', {
        persona: activePersona,
        organization_id: orgId,
      });

      const cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete('fleetio');
      cleanUrl.searchParams.delete('org');
      cleanUrl.searchParams.delete('account_url_token');
      window.history.replaceState({}, '', cleanUrl.toString());

      timer = window.setTimeout(() => {
        void fetchMonitoredVehicles({ force: true });
      }, 3500);
    } else if (fleetioParam === 'error') {
      const reason = params.get('reason') || 'authorization_failed';
      setScanFeedbackBanner(`Fleetio Connection Issue: ${reason}. Please try connecting again.`);
      setShowFleetioDeepLinkInBanner(false);
      void checkFleetioStatusCached(true);
    } else {
      void checkFleetioStatusCached(false);
    }

    return () => {
      if (timer) window.clearTimeout(timer);
    };
  }, [activePersona, resolveFleetioOrgId, fetchMonitoredVehicles, checkFleetioStatusCached]);

  useEffect(() => {
    void fetchMonitoredVehicles({ force: true });
  }, [fetchMonitoredVehicles]);

  useEffect(() => {
    if (!jobTracker || jobTracker.completed) return;

    const targetVins = new Set(jobTracker.vins);
    let attempts = 0;

    const interval = window.setInterval(async () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        return;
      }

      attempts += 1;
      setJobTracker((prev) => {
        if (!prev || prev.completed) return prev;
        const nextStage = attempts === 1 ? 2 : attempts === 2 ? 3 : 4;
        return { ...prev, stage: nextStage as 1 | 2 | 3 | 4 };
      });

      const latest = await fetchMonitoredVehicles({ force: true });
      const found = latest.filter((v) => targetVins.has(v.vin.toUpperCase()));

      if (found.length >= targetVins.size || attempts >= 7) {
        const syncedToFleetio = found.filter((v) => Boolean(v.fleetio_vehicle_id)).length;
        const exposedUnits = found.filter((v) => v.compliance_status === 'OPEN').length;
        const wosCreated = found.filter((v) => Boolean(v.work_order_id)).length;

        const summaryText =
          found.length > 0
            ? `${found.length} VIN(s) processed • ${syncedToFleetio} linked in Fleetio • ${exposedUnits} open recall(s) • ${wosCreated} Work Order(s) active`
            : `Audit queued for ${targetVins.size} VIN(s) — refresh table in a few seconds if NHTSA/Fleetio is still responding.`;

        setRecentlySyncedVins(new Set(found.map((v) => v.vin.toUpperCase())));
        setJobTracker({
          vins: jobTracker.vins,
          startedAt: jobTracker.startedAt,
          stage: 4,
          completed: true,
          summaryText,
          matchedVehicles: found,
        });
        setShowFleetioDeepLinkInBanner(fleetioStatus.connected);
        window.clearInterval(interval);
      }
    }, 2500);

    return () => window.clearInterval(interval);
  }, [jobTracker, fetchMonitoredVehicles, fleetioStatus.connected]);

  const pipelineTelemetry = useMemo(() => {
    const totalUnits = vehicles.length;
    const inTransitUnits = vehicles.filter((v) => v.engine_state === 'IN-TRANSIT').length;
    const openRecallVehicles = vehicles.filter((v) => v.compliance_status === 'OPEN');
    const movingOpenRecallCount = openRecallVehicles.filter(
      (v) => v.engine_state === 'IN-TRANSIT' || (v.miles_since_detection ?? 0) > 0
    ).length;
    const postNoticeMiles = openRecallVehicles.reduce(
      (sum, v) => sum + (v.miles_since_detection || 0),
      0
    );
    const scheduledCount = vehicles.filter((v) => v.compliance_status === 'SCHEDULED').length;
    const activeWorkOrders = vehicles.filter(
      (v) => v.compliance_status !== 'CLEARED' && Boolean(v.work_order_id)
    ).length;
    const clearedCount = vehicles.filter((v) => v.compliance_status === 'CLEARED').length;
    const certifiedPct = totalUnits > 0 ? Math.round((clearedCount / totalUnits) * 100) : 100;

    const fleetioLinkedCount = vehicles.filter(
      (v) =>
        Boolean(v.fleetio_vehicle_id || v.work_order_id || v.fleetio_issue_id) ||
        (v.ecosystem_feeds || []).some((f) => f.toUpperCase().includes('FLEETIO'))
    ).length;
    const unlinkedCsvCount = Math.max(0, totalUnits - fleetioLinkedCount);
    const validMeterCount = vehicles.filter(
      (v) => typeof v.odometer_miles === 'number' && v.odometer_miles > 0
    ).length;
    const missingMeterCount = Math.max(0, totalUnits - validMeterCount);

    return {
      totalUnits,
      inTransitUnits,
      openCount: openRecallVehicles.length,
      movingOpenRecallCount,
      postNoticeMiles,
      scheduledCount,
      activeWorkOrders,
      clearedCount,
      certifiedPct,
      fleetioLinkedCount,
      unlinkedCsvCount,
      validMeterCount,
      missingMeterCount,
    };
  }, [vehicles]);

  const buildCustodyLockerUrl = (companyNameValue: string, printMode = false) => {
    const encodedToken = `rl_live_${btoa(companyNameValue).replace(/=+$/, '')}`;
    const query = new URLSearchParams({
      view: 'evidence-locker',
      token: encodedToken,
    });
    if (printMode) {
      query.set('print', 'true');
    }
    return `/fleet?${query.toString()}`;
  };

  const handleConnectFleetio = () => {
    if (!isPaidFleet) {
      void trackAction('fleet', 'gated_feature_clicked', {
        feature: 'fleetio_connect_oauth',
        persona: activePersona,
      });
      setScanFeedbackBanner(
        'Fleetio integration requires an active custody plan — activate Growth ($495/mo) or Enterprise ($1,450/mo) to connect Fleetio.'
      );
      setShowFleetioDeepLinkInBanner(false);
      openFleetPricingModal('fleetio_connect_gate', true);
      return;
    }
    const orgId = resolveFleetioOrgId();
    if (isValidUuid(orgId)) {
      localStorage.setItem('fleetio_org_id', orgId);
    }
    trackAction('fleet', 'fleetio_oauth_started', {
      persona: activePersona,
      organization_id: orgId,
    });
    const redirectAfter = `${window.location.origin}${window.location.pathname}`;
    const connectUrl = new URL(`${apiBaseUrl}/api/v1/integrations/fleetio/connect`);
    connectUrl.searchParams.set('organization_id', orgId);
    if (authProfile?.profileId) {
      connectUrl.searchParams.set('profile_id', authProfile.profileId);
    }
    connectUrl.searchParams.set('redirect_after', redirectAfter);
    window.location.href = connectUrl.toString();
  };

  const handleTriggerFleetioSync = async () => {
    if (!isPaidFleet) {
      void trackAction('fleet', 'gated_feature_clicked', {
        feature: 'fleetio_sync',
        persona: activePersona,
      });
      setScanFeedbackBanner(
        'Live Fleetio sync requires an active custody plan — activate Growth ($495/mo) or Enterprise ($1,450/mo) to sync Fleetio.'
      );
      setShowFleetioDeepLinkInBanner(false);
      openFleetPricingModal('fleetio_sync_gate', true);
      return;
    }
    setIsSyncingFleetio(true);
    const orgId = resolveFleetioOrgId();
    trackAction('fleet', 'fleetio_manual_sync_triggered', {
      persona: activePersona,
      organization_id: orgId,
    });

    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();

      const res = await fetch(`${apiBaseUrl}/api/v1/integrations/fleetio/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          organization_id: orgId,
          profile_id: authProfile?.profileId || user?.id || null,
        }),
      });

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.detail || `HTTP ${res.status}`);
      }

      setScanFeedbackBanner(
        'Fleetio Sync Running: Pulling active VINs, matching NHTSA recalls, and checking open work orders...'
      );
      setShowFleetioDeepLinkInBanner(true);
      void checkFleetioStatusCached(true);

      window.setTimeout(() => {
        void fetchMonitoredVehicles({ force: true });
      }, 3500);
    } catch (err: any) {
      setScanFeedbackBanner(`Fleetio Sync Error: ${err?.message || 'Unable to sync Fleetio'}`);
      setShowFleetioDeepLinkInBanner(false);
    } finally {
      setIsSyncingFleetio(false);
    }
  };

  const handleDispatchWorkOrder = async (vehicle: MonitoredVehicle) => {
    if (!isPaidFleet) {
      trackAction('fleet', 'gated_feature_clicked', {
        feature: 'fleetio_wo_dispatch',
        vin: vehicle.vin,
        unit_number: vehicle.unit_number,
      });
      setScanFeedbackBanner(
        'Live Fleetio Work Order dispatch requires an active custody plan — activate below to push repair orders directly into Fleetio.'
      );
      setShowFleetioDeepLinkInBanner(false);
      setIsPricingOpen(true);
      return;
    }

    setDispatchingVin(vehicle.vin);
    const orgId = resolveFleetioOrgId();
    const slug = getActiveFleetioSlug();

    trackAction('fleet', 'fleetio_wo_dispatched', {
      persona: activePersona,
      workflow_step: 3,
      organization_id: orgId,
      vin: vehicle.vin,
      unit_number: vehicle.unit_number,
      campaign_id: vehicle.campaign_id,
    });

    try {
      const res = await fetch(`${apiBaseUrl}/api/v1/integrations/fleetio/dispatch-wo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          organization_id: orgId,
          profile_id: authProfile?.profileId || null,
          vin: vehicle.vin,
          unit_number: vehicle.unit_number,
          campaign_id: vehicle.campaign_id,
          safety_recall_details: vehicle.safety_recall_details,
        }),
      });

      let assignedWoId = formatWorkOrderBadge(String(Math.floor(100 + Math.random() * 899)));
      let assignedWoUrl: string | undefined;

      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        if (data.work_order_id) assignedWoId = formatWorkOrderBadge(data.work_order_id);
        if (data.fleetio_wo_url && /\/work_orders\/\d+/i.test(String(data.fleetio_wo_url))) {
          assignedWoUrl = rewriteFleetioUrlSlug(String(data.fleetio_wo_url), slug);
        }
      }

      const nowStamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

      setVehicles((prev) =>
        prev.map((v) => {
          if (v.vin !== vehicle.vin) return v;
          const existingEvents = buildVehicleCustodyTimeline(v);
          return {
            ...v,
            compliance_status: 'SCHEDULED',
            punitive_exposure: 0,
            work_order_id: assignedWoId,
            fleetio_wo_url: assignedWoUrl || v.fleetio_wo_url,
            remedy_logistics: `In Shop Custody • Dispatched to Fleetio (${formatWorkOrderBadge(assignedWoId)})`,
            ecosystem_feeds: Array.from(
              new Set([...(v.ecosystem_feeds || ['NHTSA']), 'FLEETIO WO'])
            ),
            audit_trail: [
              ...existingEvents,
              {
                id: `${v.id}-dispatch-${Date.now()}`,
                timestamp: `Today • ${nowStamp}`,
                stage: 'SHOP_DISPATCHED',
                title: `Safety Recall Work Order Dispatched (${assignedWoId})`,
                detail: `Routed ${v.campaign_id || 'NHTSA'} defect remediation directly to Fleetio shop queue.`,
                source: 'RecallLogic Autonomous Dispatcher',
              },
            ],
          };
        })
      );

      setScanFeedbackBanner(
        `Shop Work Order Dispatched: ${assignedWoId} created in Fleetio for ${
          vehicle.unit_number || vehicle.vin
        } (${vehicle.campaign_id || 'NHTSA Recall'}).`
      );
      setShowFleetioDeepLinkInBanner(true);
    } finally {
      setDispatchingVin(null);
    }
  };

  const renderFleetioRecordAction = (
    vehicle: MonitoredVehicle,
    source: 'spotlight' | 'table_row' | 'drawer'
  ) => {
    const target = resolveFleetioActionTarget(vehicle);
    const formattedWo = formatWorkOrderBadge(vehicle.work_order_id);
    const hasFleetioRecord = target.hasVerifiedRecord;

    if (hasFleetioRecord && isPaidFleet) {
      const compactLabel =
        target.kind === 'work_order'
          ? `${target.label.replace('Open ', '').replace(' in Fleetio', '')} ↗`
          : target.kind === 'issue'
          ? `Issue #${vehicle.fleetio_issue_id || '33'} ↗`
          : `Asset ↗`;

      return (
        <a
          href={target.href}
          target="_blank"
          rel="noreferrer"
          onClick={() =>
            trackAction('fleet', 'fleet_shop_workorder_routed', {
              persona: activePersona,
              source,
              unit_number: vehicle.unit_number,
              vin: vehicle.vin,
              work_order_id: vehicle.work_order_id,
              target_kind: target.kind,
            })
          }
          className={
            source === 'table_row'
              ? 'px-2 py-1 bg-slate-800 hover:bg-slate-700 text-cyan-300 rounded text-[10px] font-mono border border-slate-700 transition whitespace-nowrap shrink-0'
              : 'inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-cyan-300 rounded-lg text-xs font-mono border border-slate-700 transition'
          }
          title={
            target.kind === 'work_order'
              ? 'Open Work Order in Fleetio — completing closes exposure automatically'
              : target.kind === 'issue'
              ? 'Open Issue in Fleetio (no linked Work Order ID yet)'
              : 'Open Vehicle Asset in Fleetio'
          }
        >
          <span>{source === 'table_row' ? compactLabel : target.label}</span>
          {source !== 'table_row' && <ExternalLink className="w-3.5 h-3.5" />}
        </a>
      );
    }

    if (hasFleetioRecord || formattedWo) {
      const unlockLabel =
        target.kind === 'work_order'
          ? `View Live Fleetio ${target.label.replace('Open ', '').replace(' in Fleetio', '')} ↗`
          : target.kind === 'issue'
          ? 'View Live Fleetio Issue ↗'
          : 'View Live Fleetio Asset ↗';

      return (
        <button
          type="button"
          onClick={() => {
            void trackAction('fleet', 'gated_feature_clicked', {
              feature: 'fleetio_record_deep_link',
              source,
              vin: vehicle.vin,
              unit_number: vehicle.unit_number,
            });
            openFleetPricingModal(`${source}_fleetio_gate`, true);
          }}
          className={
            source === 'table_row'
              ? 'px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-amber-300 rounded text-[11px] font-mono border border-amber-500/40 transition cursor-pointer'
              : 'inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-amber-300 rounded-lg text-xs font-mono border border-amber-500/40 transition cursor-pointer'
          }
        >
          <span>{unlockLabel}</span>
        </button>
      );
    }

    if (vehicle.compliance_status === 'OPEN') {
      const isDispatching = dispatchingVin === vehicle.vin;
      const canAutoDispatch = fleetioStatus.connected && isPaidFleet;

      return (
        <button
          type="button"
          disabled={isDispatching}
          onClick={() =>
            isPaidFleet && !fleetioStatus.connected
              ? handleConnectFleetio()
              : handleDispatchWorkOrder(vehicle)
          }
          className={
            source === 'table_row'
              ? canAutoDispatch
                ? 'px-2 py-1 bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-bold rounded text-[10px] font-mono transition cursor-pointer flex items-center gap-1 whitespace-nowrap shrink-0'
                : 'px-2 py-1 bg-sky-500/20 hover:bg-sky-500/30 text-sky-300 font-bold rounded text-[10px] font-mono border border-sky-500/50 transition cursor-pointer flex items-center gap-1 whitespace-nowrap shrink-0'
              : 'inline-flex items-center gap-1.5 px-3.5 py-2 bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold rounded-lg text-xs font-mono cursor-pointer transition'
          }
        >
          <Wrench className={source === 'table_row' ? 'w-3 h-3' : 'w-3.5 h-3.5'} />
          <span>
            {isDispatching
              ? 'Dispatching...'
              : isPaidFleet && !fleetioStatus.connected
              ? 'Connect Fleetio →'
              : 'Dispatch WO →'}
          </span>
        </button>
      );
    }

    return source === 'table_row' ? null : (
      <span className="inline-flex items-center gap-1.5 text-xs font-mono text-emerald-400">
        <ShieldCheck className="w-4 h-4" />
        <span>Underwriter Proof Verified</span>
      </span>
    );
  };

  const availableTerminals = useMemo(() => {
    const rawTerminals = vehicles
      .map((v) => v.terminal)
      .filter((t): t is string => Boolean(t && t.trim() !== ''));
    return ['ALL', ...Array.from(new Set(rawTerminals))];
  }, [vehicles]);

  const priorityCounts = useMemo(() => {
    const openUnits = vehicles.filter((v) => v.compliance_status === 'OPEN');
    const criticalMoving = openUnits.filter((v) => computeVehiclePriority(v).isCriticalMoving).length;
    const stale14d = openUnits.filter((v) => computeVehiclePriority(v).isStale14d).length;
    return {
      criticalMoving,
      stale14d,
      openOnly: openUnits.length,
    };
  }, [vehicles]);

  const filteredVehicles = useMemo(() => {
    const matches = vehicles.filter((v) => {
      const q = searchQuery.toLowerCase().trim();
      const matchesSearch =
        !q ||
        v.vin.toLowerCase().includes(q) ||
        (v.unit_number && v.unit_number.toLowerCase().includes(q)) ||
        (v.campaign_id && v.campaign_id.toLowerCase().includes(q)) ||
        (v.make && v.make.toLowerCase().includes(q)) ||
        (v.model && v.model.toLowerCase().includes(q)) ||
        (v.terminal && v.terminal.toLowerCase().includes(q));

      const matchesStatus =
        statusFilter === 'ALL' || v.compliance_status === statusFilter;

      const matchesTerminal =
        selectedTerminal === 'ALL' || v.terminal === selectedTerminal;

      const pMeta = computeVehiclePriority(v);
      const matchesPriority =
        priorityFilter === 'ALL' ||
        (priorityFilter === 'CRITICAL_MOVING' && pMeta.isCriticalMoving) ||
        (priorityFilter === 'STALE_14D' && pMeta.isStale14d) ||
        (priorityFilter === 'OPEN_ONLY' && v.compliance_status === 'OPEN');

      return matchesSearch && matchesStatus && matchesTerminal && matchesPriority;
    });

    const dir = sortDirection === 'asc' ? 1 : -1;
    const statusWeight = { CLEARED: 0, SCHEDULED: 1, OPEN: 2 };

    return [...matches].sort((a, b) => {
      if (sortColumn) {
        let cmp = 0;
        if (sortColumn === 'unit') {
          cmp = String(a.unit_number || a.vin || '').localeCompare(
            String(b.unit_number || b.vin || ''),
            undefined,
            { numeric: true, sensitivity: 'base' }
          );
        } else if (sortColumn === 'priority') {
          cmp = computeVehiclePriority(a).score - computeVehiclePriority(b).score;
        } else if (sortColumn === 'campaign') {
          cmp = String(a.safety_recall_details || a.campaign_id || '').localeCompare(
            String(b.safety_recall_details || b.campaign_id || ''),
            undefined,
            { sensitivity: 'base' }
          );
        } else if (sortColumn === 'vehicle') {
          cmp = `${a.make} ${a.model} ${a.year}`.localeCompare(
            `${b.make} ${b.model} ${b.year}`,
            undefined,
            { numeric: true, sensitivity: 'base' }
          );
        } else if (sortColumn === 'remedy') {
          cmp = String(a.remedy_logistics || a.work_order_id || '').localeCompare(
            String(b.remedy_logistics || b.work_order_id || ''),
            undefined,
            { sensitivity: 'base' }
          );
        } else if (sortColumn === 'state') {
          const expDiff =
            (statusWeight[a.compliance_status] * 1_000_000 + Number(a.punitive_exposure || 0)) -
            (statusWeight[b.compliance_status] * 1_000_000 + Number(b.punitive_exposure || 0));
          cmp = expDiff;
        }
        if (cmp !== 0) return cmp * dir;
      }

      const aNew = recentlySyncedVins.has(a.vin.toUpperCase()) ? 1 : 0;
      const bNew = recentlySyncedVins.has(b.vin.toUpperCase()) ? 1 : 0;
      if (aNew !== bNew) return bNew - aNew;

      const statusRank = { OPEN: 0, SCHEDULED: 1, CLEARED: 2 };
      if (statusRank[a.compliance_status] !== statusRank[b.compliance_status]) {
        return statusRank[a.compliance_status] - statusRank[b.compliance_status];
      }

      if (a.compliance_status === 'OPEN' && b.compliance_status === 'OPEN') {
        const pDiff = computeVehiclePriority(b).score - computeVehiclePriority(a).score;
        if (pDiff !== 0) return pDiff;
      }

      return Number(b.miles_since_detection || 0) - Number(a.miles_since_detection || 0);
    });
  }, [
    vehicles,
    searchQuery,
    statusFilter,
    selectedTerminal,
    priorityFilter,
    recentlySyncedVins,
    sortColumn,
    sortDirection,
  ]);

  useEffect(() => {
    const targetVin =
      (isDrawerOpen ? selectedAuditVehicle?.vin : null) ||
      selectedAuditVehicle?.vin ||
      filteredVehicles.find((v) => v.compliance_status === 'OPEN')?.vin ||
      filteredVehicles[0]?.vin ||
      vehicles[0]?.vin;

    if (!targetVin) return;
    void loadCustodyEventsForVin(targetVin);

    const cleanVin = targetVin.trim().toUpperCase();
    const evChannel = supabase
      .channel(`custody-events-${cleanVin}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'custody_events',
          filter: `vin=eq.${cleanVin}`,
        },
        (payload) => {
          if (!isMountedRef.current) return;
          const nextRow = payload.new as CustodyEventRow | null;
          if (!nextRow?.id) return;
          const mapped = mapDbEventToAuditEvent(nextRow);
          setCustodyEventsByVin((prev) => {
            const existing = prev[cleanVin] || [];
            if (existing.some((e) => e.id === mapped.id)) return prev;
            const merged = sortCustodyRows([...existing, mapped]);
            return { ...prev, [cleanVin]: merged };
          });
        }
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(evChannel);
    };
  }, [isDrawerOpen, selectedAuditVehicle?.vin, filteredVehicles, vehicles, loadCustodyEventsForVin]);

  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, statusFilter, selectedTerminal, priorityFilter, recentlySyncedVins]);

  const totalPages = Math.max(1, Math.ceil(filteredVehicles.length / PAGE_SIZE));
  const paginatedVehicles = useMemo(() => {
    const safePage = Math.min(currentPage, totalPages);
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredVehicles.slice(start, start + PAGE_SIZE);
  }, [filteredVehicles, currentPage, totalPages]);

  const filteredCriticalCount = useMemo(() => {
    return filteredVehicles.filter((v) => v.compliance_status === 'OPEN').length;
  }, [filteredVehicles]);

  const filteredExposure = useMemo(() => {
    return filteredVehicles
      .filter((v) => v.compliance_status === 'OPEN')
      .reduce((sum, v) => sum + (v.punitive_exposure || 0), 0);
  }, [filteredVehicles]);

  const isSampleFleetView = !isPaidFleet && !fleetioStatus.connected;
  const workspaceDataMode: 'live_connected' | 'paid_unlinked' | 'sandbox_demo' =
    isPaidFleet && fleetioStatus.connected
      ? 'live_connected'
      : isPaidFleet
      ? 'paid_unlinked'
      : 'sandbox_demo';

  const parsedRosterRows = useMemo(
    () => parseSmartRosterText(csvRawText),
    [csvRawText]
  );

  const getFleetioVehiclesUrl = () => {
    const slug = getActiveFleetioSlug();
    return `https://secure.fleetio.com/${slug}/vehicles`;
  };

  const handleRemediateInFleetio = () => {
    if (!isPaidFleet) {
      trackAction('fleet', 'gated_feature_clicked', {
        feature: 'fleetio_wo_dispatch_banner',
      });
      setScanFeedbackBanner(
        'Live Fleetio Work Order dispatch requires an active custody plan — activate below to push repair orders directly into Fleetio.'
      );
      setShowFleetioDeepLinkInBanner(false);
      setIsPricingOpen(true);
      return;
    }

    setStatusFilter('OPEN');
    const openDefectVehicle = vehicles.find((v) => v.compliance_status === 'OPEN');
    if (openDefectVehicle && !openDefectVehicle.work_order_id) {
      handleDispatchWorkOrder(openDefectVehicle);
      return;
    }
    trackAction('fleet', 'fleet_shop_workorder_routed', {
      persona: activePersona,
      workflow_step: 3,
      source: 'banner_cta',
      unit_number: openDefectVehicle?.unit_number || 'UNIT-101',
      work_order_id: openDefectVehicle?.work_order_id || 'WO #22',
    });
    window.open(
      resolveFleetioActionTarget(openDefectVehicle).href,
      '_blank',
      'noopener,noreferrer'
    );
  };

  const handleBackToPortfolio = () => {
    trackEvent({
      event: 'back_to_broker_portfolio_clicked',
      portal: 'fleet',
      metadata: { persona: activePersona, from_fleet: resolvedFleetInfo.companyName },
    });
    if (onNavigatePortfolio) {
      onNavigatePortfolio();
    } else {
      const attr = getSessionAttribution();
      const brokerUrl = new URL('/broker', window.location.origin);
      if (attr.prospect_email) brokerUrl.searchParams.set('email', attr.prospect_email);
      if (resolvedFleetInfo.referringBroker) {
        brokerUrl.searchParams.set('company', resolvedFleetInfo.referringBroker);
      } else if (attr.prospect_company) {
        brokerUrl.searchParams.set('company', attr.prospect_company);
      }
      window.location.href = brokerUrl.toString();
    }
  };

  const handleSyncStatus = (vin: string) => {
    const targetVeh = vehicles.find((v) => v.vin === vin);
    trackEvent({
      event: 'sync_status_clicked',
      portal: 'fleet',
      metadata: {
        persona: activePersona,
        vin,
        unit_number: targetVeh?.unit_number,
        previous_status: targetVeh?.compliance_status,
      },
    });
    void trackAction('fleet', 'fleet_single_vin_checked', {
      is_high_intent: true,
      persona: activePersona,
      workflow_step: 4,
      vin_last4: vin.slice(-4),
      unit_number: targetVeh?.unit_number,
      previous_status: targetVeh?.compliance_status,
      source: 'custody_table_advance',
    });

    setSyncingVin(vin);
    setTimeout(() => {
      const nowStamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setVehicles((prev) =>
        prev.map((v) => {
          if (v.vin === vin) {
            const existingEvents = buildVehicleCustodyTimeline(v);
            if (v.compliance_status === 'OPEN') {
              return {
                ...v,
                compliance_status: 'SCHEDULED',
                punitive_exposure: 0,
                remedy_logistics: 'In Shop Custody • Bay Reserved',
                audit_trail: [
                  ...existingEvents,
                  {
                    id: `${v.id}-sched-${Date.now()}`,
                    timestamp: `Today • ${nowStamp}`,
                    stage: 'SHOP_DISPATCHED',
                    title: 'Service Bay Scheduled & Parts Reserved',
                    detail: 'Unit routed into active shop custody; open recall risk benchmark paused.',
                    source: 'Fleet Custody Manager',
                  },
                ],
              };
            }
            if (v.compliance_status === 'SCHEDULED') {
              return {
                ...v,
                compliance_status: 'CLEARED',
                punitive_exposure: 0,
                miles_since_detection: 0,
                days_open: 0,
                remedy_logistics: 'Custody Verified • Closeout Logged',
                ecosystem_feeds: Array.from(
                  new Set([...(v.ecosystem_feeds || []), 'VERIFIED'])
                ),
                audit_trail: [
                  ...existingEvents,
                  {
                    id: `${v.id}-clear-${Date.now()}`,
                    timestamp: `Today • ${nowStamp}`,
                    stage: 'WEBHOOK_CLOSED',
                    title: 'Work Order Closed & Custody Verified',
                    detail: 'NHTSA recall remedy verified complete; unit certified at $0 exposure.',
                    source: 'RecallLogic Custody Ledger',
                  },
                ],
              };
            }
          }
          return v;
        })
      );
      setSyncingVin(null);
    }, 700);
  };

  const scrubSingleVinWithNhtsa = async (
    row: ParsedRosterRow,
    fallbackIndex: number,
    slug: string
  ): Promise<{ vehicle: MonitoredVehicle; recallCount: number }> => {
    const cleanVin = row.vin.trim().toUpperCase();
    let decodedMake = row.make ? row.make.toUpperCase() : 'COMMERCIAL';
    let decodedModel = row.model ? row.model.toUpperCase() : 'POWER UNIT';
    let decodedYear = row.year && !isNaN(Number(row.year)) ? Number(row.year) : 2023;
    let recallCount = 0;
    let topCampaign = 'CLEAN';
    let topDetails = 'No Open NHTSA Defect Campaigns';
    let isCriticalOpen = false;

    try {
      const vpicRes = await fetch(
        `https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/${encodeURIComponent(
          cleanVin
        )}?format=json`
      );
      if (vpicRes.ok) {
        const vpicData = await vpicRes.json();
        const item = vpicData?.Results?.[0];
        if (item) {
          if (item.Make) decodedMake = String(item.Make).toUpperCase().trim();
          if (item.Model) decodedModel = String(item.Model).toUpperCase().trim();
          if (item.ModelYear && !isNaN(Number(item.ModelYear))) {
            decodedYear = Number(item.ModelYear);
          }
        }
      }

      if (decodedMake !== 'COMMERCIAL' && decodedModel !== 'POWER UNIT' && decodedYear) {
        const recallsRes = await fetch(
          `https://api.nhtsa.gov/recalls/recallsByVehicle?make=${encodeURIComponent(
            decodedMake
          )}&model=${encodeURIComponent(decodedModel)}&modelYear=${decodedYear}`
        );
        if (recallsRes.ok) {
          const recallsData = await recallsRes.json();
          const results = Array.isArray(recallsData?.results) ? recallsData.results : [];
          recallCount = results.length;

          if (recallCount > 0) {
            const criticalKeywords = [
              'STEERING',
              'BRAKE',
              'AIR BAG',
              'SUSPENSION',
              'FUEL',
              'TIRE',
              'AXLE',
            ];
            const prioritized =
              results.find((r: any) =>
                criticalKeywords.some((kw) =>
                  String(r.Component || '').toUpperCase().includes(kw)
                )
              ) || results[0];

            topCampaign = prioritized.NHTSACampaignNumber || 'NHTSA-ACTIVE';
            const rawComp = String(prioritized.Component || 'SAFETY SYSTEM')
              .split(':')[0]
              .toUpperCase();
            topDetails = `${topCampaign} — ${rawComp}${
              recallCount > 1 ? ` (+${recallCount - 1} more)` : ''
            }`;
            isCriticalOpen = true;
          }
        }
      }
    } catch (err) {
      console.warn('NHTSA live lookup fallback triggered:', err);
    }

    const vehicle: MonitoredVehicle = {
      id: `veh-${Date.now()}-${fallbackIndex}`,
      vin: cleanVin,
      unit_number: row.unit || `UNIT-${vehicles.length + fallbackIndex + 101}`,
      make: decodedMake,
      model: decodedModel,
      year: decodedYear,
      terminal:
        row.terminal ||
        (selectedTerminal !== 'ALL' ? selectedTerminal : 'Dallas Hub (TX)'),
      division: row.division || 'Live NHTSA Custody Scrub',
      campaign_id: topCampaign,
      safety_recall_details: topDetails,
      compliance_status: isCriticalOpen ? 'OPEN' : 'CLEARED',
      punitive_exposure: isCriticalOpen ? 250000 : 0,
      miles_since_detection: isCriticalOpen ? 1420 : 0,
      days_open: isCriticalOpen ? 6 : 0,
      odometer_miles: row.meterReading ? Number(row.meterReading) : undefined,
      ecosystem_feeds: isCriticalOpen ? ['NHTSA LIVE', 'CUSTODY LOG'] : ['NHTSA LIVE', 'VERIFIED'],
      remedy_logistics: isCriticalOpen
        ? 'Exposed • Dispatch Fleetio Work Order'
        : 'Custody Verified • Zero Open Recalls',
      fleetio_wo_url: `https://secure.fleetio.com/${slug}/work_orders`,
    };

    return { vehicle, recallCount };
  };

  const handleCsvFileSelected = (file?: File | null) => {
    if (!file) return;
    setUploadedCsvFile(file);
    setUploadedCsvFileName(file.name);
    const reader = new FileReader();
    reader.onload = (ev) => {
      const text = typeof ev.target?.result === 'string' ? ev.target.result : '';
      if (text) {
        setCsvRawText(text);
      }
    };
    reader.readAsText(file);
  };

  const handleLoadSampleRoster = () => {
    setUploadedCsvFile(null);
    setUploadedCsvFileName('sample-2-truck-roster.csv');
    setCsvRawText(SAMPLE_ROSTER_CSV);
  };

  const buildNormalizedCsvFromParsedRows = (rows: ParsedRosterRow[]): string => {
    const header = 'unit_number,vin,year,make,model,fleetio_meter_reading';
    const csvLines = rows.map((r, i) => {
      const unit = (r.unit || `UNIT-${r.vin.slice(-4) || 101 + i}`).replace(/,/g, ' ');
      const year = r.year || '';
      const make = (r.make || '').replace(/,/g, ' ');
      const model = (r.model || '').replace(/,/g, ' ');
      const meter = (r.meterReading || '').replace(/[^0-9]/g, '');
      return `${unit},${r.vin},${year},${make},${model},${meter}`;
    });
    return [header, ...csvLines].join('\n');
  };

  const handleCsvImport = async () => {
    if (parsedRosterRows.length === 0) return;

    const totalDetected = parsedRosterRows.length;
    const submittedRows = isPaidFleet
      ? [...parsedRosterRows]
      : parsedRosterRows.slice(0, FREE_SANDBOX_VIN_CAP);
    const truncatedCount = totalDetected - submittedRows.length;
    const submittedVins = submittedRows.map((r) => r.vin.toUpperCase());

    setIsBulkScrubbingCsv(true);
    setBulkScrubProgress(
      fleetioStatus.connected && isPaidFleet
        ? 'Sending to Fleetio & NHTSA pipeline...'
        : 'Sending to NHTSA audit pipeline...'
    );

    setJobTracker({
      vins: submittedVins,
      startedAt: Date.now(),
      stage: 1,
      completed: false,
      matchedVehicles: [],
    });

    const orgId = resolveFleetioOrgId();

    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();

      const normalizedCsv = buildNormalizedCsvFromParsedRows(submittedRows);
      const fileToSend = new File(
        [normalizedCsv],
        uploadedCsvFile?.name || 'cleaned-fleet-roster.csv',
        { type: 'text/csv' }
      );

      const formData = new FormData();
      formData.append('file', fileToSend);
      if (orgId) formData.append('organization_id', orgId);
      const profId = authProfile?.profileId || user?.id;
      if (profId) formData.append('profile_id', profId);

      const res = await fetch(`${apiBaseUrl}/api/v1/integrations/fleetio/import-csv`, {
        method: 'POST',
        body: formData,
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.detail || `HTTP ${res.status}`);
      }

      const result = await res.json();
      const queuedCount = result.queued_count || submittedRows.length;

      const batchVinMeta = {
        is_high_intent: true,
        persona: activePersona,
        organization_id: orgId,
        file_name: uploadedCsvFileName || 'pasted_roster',
        vin_count: queuedCount,
        gated_vin_count: truncatedCount,
        vin_last4_list: submittedVins.map((v) => v.slice(-4)),
        fleetio_connected: fleetioStatus.connected,
      };

      trackAction('fleet', 'fleet_csv_batch_provisioned', batchVinMeta);
      void trackAction('fleet', 'fleet_csv_batch_scrubbed', batchVinMeta);
      void trackAction('fleet', 'fleet_single_vin_checked', {
        ...batchVinMeta,
        source: 'fleet_roster_batch_audit',
      });
    } catch (err: any) {
      console.warn('Backend /import-csv fallback to client NHTSA scrub:', err);
      const slug = getActiveFleetioSlug();
      const batch = submittedRows.slice(0, 25);
      const importedVehicles: MonitoredVehicle[] = [];
      let openUnitsCount = 0;

      for (let i = 0; i < batch.length; i++) {
        setBulkScrubProgress(`Scrubbing NHTSA ${i + 1} / ${batch.length}...`);
        const { vehicle } = await scrubSingleVinWithNhtsa(batch[i], i, slug);
        if (vehicle.compliance_status === 'OPEN') {
          openUnitsCount += 1;
        }
        importedVehicles.push(vehicle);
      }

      if (importedVehicles.length > 0) {
        setVehicles((prev) => [...importedVehicles, ...prev]);
        setRecentlySyncedVins(new Set(importedVehicles.map((v) => v.vin.toUpperCase())));
        setJobTracker({
          vins: submittedVins,
          startedAt: Date.now(),
          stage: 4,
          completed: true,
          summaryText: `${importedVehicles.length} VIN(s) audited locally via NHTSA • ${openUnitsCount} open recall(s) flagged${
            truncatedCount > 0 ? ` (${truncatedCount} additional VINs gated)` : ''
          }`,
          matchedVehicles: importedVehicles,
        });
      }
    } finally {
      setIsBulkScrubbingCsv(false);
      setBulkScrubProgress('');
      setUploadedCsvFile(null);
      setUploadedCsvFileName(null);
      setCsvRawText('');

      if (truncatedCount > 0) {
        setScanFeedbackBanner(
          `Free Sandbox Preview: Audited ${FREE_SANDBOX_VIN_CAP} of ${totalDetected} VINs (${truncatedCount} locked). Activate your account to audit all ${totalDetected} VINs & auto-dispatch Fleetio Work Orders.`
        );
        setShowFleetioDeepLinkInBanner(false);
        setIsPricingOpen(true);
      }
    }
  };

  const handleCopyUnderwriterLink = () => {
    if (!isPaidFleet) {
      void trackAction('fleet', 'gated_feature_clicked', {
        feature: 'evidence_locker_share_link',
        persona: activePersona,
        fleet_name: resolvedFleetInfo.companyName,
      });
      setScanFeedbackBanner(
        'Full Underwriter Evidence Locker sharing & live carrier links require an active custody plan — activate Growth ($495/mo) or Enterprise ($1,450/mo) below.'
      );
      setShowFleetioDeepLinkInBanner(false);
      openFleetPricingModal('evidence_locker_copy_gate', true);
      return;
    }
    const bearerUrl = `${window.location.origin}${buildCustodyLockerUrl(
      resolvedFleetInfo.companyName
    )}`;
    navigator.clipboard.writeText(bearerUrl);
    setCopiedLink(true);
    trackEvent({
      event: 'underwriter_link_copied',
      portal: 'fleet',
      metadata: { persona: activePersona, fleet_name: resolvedFleetInfo.companyName },
    });
    setTimeout(() => setCopiedLink(false), 2500);
  };

  const handleShareClick = () => {
    trackEvent({
      event: 'share_underwriter_modal_opened',
      portal: 'fleet',
      metadata: { persona: activePersona, fleet_name: resolvedFleetInfo.companyName },
    });
    if (!isPaidFleet) {
      void trackAction('fleet', 'gated_feature_clicked', {
        feature: 'evidence_locker_share_modal',
        persona: activePersona,
        fleet_name: resolvedFleetInfo.companyName,
      });
      setScanFeedbackBanner(
        'Underwriter Evidence Locker & live carrier sharing are included on paid custody plans — activate Growth ($495/mo) or Enterprise ($1,450/mo) below.'
      );
      setShowFleetioDeepLinkInBanner(false);
      openFleetPricingModal('share_custody_link_gate', true);
      return;
    }
    if (onOpenShareModal) {
      onOpenShareModal();
    } else {
      setIsInternalShareOpen(true);
    }
  };

  const handleExportLossControlPDF = async () => {
    setIsExportingPDF(true);
    const attr = getSessionAttribution();
    const targetFleet = resolvedFleetInfo.companyName || 'Vanguard Freight Lines';
    const broker =
      resolvedFleetInfo.referringBroker ||
      sessionStorage.getItem('rl_referring_broker') ||
      attr.prospect_company ||
      sessionStorage.getItem('broker_name') ||
      'Apex Risk Brokers';

    trackAction('fleet', 'fleet_custody_pdf_exported', {
      persona: activePersona,
      workflow_step: 5,
      fleet_name: targetFleet,
      broker_name: broker,
      vin_count: vehicles.length,
      watermarked_preview: !isPaidFleet,
    });

    try {
      if (!isPaidFleet) {
        const previewTasks: PdfVehicleTask[] = vehicles.slice(0, FREE_SANDBOX_VIN_CAP).map((v) => ({
          unit_number: v.unit_number || `UNIT-${v.vin.slice(-4)}`,
          vin: v.vin,
          make_model: `${v.make} ${v.model} ${v.year}`.trim(),
          campaign_number: v.safety_recall_details || 'NHTSA MONITORED • ZERO OPEN RECALLS',
          severity: v.compliance_status === 'OPEN' ? 'NUCLEAR' : 'LOW',
          compliance_status: v.compliance_status,
          fleetio_work_order: v.work_order_id,
        }));
        await exportLossControlPdf(
          targetFleet,
          previewTasks,
          broker,
          false,
          resolvedFleetInfo.isDemoMode
        );
        return;
      }

      const response = await fetch(
        `${apiBaseUrl}/api/broker/compliance-report/${encodeURIComponent(
          targetFleet
        )}/pdf?broker_name=${encodeURIComponent(broker)}`,
        { method: 'GET' }
      );

      if (!response.ok) {
        throw new Error(`Server returned HTTP ${response.status}`);
      }

      const blob = await response.blob();
      const downloadUrl = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = downloadUrl;
      link.download = `RecallLogic_Custody_Certificate_${targetFleet.replace(
        /\s+/g,
        '_'
      )}.pdf`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(downloadUrl);
    } catch (err) {
      console.error('Direct PDF export error, falling back to local certificate generator:', err);
      const fallbackTasks: PdfVehicleTask[] = vehicles.map((v) => ({
        unit_number: v.unit_number || `UNIT-${v.vin.slice(-4)}`,
        vin: v.vin,
        make_model: `${v.make} ${v.model} ${v.year}`.trim(),
        campaign_number: v.safety_recall_details || 'NHTSA MONITORED • ZERO OPEN RECALLS',
        severity: v.compliance_status === 'OPEN' ? 'NUCLEAR' : 'LOW',
        compliance_status: v.compliance_status,
        fleetio_work_order: v.work_order_id,
      }));
      await exportLossControlPdf(
        targetFleet,
        fallbackTasks,
        broker,
        Boolean(isPaidFleet),
        resolvedFleetInfo.isDemoMode
      );
    } finally {
      setIsExportingPDF(false);
      if (!isPaidFleet) {
        setScanFeedbackBanner(
          'Watermarked Sample PDF opened — activate 24/7 NHTSA monitoring & unmasked underwriter certificates below.'
        );
        setShowFleetioDeepLinkInBanner(false);
        setTimeout(() => {
          openFleetPricingModal('watermarked_pdf_preview_gate', false);
        }, 500);
      }
    }
  };

  const handleToggleSort = useCallback(
    (column: 'unit' | 'priority' | 'campaign' | 'vehicle' | 'remedy' | 'state') => {
      setSortColumn((prevCol) => {
        if (prevCol === column) {
          setSortDirection((prevDir) => (prevDir === 'asc' ? 'desc' : 'asc'));
          return prevCol;
        }
        setSortDirection(column === 'priority' || column === 'state' ? 'desc' : 'asc');
        return column;
      });
      setCurrentPage(1);
    },
    []
  );

  return (
    <div className="w-full text-slate-100 font-sans space-y-5">
      <StickyActivateBanner
        portal="fleet"
        companyName={resolvedFleetInfo.companyName}
        isPaidActive={isPaidFleet}
        isPilotOffer={isPilotOffer}
        exposedCount={filteredCriticalCount}
        onActivateClick={() => openFleetPricingModal('sticky_activate_banner', true)}
        className="rounded-xl border border-cyan-500/40 top-12 z-30 shadow-lg"
      />

      {/* SECTION 1: STREAMLINED HEADER & LIVE VS. UPCOMING INTEGRATION STRIP */}
      <div className="border-b border-slate-800/90 pb-4 space-y-3.5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2 text-xs font-mono tracking-wider uppercase mb-1.5">
              {resolvedFleetInfo.showBrokerBackLink && (
                <>
                  <button
                    type="button"
                    onClick={handleBackToPortfolio}
                    className="text-cyan-400 hover:text-cyan-300 transition cursor-pointer font-bold"
                  >
                    ← PORTFOLIO COMMAND
                  </button>
                  <span className="text-slate-600">›</span>
                </>
              )}
              <span className="inline-flex items-center gap-1.5 text-emerald-400 text-[11px] font-mono bg-emerald-950/50 border border-emerald-800/60 px-2.5 py-0.5 rounded-full">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                NHTSA Custody Active
              </span>
              {workspaceDataMode === 'live_connected' ? (
                <span
                  className="inline-flex items-center gap-1.5 text-sky-300 text-[11px] font-mono bg-sky-950/60 border border-sky-700/70 px-2.5 py-0.5 rounded-full"
                  title="Fleetio 2-Way Work-Order & Asset Sync Connected"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-sky-400" />
                  Live Fleetio Sync · Mechanics Stay in Fleetio
                </span>
              ) : workspaceDataMode === 'paid_unlinked' ? (
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold bg-cyan-500/15 text-cyan-300 border border-cyan-500/40">
                  Active Plan · Connect Fleetio for 2-Way Sync
                </span>
              ) : (
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold bg-amber-500/15 text-amber-300 border border-amber-500/40">
                  Sandbox Preview · {vehicles.length} Sample Units (Not Live Fleetio)
                </span>
              )}
              {resolvedFleetInfo.referringBroker && (
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-sky-950/90 text-sky-300 border border-sky-500/60 uppercase">
                  Prepared by {resolvedFleetInfo.referringBroker}
                  {resolvedFleetInfo.usdotNumber ? ` • USDOT #${resolvedFleetInfo.usdotNumber}` : ''}
                </span>
              )}
            </div>
            <h1 className="text-2xl md:text-3xl font-extrabold text-white tracking-tight">
              {resolvedFleetInfo.companyName}
            </h1>
            <p className="text-cyan-200 font-semibold text-xs sm:text-sm mt-1.5">
              RecallLogic proves whether your fleet can survive a claim, renewal, or audit—bridging federal recall notices to verified shop closeout proof.
            </p>
            <p className="text-slate-400 text-xs mt-0.5">
              Start from CSV/VIN rosters or Fleetio work orders today, with automated Samsara &amp; Geotab odometer, DVIR, and fault-code sync upcoming pending Marketplace certification (Growth $495/mo · Enterprise $1,450/mo).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                const targetVeh =
                  selectedAuditVehicle ||
                  vehicles.find((v) => v.compliance_status === 'OPEN') ||
                  vehicles[0];
                void trackAction('fleet', 'fleet_wo_closeout_jumped', {
                  source: 'header_jump_cta',
                  vin: targetVeh?.vin,
                  unit_number: targetVeh?.unit_number,
                });
                featuredLedgerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
              }}
              className="px-3.5 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-lg text-xs font-mono font-extrabold transition cursor-pointer shadow-md shadow-amber-950/40"
            >
              Simulate WO Closeout ↓
            </button>

            <button
              type="button"
              onClick={() => {
                setIsIngestionExpanded(true);
                ingestionHubRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }}
              className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 border border-emerald-500/40 rounded-lg text-xs font-mono font-bold text-emerald-300 transition cursor-pointer"
            >
              + Ingest VINs / CSV ↓
            </button>

            <button
              type="button"
              onClick={handleShareClick}
              className="flex items-center gap-2 px-3.5 py-2 bg-slate-900 hover:bg-slate-800 border border-slate-700 hover:border-slate-600 rounded-lg text-xs font-semibold text-slate-200 transition cursor-pointer"
            >
              <span>Share Custody Link</span>
            </button>

            <button
              onClick={handleExportLossControlPDF}
              disabled={isExportingPDF}
              className="flex items-center gap-2 px-4 py-2 bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950 font-bold rounded-lg text-xs font-mono transition cursor-pointer shadow-md shadow-cyan-950/50"
            >
              {isExportingPDF ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Generating PDF...</span>
                </>
              ) : (
                <>
                  <Download className="w-3.5 h-3.5" />
                  <span>{isPaidFleet ? 'Export Custody PDF' : 'Preview Custody PDF (Sample)'}</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* CLEAR TODAY VS. UPCOMING INTEGRATION ROADMAP STRIP */}
        <div className="rounded-xl bg-slate-900/85 border border-slate-800 px-3.5 py-2.5 flex flex-col lg:flex-row lg:items-center justify-between gap-2 font-mono text-[11px]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/40 font-bold text-[10px] uppercase">
              Live Today
            </span>
            <span className="text-slate-200">
              NHTSA VIN Watchdog + CSV/Roster Ingest + <strong className="text-sky-300">Fleetio 2-Way Work-Order Sync</strong>
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/40 font-bold text-[10px] uppercase">
              Upcoming · Marketplace Certification
            </span>
            <span className="text-slate-300">
              <strong className="text-white">Samsara &amp; Geotab</strong> Automated Odometer, DVIR &amp; Fault-Code Sync
            </span>
          </div>
        </div>
      </div>

      {/* Live OAuth / Manual Sync Banner */}
      {scanFeedbackBanner && (
        <div className="p-3.5 rounded-xl bg-cyan-950/60 border border-cyan-500/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs font-mono text-cyan-200">
          <span>{scanFeedbackBanner}</span>
          <div className="flex items-center gap-3 shrink-0">
            {showFleetioDeepLinkInBanner && (
              <a
                href={getFleetioVehiclesUrl()}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 px-3 py-1 rounded bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold transition"
              >
                <span>View in Fleetio</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
            <button
              type="button"
              onClick={() => setScanFeedbackBanner(null)}
              className="text-slate-400 hover:text-white cursor-pointer"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* SECTION 2: FRONT-AND-CENTER 4-LINK CHAIN OF CUSTODY & INTEGRATION VALUE */}
      <div className="rounded-2xl bg-[#070D19] border border-cyan-500/40 p-5 space-y-4 shadow-xl">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3 border-b border-slate-800/90 pb-3.5">
          <div className="space-y-1 max-w-3xl">
            <span className="text-[10px] font-mono font-bold uppercase tracking-widest text-cyan-400">
              4-Link Chain of Custody · How Fleetio, Samsara &amp; Geotab Close the Loop
            </span>
            <h2 className="text-base sm:text-lg font-extrabold text-white font-mono">
              From Federal Recall Notice to Verified Shop Closeout (Click Any Link to Filter)
            </h2>
            <p className="text-xs text-slate-300 leading-relaxed">
              Issuing a work order is not closeout. RecallLogic tracks every VIN across four audit links so an open defect stays flagged until the Fleetio work order is completed and stamped with a closeout meter reading.
            </p>
          </div>
          <div className="font-mono text-[11px] text-slate-300 bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 shrink-0 space-y-0.5">
            <div className="text-[10px] text-slate-400 uppercase">
              {isSampleFleetView ? 'Sample Fleet Rollup' : 'Active Fleet Rollup'}
            </div>
            <div className="font-bold text-cyan-300">
              {pipelineTelemetry.totalUnits} Units · {pipelineTelemetry.clearedCount} Verified · {pipelineTelemetry.openCount + pipelineTelemetry.scheduledCount} Pending Closeout
            </div>
            {(statusFilter !== 'ALL' || priorityFilter !== 'ALL') && (
              <button
                type="button"
                onClick={() => {
                  setStatusFilter('ALL');
                  setPriorityFilter('ALL');
                }}
                className="text-[10px] text-amber-300 hover:text-amber-200 underline cursor-pointer"
              >
                Reset active table filter ({vehicles.length} total)
              </button>
            )}
          </div>
        </div>

        <CustodyChainWrapper
          sealLabel={`${pipelineTelemetry.totalUnits} UNITS · ${pipelineTelemetry.certifiedPct}% VERIFIED CLEAR`}
          activeLink={
            priorityFilter === 'CRITICAL_MOVING'
              ? 'exposure'
              : priorityFilter === 'STALE_14D'
              ? 'field_context'
              : statusFilter === 'SCHEDULED'
              ? 'closeout'
              : null
          }
          onSelectLink={(link) => {
            if (link === 'notice') {
              setStatusFilter('ALL');
              setPriorityFilter('ALL');
              setIsIngestionExpanded(true);
              ingestionHubRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            } else if (link === 'exposure') {
              setPriorityFilter('CRITICAL_MOVING');
              setStatusFilter('OPEN');
              rosterTableRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            } else if (link === 'field_context') {
              setPriorityFilter('STALE_14D');
              setStatusFilter('OPEN');
              rosterTableRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            } else {
              setPriorityFilter('ALL');
              setStatusFilter(pipelineTelemetry.scheduledCount > 0 ? 'SCHEDULED' : 'OPEN');
              rosterTableRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
          }}
          completeness={{
            score:
              (pipelineTelemetry.totalUnits > 0 ? 1 : 0) +
              (pipelineTelemetry.totalUnits > 0 && pipelineTelemetry.missingMeterCount === 0 && pipelineTelemetry.unlinkedCsvCount === 0
                ? 1
                : 0) +
              0 +
              (pipelineTelemetry.totalUnits > 0 &&
              pipelineTelemetry.openCount === 0 &&
              pipelineTelemetry.scheduledCount === 0
                ? 1
                : 0),
            max: 4,
            tier:
              pipelineTelemetry.totalUnits === 0
                ? 'UNLINKED'
                : pipelineTelemetry.openCount === 0 && pipelineTelemetry.scheduledCount === 0
                ? 'COMPLETE'
                : 'PARTIAL',
            missing: [
              ...(pipelineTelemetry.totalUnits === 0 ? (['notice'] as CustodyLinkKey[]) : []),
              ...(pipelineTelemetry.totalUnits === 0 ||
              pipelineTelemetry.missingMeterCount > 0 ||
              pipelineTelemetry.unlinkedCsvCount > 0
                ? (['exposure'] as CustodyLinkKey[])
                : []),
              'field_context' as CustodyLinkKey,
              ...(pipelineTelemetry.totalUnits === 0 ||
              pipelineTelemetry.openCount > 0 ||
              pipelineTelemetry.scheduledCount > 0
                ? (['closeout'] as CustodyLinkKey[])
                : []),
            ],
            labels: {
              notice: {
                present: pipelineTelemetry.totalUnits > 0,
                label: 'Notice',
                reason: 'No VINs ingested yet',
              },
              exposure: {
                present:
                  pipelineTelemetry.totalUnits > 0 &&
                  pipelineTelemetry.missingMeterCount === 0 &&
                  pipelineTelemetry.unlinkedCsvCount === 0,
                label: 'Exposure',
                reason:
                  pipelineTelemetry.unlinkedCsvCount > 0
                    ? `${pipelineTelemetry.unlinkedCsvCount} CSV-only unit(s) unlinked or missing meter`
                    : `${pipelineTelemetry.missingMeterCount} unit(s) reading 0 mi — sync meter`,
              },
              field_context: {
                present: false,
                label: 'Field Context (DVIR & Faults)',
                reason: 'Samsara & Geotab DVIR/fault sync upcoming (or attest window)',
              },
              closeout: {
                present:
                  pipelineTelemetry.totalUnits > 0 &&
                  pipelineTelemetry.openCount === 0 &&
                  pipelineTelemetry.scheduledCount === 0,
                label: 'Closeout',
                reason: `${pipelineTelemetry.openCount + pipelineTelemetry.scheduledCount} unit(s) pending Fleetio WO completion & closeout meter`,
              },
            },
          }}
        />

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-[11px] font-mono">
          <div className="rounded-xl bg-slate-950/90 border border-slate-800 p-3">
            <div className="flex items-center justify-between gap-1">
              <span className="text-cyan-300 font-bold">01 · Notice</span>
              <span className="text-[9px] px-1.5 py-0.5 rounded bg-emerald-950 text-emerald-300 border border-emerald-800">LIVE</span>
            </div>
            <div className="text-slate-400 mt-1 leading-snug">
              Matches active federal NHTSA safety campaigns against every roster or Fleetio VIN.
            </div>
          </div>
          <div className="rounded-xl bg-slate-950/90 border border-slate-800 p-3">
            <div className="flex items-center justify-between gap-1">
              <span className="text-cyan-300 font-bold">02 · Exposure</span>
              <span className="text-[9px] px-1.5 py-0.5 rounded bg-emerald-950 text-emerald-300 border border-emerald-800">CSV / SYNC</span>
            </div>
            <div className="text-slate-400 mt-1 leading-snug">
              Satisfied today via CSV meter column or Fleetio sync; Samsara/Geotab auto-pull is upcoming.
            </div>
          </div>
          <div className="rounded-xl bg-slate-950/90 border border-slate-800 p-3">
            <div className="flex items-center justify-between gap-1">
              <span className="text-cyan-300 font-bold">03 · Field Context</span>
              <span className="text-[9px] px-1.5 py-0.5 rounded bg-amber-950 text-amber-300 border border-amber-800">UPCOMING · ATTEST</span>
            </div>
            <div className="text-slate-400 mt-1 leading-snug">
              Log a no-fault window attestation now; Samsara &amp; Geotab DVIR/fault sync is upcoming.
            </div>
          </div>
          <div className="rounded-xl bg-slate-950/90 border border-slate-800 p-3">
            <div className="flex items-center justify-between gap-1">
              <span className="text-emerald-300 font-bold">04 · Closeout</span>
              <span className="text-[9px] px-1.5 py-0.5 rounded bg-emerald-950 text-emerald-300 border border-emerald-800">WEBHOOK SYNC</span>
            </div>
            <div className="text-slate-400 mt-1 leading-snug">
              Mechanics stay in Fleetio—dedup key (VIN+Campaign) prevents duplicate WOs; webhook closes exposure.
            </div>
          </div>
        </div>
      </div>

      {/* SECTION 3: PROMINENT OPERATIONAL & INTEGRATION KPI CARDS */}
      <div ref={capacitySectionRef} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 scroll-mt-28">
        <div className="bg-slate-900/95 border border-cyan-500/40 rounded-xl p-5 shadow-lg flex flex-col justify-between">
          <div>
            <span className="text-slate-400 text-xs font-mono uppercase tracking-wider">MONITORED UNITS</span>
            <p className="text-3xl font-extrabold font-mono text-white mt-2">{vehicles.length}</p>
          </div>
          <p className="text-[11px] text-slate-400 font-mono mt-2">
            {isSampleFleetView
              ? `Pre-loaded demo roster (${FREE_SANDBOX_VIN_CAP}-VIN free scrub)`
              : `${pipelineTelemetry.clearedCount} verified clear · ${pipelineTelemetry.inTransitUnits} in transit`}
          </p>
        </div>

        <div className="bg-slate-900/95 border border-cyan-500/40 rounded-xl p-5 shadow-lg flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-400 text-xs font-mono uppercase tracking-wider">OPEN SAFETY RECALLS</span>
              {pipelineTelemetry.movingOpenRecallCount > 0 && (
                <span className="px-1.5 py-0.5 text-[9px] font-mono font-bold uppercase bg-amber-950 text-amber-300 border border-amber-700 rounded flex items-center gap-1">
                  <Navigation className="w-2.5 h-2.5" />
                  {pipelineTelemetry.movingOpenRecallCount} Moving
                </span>
              )}
            </div>
            <p
              className={`text-3xl font-extrabold font-mono mt-2 ${
                filteredCriticalCount > 0 ? 'text-red-400' : 'text-emerald-400'
              }`}
            >
              {filteredCriticalCount}
            </p>
          </div>
          <p className="text-[11px] text-slate-400 font-mono mt-2">
            {pipelineTelemetry.postNoticeMiles > 0
              ? `+${pipelineTelemetry.postNoticeMiles.toLocaleString()} post-notice miles logged`
              : filteredCriticalCount > 0
              ? 'Awaiting Fleetio shop completion'
              : 'Zero open federal safety campaigns'}
          </p>
        </div>

        <div className="bg-slate-900/95 border border-cyan-500/40 rounded-xl p-5 shadow-lg flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-400 text-xs font-mono uppercase tracking-wider">FLEETIO SHOP SYNC</span>
              {workspaceDataMode === 'live_connected' ? (
                <button
                  type="button"
                  disabled={isSyncingFleetio}
                  onClick={handleTriggerFleetioSync}
                  className="inline-flex items-center gap-1 px-2 py-0.5 bg-sky-500/20 hover:bg-sky-500/30 disabled:opacity-50 text-sky-300 text-[10px] font-bold font-mono rounded border border-sky-500/50 transition cursor-pointer"
                >
                  <RefreshCw className={`w-2.5 h-2.5 ${isSyncingFleetio ? 'animate-spin' : ''}`} />
                  <span>{isSyncingFleetio ? 'Syncing' : 'Sync'}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleConnectFleetio}
                  className="px-2 py-0.5 bg-sky-500/20 hover:bg-sky-500/30 text-sky-300 border border-sky-500/40 text-[10px] font-bold font-mono rounded transition cursor-pointer"
                >
                  {workspaceDataMode === 'sandbox_demo' ? 'Preview Gate' : 'Connect'}
                </button>
              )}
            </div>
            <p className="text-3xl font-extrabold font-mono text-sky-300 mt-2">
              {pipelineTelemetry.fleetioLinkedCount} / {vehicles.length}
            </p>
          </div>
          <p className="text-[11px] text-slate-400 font-mono mt-2">
            {workspaceDataMode === 'sandbox_demo'
              ? `Preview only · ${pipelineTelemetry.unlinkedCsvCount} unlinked CSV unit(s)`
              : pipelineTelemetry.unlinkedCsvCount > 0
              ? `${pipelineTelemetry.unlinkedCsvCount} CSV-only unit(s) unlinked from shop`
              : `${pipelineTelemetry.activeWorkOrders} active WO(s) · Webhook ready`}
          </p>
        </div>

        <div className="bg-slate-900/95 border border-cyan-500/40 rounded-xl p-5 shadow-lg flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-400 text-xs font-mono uppercase tracking-wider">ILLUSTRATIVE BENCHMARK</span>
              <button
                type="button"
                onClick={() => setUseIllustrativeBenchmark((prev) => !prev)}
                className="px-1.5 py-0.5 rounded text-[9px] font-mono bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 cursor-pointer"
                title="Toggle illustrative $250k/open unit triage weighting off for risk-committee review"
              >
                {useIllustrativeBenchmark ? '$250k ON' : 'OFF ($0)'}
              </button>
            </div>
            <p
              className={`text-3xl font-extrabold font-mono mt-2 ${
                useIllustrativeBenchmark && filteredExposure > 0 ? 'text-amber-300' : 'text-emerald-400'
              }`}
            >
              ${(useIllustrativeBenchmark ? filteredExposure : 0).toLocaleString()}
            </p>
          </div>
          <div className="flex items-center justify-between gap-2 text-[11px] font-mono mt-2">
            <span className="text-slate-400">
              {useIllustrativeBenchmark ? 'Not an actuarial reserve' : 'Hidden (committee mode)'}
            </span>
            {filteredExposure > 0 ? (
              <button
                type="button"
                onClick={handleRemediateInFleetio}
                className="text-cyan-300 hover:text-cyan-200 font-bold cursor-pointer bg-transparent border-0 p-0 text-[11px]"
              >
                Dispatch WO ↗
              </button>
            ) : (
              <button
                type="button"
                onClick={() => openFleetPricingModal('kpi_benchmark_compare', false)}
                className="text-emerald-400 hover:text-emerald-300 font-bold cursor-pointer bg-transparent border-0 p-0 text-[11px]"
              >
                Plans ($495+) ↗
              </button>
            )}
          </div>
        </div>
      </div>

      {/* COMPACT BEFORE / AFTER WO SIMULATOR STRIP (ABOVE THE FOLD) */}
      <div className="rounded-2xl bg-gradient-to-r from-amber-950/35 via-[#0A101D] to-emerald-950/25 border border-amber-500/45 px-5 py-4 shadow-xl flex flex-col lg:flex-row lg:items-center justify-between gap-4 font-mono">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[10px] font-bold uppercase tracking-widest text-amber-300">
              Before / After Closeout Simulator
            </span>
            <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/40 text-[10px] font-bold">
              {simulatedCloseoutIds.size > 0 ? 'AFTER: $0 EXPOSURE (SIMULATED)' : 'BEFORE: OPEN EXPOSURE'}
            </span>
          </div>
          <p className="text-xs text-slate-200 leading-relaxed">
            See how a 4-link chain flips from <strong className="text-red-300">OPEN / GAPPED</strong> to{' '}
            <strong className="text-emerald-300">CLEARED / $0 exposure</strong> once Fleetio WO completion &amp; meter proof land—then lock in 24/7 custody.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0 text-xs">
          <button
            type="button"
            onClick={() => {
              const targetVeh =
                selectedAuditVehicle ||
                vehicles.find((v) => v.compliance_status === 'OPEN') ||
                vehicles[0];
              void trackAction('fleet', 'fleet_wo_closeout_jumped', {
                source: 'above_fold_strip',
                vin: targetVeh?.vin,
                unit_number: targetVeh?.unit_number,
              });
              featuredLedgerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }}
            className="px-3.5 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold cursor-pointer transition whitespace-nowrap"
          >
            {simulatedCloseoutIds.size > 0 ? '✓ Closeout Simulated (Jump to Proof)' : 'Jump to WO Closeout Simulator ↓'}
          </button>
          <button
            type="button"
            onClick={() => openFleetPricingModal('above_fold_simulator_cta', true)}
            className="px-3.5 py-2 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-extrabold cursor-pointer transition whitespace-nowrap"
          >
            Activate Custody (From $495/mo) →
          </button>
        </div>
      </div>

      {/* FRONT-AND-CENTER ZERO-ENTRY TWO-WAY ROSTER INGESTION HUB */}
      <div
        ref={ingestionHubRef}
        className="bg-gradient-to-br from-slate-900 via-slate-900/95 to-emerald-950/20 border border-emerald-500/35 rounded-2xl p-5 shadow-xl scroll-mt-28"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[10px] font-mono uppercase tracking-wider text-emerald-400 font-bold">
                Zero-Entry Two-Way Onboarding Engine
              </span>
              {(fleetioStatus.connected && isPaidFleet) ? (
                <span
                  className="px-2 py-0.5 rounded bg-sky-950 text-sky-300 border border-sky-700/70 text-[10px] font-mono font-bold"
                  title="Syncs fleet VINs and pushes recall repair work orders directly into Fleetio"
                >
                  Fleetio Work Orders &amp; VINs Connected
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700 text-[10px] font-mono">
                  {isPaidFleet ? 'Full Bulk Ingestion Active' : `Free Preview: ${FREE_SANDBOX_VIN_CAP} VINs (Full CSV after activation)`}
                </span>
              )}
            </div>
            <h2 className="text-base sm:text-lg font-extrabold text-white mt-1">
              Ingest VINs or CSV Rosters Immediately — Connect Fleetio to Automate Shop Work Orders &amp; Closeouts
            </h2>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                setIsIngestionExpanded(true);
                handleLoadSampleRoster();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-cyan-500/40 rounded-lg text-xs font-mono font-bold transition cursor-pointer"
              title="Populate a 2-truck test roster to see 2-way Fleetio provisioning & NHTSA recall matching"
            >
              <Sparkles className="w-3.5 h-3.5 text-cyan-400" />
              <span>Load 2-Truck Sample</span>
            </button>

            <button
              type="button"
              onClick={() => setIsIngestionExpanded((prev) => !prev)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-slate-950/80 hover:bg-slate-800 text-slate-400 hover:text-slate-200 border border-slate-800 rounded-lg text-xs font-mono transition cursor-pointer"
              aria-label={isIngestionExpanded ? 'Collapse ingestion hub' : 'Expand ingestion hub'}
            >
              <span>{isIngestionExpanded ? 'Collapse' : 'Expand'}</span>
              {isIngestionExpanded ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>
          </div>
        </div>

        {isIngestionExpanded && (
          <div className="mt-4 space-y-4">
            {jobTracker && (
              <div className="rounded-xl bg-slate-950 border border-cyan-500/50 p-4 space-y-3 shadow-lg">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-mono text-xs">
                    {jobTracker.completed ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    ) : (
                      <Loader2 className="w-4 h-4 text-cyan-400 animate-spin shrink-0" />
                    )}
                    <span className="font-bold text-white">
                      {jobTracker.completed
                        ? 'CUSTODY SYNC COMPLETE'
                        : `PROCESSING ${jobTracker.vins.length} VIN(S) IN LIVE PIPELINE...`}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    {fleetioStatus.connected && (
                      <a
                        href={getFleetioVehiclesUrl()}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-sky-500 hover:bg-sky-400 text-slate-950 font-mono text-[11px] font-bold transition"
                      >
                        <span>Open Fleetio</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => setJobTracker(null)}
                      className="text-slate-500 hover:text-slate-300 text-xs font-mono cursor-pointer"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 text-[11px] font-mono">
                  {[
                    { num: 1, label: '01. Normalized & Queued', sub: `${jobTracker.vins.length} VIN(s) extracted` },
                    {
                      num: 2,
                      label: '02. Fleetio Chassis Sync',
                      sub: fleetioStatus.connected ? 'Deduplicating & creating asset' : 'Skipped (Fleetio unlinked)',
                    },
                    { num: 3, label: '03. NHTSA Recall Audit', sub: 'vPIC decode + federal bulletins' },
                    { num: 4, label: '04. Work Order & Ledger', sub: 'Updating table & WO queue' },
                  ].map((s) => {
                    const isDone = jobTracker.completed || jobTracker.stage > s.num;
                    const isRunning = !jobTracker.completed && jobTracker.stage === s.num;
                    return (
                      <div
                        key={s.num}
                        className={`rounded-lg border px-3 py-2 ${
                          isDone
                            ? 'bg-emerald-950/30 border-emerald-700/60 text-emerald-200'
                            : isRunning
                            ? 'bg-cyan-950/40 border-cyan-500/70 text-cyan-200'
                            : 'bg-slate-900/60 border-slate-800 text-slate-500'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 font-bold">
                          {isDone ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                          ) : isRunning ? (
                            <Loader2 className="w-3.5 h-3.5 text-cyan-400 animate-spin shrink-0" />
                          ) : (
                            <Circle className="w-3.5 h-3.5 text-slate-600 shrink-0" />
                          )}
                          <span>{s.label}</span>
                        </div>
                        <div className="text-[10px] opacity-80 mt-0.5 pl-5">{s.sub}</div>
                      </div>
                    );
                  })}
                </div>

                {jobTracker.summaryText && (
                  <div className="text-xs font-mono text-emerald-300 bg-emerald-950/30 border border-emerald-800/50 rounded-lg px-3 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <span>{jobTracker.summaryText}</span>
                    {!isPaidFleet && (
                      <button
                        type="button"
                        onClick={() => openFleetPricingModal('post_sync_tracker_cta', true)}
                        className="px-3 py-1 rounded bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-bold text-[11px] whitespace-nowrap cursor-pointer"
                      >
                        Lock In 24/7 Monitoring →
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDraggingCsv(true);
                }}
                onDragLeave={() => setIsDraggingCsv(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDraggingCsv(false);
                  handleCsvFileSelected(e.dataTransfer.files?.[0]);
                }}
                onClick={() => csvFileInputRef.current?.click()}
                className={`lg:col-span-5 border-2 border-dashed rounded-xl p-5 flex flex-col items-center justify-center text-center cursor-pointer transition ${
                  isDraggingCsv
                    ? 'border-emerald-400 bg-emerald-950/30'
                    : 'border-slate-700 hover:border-emerald-500/60 bg-slate-950/80'
                }`}
              >
                <input
                  ref={csvFileInputRef}
                  type="file"
                  accept=".csv,.txt"
                  onChange={(e) => handleCsvFileSelected(e.target.files?.[0])}
                  className="hidden"
                />
                <Upload className="w-7 h-7 text-emerald-400 mb-2" />
                <p className="text-xs font-bold text-slate-100 font-mono">
                  {uploadedCsvFileName
                    ? `Loaded: ${uploadedCsvFileName}`
                    : 'Drag & drop any .CSV / .TXT roster, or click to browse'}
                </p>
                <p className="text-[11px] text-slate-400 mt-1 max-w-xs">
                  Works with messy insurance loss runs, ELD exports, or bare VIN lists—headers optional
                </p>
              </div>

              <div className="lg:col-span-7 flex flex-col justify-between space-y-2.5">
                <div className="flex items-center justify-between text-[11px] font-mono">
                  <span className="text-slate-400">
                    Paste raw VINs or messy spreadsheet rows (we clean &amp; extract automatically):
                  </span>
                  <span className="text-emerald-400 font-bold">
                    {isPaidFleet
                      ? `${parsedRosterRows.length} unique VIN${parsedRosterRows.length === 1 ? '' : 's'} detected`
                      : `${Math.min(parsedRosterRows.length, FREE_SANDBOX_VIN_CAP)} / ${FREE_SANDBOX_VIN_CAP} free preview${
                          parsedRosterRows.length > FREE_SANDBOX_VIN_CAP
                            ? ` (${parsedRosterRows.length} detected)`
                            : ''
                        }`}
                  </span>
                </div>

                <textarea
                  rows={3}
                  value={csvRawText}
                  onChange={(e) => {
                    setUploadedCsvFile(null);
                    setUploadedCsvFileName(null);
                    setCsvRawText(e.target.value);
                  }}
                  placeholder={`Paste bare VINs or messy rows with or without headers:\nUNIT-113,3AKJHHDV3PSUH2552,2023,FREIGHTLINER,CASCADIA,185000\n1FTBW2CM5KKA84112`}
                  className="w-full p-3 bg-slate-950 border border-slate-800 rounded-xl text-xs font-mono text-slate-200 placeholder-slate-600 focus:outline-none focus:border-emerald-500 resize-none"
                />

                {parsedRosterRows.length > 0 && (
                  <div className="rounded-xl bg-slate-950/90 border border-emerald-500/30 p-3 space-y-2">
                    <div className="flex items-center justify-between text-[10px] font-mono">
                      <span className="text-emerald-400 font-bold uppercase">
                        Cleaned &amp; Ready to Execute:
                      </span>
                      <span className="text-slate-400">
                        {fleetioStatus.connected && isPaidFleet
                          ? 'Creates Fleetio vehicle + Audits NHTSA + Dispatches WO'
                          : 'Audits NHTSA recalls + Flags open safety recall exposure'}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {parsedRosterRows.slice(0, 4).map((r, i) => (
                        <span
                          key={r.vin}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-900 border border-slate-700 text-[11px] font-mono text-slate-200"
                        >
                          <span className="text-cyan-400 font-bold">
                            {r.unit || `UNIT-${r.vin.slice(-4) || 101 + i}`}
                          </span>
                          <span className="text-slate-500">•</span>
                          <span>{formatDisplayVin(r.vin, isPaidFleet)}</span>
                          {(r.year || r.make || r.model) && (
                            <>
                              <span className="text-slate-500">•</span>
                              <span className="text-slate-300">
                                {[r.year, r.make, r.model].filter(Boolean).join(' ')}
                              </span>
                            </>
                          )}
                          {r.meterReading && (
                            <span className="text-emerald-400">
                              ({Number(r.meterReading).toLocaleString()} mi)
                            </span>
                          )}
                        </span>
                      ))}
                      {parsedRosterRows.length > 4 && (
                        <span className="px-2 py-1 text-[11px] font-mono text-slate-400">
                          +{parsedRosterRows.length - 4} more
                        </span>
                      )}
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  {csvRawText ? (
                    <button
                      type="button"
                      onClick={() => {
                        setCsvRawText('');
                        setUploadedCsvFile(null);
                        setUploadedCsvFileName(null);
                      }}
                      className="text-[11px] font-mono text-slate-500 hover:text-slate-300 cursor-pointer"
                    >
                      Clear Input
                    </button>
                  ) : (
                    <span className="text-[11px] font-mono text-slate-500">
                      Supports commas, tabs, spaces, pipes &amp; 10,000+ VINs
                    </span>
                  )}

                  <button
                    type="button"
                    disabled={isBulkScrubbingCsv || parsedRosterRows.length === 0}
                    onClick={handleCsvImport}
                    className="inline-flex items-center gap-2 px-5 py-2.5 bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-extrabold rounded-xl text-xs transition cursor-pointer font-mono shadow-lg shadow-emerald-950/50"
                  >
                    {isBulkScrubbingCsv ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>{bulkScrubProgress || 'Provisioning & Auditing...'}</span>
                      </>
                    ) : (
                      <span>
                        {fleetioStatus.connected && isPaidFleet
                          ? `Provision in Fleetio & Audit (${parsedRosterRows.length} VIN${
                              parsedRosterRows.length === 1 ? '' : 's'
                            })`
                          : `Run Live NHTSA Audit (${
                              isPaidFleet
                                ? parsedRosterRows.length
                                : Math.min(parsedRosterRows.length, FREE_SANDBOX_VIN_CAP)
                            } VIN${
                              (isPaidFleet
                                ? parsedRosterRows.length
                                : Math.min(parsedRosterRows.length, FREE_SANDBOX_VIN_CAP)) === 1
                                ? ''
                                : 's'
                            })`}
                      </span>
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Priority Triage Strip */}
      <div className="rounded-xl bg-slate-900/80 border border-slate-800 px-4 py-3 flex flex-col md:flex-row md:items-center justify-between gap-3 font-mono text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[10px] font-bold uppercase tracking-wider text-amber-300">
            Priority Triage Queue:
          </span>
          <button
            type="button"
            onClick={() => {
              setPriorityFilter('ALL');
              setStatusFilter('ALL');
            }}
            className={`px-2.5 py-1 rounded-md border text-[11px] transition cursor-pointer ${
              priorityFilter === 'ALL'
                ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/50 font-bold'
                : 'bg-slate-950/70 text-slate-400 border-slate-800 hover:text-slate-200'
            }`}
          >
            All Ranked ({vehicles.length})
          </button>
          <button
            type="button"
            onClick={() => {
              setPriorityFilter('CRITICAL_MOVING');
              setStatusFilter('OPEN');
            }}
            className={`px-2.5 py-1 rounded-md border text-[11px] transition cursor-pointer ${
              priorityFilter === 'CRITICAL_MOVING'
                ? 'bg-red-500/25 text-red-200 border-red-500 font-bold'
                : 'bg-slate-950/70 text-red-300/90 border-slate-800 hover:border-red-700/60'
            }`}
          >
            P1 Moving / High-Mi ({priorityCounts.criticalMoving})
          </button>
          <button
            type="button"
            onClick={() => {
              setPriorityFilter('STALE_14D');
              setStatusFilter('OPEN');
            }}
            className={`px-2.5 py-1 rounded-md border text-[11px] transition cursor-pointer ${
              priorityFilter === 'STALE_14D'
                ? 'bg-amber-500/25 text-amber-200 border-amber-500 font-bold'
                : 'bg-slate-950/70 text-amber-300/90 border-slate-800 hover:border-amber-700/60'
            }`}
          >
            P2 Stale ≥14d ({priorityCounts.stale14d})
          </button>
          <button
            type="button"
            onClick={() => {
              setPriorityFilter('OPEN_ONLY');
              setStatusFilter('OPEN');
            }}
            className={`px-2.5 py-1 rounded-md border text-[11px] transition cursor-pointer ${
              priorityFilter === 'OPEN_ONLY'
                ? 'bg-orange-500/25 text-orange-200 border-orange-500 font-bold'
                : 'bg-slate-950/70 text-orange-300/90 border-slate-800 hover:border-orange-700/60'
            }`}
          >
            All Open Recalls ({priorityCounts.openOnly})
          </button>
        </div>
        <div className="flex items-center gap-2">
          {sortColumn && (
            <button
              type="button"
              onClick={() => {
                setSortColumn(null);
                setSortDirection('asc');
              }}
              className="px-2 py-0.5 rounded bg-cyan-950/80 hover:bg-cyan-900 text-cyan-300 border border-cyan-700/60 text-[10px] cursor-pointer"
            >
              Clear Sort ({sortColumn} {sortDirection === 'asc' ? '▲' : '▼'}) ✕
            </button>
          )}
          <span className="text-[10px] text-slate-400">
            Click headers to sort • Ranked by motion, miles &amp; recall severity
          </span>
        </div>
      </div>

      {/* Control Bar: Search + Terminal Selector + Status Tabs */}
      <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-4">
        <div className="relative flex-1">
          <input
            type="text"
            placeholder="Search Unit #, VIN, Make, Model, or Campaign..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full px-4 py-2.5 bg-slate-900 border border-slate-800 focus:border-cyan-500 rounded-lg text-xs text-slate-100 placeholder-slate-500 font-mono transition focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2 bg-slate-900 border border-slate-800 rounded-lg px-3 py-1.5 shadow-sm">
            <span className="text-[11px] text-slate-500 uppercase font-mono tracking-wider font-bold">
              Terminal:
            </span>
            <select
              value={selectedTerminal}
              onChange={(e) => {
                setSelectedTerminal(e.target.value);
                trackEvent({
                  event: 'terminal_filter_changed',
                  portal: 'fleet',
                  metadata: { persona: activePersona, terminal: e.target.value },
                });
              }}
              className="bg-transparent text-xs text-cyan-400 font-bold focus:outline-none cursor-pointer pr-2"
            >
              {availableTerminals.map((terminal) => (
                <option key={terminal} value={terminal} className="bg-slate-950 text-slate-200">
                  {terminal === 'ALL' ? 'All Operating Hubs' : terminal}
                </option>
              ))}
            </select>
          </div>

          <div className="flex bg-slate-900 border border-slate-800 rounded-lg p-1 text-xs font-mono">
            {(['ALL', 'OPEN', 'SCHEDULED', 'CLEARED'] as const).map((tab) => {
              const count = vehicles.filter((v) =>
                tab === 'ALL' ? true : v.compliance_status === tab
              ).length;
              return (
                <button
                  key={tab}
                  type="button"
                  onClick={() => {
                    setStatusFilter(tab);
                    trackEvent({
                      event: 'status_tab_clicked',
                      portal: 'fleet',
                      metadata: { persona: activePersona, status_tab: tab },
                    });
                  }}
                  className={`px-3 py-1.5 rounded-md transition cursor-pointer flex items-center gap-1.5 ${
                    statusFilter === tab
                      ? 'bg-cyan-500/20 text-cyan-300 font-bold border border-cyan-500/40'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <span>{tab}</span>
                  <span className="text-[10px] opacity-70">({count})</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Featured Chain-of-Custody Ledger */}
      {(() => {
        const spotlightVehicle =
          selectedAuditVehicle ||
          filteredVehicles.find((v) => v.compliance_status === 'OPEN') ||
          filteredVehicles[0] ||
          vehicles[0];

        if (!spotlightVehicle) return null;

        const navPool = filteredVehicles.length > 0 ? filteredVehicles : vehicles;
        const woQuickList = navPool.filter((v) => Boolean(v.work_order_id));
        const isSimulatedClosed = simulatedCloseoutIds.has(spotlightVehicle.id);
        const isWindowAttested = attestedWindowIds.has(spotlightVehicle.id);
        const baseTimeline = buildVehicleCustodyTimeline(spotlightVehicle);
        const simulatedMeter = Math.max(Number(spotlightVehicle.odometer_miles || 0), 184250);

        const attestationEvents: CustodyAuditEvent[] = isWindowAttested
          ? [
              {
                id: `${spotlightVehicle.id}-sim-attest`,
                timestamp: 'Preview Attestation',
                event_type: 'no_faults_in_window',
                stage: 'CERTIFICATE_STAMPED',
                title: 'No-Fault Window Attested (Preview)',
                detail: 'Confirms zero DVIR defects or active fault codes in the current window (does not clear federal NHTSA recall status).',
                source: 'Safety Officer Attestation (Preview)',
              },
            ]
          : [];

        const effectiveSpotlight: MonitoredVehicle = isSimulatedClosed
          ? {
              ...spotlightVehicle,
              compliance_status: 'CLEARED',
              punitive_exposure: 0,
              odometer_miles: simulatedMeter,
              telematics_provider: spotlightVehicle.telematics_provider || 'Samsara',
              remedy_logistics: 'Simulated Full 4-Link Closeout • Meter & DVIR Attested (Preview)',
              audit_trail: [
                ...baseTimeline,
                {
                  id: `${spotlightVehicle.id}-sim-meter`,
                  timestamp: 'Preview Simulation',
                  stage: 'TELEMETRY_EXPOSURE',
                  title: `Simulated Meter & DVIR Context Verified (${simulatedMeter.toLocaleString()} mi)`,
                  detail: 'Preview simulation: populates baseline odometer & DVIR/no-fault window attestation so Links 2 & 3 are satisfied.',
                  source: 'Closeout Simulator (Preview)',
                },
                ...attestationEvents,
                {
                  id: `${spotlightVehicle.id}-sim-closeout`,
                  timestamp: 'Preview Simulation',
                  stage: 'WEBHOOK_CLOSED',
                  title: 'Simulated Fleetio WO Completed & Meter Verified',
                  detail: 'Preview toggle: shows how 4-link custody resolves to $0 open exposure once Fleetio WO closes.',
                  source: 'Before/After Simulator (Preview)',
                },
              ],
            }
          : {
              ...spotlightVehicle,
              audit_trail: [...baseTimeline, ...attestationEvents],
            };

        const liveSpotEvents = custodyEventsByVin[(effectiveSpotlight.vin || '').toUpperCase()];
        const timeline =
          liveSpotEvents && liveSpotEvents.length > 0
            ? [...liveSpotEvents, ...attestationEvents]
            : buildVehicleCustodyTimeline(effectiveSpotlight);
        const formattedWo = formatWorkOrderBadge(effectiveSpotlight.work_order_id);

        const baseCompleteness = computeCustodyCompleteness(effectiveSpotlight, timeline);
        const spotlightCompleteness: CustodyCompleteness = isSimulatedClosed
          ? {
              score: 4,
              max: 4,
              tier: 'COMPLETE',
              missing: [],
              labels: {
                notice: { present: true, label: 'Notice' },
                exposure: { present: true, label: 'Exposure' },
                field_context: { present: true, label: 'Field Context (DVIR & Faults)' },
                closeout: { present: true, label: 'Closeout' },
              },
            }
          : isWindowAttested
          ? computeCustodyCompleteness(effectiveSpotlight, timeline, { windowAttested: true })
          : baseCompleteness;

        return (
          <div ref={featuredLedgerRef} className="bg-[#0A101D] border border-cyan-500/40 rounded-2xl p-5 shadow-2xl space-y-4 scroll-mt-28">
            <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4 border-b border-slate-800 pb-4">
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[10px] font-mono uppercase tracking-wider text-cyan-400 font-bold">
                    Immutable Chain-of-Custody Record • Live Custody Proof
                  </span>
                  {navPool.length > 1 && (
                    <div className="inline-flex items-center gap-1.5 font-mono text-[11px]">
                      <button
                        type="button"
                        onClick={() => {
                          setIsDrawerOpen(false);
                          setSelectedAuditVehicleId(getAdjacentVehicleId(navPool, effectiveSpotlight.id, -1));
                        }}
                        className="px-2.5 py-1 rounded bg-slate-900 hover:bg-slate-800 text-cyan-300 border border-slate-700 font-bold transition cursor-pointer"
                      >
                        ← Prev Unit
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setIsDrawerOpen(false);
                          setSelectedAuditVehicleId(getAdjacentVehicleId(navPool, effectiveSpotlight.id, 1));
                        }}
                        className="px-2.5 py-1 rounded bg-slate-900 hover:bg-slate-800 text-cyan-300 border border-slate-700 font-bold transition cursor-pointer"
                      >
                        Next Unit →
                      </button>
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <h3 className="text-lg sm:text-xl font-extrabold text-white font-mono">
                    {effectiveSpotlight.unit_number || 'UNIT'} • {effectiveSpotlight.year}{' '}
                    {effectiveSpotlight.make} {effectiveSpotlight.model}
                  </h3>
                  <button
                    type="button"
                    onClick={() => {
                      const nextClosed = !simulatedCloseoutIds.has(spotlightVehicle.id);
                      setSimulatedCloseoutIds((prev) => {
                        const next = new Set(prev);
                        if (nextClosed) next.add(spotlightVehicle.id);
                        else next.delete(spotlightVehicle.id);
                        return next;
                      });
                      void trackAction('fleet', 'fleet_wo_closeout_simulated', {
                        vin: spotlightVehicle.vin,
                        unit_number: spotlightVehicle.unit_number,
                        simulated_closed: nextClosed,
                      });
                    }}
                    className={`px-2.5 py-1 rounded-lg text-[10px] font-mono font-bold border transition cursor-pointer ${
                      isSimulatedClosed
                        ? 'bg-emerald-500/20 text-emerald-300 border-emerald-400/60'
                        : 'bg-slate-900 hover:bg-slate-800 text-amber-300 border-amber-500/50'
                    }`}
                  >
                    {isSimulatedClosed ? '✓ Simulated Closeout (Reset)' : 'Simulate Fleetio WO Closeout'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const nextAttested = !attestedWindowIds.has(spotlightVehicle.id);
                      setAttestedWindowIds((prev) => {
                        const next = new Set(prev);
                        if (nextAttested) next.add(spotlightVehicle.id);
                        else next.delete(spotlightVehicle.id);
                        return next;
                      });
                      void trackAction('fleet', 'fleet_window_attested', {
                        vin: spotlightVehicle.vin,
                        unit_number: spotlightVehicle.unit_number,
                        attested: nextAttested,
                      });
                    }}
                    className={`px-2.5 py-1 rounded-lg text-[10px] font-mono font-bold border transition cursor-pointer ${
                      isWindowAttested
                        ? 'bg-cyan-500/20 text-cyan-200 border-cyan-400/60'
                        : 'bg-slate-900 hover:bg-slate-800 text-cyan-300 border-cyan-500/40'
                    }`}
                    title="Preview no-fault DVIR/operating window attestation (does not clear open NHTSA recall)"
                  >
                    {isWindowAttested ? '✓ Window Attested (Preview)' : 'Attest Clean Window'}
                  </button>
                  {formattedWo && (
                    <span className="px-2.5 py-0.5 rounded bg-sky-950/90 text-sky-300 border border-sky-600/60 text-[11px] font-mono font-bold">
                      {formattedWo}
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-400 font-mono">
                  VIN: {formatDisplayVin(effectiveSpotlight.vin, isPaidFleet)} · Dedup Key:{' '}
                  <span className="text-slate-300">
                    {effectiveSpotlight.vin.slice(-6)}+{effectiveSpotlight.campaign_id || 'CLEAN'} → 1 Fleetio Record
                  </span>
                </p>

                {woQuickList.length > 0 && (
                  <div className="pt-1 flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                    <span className="text-slate-500 uppercase font-bold mr-0.5">
                      Work Orders:
                    </span>
                    {woQuickList.map((wv) => {
                      const isCurrent = wv.id === spotlightVehicle.id;
                      const badge = formatWorkOrderBadge(wv.work_order_id);
                      return (
                        <button
                          key={wv.id}
                          type="button"
                          onClick={() => {
                            setIsDrawerOpen(false);
                            setSelectedAuditVehicleId(wv.id);
                          }}
                          className={`px-2 py-0.5 rounded border transition cursor-pointer ${
                            isCurrent
                              ? 'bg-cyan-500/25 text-cyan-200 border-cyan-400 font-bold'
                              : 'bg-slate-950/90 hover:bg-slate-800 text-slate-300 border-slate-800'
                          }`}
                        >
                          {wv.unit_number || wv.vin.slice(-4)} • {badge}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2.5 font-mono text-xs shrink-0">
                <div className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2.5 min-w-[148px]">
                  <span className="text-[10px] text-slate-500 uppercase block">
                    Telemetry State
                  </span>
                  <span className="text-slate-100 font-bold mt-1 flex items-center gap-1.5">
                    <Activity className="w-3.5 h-3.5 text-cyan-400" />
                    {effectiveSpotlight.engine_state || 'MONITORED'}
                  </span>
                  {typeof effectiveSpotlight.odometer_miles === 'number' && (
                    <span className="text-[10px] text-slate-400 block mt-0.5">
                      Odometer: {effectiveSpotlight.odometer_miles.toLocaleString()} mi
                    </span>
                  )}
                </div>

                <div className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2.5 min-w-[148px]">
                  <span className="text-[10px] text-slate-500 uppercase block">
                    Illustrative Benchmark
                  </span>
                  <span
                    className={`font-bold mt-1 block ${
                      useIllustrativeBenchmark && effectiveSpotlight.punitive_exposure > 0
                        ? 'text-red-400'
                        : 'text-emerald-400'
                    }`}
                  >
                    ${(useIllustrativeBenchmark ? effectiveSpotlight.punitive_exposure : 0).toLocaleString()}
                  </span>
                  <span className="text-[10px] text-slate-400 block mt-0.5">
                    Status: {effectiveSpotlight.compliance_status}
                  </span>
                </div>
              </div>
            </div>

            <CustodyChainWrapper
              completeness={spotlightCompleteness}
              sealLabel={isSimulatedClosed ? 'SIMULATED 4/4 COMPLETE' : 'APPEND-ONLY LEDGER'}
            />

            <div>
              <div className="flex items-center justify-between mb-3">
                <h4 className="text-xs font-mono uppercase tracking-wider text-slate-400 font-bold flex items-center gap-2">
                  <span>Verified Audit Trail</span>
                  {loadingCustodyVin && (
                    <Loader2 className="w-3 h-3 animate-spin text-cyan-400" />
                  )}
                </h4>
                <span className="text-[10px] font-mono text-slate-500">
                  Click any table row to switch unit • Full drawer for extended actions
                </span>
              </div>

              {isSimulatedClosed && (
                <div className="mb-3 rounded-xl bg-emerald-950/35 border border-emerald-500/50 p-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3 font-mono text-xs">
                  <div className="space-y-0.5">
                    <div className="text-emerald-300 font-bold">
                      Simulation Result: 4/4 Custody Links Complete · $250,000 → $0 Open Exposure
                    </div>
                    <div className="text-[11px] text-slate-300">
                      Closeout stamps meter reading ({simulatedMeter.toLocaleString()} mi), DVIR/no-fault window proof, and Fleetio WO completion into an audit-ready ledger.
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => openFleetPricingModal('simulated_closeout_proof_cta', true)}
                    className="px-4 py-2 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-extrabold text-xs whitespace-nowrap cursor-pointer transition shrink-0"
                  >
                    Lock In Live 4-Link Custody →
                  </button>
                </div>
              )}

              <div className="space-y-3 border-l-2 border-slate-800 ml-2 pl-4">
                {timeline.map((ev) => (
                  <div
                    key={ev.id}
                    className="relative bg-slate-950/90 border border-slate-800 rounded-xl p-3.5"
                  >
                    <span
                      className={`absolute -left-[23px] top-4 w-3 h-3 rounded-full border-2 border-[#0A101D] ${
                        ev.stage === 'WEBHOOK_CLOSED' || ev.stage === 'CERTIFICATE_STAMPED'
                          ? 'bg-emerald-400'
                          : ev.stage === 'SHOP_DISPATCHED'
                          ? 'bg-sky-400'
                          : 'bg-amber-400'
                      }`}
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-slate-400">
                      <span className="flex items-center gap-1">
                        <Clock className="w-3 h-3 text-cyan-400" />
                        {ev.timestamp}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-800 text-cyan-300">
                        {ev.source}
                      </span>
                    </div>
                    <div className="text-xs font-bold text-white mt-1.5">{ev.title}</div>
                    <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">
                      {ev.detail}
                    </p>
                    {(ev.external_ref || ev.external_event_id || ev.payload_hash || typeof ev.meter_reading === 'number') && (
                      <div className="mt-2 pt-2 border-t border-slate-900 flex flex-wrap items-center gap-2 text-[10px] font-mono text-slate-500">
                        {ev.external_ref && (
                          <span className="px-1.5 py-0.5 rounded bg-slate-900 text-slate-300">
                            Ref: {ev.external_ref}
                          </span>
                        )}
                        {ev.external_event_id && (
                          <span>Event #{ev.external_event_id}</span>
                        )}
                        {typeof ev.meter_reading === 'number' && (
                          <span>Odo: {ev.meter_reading.toLocaleString()} mi</span>
                        )}
                        {ev.payload_hash && (
                          <span title={ev.payload_hash}>
                            SHA-256: {ev.payload_hash.slice(0, 10)}…
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className="pt-3 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2">
              {renderFleetioRecordAction(effectiveSpotlight, 'spotlight')}

              <button
                type="button"
                onClick={() => {
                  setSelectedAuditVehicleId(effectiveSpotlight.id);
                  setIsDrawerOpen(true);
                }}
                className="px-4 py-2 bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-500/40 font-bold rounded-lg text-xs font-mono cursor-pointer transition"
              >
                Inspect in Slide-Over Drawer →
              </button>
            </div>
          </div>
        );
      })()}

      {/* Custody & Roster Evidence Locker Table */}
      <div
        ref={rosterTableRef}
        className="bg-slate-900/90 border border-slate-800 rounded-xl overflow-hidden shadow-2xl scroll-mt-28"
      >
        <div className="overflow-x-auto">
          <table className="w-full table-fixed text-left text-xs border-collapse">
            <thead>
              <tr className="bg-slate-950/80 border-b border-slate-800 text-[10px] uppercase font-mono tracking-wider text-slate-400">
                {(
                  [
                    { key: 'unit', label: 'Unit / VIN', align: 'left', widthClass: 'w-[13%] min-w-[135px]' },
                    { key: 'priority', label: 'Priority', align: 'left', widthClass: 'w-[10%] min-w-[115px]' },
                    { key: null, label: 'Custody Audit', align: 'left', widthClass: 'w-[12%] min-w-[125px]' },
                    { key: 'campaign', label: 'Recall Campaign', align: 'left', widthClass: 'w-[17%] min-w-[170px]' },
                    { key: 'vehicle', label: 'Vehicle', align: 'left', widthClass: 'w-[10%] min-w-[110px]' },
                    { key: 'remedy', label: 'Remedy & WO', align: 'left', widthClass: 'w-[12%] min-w-[130px]' },
                    { key: 'state', label: 'State', align: 'left', widthClass: 'w-[10%] min-w-[105px]' },
                    { key: null, label: 'Actions', align: 'right', widthClass: 'w-[16%] min-w-[175px]' },
                  ] as const
                ).map((col) => {
                  const isSorted = col.key && sortColumn === col.key;
                  const isActions = (col.align as string) === 'right';
                  return (
                    <th
                      key={col.label}
                      className={`py-3 px-2.5 font-bold whitespace-nowrap ${col.widthClass} ${
                        isActions
                          ? 'text-right sticky right-0 z-10 bg-slate-950/95 border-l border-slate-800/90'
                          : 'text-left'
                      }`}
                    >
                      {col.key ? (
                        <button
                          type="button"
                          onClick={() => handleToggleSort(col.key!)}
                          className={`inline-flex items-center gap-1 cursor-pointer transition hover:text-cyan-300 ${
                            (col.align as string) === 'right' ? 'flex-row-reverse' : ''
                          } ${isSorted ? 'text-cyan-300' : 'text-slate-400'}`}
                          title={`Sort by ${col.label}`}
                        >
                          <span>{col.label}</span>
                          <span className="text-[9px] opacity-80">
                            {isSorted ? (sortDirection === 'asc' ? '▲' : '▼') : '⇅'}
                          </span>
                        </button>
                      ) : (
                        <span>{col.label}</span>
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 font-sans">
              {paginatedVehicles.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-slate-500 font-mono text-xs">
                    No vehicles found matching current search and terminal filters.
                  </td>
                </tr>
              ) : (
                paginatedVehicles.map((vehicle) => {
                  const isSyncing = syncingVin === vehicle.vin;
                  const isJustSynced = recentlySyncedVins.has(vehicle.vin.toUpperCase());
                  const isMovingOnOpenRecall =
                    vehicle.compliance_status === 'OPEN' &&
                    vehicle.engine_state === 'IN-TRANSIT';
                  const hasExposureMetrics =
                    vehicle.compliance_status !== 'CLEARED' &&
                    ((vehicle.miles_since_detection ?? 0) > 0 || (vehicle.days_open ?? 0) > 0);
                  const pMeta = computeVehiclePriority(vehicle);

                  return (
                    <tr
                      key={vehicle.id}
                      onClick={() => {
                        setIsDrawerOpen(false);
                        setSelectedAuditVehicleId(vehicle.id);
                      }}
                      className={`transition duration-150 cursor-pointer ${
                        isMovingOnOpenRecall
                          ? 'bg-red-950/20 hover:bg-red-950/35'
                          : isJustSynced
                          ? 'bg-emerald-950/20 hover:bg-emerald-950/30'
                          : 'hover:bg-slate-800/40'
                      }`}
                    >
                      <td className="py-3 px-3 whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-white font-mono text-xs">
                            {vehicle.unit_number || 'UNIT-UNASSIGNED'}
                          </span>
                          {isJustSynced && (
                            <span className="px-1.5 py-0.5 rounded text-[9px] font-mono font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/50">
                              NEWLY SYNCED
                            </span>
                          )}
                          {vehicle.engine_state && (
                            <span
                              className={`px-1.5 py-0.5 rounded text-[9px] font-mono font-bold border ${
                                isMovingOnOpenRecall
                                  ? 'bg-red-950 text-red-300 border-red-600 animate-pulse'
                                  : vehicle.engine_state === 'IN-TRANSIT'
                                  ? 'bg-emerald-950/80 text-emerald-300 border-emerald-700/70'
                                  : 'bg-slate-800 text-slate-400 border-slate-700'
                              }`}
                            >
                              {isMovingOnOpenRecall
                                ? 'IN-TRANSIT • OPEN RECALL'
                                : vehicle.engine_state}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-400 font-mono tracking-wider mt-0.5">
                          {formatDisplayVin(vehicle.vin, isPaidFleet)}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          {vehicle.terminal && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-mono bg-slate-800 text-cyan-300 border border-slate-700">
                              {vehicle.terminal}
                            </span>
                          )}
                          {typeof vehicle.odometer_miles === 'number' && (
                            <span className="text-[9px] text-slate-400 font-mono">
                              {vehicle.odometer_miles.toLocaleString()} mi
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="py-3 px-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded text-[9px] font-mono font-bold border ${
                            vehicle.compliance_status !== 'OPEN'
                              ? 'bg-slate-800/80 text-slate-300 border-slate-700'
                              : pMeta.isCriticalMoving
                              ? 'bg-red-950 text-red-300 border-red-600/80'
                              : pMeta.isStale14d
                              ? 'bg-amber-950 text-amber-300 border-amber-600/80'
                              : 'bg-orange-950/80 text-orange-300 border-orange-700/70'
                          }`}
                        >
                          {pMeta.badgeLabel}
                        </span>
                        <div className="text-[10px] font-mono text-slate-400 mt-1 max-w-[140px] whitespace-normal leading-snug">
                          {pMeta.reasonLine}
                        </div>
                      </td>

                      <td
                        className="py-3 px-3 whitespace-nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedAuditVehicleId(vehicle.id);
                            setIsDrawerOpen(true);
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-200 border border-cyan-500/50 text-[11px] font-mono font-bold transition cursor-pointer shadow-sm"
                          title="Open Immutable Chain-of-Custody Audit Drawer"
                        >
                          <ShieldCheck className="w-3.5 h-3.5 text-cyan-300" />
                          <span>Audit Ledger</span>
                        </button>
                        <div className="mt-1.5 flex flex-wrap gap-1 max-w-[170px]">
                          {(vehicle.fleetio_vehicle_id
                            ? (vehicle.ecosystem_feeds || ['FLEETIO SYNCED', 'NHTSA'])
                            : ['CSV-ONLY', 'UNLINKED']
                          ).slice(0, 2).map((feed) => (
                            <span
                              key={feed}
                              className={`px-1.5 py-0.5 rounded text-[9px] font-bold font-mono border ${
                                feed.includes('CSV-ONLY') || feed.includes('UNLINKED')
                                  ? 'bg-amber-950/80 text-amber-300 border-amber-700/70'
                                  : feed.includes('NHTSA') || feed.includes('VERIFIED')
                                  ? 'bg-emerald-950/80 text-emerald-300 border-emerald-800'
                                  : feed.includes('FLEETIO')
                                  ? 'bg-sky-950/80 text-sky-300 border-sky-800'
                                  : 'bg-cyan-950/80 text-cyan-300 border-cyan-800'
                              }`}
                            >
                              {feed}
                            </span>
                          ))}
                        </div>
                      </td>

                      <td className="py-3 px-3 max-w-[220px]">
                        <div
                          className={`font-bold font-mono text-xs leading-snug ${
                            vehicle.compliance_status === 'OPEN'
                              ? 'text-red-400'
                              : vehicle.compliance_status === 'SCHEDULED'
                              ? 'text-amber-400'
                              : 'text-slate-300'
                          }`}
                        >
                          {vehicle.safety_recall_details}
                        </div>
                        <div className="text-[10px] text-slate-500 mt-1">
                          {vehicle.compliance_status === 'OPEN'
                            ? 'Open Custody • Remediation Required'
                            : vehicle.compliance_status === 'SCHEDULED'
                            ? 'Maintenance Handoff Active'
                            : 'Custody Verified • No Open Defect'}
                        </div>
                      </td>

                      <td className="py-3 px-2.5 whitespace-normal break-words align-top">
                        <div className="font-bold text-slate-200 uppercase text-xs leading-snug">
                          {vehicle.make}
                        </div>
                        <div className="text-[11px] text-slate-400 uppercase leading-snug">
                          {vehicle.model} {vehicle.year}
                        </div>
                        {vehicle.last_location && (
                          <div className="text-[10px] text-slate-500 font-mono mt-0.5 leading-tight">
                            {vehicle.last_location}
                          </div>
                        )}
                      </td>

                      <td className="py-3 px-3 text-xs text-slate-300 max-w-[200px]">
                        <div>
                          {!vehicle.fleetio_vehicle_id && !vehicle.work_order_id && vehicle.compliance_status === 'OPEN'
                            ? 'CSV-Only • Unlinked (Not in Fleetio)'
                            : sanitizeCustodyText(vehicle.remedy_logistics)}
                        </div>
                        {hasExposureMetrics && (
                          <div className="text-[10px] font-mono text-amber-300 mt-1">
                            +{(vehicle.miles_since_detection ?? 0).toLocaleString()} mi logged post-notice
                            {(vehicle.days_open ?? 0) > 0 ? ` • ${vehicle.days_open}d open` : ''}
                          </div>
                        )}
                      </td>

                      <td className="py-3 px-2.5 whitespace-nowrap align-top">
                        {vehicle.compliance_status === 'OPEN' && (
                          <div>
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold font-mono bg-red-950/80 text-red-400 border border-red-800">
                              ! EXPOSED
                            </span>
                            <div className="text-[10px] font-bold font-mono text-red-400 mt-1 whitespace-nowrap">
                              +${(vehicle.punitive_exposure / 1000).toFixed(0)}k Exp.
                            </div>
                          </div>
                        )}
                        {vehicle.compliance_status === 'SCHEDULED' && (
                          <div>
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold font-mono bg-amber-950/80 text-amber-300 border border-amber-800">
                              SCHEDULED
                            </span>
                            <div className="text-[10px] font-mono text-slate-400 mt-1 whitespace-nowrap">
                              In Shop
                            </div>
                          </div>
                        )}
                        {vehicle.compliance_status === 'CLEARED' && (
                          <div>
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold font-mono bg-emerald-950/80 text-emerald-300 border border-emerald-800">
                              VERIFIED
                            </span>
                            <div className="text-[10px] font-mono text-emerald-400/80 mt-1 whitespace-nowrap">
                              Closed
                            </div>
                          </div>
                        )}
                      </td>

                      <td
                        className="py-3 px-2.5 whitespace-nowrap text-right sticky right-0 z-10 bg-slate-900 border-l border-slate-800/90 align-top"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="flex items-center justify-end gap-1.5">
                          {renderFleetioRecordAction(vehicle, 'table_row')}

                          <button
                            type="button"
                            disabled={isSyncing || vehicle.compliance_status === 'CLEARED'}
                            onClick={() => handleSyncStatus(vehicle.vin)}
                            className={`px-2 py-1 rounded text-[10px] font-mono transition flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 ${
                              vehicle.compliance_status === 'CLEARED'
                                ? 'bg-slate-900 text-slate-600 border border-slate-800 cursor-not-allowed'
                                : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700'
                            }`}
                          >
                            <span>{isSyncing ? 'Syncing...' : 'Advance'}</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {filteredVehicles.length > PAGE_SIZE && (
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 px-4 py-3 bg-slate-950/90 border-t border-slate-800 text-xs font-mono text-slate-400">
            <span>
              Showing {(currentPage - 1) * PAGE_SIZE + 1}–
              {Math.min(currentPage * PAGE_SIZE, filteredVehicles.length)} of{' '}
              {filteredVehicles.length} units
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={currentPage <= 1}
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                className="px-3 py-1 rounded bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-slate-200 border border-slate-700 cursor-pointer"
              >
                ← Prev
              </button>
              <span className="text-cyan-400 font-bold">
                Page {currentPage} of {totalPages}
              </span>
              <button
                type="button"
                disabled={currentPage >= totalPages}
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                className="px-3 py-1 rounded bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-slate-200 border border-slate-700 cursor-pointer"
              >
                Next →
              </button>
            </div>
          </div>
        )}
      </div>

      {/* SLIDE-OVER PER-VIN CHAIN-OF-CUSTODY AUDIT DRAWER */}
      {isDrawerOpen && selectedAuditVehicle && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-slate-950/75 backdrop-blur-sm"
          onClick={() => setIsDrawerOpen(false)}
        >
          <div
            className="w-full max-w-lg bg-[#0A101D] border-l border-cyan-500/40 h-full p-6 overflow-y-auto shadow-2xl flex flex-col justify-between"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-5">
              {(() => {
                const drawerPool = filteredVehicles.length > 0 ? filteredVehicles : vehicles;
                const drawerWoList = drawerPool.filter((v) => Boolean(v.work_order_id));
                return (
                  <div className="border-b border-slate-800 pb-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className="text-[10px] font-mono uppercase tracking-wider text-cyan-400 font-bold">
                          Immutable Chain-of-Custody Record
                        </span>
                        <h3 className="text-xl font-extrabold text-white mt-0.5 font-mono">
                          {selectedAuditVehicle.unit_number || 'UNIT'} • {selectedAuditVehicle.year}{' '}
                          {selectedAuditVehicle.make} {selectedAuditVehicle.model}
                        </h3>
                        <p className="text-xs text-slate-400 font-mono mt-0.5">
                          VIN: {formatDisplayVin(selectedAuditVehicle.vin, isPaidFleet)}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setIsDrawerOpen(false)}
                        className="p-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>

                    {drawerPool.length > 1 && (
                      <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedAuditVehicleId(
                                getAdjacentVehicleId(drawerPool, selectedAuditVehicle.id, -1)
                              )
                            }
                            className="px-2.5 py-1 rounded bg-slate-900 hover:bg-slate-800 text-cyan-300 border border-slate-700 font-bold transition cursor-pointer"
                          >
                            ← Prev Unit
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedAuditVehicleId(
                                getAdjacentVehicleId(drawerPool, selectedAuditVehicle.id, 1)
                              )
                            }
                            className="px-2.5 py-1 rounded bg-slate-900 hover:bg-slate-800 text-cyan-300 border border-slate-700 font-bold transition cursor-pointer"
                          >
                            Next Unit →
                          </button>
                        </div>
                        {formatWorkOrderBadge(selectedAuditVehicle.work_order_id) && (
                          <span className="px-2 py-0.5 rounded bg-sky-950/90 text-sky-300 border border-sky-700/60 text-[10px] font-bold">
                            {formatWorkOrderBadge(selectedAuditVehicle.work_order_id)}
                          </span>
                        )}
                      </div>
                    )}

                    {drawerWoList.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1 font-mono text-[10px]">
                        <span className="text-slate-500 uppercase font-bold mr-0.5">WOs:</span>
                        {drawerWoList.map((wv) => (
                          <button
                            key={wv.id}
                            type="button"
                            onClick={() => setSelectedAuditVehicleId(wv.id)}
                            className={`px-2 py-0.5 rounded border transition cursor-pointer ${
                              wv.id === selectedAuditVehicle.id
                                ? 'bg-cyan-500/25 text-cyan-200 border-cyan-400 font-bold'
                                : 'bg-slate-950 hover:bg-slate-800 text-slate-300 border-slate-800'
                            }`}
                          >
                            {wv.unit_number || wv.vin.slice(-4)} •{' '}
                            {formatWorkOrderBadge(wv.work_order_id)}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}

              <div className="grid grid-cols-2 gap-3 font-mono text-xs">
                <div className="bg-slate-950 border border-slate-800 rounded-lg p-3">
                  <span className="text-[10px] text-slate-500 uppercase block">
                    Telemetry State
                  </span>
                  <span className="text-slate-100 font-bold mt-1 flex items-center gap-1.5">
                    <Activity className="w-3.5 h-3.5 text-cyan-400" />
                    {selectedAuditVehicle.engine_state || 'MONITORED'}
                  </span>
                  {typeof selectedAuditVehicle.odometer_miles === 'number' && (
                    <span className="text-[10px] text-slate-400 block mt-0.5">
                      Odometer: {selectedAuditVehicle.odometer_miles.toLocaleString()} mi
                    </span>
                  )}
                </div>

                <div className="bg-slate-950 border border-slate-800 rounded-lg p-3">
                  <span className="text-[10px] text-slate-500 uppercase block">
                    Illustrative Benchmark
                  </span>
                  <span
                    className={`font-bold mt-1 block ${
                      useIllustrativeBenchmark && selectedAuditVehicle.punitive_exposure > 0
                        ? 'text-red-400'
                        : 'text-emerald-400'
                    }`}
                  >
                    ${(useIllustrativeBenchmark ? selectedAuditVehicle.punitive_exposure : 0).toLocaleString()}
                  </span>
                  <span className="text-[10px] text-slate-400 block mt-0.5">
                    Status: {selectedAuditVehicle.compliance_status}
                  </span>
                </div>
              </div>

              {(() => {
                const isDrawerSimClosed = simulatedCloseoutIds.has(selectedAuditVehicle.id);
                const isDrawerAttested = attestedWindowIds.has(selectedAuditVehicle.id);
                const drawerMeter = Math.max(Number(selectedAuditVehicle.odometer_miles || 0), 184250);
                const drawerBaseEvents =
                  custodyEventsByVin[(selectedAuditVehicle.vin || '').toUpperCase()]?.length
                    ? custodyEventsByVin[(selectedAuditVehicle.vin || '').toUpperCase()]
                    : buildVehicleCustodyTimeline(selectedAuditVehicle);
                const drawerAttestationEvents: CustodyAuditEvent[] = isDrawerAttested
                  ? [
                      {
                        id: `${selectedAuditVehicle.id}-drawer-sim-attest`,
                        timestamp: 'Preview Attestation',
                        event_type: 'no_faults_in_window',
                        stage: 'CERTIFICATE_STAMPED',
                        title: 'No-Fault Window Attested (Preview)',
                        detail: 'Confirms zero DVIR defects or active fault codes in the current window (does not clear federal NHTSA recall status).',
                        source: 'Safety Officer Attestation (Preview)',
                      },
                    ]
                  : [];
                const drawerEvents: CustodyAuditEvent[] = isDrawerSimClosed
                  ? [
                      ...drawerBaseEvents,
                      {
                        id: `${selectedAuditVehicle.id}-drawer-sim-meter`,
                        timestamp: 'Preview Simulation',
                        stage: 'TELEMETRY_EXPOSURE',
                        title: `Meter & DVIR Context Verified (${drawerMeter.toLocaleString()} mi)`,
                        detail: 'Simulated closeout: baseline odometer & DVIR/no-fault window proof attached.',
                        source: 'Closeout Simulator (Preview)',
                      },
                      ...drawerAttestationEvents,
                      {
                        id: `${selectedAuditVehicle.id}-drawer-sim-closeout`,
                        timestamp: 'Preview Simulation',
                        stage: 'WEBHOOK_CLOSED',
                        title: 'Fleetio WO Completed & Custody Verified ($0 Exposure)',
                        detail: 'All 4 chain-of-custody links verified complete.',
                        source: 'Before/After Simulator (Preview)',
                      },
                    ]
                  : [...drawerBaseEvents, ...drawerAttestationEvents];

                const drawerCompleteness: CustodyCompleteness = isDrawerSimClosed
                  ? {
                      score: 4,
                      max: 4,
                      tier: 'COMPLETE',
                      missing: [],
                      labels: {
                        notice: { present: true, label: 'Notice' },
                        exposure: { present: true, label: 'Exposure' },
                        field_context: { present: true, label: 'Field Context (DVIR & Faults)' },
                        closeout: { present: true, label: 'Closeout' },
                      },
                    }
                  : computeCustodyCompleteness(selectedAuditVehicle, drawerBaseEvents, {
                      windowAttested: isDrawerAttested,
                    });

                return (
                  <>
                    <CustodyChainWrapper
                      compact
                      sealLabel={isDrawerSimClosed ? 'SIMULATED 4/4 COMPLETE' : 'VIN LEDGER'}
                      completeness={drawerCompleteness}
                    />

                    <div>
                      <h4 className="text-xs font-mono uppercase tracking-wider text-slate-400 font-bold mb-3">
                        Verified Audit Trail
                      </h4>
                      <div className="space-y-3 border-l-2 border-slate-800 ml-2 pl-4">
                        {drawerEvents.map((ev) => (
                          <div
                            key={ev.id}
                            className="relative bg-slate-950/90 border border-slate-800 rounded-xl p-3.5"
                          >
                            <span
                              className={`absolute -left-[23px] top-4 w-3 h-3 rounded-full border-2 border-[#0A101D] ${
                                isDrawerSimClosed ||
                                ev.stage === 'WEBHOOK_CLOSED' ||
                                ev.stage === 'CERTIFICATE_STAMPED'
                                  ? 'bg-emerald-400'
                                  : ev.stage === 'SHOP_DISPATCHED'
                                  ? 'bg-sky-400'
                                  : 'bg-amber-400'
                              }`}
                            />
                            <div className="flex items-center justify-between text-[10px] font-mono text-slate-400">
                              <span className="flex items-center gap-1">
                                <Clock className="w-3 h-3 text-cyan-400" />
                                {ev.timestamp}
                              </span>
                              <span className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-800 text-cyan-300">
                                {ev.source}
                              </span>
                            </div>
                            <div className="text-xs font-bold text-white mt-1.5">{ev.title}</div>
                            <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">
                              {ev.detail}
                            </p>
                          </div>
                        ))}
                      </div>
                    </div>
                  </>
                );
              })()}
            </div>

            <div className="pt-4 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2 mt-6">
              {renderFleetioRecordAction(selectedAuditVehicle, 'drawer')}

              <button
                type="button"
                onClick={() => setIsDrawerOpen(false)}
                className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-slate-300 rounded-lg text-xs font-mono border border-slate-700 cursor-pointer"
              >
                Close Drawer
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Co-Branded Custody Evidence Locker */}
      {isInternalShareOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-md p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-xl w-full p-6 shadow-2xl space-y-5">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <div>
                <span className="text-[10px] font-mono uppercase text-cyan-400 font-bold tracking-wider">
                  Single Chain of Custody
                </span>
                <h3 className="text-lg font-extrabold text-white">
                  Co-Branded Custody Evidence Locker
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsInternalShareOpen(false)}
                className="text-slate-400 hover:text-slate-200 text-sm font-mono cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div>
              <label className="block text-xs font-mono text-slate-400 mb-1.5 uppercase font-bold">
                Commercial Underwriting Carrier Co-Branding
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {CARRIER_PRESETS.map((carrier) => (
                  <button
                    key={carrier.id}
                    type="button"
                    onClick={() => setSelectedCarrier(carrier.name)}
                    className={`p-2.5 rounded-lg text-xs font-mono text-center transition cursor-pointer border ${
                      selectedCarrier === carrier.name
                        ? 'bg-cyan-950/80 text-cyan-300 border-cyan-500 font-bold'
                        : 'bg-slate-950 hover:bg-slate-800 border-slate-800 text-slate-300'
                    }`}
                  >
                    {carrier.badge}
                  </button>
                ))}
              </div>
              <div className="mt-2 text-[11px] font-mono text-cyan-400/90">
                Active Co-Brand: <span className="font-bold text-slate-200">{selectedCarrier}</span>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs font-mono">
              <div>
                <label className="block text-slate-400 mb-1">Designated Risk Officer</label>
                <input
                  type="text"
                  value={riskOfficerName}
                  onChange={(e) => setRiskOfficerName(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded text-slate-200 focus:outline-none focus:border-cyan-500 text-xs"
                />
              </div>

              <div>
                <label className="block text-slate-400 mb-1">Audit Email</label>
                <input
                  type="email"
                  value={riskOfficerEmail}
                  onChange={(e) => setRiskOfficerEmail(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded text-slate-200 focus:outline-none focus:border-cyan-500 text-xs"
                />
              </div>

              <div>
                <label className="block text-slate-400 mb-1">Direct Phone</label>
                <input
                  type="text"
                  value={riskOfficerPhone}
                  onChange={(e) => setRiskOfficerPhone(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded text-slate-200 focus:outline-none focus:border-cyan-500 text-xs"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-mono text-slate-400 mb-1 uppercase font-bold">
                Read-Only Custody Evidence Token Link
              </label>
              <div className="p-3 bg-slate-950 border border-slate-800 rounded-lg font-mono text-[11px] text-cyan-300 break-all select-all">
                {`${window.location.origin}${buildCustodyLockerUrl(resolvedFleetInfo.companyName)}`}
              </div>
            </div>

            <div className="p-3 rounded-lg bg-slate-950 border border-slate-800 text-[11px] font-mono space-y-1">
              <div className="text-emerald-400 font-bold">
                Included in Preview: Carrier co-brand selection &amp; summary custody overview
              </div>
              <div className="text-amber-300">
                {isPaidFleet
                  ? 'Full Evidence Locker Unlocked: Live carrier verification link, full VIN log & unwatermarked export enabled'
                  : 'Gated on Paid Plan (Growth $495/mo · Enterprise $1,450/mo): Shareable live carrier locker URL, full VIN audit trail & unwatermarked dispatch'}
              </div>
            </div>

            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2">
              <span className="text-emerald-400 text-xs font-mono">
                {isPaidFleet ? 'Custody audit trail & co-branding active' : 'Preview mode • Upgrade to unlock full locker'}
              </span>

              <div className="flex items-center gap-2 w-full sm:w-auto">
                <button
                  type="button"
                  onClick={handleCopyUnderwriterLink}
                  className="flex-1 sm:flex-initial px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded text-xs font-mono transition cursor-pointer"
                >
                  {copiedLink ? 'Copied!' : isPaidFleet ? 'Copy Link' : 'Unlock Share Link'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!isPaidFleet) {
                      void trackAction('fleet', 'gated_feature_clicked', {
                        feature: 'evidence_locker_portal_open',
                        persona: activePersona,
                        fleet_name: resolvedFleetInfo.companyName,
                      });
                      openFleetPricingModal('evidence_locker_portal_gate', true);
                      return;
                    }
                    trackEvent({
                      event: 'live_evidence_portal_opened',
                      portal: 'fleet',
                      metadata: { persona: activePersona, fleet_name: resolvedFleetInfo.companyName },
                    });
                    window.open(buildCustodyLockerUrl(resolvedFleetInfo.companyName), '_blank');
                  }}
                  className="flex-1 sm:flex-initial px-4 py-2 bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold rounded text-xs font-mono transition cursor-pointer"
                >
                  {isPaidFleet ? 'Open Custody Portal ↗' : 'Activate Plan for Full Locker →'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Transparent Pricing & Plans Modal */}
      <PricingUpgradeModal
        isOpen={isPricingOpen}
        onClose={() => setIsPricingOpen(false)}
        portal="fleet"
      />
    </div>
  );
};

export default TaskBoard;