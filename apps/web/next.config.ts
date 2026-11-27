import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Self-contained server for the Docker image (copies only traced files).
  output: 'standalone',
  poweredByHeader: false,
  // Do not let `next dev` write its own AGENTS.md into the app; the repository has one.
  agentRules: false,
};

export default nextConfig;
