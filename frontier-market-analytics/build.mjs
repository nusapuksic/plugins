import { build } from 'esbuild'

await build({
  entryPoints: ['src/plugin.js'],
  outfile: 'plugin.js',
  bundle: true,
  format: 'esm',
  minify: true,
  legalComments: 'inline',
  external: ['@hermes/plugin-sdk', 'react', 'react/jsx-runtime'],
  banner: { js: '/* KLineChart 9.8.12, Apache-2.0. See LICENSES and NOTICE in this directory. */' }
})
