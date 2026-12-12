import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { supabase } from '../supabaseClient';
import { Loader2, Download, ChevronRight, Upload, RefreshCw } from 'lucide-react';
import { trackEvent, trackAction, captureOutboundLead, getSessionAttribution } from '../utils/telemetry';
import { PricingUpgradeModal } from './PricingUpgradeModal';
import { StickyActivateBanner } from './StickyActivateBanner';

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
  work_order_id?: string;
  fleetio_wo_url?: string;
  ecosystem_feeds?: string[];
  remedy_logistics?: string;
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
  terminal?: string;
  division?: string;
}

const FLEET_CUSTODY_STEPS = [
  {
    step: 1,
    title: 'VIN Match',
    hint: 'Scan a VIN or import roster',
  },
  {
    step: 2,
    title: 'Risk Triage',
    hint: 'Isolate open recalls & active risk',
  },
  {
    step: 3,
    title: 'Shop Handoff',
    hint: 'Route shop & work-order closeout',
  },
  {
    step: 4,
    title: 'Closeout',
    hint: 'Advance scheduled & verified units',
  },
  {
    step: 5,
    title: 'Audit Proof',
    hint: 'Export PDF or share evidence locker',
  },
] as const;

const FLEETIO_ACCOUNT_SLUG =
  import.meta.env.VITE_FLEETIO_ACCOUNT_TOKEN || '0827581100';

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

const VIN_REGEX = /^[A-HJ-NPR-Z0-9]{17}$/;

