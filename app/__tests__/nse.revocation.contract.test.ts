export {};
const { readFileSync } = require('fs') as {
  readFileSync: (path: string, encoding: string) => string;
};
const { join } = require('path') as { join: (...parts: string[]) => string };
declare const __dirname: string;

const source = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8');

const policy = source('ios/TacendumNSE/PreviewPolicy.swift');
const service = source('ios/TacendumNSE/NotificationService.swift');
const previews = source('src/previews.ts');

it('accepts only the current numeric lease version inside the deadline bound', () => {
  const current = previews.match(/export const PREVIEW_LEASE_VERSION = (\d+)/)?.[1];
  expect(current).toBe('2');
  expect(policy).toContain('CFGetTypeID(version) != CFBooleanGetTypeID()');
  expect(policy).toContain('version.doubleValue == ' + current);
  expect(policy).toContain('now < deadline, deadline < now + plausible');
  expect(policy).toContain('again == text');
});

it('rechecks the captured lease, level and self before handing off private content', () => {
  expect(service).toContain('let lease = PreviewPolicy.liveLease()');
  const deliverAt = service.indexOf('private func deliver(');
  expect(deliverAt).toBeGreaterThan(-1);
  const delivery = service.slice(deliverAt);
  for (const check of [
    'PreviewPolicy.armedAndWritable()',
    'PreviewPolicy.liveLease() == preview.lease',
    'PreviewPolicy.level() == preview.level',
    'PreviewPolicy.selfUserId() == preview.selfId',
  ]) {
    expect(delivery.indexOf(check)).toBeGreaterThan(0);
    expect(delivery.indexOf(check)).toBeLessThan(delivery.indexOf('handler(selected)'));
  }
  expect(delivery).toContain('var selected = fallback');
});

it('renders into a separate copy and lets expiry deliver only the generic fallback', () => {
  expect(service).toContain('fallback = request.content');
  expect(service).toContain('let generic = content.mutableCopy()');
  expect(service).toContain('keepFallback(generic)');
  expect(service).toMatch(/override func serviceExtensionTimeWillExpire\(\) \{\s*deliver\(\)\s*\}/);
});
