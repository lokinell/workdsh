import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, stat} from 'node:fs/promises';
import {resolve} from 'node:path';

const office = resolve('../../packages/plugins/office');
const manifest = JSON.parse(await readFile(resolve(office, 'notices/verified-licenses.json'), 'utf8'));
const bundled = JSON.parse(await readFile(resolve(office, 'dist/bundled-dependencies.json'), 'utf8'));
const review = JSON.parse(await readFile(resolve(office, 'dist/license-review.json'), 'utf8'));
const notices = await readFile(resolve(office, 'dist/THIRD-PARTY-LICENSES.txt'), 'utf8');

const byPackage = new Map(
  manifest.entries.flatMap((entry) => entry.versions.map((version) => [`${entry.name}@${version}`, entry])),
);
// Blocks are "<name>@<version> — <license>" headings followed by the verbatim license text.
const headings = [...notices.matchAll(/^((?:@[^\s/]+\/)?[^\s@]+)@(\S+) — /gm)];
const blocks = new Map(
  headings.map((match, index) => [
    `${match[1]}@${match[2]}`,
    notices.slice(match.index, headings[index + 1]?.index ?? notices.length),
  ]),
);
const blockOf = (dependency) => blocks.get(`${dependency.name}@${dependency.version}`) ?? '';

test('every bundled Office dependency carries a license identifier and a notice block', () => {
  assert.ok(bundled.length > 100, `bundled dependency inventory looks truncated: ${bundled.length}`);
  const gaps = bundled.filter((dependency) => !dependency.license || !blockOf(dependency));
  assert.deepEqual(
    gaps.map(({name, version}) => `${name}@${version}`),
    [],
    'a bundled dependency has no SPDX identifier or no notice block',
  );
  // A notice block that announces its license but carries no text would pass a heading-only check.
  const empty = bundled.filter((dependency) => blockOf(dependency).trim().split('\n').length < 3);
  assert.deepEqual(empty.map(({name, version}) => `${name}@${version}`), []);
});

test('a dependency whose manifest omits the SPDX field is covered by a reviewed upstream license', () => {
  for (const dependency of bundled.filter((entry) => !entry.declaredLicense)) {
    const verified = byPackage.get(`${dependency.name}@${dependency.version}`);
    assert.ok(verified, `${dependency.name}@${dependency.version} omits its SPDX field and has no verified upstream license`);
    assert.equal(dependency.license, verified.license);
    assert.equal(dependency.licenseSource, verified.source);
    assert.match(blockOf(dependency), /verified upstream/, 'the notice block must disclose that the license came from upstream');
  }
});

test('the verification manifest is complete, sourced and free of stale versions', async () => {
  assert.equal(manifest.reviewedAt, new Date(manifest.reviewedAt).toISOString().slice(0, 10));
  const bundledKeys = new Set(bundled.map((dependency) => `${dependency.name}@${dependency.version}`));
  for (const entry of manifest.entries) {
    assert.match(entry.license, /^[A-Za-z0-9.+-]+$/, `${entry.name} has no SPDX license identifier`);
    assert.match(entry.source, /^https:\/\//, `${entry.name} has no upstream source`);
    assert.ok(entry.versions.length > 0);
    assert.deepEqual(
      entry.versions.filter((version) => !bundledKeys.has(`${entry.name}@${version}`)),
      [],
      `${entry.name} lists a version that is no longer bundled`,
    );
    const text = await readFile(resolve(office, 'notices', entry.file), 'utf8');
    assert.ok(text.trim().length > 100, `${entry.file} is not a license text`);
    // Collected texts are copied verbatim from upstream; HTML entities mean the copy is broken.
    assert.doesNotMatch(text, /&(?:lt|gt|amp|quot|#\d+);/, `${entry.file} contains escaped markup instead of the original text`);
    assert.ok((await stat(resolve(office, 'notices', entry.file))).size > 0);
  }
});

test('the release inventory reports the coverage it actually has', () => {
  assert.deepEqual(review.missingLicenseTexts, [], 'the release still reports missing license texts');
  const collected = new Set(review.collectedFromUpstream.map((entry) => entry.name));
  assert.deepEqual(
    [...byPackage.values()].map((entry) => entry.name).filter((name) => !collected.has(name)),
    [],
  );
  for (const entry of review.collectedFromUpstream)
    assert.match(entry.source, /^https:\/\//, `${entry.name} has no recorded upstream source`);
});
