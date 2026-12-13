import React, { useState, useRef } from 'react';

interface IngestionDropzoneProps {
  onProcessManifest: (rawLines: string[]) => void;
  loading: boolean;
  organizationId?: string;
  profileId?: string;
  isFleetioConnected?: boolean;
  onFleetioImportComplete?: () => Promise<void> | void;
}

const API_BASE =
  (import.meta as any).env?.VITE_API_URL || 'https://ai-safety-recall-system.onrender.com';

const VIN_REGEX = /\b[A-HJ-NPR-Z0-9]{17}\b/i;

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

  const submitCsvToFleetioPipeline = async (file: File) => {
    setIsProvisioning(true);
    setPipelineStatus({
      type: 'processing',
      title: `INGESTING ${file.name.toUpperCase()} INTO CUSTODY PIPELINE...`,
      detail: isFleetioConnected
        ? '1. Deduplicating VINs against Fleetio → 2. Provisioning missing chassis → 3. Auditing live NHTSA recalls → 4. Auto-dispatching Work Orders'
        : 'Auditing 17-character VINs against live NHTSA safety recalls & calculating punitive exposure...',
    });

    try {
      const formData = new FormData();
      formData.append('file', file);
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

      // If the file contains 17-character VINs, route through the 2-way Fleetio + NHTSA pipeline
      if (VIN_REGEX.test(text)) {
        await submitCsvToFleetioPipeline(file);
      } else {
        // Fallback to existing Make, Model, Year manifest analyzer
        onProcessManifest(text.split('\n'));
      }
    };
    reader.readAsText(file);
  };

  const handleTextSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bulkInput.trim()) return;

    // Allow pasting raw VINs or CSV lines directly into the stream box
    if (VIN_REGEX.test(bulkInput)) {
      const lines = bulkInput
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);

      const hasHeader = lines[0]?.toLowerCase().includes('vin');
      const csvContent = hasHeader ? lines.join('\n') : `vin\n${lines.join('\n')}`;
      const virtualCsv = new File([csvContent], 'stream-roster.csv', { type: 'text/csv' });
      await submitCsvToFleetioPipeline(virtualCsv);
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
            Drop any VIN CSV; duplicate-safe lookup matches existing Fleetio chassis first.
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
            <span className="text-[10px] text-slate-500 font-mono font-medium">
              Accepts 17-Char VINs or Make, Model, Year
            </span>
          </div>
          <textarea
            value={bulkInput}
            onChange={(e) => setBulkInput(e.target.value)}
            placeholder={
              '3AKJHHDR7KSKB7190\n1FTBW2CM5KKA84112\n— or —\nFord, F-150, 2022\nFreightliner, Cascadia, 2021'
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
            Drop a VIN roster (.csv, .txt) to auto-create Fleetio vehicles, check NHTSA recalls, and dispatch Work Orders.
          </p>
        </div>
      </div>
    </section>
  );
}