import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const workflow = readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8');
const releaseCheck = manifest.scripts?.['release:check'];
assert.ok(releaseCheck, 'package.json must define release:check');
assert.match(releaseCheck, /npm run ci:contract(?:\s|&&|$)/, 'release:check must run the CI contract');
const releaseDependencies = [...releaseCheck.matchAll(/npm run ([\w:-]+)/g)].map((match) => match[1]);
for (const script of releaseDependencies) {
  assert.ok(manifest.scripts?.[script], `release:check references missing npm script: ${script}`);
}
assert.match(releaseCheck, /npm run package:contract(?:\s|&&|$)/, 'release:check must run the packed artifact contract');
assert.match(releaseCheck, /npm run install:smoke(?:\s|&&|$)/, 'release:check must run the install smoke test');
assert.match(workflow, /^\s+- run:\s*npm run release:check\s*$/m, 'CI must run release:check so all release contracts are enforced');

const testJob = workflow.match(/^  test:\n(?:(?!^  \w+:).|\n)*/m)?.[0];
assert.ok(testJob, 'CI must define the test job');
assert.match(testJob, /^    timeout-minutes:\s*([1-9]\d*)\s*$/m, 'CI test job must have a positive timeout-minutes limit');

const minimumMatch = manifest.engines?.node?.match(/^>=(\d+)$/);
assert.ok(minimumMatch, 'package.json engines.node must be a simple >= major constraint');

const matrixNodes = [...workflow.matchAll(/^\s+- node-version:\s*(\d+)\s*$/gm)].map((match) => Number(match[1]));
assert.equal(matrixNodes[0], Number(minimumMatch[1]), 'CI must test the declared minimum Node major');
const engineMinimum = Number(minimumMatch[1]);
const expectedMatrixNodes = Array.from(
  { length: Math.floor((engineMinimum + 4 - engineMinimum) / 2) + 1 },
  (_, index) => engineMinimum + index * 2,
);
for (const node of matrixNodes) {
  assert.ok(node >= engineMinimum, `CI Node ${node} must satisfy package.json engines.node >=${engineMinimum}`);
}
assert.deepEqual(matrixNodes, expectedMatrixNodes, 'CI must test each supported even Node major from the engine minimum through four majors above it');
assert.equal(new Set(matrixNodes).size, matrixNodes.length, 'CI Node majors must be unique');

const matrixEntries = [...workflow.matchAll(/^\s+- node-version:\s*(\d+)\s*\n\s+npm-version:\s*(\d+)\s*$/gm)];
const npmVersions = matrixEntries.map((match) => Number(match[2]));
assert.equal(matrixEntries.length, matrixNodes.length, 'each Node matrix entry must declare its adjacent npm version');
assert.equal(new Set(matrixNodes.map((node, index) => `${node}:${npmVersions[index]}`)).size, matrixNodes.length, 'CI Node/npm matrix pairs must be unique');
assert.deepEqual(matrixNodes, expectedMatrixNodes, 'CI matrix must intentionally cover the supported even Node majors from the engine minimum through four majors above it');

assert.match(workflow, /actions\/checkout@v5/, 'CI must use actions/checkout@v5');
assert.match(workflow, /actions\/setup-node@v5/, 'CI must use actions/setup-node@v5');
assert.match(workflow, /^\s+cache:\s*npm\s*$/m, 'CI must enable the setup-node npm cache');

console.log(`CI contract verified for Node ${matrixNodes.join(' and ')}`);
