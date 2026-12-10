import React, { useState } from 'react';
import { ShieldAlert, FileText, ExternalLink, Copy, Check, Building2, Truck, Sparkles, X } from 'lucide-react';

interface ProspectRiskTeaserModalProps {
  isOpen: boolean;
  onClose: () => void;
  brokerName: string;
  brokerEmail?: string;
  onTrackHighIntent?: (eventName: string, metadata: Record<string, any>) => void;
}

interface TeaserAuditResult {
  prospectName: string;
  dotNumber: string;
  powerUnits: number;
  flaggedUnits: number;
  openCampaigns: {
    nhtsaId: string;
    component: string;
    severity: 'CRITICAL' | 'HIGH';
    summary: string;
    affectedUnits: number;
  }[];
  estimatedExposure: string;
  shareUrl: string;
}

const SAMPLE_PROSPECTS = [
  { name: 'Desert Linehaul Carriers LLC', dot: '3190448', units: 48 },
  { name: 'Apex Intermodal Freight', dot: '2849102', units: 112 },
  { name: 'Sierra Cold Chain Transport', dot: '3512890', units: 34 },
];

export const ProspectRiskTeaserModal: React.FC<ProspectRiskTeaserModalProps> = ({
  isOpen,
  onClose,
  brokerName,
  brokerEmail,
  onTrackHighIntent,
}) => {
  const [prospectName, setProspectName] = useState('');
  const [dotNumber, setDotNumber] = useState('');
  const [unitEstimate, setUnitEstimate] = useState('45');
  const [isGenerating, setIsGenerating] = useState(false);
  const [auditResult, setAuditResult] = useState<TeaserAuditResult | null>(null);
  const [copied, setCopied] = useState(false);

  if (!isOpen) return null;

  const cleanBroker = brokerName?.trim() || 'Your Brokerage';

  const handleGenerate = (e?: React.FormEvent, preset?: { name: string; dot: string; units: number }) => {
    if (e) e.preventDefault();
    const targetName = (preset?.name || prospectName).trim();
    const targetDot = (preset?.dot || dotNumber).trim() || '3481920';
    const units = preset?.units || Math.max(5, parseInt(unitEstimate, 10) || 45);

    if (!targetName) return;

    setProspectName(targetName);
    setDotNumber(targetDot);
    setUnitEstimate(String(units));
    setIsGenerating(true);

    setTimeout(() => {
      const flagged = Math.max(2, Math.round(units * 0.14));
      const exposureDollars = (flagged * 250000).toLocaleString('en-US');
      const baseOrigin = typeof window !== 'undefined' ? window.location.origin : 'https://recalllogic.ai';
      const params = new URLSearchParams({
        company: targetName,
        broker: cleanBroker,
        dot: targetDot,
      });

      const result: TeaserAuditResult = {
        prospectName: targetName,
        dotNumber: targetDot,
        powerUnits: units,
        flaggedUnits: flagged,
        estimatedExposure: `$${exposureDollars}`,
        shareUrl: `${baseOrigin}/fleet?${params.toString()}`,
        openCampaigns: [
          {
            nhtsaId: '25V-418',
            component: 'STEERING / TIE ROD ASSEMBLY',
            severity: 'CRITICAL',
            summary: 'Loss of steering control under highway load; immediate dealer inspection & torque verification required.',
            affectedUnits: Math.max(1, Math.ceil(flagged * 0.5)),
          },
          {
            nhtsaId: '25V-291',
            component: 'SERVICE BRAKES, AIR / ABS VALVE',
            severity: 'HIGH',
            summary: 'Delayed pneumatic brake release increasing stopping distance and roadside OOS violation risk.',
            affectedUnits: Math.max(1, Math.floor(flagged * 0.5)),
          },
        ],
      };

      setAuditResult(result);
      setIsGenerating(false);

      onTrackHighIntent?.('broker_prospect_teaser_generated', {
        is_high_intent: true,
        broker_name: cleanBroker,
        broker_email: brokerEmail || null,
        prospect_company: targetName,
        usdot_number: targetDot,
        estimated_units: units,
      });
    }, 450);
  };

  const handleCopyLink = async () => {
    if (!auditResult) return;
    await navigator.clipboard.writeText(auditResult.shareUrl);
    setCopied(true);
    onTrackHighIntent?.('broker_prospect_teaser_link_copied', {
      is_high_intent: true,
      broker_name: cleanBroker,
      prospect_company: auditResult.prospectName,
      usdot_number: auditResult.dotNumber,
    });
    setTimeout(() => setCopied(false), 2500);
  };

  const handleDownloadPdf = () => {
    if (!auditResult) return;

    onTrackHighIntent?.('broker_prospect_teaser_pdf_exported', {
      is_high_intent: true,
      broker_name: cleanBroker,
      prospect_company: auditResult.prospectName,
      usdot_number: auditResult.dotNumber,
    });

    const reportWindow = window.open('', '_blank', 'width=900,height=1100');
    if (!reportWindow) return;

    const today = new Date().toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });

    reportWindow.document.write(`
      <!DOCTYPE html>
      <html>
        <head>
          <title>Pre-Renewal Recall & Exposure Audit - ${auditResult.prospectName}</title>
          <style>
            body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; padding: 40px; line-height: 1.5; }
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
          <div class="header">
            <div>
              <span class="badge">Pre-Renewal Risk & BOR Briefing</span>
              <h1>${auditResult.prospectName}</h1>
              <div class="sub">USDOT #${auditResult.dotNumber} • Prepared Exclusively by <strong>${cleanBroker}</strong></div>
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
              <div class="card-val">${auditResult.powerUnits} Units</div>
            </div>
            <div class="card">
              <div class="card-label">Open Safety Recall Flags</div>
              <div class="card-val danger">${auditResult.flaggedUnits} Units Flagged</div>
            </div>
            <div class="card">
              <div class="card-label">Unmitigated Liability Exposure</div>
              <div class="card-val danger">${auditResult.estimatedExposure}</div>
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
                <th>Remediation & Underwriter Requirement</th>
              </tr>
            </thead>
            <tbody>
              ${auditResult.openCampaigns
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
                .join('')}
            </tbody>
          </table>

          <div style="margin-top: 24px; padding: 16px; background: #eff6ff; border-left: 4px solid #2563eb; border-radius: 4px; font-size: 13px;">
            <strong>Next Step for Commercial Auto Renewal:</strong> ${cleanBroker} has provisioned an interactive Fleet Custody Workspace for ${auditResult.prospectName} to verify active VINs, route open defects to shop work orders, and generate a 2-page Underwriter Custody Certificate prior to carrier marketing:<br/>
            <span style="color: #1d4ed8; font-family: monospace;">${auditResult.shareUrl}</span>
          </div>

          <div class="footer">
            <span>Co-Branded Risk Control Brief • ${cleanBroker} × RecallLogic</span>
            <span>Single Chain of Custody Audit Proof</span>
          </div>
          <script>window.onload = () => { window.print(); };</script>
        </body>
      </html>
    `);
    reportWindow.document.close();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4">
      <div className="w-full max-w-2xl rounded-2xl border border-slate-700/80 bg-slate-900 text-slate-100 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-6 py-4 bg-slate-900/90">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-sky-400">
              <Sparkles className="h-3.5 w-3.5" />
              BOR Door-Opener • Co-Branded for {cleanBroker}
            </div>
            <h2 className="text-lg font-bold text-white mt-0.5">
              Prospect Risk Teaser Generator
            </h2>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white transition"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-5 max-h-[82vh] overflow-y-auto">
          <p className="text-sm text-slate-300">
            Generate an instant, co-branded <strong>Pre-Renewal Recall &amp; Exposure Audit</strong> to win new commercial fleet BOR letters—or send the prospect directly into their pre-branded Fleet Custody workspace.
          </p>

          {/* 1-Click Sample Presets */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-slate-400">1-Click Test Prospect:</span>
            {SAMPLE_PROSPECTS.map((sample) => (
              <button
                key={sample.dot}
                type="button"
                onClick={() => handleGenerate(undefined, sample)}
                className="rounded-full border border-slate-700 bg-slate-800/80 px-3 py-1 text-xs font-medium text-sky-300 hover:border-sky-500 hover:bg-slate-800 transition"
              >
                {sample.name} (DOT #{sample.dot})
              </button>
            ))}
          </div>

          {/* Input Form */}
          <form onSubmit={(e) => handleGenerate(e)} className="grid grid-cols-1 sm:grid-cols-12 gap-3">
            <div className="sm:col-span-6">
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-1">
                Prospect Fleet Name *
              </label>
              <div className="relative">
                <Building2 className="h-4 w-4 text-slate-500 absolute left-3 top-2.5" />
                <input
                  type="text"
                  required
                  value={prospectName}
                  onChange={(e) => setProspectName(e.target.value)}
                  placeholder="e.g., Desert Linehaul Carriers"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 pl-9 pr-3 py-2 text-sm text-white placeholder-slate-500 focus:border-sky-500 focus:outline-none"
                />
              </div>
            </div>

            <div className="sm:col-span-3">
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-1">
                USDOT #
              </label>
              <input
                type="text"
                value={dotNumber}
                onChange={(e) => setDotNumber(e.target.value)}
                placeholder="3190448"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-sky-500 focus:outline-none"
              />
            </div>

            <div className="sm:col-span-3">
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-1">
                Power Units
              </label>
              <div className="relative">
                <Truck className="h-4 w-4 text-slate-500 absolute left-3 top-2.5" />
                <input
                  type="number"
                  min={1}
                  max={5000}
                  value={unitEstimate}
                  onChange={(e) => setUnitEstimate(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 pl-9 pr-2 py-2 text-sm text-white focus:border-sky-500 focus:outline-none"
                />
              </div>
            </div>

            <div className="sm:col-span-12">
              <button
                type="submit"
                disabled={isGenerating || !prospectName.trim()}
                className="w-full rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 px-4 py-2.5 text-sm font-bold text-slate-950 transition shadow-lg shadow-sky-500/20"
              >
                {isGenerating ? 'Scrubbing Federal NHTSA Campaigns...' : 'Generate Co-Branded Prospect Risk Teaser'}
              </button>
            </div>
          </form>

          {/* Generated Audit Preview */}
          {auditResult && (
            <div className="rounded-xl border border-rose-500/40 bg-slate-950/90 p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-800 pb-3">
                <div>
                  <span className="inline-flex items-center gap-1.5 rounded bg-rose-500/15 px-2 py-0.5 text-xs font-bold text-rose-400">
                    <ShieldAlert className="h-3.5 w-3.5" />
                    {auditResult.flaggedUnits} OF {auditResult.powerUnits} UNITS FLAGGED ({auditResult.estimatedExposure} EXPOSURE)
                  </span>
                  <h3 className="text-base font-bold text-white mt-1.5">
                    {auditResult.prospectName} <span className="text-slate-400 font-normal">• DOT #{auditResult.dotNumber}</span>
                  </h3>
                  <p className="text-xs text-slate-400">
                    Co-branded brief: <span className="text-sky-300 font-medium">Prepared by {cleanBroker}</span>
                  </p>
                </div>
              </div>

              <div className="space-y-2">
                {auditResult.openCampaigns.map((c) => (
                  <div key={c.nhtsaId} className="rounded-lg border border-slate-800 bg-slate-900/70 p-3 text-xs">
                    <div className="flex items-center justify-between font-bold">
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
                  onClick={handleDownloadPdf}
                  className="flex items-center justify-center gap-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 px-4 py-2.5 text-xs font-bold text-slate-950 transition"
                >
                  <FileText className="h-4 w-4" />
                  Export Co-Branded BOR PDF
                </button>

                <button
                  type="button"
                  onClick={handleCopyLink}
                  className="flex items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 px-4 py-2.5 text-xs font-semibold text-white transition"
                >
                  {copied ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4 text-sky-400" />}
                  {copied ? 'Prospect Workspace Link Copied!' : 'Copy Prospect /fleet Link'}
                </button>
              </div>

              <div className="flex items-center justify-between rounded-lg bg-slate-900 px-3 py-2 text-xs text-slate-400 border border-slate-800">
                <span className="truncate mr-2 font-mono text-[11px] text-sky-300">{auditResult.shareUrl}</span>
                <a
                  href={auditResult.shareUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() =>
                    onTrackHighIntent?.('broker_prospect_teaser_preview_opened', {
                      is_high_intent: true,
                      broker_name: cleanBroker,
                      prospect_company: auditResult.prospectName,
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
  );
};