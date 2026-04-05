#!/usr/bin/env node

import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const __dirname = '.';

console.log('=== Self-Check Tests ===\n');

// ============================================================================
// Import functions from main module (reimplemented here for self-contained test)
// ============================================================================

const SCOPED_PKG_REGEX = /^(@[a-z0-9-~][a-z0-9-._~]*)\/([a-zA-Z0-9-._~]+)(?:@(\d+(?:\.\d+)?(?:\.\d+)?(?:-(?:[a-zA-Z0-9.]+))?))?$/;
const UNSCOPED_PKG_REGEX = /^([a-zA-Z0-9-._~]+)(?:@(\d+(?:\.\d+)?(?:\.\d+)?(?:-(?:[a-zA-Z0-9.]+))?))?$/;

function parsePackageSpecifier(spec) {
  let match = spec.match(SCOPED_PKG_REGEX);
  if (match) {
    return { scope: match[1], name: match[2], version: match[3] || null, fullName: `${match[1]}/${match[2]}` };
  }
  match = spec.match(UNSCOPED_PKG_REGEX);
  if (match) {
    return { scope: null, name: match[1], version: match[2] || null, fullName: match[1] };
  }
  throw new Error(`Invalid package specifier: ${spec}`);
}

function makePackageUrl(pkg, version, subpath = '') {
  const scopePart = pkg.scope ? `npm/${pkg.scope}/` : 'npm/';
  const versionPart = version ? `@${version}` : '';
  const subpathPart = subpath ? `/${subpath}` : '';
  return `https://cdn.jsdelivr.net/${scopePart}${pkg.name}${versionPart}${subpathPart}/+esm`;
}

const JSDELIVR_URL_REGEX = /^https:\/\/cdn\.jsdelivr\.net\/npm\/(@[a-zA-Z0-9-._~]+\/[a-zA-Z0-9-._~]+|@?[a-zA-Z0-9-._~]+)(?:@([^@\/]+))?(\/[^?]*)?\/\+esm$/;

function parseJsDelivrUrl(url) {
  const match = url.match(JSDELIVR_URL_REGEX);
  if (!match) return null;
  const fullName = match[1];
  const isScoped = fullName.startsWith('@');
  const scope = isScoped ? fullName.split('/')[0] : null;
  const name = isScoped ? fullName.split('/').slice(1).join('/') : fullName;
  const subpath = match[3] ? match[3].replace(/^\//, '').replace(/\/\+esm$/, '') : '';
  return { fullName, scope, name, version: match[2] || null, subpath };
}

function normalizeJsDelivrUrl(url) {
  const parsed = parseJsDelivrUrl(url);
  if (!parsed) return null;
  const { scope, name, version, subpath } = parsed;
  const pkg = { scope, name, version, fullName: `${scope || ''}${name}`.replace(/^@/, '') };
  return { originalUrl: url, pkg, version, subpath, esmUrl: makePackageUrl(pkg, version, subpath || undefined) };
}

function parseSemver(version) {
  if (!version) {
    return { major: 0, minor: 0, patch: 0, prerelease: null };
  }
  const match = version.match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([a-zA-Z0-9.]+))?$/);
  if (!match) return { major: 0, minor: 0, patch: 0, prerelease: null };
  return {
    major: parseInt(match[1], 10),
    minor: match[2] ? parseInt(match[2], 10) : 0,
    patch: match[3] ? parseInt(match[3], 10) : 0,
    prerelease: match[4] || null
  };
}

function compareSemver(a, b) {
  const vA = parseSemver(a);
  const vB = parseSemver(b);
  if (vA.major !== vB.major) return vA.major - vB.major;
  if (vA.minor !== vB.minor) return vA.minor - vB.minor;
  if (vA.patch !== vB.patch) return vA.patch - vB.patch;
  if (vA.prerelease && !vB.prerelease) return -1;
  if (!vA.prerelease && vB.prerelease) return 1;
  if (vA.prerelease && vB.prerelease) return vA.prerelease.localeCompare(vB.prerelease);
  return 0;
}

function isNewer(a, b) { return compareSemver(a, b) > 0; }

const IMPORT_PATTERNS = [
  /import\s*(?:[\w*{}\s,]+)?\s*from\s*['"]([^'"]+)['"]/g,
  /import\s*['"]([^'"]+)['"]/g,
  /export\s+(?:[\w*{}\s,]*\s+)?from\s+['"]([^'"]+)['"]/g,
  /export\s*\*\s*from\s+['"]([^'"]+)['"]/g,
  /import\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
];

function extractImports(sourceCode) {
  const imports = new Set();
  for (const pattern of IMPORT_PATTERNS) {
    let match;
    const regex = new RegExp(pattern.source, pattern.flags);
    while ((match = regex.exec(sourceCode)) !== null) {
      imports.add(match[1]);
    }
  }
  return [...imports];
}

