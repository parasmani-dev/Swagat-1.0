# Browser voice deployment

The account-backed Swagat web service owns authentication and call authorization. The FastAPI browser voice service owns microphone audio processing and conversation. It uses the existing configured speech adapters (Sarvam or OpenAI) and the OpenAI conversation adapter. Provider credentials belong in the voice service environment. The browser call is independent of Exotel and ngrok.

1. An eligible signed-in patient clicks **Start call**. The browser requests microphone permission and then sends a same-origin, CSRF-protected start request. The web service derives ownership from the account session.
2. The web service issues a one-use, short-lived ticket for a dedicated WSS endpoint. The browser sends the ticket as a WebSocket subprotocol. The voice service validates the configured browser origin and claims the ticket through an authenticated HTTPS callback to the web service.
3. The socket uses the existing Swagat PCM conversation protocol. Private API calls from the voice service go through a scoped callback. The web service checks the call lease and account session, then applies the original patient session to the internal API. The browser never supplies a patient ID or provider credential for authorization.
4. End, disconnect, login expiry, or a lease timeout closes the call. The voice service releases its audio and conversation resources. Start requests and socket claims are bounded and rate-limited.

The browser uses `POST /browser-voice/start` and `POST /browser-voice/end`. A client-generated request ID makes retries safe. The gateway gives the voice service a separate server-generated call ID. Tickets expire after 30 seconds, leases are checked every four seconds, and calls last at most 15 minutes. The scoped callbacks accept only the browser conversation's directory, booking and staff handoff operations.

The public browser control stays disabled by default. Enable it only after two-way audio and clean teardown have been verified on the deployed staging services with fictional accounts. Use a single instance of the web service for this rollout because call leases are kept in that process.

## Staging and release

Deploy the same reviewed commit to an isolated account-backed staging app and to a Python voice web service. Use Python 3.11 or newer, install the dependencies listed at the top of `apps/phone-agent/local_voice.py`, and start the voice service with `python apps/phone-agent/local_voice.py`. Point the voice service health check at `/`. The hosting proxy must support HTTPS, WebSocket upgrades and the `Origin` and `Sec-WebSocket-Protocol` headers.

- Set `SWAGAT_BROWSER_APP_ORIGIN` on the voice service to the account app's exact HTTPS origin, with no trailing slash.
- Configure the same generated `SWAGAT_BROWSER_VOICE_SECRET` on both services using their private environment settings. Keep speech and model provider credentials on the voice service.
- On staging, set `SWAGAT_BROWSER_VOICE_WSS` to the voice service's `wss://…/conversation` endpoint and enable `SWAGAT_BROWSER_CALLS_ENABLED=true` for the fictional-account acceptance run. Keep the production switch off. The default blueprint sets it to false.
- Keep access logging disabled on the voice process. Do not capture WebSocket payloads, subprotocol headers, request bodies, or authorization headers in hosting diagnostics. The voice service does not persist recordings.

Test Chrome or Edge on desktop and Safari on a physical iPhone or Chrome on Android. With a fictional patient account, deny the mic permission once, then grant it and confirm that the agent hears a question and the browser plays its reply. Confirm mute and unmute, end, refresh during a call, loss of network, expired login, duplicate start/end, and service unavailable. Confirm that signed-out visitors, supervisors and triage users cannot start a call, and that a second patient cannot end the first patient's call. Use only public directory questions and fictional patient bookings for this run.

Record the tested commit, devices, two-way audio result, and clean termination result before enabling production. To roll back, disable the web switch and redeploy. Outstanding voice leases expire automatically.

The offline checks are `node --test tests/browser-voice.test.mjs`, `node tests/browser-voice-ui.cjs` with Playwright Chromium installed, and `python -m unittest discover -s tests -p local_voice_test.py -k deployed_socket`. They cover mocked account authorization, microphone UI, PCM exchange and socket cleanup. Repeat the acceptance checklist on the deployed staging service to verify the real provider and a physical mobile device.
