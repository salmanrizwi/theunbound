import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
      'html2canvas': 'html2canvas-pro',
    },
    dedupe: [
      'react',
      'react-dom',
      'react/jsx-runtime',
      'react/jsx-dev-runtime',
      'scheduler',
    ],
  },
  server: {
    port: 3000,
    host: '0.0.0.0',
    hmr: false,
  },
  optimizeDeps: {
    holdUntilCrawlEnd: true,
    include: [
      'react',
      'react-dom',
      'react-dom/client',
      'react/jsx-runtime',
      'react/jsx-dev-runtime',
      'scheduler',
      'lucide-react',
      'firebase/app',
      'firebase/auth',
      'firebase/firestore',
      'firebase/storage',
      'motion',
      'motion/react',
      'html2canvas-pro',
      'jspdf',
      'xlsx'
    ],
  },
  preview: {
    port: 3000,
    host: '0.0.0.0',
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    reportCompressedSize: false,
    minify: 'esbuild' as const,
    target: ['es2020', 'chrome87', 'edge88', 'firefox78', 'safari14'],
    chunkSizeWarningLimit: 2500,
    rollupOptions: {
      maxParallelFileOps: 4,
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('react-dom') || id.includes('/react/') || id.includes('scheduler')) {
              return 'vendor-react';
            }
            if (id.includes('@firebase/storage') || id.includes('firebase/storage')) {
              return 'vendor-firebase-storage';
            }
            if (id.includes('firebase') || id.includes('@firebase')) {
              return 'vendor-firebase';
            }
            if (id.includes('/xlsx/')) {
              return 'vendor-xlsx';
            }
            if (id.includes('lucide-react')) {
              return 'vendor-icons';
            }
            if (
              id.includes('/motion/') ||
              id.includes('motion-dom') ||
              id.includes('motion-utils') ||
              id.includes('framer-motion')
            ) {
              return 'vendor-motion';
            }
            return undefined;
          }
          if (
            /[/\\]src[/\\]services[/\\](pricingEngine|surchargeEngine|promotionEngine)\.ts$/.test(id)
          ) {
            return 'pricing-engines';
          }
          if (
            /[/\\]src[/\\]services[/\\](bookingManualDiscountEngine|bookingOperationsSyncService|bookingStatusEngine|supplierAllocationEngine)\.ts$/.test(
              id
            )
          ) {
            return 'booking-ops-engines';
          }
          if (
            /[/\\]src[/\\]services[/\\](crmOperationsEngine|seoEngine|cashbackEngine)\.ts$/.test(
              id
            )
          ) {
            return 'crm-seo-engines';
          }
          return undefined;
        }
      }
    }
  },
});

