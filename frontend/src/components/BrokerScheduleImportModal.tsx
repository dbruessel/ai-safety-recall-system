import React, { useState } from "react";

interface ParsedVehicle {
  vin: string;
  year: number | null;
  make: string | null;
  model: string | null;
  unit_number: string | null;
  is_valid_vin: boolean;
  validation_error: string | null;
}

interface PreviewResponse {
  fleet_name: string;
  total_extracted: number;
  valid_count: number;
  flagged_count: number;
  valid_vehicles: ParsedVehicle[];
  flagged_vehicles: ParsedVehicle[];
}

interface BrokerScheduleImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  masterProfileId: string;
  underwriterRep?: string;
  apiBaseUrl?: string;
  onImportSuccess?: (result: any) => void;
}

export const BrokerScheduleImportModal: React.FC<BrokerScheduleImportModalProps> = ({
  isOpen,
  onClose,
  masterProfileId,
  underwriterRep,
  apiBaseUrl = "https://ai-safety-recall-system.onrender.com",
  onImportSuccess,
}) => {
  const [file, setFile] = useState<File | null>(null);
  const [fleetName, setFleetName] = useState("");
  const [dotNumber, setDotNumber] = useState("");
  const [loading, setLoading] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [commitResult, setCommitResult] = useState<any | null>(null);

  if (!isOpen) return null;

  const handleFileChange = async (selected: File) => {
    setFile(selected);
    setError(null);
    setPreview(null);
    setCommitResult(null);
    setLoading(true);

    try {
      const formData = new FormData();
      formData.append("file", selected);
      if (fleetName.trim()) {
        formData.append("fleet_name", fleetName.trim());
      }

      const res = await fetch(`${apiBaseUrl}/api/broker/import-schedule/preview`, {
        method: "POST",
        body: formData,
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || "Failed to parse schedule file.");
      }

      setPreview(data);
      if (!fleetName.trim() && data.fleet_name && data.fleet_name !== "Unnamed Client Fleet") {
        setFleetName(data.fleet_name);
      }
    } catch (err: any) {
      setError(err.message || "Error reading vehicle schedule.");
    } finally {
      setLoading(false);
    }
  };

  const handleCommit = async () => {
    if (!preview || preview.valid_vehicles.length === 0) return;
    setCommitting(true);
    setError(null);

    try {
      const res = await fetch(`${apiBaseUrl}/api/broker/import-schedule/commit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          master_profile_id: masterProfileId,
          fleet_name: fleetName.trim() || preview.fleet_name || "Unnamed Client Fleet",
          dot_number: dotNumber.trim() || null,
          underwriter_rep: underwriterRep || null,
          vehicles: preview.valid_vehicles,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || "Failed to commit fleet schedule.");
      }

      setCommitResult(data);
      if (onImportSuccess) onImportSuccess(data);
    } catch (err: any) {
      setError(err.message || "Error importing client fleet.");
    } finally {
      setCommitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
      <div className="w-full max-w-2xl rounded-xl border border-slate-800 bg-[#0C1220] p-6 text-slate-100 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 pb-4">
          <div>
            <span className="font-mono text-xs font-bold uppercase tracking-wider text-sky-400">
              Universal Schedule Importer
            </span>
            <h2 className="mt-1 text-lg font-bold text-white">
              Import ACORD 127 / Vehicle Schedule
            </h2>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg px-3 py-1 text-sm text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            ✕
          </button>
        </div>

        <div className="mt-4 space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="block font-mono text-xs uppercase text-slate-400">
                Client / Insured Fleet Name
              </label>
              <input
                type="text"
                value={fleetName}
                onChange={(e) => setFleetName(e.target.value)}
                placeholder="e.g., Apex Freight Lines LLC"
                className="mt-1 w-full rounded-lg border border-slate-700 bg-[#070B14] px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-sky-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="block font-mono text-xs uppercase text-slate-400">
                USDOT # (Optional)
              </label>
              <input
                type="text"
                value={dotNumber}
                onChange={(e) => setDotNumber(e.target.value)}
                placeholder="e.g., 3491820"
                className="mt-1 w-full rounded-lg border border-slate-700 bg-[#070B14] px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-sky-500 focus:outline-none"
              />
            </div>
          </div>

          {/* Drag & Drop Zone */}
          <label
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (e.dataTransfer.files?.[0]) handleFileChange(e.dataTransfer.files[0]);
            }}
            className="flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-700 bg-[#070B14] p-6 text-center transition hover:border-sky-500"
          >
            <input
              type="file"
              accept=".pdf,.csv,.xlsx,.xls"
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.[0]) handleFileChange(e.target.files[0]);
              }}
            />
            <div className="font-mono text-sm font-bold text-sky-400">
              {loading
                ? "Scanning VINs & Running 49 CFR Part 565 Check..."
                : file
                ? `Selected: ${file.name}`
                : "Drop ACORD 127/129 PDF, Excel (.xlsx), or CSV Schedule Here"}
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Supports Applied Epic, AMS360, HawkSoft, and NowCerts vehicle exports
            </p>
          </label>

          {error && (
            <div className="rounded-lg border border-red-800 bg-red-950/60 px-4 py-3 text-xs text-red-300">
              {error}
            </div>
          )}

          {/* Step 1 Preview Summary */}
          {preview && !commitResult && (
            <div className="space-y-3 rounded-xl border border-slate-800 bg-[#070B14] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-sm font-semibold text-white">
                  VIN Hygiene & 49 CFR 565 Audit
                </div>
                <div className="flex gap-2 font-mono text-xs">
                  <span className="rounded-full border border-emerald-800 bg-emerald-950 px-2.5 py-0.5 text-emerald-400">
                    ✓ {preview.valid_count} Valid VINs
                  </span>
                  {preview.flagged_count > 0 && (
                    <span className="rounded-full border border-amber-800 bg-amber-950 px-2.5 py-0.5 text-amber-400">
                      ⚠ {preview.flagged_count} Flagged
                    </span>
                  )}
                </div>
              </div>

              {preview.flagged_vehicles.length > 0 && (
                <div className="max-h-28 overflow-y-auto rounded-lg border border-amber-900/60 bg-amber-950/20 p-2.5 text-xs">
                  <div className="mb-1 font-semibold text-amber-300">
                    Flagged VINs (excluded until corrected):
                  </div>
                  {preview.flagged_vehicles.map((fv, idx) => (
                    <div key={idx} className="font-mono text-amber-200/90">
                      • {fv.unit_number ? `${fv.unit_number}: ` : ""}
                      <strong>{fv.vin || "BLANK"}</strong> — {fv.validation_error}
                    </div>
                  ))}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  onClick={onClose}
                  className="rounded-lg border border-slate-700 px-4 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  onClick={handleCommit}
                  disabled={committing || preview.valid_count === 0}
                  className="rounded-lg bg-cyan-500 px-4 py-2 text-xs font-extrabold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
                >
                  {committing
                    ? "Decoding VINs & Scrubbing NHTSA Recalls..."
                    : `Create Fleet & Scrub ${preview.valid_count} VINs →`}
                </button>
              </div>
            </div>
          )}

          {/* Step 2 Commit Result */}
          {commitResult && (
            <div className="rounded-xl border border-emerald-800 bg-emerald-950/30 p-4 text-sm">
              <div className="font-bold text-emerald-400">
                ✓ {commitResult.fleet_name} Imported & Scrubbed
              </div>
              <p className="mt-1 text-xs text-slate-300">
                Imported <strong>{commitResult.vehicles_imported}</strong> verified power units • Safety Score:{" "}
                <strong className="text-sky-300">{commitResult.safety_score}/100</strong> • Open Recalls:{" "}
                <strong className="text-amber-300">{commitResult.total_open_recalls}</strong>
              </p>
              <div className="mt-3 flex justify-end">
                <button
                  onClick={onClose}
                  className="rounded-lg bg-emerald-500 px-4 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-400"
                >
                  Done
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};