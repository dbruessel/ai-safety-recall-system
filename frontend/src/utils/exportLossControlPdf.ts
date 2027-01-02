import { supabase } from '../supabaseClient';

export interface PdfVehicleTask {
  id?: string;
  unit_number: string;
  vin: string;
  make_model: string;
  campaign_number: string;
  component?: string;
  severity?: 'NUCLEAR' | 'HIGH' | 'MEDIUM' | 'LOW' | string;
  compliance_status: 'OPEN' | 'SCHEDULED' | 'CLEARED' | 'CLOSED' | string;
  fleetio_work_order?: string;
  additional_campaigns_count?: number;
  source_type?: 'LIVE_NHTSA' | 'SUPABASE_LEDGER' | 'ILLUSTRATIVE_MOCK';
  custody_links?: string; // e.g., "2/4"
}

export interface ExportLossControlPdfOptions {
  companyName?: string;
  providedTasks?: PdfVehicleTask[];
  preparedBy?: string;
  isPaid?: boolean;
  isDemoMode?: boolean;
  signingKeyId?: string;
  downloadJsonManifest?: boolean;
  sealEndpointUrl?: string; // e.g. '/api/broker/proof-bundles/seal'
  authBearerToken?: string;
}

export interface ServerSigningAttestation {
  sealed?: boolean;
  missing_prerequisites?: string[];
  signing?: {
    alg?: string;
    kid?: string;
    manifest_sha256?: string;
    sig?: string;
  };
}

export interface LossControlProofManifest {
  bundle_id: string;
  manifest_sha256: string;
  kid: string;
  as_of_utc: string;
  is_paid: boolean;
  is_demo_mode: boolean;
  sealed_for_underwriting: boolean;
  company_name: string;
  prepared_by: string | null;
  unique_vin_count: number;
  open_vin_count: number;
  modeled_exposure_usd: number;
  artifact_count: number;
  tasks: PdfVehicleTask[];
  server_signing?: ServerSigningAttestation;
}

interface ScoredRecall {
  campaign: string;
  component: string;
  rank: number;
  severity: 'NUCLEAR' | 'HIGH' | 'MEDIUM';
}

const DEMO_FALLBACK_VIN = '1FUJGLDR5MLKE1234';
const DEFAULT_SIGNING_KID = 'rl-export-2027-01';
const NUCLEAR_KEYWORDS = ['brake', 'steering', 'fuel', 'fire', 'axle', 'wheel', 'throttle'];
const HIGH_KEYWORDS = ['air bag', 'airbag', 'suspension', 'tire', 'driveshaft', 'seat belt'];

// Explicitly labeled illustrative rows (no NHTSA campaign numbers attached to VINs)
const DEFAULT_DEMO_BASELINE: PdfVehicleTask[] = [
  {
    unit_number: 'UNIT-101',
    vin: DEMO_FALLBACK_VIN,
    make_model: 'FREIGHTLINER CASCADIA 2023',
    campaign_number: 'ILLUSTRATIVE MOCK — NO NHTSA PULL',
    component: 'Illustrative demo record; run live VIN scrub for NHTSA match',
    severity: 'NUCLEAR',
    compliance_status: 'OPEN',
    fleetio_work_order: 'WO-DEMO-001',
    source_type: 'ILLUSTRATIVE_MOCK',
    custody_links: '1/4',
  },
  {
    unit_number: 'UNIT-204',
    vin: '1FT8W1Y85PKA54321',
    make_model: 'FORD TRANSIT VAN 2022',
    campaign_number: 'ILLUSTRATIVE MOCK — NO NHTSA PULL',
    component: 'Illustrative demo record; run live VIN scrub for NHTSA match',
    severity: 'HIGH',
    compliance_status: 'SCHEDULED',
    source_type: 'ILLUSTRATIVE_MOCK',
    custody_links: '1/4',
  },
  {
    unit_number: 'UNIT-309',
    vin: '5YJ3E1EA7MF987654',
    make_model: 'VOLVO VNL 860 2023',
    campaign_number: 'ILLUSTRATIVE MOCK — ZERO OPEN ITEMS',
    component: 'Illustrative demo record; connect telematics for seal',
    severity: 'LOW',
    compliance_status: 'CLEARED',
    source_type: 'ILLUSTRATIVE_MOCK',
    custody_links: '2/4',
  },
];

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeStatus(status?: string): 'CLEARED' | 'SCHEDULED' | 'OPEN' {
  const upper = (status || 'OPEN').toUpperCase();
  if (upper === 'CLEARED' || upper === 'CLOSED') return 'CLEARED';
  if (upper === 'SCHEDULED' || upper === 'IN PROGRESS') return 'SCHEDULED';
  return 'OPEN';
}

