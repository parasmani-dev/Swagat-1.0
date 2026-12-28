import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { makeOpenApi } from '../packages/contracts/index.mjs';
import { postgresEnvironment } from './support/postgres-environment.mjs';

// The generated 3.1 contract uses this explicit subset of JSON Schema. Fail on
// any unsupported keyword so future contract changes cannot silently bypass checks.
const keywords = new Set(['$ref','type','properties','required','additionalProperties','items','enum','const','minLength','maxLength','pattern','format','anyOf','oneOf']);
function validateSchema(spec, schema, value, path = '$') {
  for (const keyword of Object.keys(schema)) assert.ok(keywords.has(keyword), `Unsupported schema keyword ${keyword}`);
  if (schema.$ref) {
    assert.ok(schema.$ref.startsWith('#/components/schemas/'));
    const target = spec.components.schemas[schema.$ref.slice('#/components/schemas/'.length)];
    assert.ok(target, `Unresolved ${schema.$ref}`);
    return validateSchema(spec, target, value, path);
  }
  for (const keyword of ['anyOf','oneOf']) if (schema[keyword]) {
    const matching = schema[keyword].filter(option => {
      try { validateSchema(spec, option, value, path); return true; }
      catch (error) { if (error.code === 'ERR_ASSERTION') return false; throw error; }
    });
    assert.ok(keyword === 'oneOf' ? matching.length === 1 : matching.length > 0, `${path}: ${keyword} mismatch`);
  }
  if (Object.hasOwn(schema, 'const')) assert.deepEqual(value, schema.const, path);
  if (schema.enum) assert.ok(schema.enum.includes(value), `${path}: enum mismatch`);
  const kind = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  const types = [schema.type].flat();
  if (schema.type) assert.ok(types.includes(kind) || (types.includes('integer') && Number.isInteger(value)),
    `${path}: expected ${schema.type}, got ${kind}`);
  if (kind === 'object') {
    for (const key of schema.required ?? []) assert.ok(Object.hasOwn(value, key), `${path}.${key} missing`);
    for (const [key, item] of Object.entries(value)) {
      if (schema.properties?.[key]) validateSchema(spec, schema.properties[key], item, `${path}.${key}`);
      else if (schema.additionalProperties === false) assert.fail(`${path}.${key} not documented`);
    }
  }
  if (kind === 'array' && schema.items) value.forEach((item, i) => validateSchema(spec, schema.items, item, `${path}[${i}]`));
  if (kind === 'string') {
    if (schema.minLength !== undefined) assert.ok(value.length >= schema.minLength, `${path}: too short`);
    if (schema.maxLength !== undefined) assert.ok(value.length <= schema.maxLength, `${path}: too long`);
    if (schema.pattern) assert.match(value, new RegExp(schema.pattern), path);
    if (schema.format === 'date') assert.equal(new Date(value).toISOString().slice(0,10), value, path);
    if (schema.format === 'date-time') {
      assert.match(value, /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i, path);
      assert.ok(Number.isFinite(Date.parse(value)), `${path}: invalid timestamp`);
    }
  }
}

