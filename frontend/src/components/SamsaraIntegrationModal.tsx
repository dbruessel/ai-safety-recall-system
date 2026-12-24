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
  Sparkles,
  HelpCircle,
  Radio,
} from 'lucide-react';

interface SamsaraIntegrationModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: () => void;
  organizationId?: string;
  profileId?: string;
  clientName?: string;
  isDemoMode?: boolean;
}

export const SamsaraIntegrationModal: React.FC<SamsaraIntegrationModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  organizationId,
  profileId,
  clientName,
  isDemoMode = false,
}) => {
  // Default to Path 2 when client arrives via connect_samsara invite parameter
  const [activeTab, setActiveTab] = useState<'request' | 'direct'>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('connect_samsara') === 'true' ||
      params.get('provider')?.toLowerCase() === 'samsara'
      ? 'direct'
      : 'request';
  });

  const [targetFleet, setTargetFleet] = useState<string>(
    clientName || organizationId || 'Fleet Account'
  );

  // Path 1 (Request Client Access) Form State
  const [contactName, setContactName] = useState<string>('');
  const [destinationEmail, setDestinationEmail] = useState<string>('');
  const [carrierGoal, setCarrierGoal] = useState<string>(
    'Commercial Auto Renewal Documentation'
  );
  const [isSendingInvite, setIsSendingInvite] = useState<boolean>(false);
  const [inviteSuccess, setInviteSuccess] = useState<boolean>(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState<boolean>(false);
  const [copiedWebhook, setCopiedWebhook] = useState<boolean>(false);

  // Path 2 (Direct API Entry) Form State
  const [samsaraApiToken, setSamsaraApiToken] = useState<string>(() =>
    isDemoMode ? 'samsara_api_demo_token_9841' : ''
  );
  const [showKeyGuide, setShowKeyGuide] = useState<boolean>(false);
  const [isConnecting, setIsConnecting] = useState<boolean>(false);
  const [connectionSuccess, setConnectionSuccess] = useState<boolean>(false);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);

  const API_BASE_URL =
    import.meta.env.VITE_API_URL || 'https://ai-safety-recall-system.onrender.com';

  const webhookCallbackUrl = `${API_BASE_URL}/api/v1/integrations/samsara/webhook`;

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const org =
      params.get('org') || params.get('fleet') || clientName || organizationId;
    if (org) {
      setTargetFleet(org);
    }
    if (isDemoMode) {
      setSamsaraApiToken((prev) => prev || 'samsara_api_demo_token_9841');
    }
    if (
      params.get('connect_samsara') === 'true' ||
      params.get('provider')?.toLowerCase() === 'samsara'
    ) {
      setActiveTab('direct');
    }
  }, [isOpen, clientName, organizationId, isDemoMode]);

  if (!isOpen) return null;

  const currentBrokerName =
    sessionStorage.getItem('broker_name') || 'Brokerage Partner';
  const currentBrokerId =
    sessionStorage.getItem('broker_id') || 'broker-partner';

  const directAuthUrl = `${window.location.origin}/signup?broker=${encodeURIComponent(
    currentBrokerId
  )}&fleet=${encodeURIComponent(targetFleet)}&broker_name=${encodeURIComponent(
    currentBrokerName
  )}&provider=samsara`;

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
          integration_provider: 'Samsara',
        }),
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.detail || `Server returned ${response.status}`);
      }

      setInviteSuccess(true);
    } catch (err: any) {
      console.error('Failed to dispatch Samsara pilot/access invite:', err);
      setInviteError(err.message || 'Failed to dispatch invitation.');
    } finally {
      setIsSendingInvite(false);
    }
  };

  // Handle Path 2: Direct Samsara API Token Verification & Pilot Queue
  const handleDirectConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!samsaraApiToken.trim()) {
      setConnectionError('A Samsara Read-Only API Token is required for pilot testing.');
      return;
    }

    setIsConnecting(true);
    setConnectionError(null);

    const cleanToken = samsaraApiToken.trim();

    try {
      const response = await fetch(
        `${API_BASE_URL}/api/v1/integrations/samsara/sync`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            api_token: cleanToken,
            organization_id: organizationId || null,
            profile_id: profileId || null,
            preview_mode: isDemoMode,
          }),
        }
      );

      if (!response.ok) {
        if (isDemoMode && cleanToken.includes('demo')) {
          await new Promise((resolve) => setTimeout(resolve, 600));
          setSyncMessage(
            'Demo preview only: simulated Samsara telematics payload (not a live carrier sync).'
          );
          setConnectionSuccess(true);
          onSuccess?.();
          return;
        }
        const errorData = await response.json().catch(() => ({}));
        throw new Error(
          errorData.detail ||
            `Samsara authentication failed (HTTP ${response.status}). Verify token scopes.`
        );
      }

      const data = await response.json().catch(() => ({}));
      setSyncMessage(
        data.message ||
          'Samsara pilot credentials submitted for validation. Live self-serve sync is upcoming.'
      );
      setConnectionSuccess(true);
      onSuccess?.();
    } catch (err: any) {
      console.error('Samsara sync error:', err);
      setConnectionError(
        err.message || 'Failed to validate Samsara API token.'
      );
    } finally {
      setIsConnecting(false);
    }
  };

  const handleCopyLink = () => {
    navigator.clipboard.writeText(directAuthUrl);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 2500);
  };

  const handleCopyWebhook = () => {
    navigator.clipboard.writeText(webhookCallbackUrl);
    setCopiedWebhook(true);
    setTimeout(() => setCopiedWebhook(false), 2500);
  };

  const handleCompleteAndClose = () => {
    onSuccess?.();
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-md">
      <div className="relative w-full max-w-xl bg-[#0C1220] border border-amber-500/40 rounded-2xl shadow-2xl shadow-slate-950/80 overflow-hidden text-slate-100 font-sans">
        {/* HEADER */}
        <div className="p-6 border-b border-slate-800 bg-[#070B14] flex items-start justify-between">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <Radio className="w-5 h-5 text-amber-400" />
              <h2 className="text-lg font-bold text-white tracking-tight">
                Samsara &amp; Geotab Telematics
              </h2>
              <span className="text-[10px] bg-amber-950/80 text-amber-300 px-2 py-0.5 rounded border border-amber-700/60 font-mono">
                UPCOMING · MARKETPLACE CERTIFICATION
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-1 font-mono">
              Fleetio 2-way work orders &amp; CSV rosters are live today; automated telematics sync is rolling out in phases.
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
              onClick={() => setActiveTab('request')}
              className={`py-2 px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-2 transition cursor-pointer ${
                activeTab === 'request'
                  ? 'bg-cyan-950 text-cyan-300 border border-cyan-500/50 shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Mail className="w-3.5 h-3.5" />
              <span>Path 1: Pilot Invite</span>
              <span className="text-[9px] bg-cyan-900/60 text-cyan-300 px-1.5 py-0.5 rounded border border-cyan-700/60 font-mono">
                BROKER
              </span>
            </button>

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
              <span>Path 2: Token Preview</span>
              <span className="text-[9px] bg-amber-950 text-amber-300 px-1.5 py-0.5 rounded border border-amber-800 font-mono">
                PILOT
              </span>
            </button>
          </div>

          {/* PATH 1: BROKER CLIENT INVITATION DISPATCH */}
          {activeTab === 'request' && (
            <div className="space-y-4">
              <p className="text-xs text-slate-400 leading-relaxed bg-[#070B14] p-3 rounded-lg border border-slate-800">
                Shares a pilot-onboarding link with the fleet&apos;s safety or IT director to coordinate upcoming Samsara telematics testing alongside active NHTSA and Fleetio workflows.
              </p>

              {inviteSuccess ? (
                <div className="bg-emerald-950/40 border border-emerald-700/60 rounded-xl p-5 text-center space-y-3">
                  <CheckCircle2 className="w-10 h-10 text-emerald-400 mx-auto" />
                  <h4 className="text-sm font-bold text-emerald-200">
                    Pilot Onboarding Request Sent
                  </h4>
                  <p className="text-xs text-emerald-300/80 font-mono">
                    Invitation delivered to{' '}
                    <strong className="text-white">{destinationEmail}</strong>.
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
                        Fleet Safety / IT Contact
                      </label>
                      <input
                        type="text"
                        value={contactName}
                        onChange={(e) => setContactName(e.target.value)}
                        placeholder="VP of Safety & Fleet Operations"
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
                        placeholder="safety@fleet-domain.com"
                        className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-cyan-500 font-mono"
                        required
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-mono text-slate-400 mb-1 uppercase">
                      Renewal Documentation Goal
                    </label>
                    <input
                      type="text"
                      value={carrierGoal}
                      onChange={(e) => setCarrierGoal(e.target.value)}
                      placeholder="Commercial Auto Renewal Documentation"
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-cyan-500 font-mono"
                    />
                  </div>

                  <div className="bg-[#070B14] border border-slate-800/80 rounded-lg p-3 text-[11px] font-mono space-y-1">
                    <span className="text-slate-500 uppercase text-[10px]">
                      Dispatched Email Preview:
                    </span>
                    <p className="text-cyan-300 font-semibold truncate">
                      Subject: Upcoming Samsara Pilot Coordination for {targetFleet}
                    </p>
                    <p className="text-slate-400 text-[10px] italic">
                      &quot;{currentBrokerName} invited {targetFleet} to coordinate upcoming read-only Samsara telematics testing alongside RecallLogic&apos;s NHTSA and Fleetio recall-custody workflow.&quot;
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
                      {copiedLink ? (
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>{copiedLink ? 'Link Copied!' : 'Copy Pilot Link'}</span>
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
                          <span>Send Pilot Invite ↗</span>
                        )}
                      </button>
                    </div>
                  </div>
                </form>
              )}
            </div>
          )}

          {/* PATH 2: CLIENT DIRECT API TOKEN PREVIEW */}
          {activeTab === 'direct' && (
            <div className="space-y-4">
              {isDemoMode ? (
                <div className="bg-amber-950/40 border border-amber-500/50 rounded-xl p-3.5 flex items-start gap-3">
                  <Sparkles className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                  <div className="text-xs">
                    <strong className="text-amber-300 block font-semibold">
                      Demo Preview Mode: Simulated Telematics Fixture
                    </strong>
                    <span className="text-slate-300 text-[11px] leading-tight block mt-0.5">
                      Uses a placeholder token for UI walkthroughs only. Production Samsara sync is upcoming pending Marketplace certification.
                    </span>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-slate-400 leading-relaxed bg-[#070B14] p-3 rounded-lg border border-slate-800">
                  Samsara telematics sync is currently in pilot/certification. You can stage a read-only token for partner validation, or use CSV rosters and Fleetio work orders for active tracking today.
                </p>
              )}

              {connectionSuccess ? (
                <div className="bg-emerald-950/40 border border-emerald-700/60 rounded-xl p-5 text-center space-y-3">
                  <CheckCircle2 className="w-10 h-10 text-emerald-400 mx-auto" />
                  <h4 className="text-sm font-bold text-emerald-200">
                    Pilot Preview Recorded
                  </h4>
                  <p className="text-xs text-emerald-300/80 font-mono">
                    {syncMessage}
                  </p>
                  <button
                    onClick={handleCompleteAndClose}
                    className="mt-2 bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs px-5 py-2.5 rounded-lg transition cursor-pointer font-mono shadow-lg shadow-emerald-950"
                  >
                    Return to Fleet Workspace →
                  </button>
                </div>
              ) : (
                <form onSubmit={handleDirectConnect} className="space-y-3.5">
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[11px] font-mono text-slate-400 uppercase">
                        Samsara Read-Only API Token (Pilot)
                      </label>
                      <button
                        type="button"
                        onClick={() => setShowKeyGuide(!showKeyGuide)}
                        className="text-[10px] text-cyan-400 hover:text-cyan-300 flex items-center gap-1 font-mono cursor-pointer"
                      >
                        <HelpCircle className="w-3 h-3" />
                        <span>Token scope guide</span>
                      </button>
                    </div>
                    <input
                      type="password"
                      value={samsaraApiToken}
                      onChange={(e) => setSamsaraApiToken(e.target.value)}
                      placeholder="samsara_api_..."
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-cyan-500 font-mono"
                      required
                    />
                  </div>

                  {/* WEBHOOK ENDPOINT FOR PILOT VALIDATION */}
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[11px] font-mono text-slate-400 uppercase">
                        Webhook Callback URL (Pilot / Sandbox)
                      </label>
                      <button
                        type="button"
                        onClick={handleCopyWebhook}
                        className="text-[10px] text-cyan-400 hover:text-cyan-300 flex items-center gap-1 font-mono cursor-pointer"
                      >
                        {copiedWebhook ? (
                          <Check className="w-3 h-3 text-emerald-400" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                        <span>{copiedWebhook ? 'Copied' : 'Copy Endpoint'}</span>
                      </button>
                    </div>
                    <div className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-[11px] text-slate-400 font-mono truncate">
                      {webhookCallbackUrl}
                    </div>
                  </div>

                  {showKeyGuide && (
                    <div className="bg-[#070B14] border border-cyan-800/40 rounded-lg p-3 text-xs space-y-1.5 text-slate-300 font-mono">
                      <strong className="text-cyan-400 block text-[11px]">
                        Planned read-only scopes for pilot validation:
                      </strong>
                      <ol className="list-decimal pl-4 space-y-1 text-[11px] text-slate-400">
                        <li>Open Samsara Cloud <strong>Settings &gt; API Tokens</strong>.</li>
                        <li>Create a read-only token scoped to vehicles, stats, and DVIRs.</li>
                        <li>Confirm certification availability with RecallLogic before production rollout.</li>
                      </ol>
                    </div>
                  )}

                  <div className="bg-[#070B14] border border-cyan-900/50 rounded-lg p-3 flex items-start gap-2.5 text-xs text-slate-300">
                    <Lock className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
                    <div>
                      <strong className="text-white block text-[11px] font-mono">
                        Read-Only Scope Principle
                      </strong>
                      <span className="text-[10px] text-slate-400 leading-tight block mt-0.5">
                        Designed for read-only VIN, odometer, and DVIR correlation once enabled—no hardware swaps required.
                      </span>
                    </div>
                  </div>

                  {connectionError && (
                    <div className="text-xs text-red-400 bg-red-950/40 border border-red-800 p-2.5 rounded-lg flex items-center gap-2 font-mono">
                      <AlertTriangle className="w-4 h-4 shrink-0 text-red-400" />
                      <span>{connectionError}</span>
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={onClose}
                      className="text-xs text-slate-400 hover:text-white px-3 py-2 cursor-pointer transition font-mono"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={isConnecting}
                      className="flex items-center gap-2 bg-[#06B6D4] hover:bg-cyan-400 disabled:opacity-50 text-slate-950 font-bold px-4 py-2 rounded-lg text-xs transition cursor-pointer shadow-md shadow-cyan-950 font-mono"
                    >
                      {isConnecting ? (
                        <>
                          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                          <span>Validating...</span>
                        </>
                      ) : (
                        <span>
                          {isDemoMode
                            ? 'Run Demo Preview ↗'
                            : 'Validate Pilot Token ↗'}
                        </span>
                      )}
                    </button>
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

export default SamsaraIntegrationModal;