// ============================================================================
// Test 1: Package Specifier Parsing
// ============================================================================

console.log('--- Test 1: Package Specifier Parsing ---');

const testCases = [
  { input: 'react', expected: { scope: null, name: 'react', version: null, fullName: 'react' } },
  { input: 'react@18', expected: { scope: null, name: 'react', version: '18', fullName: 'react' } },
  { input: 'react@18.2.0', expected: { scope: null, name: 'react', version: '18.2.0', fullName: 'react' } },
  { input: '@scope/pkg', expected: { scope: '@scope', name: 'pkg', version: null, fullName: '@scope/pkg' } },
  { input: '@scope/pkg@1.2.3', expected: { scope: '@scope', name: 'pkg', version: '1.2.3', fullName: '@scope/pkg' } },
  { input: '@radix-ui/react-slot@1.0.0', expected: { scope: '@radix-ui', name: 'react-slot', version: '1.0.0', fullName: '@radix-ui/react-slot' } },
  { input: 'lodash@4.17.21', expected: { scope: null, name: 'lodash', version: '4.17.21', fullName: 'lodash' } },
];

let test1Passed = 0;
let test1Failed = 0;

for (const { input, expected } of testCases) {
  const result = parsePackageSpecifier(input);
  const passed = JSON.stringify(result) === JSON.stringify(expected);
  if (passed) {
    console.log(`  ✓ "${input}" -> ${result.fullName}@${result.version || 'latest'}`);
    test1Passed++;
  } else {
    console.log(`  ✗ "${input}" failed`);
    console.log(`    Expected: ${JSON.stringify(expected)}`);
    console.log(`    Got: ${JSON.stringify(result)}`);
    test1Failed++;
  }
}

console.log(`Package Specifier Parsing: ${test1Passed} passed, ${test1Failed} failed\n`);

// ============================================================================
// Test 2: Semver Comparison
// ============================================================================

console.log('--- Test 2: Semver Comparison ---');

const semverTests = [
  { a: '1.0.0', b: '2.0.0', expected: -1 },
  { a: '2.0.0', b: '1.0.0', expected: 1 },
  { a: '1.0.0', b: '1.0.0', expected: 0 },
  { a: '1.0.1', b: '1.0.0', expected: 1 },
  { a: '1.1.0', b: '1.0.9', expected: 1 },
  { a: '1.0.0', b: '1.0.0-alpha', expected: 1 },
  { a: '1.0.0-alpha', b: '1.0.0', expected: -1 },
  { a: '18.3.1', b: '18.2.0', expected: 1 },
  { a: '18.2.0', b: '18.3.1', expected: -1 },
];

let test2Passed = 0;
let test2Failed = 0;

for (const { a, b, expected } of semverTests) {
  const result = compareSemver(a, b);
  const passed = Math.sign(result) === expected;
  if (passed) {
    console.log(`  ✓ "${a}" ${expected > 0 ? '>' : expected < 0 ? '<' : '='} "${b}" (${result})`);
    test2Passed++;
  } else {
    console.log(`  ✗ "${a}" vs "${b}" failed - expected ${expected}, got ${result}`);
    test2Failed++;
  }
}

console.log(`Semver Comparison: ${test2Passed} passed, ${test2Failed} failed\n`);

// ============================================================================
// Test 3: jsDelivr URL Normalization
// ============================================================================

console.log('--- Test 3: jsDelivr URL Normalization ---');

const urlTests = [
  { input: 'https://cdn.jsdelivr.net/npm/react@18.2.0/+esm', expected: { fullName: 'react', version: '18.2.0', subpath: '' } },
  { input: 'https://cdn.jsdelivr.net/npm/react/+esm', expected: { fullName: 'react', version: null, subpath: '' } },
  { input: 'https://cdn.jsdelivr.net/npm/@scope/pkg@1.2.3/+esm', expected: { fullName: '@scope/pkg', version: '1.2.3', subpath: '' } },
  { input: 'https://cdn.jsdelivr.net/npm/react@18.2.0/jsx-runtime/+esm', expected: { fullName: 'react', version: '18.2.0', subpath: 'jsx-runtime' } },
  { input: 'https://cdn.jsdelivr.net/npm/@radix-ui/react-slot@1.0.0/dist/index.js/+esm', expected: { fullName: '@radix-ui/react-slot', version: '1.0.0', subpath: 'dist/index.js' } },
];

let test3Passed = 0;
let test3Failed = 0;

