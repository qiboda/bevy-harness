import { createRequire } from 'node:module'
import { defineConfig } from 'vite'

export default defineConfig({
  resolve: {
    // Markdown also runs in a Worker. Select the package's DOM-free entity decoder.
    alias: {
      'decode-named-character-reference': createRequire(import.meta.url).resolve(
        'decode-named-character-reference',
      ),
    },
  },
  // Scan lazy previews too. A newly discovered parser can otherwise reload a live session.
  optimizeDeps: {
    entries: ['index.html', 'src/CodeView.tsx', 'src/codeLanguage.ts'],
    include: ['@dagrejs/dagre', 'remark-parse', 'unified', 'mdast-util-to-string', 'unist-util-visit'],
  },
  server: {
    // On Windows the linker locks executables while Vite is serving the WebView.
    watch: {
      ignored: [
        '**/target/**',
        '**/.test/**',
        '**/src-tauri/gen/**',
        '**/engines/**',
        '**/.bevy-harness/**',
      ],
    },
    fs: {
      deny: [
        '.env',
        '.env.*',
        '*.{crt,pem}',
        '**/.git/**',
        '**/.test/**',
        '**/target/**',
        '**/engines/**',
        '**/.bevy-harness/**',
      ],
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (/\/node_modules\/(react-markdown|remark-gfm)\//.test(id)) return 'markdown'
          if (id.includes('/node_modules/zod/')) return 'zod'
          // Keep Three's core and WebGL renderer in separate lazy chunks.
          if (id.endsWith('/three/build/three.core.js')) return 'three-core'
        },
      },
    },
  },
})
