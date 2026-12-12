// Release gate: every bundled Office dependency must ship a license text and an SPDX identifier.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const dist = new URL("../../../packages/plugins/office/dist/", import.meta.url);
const bundled = JSON.parse(await readFile(new URL("bundled-dependencies.json", dist), "utf8"));
const review = JSON.parse(await readFile(new URL("license-review.json", dist), "utf8"));
const notices = await readFile(new URL("THIRD-PARTY-LICENSES.txt", dist), "utf8");

const withoutLicense = bundled.filter((dependency) => !dependency.license);
const withoutText = bundled.filter(
  (dependency) => !notices.includes(`${dependency.name}@${dependency.version} — `),
);
const gaps = [
  ...review.missingLicenseTexts.map((entry) => `${entry.name}@${entry.version} has no collected text`),
  ...withoutText.map((entry) => `${entry.name}@${entry.version} has no notice block`),
  ...withoutLicense.map((entry) => `${entry.name}@${entry.version} has no SPDX license`),
];
if (gaps.length) {
  console.error(`Office license coverage incomplete (${gaps.length}):\n- ${gaps.join("\n- ")}`);
  console.error(fileURLToPath(dist));
  process.exitCode = 1;
} else {
  console.log(
    `Office licenses: ${bundled.length} bundled dependencies covered; ` +
      `${review.collectedFromUpstream.length} license texts collected from upstream; 0 gaps`,
  );
}
