# import-map-merge

A CLI utility that generates import maps for jsDelivr `+esm` packages with support for merging multiple package versions into a single unified version.

## Usage

```bash
node generate-import-map.mjs ./config.json
```

## Config Format

Create a JSON config file with the following structure:

```json
{
  "require": ["react", "react-dom", "@radix-ui/react-slot"],
  "merge": ["react", "react-dom"]
}
```

- **`require`**: Array of package specifiers to include in the import map. Each specifier can optionally include a version (e.g., `react@18`).
- **`merge`**: Array of packages whose transitive dependencies should be unified to the newest version discovered during crawling. Override entries are emitted for all discovered versions of packages in `merge`.

### Package Specifier Formats

The tool supports various package specifier formats:

- `react` - unpinned package
- `react@18` - pinned to major version
- `react@18.2.0` - fully pinned version
- `@scope/pkg` - scoped package, unpinned
- `@scope/pkg@1.2.3` - scoped package with version

## How Merging Works

When you list a package in `merge`, the tool will:

1. **Crawl the entire dependency graph** starting from all packages in `require` and `merge`
2. **Collect all versions** of each package discovered during crawling
3. **Select the newest version** using semver comparison
4. **Generate URL prefix remappings** that redirect all older versions to the newest version

### Example

If during crawling, the tool discovers:
- `react@18.2.0` (direct dependency)
- `react@18.3.1` (transitive from `react-dom`)
- `react@17.0.2` (transitive from an older dependency)

It will generate:

```json
{
  "imports": {
    "react": "https://cdn.jsdelivr.net/npm/react@18.3.1/+esm",
    "https://cdn.jsdelivr.net/npm/react@18.2.0/": "https://cdn.jsdelivr.net/npm/react@18.3.1/+esm",
    "https://cdn.jsdelivr.net/npm/react@17.0.2/": "https://cdn.jsdelivr.net/npm/react@18.3.1/+esm"
  }
}
```

This ensures that:
- Direct imports of `react` resolve to `18.3.1`
- Transitive imports from `+esm` URLs like `react@18.2.0/jsx-runtime/+esm` are automatically redirected to `18.3.1`

## Version Conflict Warnings

If a package (not in `merge`) is imported with different versions during crawling, a warning is emitted:

```
Warning: Multiple versions of "react" found:
    18.3.1:
      imported by: react-dom@18, scheduler@0.27.0
    19.2.4:
      imported by: react-dom@19.2.4
```

This helps identify packages that might benefit from being added to `merge`.

## Example Config

```json
{
  "require": [
    "react@18",
    "react-dom@18",
    "@radix-ui/react-slot@1.0.0"
  ],
  "merge": [
    "react",
    "react-dom"
  ]
}
```

## Output Format

The tool outputs a standard [import map](https://developer.mozilla.org/en-US/docs/Web/HTML/Element/script/type/importmap) JSON to stdout:

```json
{
  "imports": {
    "@radix-ui/react-slot": "https://cdn.jsdelivr.net/npm/@radix-ui/react-slot@1.0.0/+esm",
    "https://cdn.jsdelivr.net/npm/react@17.0.2/": "https://cdn.jsdelivr.net/npm/react@18.3.1/+esm",
    "https://cdn.jsdelivr.net/npm/react@18.2.0/": "https://cdn.jsdelivr.net/npm/react@18.3.1/+esm",
    "https://cdn.jsdelivr.net/npm/react-dom@17.0.2/": "https://cdn.jsdelivr.net/npm/react-dom@18.3.1/+esm",
    "https://cdn.jsdelivr.net/npm/react-dom@18.2.0/": "https://cdn.jsdelivr.net/npm/react-dom@18.3.1/+esm",
    "react": "https://cdn.jsdelivr.net/npm/react@18.3.1/+esm",
    "react-dom": "https://cdn.jsdelivr.net/npm/react-dom@18.3.1/+esm"
  }
}
```

## Testing

Run the self-check to verify parsing, semver comparison, URL normalization, and merge logic:

```bash
node test-self-check.mjs
```

## Requirements

- Node.js 18+ (uses built-in `fetch` and ES modules)
- No third-party dependencies

## How It Works

1. **Config Parsing**: Reads the JSON config and parses package specifiers
2. **Dependency Crawling**: Fetches `+esm` endpoints from jsDelivr, follows redirects to get exact versions
3. **Import Extraction**: Uses RegExp to find `import` and `export from` statements
4. **Recursive Crawling**: Processes transitive dependencies with cycle detection
5. **Semver Comparison**: Internal implementation for version comparison
6. **Import Map Generation**: Creates bare-specifier entries and URL prefix remappings for merged packages
