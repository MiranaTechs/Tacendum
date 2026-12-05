export {};
const { readFileSync } = require('fs') as {
  readFileSync: (path: string, encoding: string) => string;
};
const { join } = require('path') as { join: (...parts: string[]) => string };
declare const __dirname: string;

const read = (path: string): string => readFileSync(join(__dirname, '..', path), 'utf8');

const attach = 'modules/attach/android/src/main/java/com/miranatechnologies/tacendum/attach/';
const moduleSource = read(attach + 'AttachModule.kt');
const activity = read(attach + 'PreviewActivity.kt');

it('validates preview ownership before drawing and closes on stop', () => {
  expect(moduleSource).toContain('override fun dismissPreview(');
  expect(activity).toMatch(/savedInstanceState != null[\s\S]*claimPreview\([\s\S]*setContentView\(buildRoot/);
  expect(activity).toMatch(/override fun onStop\(\)[\s\S]*endPreview\(/);
});

it('handles a save in the host rather than keeping the preview file alive', () => {
  expect(activity).not.toContain('override fun onActivityResult(');
  expect(moduleSource).toMatch(/override fun onActivityResult\([\s\S]*finishExport\(/);
  expect(moduleSource).toContain('MAX_EXPORT_BYTES');
});

it('exposes picker release independently from file preview', () => {
  expect(moduleSource).toContain('override fun releasePickedPhoto(');
});

it('sweeps an earlier process’s preview and picker leftovers as the app starts', () => {
  const app = read('android/app/src/main/java/com/miranatechnologies/tacendum/MainApplication.kt');
  expect(app).toMatch(/override fun onCreate\(\)[\s\S]*AttachModule\.sweepLeftovers\(this\)[\s\S]*loadReactNative\(this\)/);
  expect(moduleSource).toMatch(/fun sweepLeftovers\(context: Context\)[\s\S]*deleteRecursively\(\)[\s\S]*PickedPhotoFiles\.sweepPreviousProcess/);
});

it('settles dismissal and release on what is on disk, rejecting a failure', () => {
  const dismiss = moduleSource.slice(
    moduleSource.indexOf('override fun dismissPreview('),
    moduleSource.indexOf('override fun releasePickedPhoto('),
  );
  expect(dismiss).toMatch(/onWork\(promise\) \{[\s\S]*deleteRecursively\(\)[\s\S]*promise\.resolve\(null\)\s*else promise\.reject\(/);
  const release = moduleSource.slice(moduleSource.indexOf('override fun releasePickedPhoto('));
  expect(release).toMatch(/if \(released\.isSuccess\) promise\.resolve\(null\)\s*else promise\.reject\(/);
});
