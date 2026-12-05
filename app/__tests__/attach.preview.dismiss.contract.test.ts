export {};
const { readFileSync } = require('fs') as {
  readFileSync: (path: string, encoding: string) => string;
};
const { join } = require('path') as { join: (...parts: string[]) => string };
declare const __dirname: string;

const source = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8');

const bridge = source('modules/attach/ios/Attach.mm');
const impl = source('modules/attach/ios/AttachImpl.swift');
const spec = source('modules/attach/src/NativeAttach.ts');

/** Where `needle` first occurs. A needle that is missing fails the test. */
function position(text: string, needle: string): number {
  const index = text.indexOf(needle);
  expect({ needle, present: index >= 0 }).toEqual({ needle, present: true });
  return index;
}

/** Every needle exists, and each first occurrence comes after the previous one. */
function expectOrder(text: string, ...needles: string[]): void {
  const positions = needles.map(needle => position(text, needle));
  for (let i = 1; i < positions.length; i++) {
    expect(positions[i - 1]).toBeLessThan(positions[i]);
  }
}

/** The text from `start` on. A missing start fails the test. */
const from = (text: string, start: string) => text.slice(position(text, start));

it('claims the per-preview token and directory on main before preparation', () => {
  expect(spec).toContain('dismissPreview(): Promise<void>');
  expect(bridge).toContain('dismissPreviewWithResolve:');
  const preview = from(impl, 'public func previewFile(');
  expectOrder(
    preview,
    'DispatchQueue.main.async',
    'self.previewOperation = operation',
    'self.previewWorker.async',
  );
  expect(preview).toContain('UUID().uuidString');
  expect(preview).toContain('self.previewOperation === operation');
});

it('revokes before dismissal and settles only after owned UI and file cleanup', () => {
  const dismiss = from(impl, 'private func endPreview(');
  expectOrder(dismiss, 'previewOperation = nil', '.dismiss(');
  expect(dismiss).toContain('_ code: String = "revoked"');
  expect(dismiss).toContain('operation.rejectOnce(code, message)');
  expectOrder(
    dismiss,
    'removeItem(at: operation.directory)',
    'fileExists(atPath: operation.directory.path)',
    'self.finishPreviewCleanup(operation, fileKept: kept)',
  );
  expect(dismiss).toContain('previewCleanup === operation');
});

it('settles a dismissal within a time limit, after the sweep, and by what is still shown', () => {
  expect(bridge).toMatch(/dismissPreviewWithResolve:[\s\S]*?reject:\^\(NSString \*code, NSString \*message\)/);
  const dismissal = from(impl, 'public func dismissPreview(');
  expectOrder(
    dismissal,
    'var pending = 3',
    'self.sweepPickedPhotoLeftovers(createdBefore: processBeganAt) { swept in',
    'operation.dismissals.append(part)',
    'cleanup.dismissals.append(part)',
    'self.dismissLingeringPreview(part)',
  );
  // A presentation that finishes after its operation was released takes
  // itself down from its exact presenter.
  const preview = from(impl, 'public func previewFile(');
  expectOrder(
    preview,
    'host.present(preview, animated: true) { [weak self, weak operation, weak preview] in',
    'self.previewOperation === operation || self.previewCleanup === operation else {',
    'presenter.presentedViewController === preview {',
    'presenter.dismiss(animated: false)',
    'operation.presenting = false',
  );
  const end = from(impl, 'private func endPreview(');
  expectOrder(
    end,
    'previewCleanup = operation',
    'DispatchQueue.main.asyncAfter(deadline: .now() + Self.dismissalLimit)',
    'self.removePreviewFile(operation)',
  );
  const finish = from(impl, 'private func finishPreviewCleanup(');
  expect(finish).toContain(
    'let onScreen = !operation.sceneDisconnected && operation.controller?.viewIfLoaded?.window != nil',
  );
  expect(finish).toContain(
    'let failure = fileKept ? Self.previewFileKept : (onScreen ? Self.dismissalUnconfirmed : nil)',
  );
  const lingering = from(impl, 'private func dismissLingeringPreview(');
  expect(lingering).toContain('presenter.presentedViewController === controller');
  expect(lingering).toContain('DispatchQueue.main.asyncAfter(deadline: .now() + Self.dismissalLimit) { settle() }');
});

it('settles a pick or preview that never appears, judged only after its time limit', () => {
  expect(impl).toContain('private static let presentationLimit: DispatchTimeInterval = .seconds(5)');
  // Quick Look and the document picker present after `present` returns, so an
  // immediate "was it presented?" check would refuse every presentation.
  expect(impl).not.toMatch(/presentingViewController == nil, host\.presentedViewController !==/);
  const pick = from(impl, 'public func pickDocument(');
  expectOrder(
    pick,
    'host.present(picker, animated: true)',
    'DispatchQueue.main.asyncAfter(deadline: .now() + Self.presentationLimit)',
    'guard let delegate, !delegate.answered, picker?.presentingViewController == nil else { return }',
    'delegate.finish(.failed("present_failed", "the picker did not appear"))',
  );
  const preview = from(impl, 'public func previewFile(');
  expectOrder(
    preview,
    'host.present(preview, animated: true)',
    'DispatchQueue.main.asyncAfter(deadline: .now() + Self.presentationLimit)',
  );
  const deferred = from(preview, 'DispatchQueue.main.asyncAfter(deadline: .now() + Self.presentationLimit)');
  expectOrder(
    deferred,
    'guard let self, let operation, operation.presenting,',
    'preview?.presentingViewController == nil else { return }',
    'self.endPreview(operation, "present_failed", "the preview did not appear")',
  );
});

it('documents presentation and preview cleanup refusals at the bridge', () => {
  for (const term of [
    'present_failed', '5 seconds', 'no_ui', 'revoked', 'dismiss_unconfirmed',
    'remove_failed', 'sweep_failed', '3 seconds', 'dismiss_failed',
  ]) expect(spec).toContain(term);
});

it('takes down a document picker that appears only after its pick was settled', () => {
  const pick = from(impl, 'public func pickDocument(');
  expectOrder(
    pick,
    'host.present(picker, animated: true) { [weak picker, weak delegate] in',
    'if picker.presentingViewController == nil {',
    '} else if delegate?.isSettled ?? true {',
    'presenter.presentedViewController === picker {',
    'presenter.dismiss(animated: false)',
    'DispatchQueue.main.asyncAfter(deadline: .now() + Self.presentationLimit)',
  );
  expect(impl).toMatch(/var isSettled: Bool \{\s*lock\.lock\(\)\s*defer \{ lock\.unlock\(\) \}\s*return completion == nil\s*\}/);
});
