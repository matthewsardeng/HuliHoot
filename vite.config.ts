import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { defineConfig } from 'vitest/config';
import { BRAND } from './src/config/brand';

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      includeAssets: [
        'icons/apple-touch-icon.png',
        'icons/badge-96.png',
        'icons/favicon-16.png',
        'icons/favicon-32.png',
        'icons/favicon.svg',
        'icons/icon-192.png',
        'icons/icon-512.png',
        'icons/icon-maskable.png',
        'models/yamnet.tflite',
        'models/audio_wasm_internal.js',
        'models/audio_wasm_internal.wasm',
        'sw-notifications.js',
      ],
      manifest: {
        id: '/',
        name: `${BRAND.name} — Sound Awareness`,
        short_name: BRAND.shortName,
        description: BRAND.description,
        theme_color: BRAND.themeColor,
        background_color: BRAND.backgroundColor,
        display: 'standalone',
        display_override: ['window-controls-overlay', 'standalone'],
        orientation: 'any',
        categories: ['utilities', 'accessibility', 'lifestyle'],
        start_url: '/',
        scope: '/',
        shortcuts: [
          {
            name: 'Start Listening',
            short_name: 'Listen',
            description: 'Start room sound awareness immediately',
            url: '/?action=listen',
            icons: [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
          },
          {
            name: 'Desk Standby',
            short_name: 'Standby',
            description: 'Open full-screen calm desk standby clock',
            url: '/?action=standby',
            icons: [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
          },
          {
            name: 'Pair Device',
            short_name: 'Pair',
            description: 'Link a companion device via QR code or room code',
            url: '/?action=pair',
            icons: [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
          },
        ],
        icons: [
          {
            src: '/icons/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/icons/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/icons/icon-maskable.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        importScripts: ['/sw-notifications.js'],
        maximumFileSizeToCacheInBytes: 10 * 1024 * 1024,
        globPatterns: ['**/*.{js,css,html,ico,png,svg,wasm,tflite}'],
        globIgnores: ['**/audio_wasm_nosimd_internal.*'],
        runtimeCaching: [
          {
            urlPattern: /\/models\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'hoot-offline-models-v1',
              expiration: {
                maxEntries: 10,
                maxAgeSeconds: 60 * 60 * 24 * 365,
              },
            },
          },
        ],
      },
    }),
  ],
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
