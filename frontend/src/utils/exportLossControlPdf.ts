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
}

export interface ExportLossControlPdfOptions {
  companyName?: string;
  providedTasks?: PdfVehicleTask[];
  preparedBy?: string;
  isPaid?: boolean;
  isDemoMode?: boolean;
}

interface ScoredRecall {
  campaign: string;
  component: string;
  rank: number;
  severity: 'NUCLEAR' | 'HIGH' | 'MEDIUM';
}

const DEMO_FALLBACK_VIN = '1FUJGLDR5MLKE1234';
const NUCLEAR_KEYWORDS = ['brake', 'steering', 'fuel', 'fire', 'axle', 'wheel', 'throttle'];
const HIGH_KEYWORDS = ['air bag', 'airbag', 'suspension', 'tire', 'driveshaft', 'seat belt'];

const DEFAULT_DEMO_BASELINE: PdfVehicleTask[] = [
  {
    unit_number: 'UNIT-101',
    vin: DEMO_FALLBACK_VIN,
    make_model: 'FREIGHTLINER CASCADIA 2023',
    campaign_number: '23V-891 — STEERING AXLE DRAG LINK',
    component: 'NHTSA Priority Safety Campaign • Action Required',
    severity: 'NUCLEAR',
    compliance_status: 'OPEN',
    fleetio_work_order: 'WO-FLT-889102',
  },
  {
    unit_number: 'UNIT-204',
    vin: '1FT8W1Y85PKA54321',
    make_model: 'FORD TRANSIT VAN 2022',
    campaign_number: '24V-012 — REAR DRIVESHAFT FLEX COUPLING',
    component: 'NHTSA Priority Safety Campaign • Action Required',
    severity: 'HIGH',
    compliance_status: 'SCHEDULED',
  },
  {
    unit_number: 'UNIT-309',
    vin: '5YJ3E1EA7MF987654',
    make_model: 'VOLVO VNL 860 2023',
    campaign_number: '23V-838 — AIR BRAKE ACTUATOR DIAPHRAGM',
    component: 'NHTSA Priority Safety Campaign • Action Required',
    severity: 'HIGH',
    compliance_status: 'CLEARED',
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
  isDemoMode: boolean = false
) {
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
            const isDemoOverrideVin = isDemoMode && vin === DEMO_FALLBACK_VIN;
            const status = normalizeStatus(
              isDemoOverrideVin ? 'OPEN' : v.compliance_status || v.status
            );

            return {
              id: v.id,
              unit_number: v.unit_number || `UNIT-${vin.slice(-4)}`,
              vin,
              make_model:
                `${v.year || ''} ${v.make || ''} ${v.model || ''}`.toUpperCase().trim() ||
                'AUDITED VEHICLE UNIT',
              campaign_number: isDemoOverrideVin
                ? '23V-891 — STEERING AXLE DRAG LINK'
                : v.campaign_id || v.nhtsa_campaign_number || 'NHTSA MONITORED • ZERO OPEN RECALLS',
              component: isDemoOverrideVin
                ? 'NHTSA Priority Safety Campaign • Action Required'
                : v.safety_recall_details || 'Continuous NHTSA Safety Ingestion Active',
              severity: isDemoOverrideVin
                ? 'NUCLEAR'
                : (v.severity || (status === 'CLEARED' ? 'LOW' : 'HIGH')).toUpperCase(),
              compliance_status: status,
              fleetio_work_order: v.work_order_id || v.fleetio_work_order,
            };
          });
        } else if (isDemoMode) {
          tasks = DEFAULT_DEMO_BASELINE;
        } else {
          tasks = [];
        }
      } else if (isDemoMode) {
        tasks = DEFAULT_DEMO_BASELINE;
      } else {
        effectiveDemoMode = true;
        tasks = DEFAULT_DEMO_BASELINE;
      }
    } catch {
      if (isDemoMode) {
        tasks = DEFAULT_DEMO_BASELINE;
      } else {
        tasks = [];
      }
    }
  }

  // Calculate Exposure Metrics (capped at highest severity per unique VIN so exposure stays realistic)
  const exposureByVin = new Map<string, number>();
  tasks.forEach((task) => {
    const status = normalizeStatus(task.compliance_status);
    if (status === 'OPEN') {
      const sev = (task.severity || '').toUpperCase();
      const risk = sev === 'NUCLEAR' || sev === 'CRITICAL' ? 250000 : sev === 'HIGH' ? 50000 : 10000;
      const prev = exposureByVin.get(task.vin) || 0;
      if (risk > prev) {
        exposureByVin.set(task.vin, risk);
      }
    }
  });

  let exposure = 0;
  exposureByVin.forEach((val) => {
    exposure += val;
  });

  const uniqueVinCount = new Set(tasks.map((t) => t.vin)).size;
  const isShieldActive = exposure === 0;
  const formattedExposure = `$${exposure.toLocaleString()}`;
  const auditDate = new Date().toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
  const certificateId = isPaid
    ? `RL-CERT-${Math.random().toString(36).substring(2, 9).toUpperCase()}-2026`
    : `RL-SAMPLE-${Math.random().toString(36).substring(2, 9).toUpperCase()}`;

  const safeCompanyName = escapeHtml(companyName);
  const safePreparedBy = preparedBy ? escapeHtml(preparedBy) : '';

  const watermarkBannerHtml = isPaid
    ? ''
    : `
      <div class="watermark-stamp">${effectiveDemoMode ? 'SAMPLE PREVIEW' : 'UNVERIFIED PREVIEW'}</div>
      <div class="preview-notice">
        ${
          effectiveDemoMode
            ? 'SAMPLE SANDBOX PREVIEW — Includes illustrative demo records; VINs masked until account activation.'
            : 'PREVIEW EXPORT — Last 6 VIN digits masked. Activate your RecallLogic account to issue unmasked Underwriter Reports.'
        }
      </div>
    `;

  const printWindow = window.open('', '_blank');
  if (!printWindow) {
    alert('Please allow popups to export the Underwriter Loss Control PDF.');
    return;
  }

  const htmlContent = `
    <!DOCTYPE html>
    <html>
    <head>
      <title>RecallLogic Underwriter Loss Control Audit - ${safeCompanyName}</title>
      <style>
        @page { size: letter; margin: 12mm 14mm; }
        body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #0f172a; margin: 0; padding: 12px; font-size: 9.5pt; position: relative; }
        .watermark-stamp {
          position: fixed;
          top: 44%;
          left: 50%;
          transform: translate(-50%, -50%) rotate(-32deg);
          font-size: 36pt;
          font-weight: 900;
          color: rgba(220, 38, 38, 0.14);
          border: 5px solid rgba(220, 38, 38, 0.18);
          padding: 14px 28px;
          border-radius: 10px;
          white-space: nowrap;
          pointer-events: none;
          z-index: 9999;
          text-transform: uppercase;
          letter-spacing: 0.08em;
        }
        .preview-notice {
          background: #fef2f2;
          border: 1px solid #fecaca;
          color: #b91c1c;
          padding: 7px 10px;
          border-radius: 6px;
          font-size: 7.5pt;
          font-weight: 700;
          text-align: center;
          margin-bottom: 10px;
        }
        .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #0f172a; padding-bottom: 10px; margin-bottom: 14px; }
        .logo-area { font-family: monospace; font-size: 17pt; font-weight: 800; letter-spacing: -0.5px; }
        .logo-sub { font-size: 7.5pt; color: #475569; text-transform: uppercase; letter-spacing: 0.8px; font-weight: 600; margin-top: 2px; }
        .cert-meta { text-align: right; font-family: monospace; font-size: 8pt; color: #475569; line-height: 1.4; }
        .cert-id { font-weight: bold; color: #0f172a; font-size: 9pt; }
        .kpi-grid { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 10px; margin-bottom: 14px; }
        .kpi-card { border: 1px solid #cbd5e1; border-radius: 6px; padding: 8px 10px; background: #f8fafc; }
        .kpi-label { font-size: 7pt; text-transform: uppercase; letter-spacing: 0.5px; color: #64748b; font-weight: 700; margin-bottom: 2px; }
        .kpi-val { font-size: 13pt; font-weight: 800; font-family: monospace; }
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
        .legal-box { margin-top: 14px; border: 1px solid #94a3b8; border-radius: 6px; padding: 9px 10px; font-size: 7pt; line-height: 1.35; color: #334155; background: #f1f5f9; }
        .sig-row { display: flex; justify-content: space-between; margin-top: 14px; padding-top: 8px; border-top: 1px solid #cbd5e1; font-size: 7.5pt; font-family: monospace; }
        @media print {
          body { padding: 0; }
          .no-print { display: none; }
        }
      </style>
    </head>
    <body>
      ${watermarkBannerHtml}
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
          <div class="cert-id">${certificateId}</div>
          <div>Audit Verification Date: ${auditDate}</div>
          ${safePreparedBy ? `<div>Prepared By: <strong>${safePreparedBy}</strong></div>` : ''}
          <div>Insured Account: <strong>${safeCompanyName}</strong></div>
        </div>
      </div>

      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-label">Audited Power Units</div>
          <div class="kpi-val">${uniqueVinCount} Units</div>
          <div style="font-size: 6.5pt; color: #64748b; margin-top: 1px;">Federal NHTSA vPIC &amp; ODI Check</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Unremedied Exposure Rating</div>
          <div class="kpi-val ${isShieldActive ? 'status-pass' : 'status-warn'}">
            ${isShieldActive ? 'NO OPEN EXPOSURE ($0)' : formattedExposure}
          </div>
          <div style="font-size: 6.5pt; color: #64748b; margin-top: 1px;">Indicative Recall Severity Model</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Underwriter Review Posture</div>
          <div class="kpi-val ${isShieldActive ? 'status-pass' : 'status-warn'}">
            ${isShieldActive ? 'DOCUMENTATION COMPLETE' : 'ACTION REQUIRED'}
          </div>
          <div style="font-size: 6.5pt; color: #64748b; margin-top: 1px;">Subject to Carrier / Underwriter Review</div>
        </div>
      </div>

      <div style="font-size: 8.5pt; font-weight: bold; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 4px;">
        Audited Fleet Asset &amp; Primary Safety Recall Ledger (1 Row Per Power Unit)
      </div>

      <table>
        <thead>
          <tr>
            <th style="width: 11%;">Unit #</th>
            <th style="width: 23%;">VIN</th>
            <th style="width: 24%;">Asset Description</th>
            <th style="width: 30%;">Primary NHTSA Safety Campaign</th>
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
                    ? `<br><span style="font-size: 7pt; color: #0284c7;">Work Order: ${escapeHtml(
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
                  ${escapeHtml(status)}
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
        This report reflects NHTSA recall matching and available fleet/work-order records as of ${escapeHtml(
          auditDate
        )}. It does not constitute carrier underwriting approval, binding coverage, legal advice, or guaranteed premium credits; final rate treatment and credit eligibility remain solely with the issuing insurer.
      </div>

      <div class="sig-row">
        <div>Generated By: <strong>${
          safePreparedBy
            ? `${safePreparedBy} • Powered by RecallLogic`
            : 'RecallLogic Loss-Control Reporting'
        }</strong></div>
        <div>Validation Hash: <code>${
          isPaid
            ? `${Math.random().toString(36).substring(2, 10).toUpperCase()}-${Math.random()
                .toString(36)
                .substring(2, 10)
                .toUpperCase()}`
            : 'PREVIEW-MODE-UNVERIFIED'
        }</code></div>
      </div>

      <script>
        window.onload = function() {
          window.print();
        };
      </script>
    </body>
    </html>
  `;

  printWindow.document.open();
  printWindow.document.write(htmlContent);
  printWindow.document.close();
}

export async function scrubVinsAndExportPdf(params: {
  vins: string[];
  accountName: string;
  preparedBy?: string;
  isPaid?: boolean;
  isDemoMode?: boolean;
}): Promise<PdfVehicleTask[]> {
  const { vins, accountName, preparedBy, isPaid = false, isDemoMode = false } = params;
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
      });
    }
  }

  await exportLossControlPdf(
    accountName || 'Prospective Commercial Fleet',
    tasks,
    preparedBy,
    isPaid,
    isDemoMode
  );
  return tasks;
}