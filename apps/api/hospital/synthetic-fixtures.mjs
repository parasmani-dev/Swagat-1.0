import { readFileSync } from 'node:fs';

const fixture = JSON.parse(readFileSync(new URL('../../../fixtures/hospital.json', import.meta.url), 'utf8'));

export const diagnosticOrders = fixture.diagnosticOrders;
export const diagnosticSlots = fixture.diagnosticSlots;
export const scenarios = fixture.scenarios;

export const hospitalFixture = fixture;