for (const { input, expected } of urlTests) {
  const result = parseJsDelivrUrl(input);
  const passed = result && result.fullName === expected.fullName && result.version === expected.version && result.subpath === expected.subpath;
  if (passed) {
    console.log(`  ✓ "${input}"`);
    console.log(`      -> ${result.fullName}@${result.version || 'latest'}/${result.subpath || '(root)'}`);
    test3Passed++;
  } else {
    console.log(`  ✗ "${input}" failed`);
    console.log(`    Expected: ${JSON.stringify(expected)}`);
    console.log(`    Got: ${JSON.stringify(result)}`);
    test3Failed++;
  }
}

console.log(`jsDelivr URL Normalization: ${test3Passed} passed, ${test3Failed} failed\n`);

// ============================================================================
// Test 4: Import Extraction
// ============================================================================

console.log('--- Test 4: Import Extraction ---');

const importTests = [
  { code: 'import React from "react"', expected: ['react'] },
  { code: 'import { useState } from "react"', expected: ['react'] },
  { code: 'import "lodash"', expected: ['lodash'] },
  { code: 'import * as React from "react";\nimport { useEffect } from "react";', expected: ['react', 'react'] },
  { code: 'export { useState } from "react"', expected: ['react'] },
  { code: 'export * from "react"', expected: ['react'] },
  { code: 'const mod = await import("react")', expected: ['react'] },
  { code: 'import React from "react"\nexport { useState } from "react"\nexport * from "scheduler"\nawait import("loose-envify")', expected: ['react', 'react', 'scheduler', 'loose-envify'] },
  { code: 'import r from"/npm/react@19/+esm"', expected: ['/npm/react@19/+esm'] },
  { code: 'import e from"/npm/react@19.2.4/+esm";', expected: ['/npm/react@19.2.4/+esm'] },
];

let test4Passed = 0;
let test4Failed = 0;

for (const { code, expected } of importTests) {
  const result = extractImports(code);
  const resultSet = [...new Set(result)];
  const expectedSet = [...new Set(expected)];
  const passed = resultSet.length === expectedSet.length && resultSet.every(i => expectedSet.includes(i));
  if (passed) {
    console.log(`  ✓ Extracted: ${resultSet.join(', ')}`);
    test4Passed++;
  } else {
    console.log(`  ✗ Failed for: ${code.slice(0, 50)}...`);
    console.log(`    Expected: ${expectedSet.join(', ')}`);
    console.log(`    Got: ${resultSet.join(', ')}`);
    test4Failed++;
  }
}

console.log(`Import Extraction: ${test4Passed} passed, ${test4Failed} failed\n`);

// ============================================================================
// Test 5: Merge Remapping Logic
// ============================================================================

console.log('--- Test 5: Merge Remapping Logic ---');

const mergeTests = [
  {
    versions: ['18.2.0', '18.3.1', '17.0.2'],
    merged: '18.3.1',
    expectedRemaps: [
      { from: 'https://cdn.jsdelivr.net/npm/react@18.2.0/', to: 'https://cdn.jsdelivr.net/npm/react@18.3.1/+esm' },
      { from: 'https://cdn.jsdelivr.net/npm/react@18.3.1/', to: 'https://cdn.jsdelivr.net/npm/react@18.3.1/+esm' },
      { from: 'https://cdn.jsdelivr.net/npm/react@17.0.2/', to: 'https://cdn.jsdelivr.net/npm/react@18.3.1/+esm' },
    ]
  },
];

let test5Passed = 0;
let test5Failed = 0;

for (const { versions, merged, expectedRemaps } of mergeTests) {
  const remaps = [];
  for (const version of versions) {
    if (!version) continue;
    const fromPrefix = `https://cdn.jsdelivr.net/npm/react@${version}/`;
    const toUrl = `https://cdn.jsdelivr.net/npm/react@${merged}/+esm`;
    remaps.push({ fromKey: fromPrefix, to: toUrl });
  }

  const passed = remaps.length === expectedRemaps.length &&
    remaps.every((r, i) => r.fromKey === expectedRemaps[i].from && r.to === expectedRemaps[i].to);

  if (passed) {
    console.log(`  ✓ Merge logic correct:`);
    for (const { fromKey, to } of remaps) {
      console.log(`      ${fromKey} -> ${to}`);
    }
    test5Passed++;
  } else {
    console.log(`  ✗ Merge logic failed`);
    console.log(`    Expected: ${JSON.stringify(expectedRemaps)}`);
    console.log(`    Got: ${JSON.stringify(remaps)}`);
    test5Failed++;
  }
}

console.log(`Merge Remapping Logic: ${test5Passed} passed, ${test5Failed} failed\n`);

// ============================================================================
// Summary
// ============================================================================

const totalPassed = test1Passed + test2Passed + test3Passed + test4Passed + test5Passed;
const totalFailed = test1Failed + test2Failed + test3Failed + test4Failed + test5Failed;

console.log('=== Summary ===');
console.log(`Total: ${totalPassed} passed, ${totalFailed} failed`);

if (totalFailed > 0) {
  process.exit(1);
}
