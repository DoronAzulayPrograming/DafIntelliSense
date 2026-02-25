# Daf IntelliSense Quickstart

## Prerequisites

- Node.js + npm
- VS Code
- PHP available in `PATH`

## Run Locally

1. Install dependencies:

```bash
npm install
```

2. Compile:

```bash
npm run compile
```

3. Press `F5` in VS Code to launch an Extension Development Host.

4. Open a workspace that contains DAF components and create/open a `*.view.php` file.

## What to Verify

- Tag completion after typing `<`.
- Parameter completion after typing space in a DAF opening tag.
- Hover on component names and parameter names.
- Go to Definition (`Ctrl/Cmd+Click`) on component names.
- Unknown uppercase parameter names show diagnostics with quick-fix suggestions.
- Namespaced tags work:
  - `<Components\Alert ... />`
  - `<App\Views\Components\Alert ... />`

## Verify Parameter Sources

Class components:

- Params come from `public` typed uppercase class properties.
- Inherited params are included from parent classes that extend `DafCore\Component`.
- Legacy `@daf-param` is used only if no valid properties are found.

Standalone view components (`*.view.php` without a class):

- Docs/params are read from doc tags in the view file (`@daf-summary`, `@daf-note`, `@daf-param`).

## Configuration

Set in VS Code settings:

- `daf.namespaces`
- `daf.tagNameColor`
- `daf.skipPhars` (to exclude specific PHAR files from indexing)

## Package for Publishing

1. Ensure version in `package.json` is updated.
2. Compile:

```bash
npm run compile
```

3. Package VSIX:

```bash
npx @vscode/vsce package
```

This creates a `.vsix` file you can install locally or publish.

## Publish

```bash
npx @vscode/vsce publish
```

Make sure your publisher is configured and authenticated before publishing.
