import React, { useState, useRef } from "react";

export interface ParsedVehicle {
  vin: string;
  year?: number | null;
  make?: string | null;
  model?: string | null;
  unit_number?: string | null;
}

export interface FlaggedVehicle {
  row: number;
  vin: string;
  unit_number?: string | null;
  reason: string;
}

export interface ScheduleDiffSummary {
  existing_fleet_name: string;
  prior_active_count: number;
  added_count: number;
  removed_count: number;
  unchanged_count: number;
  added_vehicles: ParsedVehicle[];
  removed_vehicles: ParsedVehicle[];
  unchanged_vehicles: ParsedVehicle[];
}

export interface PreviewResponse {
  source_format: string;
  filename: string;
  detected_fleet_name?: string | null;
  detected_dot?: string | null;
  total_rows_parsed: number;
  valid_count: number;
  flagged_count: number;
  valid_vehicles: ParsedVehicle[];
  flagged_vehicles: FlaggedVehicle[];
  diff?: ScheduleDiffSummary | null;
}

export interface ExistingFleetOption {
  id: string;
  name: string;
}

interface BrokerScheduleImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  masterProfileId: string;
  underwriterRep?: string;
  apiBaseUrl?: string;
  existingFleets?: ExistingFleetOption[];
  onImportSuccess?: (result: any) => void;
}

