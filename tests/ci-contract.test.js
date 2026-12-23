import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const manifestPath = path.join(root, 'package.json');
const workflowPath = path.join(root, '.github/workflows/ci.yml');

function runContract() {
  return spawnSync(process.execPath, ['scripts/validate-ci-contract.js'], { cwd: root, encoding: 'utf8' });
}

test('CI contract rejects a matrix missing a Node major required by package engines', () => {
  const originalWorkflow = readFileSync(workflowPath, 'utf8');
  try {
    writeFileSync(workflowPath, originalWorkflow.replace('          - node-version: 22\n            npm-version: 10\n', ''));
    const result = runContract();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /CI must test each supported even Node major/);
  } finally {
    writeFileSync(workflowPath, originalWorkflow);
  }
});

test('CI contract adjusts the required matrix when the engine minimum changes', () => {
  const originalManifest = readFileSync(manifestPath, 'utf8');
  const originalWorkflow = readFileSync(workflowPath, 'utf8');
  try {
    const manifest = JSON.parse(originalManifest);
    manifest.engines.node = '>=22';
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    writeFileSync(workflowPath, originalWorkflow.replace('node-version: 20', 'node-version: 22').replace('node-version: 22', 'node-version: 24').replace('node-version: 24', 'node-version: 26'));
    const result = runContract();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /CI must test the declared minimum Node major/);
  } finally {
    writeFileSync(manifestPath, originalManifest);
    writeFileSync(workflowPath, originalWorkflow);
  }
});

test('CI contract rejects a matrix Node version below package engines', () => {
  const originalWorkflow = readFileSync(workflowPath, 'utf8');
  try {
    writeFileSync(workflowPath, originalWorkflow.replace('node-version: 24', 'node-version: 18'));
    const result = runContract();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /must satisfy package.json engines/);
  } finally {
    writeFileSync(workflowPath, originalWorkflow);
  }
});

test('CI contract rejects a missing npm version adjacent to a Node matrix entry', () => {
  const originalWorkflow = readFileSync(workflowPath, 'utf8');
  try {
    writeFileSync(workflowPath, originalWorkflow.replace('            npm-version: 11\n', ''));
    const result = runContract();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /each Node matrix entry must declare its adjacent npm version/);
  } finally {
    writeFileSync(workflowPath, originalWorkflow);
  }
});

test('CI contract rejects a release:check dependency without a matching npm script', () => {
  const originalManifest = readFileSync(manifestPath, 'utf8');
  try {
    const manifest = JSON.parse(originalManifest);
    delete manifest.scripts['package:contract'];
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    const result = runContract();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /release:check references missing npm script: package:contract/);
  } finally {
    writeFileSync(manifestPath, originalManifest);
  }
});

test('CI contract rejects release:check when it omits ci:contract', () => {
  const originalManifest = readFileSync(manifestPath, 'utf8');
  try {
    const manifest = JSON.parse(originalManifest);
    manifest.scripts['release:check'] = manifest.scripts['release:check'].replace('npm run ci:contract && ', '');
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    const result = runContract();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /release:check must run the CI contract/);
  } finally {
    writeFileSync(manifestPath, originalManifest);
  }
});
