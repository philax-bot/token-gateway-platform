import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

/* Lexen is a separate review entry, not a theme of the existing app.
   API calls stay same-origin through this proxy so the session cookie works
   exactly like a production deployment, and no extra CORS origin is needed. */
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '');
  const controlPlane = env.VITE_CONTROL_PLANE_PROXY_TARGET || 'http://127.0.0.1:4001';
  const gateway = env.VITE_GATEWAY_PROXY_TARGET || env.VITE_GATEWAY_URL || 'http://127.0.0.1:4000';
  return {
    plugins: [react()],
    server: {
      proxy: {
        '/api': { target: controlPlane, changeOrigin: false },
        '/v1': { target: gateway, changeOrigin: false },
      },
    },
    build: { outDir: 'dist', emptyOutDir: true },
  };
});
