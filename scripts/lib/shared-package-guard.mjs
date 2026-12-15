// The no-runtime-deps guard of the packages the Local Controller installs
// from GitHub Packages (@evtivity/ocpp-protocol, @evtivity/load-rules). A
// published package may carry no unpublished EVtivity code, so each package's
// no-runtime-deps.test.ts checks three things through these functions:
//
// 1. The manifest: every runtime dependency (dependencies, peer and optional
//    dependencies) is on the package's allow list, and none is an EVtivity
//    package.
// 2. The sources: every import, export-from, dynamic import and require in a
//    non-test source file is relative, an allowed dependency (or its
//    subpath) or an allowed node: builtin. Read with the TypeScript parser,
//    so comments and strings never count.
// 3. The bundle: esbuild bundles every export entry of the package with only
//    the allowed dependencies external; every input file must lie inside the
//    package's src folder. This catches what a specifier check alone misses
//    (a relative path that climbs out of the package, a symlink).

import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import * as esbuild from 'esbuild';
import ts from 'typescript';

/** Every non-test .ts file under `<pkgDir>/src`, as absolute paths. */
export function sourceFiles(pkgDir) {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) {
        if (name === '__tests__' || name === '__integration__' || name === 'node_modules') continue;
        walk(full);
      } else if (name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.endsWith('.d.ts')) {
        out.push(full);
      }
    }
  };
  walk(path.join(pkgDir, 'src'));
  return out.sort();
}

