import React, { useState, useRef, useMemo } from 'react';

interface IngestionDropzoneProps {
  onProcessManifest: (rawLines: string[]) => void;
  loading: boolean;
  organizationId?: string;
  profileId?: string;
  isFleetioConnected?: boolean;
  onFleetioImportComplete?: () => Promise<void> | void;
}

interface CleanRosterRow {
  vin: string;
  unit?: string;
  year?: string;
  make?: string;
  model?: string;
  meterReading?: string;
}

const API_BASE =
  (import.meta as any).env?.VITE_API_URL || 'https://ai-safety-recall-system.onrender.com';

const VIN_EXACT_REGEX = /^[A-HJ-NPR-Z0-9]{17}$/;
const VIN_INLINE_REGEX = /\b[A-HJ-NPR-Z0-9]{17}\b/gi;

const extractVin = (token: string): string => {
  const cleaned = token.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (VIN_EXACT_REGEX.test(cleaned)) return cleaned;
  const embedded = token.toUpperCase().match(VIN_INLINE_REGEX);
  return embedded && embedded[0] ? embedded[0] : '';
};

const cleanMessyRoster = (raw: string): CleanRosterRow[] => {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) return [];

  const splitRow = (line: string): string[] => {
    if (line.includes('\t')) return line.split('\t').map((c) => c.replace(/^["']|["']$/g, '').trim());
    if (line.includes(',')) return line.split(',').map((c) => c.replace(/^["']|["']$/g, '').trim());
    if (line.includes('|')) return line.split('|').map((c) => c.replace(/^["']|["']$/g, '').trim());
    if (line.includes(';')) return line.split(';').map((c) => c.replace(/^["']|["']$/g, '').trim());
    return line.split(/\s+/).map((c) => c.replace(/^["',;:|]+|["',;:|]+$/g, '').trim()).filter(Boolean);
  };

  const firstCells = splitRow(lines[0]);
  const firstRowHasVin = firstCells.some((c) => Boolean(extractVin(c)));
  const lowerHeaders = firstCells.map((h) => h.toLowerCase());

  const hasHeader =
    !firstRowHasVin &&
    lowerHeaders.some(
      (h) =>
        h === 'vin' ||
        h.includes('vin') ||
        h === 'unit' ||
        h === 'unit_number' ||
        h === 'make' ||
        h === 'model' ||
        h === 'year' ||
        h.includes('meter') ||
        h.includes('odometer')
    );

  const vinIdx = hasHeader ? lowerHeaders.findIndex((h) => h === 'vin' || h.includes('vin')) : -1;
  const unitIdx = hasHeader ? lowerHeaders.findIndex((h) => h.includes('unit') || h.includes('truck') || h.includes('asset') || h.includes('name')) : -1;
  const yearIdx = hasHeader ? lowerHeaders.findIndex((h) => h === 'year' || h.includes('yr')) : -1;
  const makeIdx = hasHeader ? lowerHeaders.findIndex((h) => h === 'make' || h.includes('oem')) : -1;
  const modelIdx = hasHeader ? lowerHeaders.findIndex((h) => h === 'model') : -1;
  const meterIdx = hasHeader ? lowerHeaders.findIndex((h) => h.includes('meter') || h.includes('odometer') || h.includes('miles')) : -1;

  const dataLines = hasHeader ? lines.slice(1) : lines;
  const seen = new Set<string>();
  const rows: CleanRosterRow[] = [];

  for (const line of dataLines) {
    const cells = splitRow(line);
    let foundVin = vinIdx >= 0 && cells[vinIdx] ? extractVin(cells[vinIdx]) : '';

    if (!foundVin) {
      for (const cell of cells) {
        const candidate = extractVin(cell);
        if (candidate) {
          foundVin = candidate;
          break;
        }
      }
    }

    if (!foundVin) {
      const rawMatch = line.toUpperCase().match(VIN_INLINE_REGEX);
      if (rawMatch && rawMatch[0]) foundVin = rawMatch[0];
    }

    if (!foundVin || seen.has(foundVin)) continue;
    seen.add(foundVin);

    if (hasHeader) {
      rows.push({
        vin: foundVin,
        unit: unitIdx >= 0 ? cells[unitIdx] || undefined : undefined,
        year: yearIdx >= 0 ? cells[yearIdx] || undefined : undefined,
        make: makeIdx >= 0 ? cells[makeIdx] || undefined : undefined,
        model: modelIdx >= 0 ? cells[modelIdx] || undefined : undefined,
        meterReading: meterIdx >= 0 ? cells[meterIdx] || undefined : undefined,
      });
      continue;
    }

    const otherCells = cells.filter((c) => extractVin(c) !== foundVin);
    let unit: string | undefined;
    let year: string | undefined;
    let make: string | undefined;
    let model: string | undefined;
    let meterReading: string | undefined;
    const textTokens: string[] = [];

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
        textTokens.push(trimmed);
      }
    }

    if (!unit && textTokens.length >= 3) unit = textTokens.shift();
    if (textTokens.length >= 1) make = textTokens[0];
    if (textTokens.length >= 2) model = textTokens[1];

    rows.push({ vin: foundVin, unit, year, make, model, meterReading });
  }

  return rows;
};

const toCleanCsv = (rows: CleanRosterRow[]): string => {
  const header = 'unit_number,vin,year,make,model,fleetio_meter_reading';
  const body = rows.map((r, i) => {
    const unit = (r.unit || `UNIT-${r.vin.slice(-4) || 101 + i}`).replace(/,/g, ' ');
    const year = r.year || '';
    const make = (r.make || '').replace(/,/g, ' ');
    const model = (r.model || '').replace(/,/g, ' ');
    const meter = (r.meterReading || '').replace(/[^0-9]/g, '');
    return `${unit},${r.vin},${year},${make},${model},${meter}`;
  });
  return [header, ...body].join('\n');
};

export default function IngestionDropzone({
  onProcessManifest,
  loading,
  organizationId,
  profileId,
  isFleetioConnected = false,
  onFleetioImportComplete,
}: IngestionDropzoneProps) {
  const [bulkInput, setBulkInput] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [isProvisioning, setIsProvisioning] = useState(false);
  const [pipelineStatus, setPipelineStatus] = useState<{
    type: 'processing' | 'success' | 'error';
    title: string;
    detail: string;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const cleanedRows = useMemo(() => cleanMessyRoster(bulkInput), [bulkInput]);

  const submitCleanedRowsToPipeline = async (rows: CleanRosterRow[], sourceLabel: string) => {
    setIsProvisioning(true);
    setPipelineStatus({
      type: 'processing',
      title: `CLEANED ${rows.length} VIN(S) FROM ${sourceLabel.toUpperCase()} — SYNCING...`,
      detail: isFleetioConnected
        ? '1. Deduplicating VINs against Fleetio → 2. Provisioning missing chassis → 3. Auditing live NHTSA recalls → 4. Auto-dispatching Work Orders'
        : 'Auditing 17-character VINs against live NHTSA safety recalls & calculating punitive exposure...',
    });

    try {
      const cleanCsvString = toCleanCsv(rows);
      const virtualCsv = new File([cleanCsvString], 'cleaned-roster.csv', { type: 'text/csv' });

      const formData = new FormData();
      formData.append('file', virtualCsv);
      if (organizationId) formData.append('organization_id', organizationId);
      if (profileId) formData.append('profile_id', profileId);

      const res = await fetch(`${API_BASE}/api/v1/integrations/fleetio/import-csv`, {
        method: 'POST',
        body: formData,
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || 'Failed to ingest CSV roster.');
      }

      setPipelineStatus({
        type: 'success',
        title: `${data.queued_count} UNITS QUEUED — TWO-WAY CUSTODY SYNC ACTIVE`,
        detail: isFleetioConnected
          ? 'Missing vehicles provisioned in Fleetio, audited against NHTSA, and linked to automated shop Work Orders.'
          : 'NHTSA federal recall audit queued. Connect Fleetio OAuth to auto-provision assets and dispatch Work Orders.',
      });

      if (onFleetioImportComplete) {
        setTimeout(() => onFleetioImportComplete(), 3500);
        setTimeout(() => onFleetioImportComplete(), 8000);
      }
    } catch (err: any) {
      setPipelineStatus({
        type: 'error',
        title: 'ROSTER INGESTION ERROR',
        detail: err?.message || 'Unable to process uploaded roster file.',
      });
    } finally {
      setIsProvisioning(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleIncomingFile = (file: File) => {
    const reader = new FileReader();
    reader.onload = async (event) => {
      const text = event.target?.result as string;
      if (!text) return;

      setBulkInput(text);
      const parsed = cleanMessyRoster(text);

      if (parsed.length > 0) {
        await submitCleanedRowsToPipeline(parsed, file.name);
      } else {
        onProcessManifest(text.split('\n'));
      }
    };
    reader.readAsText(file);
  };

  const handleTextSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bulkInput.trim()) return;

    if (cleanedRows.length > 0) {
      await submitCleanedRowsToPipeline(cleanedRows, 'pasted stream');
      return;
    }

    onProcessManifest(bulkInput.split('\n'));
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    handleIncomingFile(files[0]);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = () => {
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const files = e.dataTransfer.files;
    if (!files || files.length === 0) return;
    handleIncomingFile(files[0]);
  };

  const busy = loading || isProvisioning;

  return (
    <section className="bg-slate-900/20 border border-slate-900 rounded-2xl p-6 shadow-inner space-y-5">
      {/* 4-STAGE CUSTODY PIPELINE STORY BAR */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 border-b border-slate-800/80 pb-4">
        <div className="bg-slate-950/70 border border-slate-800/80 rounded-xl px-3 py-2">
          <div className="text-[10px] font-mono font-bold text-cyan-400 uppercase tracking-wider">
            01 // Zero Double-Entry
          </div>
          <p className="text-[11px] text-slate-400 mt-0.5 leading-snug">
            Drop messy VIN lists or spreadsheets; we auto-clean &amp; match existing Fleetio chassis first.
          </p>
        </div>

        <div className="bg-slate-950/70 border border-slate-800/80 rounded-xl px-3 py-2">
          <div className="text-[10px] font-mono font-bold text-cyan-400 uppercase tracking-wider">
            02 // Auto-Provisioning
          </div>
          <p className="text-[11px] text-slate-400 mt-0.5 leading-snug">
            Missing units are created in Fleetio automatically via REST API with specs &amp; miles.
          </p>
        </div>

        <div className="bg-slate-950/70 border border-slate-800/80 rounded-xl px-3 py-2">
          <div className="text-[10px] font-mono font-bold text-amber-400 uppercase tracking-wider">
            03 // Live NHTSA &amp; WO Dispatch
          </div>
          <p className="text-[11px] text-slate-400 mt-0.5 leading-snug">
            Audits federal defects and auto-creates Fleetio Safety Issues &amp; Work Orders.
          </p>
        </div>

        <div className="bg-slate-950/70 border border-slate-800/80 rounded-xl px-3 py-2">
          <div className="text-[10px] font-mono font-bold text-emerald-400 uppercase tracking-wider">
            04 // Closed-Loop Verification
          </div>
          <p className="text-[11px] text-slate-400 mt-0.5 leading-snug">
            Completing the WO in Fleetio fires a webhook that clears exposure to $0.
          </p>
        </div>
      </div>

      {/* LIVE PIPELINE STATUS BANNER */}
      {pipelineStatus && (
        <div
          className={`flex items-start justify-between rounded-xl border px-4 py-3 font-mono text-xs ${
            pipelineStatus.type === 'error'
              ? 'border-rose-500/40 bg-rose-950/30 text-rose-200'
              : pipelineStatus.type === 'success'
              ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-200'
              : 'border-cyan-500/40 bg-cyan-950/30 text-cyan-200'
          }`}
        >
          <div className="space-y-1">
            <div className="font-bold tracking-wide">{pipelineStatus.title}</div>
            <div className="text-[11px] font-sans text-slate-300">{pipelineStatus.detail}</div>
          </div>
          <button
            type="button"
            onClick={() => setPipelineStatus(null)}
            className="ml-4 text-slate-500 hover:text-slate-200 transition"
            aria-label="Dismiss notification"
          >
            ✕
          </button>
        </div>
      )}

      {/* MAIN STREAM + DROPZONE ROW */}
      <div className="flex flex-col lg:flex-row items-stretch gap-6">
        {/* TEXT AREA STREAM SUBMISSION */}
        <form onSubmit={handleTextSubmit} className="flex-1 flex flex-col justify-between space-y-3">
          <div className="flex items-center justify-between">
            <label className="text-xs font-black font-mono uppercase tracking-wider text-slate-300">
              Ingestion Dropzone Stream
            </label>
            <span className="text-[10px] text-emerald-400 font-mono font-bold">
              {cleanedRows.length > 0
                ? `${cleanedRows.length} unique VIN${cleanedRows.length === 1 ? '' : 's'} extracted`
                : 'Messy VINs, CSV rows, or Make/Model/Year'}
            </span>
          </div>
          <textarea
            value={bulkInput}
            onChange={(e) => setBulkInput(e.target.value)}
            placeholder={
              'UNIT-113,3AKJHHDV3PSUH2552,2023,FREIGHTLINER,CASCADIA,185000\n1FTBW2CM5KKA84112\n— or —\nFord, F-150, 2022'
            }
            className="w-full h-32 bg-slate-950 border border-slate-800 rounded-xl p-4 text-slate-300 placeholder-slate-700 font-mono text-xs focus:outline-none focus:ring-1 focus:ring-cyan-500/30 resize-none transition-all"
          />
          <button
            type="submit"
            disabled={busy || !bulkInput.trim()}
            className="w-full bg-slate-100 hover:bg-white text-slate-950 font-mono font-black uppercase tracking-wider text-xs py-3 rounded-xl transition disabled:opacity-30 disabled:cursor-not-allowed shadow-md"
          >
            {isProvisioning
              ? 'Provisioning Fleetio & Auditing NHTSA...'
              : loading
              ? 'Analyzing Manifest Records...'
              : cleanedRows.length > 0
              ? `Provision & Audit (${cleanedRows.length} VIN${cleanedRows.length === 1 ? '' : 's'})`
              : 'Provision & Audit Fleet Roster'}
          </button>
        </form>

        {/* DRAG-AND-DROP FILE INTERCEPT ZONE */}
        <div
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          onClick={() => !busy && fileInputRef.current?.click()}
          className={`lg:w-80 border border-dashed rounded-xl p-6 flex flex-col items-center justify-center text-center cursor-pointer group transition ${
            isDragging
              ? 'border-cyan-500 bg-cyan-950/20'
              : 'border-slate-800 hover:border-slate-700 bg-slate-950/40'
          } ${busy ? 'opacity-60 pointer-events-none' : ''}`}
        >
          <input
            type="file"
            ref={fileInputRef}
            onChange={handleFileUpload}
            className="hidden"
            accept=".csv,.txt"
          />
          <div className="text-3xl mb-2 text-slate-600 group-hover:scale-105 transition-transform">
            📡
          </div>
          <div className="flex items-center gap-1.5">
            <h4 className="text-xs font-bold text-slate-300 uppercase font-mono tracking-wide">
              Frictionless Bulk Drop
            </h4>
            {isFleetioConnected && (
              <span className="rounded bg-emerald-500/15 border border-emerald-500/30 px-1.5 py-0.5 text-[9px] font-mono font-bold text-emerald-400 uppercase">
                2-Way Sync
              </span>
            )}
          </div>
          <p className="text-[11px] text-slate-500 max-w-[220px] mt-1.5 leading-relaxed">
            Drop any messy VIN roster (.csv, .txt) to auto-clean, create Fleetio vehicles, check NHTSA recalls, and dispatch Work Orders.
          </p>
        </div>
      </div>
    </section>
  );
}