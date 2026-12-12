import React, { useState, useEffect } from 'react';
import {
  X,
  Key,
  Mail,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Copy,
  Check,
  Building2,
  Lock,
  ExternalLink,
  HelpCircle,
} from 'lucide-react';

interface FleetioIntegrationModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: () => void;
  organizationId?: string;
  clientName?: string;
}

const DEFAULT_ACCOUNT_TOKEN =
  import.meta.env.VITE_FLEETIO_ACCOUNT_TOKEN || '0827581100';

export const FleetioIntegrationModal: React.FC<FleetioIntegrationModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  organizationId,
  clientName,
}) => {
  const [activeTab, setActiveTab] = useState<'request' | 'direct'>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('connect_fleetio') === 'true' || !window.location.pathname.includes('/broker')
      ? 'direct'
      : 'request';
  });

  const [targetFleet, setTargetFleet] = useState<string>(
    clientName || organizationId || 'Vanguard Freight Lines'
  );

  // Path 1 (Request Client Access) Form State
  const [contactName, setContactName] = useState<string>('Dennis Vance');
  const [destinationEmail, setDestinationEmail] = useState<string>('safety@dennisfleet.com');
  const [carrierGoal, setCarrierGoal] = useState<string>(
    'Travelers Commercial Auto (15% Credit Defense)'
  );
  const [isSendingInvite, setIsSendingInvite] = useState<boolean>(false);
  const [inviteSuccess, setInviteSuccess] = useState<boolean>(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState<boolean>(false);

  // Path 2 (OAuth 2.0 + Optional API Key Fallback) State
  const [showManualKeyForm, setShowManualKeyForm] = useState<boolean>(false);
  const [fleetioApiKey, setFleetioApiKey] = useState<string>(
    () => localStorage.getItem('fleetio_api_key') || ''
  );
  const [fleetioAccountToken, setFleetioAccountToken] = useState<string>(
    () => localStorage.getItem('fleetio_account_token') || DEFAULT_ACCOUNT_TOKEN
  );
  const [showKeyGuide, setShowKeyGuide] = useState<boolean>(false);
  const [isConnecting, setIsConnecting] = useState<boolean>(false);
  const [isAlreadyConnected, setIsAlreadyConnected] = useState<boolean>(false);
  const [connectionMode, setConnectionMode] = useState<string | null>(null);
  const [connectionSuccess, setConnectionSuccess] = useState<boolean>(false);
  const [connectionError, setConnectionError] = useState<string | null>(null);

  const API_BASE_URL =
    import.meta.env.VITE_API_URL || 'https://ai-safety-recall-system.onrender.com';

  const resolveOrgSlug = (fleetLabel: string) => {
    const params = new URLSearchParams(window.location.search);
    return (
      params.get('org') ||
      organizationId ||
      localStorage.getItem('fleetio_org_id') ||
      fleetLabel.toLowerCase().replace(/[^a-z0-9]+/g, '-')
    );
  };

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const org = params.get('org') || params.get('fleet') || clientName || organizationId;
    if (org) {
      setTargetFleet(org);
    }

    // Clear stale OAuth redirect params if present
    if (params.has('fleetio') || params.has('reason')) {
      const cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete('fleetio');
      cleanUrl.searchParams.delete('reason');
      window.history.replaceState({}, '', cleanUrl.toString());
    }

    if (!isOpen) return;

    const checkStatus = async () => {
      try {
        const orgSlug = resolveOrgSlug(org || targetFleet);
        const res = await fetch(
          `${API_BASE_URL}/api/v1/integrations/fleetio/status?organization_id=${encodeURIComponent(orgSlug)}`
        );
        if (res.ok) {
          const data = await res.json();
          setIsAlreadyConnected(Boolean(data.connected));
          setConnectionMode(data.mode || null);
        }
      } catch (err) {
        console.warn('Could not check Fleetio status:', err);
      }
    };

    checkStatus();
  }, [isOpen, clientName, organizationId, API_BASE_URL, targetFleet]);

  if (!isOpen) return null;

  const currentBrokerName =
    sessionStorage.getItem('broker_name') || 'Apex Risk Brokers';
  const currentBrokerId =
    sessionStorage.getItem('broker_id') || 'apex-risk';

  const directAuthUrl = `${window.location.origin}/signup?broker=${encodeURIComponent(
    currentBrokerId
  )}&fleet=${encodeURIComponent(targetFleet)}&broker_name=${encodeURIComponent(
    currentBrokerName
  )}`;

  // Handle Path 1: Broker Client Dispatch
  const handleSendInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSendingInvite(true);
    setInviteError(null);

    try {
      const response = await fetch(`${API_BASE_URL}/api/broker/invite-client`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          recipient_email: destinationEmail,
          recipient_name: contactName || 'Fleet Safety Director',
          fleet_name: targetFleet,
          broker_name: currentBrokerName,
          carrier_goal: carrierGoal,
        }),
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.detail || `Server returned ${response.status}`);
      }

      setInviteSuccess(true);
    } catch (err: any) {
      console.error('Failed to dispatch client invite:', err);
      setInviteError(err.message || 'Failed to dispatch invitation.');
    } finally {
      setIsSendingInvite(false);
    }
  };

  // Handle Path 2A: Primary One-Click OAuth 2.0 Redirect
  const handleOAuthConnect = () => {
    const orgSlug = resolveOrgSlug(targetFleet);
    localStorage.setItem('fleetio_org_id', orgSlug);
    const redirectAfter = `${window.location.origin}${window.location.pathname}`;
    window.location.href = `${API_BASE_URL}/api/v1/integrations/fleetio/connect?organization_id=${encodeURIComponent(
      orgSlug
    )}&redirect_after=${encodeURIComponent(redirectAfter)}`;
  };

  // Handle Path 2B: Manual Sync (for already-connected OAuth orgs or static API keys)
  const handleDirectSync = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();

    setIsConnecting(true);
    setConnectionError(null);
    const orgSlug = resolveOrgSlug(targetFleet);

    const payload: Record<string, any> = {
      organization_id: orgSlug,
    };

    if (showManualKeyForm) {
      if (!fleetioApiKey.trim() || !fleetioAccountToken.trim()) {
        setConnectionError('Both Fleetio API Key and Account Token are required.');
        setIsConnecting(false);
        return;
      }
      const cleanKey = fleetioApiKey.trim();
      const cleanToken = fleetioAccountToken.trim();
      localStorage.setItem('fleetio_api_key', cleanKey);
      localStorage.setItem('fleetio_account_token', cleanToken);
      payload.api_token = cleanKey;
      payload.account_token = cleanToken;
    }

    try {
      const response = await fetch(`${API_BASE_URL}/api/v1/integrations/fleetio/sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.detail || `Fleetio sync failed (HTTP ${response.status})`);
      }

      setConnectionSuccess(true);
      setIsAlreadyConnected(true);
      if (onSuccess) {
        onSuccess();
      }
    } catch (err: any) {
      console.error('Fleetio sync error:', err);
      setConnectionError(err.message || 'Unable to verify Fleetio connection.');
    } finally {
      setIsConnecting(false);
    }
  };

  const handleCopyLink = () => {
    navigator.clipboard.writeText(directAuthUrl);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 2500);
  };

  const handleCompleteAndClose = () => {
    if (onSuccess) {
      onSuccess();
    }
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-md">
      <div className="relative w-full max-w-xl bg-[#0C1220] border border-cyan-500/40 rounded-2xl shadow-2xl shadow-cyan-950/60 overflow-hidden text-slate-100 font-sans">
        {/* HEADER */}
        <div className="p-6 border-b border-slate-800 bg-[#070B14] flex items-start justify-between">
          <div>
            <div className="flex items-center gap-2">
              <RefreshCw className="w-5 h-5 text-cyan-400" />
              <h2 className="text-lg font-bold text-white tracking-tight">
                Fleetio Integration &amp; Loss Control Sync
              </h2>
            </div>
            <p className="text-xs text-slate-400 mt-1 font-mono">
              Autonomous NHTSA safety defect audits &amp; underwriter rate defense.
            </p>
          </div>
          <button
            onClick={onClose}
            className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800/80 transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          {/* TARGET FLEET SELECTOR */}
          <div className="flex items-center justify-between bg-slate-950 border border-slate-800 rounded-lg px-4 py-2.5">
            <div className="flex items-center gap-2 text-xs font-mono text-slate-400">
              <Building2 className="w-4 h-4 text-cyan-400" />
              <span>TARGET FLEET:</span>
            </div>
            <span className="text-xs font-mono font-bold text-cyan-300">
              {targetFleet}
            </span>
          </div>

          {/* PATH SELECTOR TABS */}
          <div className="grid grid-cols-2 gap-2 p-1 bg-slate-950 rounded-xl border border-slate-800">
            <button
              type="button"
              onClick={() => setActiveTab('direct')}
              className={`py-2 px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-2 transition cursor-pointer ${
                activeTab === 'direct'
                  ? 'bg-cyan-950 text-cyan-300 border border-cyan-500/50 shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Key className="w-3.5 h-3.5" />
              <span>Connect Fleetio (OAuth 2.0)</span>
              <span className="text-[9px] bg-emerald-950 text-emerald-400 px-1.5 py-0.5 rounded border border-emerald-800 font-mono">
                1-CLICK
              </span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('request')}
              className={`py-2 px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-2 transition cursor-pointer ${
                activeTab === 'request'
                  ? 'bg-cyan-950 text-cyan-300 border border-cyan-500/50 shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Mail className="w-3.5 h-3.5" />
              <span>Delegate to Fleet Admin</span>
              <span className="text-[9px] bg-cyan-900/60 text-cyan-300 px-1.5 py-0.5 rounded border border-cyan-700/60 font-mono">
                BROKER
              </span>
            </button>
          </div>

          {/* ==================================================== */}
          {/* TAB 1: DIRECT OAUTH 2.0 CONNECT & SYNC               */}
          {/* ==================================================== */}
          {activeTab === 'direct' && (
            <div className="space-y-4">
              {connectionSuccess ? (
                <div className="bg-emerald-950/40 border border-emerald-700/60 rounded-xl p-5 text-center space-y-3">
                  <CheckCircle2 className="w-10 h-10 text-emerald-400 mx-auto" />
                  <h4 className="text-sm font-bold text-emerald-200">
                    Fleetio 2-Way Sync Triggered!
                  </h4>
                  <p className="text-xs text-emerald-300/80 font-mono">
                    Active power units are syncing against live federal NHTSA recall campaigns in the background.
                  </p>
                  <button
                    onClick={handleCompleteAndClose}
                    className="mt-2 bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs px-5 py-2.5 rounded-lg transition cursor-pointer font-mono shadow-lg shadow-emerald-950"
                  >
                    Return to Fleet Custody Board →
                  </button>
                </div>
              ) : (
                <>
                  {isAlreadyConnected && (
                    <div className="bg-emerald-950/40 border border-emerald-600/50 rounded-xl p-4 flex items-center justify-between gap-3">
                      <div className="flex items-start gap-2.5">
                        <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
                        <div className="text-xs">
                          <strong className="text-emerald-200 block font-semibold">
                            Fleetio Connected ({connectionMode === 'oauth' ? 'OAuth 2.0' : 'API Key'})
                          </strong>
                          <span className="text-emerald-300/80 text-[11px]">
                            Automatic 6-hour NHTSA audit &amp; work-order closeout sync is active.
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={isConnecting}
                        onClick={() => handleDirectSync()}
                        className="shrink-0 px-3 py-2 bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-bold rounded-lg text-xs font-mono cursor-pointer transition"
                      >
                        {isConnecting ? 'Syncing...' : 'Sync Now'}
                      </button>
                    </div>
                  )}

                  <div className="bg-[#070B14] border border-cyan-900/50 rounded-xl p-4 space-y-3">
                    <div className="flex items-start gap-2.5 text-xs text-slate-300">
                      <Lock className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
                      <div>
                        <strong className="text-white block text-xs font-mono">
                          Official Fleetio OAuth 2.0 Authorization
                        </strong>
                        <span className="text-[11px] text-slate-400 leading-relaxed block mt-1">
                          Sign in directly with Fleetio to authorize scoped access to active vehicle VINs, NHTSA recall issues, and shop work-order closeout status—no manual API key copying required.
                        </span>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={handleOAuthConnect}
                      className="w-full flex items-center justify-center gap-2 bg-[#06B6D4] hover:bg-cyan-400 text-slate-950 font-extrabold px-4 py-3 rounded-lg text-xs transition cursor-pointer shadow-md shadow-cyan-950 font-mono"
                    >
                      <span>
                        {isAlreadyConnected
                          ? 'Re-Authorize Fleetio OAuth 2.0'
                          : 'Authorize with Fleetio (1-Click OAuth)'}
                      </span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* Secondary Fallback: Manual API Key Entry */}
                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => setShowManualKeyForm(!showManualKeyForm)}
                      className="text-[11px] font-mono text-slate-400 hover:text-cyan-300 underline cursor-pointer"
                    >
                      {showManualKeyForm
                        ? 'Hide manual API key entry'
                        : 'Or connect using a static Fleetio API Key & Account Token'}
                    </button>

                    {showManualKeyForm && (
                      <form onSubmit={handleDirectSync} className="mt-3 space-y-3 border-t border-slate-800 pt-3">
                        <div>
                          <div className="flex items-center justify-between mb-1">
                            <label className="text-[11px] font-mono text-slate-400 uppercase">
                              Fleetio API Key
                            </label>
                            <button
                              type="button"
                              onClick={() => setShowKeyGuide(!showKeyGuide)}
                              className="text-[10px] text-cyan-400 hover:text-cyan-300 flex items-center gap-1 font-mono cursor-pointer"
                            >
                              <HelpCircle className="w-3 h-3" />
                              <span>Where do I find this?</span>
                            </button>
                          </div>
                          <input
                            type="password"
                            value={fleetioApiKey}
                            onChange={(e) => setFleetioApiKey(e.target.value)}
                            placeholder="e.g. 5f8d9a2b7c4e1f0a..."
                            className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-cyan-500 font-mono"
                            required
                          />
                        </div>

                        <div>
                          <label className="block text-[11px] font-mono text-slate-400 mb-1 uppercase">
                            Fleetio Account Token
                          </label>
                          <input
                            type="text"
                            value={fleetioAccountToken}
                            onChange={(e) => setFleetioAccountToken(e.target.value)}
                            placeholder="e.g. 0827581100"
                            className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-cyan-500 font-mono"
                            required
                          />
                        </div>

                        {showKeyGuide && (
                          <div className="bg-[#070B14] border border-cyan-800/40 rounded-lg p-3 text-xs space-y-1.5 text-slate-300 font-mono">
                            <strong className="text-cyan-400 block text-[11px]">
                              How to get API keys in 30 seconds:
                            </strong>
                            <ol className="list-decimal pl-4 space-y-1 text-[11px] text-slate-400">
                              <li>Log into Fleetio and click your profile icon in the top right.</li>
                              <li>Click <strong>API Keys</strong> &gt; <strong>+ Add API Key</strong> (Label: <em>RecallLogic Audit</em>).</li>
                              <li>Copy the generated Key and your Account Token.</li>
                            </ol>
                          </div>
                        )}

                        <div className="flex justify-end">
                          <button
                            type="submit"
                            disabled={isConnecting}
                            className="flex items-center gap-2 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-cyan-300 border border-cyan-500/40 font-bold px-4 py-2 rounded-lg text-xs transition cursor-pointer font-mono"
                          >
                            {isConnecting ? (
                              <>
                                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                                <span>Verifying Keys...</span>
                              </>
                            ) : (
                              <span>Verify &amp; Sync with API Key</span>
                            )}
                          </button>
                        </div>
                      </form>
                    )}
                  </div>

                  {connectionError && (
                    <div className="text-xs text-red-400 bg-red-950/40 border border-red-800 p-2.5 rounded-lg flex items-center gap-2 font-mono">
                      <AlertTriangle className="w-4 h-4 shrink-0 text-red-400" />
                      <span>{connectionError}</span>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* ==================================================== */}
          {/* TAB 2: BROKER CLIENT INVITATION DISPATCH             */}
          {/* ==================================================== */}
          {activeTab === 'request' && (
            <div className="space-y-4">
              <p className="text-xs text-slate-400 leading-relaxed bg-[#070B14] p-3 rounded-lg border border-slate-800">
                Delegates authorization to the fleet&apos;s maintenance or IT director. They receive a 1-click OAuth link to connect Fleetio in under 60 seconds.
              </p>

              {inviteSuccess ? (
                <div className="bg-emerald-950/40 border border-emerald-700/60 rounded-xl p-5 text-center space-y-3">
                  <CheckCircle2 className="w-10 h-10 text-emerald-400 mx-auto" />
                  <h4 className="text-sm font-bold text-emerald-200">
                    Loss-Control Audit Request Dispatched
                  </h4>
                  <p className="text-xs text-emerald-300/80 font-mono">
                    Invitation delivered to <strong className="text-white">{destinationEmail}</strong>.
                  </p>
                  <button
                    onClick={() => setInviteSuccess(false)}
                    className="text-xs text-cyan-400 underline hover:text-cyan-300 font-mono cursor-pointer"
                  >
                    Send another invitation
                  </button>
                </div>
              ) : (
                <form onSubmit={handleSendInvite} className="space-y-3.5">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-mono text-slate-400 mb-1 uppercase">
                        Fleet Safety / Shop Contact
                      </label>
                      <input
                        type="text"
                        value={contactName}
                        onChange={(e) => setContactName(e.target.value)}
                        placeholder="VP of Safety & Fleet Maintenance"
                        className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-cyan-500 font-mono"
                        required
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-mono text-slate-400 mb-1 uppercase">
                        Destination Email
                      </label>
                      <input
                        type="email"
                        value={destinationEmail}
                        onChange={(e) => setDestinationEmail(e.target.value)}
                        placeholder="safety@dennisfleet.com"
                        className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-cyan-500 font-mono"
                        required
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-mono text-slate-400 mb-1 uppercase">
                      Renewal Credit Objective
                    </label>
                    <input
                      type="text"
                      value={carrierGoal}
                      onChange={(e) => setCarrierGoal(e.target.value)}
                      placeholder="Travelers Commercial Auto (15% Credit Defense)"
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-cyan-500 font-mono"
                    />
                  </div>

                  <div className="bg-[#070B14] border border-slate-800/80 rounded-lg p-3 text-[11px] font-mono space-y-1">
                    <span className="text-slate-500 uppercase text-[10px]">Dispatched Email Preview:</span>
                    <p className="text-cyan-300 font-semibold truncate">
                      Subject: Action Required: Authorize Fleetio Access for {targetFleet}
                    </p>
                    <p className="text-slate-400 text-[10px] italic">
                      &quot;{currentBrokerName} has initiated an Underwriter Loss-Control Audit for {targetFleet}. Authorizing read-only Fleetio access eliminates punitive liability and defends a 15% rate credit at renewal.&quot;
                    </p>
                  </div>

                  {inviteError && (
                    <div className="text-xs text-red-400 bg-red-950/40 border border-red-800 p-2.5 rounded-lg flex items-center gap-2 font-mono">
                      <AlertTriangle className="w-4 h-4 shrink-0 text-red-400" />
                      <span>{inviteError}</span>
                    </div>
                  )}

                  <div className="flex items-center justify-between pt-2">
                    <button
                      type="button"
                      onClick={handleCopyLink}
                      className="flex items-center gap-1.5 text-xs text-slate-300 hover:text-white bg-slate-900 border border-slate-700 px-3 py-2 rounded-lg cursor-pointer transition font-mono"
                    >
                      {copiedLink ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedLink ? 'Link Copied!' : 'Copy Direct Link'}</span>
                    </button>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={onClose}
                        className="text-xs text-slate-400 hover:text-white px-3 py-2 cursor-pointer transition font-mono"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={isSendingInvite}
                        className="flex items-center gap-2 bg-[#06B6D4] hover:bg-cyan-400 disabled:opacity-50 text-slate-950 font-bold px-4 py-2 rounded-lg text-xs transition cursor-pointer shadow-md shadow-cyan-950 font-mono"
                      >
                        {isSendingInvite ? (
                          <>
                            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                            <span>Dispatching...</span>
                          </>
                        ) : (
                          <span>Send Client Request ↗</span>
                        )}
                      </button>
                    </div>
                  </div>
                </form>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default FleetioIntegrationModal;