function stableStringify(obj: unknown): string {
  if (obj === null || typeof obj !== 'object') return JSON.stringify(obj);
  if (Array.isArray(obj)) return `[${obj.map(stableStringify).join(',')}]`;
  const record = obj as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(record[k])}`).join(',')}}`;
}

async function computeCanonicalSha256(payload: unknown): Promise<string> {
  const canonical = stableStringify(payload);
  const bytes = new TextEncoder().encode(canonical);
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  let h = 2166136261;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 16777619);
  }
  return `fnv1a_${(h >>> 0).toString(16).padStart(8, '0')}`;
}

function triggerJsonDownload(manifest: LossControlProofManifest) {
  if (typeof document === 'undefined' || typeof Blob === 'undefined') return;
  const blob = new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${manifest.bundle_id}_proof_manifest.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function getSealPrerequisites(params: {
  isPaid: boolean;
  effectiveDemoMode: boolean;
  tasks: PdfVehicleTask[];
}) {
  const hasMockRows = params.tasks.some((t) => t.source_type === 'ILLUSTRATIVE_MOCK');
  const hasWorkOrder = params.tasks.some((t) => Boolean(t.fleetio_work_order));

  return [
    {
      label: 'Paid RecallLogic account activated (unmasked VINs)',
      met: params.isPaid,
    },
    {
      label: 'Live VIN scrub & NHTSA match (no illustrative/demo rows)',
      met: !params.effectiveDemoMode && !hasMockRows && params.tasks.length > 0,
    },
    {
      label: 'Work-order / custody evidence attached to at least 1 unit',
      met: hasWorkOrder,
    },
  ];
}

export function formatExportVin(vin: string, isPaid: boolean): string {
  const clean = (vin || '').trim().toUpperCase();
  if (isPaid) return clean;
  return clean.length >= 11 ? `${clean.slice(0, 11)}******` : '***********';
}

export function parseVinBatch(rawInput: string, maxVins = 25): string[] {
  const tokens = rawInput
    .toUpperCase()
    .split(/[\s,;|\n\r\t]+/)
    .map((s) => s.replace(/[^A-HJ-NPR-Z0-9]/g, ''))
    .filter((s) => s.length === 17);

  return Array.from(new Set(tokens)).slice(0, maxVins);
}

export async function exportLossControlPdf(
  companyName: string = 'Standard Company',
  providedTasks?: PdfVehicleTask[],
  preparedBy?: string,
  isPaid: boolean = false,
  isDemoMode: boolean = false,
  options?: Pick<
    ExportLossControlPdfOptions,
    'signingKeyId' | 'downloadJsonManifest' | 'sealEndpointUrl' | 'authBearerToken'
  >
): Promise<LossControlProofManifest | void> {
  let tasks: PdfVehicleTask[] = providedTasks || [];
  let effectiveDemoMode = isDemoMode;

  if (!providedTasks || providedTasks.length === 0) {
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (user) {
        const { data: dbVehicles } = await supabase
          .from('monitored_vehicles')
          .select(
            'id, vin, unit_number, year, make, model, campaign_id, nhtsa_campaign_number, safety_recall_details, severity, compliance_status, status, work_order_id, fleetio_work_order'
          )
          .eq('profile_id', user.id);

        if (dbVehicles && dbVehicles.length > 0) {
          tasks = dbVehicles.map((v: any) => {
            const vin = String(v.vin || '').toUpperCase();
            const status = normalizeStatus(v.compliance_status || v.status);
            const wo = v.work_order_id || v.fleetio_work_order;
            return {
              id: v.id,
              unit_number: v.unit_number || `UNIT-${vin.slice(-4)}`,
              vin,
              make_model:
                `${v.year || ''} ${v.make || ''} ${v.model || ''}`.toUpperCase().trim() ||
                'AUDITED VEHICLE UNIT',
              campaign_number:
                v.campaign_id || v.nhtsa_campaign_number || 'NHTSA MONITORED • ZERO OPEN RECALLS',
              component: v.safety_recall_details || 'Continuous NHTSA Safety Ingestion Active',
              severity: (v.severity || (status === 'CLEARED' ? 'LOW' : 'HIGH')).toUpperCase(),
              compliance_status: status,
              fleetio_work_order: wo,
              source_type: 'SUPABASE_LEDGER',
              custody_links: wo ? '2/4' : '1/4',
            };
          });
        } else if (isDemoMode) {
          tasks = DEFAULT_DEMO_BASELINE;
        } else {
          tasks = [];
        }
      } else {
        effectiveDemoMode = true;
        tasks = DEFAULT_DEMO_BASELINE;
      }
    } catch {
      tasks = isDemoMode ? DEFAULT_DEMO_BASELINE : [];
    }
  }

  // Indicative severity model: highest severity per unique OPEN VIN (not verified repair cost)
  const exposureByVin = new Map<string, number>();
  tasks.forEach((task) => {
    if (normalizeStatus(task.compliance_status) === 'OPEN') {
      const sev = (task.severity || '').toUpperCase();
      const risk = sev === 'NUCLEAR' || sev === 'CRITICAL' ? 250000 : sev === 'HIGH' ? 50000 : 10000;
      exposureByVin.set(task.vin, Math.max(exposureByVin.get(task.vin) || 0, risk));
    }
  });

  let exposure = 0;
  exposureByVin.forEach((val) => {
    exposure += val;
  });

  const uniqueVinCount = new Set(tasks.map((t) => t.vin)).size;
  const prereqs = getSealPrerequisites({ isPaid, effectiveDemoMode, tasks });
  const missingPrereqs = prereqs.filter((p) => !p.met);
  const hasMockRows = tasks.some((t) => t.source_type === 'ILLUSTRATIVE_MOCK');
  const isShieldActive = exposure === 0;
  const sealedForUnderwriting = Boolean(
    isPaid && !effectiveDemoMode && !hasMockRows && tasks.length > 0 && missingPrereqs.length === 0
  );
  const formattedExposure = `$${exposure.toLocaleString()}`;

  const now = new Date();
  const asOfUtc = now.toISOString();
  const auditDate = now.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
  const kid = options?.signingKeyId || DEFAULT_SIGNING_KID;
  const artifactCount = tasks.filter((t) => Boolean(t.fleetio_work_order)).length;

  const manifestCore = {
    as_of_utc: asOfUtc,
    is_paid: isPaid,
    is_demo_mode: effectiveDemoMode,
    sealed_for_underwriting: sealedForUnderwriting,
    kid,
    company_name: companyName,
    prepared_by: preparedBy || null,
    unique_vin_count: uniqueVinCount,
    open_vin_count: exposureByVin.size,
    modeled_exposure_usd: exposure,
    artifact_count: artifactCount,
    tasks,
  };

  const manifestSha256 = await computeCanonicalSha256(manifestCore);
  const bundleId = sealedForUnderwriting
    ? `RL-CERT-${now.getUTCFullYear()}-${manifestSha256.slice(0, 8).toUpperCase()}`
    : `RL-PREVIEW-${manifestSha256.slice(0, 8).toUpperCase()}`;

  const manifest: LossControlProofManifest = {
    bundle_id: bundleId,
    manifest_sha256: `sha256:${manifestSha256}`,
    ...manifestCore,
  };

  if (options?.sealEndpointUrl && typeof fetch !== 'undefined') {
    try {
      const resp = await fetch(options.sealEndpointUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(options.authBearerToken ? { Authorization: `Bearer ${options.authBearerToken}` } : {}),
        },
        body: JSON.stringify({ manifest }),
      });
      if (resp.ok) {
        manifest.server_signing = (await resp.json()) as ServerSigningAttestation;
      }
    } catch {
      // Non-blocking: still allow local preview export + JSON manifest
    }
  }

  if (options?.downloadJsonManifest) {
    triggerJsonDownload(manifest);
  }

  const safeCompanyName = escapeHtml(companyName);
  const safePreparedBy = preparedBy ? escapeHtml(preparedBy) : '';

  const previewBannerHtml = sealedForUnderwriting
    ? ''
    : `
      <div class="preview-notice" style="text-align:left;">
        <div style="text-align:center;margin-bottom:4px;">
          UNSEALED PREVIEW — How to Reach Sealed Underwriting Status:
        </div>
        <ul style="margin:0;padding-left:18px;font-weight:600;line-height:1.4;">
          ${prereqs
            .map(
              (p) =>
                `<li>${p.met ? '✓' : '○'} ${escapeHtml(p.label)} ${
                  p.met ? '<em>(Complete)</em>' : '<strong>(Action needed)</strong>'
                }</li>`
            )
            .join('')}
        </ul>
        <div style="margin-top:4px;font-size:7pt;opacity:0.95;">
          Missing ${missingPrereqs.length} item(s) for server-sealed issuance. Upgrading to a paid account unlocks unmasked VINs and server-sealed underwriting bundles.
        </div>
      </div>
    `;

  const serverSigBadge = manifest.server_signing?.signing?.alg
    ? ` • Signed: <code>${escapeHtml(manifest.server_signing.signing.alg)}</code>`
    : '';

  const printWindow = window.open('', '_blank');
  if (!printWindow) {
    alert('Please allow popups to export the Underwriter Loss Control PDF.');
    return manifest;
  }

  const htmlContent = `
    <!DOCTYPE html>
    <html>
    <head>
      <title>RecallLogic Underwriter Loss Control Audit - ${safeCompanyName}</title>
      <style>
        @page { size: letter; margin: 12mm 14mm; }
        body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #0f172a; margin: 0; padding: 12px; font-size: 9.5pt; }
        .preview-notice {
          background: #fffbeb;
          border: 1px solid #fcd34d;
          color: #92400e;
          padding: 6px 10px;
          border-radius: 6px;
          font-size: 7.5pt;
          font-weight: 700;
          text-align: center;
          margin-bottom: 10px;
        }
        .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #0f172a; padding-bottom: 10px; margin-bottom: 12px; }
        .logo-area { font-family: monospace; font-size: 17pt; font-weight: 800; letter-spacing: -0.5px; }
        .logo-sub { font-size: 7.5pt; color: #475569; text-transform: uppercase; letter-spacing: 0.8px; font-weight: 600; margin-top: 2px; }
        .cert-meta { text-align: right; font-family: monospace; font-size: 8pt; color: #475569; line-height: 1.4; }
        .cert-id { font-weight: bold; color: #0f172a; font-size: 9pt; }
        .kpi-grid { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 10px; margin-bottom: 12px; }
        .kpi-card { border: 1px solid #cbd5e1; border-radius: 6px; padding: 9px 10px; background: #f8fafc; min-height: 58px; display: flex; flex-direction: column; justify-content: space-between; }
        .kpi-label { font-size: 7pt; text-transform: uppercase; letter-spacing: 0.5px; color: #64748b; font-weight: 700; margin-bottom: 2px; }
        .kpi-val { font-size: 12.5pt; font-weight: 800; font-family: monospace; }
        .status-pass { color: #059669; }
        .status-warn { color: #dc2626; }
        table { width: 100%; border-collapse: collapse; margin-top: 6px; font-size: 8pt; }
        th { text-align: left; background: #0f172a; color: #ffffff; padding: 6px 5px; font-size: 7pt; text-transform: uppercase; letter-spacing: 0.4px; }
        td { padding: 5px 5px; border-bottom: 1px solid #e2e8f0; vertical-align: middle; }
        tr:nth-child(even) { background-color: #f8fafc; }
        .badge { display: inline-block; padding: 2px 5px; border-radius: 3px; font-size: 6.5pt; font-weight: 700; text-transform: uppercase; font-family: monospace; }
        .badge-cleared { background: #dcfce7; color: #15803d; border: 1px solid #bbf7d0; }
        .badge-open { background: #fee2e2; color: #b91c1c; border: 1px solid #fecaca; }
        .badge-sched { background: #fef3c7; color: #b45309; border: 1px solid #fde68a; }
        .legal-box { margin-top: 12px; border: 1px solid #94a3b8; border-radius: 6px; padding: 8px 10px; font-size: 6.9pt; line-height: 1.35; color: #334155; background: #f1f5f9; }
        .sig-row { display: flex; justify-content: space-between; gap: 12px; margin-top: 12px; padding-top: 8px; border-top: 1px solid #cbd5e1; font-size: 7pt; font-family: monospace; flex-wrap: wrap; }
        @media print { body { padding: 0; } }
      </style>
    </head>
    <body>
      ${previewBannerHtml}
      <div class="header">
        <div>
          <div class="logo-area">${safePreparedBy ? safePreparedBy.toUpperCase() : 'RECALLLOGIC'}</div>
          <div class="logo-sub">${
            safePreparedBy
              ? 'Co-Branded Underwriter Loss-Control Summary • Powered by RecallLogic'
              : 'InsurTech Loss-Control Summary Report'
          }</div>
        </div>
        <div class="cert-meta">
          <div class="cert-id">${escapeHtml(bundleId)}</div>
          <div>Snapshot UTC: ${escapeHtml(asOfUtc)}</div>
          ${safePreparedBy ? `<div>Prepared By: <strong>${safePreparedBy}</strong></div>` : ''}
          <div>Insured Account: <strong>${safeCompanyName}</strong></div>
        </div>
      </div>

      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-label">Audited Power Units</div>
          <div class="kpi-val">${uniqueVinCount} Units</div>
          <div style="font-size: 7pt; line-height: 1.3; color: #475569; margin-top: 3px;">Federal NHTSA vPIC &amp; ODI Check</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Modeled Exposure Rating</div>
          <div class="kpi-val ${isShieldActive ? 'status-pass' : 'status-warn'}">
            ${isShieldActive ? 'NO OPEN EXPOSURE ($0)' : formattedExposure}
          </div>
          <div style="font-size: 7pt; line-height: 1.3; color: #475569; margin-top: 3px;">Indicative tier (not verified repair cost)</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Underwriter Review Posture</div>
          <div class="kpi-val ${isShieldActive ? 'status-pass' : 'status-warn'}">
            ${isShieldActive ? 'DOCUMENTATION COMPLETE' : 'ACTION REQUIRED'}
          </div>
          <div style="font-size: 7pt; line-height: 1.3; color: #475569; margin-top: 3px;">Subject to Carrier / Underwriter Review</div>
        </div>
      </div>

      <div style="font-size: 8.5pt; font-weight: bold; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 4px;">
        Audited Fleet Asset &amp; Primary Safety Recall Ledger (1 Row Per Power Unit)
      </div>

      <table>
        <thead>
          <tr>
            <th style="width: 11%;">Unit #</th>
            <th style="width: 21%;">VIN</th>
            <th style="width: 22%;">Asset Description</th>
            <th style="width: 34%;">Primary NHTSA Safety Campaign</th>
            <th style="width: 12%;">Status</th>
          </tr>
        </thead>
        <tbody>
          ${
            tasks.length === 0
              ? `<tr><td colspan="5" style="text-align:center;color:#64748b;padding:12px;">No vehicles registered for this account.</td></tr>`
              : tasks
                  .map((t) => {
                    const status = normalizeStatus(t.compliance_status);
                    const chainBadge = t.custody_links ? `Chain ${escapeHtml(t.custody_links)} • ` : '';
                    return `
            <tr>
              <td><strong>${escapeHtml(t.unit_number)}</strong></td>
              <td style="font-family: monospace; font-size: 7.5pt;">${escapeHtml(
                formatExportVin(t.vin, isPaid)
              )}</td>
              <td>${escapeHtml(t.make_model)}</td>
              <td>
                <strong>${escapeHtml(t.campaign_number)}</strong>
                ${
                  t.additional_campaigns_count && t.additional_campaigns_count > 0
                    ? ` <span style="font-size: 7pt; color: #b91c1c; font-family: monospace;">(+${t.additional_campaigns_count} more)</span>`
                    : ''
                }
                ${
                  t.fleetio_work_order
                    ? `<br><span style="font-size: 7pt; color: #0284c7;">Work Order (open/in-flight): ${escapeHtml(
                        t.fleetio_work_order
                      )}</span>`
                    : ''
                }
              </td>
              <td>
                <span class="badge ${
                  status === 'CLEARED'
                    ? 'badge-cleared'
                    : status === 'SCHEDULED'
                    ? 'badge-sched'
                    : 'badge-open'
                }">
                  ${chainBadge}${escapeHtml(status)}
                </span>
              </td>
            </tr>
          `;
                  })
                  .join('')
          }
        </tbody>
      </table>

      <div class="legal-box">
        <strong>UNDERWRITER &amp; DOCUMENTATION NOTICE:</strong>
        Reflects available NHTSA/fleet records as of ${escapeHtml(auditDate)} (${escapeHtml(asOfUtc)}).
        Modeled exposure uses indicative severity tiers per unique OPEN VIN ($250k critical/nuclear, $50k high, $10k other) and is distinct from verified repair invoices.
        Does not constitute binding coverage, legal advice, or guaranteed rate credits.
      </div>

      <div class="sig-row">
        <div>Generated By: <strong>${
          safePreparedBy ? `${safePreparedBy} • Powered by RecallLogic` : 'RecallLogic Loss-Control Reporting'
        }</strong></div>
        <div>Artifacts: <code>${artifactCount} WO linked</code> • Key: <code>${escapeHtml(kid)}</code> • Manifest: <code>${escapeHtml(
          manifest.manifest_sha256.slice(0, 23)
        )}...</code>${serverSigBadge}</div>
      </div>

      <script>
        window.onload = function() { window.print(); };
      </script>
    </body>
    </html>
  `;

  printWindow.document.open();
  printWindow.document.write(htmlContent);
  printWindow.document.close();
  return manifest;
}