const parseSmartRosterText = (raw: string): ParsedRosterRow[] => {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) return [];

  const splitRow = (line: string) =>
    line.includes('\t')
      ? line.split('\t').map((c) => c.replace(/^["']|["']$/g, '').trim())
      : line.split(',').map((c) => c.replace(/^["']|["']$/g, '').trim());

  const firstCells = splitRow(lines[0]);
  const lowerHeaders = firstCells.map((h) => h.toLowerCase());
  const hasHeader = lowerHeaders.some(
    (h) =>
      h === 'vin' ||
      h.includes('vehicle identification') ||
      h.includes('unit') ||
      h.includes('terminal')
  );

  const vinColIdx = lowerHeaders.findIndex(
    (h) => h === 'vin' || h.includes('vin') || h.includes('vehicle identification')
  );
  const unitColIdx = lowerHeaders.findIndex(
    (h) => h.includes('unit') || h.includes('truck') || h.includes('asset') || h.includes('vehicle #')
  );
  const terminalColIdx = lowerHeaders.findIndex(
    (h) => h.includes('terminal') || h.includes('hub') || h.includes('location') || h.includes('yard') || h.includes('domicile')
  );
  const divisionColIdx = lowerHeaders.findIndex(
    (h) => h.includes('division') || h.includes('region') || h.includes('fleet') || h.includes('group')
  );

  const dataLines = hasHeader ? lines.slice(1) : lines;
  const seen = new Set<string>();
  const parsed: ParsedRosterRow[] = [];

  for (const line of dataLines) {
    const cells = splitRow(line);
    let foundVin = '';

    if (vinColIdx >= 0 && cells[vinColIdx]) {
      const candidate = cells[vinColIdx].toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (VIN_REGEX.test(candidate)) foundVin = candidate;
    }

    if (!foundVin) {
      for (const cell of cells) {
        const candidate = cell.toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (VIN_REGEX.test(candidate)) {
          foundVin = candidate;
          break;
        }
      }
    }

    if (!foundVin || seen.has(foundVin)) continue;
    seen.add(foundVin);

    const nonVinCells = cells.filter(
      (c) => c.toUpperCase().replace(/[^A-Z0-9]/g, '') !== foundVin
    );

    const unit =
      (unitColIdx >= 0 ? cells[unitColIdx] : nonVinCells[0]) || undefined;
    const terminal =
      (terminalColIdx >= 0 ? cells[terminalColIdx] : nonVinCells[1]) || undefined;
    const division =
      (divisionColIdx >= 0 ? cells[divisionColIdx] : nonVinCells[2]) || undefined;

    parsed.push({ vin: foundVin, unit, terminal, division });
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
    ecosystem_feeds: ['NHTSA', 'CUSTODY LOG'],
    remedy_logistics: 'Exposed • Shop Work Order Needed',
    work_order_id: 'WO #22',
    fleetio_wo_url: `https://secure.fleetio.com/${FLEETIO_ACCOUNT_SLUG}/work_orders/22`,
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
    ecosystem_feeds: ['NHTSA', 'SHOP LOG'],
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
    ecosystem_feeds: ['NHTSA', 'VERIFIED'],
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
    ecosystem_feeds: ['NHTSA', 'VERIFIED'],
    remedy_logistics: 'Custody Verified • Zero Open Campaigns',
    work_order_id: 'WO #25',
    fleetio_wo_url: `https://secure.fleetio.com/${FLEETIO_ACCOUNT_SLUG}/work_orders/25`,
  },
];

const DEMO_FLEET_PROFILES: Record<string, FleetDemoProfile> = {
  'Vanguard Freight Lines': {
    company: 'Vanguard Freight Lines',
    tier: 'enterprise',
    vehicles: DEFAULT_VEHICLES,
  },
  'Dennis Enterprise Fleet': {
    company: 'Vanguard Freight Lines',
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
        ecosystem_feeds: ['NHTSA', 'CUSTODY LOG'],
        remedy_logistics: 'Exposed • Shop Work Order Needed',
        work_order_id: 'WO #22',
        fleetio_wo_url: `https://secure.fleetio.com/${FLEETIO_ACCOUNT_SLUG}/work_orders/22`,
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
        ecosystem_feeds: ['NHTSA', 'SHOP LOG'],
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
        ecosystem_feeds: ['NHTSA', 'VERIFIED'],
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
        ecosystem_feeds: ['NHTSA', 'CUSTODY LOG'],
        remedy_logistics: 'Exposed • Critical Brake Defect Hold',
        work_order_id: 'WO #22',
        fleetio_wo_url: `https://secure.fleetio.com/${FLEETIO_ACCOUNT_SLUG}/work_orders/22`,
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
        ecosystem_feeds: ['NHTSA', 'CUSTODY LOG'],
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
        ecosystem_feeds: ['NHTSA', 'VERIFIED'],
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
        ecosystem_feeds: ['NHTSA', 'VERIFIED'],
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
        ecosystem_feeds: ['NHTSA', 'VERIFIED'],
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
        ecosystem_feeds: ['NHTSA', 'SHOP LOG'],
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
        ecosystem_feeds: ['NHTSA', 'VERIFIED'],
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

export const TaskBoard: React.FC<TaskBoardProps> = ({
  userCompany = 'Vanguard Freight Lines',
  userTier = 'enterprise',
  onNavigatePortfolio,
  onOpenShareModal,
}) => {
  const apiBaseUrl =
    import.meta.env.VITE_API_URL || 'https://ai-safety-recall-system.onrender.com';

  const resolvedFleetInfo = useMemo(() => {
    const rawSearch = window.location.search.replace(/&;/g, '&').replace(/\]\(https?:.*$/i, '');
    const params = new URLSearchParams(rawSearch);
    const isFromBroker = params.get('from') === 'broker';

    const rawUrlFleet =
      params.get('fleet') ||
      params.get('org') ||
      (!isFromBroker ? params.get('company') : null) ||
      '';
    const cleanUrlFleet = decodeURIComponent(rawUrlFleet)
      .replace(/\]\(https?:.*$/i, '')
      .replace(/[\]\)]+$/g, '')
      .trim();
    const hasValidUrlFleet =
      Boolean(cleanUrlFleet) &&
      !cleanUrlFleet.includes('{{') &&
      !cleanUrlFleet.includes('}}');

    const rawEmail = (params.get('email') || params.get(';email') || '')
      .replace(/[\]\)]+$/g, '')
      .trim()
      .toLowerCase();
    const derivedFromEmail =
      !isFromBroker && rawEmail.includes('@') && !rawEmail.includes('{{')
        ? formatDomainToFleetName(rawEmail)
        : '';

    const sessionFleet = !isFromBroker
      ? (sessionStorage.getItem('rl_prospect_company') || '').trim()
      : '';
    const hasValidSessionFleet =
      Boolean(sessionFleet) &&
      !sessionFleet.includes('{{') &&
      !sessionFleet.includes('}}');

    const targetName =
      (hasValidUrlFleet ? cleanUrlFleet : '') ||
      derivedFromEmail ||
      (hasValidSessionFleet ? sessionFleet : '') ||
      userCompany;

    const rawBroker =
      params.get('broker_name') ||
      params.get('broker') ||
      (isFromBroker ? params.get('company') : null) ||
      sessionStorage.getItem('rl_referring_broker') ||
      '';
    const cleanBroker = decodeURIComponent(rawBroker)
      .replace(/\]\(https?:.*$/i, '')
      .replace(/[\]\)]+$/g, '')
      .trim();
    const hasValidBroker =
      Boolean(cleanBroker) &&
      !cleanBroker.includes('{{') &&
      !cleanBroker.includes('}}');

    const rawDot = (params.get('dot') || sessionStorage.getItem('rl_referring_dot') || '')
      .replace(/[^0-9]/g, '')
      .trim();

    const matchedProfile = DEMO_FLEET_PROFILES[targetName];

    return {
      companyName: matchedProfile?.company || targetName,
      tierName: matchedProfile?.tier || userTier,
      initialVehicles: matchedProfile?.vehicles || DEFAULT_VEHICLES,
      showBrokerBackLink: Boolean(onNavigatePortfolio || isFromBroker),
      referringBroker: hasValidBroker ? cleanBroker : '',
      usdotNumber: rawDot,
      isDemoMode: params.get('demo') === 'true' || isFromBroker || hasValidUrlFleet,
    };
  }, [userCompany, userTier, onNavigatePortfolio]);

  const [vehicles, setVehicles] = useState<MonitoredVehicle[]>(
    resolvedFleetInfo.initialVehicles
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'OPEN' | 'SCHEDULED' | 'CLEARED'>('ALL');
  const [selectedTerminal, setSelectedTerminal] = useState<string>('ALL');
  const [syncingVin, setSyncingVin] = useState<string | null>(null);

  const [activeWorkflowStep, setActiveWorkflowStep] = useState<number>(1);
  const capacitySectionRef = useRef<HTMLDivElement | null>(null);
  const rosterTableRef = useRef<HTMLDivElement | null>(null);
  const csvFileInputRef = useRef<HTMLInputElement | null>(null);

  const [isScanOpen, setIsScanOpen] = useState(false);
  const [isScanningNhtsa, setIsScanningNhtsa] = useState(false);
  const [scanFeedbackBanner, setScanFeedbackBanner] = useState<string | null>(null);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [isDraggingCsv, setIsDraggingCsv] = useState(false);
  const [uploadedCsvFileName, setUploadedCsvFileName] = useState<string | null>(null);
  const [isBulkScrubbingCsv, setIsBulkScrubbingCsv] = useState(false);
  const [bulkScrubProgress, setBulkScrubProgress] = useState<string>('');
  const [isInternalShareOpen, setIsInternalShareOpen] = useState(false);
  const [isPricingOpen, setIsPricingOpen] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [scanVinInput, setScanVinInput] = useState('');
  const [scanTerminalInput, setScanTerminalInput] = useState('');
  const [csvRawText, setCsvRawText] = useState('');

  const [isExportingPDF, setIsExportingPDF] = useState(false);

  // Fleetio OAuth & Live Sync State
  const [fleetioStatus, setFleetioStatus] = useState<{
    connected: boolean;
    mode: string | null;
    organization_id?: string;
  }>({ connected: false, mode: null });
  const [isSyncingFleetio, setIsSyncingFleetio] = useState(false);

  const [selectedCarrier, setSelectedCarrier] = useState<string>(CARRIER_PRESETS[0].name);
  const [riskOfficerName, setRiskOfficerName] = useState<string>('Dennis Vance, VP Safety & Risk');
  const [riskOfficerEmail, setRiskOfficerEmail] = useState<string>('safety@vanguardfreight.com');
  const [riskOfficerPhone, setRiskOfficerPhone] = useState<string>('(214) 555-0144');

  const activePersona = resolvedFleetInfo.showBrokerBackLink ? 'broker_to_fleet' : 'fleet';

  const resolveFleetioOrgId = useCallback(() => {
    const params = new URLSearchParams(window.location.search);
    return (
      params.get('org') ||
      localStorage.getItem('fleetio_org_id') ||
      resolvedFleetInfo.companyName.toLowerCase().replace(/[^a-z0-9]+/g, '-')
    );
  }, [resolvedFleetInfo.companyName]);

  const getActiveFleetioSlug = () => {
    return (
      localStorage.getItem('fleetio_account_token') ||
      FLEETIO_ACCOUNT_SLUG ||
      '0827581100'
    );
  };

  const fetchMonitoredVehicles = useCallback(async () => {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('demo') === 'true') return;

      const orgId = resolveFleetioOrgId();
      const {
        data: { user },
      } = await supabase.auth.getUser();

      let query = supabase.from('monitored_vehicles').select('*');
      if (user && orgId) {
        query = query.or(`profile_id.eq.${user.id},organization_id.eq.${orgId}`);
      } else if (user) {
        query = query.eq('profile_id', user.id);
      } else if (orgId) {
        query = query.eq('organization_id', orgId);
      } else {
        return;
      }

      const { data, error } = await query;

      if (!error && data && data.length > 0) {
        const slug = getActiveFleetioSlug();
        const mappedVehicles: MonitoredVehicle[] = data.map((item: any, idx: number) => {
          const rawStatus = String(item.compliance_status || item.status || '').toUpperCase();
          const normalizedStatus: 'OPEN' | 'SCHEDULED' | 'CLEARED' =
            rawStatus === 'OPEN' || rawStatus === 'ACTIVE'
              ? 'OPEN'
              : rawStatus === 'SCHEDULED'
              ? 'SCHEDULED'
              : 'CLEARED';

          const woRaw = item.work_order_id || '';
          const woNum = String(woRaw).replace(/[^0-9]/g, '');

          return {
            id: item.id || `veh-${idx}`,
            vin: item.vin,
            unit_number: item.unit_number || `UNIT-${100 + idx}`,
            make: (item.make || 'COMMERCIAL').toUpperCase(),
            model: (item.model || 'VEHICLE').toUpperCase(),
            year: item.year || 2023,
            terminal: item.terminal || 'Dallas Hub (TX)',
            division: item.division || 'Fleetio Live Sync',
            campaign_id: item.campaign_id || 'CLEAN',
            safety_recall_details:
              item.safety_recall_details || 'No Open NHTSA Defect Campaigns',
            compliance_status: normalizedStatus,
            punitive_exposure:
              typeof item.punitive_exposure === 'number'
                ? item.punitive_exposure
                : normalizedStatus === 'OPEN'
                ? 250000
                : 0,
            miles_since_detection: item.miles_since_detection ?? 0,
            days_open: item.days_open ?? 0,
            ecosystem_feeds: item.fleetio_vehicle_id
              ? ['FLEETIO LIVE', 'NHTSA']
              : normalizedStatus === 'OPEN'
              ? ['NHTSA', 'CUSTODY LOG']
              : ['NHTSA', 'VERIFIED'],
            remedy_logistics:
              item.remedy_logistics ||
              (normalizedStatus === 'OPEN'
                ? 'Exposed • Shop Work Order Needed'
                : 'Custody Verified • Audit Ready'),
            work_order_id: woRaw || undefined,
            fleetio_wo_url:
              item.fleetio_wo_url ||
              (woNum
                ? `https://secure.fleetio.com/${slug}/work_orders/${woNum}`
                : `https://secure.fleetio.com/${slug}/work_orders`),
          };
        });
        setVehicles(mappedVehicles);
      }
    } catch (err) {
      console.warn('Using default demo vehicles:', err);
    }
  }, [resolveFleetioOrgId]);

  useEffect(() => {
    const rawSearch = window.location.search.replace(/&;/g, '&').replace(/\]\(https?:.*$/i, '');
    const params = new URLSearchParams(rawSearch);
    const isFromBroker = params.get('from') === 'broker';
    const urlCampaign = (params.get('utm_campaign') || params.get('campaign') || '').trim();
    const urlSource = (params.get('utm_source') || '').trim();
    const urlMedium = (params.get('utm_medium') || '').trim();
    const urlBroker = resolvedFleetInfo.referringBroker;
    const urlDot = resolvedFleetInfo.usdotNumber;
    const urlEmail = (params.get('email') || params.get(';email') || '')
      .replace(/[\]\)]+$/g, '')
      .trim()
      .toLowerCase();

    if (urlCampaign) {
      sessionStorage.setItem('rl_utm_campaign', urlCampaign);
      localStorage.setItem('rl_utm_campaign', urlCampaign);
    }
    if (urlSource) {
      sessionStorage.setItem('rl_utm_source', urlSource);
      localStorage.setItem('rl_utm_source', urlSource);
    }
    if (urlMedium) {
      sessionStorage.setItem('rl_utm_medium', urlMedium);
      localStorage.setItem('rl_utm_medium', urlMedium);
    }
    if (urlBroker) {
      sessionStorage.setItem('rl_referring_broker', urlBroker);
      localStorage.setItem('rl_referring_broker', urlBroker);
      sessionStorage.setItem('broker_name', urlBroker);
    }
    if (urlDot) {
      sessionStorage.setItem('rl_referring_dot', urlDot);
    }
    if (urlEmail && urlEmail.includes('@') && !urlEmail.includes('{{')) {
      sessionStorage.setItem('rl_prospect_email', urlEmail);
      setRiskOfficerEmail(urlEmail);
    }
    if (!isFromBroker && resolvedFleetInfo.companyName && resolvedFleetInfo.companyName !== 'Vanguard Freight Lines') {
      sessionStorage.setItem('rl_prospect_company', resolvedFleetInfo.companyName);
    }

    captureOutboundLead('fleet', 'Fleet Workspace Click').then(({ email }) => {
      if (email) {
        setRiskOfficerEmail(email);
      }
    });

    trackEvent({
      event: 'sandbox_opened',
      portal: 'fleet',
      metadata: {
        persona: activePersona,
        fleet_name: resolvedFleetInfo.companyName,
        from_broker: resolvedFleetInfo.showBrokerBackLink,
        referring_broker: urlBroker || undefined,
        usdot_number: urlDot || undefined,
        utm_campaign: urlCampaign || undefined,
        framing: 'single_chain_of_custody',
      },
    });
  }, [
    activePersona,
    resolvedFleetInfo.companyName,
    resolvedFleetInfo.showBrokerBackLink,
    resolvedFleetInfo.referringBroker,
    resolvedFleetInfo.usdotNumber,
  ]);

  useEffect(() => {
    setVehicles(resolvedFleetInfo.initialVehicles);
    setSelectedTerminal('ALL');
    setStatusFilter('ALL');
  }, [resolvedFleetInfo]);

  // Fleetio OAuth Callback Handler & Status Check
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const fleetioParam = params.get('fleetio');
    const returnedOrg = params.get('org');

    if (returnedOrg) {
      localStorage.setItem('fleetio_org_id', returnedOrg);
    }

    if (fleetioParam === 'connected') {
      const orgId = returnedOrg || resolveFleetioOrgId();
      setScanFeedbackBanner(
        'Fleetio Connected: OAuth authorization verified. Syncing active fleet VINs and work orders now...'
      );
      setFleetioStatus({
        connected: true,
        mode: 'oauth',
        organization_id: orgId,
      });
      trackAction('fleet', 'fleetio_oauth_connected', {
        persona: activePersona,
        organization_id: orgId,
      });

      const cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete('fleetio');
      cleanUrl.searchParams.delete('org');
      window.history.replaceState({}, '', cleanUrl.toString());

      // Refresh vehicles shortly after callback background task finishes
      const timer = setTimeout(() => {
        fetchMonitoredVehicles();
      }, 3500);
      return () => clearTimeout(timer);
    } else if (fleetioParam === 'error') {
      const reason = params.get('reason') || 'authorization_failed';
      setScanFeedbackBanner(`Fleetio Connection Issue: ${reason}. Please try connecting again.`);
    }

    const checkFleetioStatus = async () => {
      try {
        const orgId = resolveFleetioOrgId();
        const res = await fetch(
          `${apiBaseUrl}/api/v1/integrations/fleetio/status?organization_id=${encodeURIComponent(orgId)}`
        );
        if (res.ok) {
          const data = await res.json();
          setFleetioStatus(data);
        }
      } catch (err) {
        console.warn('Could not fetch Fleetio connection status:', err);
      }
    };

    checkFleetioStatus();
  }, [apiBaseUrl, activePersona, resolveFleetioOrgId, fetchMonitoredVehicles]);

  useEffect(() => {
    fetchMonitoredVehicles();
  }, [fetchMonitoredVehicles]);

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
    const orgId = resolveFleetioOrgId();
    localStorage.setItem('fleetio_org_id', orgId);
    trackAction('fleet', 'fleetio_oauth_started', {
      persona: activePersona,
      organization_id: orgId,
    });
    const redirectAfter = `${window.location.origin}${window.location.pathname}`;
    window.location.href = `${apiBaseUrl}/api/v1/integrations/fleetio/connect?organization_id=${encodeURIComponent(
      orgId
    )}&redirect_after=${encodeURIComponent(redirectAfter)}`;
  };

  const handleTriggerFleetioSync = async () => {
    setIsSyncingFleetio(true);
    const orgId = fleetioStatus.organization_id || resolveFleetioOrgId();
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
          profile_id: user?.id || null,
        }),
      });

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.detail || `HTTP ${res.status}`);
      }

      setScanFeedbackBanner(
        'Fleetio Sync Running: Pulling active VINs, matching NHTSA recalls, and checking open work orders...'
      );

      setTimeout(() => {
        fetchMonitoredVehicles();
      }, 3500);
    } catch (err: any) {
      setScanFeedbackBanner(`Fleetio Sync Error: ${err?.message || 'Unable to sync Fleetio'}`);
    } finally {
      setIsSyncingFleetio(false);
    }
  };

  const availableTerminals = useMemo(() => {
    const rawTerminals = vehicles
      .map((v) => v.terminal)
      .filter((t): t is string => Boolean(t && t.trim() !== ''));
    return ['ALL', ...Array.from(new Set(rawTerminals))];
  }, [vehicles]);

  const filteredVehicles = useMemo(() => {
    return vehicles.filter((v) => {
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

      return matchesSearch && matchesStatus && matchesTerminal;
    });
  }, [vehicles, searchQuery, statusFilter, selectedTerminal]);

  const filteredCriticalCount = useMemo(() => {
    return filteredVehicles.filter((v) => v.compliance_status === 'OPEN').length;
  }, [filteredVehicles]);

  const filteredExposure = useMemo(() => {
    return filteredVehicles
      .filter((v) => v.compliance_status === 'OPEN')
      .reduce((sum, v) => sum + (v.punitive_exposure || 0), 0);
  }, [filteredVehicles]);

  const normalizedTier = resolvedFleetInfo.tierName.toLowerCase();
  const vehicleLimit =
    normalizedTier === 'enterprise'
      ? 9999
      : normalizedTier === 'professional'
      ? 250
      : 100;
  const availableSlots = Math.max(0, vehicleLimit - vehicles.length);
  const capacityPercent = Math.min(100, Math.round((vehicles.length / vehicleLimit) * 100));

  const parsedRosterRows = useMemo(
    () => parseSmartRosterText(csvRawText),
    [csvRawText]
  );

  const getFleetioWorkOrderUrl = (vehicle?: MonitoredVehicle) => {
    const slug = getActiveFleetioSlug();
    if (vehicle?.fleetio_wo_url) {
      return vehicle.fleetio_wo_url;
    }
    return `https://secure.fleetio.com/${slug}/work_orders`;
  };

  const handleRemediateInFleetio = () => {
    setStatusFilter('OPEN');
    setActiveWorkflowStep(3);
    const openDefectVehicle = vehicles.find((v) => v.compliance_status === 'OPEN');
    trackAction('fleet', 'fleet_shop_workorder_routed', {
      persona: activePersona,
      workflow_step: 3,
      source: 'banner_cta',
      unit_number: openDefectVehicle?.unit_number || 'UNIT-101',
      work_order_id: openDefectVehicle?.work_order_id || 'WO #22',
    });
    window.open(
      getFleetioWorkOrderUrl(openDefectVehicle),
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
    setActiveWorkflowStep(4);
    trackEvent({
      event: 'sync_status_clicked',
      portal: 'fleet',
      metadata: {
        persona: activePersona,
        workflow_step: 4,
        vin,
        unit_number: targetVeh?.unit_number,
        previous_status: targetVeh?.compliance_status,
      },
    });

    setSyncingVin(vin);
    setTimeout(() => {
      setVehicles((prev) =>
        prev.map((v) => {
          if (v.vin === vin) {
            if (v.compliance_status === 'OPEN') {
              return {
                ...v,
                compliance_status: 'SCHEDULED',
                punitive_exposure: 0,
                remedy_logistics: 'In Shop Custody • Bay Reserved',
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
              };
            }
          }
          return v;
        })
      );
      setSyncingVin(null);
    }, 900);
  };

  const scrubSingleVinWithNhtsa = async (
    row: ParsedRosterRow,
    fallbackIndex: number,
    slug: string
  ): Promise<{ vehicle: MonitoredVehicle; recallCount: number }> => {
    const cleanVin = row.vin.trim().toUpperCase();
    let decodedMake = 'COMMERCIAL';
    let decodedModel = 'POWER UNIT';
    let decodedYear = 2023;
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
      ecosystem_feeds: isCriticalOpen ? ['NHTSA LIVE', 'CUSTODY LOG'] : ['NHTSA LIVE', 'VERIFIED'],
      remedy_logistics: isCriticalOpen
        ? 'Exposed • Route Shop Work Order'
        : 'Custody Verified • Zero Open Recalls',
      work_order_id: isCriticalOpen ? 'WO #22' : 'WO #25',
      fleetio_wo_url: isCriticalOpen
        ? `https://secure.fleetio.com/${slug}/work_orders/22`
        : `https://secure.fleetio.com/${slug}/work_orders/25`,
    };

    return { vehicle, recallCount };
  };

  const handleAddVin = async () => {
    const cleanVin = scanVinInput.trim().toUpperCase();
    if (!cleanVin) return;

    setIsScanningNhtsa(true);
    setActiveWorkflowStep(1);
    const slug = getActiveFleetioSlug();

    const { vehicle: newEntry, recallCount } = await scrubSingleVinWithNhtsa(
      {
        vin: cleanVin,
        terminal: scanTerminalInput.trim() || undefined,
      },
      0,
      slug
    );

    trackAction('fleet', 'fleet_single_vin_checked', {
      persona: activePersona,
      workflow_step: 1,
      vin_prefix: cleanVin.slice(0, 8),
      decoded_make: newEntry.make,
      decoded_model: newEntry.model,
      decoded_year: newEntry.year,
      recall_matches: recallCount,
      punitive_exposure: newEntry.punitive_exposure,
    });

    setVehicles((prev) => [newEntry, ...prev]);
    setScanFeedbackBanner(
      newEntry.compliance_status === 'OPEN'
        ? `Custody Created: ${newEntry.year} ${newEntry.make} ${newEntry.model} (${cleanVin}) matched ${recallCount} open recall(s) — $250,000 exposure flagged.`
        : `Custody Checked: ${newEntry.year} ${newEntry.make} ${newEntry.model} (${cleanVin}) shows 0 open NHTSA recalls.`
    );
    setIsScanningNhtsa(false);
    setScanVinInput('');
    setScanTerminalInput('');
    setIsScanOpen(false);
  };

  const handleCsvFileSelected = (file?: File | null) => {
    if (!file) return;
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

  const handleCsvImport = async () => {
    if (parsedRosterRows.length === 0) return;

    setIsBulkScrubbingCsv(true);
    setActiveWorkflowStep(1);
    const slug = getActiveFleetioSlug();
    const batch = parsedRosterRows.slice(0, 25);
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
      const totalBatchExposure = openUnitsCount * 250000;

      trackAction('fleet', 'fleet_csv_batch_scrubbed', {
        persona: activePersona,
        workflow_step: 1,
        file_name: uploadedCsvFileName || 'pasted_roster',
        vin_count: importedVehicles.length,
        open_recall_count: openUnitsCount,
        liability_exposure_usd: totalBatchExposure,
      });

      setScanFeedbackBanner(
        openUnitsCount > 0
          ? `Roster Scrub Complete (${importedVehicles.length} VINs): ${openUnitsCount} unit(s) flagged with open federal NHTSA recalls ($${totalBatchExposure.toLocaleString()} exposure).`
          : `Roster Scrub Complete (${importedVehicles.length} VINs): 0 open federal NHTSA recalls detected across uploaded units.`
      );
    }

    setIsBulkScrubbingCsv(false);
    setBulkScrubProgress('');
    setUploadedCsvFileName(null);
    setCsvRawText('');
    setIsImportOpen(false);
  };

  const handleCopyUnderwriterLink = () => {
    const bearerUrl = `${window.location.origin}${buildCustodyLockerUrl(
      resolvedFleetInfo.companyName
    )}`;
    navigator.clipboard.writeText(bearerUrl);
    setCopiedLink(true);
    trackEvent({
      event: 'underwriter_link_copied',
      portal: 'fleet',
      metadata: { persona: activePersona, workflow_step: 5, fleet_name: resolvedFleetInfo.companyName },
    });
    setTimeout(() => setCopiedLink(false), 2500);
  };

  const handleShareClick = () => {
    setActiveWorkflowStep(5);
    trackEvent({
      event: 'share_underwriter_modal_opened',
      portal: 'fleet',
      metadata: { persona: activePersona, workflow_step: 5, fleet_name: resolvedFleetInfo.companyName },
    });
    if (onOpenShareModal) {
      onOpenShareModal();
    } else {
      setIsInternalShareOpen(true);
    }
  };

  const handleOpenPricing = (source: string) => {
    trackAction('fleet', 'pricing_modal_opened', {
      persona: activePersona,
      source,
      fleet_name: resolvedFleetInfo.companyName,
    });
    setIsPricingOpen(true);
  };

  const handleExportLossControlPDF = async () => {
    setIsExportingPDF(true);
    setActiveWorkflowStep(5);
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
    });

    try {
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
      console.error('Direct PDF export error, falling back to fleet custody locker print:', err);
      window.open(buildCustodyLockerUrl(targetFleet, true), '_blank');
    } finally {
      setIsExportingPDF(false);
    }
  };

  const handleSelectWorkflowStep = (stepNumber: number) => {
    setActiveWorkflowStep(stepNumber);
    trackEvent({
      event: 'fleet_workflow_step_selected',
      portal: 'fleet',
      metadata: {
        persona: activePersona,
        workflow_step: stepNumber,
        fleet_name: resolvedFleetInfo.companyName,
      },
    });

    if (stepNumber === 1) {
      capacitySectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      setIsScanOpen(true);
      return;
    }

    if (stepNumber === 2 || stepNumber === 3) {
      setStatusFilter('OPEN');
      rosterTableRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }

    if (stepNumber === 4) {
      setStatusFilter('SCHEDULED');
      rosterTableRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }

    if (stepNumber === 5) {
      handleShareClick();
    }
  };

  return (
    <div className="w-full text-slate-100 font-sans space-y-5">
      {/* STICKY ACTIVATE WORKSPACE BANNER */}
      <StickyActivateBanner
        portal="fleet"
        companyName={resolvedFleetInfo.companyName}
        isPaidActive={!resolvedFleetInfo.isDemoMode && userTier !== 'demo'}
        onActivateClick={() => setIsPricingOpen(true)}
        className="rounded-xl border border-cyan-500/30"
      />

      {/* STREAMLINED HEADER & BREADCRUMBS */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-800/90 pb-4">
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
            {fleetioStatus.connected && (
              <span className="inline-flex items-center gap-1.5 text-sky-300 text-[11px] font-mono bg-sky-950/60 border border-sky-700/70 px-2.5 py-0.5 rounded-full">
                <span className="w-1.5 h-1.5 rounded-full bg-sky-400" />
                Fleetio Connected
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
          <p className="text-slate-400 text-xs sm:text-sm mt-1">
            Live NHTSA VIN recall tracking, shop work-order closeout, and underwriter-ready custody proof.
          </p>
        </div>

        {/* Clean Action Header */}
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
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
                <span>Export Custody PDF</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* COMPACT INLINE CHAIN-OF-CUSTODY STEPPER */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-900/70 border border-slate-800 px-4 py-2.5 font-mono text-xs">
        <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
          Custody Stage:
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {FLEET_CUSTODY_STEPS.map((item, idx) => {
            const isActive = activeWorkflowStep === item.step;
            return (
              <React.Fragment key={item.step}>
                <button
                  type="button"
                  onClick={() => handleSelectWorkflowStep(item.step)}
                  title={item.hint}
                  className={`px-2.5 py-1 rounded-lg border transition cursor-pointer flex items-center gap-1.5 ${
                    isActive
                      ? 'bg-cyan-950/80 border-cyan-500/70 text-cyan-300 font-bold'
                      : 'bg-slate-950/60 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                  }`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${isActive ? 'bg-cyan-400' : 'bg-slate-600'}`} />
                  <span>{item.step}. {item.title}</span>
                </button>
                {idx < FLEET_CUSTODY_STEPS.length - 1 && (
                  <ChevronRight className="w-3.5 h-3.5 text-slate-600 hidden md:inline" />
                )}
              </React.Fragment>
            );
          })}
        </div>
      </div>

      {/* Live VIN Scan / Roster Scrub / Fleetio Sync Feedback Banner */}
      {scanFeedbackBanner && (
        <div className="p-3.5 rounded-xl bg-cyan-950/60 border border-cyan-500/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs font-mono text-cyan-200">
          <span>{scanFeedbackBanner}</span>
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => handleOpenPricing('post_vin_scan_banner')}
              className="px-3 py-1 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold cursor-pointer"
            >
              Start Continuous Custody →
            </button>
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

      {/* Critical Defect Exposure Alert Banner */}
      {filteredCriticalCount > 0 && (
        <div className="p-4 rounded-xl bg-gradient-to-r from-red-950/60 via-red-900/30 to-slate-900/80 border border-red-800/70 shadow-lg flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <span className="text-xl mt-0.5 font-mono font-bold text-red-400">!</span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-sm text-red-200 font-mono tracking-wide">
                  {filteredCriticalCount} OPEN RECALL EXPOSURE ALERT(S)
                </span>
                <span className="px-2 py-0.5 text-[10px] font-bold uppercase bg-red-950 text-red-400 border border-red-700/80 rounded">
                  Active Liability
                </span>
                <span className="px-2 py-0.5 text-[10px] font-bold uppercase bg-red-950 text-red-300 border border-red-700/80 rounded font-mono">
                  ${filteredExposure.toLocaleString()} Open Exposure Flagged
                </span>
              </div>
              <p className="text-xs text-slate-300 mt-1">
                Units with open safety recalls carry active compliance and liability exposure until routed to repair, completed, and verified in the custody log.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleRemediateInFleetio}
              className="whitespace-nowrap px-4 py-2 bg-red-600 hover:bg-red-500 text-white rounded-lg text-xs font-bold transition shadow cursor-pointer font-mono"
              title="Open shop work order"
            >
              Open Shop Work Order ↗
            </button>
            <button
              type="button"
              onClick={() => handleOpenPricing('exposure_banner_cta')}
              className="whitespace-nowrap px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-emerald-300 border border-emerald-600/60 rounded-lg text-xs font-bold transition cursor-pointer font-mono"
            >
              See Custody Plans →
            </button>
          </div>
        </div>
      )}

      {/* Top Metric Cards */}
      <div ref={capacitySectionRef} className="grid grid-cols-1 lg:grid-cols-2 gap-6 scroll-mt-16">
        <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-5 shadow-lg relative overflow-hidden flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2 text-xs font-mono font-bold text-slate-400 uppercase tracking-wider">
                <span>OPEN RECALL EXPOSURE</span>
              </div>
              {filteredCriticalCount > 0 ? (
                <span className="px-2 py-0.5 text-[10px] font-bold uppercase bg-red-950/80 text-red-400 border border-red-800 rounded">
                  {filteredCriticalCount} Open Unit(s)
                </span>
              ) : (
                <span className="px-2 py-0.5 text-[10px] font-bold uppercase bg-emerald-950/80 text-emerald-400 border border-emerald-800 rounded">
                  Custody Clear
                </span>
              )}
            </div>

            <h3 className="text-sm font-semibold text-slate-200">
              {filteredCriticalCount > 0
                ? 'Unremediated Recall Exposure'
                : 'Verified Fleet Custody Posture'}
            </h3>

            <div className="mt-3 flex items-baseline gap-2">
              <span
                className={`text-3xl md:text-4xl font-extrabold font-mono tracking-tight ${
                  filteredExposure > 0 ? 'text-red-500' : 'text-emerald-400'
                }`}
              >
                ${filteredExposure.toLocaleString()}
              </span>
              <span className="text-xs text-slate-500 uppercase font-mono">
                {filteredExposure > 0 ? 'Active Recall Liability' : 'No Open Recall Exposure'}
              </span>
            </div>
          </div>

          <div className="mt-4 pt-3 border-t border-slate-800/80 flex items-center justify-between text-xs">
            <span className="text-slate-400">
              {selectedTerminal === 'ALL'
                ? 'Scoped Fleet Custody View'
                : `Filtered Hub: ${selectedTerminal}`}
            </span>
            <button
              type="button"
              onClick={handleRemediateInFleetio}
              className="text-cyan-400 hover:text-cyan-300 font-medium cursor-pointer transition bg-transparent border-0 p-0 text-xs"
            >
              {filteredExposure > 0
                ? 'Advance shop work order ↗'
                : 'Audit trail up to date ✓'}
            </button>
          </div>
        </div>

        <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-5 shadow-lg relative overflow-hidden flex flex-col justify-between">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2 text-xs font-mono font-bold text-slate-400 uppercase tracking-wider">
                <span>MONITORED VIN CUSTODY POOL</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {fleetioStatus.connected ? (
                  <button
                    type="button"
                    disabled={isSyncingFleetio}
                    onClick={handleTriggerFleetioSync}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-sky-500/20 hover:bg-sky-500/30 disabled:opacity-50 text-sky-300 text-xs font-bold font-mono rounded border border-sky-500/50 transition cursor-pointer"
                    title="Sync vehicles & work orders from Fleetio"
                  >
                    <RefreshCw className={`w-3 h-3 ${isSyncingFleetio ? 'animate-spin' : ''}`} />
                    <span>{isSyncingFleetio ? 'Syncing Fleetio...' : 'Sync Fleetio'}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleConnectFleetio}
                    className="px-2.5 py-1 bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-bold font-mono rounded transition cursor-pointer"
                  >
                    Connect Fleetio
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    trackEvent({
                      event: 'scan_vin_modal_opened',
                      portal: 'fleet',
                      metadata: { persona: activePersona, source: 'capacity_card' },
                    });
                    setIsScanOpen(true);
                  }}
                  className="px-2.5 py-1 bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-300 text-xs font-bold font-mono rounded border border-cyan-500/50 transition cursor-pointer"
                >
                  + Scan VIN
                </button>
                <button
                  type="button"
                  onClick={() => {
                    trackEvent({
                      event: 'csv_import_modal_opened',
                      portal: 'fleet',
                      metadata: { persona: activePersona },
                    });
                    setIsImportOpen(true);
                  }}
                  className="px-2.5 py-1 bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 text-xs font-bold font-mono rounded border border-emerald-500/50 transition cursor-pointer"
                >
                  + Drop Roster (.CSV)
                </button>
              </div>
            </div>

            <div className="flex items-baseline gap-2">
              <span className="text-2xl md:text-3xl font-extrabold font-mono text-white">
                {vehicles.length} / {vehicleLimit} Units
              </span>
              <span className="text-xs font-mono text-cyan-400 font-bold uppercase">
                ({resolvedFleetInfo.tierName.toUpperCase()})
              </span>
            </div>

            <div className="w-full bg-slate-800 rounded-full h-2 mt-3 overflow-hidden">
              <div
                className="bg-cyan-500 h-2 rounded-full transition-all duration-500"
                style={{ width: `${Math.max(2, capacityPercent)}%` }}
              />
            </div>
          </div>

          <div className="mt-4 pt-3 border-t border-slate-800/80 flex items-center justify-between text-xs text-slate-400 font-mono">
            <span>VINs + Closeout + Audit Proof</span>
            <button
              type="button"
              onClick={() => handleOpenPricing('capacity_card_upgrade')}
              className="text-emerald-400 hover:text-emerald-300 font-semibold cursor-pointer bg-transparent border-0 p-0 text-xs"
            >
              Compare Plans ($495+) ↗
            </button>
          </div>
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

      {/* Custody & Roster Evidence Locker Table */}
      <div
        ref={rosterTableRef}
        className="bg-slate-900/90 border border-slate-800 rounded-xl overflow-hidden shadow-2xl scroll-mt-16"
      >
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="bg-slate-950/80 border-b border-slate-800 text-[10px] uppercase font-mono tracking-wider text-slate-400">
                <th className="py-3.5 px-4 font-bold">Vehicle / VIN</th>
                <th className="py-3.5 px-4 font-bold">Make &amp; Model</th>
                <th className="py-3.5 px-4 font-bold">Recall &amp; Custody Match</th>
                <th className="py-3.5 px-4 font-bold">Custody Sources</th>
                <th className="py-3.5 px-4 font-bold">Custody &amp; Remedy Trail</th>
                <th className="py-3.5 px-4 font-bold">Custody State</th>
                <th className="py-3.5 px-4 font-bold text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 font-sans">
              {filteredVehicles.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-slate-500 font-mono text-xs">
                    No vehicles found matching current search and terminal filters.
                  </td>
                </tr>
              ) : (
                filteredVehicles.map((vehicle) => {
                  const isSyncing = syncingVin === vehicle.vin;
                  const hasExposureMetrics =
                    vehicle.compliance_status !== 'CLEARED' &&
                    ((vehicle.miles_since_detection ?? 0) > 0 || (vehicle.days_open ?? 0) > 0);

                  return (
                    <tr
                      key={vehicle.id}
                      className="hover:bg-slate-800/40 transition duration-150"
                    >
                      <td className="py-4 px-4 whitespace-nowrap">
                        <div className="font-bold text-white font-mono text-xs">
                          {vehicle.unit_number || 'UNIT-UNASSIGNED'}
                        </div>
                        <div className="text-[11px] text-slate-400 font-mono tracking-wider">
                          {vehicle.vin}
                        </div>
                        {vehicle.terminal && (
                          <div className="mt-1 flex items-center gap-1">
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-mono bg-slate-800 text-cyan-300 border border-slate-700">
                              {vehicle.terminal}
                            </span>
                            {vehicle.division && (
                              <span className="text-[9px] text-slate-500 font-mono hidden md:inline">
                                ({vehicle.division})
                              </span>
                            )}
                          </div>
                        )}
                      </td>

                      <td className="py-4 px-4 whitespace-nowrap">
                        <div className="font-bold text-slate-200 uppercase text-xs">
                          {vehicle.make}
                        </div>
                        <div className="text-[11px] text-slate-400 uppercase">
                          {vehicle.model} {vehicle.year}
                        </div>
                      </td>

                      <td className="py-4 px-4 max-w-xs">
                        <div
                          className={`font-bold font-mono text-xs ${
                            vehicle.compliance_status === 'OPEN'
                              ? 'text-red-400'
                              : vehicle.compliance_status === 'SCHEDULED'
                              ? 'text-amber-400'
                              : 'text-slate-300'
                          }`}
                        >
                          {vehicle.safety_recall_details}
                        </div>
                        <div className="text-[10px] text-slate-500 mt-0.5">
                          {vehicle.compliance_status === 'OPEN'
                            ? 'Open Custody • Remediation Required'
                            : vehicle.compliance_status === 'SCHEDULED'
                            ? 'Maintenance Handoff Active'
                            : 'Custody Verified • No Open Defect'}
                        </div>
                      </td>

                      <td className="py-4 px-4 whitespace-nowrap">
                        <div className="flex flex-wrap gap-1">
                          {(vehicle.ecosystem_feeds || ['NHTSA', 'CUSTODY LOG']).map((feed) => (
                            <span
                              key={feed}
                              className={`px-1.5 py-0.5 rounded text-[9px] font-bold font-mono border ${
                                feed.includes('NHTSA') || feed.includes('VERIFIED')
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

                      <td className="py-4 px-4 whitespace-nowrap text-xs text-slate-300">
                        <div>{vehicle.remedy_logistics}</div>
                        {hasExposureMetrics && (
                          <div className="text-[10px] font-mono text-cyan-300 mt-1">
                            {(vehicle.miles_since_detection ?? 0).toLocaleString()} mi since detection
                            {(vehicle.days_open ?? 0) > 0 ? ` • ${vehicle.days_open}d open` : ''}
                          </div>
                        )}
                      </td>

                      <td className="py-4 px-4 whitespace-nowrap">
                        {vehicle.compliance_status === 'OPEN' && (
                          <div>
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[10px] font-bold font-mono bg-red-950/80 text-red-400 border border-red-800">
                              ! EXPOSED
                            </span>
                            <div className="text-[10px] font-bold font-mono text-red-400 mt-1">
                              +${(vehicle.punitive_exposure / 1000).toFixed(0)}k Exposure
                            </div>
                          </div>
                        )}
                        {vehicle.compliance_status === 'SCHEDULED' && (
                          <div>
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[10px] font-bold font-mono bg-amber-950/80 text-amber-300 border border-amber-800">
                              SCHEDULED
                            </span>
                            <div className="text-[10px] font-mono text-slate-400 mt-1">
                              In Shop Custody
                            </div>
                          </div>
                        )}
                        {vehicle.compliance_status === 'CLEARED' && (
                          <div>
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[10px] font-bold font-mono bg-emerald-950/80 text-emerald-300 border border-emerald-800">
                              VERIFIED
                            </span>
                            <div className="text-[10px] font-mono text-emerald-400/80 mt-1">
                              Custody Closed
                            </div>
                          </div>
                        )}
                      </td>

                      <td className="py-4 px-4 whitespace-nowrap text-right">
                        <div className="flex items-center justify-end gap-2">
                          {vehicle.work_order_id && (
                            <a
                              href={getFleetioWorkOrderUrl(vehicle)}
                              target="_blank"
                              rel="noreferrer"
                              onClick={() =>
                                trackAction('fleet', 'fleet_shop_workorder_routed', {
                                  persona: activePersona,
                                  workflow_step: 3,
                                  source: 'table_row',
                                  unit_number: vehicle.unit_number,
                                  vin: vehicle.vin,
                                  work_order_id: vehicle.work_order_id,
                                })
                              }
                              className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-cyan-300 rounded text-[11px] font-mono border border-slate-700 transition"
                              title="Open Shop Work Order"
                            >
                              {vehicle.work_order_id} ↗
                            </a>
                          )}
                          <button
                            type="button"
                            disabled={isSyncing || vehicle.compliance_status === 'CLEARED'}
                            onClick={() => handleSyncStatus(vehicle.vin)}
                            className={`px-2.5 py-1 rounded text-[11px] font-mono transition flex items-center gap-1 cursor-pointer ${
                              vehicle.compliance_status === 'CLEARED'
                                ? 'bg-slate-900 text-slate-600 border border-slate-800 cursor-not-allowed'
                                : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700'
                            }`}
                          >
                            <span>{isSyncing ? 'Syncing...' : 'Advance Custody'}</span>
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
      </div>

      {/* Modal 1: Live NHTSA Single VIN Scanner */}
      {isScanOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
          <div className="bg-slate-900 border border-cyan-500/40 rounded-xl max-w-md w-full p-6 shadow-2xl">
            <h3 className="text-lg font-bold text-white mb-1">Live NHTSA VIN Custody Check</h3>
            <p className="text-xs text-slate-400 mb-4">
              Decodes vehicle specs via NHTSA vPIC and checks active federal safety recall campaigns to start or verify custody.
            </p>

            <div className="space-y-3 font-mono text-xs">
              <div>
                <label className="block text-slate-400 mb-1">17-Digit Vehicle VIN</label>
                <input
                  type="text"
                  placeholder="e.g. 3AKJHHDR5KSKB7190"
                  value={scanVinInput}
                  onChange={(e) => setScanVinInput(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded text-slate-100 uppercase focus:outline-none focus:border-cyan-500"
                />
              </div>

              <div>
                <label className="block text-slate-400 mb-1">Assigned Terminal / Hub</label>
                <input
                  type="text"
                  placeholder="e.g. Dallas Hub (TX)"
                  value={scanTerminalInput}
                  onChange={(e) => setScanTerminalInput(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded text-slate-100 focus:outline-none focus:border-cyan-500"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-3 mt-6">
              <button
                type="button"
                disabled={isScanningNhtsa}
                onClick={() => setIsScanOpen(false)}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded text-xs transition cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isScanningNhtsa || !scanVinInput.trim()}
                onClick={handleAddVin}
                className="flex items-center gap-2 px-4 py-2 bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950 font-bold rounded text-xs transition cursor-pointer font-mono"
              >
                {isScanningNhtsa ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Querying NHTSA...</span>
                  </>
                ) : (
                  <span>Run Live NHTSA Audit</span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal 2: Drag-and-Drop Fleet Roster Uploader with Live NHTSA Batch Scrub */}
      {isImportOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
          <div className="bg-slate-900 border border-emerald-500/40 rounded-xl max-w-xl w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <span className="text-[10px] font-mono uppercase tracking-wider text-emerald-400 font-bold">
                  Instant Federal NHTSA Batch Scrub
                </span>
                <h3 className="text-lg font-bold text-white">
                  Upload or Paste Fleet VIN Roster (.CSV)
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Auto-detects VIN, Unit #, Terminal, and Division columns from Fleetio, Samsara, Geotab, or DOT spreadsheets and checks live federal NHTSA recalls.
                </p>
              </div>
              <button
                type="button"
                disabled={isBulkScrubbingCsv}
                onClick={() => setIsImportOpen(false)}
                className="text-slate-400 hover:text-white text-sm font-mono cursor-pointer"
              >
                ✕
              </button>
            </div>

            {/* Drag & Drop File Zone */}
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
              className={`border-2 border-dashed rounded-xl p-5 text-center cursor-pointer transition ${
                isDraggingCsv
                  ? 'border-emerald-400 bg-emerald-950/30'
                  : 'border-slate-700 hover:border-cyan-500/60 bg-slate-950/70'
              }`}
            >
              <input
                ref={csvFileInputRef}
                type="file"
                accept=".csv,.txt"
                onChange={(e) => handleCsvFileSelected(e.target.files?.[0])}
                className="hidden"
              />
              <Upload className="w-6 h-6 text-emerald-400 mx-auto mb-1.5" />
              <p className="text-xs font-bold text-slate-200 font-mono">
                {uploadedCsvFileName
                  ? `Loaded: ${uploadedCsvFileName}`
                  : 'Drag & drop your fleet .CSV file here, or click to browse'}
              </p>
              <p className="text-[11px] text-slate-500 mt-1">
                Scrubs up to 25 VINs per batch directly against live NHTSA vPIC &amp; Safety Recall APIs
              </p>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1 text-[11px] font-mono">
                <span className="text-slate-400">Or paste CSV / spreadsheet rows:</span>
                <span className="text-emerald-400 font-bold">
                  {parsedRosterRows.length} unique VIN{parsedRosterRows.length === 1 ? '' : 's'} detected
                  {parsedRosterRows.length > 25 ? ' (scrubbing first 25)' : ''}
                </span>
              </div>
              <textarea
                rows={5}
                value={csvRawText}
                onChange={(e) => setCsvRawText(e.target.value)}
                placeholder={`VIN, Unit#, Terminal, Division\n3AKJHHDR5KSKB7190, UNIT-501, Dallas Hub (TX), Southwest Division\n1FTBW2CM5KKA84112, UNIT-502, Chicago Terminal (IL), Midwest Division`}
                className="w-full p-3 bg-slate-950 border border-slate-800 rounded-lg text-xs font-mono text-slate-200 placeholder-slate-600 focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div className="flex items-center justify-between pt-1">
              <span className="text-[11px] text-slate-500 font-mono">
                Remaining pool slots: {availableSlots.toLocaleString()}
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={isBulkScrubbingCsv}
                  onClick={() => setIsImportOpen(false)}
                  className="px-4 py-2 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-300 rounded text-xs transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isBulkScrubbingCsv || parsedRosterRows.length === 0}
                  onClick={handleCsvImport}
                  className="flex items-center gap-2 px-4 py-2 bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-bold rounded text-xs transition cursor-pointer font-mono"
                >
                  {isBulkScrubbingCsv ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>{bulkScrubProgress || 'Scrubbing NHTSA...'}</span>
                    </>
                  ) : (
                    <span>
                      Run Live NHTSA Scrub ({Math.min(25, parsedRosterRows.length)} VINs)
                    </span>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal 3: Co-Branded Custody Evidence Locker */}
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

            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2">
              <span className="text-emerald-400 text-xs font-mono">
                Custody audit trail &amp; co-branding active
              </span>

              <div className="flex items-center gap-2 w-full sm:w-auto">
                <button
                  type="button"
                  onClick={handleCopyUnderwriterLink}
                  className="flex-1 sm:flex-initial px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded text-xs font-mono transition cursor-pointer"
                >
                  {copiedLink ? 'Copied!' : 'Copy Link'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    trackEvent({
                      event: 'live_evidence_portal_opened',
                      portal: 'fleet',
                      metadata: { persona: activePersona, workflow_step: 5, fleet_name: resolvedFleetInfo.companyName },
                    });
                    window.open(buildCustodyLockerUrl(resolvedFleetInfo.companyName), '_blank');
                  }}
                  className="flex-1 sm:flex-initial px-4 py-2 bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold rounded text-xs font-mono transition cursor-pointer"
                >
                  Open Custody Portal ↗
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal 4: Transparent Pricing & Plans Modal */}
      <PricingUpgradeModal
        isOpen={isPricingOpen}
        onClose={() => setIsPricingOpen(false)}
        portal="fleet"
      />
    </div>
  );
};

export default TaskBoard;