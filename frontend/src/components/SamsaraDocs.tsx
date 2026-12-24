import React from 'react';

export const SamsaraDocs: React.FC = () => {
  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 px-6 py-16">
      <div className="max-w-3xl mx-auto">
        <a
          href="/"
          className="inline-block text-sm text-sky-400 hover:text-sky-300 mb-8"
        >
          ← Back to RecallLogic
        </a>

        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-amber-950/80 border border-amber-700/60 text-amber-300 text-xs font-mono mb-4">
          UPCOMING · MARKETPLACE CERTIFICATION
        </div>

        <h1 className="text-3xl font-bold tracking-tight mb-4">
          Samsara &amp; Geotab Telematics Integration Guide
        </h1>
        <p className="text-slate-300 text-lg mb-6 leading-relaxed">
          Automated telematics sync for <strong>Samsara &amp; Geotab</strong> is{' '}
          <strong>upcoming</strong> while Marketplace certification and pilot validation are in
          progress. Active NHTSA recall checks, CSV/VIN roster imports, and Fleetio 2-way
          work-order workflows are available today.
        </p>

        <div className="bg-slate-900/90 border border-amber-700/50 rounded-xl p-4 mb-10 text-sm text-slate-200 leading-relaxed">
          <strong className="text-amber-300">Pilot &amp; Readiness Note:</strong> The steps
          below document the planned read-only API token scopes and webhook architecture for
          approved pilot accounts. Do not treat this page as a guarantee of live self-serve
          telematics ingestion or carrier underwriting credit.
        </div>

        <section className="mb-10">
          <h2 className="text-xl font-semibold text-white mb-3">
            1. Planned Read-Only Samsara API Token Setup (Pilot)
          </h2>
          <ol className="list-decimal list-inside space-y-2.5 text-slate-300">
            <li>
              Log in to your <strong>Samsara Cloud</strong> dashboard as an Organization
              Administrator.
            </li>
            <li>
              Navigate to <strong>Settings → API Tokens</strong> in the left sidebar.
            </li>
            <li>
              Click <strong>+ Add an API Token</strong>, label it{' '}
              <code className="text-sky-400">RecallLogic</code>, select{' '}
              <strong>Granular Scopes (Read-Only)</strong>, and copy your token for pilot
              coordination.
            </li>
          </ol>
          <p className="text-sm text-slate-400 mt-3">
            Planned Read Scopes: <strong>Read Vehicles</strong>,{' '}
            <strong>Read Vehicle Statistics</strong> (for OBD odometer mileage), and{' '}
            <strong>Read DVIRs</strong> (for pre/post-trip defect correlation).
          </p>
        </section>

        <section className="mb-10">
          <h2 className="text-xl font-semibold text-white mb-3">
            2. Staging &amp; Pilot Onboarding in RecallLogic
          </h2>
          <ul className="list-disc list-inside space-y-2.5 text-slate-300">
            <li>
              <strong>Fleet Admins:</strong> Open{' '}
              <strong>Fleet Portal → Telematics (Upcoming)</strong>, select{' '}
              <strong>Path 2: Token Preview</strong> to stage pilot credentials, or manage
              active closeouts via CSV rosters and Fleetio work orders.
            </li>
            <li>
              <strong>Commercial Insurance Brokers:</strong> Select{' '}
              <strong>Path 1: Pilot Invite</strong> to coordinate upcoming telematics
              testing with your client&apos;s Fleet Safety or IT Director.
            </li>
            <li>
              <strong>Webhook Callback Endpoint (Pilot / Sandbox):</strong> For approved
              pilot testing, reference{' '}
              <code className="text-sky-400">
                https://ai-safety-recall-system.onrender.com/api/v1/integrations/samsara/webhook
              </code>{' '}
              with planned subscriptions for <code className="text-sky-400">DvirSubmitted</code>,{' '}
              <code className="text-sky-400">VehicleCreated</code>, and{' '}
              <code className="text-sky-400">VehicleUpdated</code>.
            </li>
          </ul>
        </section>

        <section className="mb-10">
          <h2 className="text-xl font-semibold text-white mb-3">
            3. Planned Telematics &amp; DVIR Correlation Architecture
          </h2>
          <ul className="list-disc list-inside space-y-2.5 text-slate-300">
            <li>
              <strong>NHTSA VIN Anchoring:</strong> Designed to pair active power unit VINs
              with federal NHTSA recall campaigns and shop closeout records.
            </li>
            <li>
              <strong>DVIR &amp; Odometer Context:</strong> Planned to cross-reference
              read-only DVIR defect reports and odometer readings alongside manual or
              Fleetio work-order verification once enabled.
            </li>
            <li>
              <strong>Support &amp; Certification Status:</strong> Questions about pilot
              eligibility or rollout timing? Contact{' '}
              <a href="mailto:support@recalllogic.ai" className="text-sky-400 underline">
                support@recalllogic.ai
              </a>
              .
            </li>
          </ul>
        </section>
      </div>
    </div>
  );
};