export async function scrubVinsAndExportPdf(params: {
  vins: string[];
  accountName: string;
  preparedBy?: string;
  isPaid?: boolean;
  isDemoMode?: boolean;
  signingKeyId?: string;
  downloadJsonManifest?: boolean;
  sealEndpointUrl?: string;
  authBearerToken?: string;
}): Promise<PdfVehicleTask[]> {
  const {
    vins,
    accountName,
    preparedBy,
    isPaid = false,
    isDemoMode = false,
    signingKeyId,
    downloadJsonManifest,
    sealEndpointUrl,
    authBearerToken,
  } = params;
  const tasks: PdfVehicleTask[] = [];

  for (let idx = 0; idx < vins.length; idx++) {
    const vin = vins[idx];
    const unitNumber = `UNIT-${vin.slice(-4)}`;

    try {
      const decodeRes = await fetch(
        `https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/${vin}?format=json`
      );
      const decodeJson = await decodeRes.json();
      const v = decodeJson?.Results?.[0] || {};
      const year = (v.ModelYear || '').trim();
      const make = (v.Make || '').trim();
      const model = (v.Model || '').trim();
      const makeModel = `${make} ${model} ${year}`.toUpperCase().trim() || 'COMMERCIAL POWER UNIT';

      if (!year || !make || !model) {
        tasks.push({
          unit_number: unitNumber,
          vin,
          make_model: makeModel,
          campaign_number: 'VIN DECODE INCOMPLETE — VERIFY REGISTRATION',
          severity: 'LOW',
          compliance_status: 'OPEN',
          source_type: 'LIVE_NHTSA',
          custody_links: '0/4',
        });
        continue;
      }

      const recallRes = await fetch(
        `https://api.nhtsa.gov/recalls/recallsByVehicle?make=${encodeURIComponent(
          make
        )}&model=${encodeURIComponent(model)}&modelYear=${encodeURIComponent(year)}`
      );
      const recallJson = await recallRes.json();
      const recalls: Record<string, string>[] = Array.isArray(recallJson?.results)
        ? recallJson.results
        : [];

      if (recalls.length === 0) {
        tasks.push({
          unit_number: unitNumber,
          vin,
          make_model: makeModel,
          campaign_number: 'NHTSA MONITORED • ZERO OPEN RECALLS',
          severity: 'LOW',
          compliance_status: 'CLEARED',
          source_type: 'LIVE_NHTSA',
          custody_links: '1/4',
        });
      } else {
        const scored: ScoredRecall[] = recalls.map((r: Record<string, string>) => {
          const campaign = r.NHTSACampaignNumber || 'NHTSA-OPEN';
          const component = (r.Component || 'SAFETY SYSTEM').toUpperCase();
          const summary = (r.Summary || '').toLowerCase();
          const haystack = `${component.toLowerCase()} ${summary}`;

          const isNuclear = NUCLEAR_KEYWORDS.some((k) => haystack.includes(k));
          const isHigh = HIGH_KEYWORDS.some((k) => haystack.includes(k));
          const rank = isNuclear ? 3 : isHigh ? 2 : 1;
          const severity: 'NUCLEAR' | 'HIGH' | 'MEDIUM' = isNuclear
            ? 'NUCLEAR'
            : isHigh
            ? 'HIGH'
            : 'MEDIUM';

          return { campaign, component, rank, severity };
        });

        scored.sort((a: ScoredRecall, b: ScoredRecall) => b.rank - a.rank);
        const top = scored[0];

        tasks.push({
          unit_number: unitNumber,
          vin,
          make_model: makeModel,
          campaign_number: `${top.campaign} — ${top.component}`,
          severity: top.severity,
          compliance_status: 'OPEN',
          additional_campaigns_count: scored.length - 1,
          source_type: 'LIVE_NHTSA',
          custody_links: '1/4',
        });
      }
    } catch {
      tasks.push({
        unit_number: unitNumber,
        vin,
        make_model: 'COMMERCIAL POWER UNIT',
        campaign_number: 'NHTSA API TIMEOUT — RETRY SCAN',
        severity: 'LOW',
        compliance_status: 'OPEN',
        source_type: 'LIVE_NHTSA',
        custody_links: '0/4',
      });
    }
  }

  await exportLossControlPdf(
    accountName || 'Prospective Commercial Fleet',
    tasks,
    preparedBy,
    isPaid,
    isDemoMode,
    { signingKeyId, downloadJsonManifest, sealEndpointUrl, authBearerToken }
  );
  return tasks;
}
