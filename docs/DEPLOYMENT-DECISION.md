# Swagat 1.0 deployment decision

## Recommendation by stage

| Stage | Decision | Conditions |
|---|---|---|
| Synthetic demo and first release rehearsal | **Option A — full cloud staging.** Use a small private application stack with managed PostgreSQL and a narrow public edge. | Restrict access to invited testers. Use the synthetic HIS dataset and approved test recipients. Rehearse real Exotel calls, staff transfers and failure modes before broadening access. |
| First real hospital pilot | **Option B — hybrid as the planning baseline.** Keep patient identity, appointments and the HIS connection in the hospital's approved environment. Keep latency-sensitive voice processing in cloud only with explicit approval for the provider data flows. | A hospital-approved full-cloud pilot is reasonable if the hospital permits processing and storage there and provides an authorized, reliable HIS integration. Launch requires an approved patient identity mechanism, a verified write contract, trained staff, and a tested manual fallback. |
| Multiple hospitals | **Shared cloud edge with isolated hospital deployments behind it.** Route each call or browser session to the correct hospital. Support either an approved cloud data deployment or a hospital-hosted data deployment per tenant. | Assign the tenant from a trusted inbound number or authenticated portal session. Isolate data, keys, provider routing, rate limits and monitoring. A hospital link outage should affect only that hospital. |

The requested release baseline includes synthetic OTP. The latest Issue #5 working tree uses patient-ID-only demo sign-in following an earlier scope change. If synthetic OTP is required for acceptance, restore it explicitly in the synthetic environment and test it before release. Real patient access needs hospital-approved identity verification and must never accept the demo credential or a patient ID alone. Real OTP delivery and verification are separate integration work. The four approved Utility templates and Meta test setup are taken as given. Production sender, template, consent and recipient readiness require separate validation.

## 1. Placement and connectivity

| Component | A — full cloud | B — hybrid |
|---|---|---|
| Patient PWA | Public CDN and HTTPS frontend, with a patient-facing gateway forwarding requests to the private scheduling API. | Same cloud frontend and gateway. Authorized patient operations travel to a hospital-side gateway over a private link. Patient-specific results bypass shared CDN caches. |
| Exotel audio and callbacks | Public WSS ingress to the private Pipecat/orchestrator service. Public HTTPS ingress for the required handoff and outcome callbacks. | Same edge. Prefer cloud Pipecat and orchestration if approved. Send only scoped business operations over the hospital link. |
| Scheduling and HIS | Private cloud scheduling API and synthetic HIS adapter. A real HIS needs an authorized connector or vendor API wherever the HIS runs. | Hospital-side scheduling service, HIS adapter and approved interface to the real HIS. |
| PostgreSQL | Private managed database, reachable by approved service identities on the private network. | Hospital network or hospital-approved private hosting, including backup and restore infrastructure. No SQL connection from cloud services. |
| Staff dashboard | Private service behind workforce identity and a private-access gateway, with hospital staff roles. | Hospital intranet or hospital-approved remote workforce access with the same role checks. |
| Meta callbacks | Public HTTPS receiver for challenge and signed callbacks. | Public cloud receiver. Relay verified minimal status events to the hospital worker if it runs onsite. |
| Notification worker | Private worker with restricted outbound Graph API access. | Prefer onsite if resolving consent or recipients requires patient records. If approved, a cloud worker can consume minimal events and resolve consent and recipient just in time via a scoped hospital API. |

Connection paths are **browser → HTTPS PWA/gateway → scheduling**, **Exotel → WSS edge → Pipecat and orchestrator → scheduling**, **Meta → HTTPS receiver → durable callback inbox → worker**, and **staff browser → workforce access gateway or intranet → staff API**. Under B, scheduling calls cross a site-to-site VPN, private interconnect, or hospital-controlled outbound connector. Use mutually authenticated service connections and scoped credentials even on the private link. The hospital firewall exposes the gateway only to approved peers.

### Minimum public surface

