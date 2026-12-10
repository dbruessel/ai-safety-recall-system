import React, { useState, useEffect } from 'react';
import { trackEvent } from '../utils/telemetry';

interface RecallItem {
  campaign_number: string;
  component: string;
  summary: string;
}

interface AuditResult {
  vin: string;
  vehicle_label?: string;
  has_open_recall: boolean;
  recall_count: number;
  recalls: RecallItem[];
  status_label: string;
}

interface FleetVinScannerProps {
  isWorkspace?: boolean;
}

const VIN_17_REGEX = /\b[A-HJ-NPR-Z0-9]{17}\b/g;

export function FleetVinScanner({ isWorkspace = false }: FleetVinScannerProps) {
  const [ingestMode, setIngestMode] = useState<'paste' | 'upload'>('paste');
  const [pastedText, setPastedText] = useState<string>('');
  const [scansLeft, setScansLeft] = useState<number>(10);
  const [auditResults, setAuditResults] = useState<AuditResult[]>([]);
  const [isAuditing, setIsAuditing] = useState<boolean>(false);
  const [auditProgress, setAuditProgress] = useState<string>('');
  const [scanError, setScanError] = useState<string>('');
  const [isDragging, setIsDragging] = useState<boolean>(false);

  useEffect(() => {
    const storedScans = sessionStorage.getItem('recalllogic_demo_scans');
    if (storedScans !== null) {
      setScansLeft(parseInt(storedScans, 10));
    } else {
      sessionStorage.setItem('recalllogic_demo_scans', '10');
    }
  }, []);

  const checkSingleVin = async (targetVin: string): Promise<AuditResult> => {
    const apiBaseUrl =
      import.meta.env.VITE_API_URL || 'https://ai-safety-recall-system.onrender.com';

    try {
      const response = await fetch(`${apiBaseUrl}/api/audit/verify-vin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vin: targetVin,
          broker: 'RecallLogic Direct',
          fleet: 'Inspected Fleet Unit',
        }),
      });

      if (response.ok) {
        const data = await response.json();
        return {
          vin: targetVin,
          vehicle_label: [data.year, data.make, data.model].filter(Boolean).join(' '),
          has_open_recall: Boolean(data.has_open_recall || (data.recall_count || 0) > 0),
          recall_count: Number(data.recall_count || (Array.isArray(data.recalls) ? data.recalls.length : 0)),
          recalls: Array.isArray(data.recalls) ? data.recalls : [],
          status_label:
            data.status_label ||
            ((data.recall_count || 0) > 0 ? 'OPEN RECALL EXPOSURE' : 'CUSTODY CLEAR'),
        };
      }
    } catch {
      // Fall back to direct federal NHTSA APIs below
    }

    let year = '';
    let make = '';
    let model = '';
    let recalls: RecallItem[] = [];

    const vpicRes = await fetch(
      `https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/${encodeURIComponent(
        targetVin
      )}?format=json`
    );
    if (vpicRes.ok) {
      const vpicData = await vpicRes.json();
      const item = vpicData?.Results?.[0];
      if (item) {
        year = String(item.ModelYear || '').trim();
        make = String(item.Make || '').toUpperCase().trim();
        model = String(item.Model || '').toUpperCase().trim();
      }
    }

    if (make && model && year) {
      const recallsRes = await fetch(
        `https://api.nhtsa.gov/recalls/recallsByVehicle?make=${encodeURIComponent(
          make
        )}&model=${encodeURIComponent(model)}&modelYear=${encodeURIComponent(year)}`
      );
      if (recallsRes.ok) {
        const recallsData = await recallsRes.json();
        const rawList = Array.isArray(recallsData?.results) ? recallsData.results : [];
        recalls = rawList.map((r: any) => ({
          campaign_number: String(r.NHTSACampaignNumber || 'NHTSA-ACTIVE'),
          component: String(r.Component || 'SAFETY SYSTEM'),
          summary: String(r.Summary || r.Consequence || 'Active federal NHTSA safety campaign.'),
        }));
      }
    }

    return {
      vin: targetVin,
      vehicle_label: [year, make, model].filter(Boolean).join(' ') || 'Commercial Unit',
      has_open_recall: recalls.length > 0,
      recall_count: recalls.length,
      recalls,
      status_label: recalls.length > 0 ? 'OPEN RECALL EXPOSURE' : 'CUSTODY CLEAR',
    };
  };

  const extractAndAuditVins = async (rawInput: string) => {
    setScanError('');
    if (!isWorkspace && scansLeft <= 0) {
      setScanError(
        'You have used all 10 free trial VIN checks. Upgrade to Pro Tier for unlimited monitoring.'
      );
      return;
    }

    const matches = rawInput.toUpperCase().match(VIN_17_REGEX) || [];
    const uniqueVins = Array.from(new Set(matches)).slice(0, isWorkspace ? 25 : scansLeft);

    if (uniqueVins.length === 0) {
      setScanError('No valid 17-character VINs found. Please check your formatting.');
      return;
    }

    setIsAuditing(true);
    setAuditResults([]);
    const collected: AuditResult[] = [];

    try {
      for (let i = 0; i < uniqueVins.length; i++) {
        setAuditProgress(`Auditing ${i + 1} / ${uniqueVins.length}...`);
        const res = await checkSingleVin(uniqueVins[i]);
        collected.push(res);
      }

      setAuditResults(collected);
      const totalOpen = collected.reduce((sum, r) => sum + r.recall_count, 0);

      trackEvent({
        event: 'vin_audit_submitted',
        portal: isWorkspace ? 'fleet' : 'landing',
        metadata: {
          is_high_intent: true,
          vin: uniqueVins[0],
          vin_count: uniqueVins.length,
          source: 'fleet_vin_scanner',
          recalls_found: totalOpen,
        },
      });

      if (!isWorkspace) {
        const nextScans = Math.max(0, scansLeft - uniqueVins.length);
        setScansLeft(nextScans);
        sessionStorage.setItem('recalllogic_demo_scans', nextScans.toString());
      }
    } catch (err: any) {
      setScanError(err.message || 'Error connecting to NHTSA recall engine.');
    } finally {
      setIsAuditing(false);
      setAuditProgress('');
    }
  };

  const handlePasteSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!pastedText.trim()) {
      setScanError('Please enter at least one 17-character VIN.');
      return;
    }
    extractAndAuditVins(pastedText);
  };

  const processVinFile = async (file: File) => {
    try {
      const text = await file.text();
      setPastedText(text.toUpperCase());
      await extractAndAuditVins(text);
    } catch {
      setScanError('Failed to parse file. Please upload a valid .csv or .txt file.');
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      processVinFile(e.dataTransfer.files[0]);
    }
  };

  const detectedCount = Array.from(new Set(pastedText.toUpperCase().match(VIN_17_REGEX) || [])).length;

  return (
    <div className="w-full max-w-5xl mx-auto rounded-2xl bg-[#0B101D] border border-slate-800/80 p-6 shadow-2xl space-y-4">
      {/* HEADER BAR */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-[#06B6D4] animate-pulse" />
          <span className="text-xs font-bold text-cyan-300 font-mono uppercase tracking-wider">
            Real-Time VIN Safety Sync Active
          </span>
        </div>

        {isWorkspace ? (
          <div className="px-3 py-1 rounded-full bg-cyan-950/80 border border-cyan-500/40 text-xs font-mono text-cyan-400 font-bold uppercase tracking-wider">
            ACTIVE WORKSPACE SYNC
          </div>
        ) : (
          <div className="px-3 py-1 rounded-full bg-slate-950/80 border border-slate-800 text-xs font-mono text-emerald-400 font-bold">
            {scansLeft} FREE VIN LOOKUPS REMAINING
          </div>
        )}
      </div>

      <div>
        <h2 className="text-xl font-bold text-white font-mono">
          Instant Fleet VIN Safety &amp; Recall Control
        </h2>
        <p className="text-xs text-slate-400 mt-1">
          {isWorkspace
            ? 'Paste your fleet VINs directly or drop any CSV/TXT roster to audit federal NHTSA recalls across up to 25 units at once.'
            : 'Paste your VINs directly or drop a fleet file to test our Real-Time Safety Sync engine with 10 free lookups.'}
        </p>
      </div>

      {/* TAB SELECTOR */}
      <div className="flex border-b border-slate-800/80 font-mono text-xs gap-4 pt-2">
        <button
          type="button"
          onClick={() => setIngestMode('paste')}
          className={`pb-2 font-bold transition-all border-b-2 cursor-pointer ${
            ingestMode === 'paste'
              ? 'border-[#06B6D4] text-[#06B6D4]'
              : 'border-transparent text-slate-400 hover:text-slate-200'
          }`}
        >
          Direct VIN Input / Paste {detectedCount > 0 ? `(${detectedCount} Detected)` : ''}
        </button>
        <button
          type="button"
          onClick={() => setIngestMode('upload')}
          className={`pb-2 font-bold transition-all border-b-2 cursor-pointer ${
            ingestMode === 'upload'
              ? 'border-[#06B6D4] text-[#06B6D4]'
              : 'border-transparent text-slate-400 hover:text-slate-200'
          }`}
        >
          Upload .CSV / .TXT File
        </button>
      </div>

      {/* TAB 1: PASTE INPUT */}
      {ingestMode === 'paste' ? (
        <form onSubmit={handlePasteSubmit} className="space-y-3">
          <textarea
            rows={3}
            placeholder={`3AKJHHDR5KSKB7190\n1FTBW2CM5KKA84112\n4V4NC9EHXKN904821`}
            value={pastedText}
            onChange={(e) => setPastedText(e.target.value.toUpperCase())}
            disabled={!isWorkspace && (scansLeft <= 0 || isAuditing)}
            className="w-full bg-[#070B14] border border-slate-800 rounded-xl p-3 font-mono text-xs uppercase text-white placeholder-slate-600 focus:outline-none focus:border-[#06B6D4] transition"
          />
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2">
            <span className="text-[10px] text-slate-400 font-mono">
              Auto-detects 17-character VINs from raw lines or multi-column CSV rows.
            </span>
            <button
              type="submit"
              disabled={isAuditing || (!isWorkspace && scansLeft <= 0)}
              className="px-6 py-2.5 bg-[#06B6D4] hover:bg-cyan-400 disabled:bg-slate-800 disabled:text-slate-600 text-slate-950 font-bold text-xs font-mono rounded-xl transition cursor-pointer whitespace-nowrap"
            >
              {isAuditing
                ? auditProgress || 'AUDITING...'
                : `RUN VIN AUDIT${detectedCount > 1 ? ` (${detectedCount} VINS)` : ''}`}
            </button>
          </div>
        </form>
      ) : (
        /* TAB 2: FILE UPLOAD */
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          className={`border-2 border-dashed rounded-xl p-6 text-center transition-all cursor-pointer ${
            isDragging
              ? 'border-[#06B6D4] bg-[#06B6D4]/10'
              : 'border-slate-800 hover:border-slate-700 bg-slate-950/60'
          }`}
        >
          <input
            type="file"
            id="landing-file-upload"
            accept=".csv,.txt"
            className="hidden"
            onChange={(e) => e.target.files?.[0] && processVinFile(e.target.files[0])}
          />
          <label htmlFor="landing-file-upload" className="cursor-pointer space-y-2 block">
            <div className="w-10 h-10 rounded-full bg-slate-900 border border-slate-800 flex items-center justify-center mx-auto text-[#06B6D4]">
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12"
                />
              </svg>
            </div>
            <p className="text-xs font-semibold text-white">
              Drop your fleet list here or <span className="text-[#06B6D4] underline">browse files</span>
            </p>
            <p className="text-[11px] text-slate-500 font-mono">
              Supported formats: <strong className="text-slate-400">.csv</strong> or{' '}
              <strong className="text-slate-400">.txt</strong>
            </p>
          </label>
        </div>
      )}

      {scanError && <p className="text-red-400 text-xs font-mono">{scanError}</p>}

      {/* MULTI-VIN RESULTS DISPLAY */}
      {auditResults.length > 0 && (
        <div className="space-y-3 max-h-96 overflow-y-auto pr-1">
          {auditResults.map((auditResult) => (
            <div
              key={auditResult.vin}
              className={`p-4 rounded-xl border text-xs font-mono space-y-2 ${
                auditResult.has_open_recall
                  ? 'bg-red-950/20 border-red-800/80 text-red-200'
                  : 'bg-emerald-950/20 border-emerald-800/80 text-emerald-200'
              }`}
            >
              <div className="flex flex-wrap justify-between items-center gap-2 font-bold">
                <div>
                  <span>VIN: {auditResult.vin}</span>
                  {auditResult.vehicle_label && (
                    <span className="ml-2 text-slate-400 font-normal">
                      ({auditResult.vehicle_label})
                    </span>
                  )}
                </div>
                <span className="px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-[10px]">
                  {auditResult.status_label}
                </span>
              </div>
              {auditResult.has_open_recall ? (
                <div className="space-y-2 pt-1">
                  <p className="text-[11px] text-red-300">
                    Found {auditResult.recall_count} active safety recall(s):
                  </p>
                  {auditResult.recalls.map((r, idx) => (
                    <div
                      key={idx}
                      className="bg-slate-950 p-2.5 rounded-lg border border-red-900/50 text-slate-300"
                    >
                      <strong className="text-white">Campaign #{r.campaign_number}</strong> —{' '}
                      {r.component}
                      <p className="text-slate-400 text-[11px] mt-1">{r.summary}</p>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[11px] text-emerald-300">
                  Zero active safety recalls detected on NHTSA records for this VIN.
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default FleetVinScanner;