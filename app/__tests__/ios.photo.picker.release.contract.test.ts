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

it('forwards only local file URLs and unlinks regular matching temp files off main', () => {
  expect(spec).toContain('releasePickedPhoto(uri: string)');
  expect(bridge).toContain('releasePickedPhoto:uri');
  expect(impl).toContain('url.isFileURL');
  expect(impl).toContain('parent.resolvingSymlinksInPath().path == root.path');
  expect(impl).toContain('UUID(uuidString: stem)');
  expect(impl).toContain('["jpg", "png", "gif"]');
  expect(impl).toContain('lstat(');
  expect(impl).toContain('S_IFREG');
  expect(impl).toContain('before.st_ino == current.st_ino');
  expect(impl).toContain('photoWorker.async');
});

it('sweeps old picker files at startup and lock without touching current-process picks', () => {
  expect(bridge).toContain('sweepPreviewLeftovers');
  expect(impl).toContain('sweepPickedPhotoLeftovers');
  expect(impl).toContain('createdBefore: processBeganAt');
  const dismissAt = impl.indexOf('public func dismissPreview(');
  expect(dismissAt).toBeGreaterThan(-1);
  const dismiss = impl.slice(dismissAt);
  expect(dismiss).toContain('sweepPickedPhotoLeftovers(');
});

it('rejects only when a picker copy it owns could not be removed', () => {
  expect(bridge).toMatch(/releasePickedPhoto:uri[\s\S]*?reject:\^\(NSString \*code, NSString \*message\)/);
  const release = impl.slice(impl.indexOf('public func releasePickedPhoto('), impl.indexOf('private func sweepPickedPhotoLeftovers('));
  expect(release.length).toBeGreaterThan(0);
  expect(release).toContain('if case .failed = outcome {');
  expect(release).toContain('reject("release_failed"');
  const unlink = impl.slice(impl.indexOf('private static func unlinkPickedPhoto('), impl.indexOf('// MARK: - document pick'));
  expect(unlink.length).toBeGreaterThan(0);
  expect(unlink).toContain('guard unlink(path) == 0 else { return errno == ENOENT ? .absent : .failed }');
  expect(unlink).toContain('guard lstat(path, &before) == 0 else { return errno == ENOENT ? .absent : .failed }');
});

it('documents the picker cache sweep and when it is safe to release', () => {
  for (const term of ['release_failed', 'full-size copy', 'after a pick has ended']) {
    expect(spec).toContain(term);
  }
});