test('every PostgreSQL /v1 OpenAPI operation accepts a documented request and returns a schema-valid response', { skip: !process.env.TEST_DATABASE_URL }, async t => {
  const { start } = await postgresEnvironment(t);
  const service = 'contract-test-service-secret';
  const reception = 'contract-test-reception-secret';
  const { request } = await start({serviceToken: service, receptionPinToken: reception});
  const spec = JSON.parse(await readFile(new URL('../docs/openapi.json', import.meta.url), 'utf8'));
  assert.deepEqual(spec, makeOpenApi());
  assert.deepEqual((await request('/openapi.json')).data, spec);
  assert.deepEqual((await request('/health')).data, { mode: 'postgres', ok: true });
  const operations = new Map();
  for (const [path, methods] of Object.entries(spec.paths)) for (const [method, operation] of Object.entries(methods)) operations.set(operation.operationId, { path, method: method.toUpperCase(), operation });
  const successful = new Set();
  const authChecked = new Set();
  const invalidChecked = new Set();
  let responses = 0;
  function validateResponse(operation, response, expected) {
    assert.equal(response.status, expected, operation.operationId + ': ' + JSON.stringify(response.data));
    assert.match(response.contentType, /^application\/json/);
    const schema = operation.responses[expected]?.content?.['application/json']?.schema;
    assert.ok(schema, `${operation.operationId} has undocumented ${expected} response`);
    validateSchema(spec, schema, response.data, operation.operationId);
    responses++;
  }
  async function invoke(name, { params = {}, query = {}, body, token, key, voiceCall, expected } = {}) {
    const { path, method, operation } = operations.get(name);
    const url = path.replace(/\{(\w+)\}/g, (_, name) => encodeURIComponent(params[name]));
    const queryString = new URLSearchParams(query).toString();
    const endpoint = url + (queryString ? '?' + queryString : '');
    const success = Number(Object.keys(operation.responses).find(code => /^2\d\d$/.test(code)));
    expected ??= success;
    if (expected === success) {
      for (const parameter of operation.parameters) {
        const value = parameter.in === 'path' ? params[parameter.name] : parameter.in === 'query' ? query[parameter.name] : parameter.name === 'X-Swagat-Voice-Call' ? voiceCall : key;
        if (parameter.required || value !== undefined) validateSchema(spec, parameter.schema, value, `${name}.${parameter.name}`);
      }
      if (operation.requestBody) validateSchema(spec, operation.requestBody.content['application/json'].schema, body, `${name}.request`);
    }
    const input = { method, body, token, key, voiceCall };
    const response = await request(endpoint, input);
    validateResponse(operation, response, expected);
    if (expected === success && !successful.has(name)) {
      successful.add(name);
      if (operation.security) {
        validateResponse(operation, await request(endpoint, { ...input, token: undefined }), 401);
        validateResponse(operation, await request(endpoint, { ...input, token: 'invalid-contract-test-token' }), 403);
        authChecked.add(name);
      }
      if (operation.requestBody) {
        validateResponse(operation, await request(endpoint, { ...input, body: {} }), 400);
        invalidChecked.add(name);
      }
    }
    return response.data;
  }
  const supervisor = 'mock-supervisor';
  const triage = 'mock-triage';
  const overview=await invoke('hospitalOverview',{token:supervisor});
  const validation=await invoke('validateSchedule',{token:supervisor,body:{csv:overview.csv}});
  await invoke('syncSchedule',{token:supervisor,body:{csv:overview.csv,validationToken:validation.validationToken}});
  const registered = await invoke('registerPatient', { body: { name: 'Contract patient', mobile: '+12025550199', dateOfBirth: '1999-01-01', gender: 'undisclosed' } });
  assert.match(registered.patientId, /^\d+$/);
  async function verify(patientId) {
    const challenge = await invoke('startVerification', { body: { patientId } });
    return (await invoke('verifyPatient', { body: { challengeId: challenge.challengeId, code: '123456' } })).accessToken;
  }
  const two = await verify('100002');
  const grant = await invoke('verifyPinEnrollmentIdentity', {token: reception, body: {
    patientId: '100001', dateOfBirth: '1990-01-01', identityCheck: 'IN_PERSON_PHOTO_ID',
  }});
  await invoke('setVoicePin', {token: reception, body: {patientId: '100001', pin: '817426', ...grant}});
  const one = await verify('100001');
  const voice = await invoke('openVoiceCall', {token: service});
  const verified = await invoke('verifyVoicePin', {token: service, body: {...voice, patientId: '100001', pin: '817426'}});
  const scoped = {token: verified.accessToken, voiceCall: voice.callId};
  await invoke('saveVoiceMemory', {...scoped, body: {stage: 'date', time: '09:30'}});
  assert.deepEqual(await invoke('readVoiceMemory', scoped), {stage: 'date', time: '09:30'});
  await invoke('closeVoiceCall', {token: service, body: voice});
  await invoke('listDepartments');
  await invoke('listLocations');
  await invoke('getEmergencyDirectory');
  await invoke('listDoctors', { query: { departmentId: 'general' } });
  await invoke('listSlots', { query: { doctorId: 'DR001' } });
  const booked = await invoke('bookAppointment', { token: one, key: 'contract-book', body: { slotId: 'slot-1', confirmedByPatient: true } });
  const appointmentParams = { appointmentId: booked.appointmentId };
  await invoke('listAppointments', { token: one });
  await invoke('getAppointment', { params: appointmentParams, token: one });
  await invoke('rescheduleAppointment', { params: appointmentParams, token: one, key: 'contract-move', body: { slotId: 'slot-2', confirmedByPatient: true } });
  await invoke('cancelAppointment', { params: appointmentParams, token: one, key: 'contract-cancel', body: { confirmedByPatient: true, expectedSlotId: 'slot-2' } });
  await invoke('getAppointment', { params: appointmentParams, token: two, expected: 404 });
  await invoke('getNotificationConsent', { params: { patientId: '100001' }, token: service });
  await invoke('getNotificationRecipient', { params: { patientId: '100001' }, token: service });
  await invoke('updateNotificationConsent', { params: { patientId: '100001' }, token: one, body: { whatsappOptIn: true } });
  await invoke('getMessagingConsent', { token: two });
  await invoke('updateMessagingConsent', { token: two, body: { whatsappOptIn: false, smsOptIn: false } });
  await invoke('listPendingNotificationEvents', { token: service, query: { kind: 'appointments' } });
  const initialEvents = await invoke('listNotificationEvents', { token: service });
  const cancellation = initialEvents.find(event => event.type === 'appointment.cancelled');
  await invoke('getAppointmentNotificationRoute', { params: { eventId: cancellation.eventId }, token: service });
  await invoke('claimAppointmentNotification', { params: { eventId: cancellation.eventId }, token: service });
  await invoke('recordNotificationDelivery', { token: service, body: { eventId: cancellation.eventId, status: 'DELIVERED' } });
  const orderParams = { orderId: 'order-scan-2' };
  await invoke('listDiagnosticOrders', { token: two });
  await invoke('getDiagnosticOrder', { params: orderParams, token: two });
  await invoke('listDiagnosticSlots', { params: orderParams, token: two });
  await invoke('bookDiagnostic', { params: orderParams, token: two, key: 'contract-diagnostic-book', body: { scanSlotId: 'scan-2', reviewSlotId: 'review-1', expectedReadyAt: '2030-01-15T11:00:00+05:30', confirmedByPatient: true } });
  const delay = await invoke('updateDiagnosticReport', { params: orderParams, token: service, body: { status: 'DELAYED', expectedReadyAt: '2030-01-15T14:00:00+05:30' } });
  const delayEvent = (await invoke('listNotificationEvents', { token: service })).find(event => event.type === 'report.delayed');
  const delayParams = { eventId: delayEvent.eventId };
  assert.equal((await invoke('getReportDelayRoute', { params: delayParams, token: service })).channel, 'CALLBACK');
  await invoke('claimReportDelay', { params: delayParams, token: service });
  const callback = await invoke('createReportDelayCallback', { params: delayParams, token: service });
  const voiceCase = await invoke('createEscalation', { token: service, body: {
    summary: 'Contract scenario', priority: 'SENSITIVE', callId: 'contract-call', browserStartedAt: '2029-12-31T10:00:00Z',
  } });
  assert.ok(voiceCase.requestedAt);
  await invoke('getVoiceEscalation', { token: service, params: {caseId: voiceCase.caseId} });
  await invoke('listEscalations', { token: supervisor });
  const browserParams = {caseId: voiceCase.caseId};
  assert.ok((await invoke('assignEscalation', {token: supervisor, params: browserParams, body: {assigneeId: 'NUR001'}})).assignedAt);
  assert.ok((await invoke('updateEscalationStatus', {token: triage, params: browserParams, body: {status: 'ACCEPTED'}})).acceptedAt);
  const closeBrowser = {token: service, body: {callId: voiceCase.callId}};
  await invoke('endBrowserHandoff', closeBrowser);
  const ended = await invoke('getVoiceEscalation', {token: service, params: browserParams});
  assert.ok(ended.browserEndedAt);
  assert.equal(ended.status, 'ACCEPTED');
  await invoke('endBrowserHandoff', closeBrowser);
  const resolved = await invoke('updateEscalationStatus', {token: triage, params: browserParams, body: {status: 'RESOLVED'}});
  assert.equal(resolved.browserEndedAt, ended.browserEndedAt);
  assert.ok(resolved.resolvedAt);
  const cancelledCase = await invoke('createEscalation', { token: service, body: {
    summary: 'Browser request to withdraw', priority: 'ROUTINE', callId: 'contract-cancel-call',
    browserStartedAt: '2029-12-31T10:05:00Z',
  } });
  const cancelBrowser = { token: service, body: { callId: cancelledCase.callId } };
  await invoke('cancelBrowserHandoff', cancelBrowser);
  await invoke('cancelBrowserHandoff', cancelBrowser);
  const cancelled = await invoke('getVoiceEscalation', { token: service, params: { caseId: cancelledCase.caseId } });
  assert.equal(cancelled.status, 'RESOLVED');
  assert.equal(cancelled.assigneeId, null);
  assert.ok(cancelled.resolvedAt);
  await invoke('cancelBrowserHandoff', { ...closeBrowser, expected: 409 });
  const caseParams = { caseId: callback.caseId };
  await invoke('assignEscalation', { token: supervisor, params: caseParams, body: { assigneeId: 'NUR001' } });
  await invoke('getCallbackContact', { token: triage, params: caseParams });
  await invoke('updateEscalationStatus', { token: triage, params: caseParams, body: { status: 'ACCEPTED' } });
  await invoke('updateEscalationStatus', { token: triage, params: caseParams, body: { status: 'RESOLVED' } });
  await invoke('rescheduleDiagnosticReview', { params: orderParams, token: two, key: 'contract-review', body: { slotId: 'review-2', approvalId: delay.reviewApproval.approvalId, confirmedByPatient: true } });
  await invoke('cancelDiagnostic', { params: orderParams, token: two, key: 'contract-review-cancel', body: { scope: 'REVIEW', confirmedByPatient: true, expectedReviewSlotId: 'review-2' } });
  await invoke('listDiagnosticOrders', { token: two });
  await invoke('listAppointments', { token: two });
  await invoke('listNotificationEvents', { token: service });
  await invoke('listSlots', { query: { doctorId: '' }, expected: 400 });
  await invoke('getNotificationConsent', { params: { patientId: 'invalid' }, token: service, expected: 400 });
  await invoke('recordMetaWhatsAppStatus',{token:service,body:{messageId:'contract-status-message',status:'SENT'}});
  assert.deepEqual([...successful].sort(), [...operations.keys()].sort(), 'Every operation must succeed at least once');
  assert.equal(authChecked.size, [...operations.values()].filter(item => item.operation.security).length);
  assert.equal(invalidChecked.size, [...operations.values()].filter(item => item.operation.requestBody).length);
  t.diagnostic(`${successful.size}/${operations.size} versioned operations exercised; ${authChecked.size} secured operations rejected missing and invalid bearer tokens; ${invalidChecked.size} input operations rejected invalid JSON objects; ${responses} response bodies validated. Root health and served specification also verified.`);
});
