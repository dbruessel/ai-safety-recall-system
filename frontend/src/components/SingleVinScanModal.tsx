import React, { useState } from 'react';
import { supabase } from '../supabaseClient';
import { trackEvent } from '../utils/telemetry';

export interface SingleVinScanModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: (newAsset: {
    vin: string;
    year: string;
    make: string;
    model: string;
    recallCount: number;
  }) => void;
}

interface ScannedVehicle {
  year: string;
  make: string;
  model: string;
  recallCount: number;
}

export const SingleVinScanModal: React.FC<SingleVinScanModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
}) => {
  const [vinInput, setVinInput] = useState<string>('');
  const [isScanning, setIsScanning] = useState<boolean>(false);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [scanResult, setScanResult] = useState<ScannedVehicle | null>(null);
  const [error, setError] = useState<string>('');
  const [successMessage, setSuccessMessage] = useState<string>('');

  if (!isOpen) return null;

  const queryDirectNhtsa = async (cleanVin: string): Promise<ScannedVehicle> => {
    let year = '2023';
    let make = 'COMMERCIAL';
    let model = 'POWER UNIT';
    let recallCount = 0;

    const vpicRes = await fetch(
      `https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/${encodeURIComponent(
        cleanVin
      )}?format=json`
    );
    if (vpicRes.ok) {
      const vpicData = await vpicRes.json();
      const item = vpicData?.Results?.[0];
      if (item) {
        if (item.ModelYear) year = String(item.ModelYear).trim();
        if (item.Make) make = String(item.Make).toUpperCase().trim();
        if (item.Model) model = String(item.Model).toUpperCase().trim();
      }
    }

    if (make !== 'COMMERCIAL' && model !== 'POWER UNIT' && year) {
      const recallsRes = await fetch(
        `https://api.nhtsa.gov/recalls/recallsByVehicle?make=${encodeURIComponent(
          make
        )}&model=${encodeURIComponent(model)}&modelYear=${encodeURIComponent(year)}`
      );
      if (recallsRes.ok) {
        const recallsData = await recallsRes.json();
        recallCount = Array.isArray(recallsData?.results) ? recallsData.results.length : 0;
      }
    }

    return { year, make, model, recallCount };
  };

  const handleScanVin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccessMessage('');
    setScanResult(null);

    const cleanVin = vinInput.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(cleanVin)) {
      setError('Please enter a valid 17-character VIN (letters I, O, and Q are excluded).');
      return;
    }

    setIsScanning(true);

    try {
      const apiBaseUrl =
        import.meta.env.VITE_API_URL || 'https://ai-safety-recall-system.onrender.com';
      const response = await fetch(`${apiBaseUrl}/api/audit/verify-vin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vin: cleanVin }),
      });

      let resolved: ScannedVehicle;
      if (response.ok) {
        const data = await response.json();
        resolved = {
          year: String(data.year || '2023'),
          make: String(data.make || 'COMMERCIAL').toUpperCase(),
          model: String(data.model || 'POWER UNIT').toUpperCase(),
          recallCount: Number(data.recall_count || 0),
        };
      } else {
        resolved = await queryDirectNhtsa(cleanVin);
      }

      setScanResult(resolved);
      trackEvent({
        event: 'live_vin_scanned',
        portal: 'fleet',
        metadata: {
          is_high_intent: true,
          source: 'single_vin_scan_modal',
          vin: cleanVin,
          decoded_year: resolved.year,
          decoded_make: resolved.make,
          decoded_model: resolved.model,
          recalls_found: resolved.recallCount,
        },
      });
    } catch {
      try {
        const fallback = await queryDirectNhtsa(cleanVin);
        setScanResult(fallback);
      } catch {
        setError('Unable to reach federal NHTSA recall database. Please try again.');
      }
    } finally {
      setIsScanning(false);
    }
  };

  const handleSaveToFleet = async () => {
    if (!scanResult) return;
    setIsSaving(true);
    setError('');
    setSuccessMessage('');

    try {
      const {
        data: { user },
        error: authError,
      } = await supabase.auth.getUser();

      if (authError || !user) {
        throw new Error('Authentication session expired. Please sign in again.');
      }

      const cleanVin = vinInput.trim().toUpperCase();

      const { error: insertError } = await supabase.from('fleet_assets').insert([
        {
          profile_id: user.id,
          vin: cleanVin,
          year: scanResult.year,
          make: scanResult.make,
          model: scanResult.model,
          unit_number: `UNIT-${cleanVin.slice(-4)}`,
          created_at: new Date().toISOString(),
        },
      ]);

      if (insertError) {
        console.warn('fleet_assets insert failed, falling back to monitored_vehicles:', insertError);

        const { error: fallbackError } = await supabase.from('monitored_vehicles').insert([
          {
            profile_id: user.id,
            vin: cleanVin,
            year: scanResult.year,
            make: scanResult.make,
            model: scanResult.model,
            created_at: new Date().toISOString(),
          },
        ]);

        if (fallbackError) {
          throw fallbackError;
        }
      }

      const newAsset = {
        vin: cleanVin,
        year: scanResult.year,
        make: scanResult.make,
        model: scanResult.model,
        recallCount: scanResult.recallCount,
      };

      setSuccessMessage('Vehicle successfully added to Monitored Fleet!');

      setTimeout(() => {
        if (onSuccess) {
          onSuccess(newAsset);
        }
        onClose();
      }, 800);
    } catch (err: any) {
      console.error('Database save error:', err);
      setError(err.message || 'Failed to save vehicle asset.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm font-mono">
      <div className="bg-[#0D1322] border border-slate-800 rounded-2xl p-6 max-w-lg w-full shadow-2xl space-y-4 relative">
        <div className="flex justify-between items-center border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2">
            <span className="text-amber-400">⚡</span>
            <h3 className="text-sm font-bold text-white uppercase">
              Instant Single-VIN Scan Console
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-white transition cursor-pointer text-sm"
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleScanVin} className="space-y-3">
          <label className="block text-xs font-bold text-slate-300 uppercase">
            ENTER 17-DIGIT VEHICLE IDENTIFICATION NUMBER (VIN)
          </label>
          <div className="flex gap-2">
            <input
              type="text"
              required
              maxLength={17}
              value={vinInput}
              onChange={(e) => setVinInput(e.target.value.toUpperCase())}
              placeholder="3AKJHHDR5KSKB7190"
              className="flex-1 bg-[#070B14] border border-slate-800 rounded-lg p-2.5 text-xs text-white uppercase font-mono focus:outline-none focus:border-[#06B6D4]"
            />
            <button
              type="submit"
              disabled={isScanning}
              className="px-4 py-2.5 bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs rounded-lg transition cursor-pointer font-mono whitespace-nowrap"
            >
              {isScanning ? 'Scanning...' : 'Scan VIN'}
            </button>
          </div>
        </form>

        {error && (
          <div className="p-3 rounded-lg bg-red-950/40 border border-red-800/80 text-red-300 text-xs">
            {error}
          </div>
        )}

        {successMessage && (
          <div className="p-3 rounded-lg bg-emerald-950/40 border border-emerald-800/80 text-emerald-300 text-xs">
            ✓ {successMessage}
          </div>
        )}

        {scanResult && (
          <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-3">
            <div className="flex justify-between items-center text-xs">
              <div>
                <span className="font-bold text-white">
                  {scanResult.year} {scanResult.make} {scanResult.model}
                </span>
                <div className="text-[10px] text-slate-500">VIN: {vinInput.toUpperCase()}</div>
              </div>
              <span
                className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                  scanResult.recallCount > 0
                    ? 'bg-red-950 text-red-400 border border-red-800'
                    : 'bg-emerald-950 text-emerald-400 border border-emerald-800'
                }`}
              >
                {scanResult.recallCount > 0
                  ? `${scanResult.recallCount} Open Recalls Found`
                  : '0 Open Recalls Found'}
              </span>
            </div>

            <button
              type="button"
              onClick={handleSaveToFleet}
              disabled={isSaving}
              className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-800 text-white font-bold text-xs rounded-lg transition cursor-pointer font-mono"
            >
              {isSaving ? 'Saving to Database...' : '+ Add Vehicle to Monitored Fleet'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export default SingleVinScanModal;