/** The module specifiers a source text imports, exports from, imports dynamically or requires. */
export function moduleSpecifiers(fileName, text) {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const out = [];
  const visit = (node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier != null &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      out.push(node.moduleSpecifier.text);
    } else if (ts.isImportEqualsDeclaration(node)) {
      const ref = node.moduleReference;
      if (ts.isExternalModuleReference(ref) && ts.isStringLiteral(ref.expression)) {
        out.push(ref.expression.text);
      }
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const isImport = callee.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(callee) && callee.text === 'require';
      if (isImport || isRequire) {
        const arg = node.arguments[0];
        out.push(arg != null && ts.isStringLiteralLike(arg) ? arg.text : '<non-literal>');
      }
    } else if (ts.isImportTypeNode(node)) {
      const arg = node.argument;
      if (ts.isLiteralTypeNode(arg) && ts.isStringLiteral(arg.literal)) out.push(arg.literal.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

function allowedSpecifier(specifier, allowedDeps, allowedNode) {
  if (specifier.startsWith('./') || specifier.startsWith('../')) return true;
  if (specifier.startsWith('node:')) return allowedNode.includes(specifier);
  if (specifier.startsWith('@evtivity/')) return false;
  return allowedDeps.some((dep) => specifier === dep || specifier.startsWith(`${dep}/`));
}

/**
 * The manifest and source violations of one package, as readable lines.
 * `allowedDeps` lists the npm packages it may depend on at runtime,
 * `allowedNode` the node: builtins it may import.
 */
export function sharedPackageViolations(pkgDir, { allowedDeps, allowedNode }) {
  const violations = [];
  const manifest = JSON.parse(readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
  for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
    for (const dep of Object.keys(manifest[field] ?? {})) {
      if (dep.startsWith('@evtivity/') || !allowedDeps.includes(dep)) {
        violations.push(`package.json ${field}: ${dep}`);
      }
    }
  }
  for (const file of sourceFiles(pkgDir)) {
    const rel = path.relative(pkgDir, file);
    for (const specifier of moduleSpecifiers(file, readFileSync(file, 'utf8'))) {
      if (specifier.startsWith('./') || specifier.startsWith('../')) {
        const target = path.resolve(path.dirname(file), specifier);
        if (!target.startsWith(path.join(pkgDir, 'src') + path.sep)) {
          violations.push(`${rel}: ${specifier} (outside the package)`);
        }
        continue;
      }
      if (!allowedSpecifier(specifier, allowedDeps, allowedNode)) {
        violations.push(`${rel}: ${specifier}`);
      }
    }
  }
  return violations;
}

/** The source file of every `exports` entry (wildcard entries expand to the files they match). */
export function exportEntries(pkgDir) {
  const manifest = JSON.parse(readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
  const entries = [];
  for (const target of Object.values(manifest.exports ?? {})) {
    const file = typeof target === 'string' ? target : target.import;
    if (typeof file !== 'string') continue;
    if (!file.includes('*')) {
      entries.push(path.resolve(pkgDir, file));
      continue;
    }
    const [prefix, suffix] = file.split('*');
    const base = path.resolve(pkgDir, prefix);
    const walk = (dir) => {
      for (const name of readdirSync(dir)) {
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (full.endsWith(suffix) && !full.endsWith('.test.ts')) entries.push(full);
      }
    };
    walk(base);
  }
  return entries.sort();
}

/** Bundle inputs of every export entry that lie outside `<pkgDir>/src` (allowed dependencies stay external). */
export async function bundleInputsOutside(pkgDir, { allowedDeps, allowedNode }) {
  const result = await esbuild.build({
    entryPoints: exportEntries(pkgDir),
    bundle: true,
    platform: 'neutral',
    format: 'esm',
    target: 'es2022',
    outdir: path.join(pkgDir, '.bundle-check'),
    write: false,
    metafile: true,
    external: [...allowedDeps, ...allowedDeps.map((dep) => `${dep}/*`), ...allowedNode],
    logLevel: 'silent',
  });
  const srcDir = path.join(realpathSync(pkgDir), 'src') + path.sep;
  const cwd = process.cwd();
  return Object.keys(result.metafile.inputs)
    .map((input) => realpathSync(path.resolve(cwd, input)))
    .filter((input) => !input.startsWith(srcDir));
}

export const GITHUB_PACKAGES_REGISTRY = 'https://npm.pkg.github.com';

/**
 * What keeps a shared package from going to GitHub Packages, as readable
 * lines: scope, visibility, registry, license, repository, files, version and
 * dependencies. GitHub Packages takes scoped packages only, under the scope of
 * the organization that owns the repository.
 */
export function publishManifestViolations(pkgDir, rootVersion) {
  const m = JSON.parse(readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
  const out = [];
  if (typeof m.name !== 'string' || !/^@evtivity\/[a-z0-9-]+$/.test(m.name)) {
    out.push(`name ${String(m.name)} is not a lowercase @evtivity package`);
  }
  if (m.private !== false) out.push('private must be false');
  if (m.publishConfig?.registry !== GITHUB_PACKAGES_REGISTRY) {
    out.push(`publishConfig.registry must be ${GITHUB_PACKAGES_REGISTRY}`);
  }
  if (m.license !== 'BUSL-1.1') out.push('license must be BUSL-1.1');
  if (m.repository?.url !== 'git+https://github.com/EVtivity/evtivity-csms.git') {
    out.push('repository.url must name the public CSMS repository');
  }
  if (JSON.stringify(m.files) !== JSON.stringify(['dist'])) out.push('files must be ["dist"]');
  if (m.version !== rootVersion) out.push(`version ${String(m.version)} is not ${rootVersion}`);
  for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
    for (const dep of Object.keys(m[field] ?? {})) {
      if (dep.startsWith('@evtivity/')) out.push(`${field} names the unpublished ${dep}`);
    }
  }
  return out;
}

/** A source export target (`./src/x.ts`, `./src/dir/*.ts`) as its compiled files. */
function compiledTarget(target) {
  const file = typeof target === 'string' ? target : target.import;
  const base = file.replace(/^\.\/src\//, './dist/').replace(/\.ts$/, '');
  return { types: `${base}.d.ts`, import: `${base}.js` };
}

/** The manifest a staged package is published with: exports on dist, no scripts or dev tools. */
export function stagedManifest(source, version) {
  return {
    name: source.name,
    version,
    description: source.description,
    license: source.license,
    repository: source.repository,
    publishConfig: source.publishConfig,
    type: 'module',
    files: source.files,
    engines: { node: '>=24' },
    exports: Object.fromEntries(
      Object.entries(source.exports).map(([key, target]) => [key, compiledTarget(target)]),
    ),
    ...(source.dependencies == null ? {} : { dependencies: source.dependencies }),
  };
}

/**
 * The files outside dist every published package carries at its root: the
 * manifest, the README GitHub Packages shows on the package page, and the license.
 */
export const REQUIRED_PACKAGE_FILES = ['package.json', 'README.md', 'LICENSE.md'];

/** The required root files missing from a packed file list (`npm pack --dry-run --json` paths). */
export function missingPackageFiles(files) {
  return REQUIRED_PACKAGE_FILES.filter((file) => !files.includes(file));
}

/** The npm dist-tag of a CSMS version: `latest` for a stable release, `beta` for `X.Y.Z-beta.N`. */
export function publishTag(version) {
  const m = /^\d+\.\d+\.\d+(?:-(beta)\.\d+)?$/.exec(version);
  if (m == null) throw new Error(`${version} is not a CSMS release version`);
  return m[1] ?? 'latest';
}

// Options and values TypeScript 7.0 turns into hard errors (the 6.0
// deprecations), checked case-insensitively.
const TS7_REMOVED = {
  target: ['es3', 'es5'],
  module: ['amd', 'umd', 'system', 'systemjs', 'none'],
  moduleResolution: ['node', 'node10', 'classic'],
  esModuleInterop: [false],
  allowSyntheticDefaultImports: [false],
  alwaysStrict: [false],
};
const TS7_REMOVED_OPTIONS = [
  'downlevelIteration',
  'baseUrl',
  'ignoreDeprecations',
  'outFile',
  'out',
];

/** The tsconfig files a config extends, itself first. */
function configChain(configPath) {
  const chain = [];
  let current = configPath;
  while (current != null) {
    const config = ts.readConfigFile(current, ts.sys.readFile).config ?? {};
    chain.push({ path: current, config });
    const ext = config.extends;
    current = typeof ext === 'string' ? path.resolve(path.dirname(current), ext) : undefined;
  }
  return chain;
}

/**
 * What TypeScript 7.0 would refuse in a package: removed compiler options or
 * values in its tsconfig files (and every config they extend), `module`
 * namespace declarations and `assert` import attributes in its sources.
 */
export function ts7Violations(pkgDir, configNames = ['tsconfig.json', 'tsconfig.publish.json']) {
  const out = [];
  const seen = new Set();
  for (const name of configNames) {
    const file = path.join(pkgDir, name);
    try {
      statSync(file);
    } catch {
      // fail-open: a package without this config has nothing to check in it
      continue;
    }
    for (const { path: configPath, config } of configChain(file)) {
      if (seen.has(configPath)) continue;
      seen.add(configPath);
      const options = config.compilerOptions ?? {};
      const rel = path.relative(pkgDir, configPath);
      for (const option of TS7_REMOVED_OPTIONS) {
        if (option in options) out.push(`${rel}: ${option}`);
      }
      for (const [option, values] of Object.entries(TS7_REMOVED)) {
        const value = options[option];
        const v = typeof value === 'string' ? value.toLowerCase() : value;
        if (value !== undefined && values.includes(v))
          out.push(`${rel}: ${option} ${String(value)}`);
      }
    }
  }
  for (const file of sourceFiles(pkgDir)) {
    const rel = path.relative(pkgDir, file);
    const text = readFileSync(file, 'utf8');
    if (/^\s*\/\/\/\s*<reference\s+no-default-lib/m.test(text))
      out.push(`${rel}: no-default-lib reference`);
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const visit = (node) => {
      if (
        ts.isModuleDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        (node.flags & (ts.NodeFlags.Namespace | ts.NodeFlags.GlobalAugmentation)) === 0
      ) {
        out.push(`${rel}: module ${node.name.text} (use namespace)`);
      }
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.attributes?.token === ts.SyntaxKind.AssertKeyword
      ) {
        out.push(`${rel}: import assert (use with)`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return out;
}
