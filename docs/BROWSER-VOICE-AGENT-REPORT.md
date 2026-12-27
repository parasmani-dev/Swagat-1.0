# Swagat 1.0 Browser Voice Agent Report

**Issue:** #5

**Scope:** Local browser voice testing with the synthetic hospital backend

**Latest offline regression:** 98 tests passed

**Review status:** Working-tree changes. No PR submitted.

## 1. Purpose and outcome

The browser agent lets the team speak to Swagat through a microphone and hear the replies through speakers. It provides a way to exercise speech recognition, hospital questions, appointment booking and staff requests without placing a phone call. The local web page displays the recognized speech, current conversation stage and intent, microphone level, and recording status. These diagnostics help distinguish an audio capture problem from a transcription, conversation or backend problem.

The browser runs against a synthetic hospital dataset with 20 doctors across four departments, two triage nurses and ten pre-registered patients. It supports local staff case creation. Physical transfers, transfer answer rates and PSTN audio quality require phone testing. The browser work described here was kept separate from the Exotel integration.

## 2. How a voice turn works

1. The browser requests microphone access. It captures audio through an AudioWorklet when available and uses the browser's older audio processor as a fallback.
2. The browser detects the start and end of a turn. It sends 16 kHz mono PCM to the local WebSocket at `/conversation`.
3. The local service transcribes the audio and supplies hospital vocabulary where supported by the selected provider. It displays a diagnostic transcript with masking rules for identity input.
4. The conversation layer decides whether the caller wants public information, a booking step, a clarification or staff assistance. It calls the appropriate Swagat API when the turn requires live data.
5. For eligible public enquiries, OpenAI can draft a spoken answer from retrieved facts and recent public conversation context. Booking state and write decisions stay in the application.
6. The speech provider synthesizes the reply. The browser plays it and reports playback completion. Speech during playback can interrupt the assistant.

The local service listens on `127.0.0.1:5003` and uses the Swagat API at `http://127.0.0.1:4100/v1` by default. The local interface is intended for synthetic data.

## 3. Work completed

### Microphone capture and turn detection

- Replaced push-to-talk controls with hands-free capture after the caller starts a session.
- Added a live level meter, recording duration and a status indicator so the tester can see whether the microphone is capturing, the turn has been sent, or the agent is replying.
- Added a short calibration period and an adaptive background level. A steady sound can count as a pause even when its level is above zero.
- Kept browser echo cancellation and noise suppression enabled. Disabled automatic gain control to reduce amplification of room noise during pauses.
- Lowered the speech threshold so quieter speech above the room noise can start or continue a turn. Brief spikes need sustained activity before they reset the pause timer.
- Added a pause window of about **2.2 seconds** and retained roughly **0.7 seconds** of audio before the speech trigger to preserve the start of a turn. A recording is capped at about **20 seconds**.
- Verified with simulated input that steady noise stays idle and that quiet speech can resume after a **1.9-second pause** before the full turn is submitted.

### Hospital enquiries and follow-up questions

| Scenario | Current handling |
| --- | --- |
| “How many doctors are in Cardiology?” | Looks up the department and counts doctors from the public directory. |
| “Who are they?” | Uses the prior department context and retrieves the names. |
| “Who is available tomorrow morning?” | Looks up open slots for the requested date and applies the time-of-day filter. |
| “What are their times?” | Can reuse the preceding doctor or department and date, then list matching times from the backend. |
| “Where should I come?” | Uses the configured public address when available. Otherwise it explains that the address cannot be verified and may offer staff assistance. |
| “Who is the most experienced?” | Explains that verified experience data is unavailable when the directory lacks it. |
| “Could you…” | Invites the caller to finish the question. |
| “When is Dr. Test available?” followed by a date | Prompts for the missing date and can apply the next reply to the doctor already identified. |
| “I need help” | Asks what kind of help is needed. An explicit staff request enters the handoff flow. |

The first version relied heavily on fixed replies and sometimes treated an information question as a staff request. The current implementation classifies the request, retrieves the facts, and can generate suitable wording from them. The writer receives the current question, response language, relevant public facts and up to three summaries of recent public topics. Those summaries use topics and departments rather than replaying full transcripts.

The generated draft is checked for required facts and numeric consistency, then reviewed by a second model request. Rejected drafts, provider failures and timeouts fall back to a controlled response. The generation and review budget is six seconds. Model review is fallible and the two requests add latency and cost.

### Appointment booking

- Existing synthetic patients enter the flow using a patient ID. The browser scenario uses `100001`.
- The agent helps select a department or doctor, then a date and slot. It groups a doctor's slots so the doctor and date do not repeat for each time.
- Spoken date handling covers tested ordinal and run-together forms, such as “31stDecember 2026,” plus year rollover for supported date forms without an explicit year.
- The rolling mock API offers **14 calendar days including today** in hospital-local time. The last day is 13 days ahead. The local agent distinguishes tested dates outside that window from dates that have no matching slots.
- For a recognized time with no matching slot, the booking flow can explain that the time is unavailable and read out alternatives. An unavailable specialty should be acknowledged rather than mapped to another department.
- Before writing an appointment, the application reads back the selected slot and requires explicit caller confirmation. An interrupted readback or an informational detour cannot authorize a booking.
- An explicit booking request can resume the local flow after a staff request. Regression coverage includes “I want to book an appointment” and “Can you book an appointment for me?” when the model initially returns a clarification.