| Public surface | Access control |
|---|---|
| PWA static assets and selected patient API routes | HTTPS. Rate-limit sign-in. Protected operations require short-lived authenticated patient sessions and ownership checks. Use same-origin routing and CSRF protection if cookie-based. Avoid exposing staff, internal, and database APIs through the gateway. |
| Exotel audio WebSocket | WSS with provider-supported handshake authentication for the configured flow. Exotel documents Basic authentication for a configured AgentStream URL. Verify support on the actual account and flow and validate the call/stream binding. Treat the existing secret route as demo behavior and exclude credentials from access logs. [Exotel WebSocket protocol](https://developer.exotel.com/docs/agentstream/websocket-protocol) |
| Exotel handoff routing and status callbacks | HTTPS with provider-supported authentication where available. Bind to known call and leg identifiers and validate allowed state transitions. If signatures are unavailable for a configured callback, require a separate scoped endpoint credential and use verified network restrictions where supported. Confirm the exact callback methods and failover branches on the actual flow before go-live. [Exotel Passthru docs](https://developer.exotel.com/docs/agentstream/passthru-applet) |
| Meta webhook | HTTPS. For setup GET, match the verification token before returning the challenge. For POST, verify the signature over the raw body before parsing and durably deduplicate the event. [Meta Webhooks documentation](https://developers.facebook.com/docs/graph-api/webhooks/getting-started) |

The hospital gateway should expose only patient verification start/confirm or the approved equivalent, directory and date-bounded slot lookup, booking submit/status, and case creation/status. Add a distinct notification route for claim, consent/recipient resolution and receipt only if the worker needs it. Use opaque patient or session references after verification, explicit request schemas, hospital-scoped authorization, stable request IDs, deadlines and rate limits. Reject arbitrary searches, bulk exports and access to clinical history. Keep staff actions on the staff-authorized channel.

## 2. Data boundaries

| Data | Processing and storage policy |
|---|---|
| Call audio and metadata | Exotel handles the caller number, call/leg metadata and audio. Pipecat buffers the call audio and sends utterance audio to Sarvam STT. Keep buffers ephemeral. Disable intentional call recording and application audio capture for the pilot unless the hospital has approved a separate workflow. Confirm carrier metadata and provider retention through the contract. |
| Transcripts and tool context | Sarvam returns text to the orchestrator. OpenAI receives the permitted text, relevant directory and offered-slot context, and structured tool schema. Minimize or redact identity, clinical details and other unnecessary text before model submission. Prefer opaque option IDs over patient references. Store no routine raw transcript or model prompt in app logs. The local transcript UI is a synthetic test feature. Current conversation code needs an explicit allowlist and redaction review before real patient traffic. |
| Patient ID, OTP and session | Process the patient ID and OTP in a dedicated verification path. An approved verifier receives only required challenge data, such as the registered destination for SMS delivery and the submitted code for validation. Keep transient challenges and server-side session state in the scheduling trust boundary. Never log codes, IDs, secrets or bearer tokens. Do not send verification turns to the text LLM. Voice-collected credentials can still be heard by Exotel and sent to STT in raw audio. If the hospital forbids this, use a provider-approved secure input or separate verification channel whose credentials never enter the audio stream. Verify that separation on the actual carrier flow. |
| Appointments and handoff | Keep patient identity, confirmed appointments, availability, consent and staff case records in the authoritative database/HIS boundary. Give voice and PWA scoped responses. Sarvam TTS receives the text spoken to the caller, including doctor names and appointment dates or times in readback. Exotel plays that audio back. Avoid sensitive notes in TTS or in case summaries. |
| WhatsApp notification | Worker resolves the approved template and the consented recipient. Meta receives the destination phone number, template/language and permitted parameters, plus delivery metadata. Use generic follow-up wording and authenticated links for sensitive details. Persist the event ID, provider message ID and delivery status under restricted access. Use approved Utility templates, the test number and verified test recipients in staging. |

Set OpenAI Chat Completions storage explicitly to false where applicable and review project settings. That setting governs saved completion retrieval. OpenAI documents separate abuse-monitoring retention and approval requirements for reduced-retention controls. Confirm Exotel, Sarvam, OpenAI and Meta processing locations, retention, deletion terms, subprocessors and account controls before pilot sign-off. [OpenAI API data controls](https://developers.openai.com/api/docs/guides/your-data) · [Sarvam STT REST](https://docs.sarvam.ai/api/api-guides-tutorials/speech-to-text/rest-api) · [Sarvam TTS API](https://docs.sarvam.ai/api/api-guides-tutorials/text-to-speech/which-api-to-use)

**If the database must stay onsite**, keep primary data, backups and operational exports onsite or within the approved boundary. Option B can still use cloud voice and notification services if each outbound field and provider is approved. Control cloud caches, queues and telemetry as separate copies of data.

**If audio or transcripts cannot be processed externally**, the proposed cloud chain needs to change. An external-audio restriction requires an approved telephony boundary and speech stack, including Exotel's participation. An external-transcript restriction requires onsite or hospital-approved orchestration and inference, or an explicit exception permitting minimized data. Moving PostgreSQL onsite alone leaves the carrier, STT, LLM and TTS processing paths in place. If the hospital cannot approve a voice architecture, pilot the approved human or PWA path while resolving that requirement.

For an India pilot, have hospital privacy and security owners review applicable law, sector requirements, notices, provider terms and applicable commencement dates. A hospital contract can impose tighter restrictions than general law. [DPDP Act](https://www.meity.gov.in/static/uploads/2024/02/Digital-Personal-Data-Protection-Act-2023.pdf) · [Commencement notification](https://www.meity.gov.in/static/uploads/2025/11/c56ceae6c383460ca69577428d36828b.pdf)

## 3. Latency and capacity

The critical path is end-of-speech detection → STT → model/tool selection → optional hospital RPCs → TTS → audio playback. The current adapters use completed utterances and REST speech calls. Tune end-of-turn detection first. Benchmark streaming STT/TTS separately if these stages dominate. Keep audio transport near Exotel and the approved provider services, and avoid sending audio through the hospital link merely to fetch availability. Batch directory/slot requests where appropriate and use keep-alive, deadlines and bounded concurrency. [Sarvam STT API choices](https://docs.sarvam.ai/api/api-guides-tutorials/speech-to-text/which-api-to-use) · [Sarvam TTS API choices](https://docs.sarvam.ai/api/api-guides-tutorials/text-to-speech/which-api-to-use)

Measure simultaneous WSS sessions, CPU/memory per call, audio queue depth, dropped frames, provider request concurrency and 429s. Measure link RTT, loss and reconnect time, API and HIS p95/p99 latency, DB pool wait, active connections, lock contention and error counts. Cap connection pools across replicas and validate scheduling bursts across phone and PWA. Dimension staff capacity separately using queue length, assignment delay, nurse availability, ring time and reception/supervisor coverage by shift.

Record these on real phones across English, Hindi and Hinglish, at idle and peak load, with varied accents and background audio.

| Metric | Measurement |
|---|---|
| Time to first spoken response | Call answer or stream start to first audible greeting. Record handshake and greeting separately. |
| Turn response | End of patient utterance to first audible reply, with time split across VAD, STT, model, tools, TTS and playback. |
| Interruption response | Talk-over onset to audible assistant cutoff. Record false cutoffs and whether an interrupted readback could still authorize booking. |
| Booking and identity | Correct committed bookings divided by eligible booking attempts, with abandonment, rejection, unknown outcomes and any wrong or duplicate booking reported separately. Record failures by language and stage. |
| Transfer answer | Confirmed answered bridges divided by attempted transfers, split by nurse, reception and supervisor, plus fallback rate, ring time and caller disconnects. Staff case acceptance is a separate metric. |
| Capacity and cost | p50/p95/p99 as appropriate, simultaneous calls, provider minutes/characters/tokens, provider errors and total cost per successful booking. |

Use a measured baseline and agree acceptance thresholds with the hospital. Simulated tests provide correctness evidence. They do not establish handset timing, answer rates or language accuracy.

## 4. Booking correctness and reconciliation

**Authority.** In the demo, Swagat PostgreSQL owns reservations and appointments. Both voice and PWA call the same write API. For a real pilot, the hospital must designate one authoritative writer. Prefer the HIS where it owns existing schedules. If the hospital delegates scheduling to Swagat, every channel must honor Swagat's authoritative reservation state. The model proposes a slot and the application enforces explicit confirmation. A slot listing is provisional until committed.

| Scenario | Required behavior |
|---|---|
| Phone and web compete for one slot | Both may see the slot. The authoritative write atomically reserves it and permits one winner. Swagat PostgreSQL already uses transaction-based writes and active-slot uniqueness for the demo. If the HIS owns the record, require equivalent atomic reservation across all writers there. The losing channel refreshes and obtains fresh confirmation. |
| Write commits, response times out | Generate an operation key at confirmation and bind it to hospital, patient and exact request. Retry the same payload with the same key. Persist the outcome and return the original result if available. A changed payload with that key is rejected. For a remote HIS, durably record pending operations, reconcile by provider request/reference, and report “unable to confirm” while ambiguous. A dedicated booking-status lookup is a pilot requirement where existing replay/status APIs are insufficient. |
| Caller hangs up before hearing confirmation | If submission never happened, release any ephemeral selection and do not create an appointment. If it did happen, keep the committed record and reconcile pending status independently of the call. On reconnect, use authenticated appointment status before any new attempt. A consented follow-up can be sent from the committed event. |

Write one durable appointment outbox event alongside the authoritative state change or from a reconciled HIS commit. The worker claims and retries by event ID, checks current consent and relevance before sending, and stores the provider message ID and callback receipts. A provider timeout after sending can leave the outcome unknown. Reconcile with provider status where supported and route unresolved deliveries for review under a bounded retry policy. Booking success and notification delivery have separate statuses.

## 5. Outages and staff fallback

| Failure | Patient experience and handling |
|---|---|
| Hospital link/HIS unavailable | Voice says scheduling is temporarily unavailable and offers staff. PWA shows a retryable outage. Do not use cached availability to take bookings. Resolve uncertain prior writes before encouraging a new attempt. |
| STT, model or TTS unavailable | Use a prerecorded or carrier-hosted fallback and the preconfigured human routing branch. Repeated recognition failure should offer staff. For confirmed urgent requests, use approved handoff wording and routing. |
| Exotel audio connection fails | Configure and test a carrier-side error branch that routes to the approved human destination even when the cloud app or hospital link is down. During a wider carrier outage, use hospital-approved alternate phone or portal instructions. |
| PostgreSQL unavailable | Stop booking and status claims. Keep any viable carrier-side staff transfer independent of the database. If case creation fails, use the approved manual intake workflow and mark any later reconciliation. |
| Notification service unavailable | Keep confirmed bookings available via authenticated status. Queue consented notifications for bounded retry and review aged events. Never conflate notification failure with booking failure. |
| Nurse unavailable or no answer | Route routine calls to reception and urgent calls to the supervisor. Record staff acceptance, dial attempt and confirmed bridge separately. Stop further dialing on a verified caller disconnect. If the fallback leg also fails, say the transfer did not connect and retain the case for follow-up when the case service is available. |

Use circuit breakers and bounded deadlines and keep a manual routing path operational during app deployments. Before launch, demonstrate all branches on the actual number and agree an after-hours workflow and responsibility for unresolved cases with the hospital.

## 6. Scaling and operations

- **Before replicas**, share or persist rate-limit counters with TTLs, handoff case correlation and transfer lifecycle, webhook deduplication and provider receipts, and durable booking operation and outbox state. The current voice rate limiter and transfer maps are process-local, as is the Meta webhook seen set. Use PostgreSQL for durable records and an appropriately scoped shared store for short-lived counters. The mock in-memory API is for local use. Scale the PostgreSQL path.
- **Live sockets** stay attached to one worker for a call. Drain on rollout and cap active connections. Keep only resumable business references outside the worker. On socket loss, reconcile the booking and transfer separately, and rely on the carrier/human route for continuity. Do not persist audio buffers to resume a socket.
- **Ownership** goes to Swagat for cloud edge, application images, pipelines and provider adapters. Hospital IT owns hospital network, onsite data/HIS, maintenance windows and identity. Hospital operations owns roster, urgent wording, transfer destinations and manual intake. Assign named incident owners and a joint escalation process before the pilot.
- **Config and secrets** live in managed stores with environment- and tenant-specific credentials, rotation, restricted deploy identities and audited access. Separate staging numbers, projects, API keys and databases from pilot resources. Retain the demo provider identifiers as configuration, with staged changes and documented rollback.
- **Monitoring and diagnosis** use correlation IDs for call, stream, case, booking operation, event and provider requests. Keep status, timestamps, language mode, retry counts, sanitized error codes and stage durations. Redact provider bodies, query secrets, caller numbers and ID/OTP turns. Keep audit events access-controlled and time-limited. Provide a lookup runbook that correlates a failed call from carrier accept through voice processing, authoritative write and notification status without exposing transcripts.
- **Backup and rollback** require encrypted backups, point-in-time restore where supported, a rehearsed restore into isolation and agreed RPO/RTO. Version application/schema changes compatibly, drain old sockets, and keep a carrier-route rollback or direct-staff path. Preserve committed bookings and idempotency records across rollback or failover. Reconcile pending operations before replaying events from a restored database.

## 7. Cost, migration and decision gates

| Cost dimension | Full cloud | Hybrid |
|---|---|---|
| Infrastructure | Small staging deployment is comparatively simple. Budget for compute, edge/WSS ingress, managed PostgreSQL, storage, telemetry, backups and egress. | Cloud edge and voice costs remain if those services remain cloud-hosted. Add private link, onsite compute, backups, security tooling and redundant connectivity where needed. Savings on managed DB may be offset by site support. |
| Variable provider spend | Exotel call/leg minutes and numbers, Sarvam billable audio and generated text, OpenAI input/output tokens, and Meta delivery charges. | Similar by default. An onsite speech/model path changes provider spend into hardware, inference capacity, model maintenance and staff time. |
| Support effort | One runtime and fewer network owners. | More commissioning and testing per site, joint incident response, change coordination and edge upgrades. Size support effort separately from cloud bills. |

Compute **provider cost per completed booking** as total billable Exotel, Sarvam, OpenAI and Meta usage attributable to the booking cohort, divided by correctly committed bookings. Include retries, abandoned calls, transfers and failed attempts in that cohort. Track routine handoff-only costs separately. Reconcile meters against invoices and use contracted rates, quotas, taxes and currency conversion. Report an all-in figure separately by adding infrastructure and allocated support. Actual costs depend on measured usage and current provider pricing. [Sarvam pricing](https://docs.sarvam.ai/api/getting-started/pricing)

Carry forward the cloud ingress, PWA, container images, Pipecat pipeline, language prompts, booking contract tests, load test, telemetry and callback handling. Replace the synthetic adapter and identity logic, map hospital IDs and service rules, agree slot-hold/write/reconciliation semantics, establish private connectivity and change ownership, and revalidate staff destinations, consent, data retention, backup and failover. Keep changes in APIs and configuration so voice and PWA stay on the same workflow.

Choose hybrid when the hospital requires onsite data or backups, the HIS is accessible only from its network, hospital-managed connectivity and identity are mandatory, or local staff operations must continue through cloud-link outages. A restriction on external audio or transcripts is a separate provider and media-path decision. Use full cloud for a real hospital only with written approval of storage and each data transfer, a reliable authorized HIS connection, and accepted operational controls. Expand after the first pilot demonstrates authoritative booking under failures, identity verification, staffed fallback and recoverability, and the rollout can provision an isolated hospital reliably.
