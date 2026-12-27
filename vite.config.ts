import { defineConfig } from 'vite'

export default defineConfig({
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
        manualChunks: {
          markdown: ['react-markdown', 'remark-gfm'],
          rust: ['highlight.js/lib/core', 'highlight.js/lib/languages/rust'],
        },
      },
    },
  },
})
