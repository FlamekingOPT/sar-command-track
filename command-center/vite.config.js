import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { execSync } from 'node:child_process';

// Commit the build was made from — zone notes (test version) record it so a
// note can be matched to the generator code that produced the zones.
function buildSha() {
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || 'unknown';
  } catch {
    return 'unknown';
  }
}

export default defineConfig({
  plugins: [react()],
  define: { 'import.meta.env.VITE_BUILD_SHA': JSON.stringify(buildSha()) },
  test: { environment: 'node' },
});
