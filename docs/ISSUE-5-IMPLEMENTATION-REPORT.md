# Issue #5 implementation report

[Writing an algo for voice orchestrator](https://github.com/parasmani-dev/Swagat-1.0/issues/5)

Branch: `codex/voice-orchestrator`

Status: Implementation and offline regression completed. Live validation and PR submission are pending. This report is based on the current working tree and the latest recorded regression run.

## 1. Scope and decisions

Issue #5 originally requested an English, Hindi and Hinglish conversation layer on the existing Exotel/Pipecat call path. The first booking flow was to verify an existing patient by synthetic OTP, look up a doctor and slot, obtain explicit consent, save the appointment, and hand off to staff when needed.

The implementation subsequently changed at Ayush's direction:

- Sarvam became the default for both speech stages. OpenAI remains the text conversation model. STT and TTS can be switched independently for comparison.
- A hands-free browser tester was added so the conversation could be tested locally through a microphone and speakers.
- The synthetic OTP flow was implemented and tested initially, then removed from the backend, portal and both voice entry points. The current demo uses patient-ID sign-in. This supersedes the original issue's OTP requirement and should be called out in any eventual PR.
- Later browser fixes were kept local after the request to freeze Exotel changes. The branch still contains the earlier Exotel integration and test changes from the original implementation.
- The work remains in the working tree. PR submission is awaiting explicit authorization.

## 2. Architecture and provider configuration

```
Browser microphone or Exotel/Pipecat
    → configured STT
    → Swagat per-call state and OpenAI tool selection
    → existing Swagat API and synthetic hospital availability
    → configured TTS
    → browser speakers or Exotel call audio
```

| Component | Implementation |
|---|---|
| Speech recognition | Sarvam Saaras v4 with automatic language detection and code-mixed transcription for ordinary conversation. |
| Speech synthesis | Sarvam Bulbul v4 Flash, with configurable speaker. Default speaker is `shubh_enhi_ads`. Hindi and Hinglish use `hi-IN`; English uses `en-IN`. Sarvam WAV output is validated and decoded to telephony PCM. |
| Text conversation | OpenAI Chat Completions with structured tool calls constrained by the current state. The repository default remains `gpt-4o-mini`. The local demo setting was switched to `gpt-4.1-mini` because that model was allowed in the user's OpenAI project. |
| Provider selection | `SWAGAT_STT_PROVIDER` and `SWAGAT_TTS_PROVIDER` each accept `sarvam` or `openai`. The older shared setting remains a configuration default. OpenAI speech is selectable for benchmarking. Automatic fallback is disabled pending evidence from live comparisons. |
| Credentials | `SARVAM_API_KEY` is used for Sarvam speech and `OPENAI_API_KEY` for OpenAI. Values stay server-side in the gitignored local environment. `.env.example` documents configuration names and defaults. |

## 3. Patient identification and booking

1. A caller requests an appointment and supplies an existing synthetic patient ID. The voice agent parses the ID locally and calls `POST /v1/patient-sessions`. A known ID creates a bearer session with a one-hour lifetime. Invalid input and unknown IDs are handled separately.
2. The assistant loads the department and doctor directories. A specialty request such as “Cardiology,” “Cardiologist,” “heart specialist,” or “दिल के डॉक्टर” identifies the department and prompts the caller to choose a doctor.
3. After doctor selection, the assistant asks for a date or an explicit request for the earliest available day. It groups the offered times under the doctor and date to avoid repeating the name.
4. The assistant checks requested times against the selected doctor's slots on that date. A clearly requested unavailable time is reported as unavailable, with alternatives when present. A bare hour such as “11” can resolve when it matches a single available time. Hindi and Hinglish forms such as “सुबह ग्यारह बजे” and “subah gyarah baje” are supported.
5. The assistant reads back the doctor, date and time. Application code requires explicit affirmation after the current readback. A refusal such as “नहीं” clears the selection. Interruptions invalidate the pending confirmation, and a changed selection requires a fresh readback.
6. The backend receives the exact confirmed slot and an idempotency key. A timeout retry uses the same key. If a slot is taken, the assistant refreshes availability. The assistant announces success after a confirmed backend response.
7. Confirmed bookings use the existing appointment event flow. WhatsApp delivery continues to use the existing consent and deduplication controls.

The numeric parser supports English, Hindi and Hinglish patient IDs, including native numerals, digit-by-digit speech, mixed scripts, grouped numbers, leading zeros, repeated digits and whole-number expressions such as “एक लाख एक.” The ID-entry turn is handled outside the conversation model and is redacted in local diagnostics.

## 4. Backend, portal and demo availability

- Replaced the two challenge and confirmation routes with `POST /v1/patient-sessions` in the mock API and PostgreSQL access layer. Updated the shared contract, generated OpenAPI specification and web client.
- Removed challenge storage for fresh databases and added migration `008-remove-challenges.sql` for upgraded databases. PostgreSQL retains hashed session tokens. Appointment ownership checks and service/staff authorization continue to apply.
- Replaced the portal's two-step form with a single patient-ID form and adjusted local CORS handling so the loopback portal can call the API.
- Changed the normal mock server entry point to generate consultation slots within **14 calendar days including the startup day in India time**, meaning **up to 13 days in advance**. Same-day slots must still be in the future. Weekday alignment, working hours, blocked slots, leave and booking exclusivity still constrain availability. Restarting the in-memory API refreshes the window and resets its demo bookings.
- Preserved the fixed-date fixture for deterministic PostgreSQL and regression workflows. The mock server can also use fixed dates with `SWAGAT_DEMO_ROLLING_DATES=0`.
- Patient ID alone is appropriate only for this synthetic demo. Production patient access requires an independently verified identity method.

## 5. Local browser voice tester

- Added a loopback browser and WebSocket harness on port 5003. It uses the real speech/model adapters and the same booking state machine. Staff requests create demo cases in the backend.
- Added hands-free utterance detection with start/end call controls, a live microphone meter, a sent-audio indicator, automatic submission after a pause, and interruption of playback when a caller speaks. The browser requests echo cancellation, noise suppression and gain control.
- Improved quiet speech capture with a bounded gain adjustment, adaptive microphone sensitivity and buffering before detected speech. The earlier Exotel conversation processor also gained pre-roll buffering. Verification of the magnitude of recognition improvements requires live audio from multiple speakers.
- Added hospital vocabulary hints for Sarvam, including departments and doctor names. Kept language autodetection enabled. Added everyday paraphrases, specialty aliases, limited spelling tolerance and context-specific clarifications. Name and slot selection remain grounded in backend records.
- Added visible recognized speech, intent and conversation stage. ID-entry turns are hidden and long numeric values are redacted in scheduling diagnostics. Added stage-specific errors and safe status reporting without printing provider response bodies or credentials.
- Fixed the browser WebSocket startup dependency by using `uvicorn[standard]`. The browser page distinguishes capture, processing, recognition failure and playback stages.
- General help requests such as “मुझे मदद चाहिए” ask what help is needed. Explicit requests for staff escalate. The assistant can repeat available times in response to “Doctor के slots क्या हैं?”
- The local tester now acknowledges that the demo directory has no Orthopedics when someone requests “हड्डी के doctor.” It offers another department or staff assistance instead of substituting General Medicine.
- Local date handling accepts explicit dates, ordinal forms such as `31stDecember 2026`, dates spoken in words, and dates without a year. A missing year resolves to the next calendar occurrence. Out-of-window requests explain the date range when the tester detects rolling demo slots. An out-of-window request during confirmation clears the previous selection.
- A question asking which doctors are available on a date checks across the selected department, or across the directory if no department was chosen. This is distinct from checking one doctor's times.

## 6. Original Exotel integration and handoff

The earlier work integrated the shared state machine and speech adapters into the existing Exotel/Pipecat phone path. It retained the greeting demo, VAD/barge-in behavior and call rate limit. Conversation mode creates a case through the service API, waits for the staffed nurse handoff, and tracks transfer results separately from staff acceptance.

The callback implementation distinguishes nurse connection, fallback routing and fallback results. Routine requests use reception when the nurse is unavailable or does not answer; urgent requests use the supervisor fallback. Callback simulations cover permitted routes, unrelated call IDs and repeated results. The browser tester creates staff cases without making phone transfers. Later local specialty and date work was tested without modifying Exotel code or dashboard settings.

Real Exotel call-flow routing and handset behavior still need live confirmation. The report does not claim that the carrier routes were deployed or tested on a real handset.

## 7. Test evidence

Latest full offline regression after the date fixes: **82 passed, zero failed, zero skipped**.

| Suite | Passed | Evidence |
|---|---:|---|
| Node backend and PostgreSQL | 44 | Mock and persistent sign-in, protected routes and ownership, rolling slots, exclusive booking, idempotency, scheduling, migrations, notification routing and OpenAPI conformance. All 34 versioned operations exercised in PostgreSQL. |
| Conversation | 17 | English, Hindi and Hinglish turns; patient ID formats and privacy; department and date selection; unavailable times; refusal, interruption, retries and escalation. |
| Sarvam and audio processing | 7 | Provider selection, STT request fields and vocabulary, multilingual TTS requests, PCM decoding, gain bounds and invalid responses. |
| Local browser harness | 9 | WebSocket turn flow with simulated speech, credential-safe diagnostics, ID redaction, interrupted confirmation, orthopedics and four date scenarios. |
| Exotel simulation | 5 | Greeting, route behavior, simulated callbacks, and scripted voice booking. No carrier credentials were used for the regression. |

The four date cases were checked with a fixed India-local date of 22 December 2026. The window ran from 22 December through 4 January inclusive. The tests accepted both endpoints when a slot existed and rejected 21 December and 5 January. They also covered 25 January outside the range, the available time on 31 December, the year rollover for “15 January,” and the separate intent for asking which doctors are available. Additional local checks verified an in-range multi-doctor lookup and invalid calendar dates.

## 8. Local reproduction

Run each command from the project root in a separate PowerShell terminal.

```powershell
node --env-file=.env apps/api/server.mjs
```

```powershell
python -m uv run --env-file .env --script apps/phone-agent/local_voice.py
```

Open [the local voice tester](http://127.0.0.1:5003). Start a call, ask to book an appointment, give synthetic ID `100001`, choose a department, doctor, date and time, and confirm after hearing the readback. Check `GET /v1/appointments` with a bearer token issued for that ID. Verify the selected appointment appears once with status `CONFIRMED`. A refusal or an interrupted readback should leave the appointment count unchanged.

Run `npm test` with a disposable PostgreSQL database configured through `TEST_DATABASE_URL` for the full backend suite. The Python suites are `tests/conversation_test.py`, `tests/sarvam_voice_test.py`, `tests/local_voice_test.py` and `tests/exotel_smoke.py`. The latter two declare their dependencies for `python -m uv run --script`. CI includes the Python voice and provider regression tests.

## 9. Remaining validation and review status

- Record live recognition and booking results for English, Hindi and Hinglish with several speakers, including spoken IDs, doctor names, time expressions, language switches and interruptions.
- Use identical synthetic call scripts to compare Sarvam and OpenAI speech. Report correctly confirmed bookings over attempted bookings, turn response latency and combined provider cost. Current evidence is insufficient to report measured live accuracy, latency, or cost.
- With the existing Exotel setup, validate a complete handset booking and both fallback destinations. This can be performed during live acceptance without altering the frozen integration code.
- Document the user-approved change from synthetic OTP to patient-ID-only demo sign-in when preparing the eventual PR. No PR has been submitted.

## 10. Files by area

| Area | Files |
|---|---|
| Conversation and vocabulary | [conversation.py](../apps/phone-agent/conversation.py), [hospital_vocabulary.py](../apps/phone-agent/hospital_vocabulary.py) |
| Speech and model adapters | [openai_voice.py](../apps/phone-agent/openai_voice.py), [sarvam_voice.py](../apps/phone-agent/sarvam_voice.py), [speech_audio.py](../apps/phone-agent/speech_audio.py) |
| Voice entry points | [local_voice.py](../apps/phone-agent/local_voice.py), [local_voice.html](../apps/phone-agent/local_voice.html), [exotel_greeting.py](../apps/phone-agent/exotel_greeting.py) |
| API and persistence | [server.mjs](../apps/api/server.mjs), [rolling-slots.mjs](../apps/api/hospital/rolling-slots.mjs), [postgres-access.mjs](../apps/api/persistence/postgres-access.mjs), [postgres-scheduling.mjs](../apps/api/persistence/postgres-scheduling.mjs), [002-access.sql](../apps/api/persistence/002-access.sql), [008-remove-challenges.sql](../apps/api/persistence/008-remove-challenges.sql) |
| Portal and contracts | [client.mjs](../apps/web/client.mjs), [app.js](../apps/web/public/app.js), [index.html](../apps/web/public/index.html), [shared contracts](../packages/contracts/index.mjs), [OpenAPI](openapi.json) |
| Validation | [conversation tests](../tests/conversation_test.py), [Sarvam tests](../tests/sarvam_voice_test.py), [local voice tests](../tests/local_voice_test.py), [Exotel smoke tests](../tests/exotel_smoke.py), [starter tests](../tests/starter.test.mjs), PostgreSQL integration suites |
| Setup and documentation | [README](../README.md), [.env.example](../.env.example), [.gitignore](../.gitignore), [CI workflow](../.github/workflows/verify.yml), [PRD](PRD.md), [project status](PROJECT-STATUS.md), [hospital adapter boundary](hospital-adapter-boundary.md) |