export const BrokerScheduleImportModal: React.FC<BrokerScheduleImportModalProps> = ({
  isOpen,
  onClose,
  masterProfileId,
  underwriterRep,
  apiBaseUrl = import.meta.env.VITE_API_URL || "https://ai-safety-recall-system.onrender.com",
  existingFleets = [],
  onImportSuccess,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [importMode, setImportMode] = useState<"create" | "diff_update">("create");
  const [selectedExistingFleetId, setSelectedExistingFleetId] = useState<string>("");
  const [removeMissingVins, setRemoveMissingVins] = useState<boolean>(true);

  const [step, setStep] = useState<"upload" | "preview" | "complete">("upload");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [previewData, setPreviewData] = useState<PreviewResponse | null>(null);
  const [fleetName, setFleetName] = useState("");
  const [dotNumber, setDotNumber] = useState("");
  const [commitResult, setCommitResult] = useState<any | null>(null);

  if (!isOpen) return null;

  const selectedExistingFleet = existingFleets.find(
    (f) => f.id === selectedExistingFleetId
  );

  const resetModal = () => {
    setStep("upload");
    setError(null);
    setPreviewData(null);
    setFleetName("");
    setDotNumber("");
    setCommitResult(null);
    setRemoveMissingVins(true);
  };

  const handleClose = () => {
    resetModal();
    onClose();
  };

  const handleFileUpload = async (file: File) => {
    if (importMode === "diff_update" && !selectedExistingFleet) {
      setError("Please select an existing client fleet to run a Mid-Term Schedule Diff.");
      return;
    }

    setIsLoading(true);
    setError(null);

    try {
      const formData = new FormData();
      formData.append("file", file);
      if (importMode === "diff_update" && selectedExistingFleet) {
        formData.append("master_profile_id", masterProfileId);
        formData.append("existing_fleet_name", selectedExistingFleet.name);
      }

      const res = await fetch(`${apiBaseUrl}/api/broker/import-schedule/preview`, {
        method: "POST",
        body: formData,
      });

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.detail || `Upload failed (${res.status})`);
      }

      const data: PreviewResponse = await res.json();
      setPreviewData(data);

      if (importMode === "diff_update" && selectedExistingFleet) {
        setFleetName(selectedExistingFleet.name);
      } else {
        setFleetName(
          data.detected_fleet_name ||
            file.name.replace(/\.[^/.]+$/, "").replace(/[_-]+/g, " ")
        );
      }
      setDotNumber(data.detected_dot || "");
      setStep("preview");
    } catch (err: any) {
      setError(err.message || "Unable to parse schedule file.");
    } finally {
      setIsLoading(false);
    }
  };

  const handleCommitImport = async () => {
    if (!previewData || previewData.valid_vehicles.length === 0) return;
    if (!fleetName.trim()) {
      setError("Please enter the insured client fleet name.");
      return;
    }

    setIsLoading(true);
    setError(null);

    try {
      const res = await fetch(`${apiBaseUrl}/api/broker/import-schedule/commit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          master_profile_id: masterProfileId,
          fleet_name: fleetName.trim(),
          dot_number: dotNumber.trim() || null,
          underwriter_rep: underwriterRep || null,
          import_mode: importMode,
          existing_fleet_id: importMode === "diff_update" ? selectedExistingFleetId : null,
          remove_missing_vins: removeMissingVins,
          vehicles: previewData.valid_vehicles,
        }),
      });

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.detail || `Commit failed (${res.status})`);
      }

      const result = await res.json();
      setCommitResult(result);
      setStep("complete");
      if (onImportSuccess) onImportSuccess(result);
    } catch (err: any) {
      setError(err.message || "Failed to import schedule.");
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4">
      <div className="w-full max-w-2xl rounded-xl border border-slate-700/80 bg-slate-900 text-slate-100 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-6 py-4">
          <div>
            <span className="text-[11px] font-semibold uppercase tracking-wider text-sky-400">
              Single Chain of Custody • Schedule Ingestion
            </span>
            <h2 className="text-lg font-bold text-white">
              Import ACORD 127 / Vehicle Schedule
            </h2>
          </div>
          <button
            onClick={handleClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
          >
            ✕
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-5 max-h-[80vh] overflow-y-auto">
          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-950/50 px-4 py-3 text-sm text-rose-200">
              {error}
            </div>
          )}

          {/* STEP 1: UPLOAD & MODE SELECTION */}
          {step === "upload" && (
            <div className="space-y-4">
              {/* Mode Switcher */}
              <div className="grid grid-cols-2 gap-2 rounded-lg bg-slate-950 p-1 border border-slate-800">
                <button
                  type="button"
                  onClick={() => {
                    setImportMode("create");
                    setError(null);
                  }}
                  className={`py-2 px-3 rounded-md text-xs font-bold transition cursor-pointer ${
                    importMode === "create"
                      ? "bg-sky-500 text-slate-950"
                      : "text-slate-400 hover:text-white"
                  }`}
                >
                  + Create New Client Fleet
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setImportMode("diff_update");
                    if (!selectedExistingFleetId && existingFleets.length > 0) {
                      setSelectedExistingFleetId(existingFleets[0].id);
                    }
                    setError(null);
                  }}
                  className={`py-2 px-3 rounded-md text-xs font-bold transition cursor-pointer ${
                    importMode === "diff_update"
                      ? "bg-amber-400 text-slate-950"
                      : "text-slate-400 hover:text-white"
                  }`}
                >
                  ⇄ Mid-Term Diff Existing Fleet
                </button>
              </div>

              {importMode === "diff_update" && (
                <div className="rounded-lg border border-amber-500/40 bg-amber-950/20 p-3.5 space-y-2">
                  <label className="block text-xs font-bold uppercase tracking-wider text-amber-300">
                    Select Target Client Fleet to Compare Against *
                  </label>
                  <select
                    value={selectedExistingFleetId}
                    onChange={(e) => setSelectedExistingFleetId(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-amber-400 focus:outline-none"
                  >
                    <option value="">-- Select Active Client Fleet --</option>
                    {existingFleets.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                  <p className="text-[11px] text-slate-400">
                    Compares your uploaded schedule against active Supabase VINs to flag{" "}
                    <strong className="text-emerald-300">+ Added Power Units</strong> and{" "}
                    <strong className="text-amber-300">− Removed / Sold Units</strong> before endorsement.
                  </p>
                </div>
              )}

              <p className="text-sm text-slate-300">
                Drop an <strong className="text-white">ACORD 127 / 129 PDF</strong> or an agency management system export (<strong className="text-white">Applied Epic, AMS360, HawkSoft, NowCerts CSV/XLSX</strong>). We automatically extract VINs and validate check-digits under 49 CFR Part 565.
              </p>

              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const f = e.dataTransfer.files?.[0];
                  if (f) handleFileUpload(f);
                }}
                onClick={() => fileInputRef.current?.click()}
                className="cursor-pointer rounded-xl border-2 border-dashed border-slate-700 hover:border-sky-400 bg-slate-950/60 p-8 text-center transition"
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".pdf,.csv,.xlsx,.xls,.txt"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleFileUpload(f);
                  }}
                />
                <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-sky-500/10 text-sky-400 text-xl">
                  ↑
                </div>
                <p className="text-sm font-semibold text-white">
                  {isLoading
                    ? "Extracting & Validating VIN Schedule..."
                    : "Click to upload or drag & drop vehicle schedule"}
                </p>
                <p className="mt-1 text-xs text-slate-400">
                  Supports ACORD 127 PDF (.pdf), Excel (.xlsx), and CSV (.csv)
                </p>
              </div>
            </div>
          )}

          {/* STEP 2: PREVIEW, MID-TERM DIFF & 49 CFR 565 HYGIENE AUDIT */}
          {step === "preview" && previewData && (
            <div className="space-y-4">
              {/* Mid-Term Diff Banner */}
              {previewData.diff && (
                <div className="rounded-xl border border-amber-500/50 bg-amber-950/25 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold uppercase tracking-wider text-amber-300">
                      ⇄ Mid-Term Schedule Diff vs. {previewData.diff.existing_fleet_name} ({previewData.diff.prior_active_count} prior VINs)
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-2.5 text-center">
                    <div className="rounded-lg border border-emerald-500/40 bg-emerald-950/40 p-2.5">
                      <div className="text-[10px] font-bold uppercase text-emerald-400">+ Added Units</div>
                      <div className="text-xl font-extrabold text-white">{previewData.diff.added_count}</div>
                    </div>
                    <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 p-2.5">
                      <div className="text-[10px] font-bold uppercase text-rose-400">− Removed / Sold</div>
                      <div className="text-xl font-extrabold text-white">{previewData.diff.removed_count}</div>
                    </div>
                    <div className="rounded-lg border border-slate-700 bg-slate-950/70 p-2.5">
                      <div className="text-[10px] font-bold uppercase text-slate-400">= Unchanged</div>
                      <div className="text-xl font-extrabold text-slate-200">{previewData.diff.unchanged_count}</div>
                    </div>
                  </div>

                  {previewData.diff.removed_count > 0 && (
                    <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer pt-1">
                      <input
                        type="checkbox"
                        checked={removeMissingVins}
                        onChange={(e) => setRemoveMissingVins(e.target.checked)}
                        className="rounded border-slate-600 bg-slate-900 text-amber-400 focus:ring-0"
                      />
                      <span>
                        Remove {previewData.diff.removed_count} retired/sold VIN(s) from active custody roster upon commit
                      </span>
                    </label>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold uppercase text-slate-400 mb-1">
                    Insured Fleet Name *
                  </label>
                  <input
                    type="text"
                    value={fleetName}
                    disabled={importMode === "diff_update"}
                    onChange={(e) => setFleetName(e.target.value)}
                    placeholder="e.g., Apex Freight Lines LLC"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white disabled:opacity-70 focus:border-sky-400 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold uppercase text-slate-400 mb-1">
                    USDOT Number (Optional)
                  </label>
                  <input
                    type="text"
                    value={dotNumber}
                    onChange={(e) => setDotNumber(e.target.value)}
                    placeholder="e.g., 3491820"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-sky-400 focus:outline-none"
                  />
                </div>
              </div>

              {/* Validation Summary Badges */}
              <div className="flex flex-wrap gap-3">
                <div className="flex-1 rounded-lg border border-emerald-500/30 bg-emerald-950/30 px-4 py-3">
                  <div className="text-xs text-emerald-400 font-semibold">✓ Clean 49 CFR 565 VINs</div>
                  <div className="text-2xl font-bold text-white">{previewData.valid_count}</div>
                </div>
                <div className="flex-1 rounded-lg border border-amber-500/30 bg-amber-950/30 px-4 py-3">
                  <div className="text-xs text-amber-400 font-semibold">⚠ Flagged / Typo VINs</div>
                  <div className="text-2xl font-bold text-white">{previewData.flagged_count}</div>
                </div>
              </div>

              {/* Flagged VINs Table */}
              {previewData.flagged_vehicles.length > 0 && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-950/20 p-3">
                  <div className="text-xs font-bold uppercase text-amber-300 mb-2">
                    Pre-Submission VIN Hygiene Alerts (Fix before carrier submission)
                  </div>
                  <div className="space-y-1.5 max-h-32 overflow-y-auto text-xs">
                    {previewData.flagged_vehicles.map((f, i) => (
                      <div key={i} className="flex justify-between gap-2 text-slate-300 border-b border-slate-800/60 pb-1">
                        <span className="font-mono text-amber-200">{f.vin}</span>
                        <span className="text-slate-400">{f.reason}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Valid VINs Preview */}
              <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3">
                <div className="text-xs font-bold uppercase text-slate-400 mb-2">
                  Ready to Scrub &amp; Sync ({previewData.valid_count} Power Units)
                </div>
                <div className="space-y-1 max-h-40 overflow-y-auto text-xs font-mono">
                  {previewData.valid_vehicles.map((v, i) => {
                    const isAdded = previewData.diff?.added_vehicles.some(
                      (av) => av.vin === v.vin
                    );
                    return (
                      <div key={i} className="flex items-center justify-between text-slate-200 border-b border-slate-800/50 py-1">
                        <div className="flex items-center gap-2">
                          <span>{v.vin}</span>
                          {isAdded && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/50 text-[10px] font-bold text-emerald-300">
                              + ADDED
                            </span>
                          )}
                        </div>
                        <span className="text-slate-400">
                          {[v.unit_number, v.year, v.make, v.model].filter(Boolean).join(" • ") || "Ready for vPIC Decode"}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* STEP 3: COMMIT COMPLETE */}
          {step === "complete" && commitResult && (
            <div className="space-y-4">
              <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/30 p-4">
                <div className="text-xs font-bold uppercase text-emerald-400">
                  {commitResult.import_mode === "diff_update"
                    ? "Mid-Term Custody Diff Committed & Scrubbed"
                    : "Schedule Imported & Scrubbed"}
                </div>
                <h3 className="text-xl font-bold text-white mt-1">{commitResult.fleet_name}</h3>
                <div className="mt-3 grid grid-cols-3 gap-3 text-center">
                  <div className="rounded-lg bg-slate-950/80 p-2.5">
                    <div className="text-[11px] text-slate-400">Active Units</div>
                    <div className="text-lg font-bold text-white">{commitResult.vehicles_imported}</div>
                  </div>
                  <div className="rounded-lg bg-slate-950/80 p-2.5">
                    <div className="text-[11px] text-slate-400">Open NHTSA Recalls</div>
                    <div className="text-lg font-bold text-rose-400">{commitResult.total_open_recalls}</div>
                  </div>
                  <div className="rounded-lg bg-slate-950/80 p-2.5">
                    <div className="text-[11px] text-slate-400">Open Exposure</div>
                    <div className="text-lg font-bold text-amber-300">
                      ${Number(commitResult.punitive_exposure || 0).toLocaleString()}
                    </div>
                  </div>
                </div>

                {commitResult.diff_metrics && (
                  <div className="mt-3 pt-3 border-t border-emerald-800/50 flex flex-wrap justify-between gap-2 text-xs font-mono text-slate-200">
                    <span className="text-emerald-300">
                      +{commitResult.diff_metrics.added_count} Added ({commitResult.diff_metrics.added_open_recalls} open recalls)
                    </span>
                    <span className="text-rose-300">
                      −{commitResult.diff_metrics.removed_count} Removed
                    </span>
                    <span className="text-slate-400">
                      ={commitResult.diff_metrics.unchanged_count} Unchanged
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-slate-800 px-6 py-4 bg-slate-950/50">
          {step === "preview" ? (
            <>
              <button
                onClick={resetModal}
                className="rounded-lg border border-slate-700 px-4 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-800 cursor-pointer"
              >
                ← Upload Different File
              </button>
              <button
                onClick={handleCommitImport}
                disabled={isLoading || previewData?.valid_count === 0}
                className="rounded-lg bg-sky-500 px-5 py-2 text-xs font-bold text-slate-950 hover:bg-sky-400 disabled:opacity-50 cursor-pointer"
              >
                {isLoading
                  ? "Decoding & Scrubbing NHTSA..."
                  : importMode === "diff_update"
                  ? `Sync Mid-Term Diff (${previewData?.valid_count} VINs) →`
                  : `Create Fleet & Scrub ${previewData?.valid_count} VINs →`}
              </button>
            </>
          ) : step === "complete" ? (
            <button
              onClick={handleClose}
              className="ml-auto rounded-lg bg-emerald-500 px-5 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400 cursor-pointer"
            >
              Done &amp; View in Portfolio →
            </button>
          ) : (
            <button
              onClick={handleClose}
              className="ml-auto rounded-lg border border-slate-700 px-4 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-800 cursor-pointer"
            >
              Cancel
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default BrokerScheduleImportModal;