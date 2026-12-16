import { build, context } from 'esbuild';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const distDir = new URL('./dist/', import.meta.url);
const uiPath = new URL('./src/ui.html', import.meta.url);
const cssPath = new URL('./src/ui.css', import.meta.url);
const markdownPath = new URL('./src/ui-markdown.js', import.meta.url);
const appPath = new URL('./src/ui-app.js', import.meta.url);
const fixturesPath = new URL('./src/ui-fixtures.js', import.meta.url);
const connectPath = new URL('./src/ui-connect.js', import.meta.url);
const hmacPath = new URL('./src/bridge-hmac.js', import.meta.url);
const codePath = new URL('./src/code.ts', import.meta.url);
const manifestPath = new URL('./manifest.json', import.meta.url);
const packagePath = new URL('./package.json', import.meta.url);
const serverPackagePath = new URL('../server/package.json', import.meta.url);

await mkdir(distDir, {recursive: true});

async function loadHtml() {
  const [html, css, markdown, app, fixtures, connect, hmacSourceRaw, serverPkgRaw] = await Promise.all([
    readFile(uiPath, 'utf8'),
    readFile(cssPath, 'utf8'),
    readFile(markdownPath, 'utf8'),
    readFile(appPath, 'utf8'),
    readFile(fixturesPath, 'utf8'),
    readFile(connectPath, 'utf8'),
    readFile(hmacPath, 'utf8'),
    readFile(serverPackagePath, 'utf8').catch(() => readFile(packagePath, 'utf8'))
  ]);
  if (!html.includes('/*__UI_CSS__*/')) throw new Error('ui.html is missing the UI CSS marker');
  if (!html.includes('/*__UI_JS__*/')) throw new Error('ui.html is missing the UI JS marker');
  if (!html.includes('/*__BRIDGE_HMAC__*/')) throw new Error('ui.html is missing the bridge HMAC marker');
  const hmacSource = hmacSourceRaw.replace(/^export function /m, 'function ');
  const script = [markdown, app, fixtures, connect].join('\n');
  return html
    .replace('/*__UI_CSS__*/', css)
    .replace('/*__BRIDGE_HMAC__*/', hmacSource)
    .replace('/*__UI_JS__*/', script)
    .replaceAll('__PHOLLY_VERSION__', JSON.parse(serverPkgRaw).version);
}

function warnIfUnstamped(html) {
  if (html.includes('__PHOLLY_TOKEN__')) {
    console.warn('pholly-figma-plugin: dist still has __PHOLLY_TOKEN__. Run setup and import pholly-figma-plugin/manifest.json.');
  }
}

const uiPlugin = {
  name: 'pholly-ui-html',
  setup(build) {
    build.onResolve({filter: /^virtual:ui-html$/}, () => ({
      path: fileURLToPath(uiPath),
      namespace: 'pholly-ui-html'
    }));
    build.onLoad({filter: /.*/, namespace: 'pholly-ui-html'}, async () => {
      let html;
      try {
        html = await loadHtml();
      } catch (error) {
        return {errors: [{text: error instanceof Error ? error.message : String(error)}]};
      }
      await writeFile(new URL('ui.html', distDir), html);
      warnIfUnstamped(html);
      return {
        contents: `export default ${JSON.stringify(html)};\n`,
        loader: 'js',
        watchFiles: [
          fileURLToPath(uiPath),
          fileURLToPath(cssPath),
          fileURLToPath(markdownPath),
          fileURLToPath(appPath),
          fileURLToPath(fixturesPath),
          fileURLToPath(connectPath),
          fileURLToPath(hmacPath)
        ]
      };
    });
  }
};

const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
await writeFile(new URL('manifest.json', distDir), JSON.stringify({...manifest, main: 'code.js', ui: 'ui.html'}, null, 2));

const options = {
  entryPoints: [fileURLToPath(codePath)],
  bundle: true,
  outfile: fileURLToPath(new URL('code.js', distDir)),
  plugins: [uiPlugin],
  target: 'es2020',
  logLevel: 'info'
};

if (process.argv.includes('--watch')) {
  const ctx = await context(options);
  await ctx.watch();
  console.log('Watching Figma plugin…');
} else {
  await build(options);
}