### Staff routing, privacy and limits

- The browser creates a local escalation case for an explicit staff request. A generic enquiry or an offer to help is distinct from consent to create that case.
- The answer writer has no booking or handoff tools. Private records and medical advice requests use controlled boundary responses.
- Patient ID entry is handled in the application and hidden in the browser transcript during the identity step. Diagnostic masking is limited, so the tester should use synthetic information only.
- The FAQ configuration should contain approved public facts only. Missing fees, addresses, hours or other details are surfaced as information gaps.

## 4. Configuration and local testing

| Setting | Purpose |
| --- | --- |
| `OPENAI_API_KEY`, `SWAGAT_OPENAI_MODEL` | Conversation classification and grounded answer generation. |
| `SARVAM_API_KEY` | Sarvam speech recognition and speech synthesis. |
| `SWAGAT_STT_PROVIDER`, `SWAGAT_TTS_PROVIDER` | Independent provider choices. Both default to Sarvam. |
| `SWAGAT_SARVAM_STT_MODEL`, `SWAGAT_SARVAM_TTS_MODEL` | Sarvam defaults are `saaras:v4` and `bulbul:v4-flash`. |
| `SWAGAT_API_URL`, `SWAGAT_SERVICE_TOKEN` | Local API address and service access for actions that require it. |
| `SWAGAT_HOSPITAL_*`, `SWAGAT_FAQ_*` | Approved public information such as address, hours, fees and custom FAQs. |

From the repository root, start the synthetic API in PowerShell.

```powershell
npm run dev
```

In a second PowerShell window, start the local browser voice service.

```powershell
python -m uv run --env-file .env --script apps/phone-agent/local_voice.py
```

Open [the voice tester](http://127.0.0.1:5003), allow microphone access and select **Start call**. Try the following in order.

1. Stay quiet with a fan running. The level meter may move while the agent remains idle.
2. In a quiet voice, ask about Cardiology. Pause briefly in the middle and finish the sentence. Compare the displayed transcript with what you said.
3. Ask for the number of doctors, their names and who is available tomorrow morning. Follow up with “What are their times?”
4. Ask for directions with and without an approved address configured. Restart the voice service after changing the environment file.
5. Request a booking, give synthetic patient ID `100001`, select a doctor and slot, and decline the first readback. Select a different slot and confirm after hearing it in full. Verify the booking through the synthetic backend or patient portal.
6. Request staff assistance, then ask to book an appointment again in the same browser session. Verify the original staff case and the new booking flow.

## 5. Regression evidence

| Suite | Passed | Coverage |
| --- | ---: | --- |
| Node | 45 | Backend, disposable PostgreSQL and browser microphone logic |
| Python | 48 | Conversation state, speech adapters and browser WebSocket scenarios |
| Simulated Exotel protocol | 5 | Offline phone protocol and routing compatibility |
| **Total** | **98** | **Latest recorded offline regression completed without failures** |

To reproduce the recorded suite, run the commands below. Set `TEST_DATABASE_URL` to a disposable PostgreSQL instance before running the Node suite so the PostgreSQL cases execute.

```powershell
node --test tests/*.test.mjs
python -m uv run --script tests/local_voice_test.py
python tests/conversation_test.py
python tests/sarvam_voice_test.py
python -m uv run --script tests/exotel_smoke.py
```

## 6. What still needs live verification

- **Microphone behavior.** Synthetic input demonstrates the tested noise and pause thresholds. A real room can contain TV audio, nearby speakers and sudden changes in noise. The detector uses acoustic levels and does not identify a specific speaker.
- **Long pauses.** A pause past the cutoff can submit an unfinished fragment. The conversation layer can ask for the missing detail on the next turn. Longer turns can also hit the recording cap.
- **Speech and response accuracy.** Check English, Hindi and Hinglish with different speakers, doctor names, dates, numeric patient IDs and language switches. Record the recognized text, the expected intent and the actual spoken reply.
- **Latency and cost.** Measure time from the end of speech to the first audible response, interruption latency, booking success and combined provider cost. Offline runs do not establish live performance.
- **Phone behavior.** The Exotel regression used local simulations. Live transfers and provider behavior under phone audio remain separate validation.

## 7. Implementation references

- [Browser interface and audio capture](../apps/phone-agent/local_voice.html)
- [Local WebSocket service](../apps/phone-agent/local_voice.py)
- [Conversation state machine and booking rules](../apps/phone-agent/conversation.py)
- [Public hospital questions and availability retrieval](../apps/phone-agent/hospital_questions.py)
- [Grounded answer generation and validation](../apps/phone-agent/grounded_answers.py)
- [Local browser and conversation tests](../tests/local_voice_test.py)
- [Browser microphone regression](../tests/local-microphone.test.mjs)
- [Environment example](../.env.example)
