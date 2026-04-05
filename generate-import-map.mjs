#!/usr/bin/env node

import { readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// ============================================================================
// Package Specifier Parsing
// ============================================================================

const SCOPED_PKG_REGEX = /^(@[a-z0-9-~][a-z0-9-._~]*)\/([a-zA-Z0-9-._~]+)(?:@(\d+(?:\.\d+)?(?:\.\d+)?(?:-(?:[a-zA-Z0-9.]+))?))?$/;
const UNSCOPED_PKG_REGEX = /^([a-zA-Z0-9-._~]+)(?:@(\d+(?:\.\d+)?(?:\.\d+)?(?:-(?:[a-zA-Z0-9.]+))?))?$/;

function parsePackageSpecifier(spec) {
  let scope = null;
  let name;
  let version = null;

  let match = spec.match(SCOPED_PKG_REGEX);
  if (match) {
    scope = match[1];
    name = match[2];
    version = match[3] || null;
    return { scope, name, version, fullName: `${scope}/${name}` };
  }

  match = spec.match(UNSCOPED_PKG_REGEX);
  if (match) {
    name = match[1];
    version = match[2] || null;
    return { scope, name, version, fullName: name };
  }

  throw new Error(`Invalid package specifier: ${spec}`);
}

function makePackageUrl(pkg, version, subpath = '') {
  const scopePart = pkg.scope ? `npm/${pkg.scope}/` : 'npm/';
  const versionPart = version ? `@${version}` : '';
  const subpathPart = subpath ? `/${subpath}` : '';
  return `https://cdn.jsdelivr.net/${scopePart}${pkg.name}${versionPart}${subpathPart}/+esm`;
}

// ============================================================================
// jsDelivr URL Parsing
// ============================================================================

const JSDELIVR_URL_REGEX = /^https:\/\/cdn\.jsdelivr\.net\/npm\/(@[a-zA-Z0-9-._~]+\/[a-zA-Z0-9-._~]+|@?[a-zA-Z0-9-._~]+)(?:@([^@\/]+))?(\/[^?]*)?\/\+esm$/;

function parseJsDelivrUrl(url) {
  const match = url.match(JSDELIVR_URL_REGEX);
  if (!match) return null;

  const fullName = match[1];
  const version = match[2] || null;
  const subpath = match[3] ? match[3].replace(/^\//, '').replace(/\/\+esm$/, '') : '';

  const isScoped = fullName.startsWith('@');
  const scope = isScoped ? fullName.split('/')[0] : null;
  const name = isScoped ? fullName.split('/').slice(1).join('/') : fullName;

  return {
    fullName,
    scope,
    name,
    version,
    subpath
  };
}

function normalizeJsDelivrUrl(url) {
  const parsed = parseJsDelivrUrl(url);
  if (!parsed) return null;

  const { scope, name, version, subpath } = parsed;
  const fullName = scope ? `${scope}/${name}` : name;
  const pkg = { scope, name, version, fullName };

  return {
    originalUrl: url,
    pkg,
    version,
    subpath,
    esmUrl: makePackageUrl(pkg, version, subpath || undefined)
  };
}

// ============================================================================
// Semver Comparison (simple implementation)
// ============================================================================

function parseSemver(version) {
  if (!version) {
    return { major: 0, minor: 0, patch: 0, prerelease: null };
  }
  const match = version.match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([a-zA-Z0-9.]+))?$/);
  if (!match) {
    return { major: 0, minor: 0, patch: 0, prerelease: null };
  }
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

function isNewer(versionA, versionB) {
  return compareSemver(versionA, versionB) > 0;
}

// ============================================================================
// Import Statement Parsing (RegExp only)
// ============================================================================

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

function isBareSpecifier(spec) {
  return !spec.startsWith('.') && !spec.startsWith('/') && !spec.startsWith('http');
}

function isJsDelivrUrl(spec) {
  return spec.startsWith('https://cdn.jsdelivr.net/npm/') || spec.startsWith('/npm/');
}

function resolveJsDelivrUrl(spec) {
  if (spec.startsWith('https://')) return spec;
  if (spec.startsWith('/npm/')) {
    return `https://cdn.jsdelivr.net${spec}`;
  }
  return null;
}

// ============================================================================
// Fetching with Redirect Resolution
// ============================================================================

async function fetchWithRedirect(url, fetchedUrls = new Set()) {
  if (fetchedUrls.has(url)) {
    return { url, content: null, redirectedUrl: url };
  }
  fetchedUrls.add(url);

  const response = await fetch(url, {
    redirect: 'follow',
    headers: { 'Accept': 'text/javascript,application/javascript,application/ecmascript' }
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch ${url}: ${response.status} ${response.statusText}`);
  }

  const content = await response.text();
  const finalUrl = response.url;

  return { url, content, redirectedUrl: finalUrl };
}

// ============================================================================
// Package Crawler
// ============================================================================

async function crawlPackage(config, pkgInfo, state, mergePkgs) {
  const { fullName, version: requestedVersion } = pkgInfo;
  const cacheKey = `${fullName}${requestedVersion ? '@' + requestedVersion : ''}`;

  if (state.visited.has(cacheKey)) {
    return state.packages.get(fullName) || null;
  }
  state.visited.add(cacheKey);

  const url = makePackageUrl(pkgInfo, requestedVersion);
  let fetched;

  try {
    fetched = await fetchWithRedirect(url, state.fetchedUrls);
  } catch (err) {
    console.error(`Warning: Could not fetch ${url}: ${err.message}`);
    return null;
  }

  const finalUrl = fetched.redirectedUrl;
  const normalized = normalizeJsDelivrUrl(finalUrl);

  if (!normalized) {
    console.error(`Warning: Could not parse redirected URL ${finalUrl}`);
    return null;
  }

  let resolvedVersion = normalized.version || requestedVersion;

  if (!resolvedVersion) {
    try {
      const pkgJsonUrl = `https://cdn.jsdelivr.net/npm/${fullName}/package.json`;
      const pkgResponse = await fetch(pkgJsonUrl);
      if (pkgResponse.ok) {
        const pkgMeta = await pkgResponse.json();
        resolvedVersion = pkgMeta.version;
      }
    } catch (err) {
      // ignore - version remains null
    }
  }
  const pkgData = {
    fullName,
    name: pkgInfo.name,
    scope: pkgInfo.scope,
    resolvedVersion,
    subpath: pkgInfo.subpath || ''
  };

  if (!state.packages.has(fullName)) {
    state.packages.set(fullName, { versions: [], latest: null });
  }
  const pkgRecord = state.packages.get(fullName);
  if (resolvedVersion && !pkgRecord.versions.includes(resolvedVersion)) {
    pkgRecord.versions.push(resolvedVersion);
    if (!pkgRecord.latest || isNewer(resolvedVersion, pkgRecord.latest)) {
      pkgRecord.latest = resolvedVersion;
    }
  }

  if (mergePkgs.has(fullName) && resolvedVersion) {
    if (!state.mergeImports.has(fullName)) {
      state.mergeImports.set(fullName, new Set());
    }
    state.mergeImports.get(fullName).add(resolvedVersion);
  }

  const sourceCode = fetched.content;
  if (!sourceCode) return pkgData;

  const imports = extractImports(sourceCode);

  for (const spec of imports) {
    if (spec === url || spec === finalUrl) continue;

    if (isBareSpecifier(spec)) {
      const parsed = parsePackageSpecifier(spec);
      await crawlPackage(config, parsed, state, mergePkgs);
    } else if (isJsDelivrUrl(spec)) {
      const resolvedUrl = resolveJsDelivrUrl(spec);
      if (resolvedUrl) {
        const normalized = normalizeJsDelivrUrl(resolvedUrl);
        if (normalized) {
          const targetPkg = normalized.pkg.fullName;
          const targetVersion = normalized.version;

          if (targetVersion) {
            if (!state.discoveredImports.has(targetPkg)) {
              state.discoveredImports.set(targetPkg, new Map());
            }
            const pkgVersions = state.discoveredImports.get(targetPkg);
            if (!pkgVersions.has(targetVersion)) {
              pkgVersions.set(targetVersion, new Set());
            }
            pkgVersions.get(targetVersion).add(`${fullName}@${resolvedVersion}`);

            if (mergePkgs.has(targetPkg)) {
              if (!state.mergeImports.has(targetPkg)) {
                state.mergeImports.set(targetPkg, new Set());
              }
              state.mergeImports.get(targetPkg).add(targetVersion);
            }
          }

          await crawlPackage(config, { ...normalized.pkg, subpath: normalized.subpath }, state, mergePkgs);
        }
      }
    }
  }

  return pkgData;
}

// ============================================================================
// Import Map Generation
// ============================================================================

function generateImportMap(config, state) {
  const { require: requiredPkgs, merge: mergePkgs } = config;
  const mergeSet = new Set(mergePkgs.map(p => {
    const parsed = parsePackageSpecifier(p);
    return parsed.fullName;
  }));

  const sortedImports = new Map();

  for (const pkgSpec of requiredPkgs) {
    const parsed = parsePackageSpecifier(pkgSpec);
    const fullName = parsed.fullName;
    const pkgRecord = state.packages.get(fullName);

    if (!pkgRecord) continue;

    const version = parsed.version || pkgRecord.latest;
    if (!version) continue;

    const url = makePackageUrl(parsed, version, parsed.subpath || undefined);
    const key = parsed.subpath ? `${fullName}/${parsed.subpath}` : fullName;
    sortedImports.set(key, url);
  }

  for (const pkgSpec of mergePkgs) {
    const parsed = parsePackageSpecifier(pkgSpec);
    const fullName = parsed.fullName;
    const pkgRecord = state.packages.get(fullName);

    if (!pkgRecord || !pkgRecord.latest) continue;

    const mergedVersion = pkgRecord.latest;

    const allVersions = new Set(pkgRecord.versions);
    const mergeDiscoveredVersions = state.mergeImports.get(fullName);
    if (mergeDiscoveredVersions) {
      for (const version of mergeDiscoveredVersions) {
        allVersions.add(version);
      }
    }

    for (const version of allVersions) {
      if (!version) continue;

      const fromPrefix = `https://cdn.jsdelivr.net/npm/${fullName}@${version}/`;
      const toUrl = makePackageUrl(parsed, mergedVersion);
      sortedImports.set(fromPrefix, toUrl);
    }

    if (!sortedImports.has(fullName)) {
      const url = makePackageUrl(parsed, mergedVersion);
      sortedImports.set(fullName, url);
    }
  }

  const imports = {};
  const sortedKeys = [...sortedImports.keys()].sort((a, b) => {
    const depthA = (a.match(/\//g) || []).length;
    const depthB = (b.match(/\//g) || []).length;
    if (depthA !== depthB) return depthA - depthB;
    return a.localeCompare(b);
  });

  for (const key of sortedKeys) {
    imports[key] = sortedImports.get(key);
  }

  return { imports };
}

// ============================================================================
// Main
// ============================================================================

async function main() {
  const args = process.argv.slice(2);

  if (args.length === 0) {
    console.error('Usage: node generate-import-map.mjs <config.json>');
    process.exit(1);
  }

  const configPath = resolve(args[0]);
  let configContent;

  try {
    configContent = await readFile(configPath, 'utf-8');
  } catch (err) {
    console.error(`Error: Could not read config file: ${err.message}`);
    process.exit(1);
  }

  let config;
  try {
    config = JSON.parse(configContent);
  } catch (err) {
    console.error(`Error: Invalid JSON in config file: ${err.message}`);
    process.exit(1);
  }

  if (!config.require || !Array.isArray(config.require)) {
    console.error('Error: Config must have a "require" array');
    process.exit(1);
  }

  if (!config.merge) {
    config.merge = [];
  }

  const state = {
    visited: new Set(),
    fetchedUrls: new Set(),
    packages: new Map(),
    mergeImports: new Map(),
    discoveredImports: new Map()
  };

  const mergePkgs = new Set(config.merge.map(p => parsePackageSpecifier(p).fullName));

  for (const pkgSpec of config.require) {
    try {
      const parsed = parsePackageSpecifier(pkgSpec);
      await crawlPackage(config, parsed, state, mergePkgs);
    } catch (err) {
      console.error(`Error processing ${pkgSpec}: ${err.message}`);
      process.exit(1);
    }
  }

  for (const pkgSpec of config.merge) {
    if (config.require.includes(pkgSpec)) continue;
    try {
      const parsed = parsePackageSpecifier(pkgSpec);
      await crawlPackage(config, parsed, state, mergePkgs);
    } catch (err) {
      console.error(`Error processing ${pkgSpec}: ${err.message}`);
      process.exit(1);
    }
  }

  emitVersionWarnings(state, mergePkgs);

  const importMap = generateImportMap(config, state);
  console.log(JSON.stringify(importMap, null, 2));
}

function emitVersionWarnings(state, mergePkgs) {
  const warnings = [];

  for (const [pkgName, versions] of state.discoveredImports) {
    if (mergePkgs.has(pkgName)) continue;
    if (versions.size <= 1) continue;

    const versionList = [...versions.entries()].map(([ver, sources]) => {
      const sourceList = [...sources].sort();
      return `    ${ver}:\n      imported by: ${sourceList.join(', ')}`;
    });

    warnings.push(`Warning: Multiple versions of "${pkgName}" found:\n${versionList.join('\n')}`);
  }

  for (const warning of warnings) {
    console.error(warning);
    if (warnings.indexOf(warning) < warnings.length - 1) {
      console.error('');
    }
  }
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
