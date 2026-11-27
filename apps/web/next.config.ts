import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Self-contained server for the Docker image (copies only traced files).
  output: 'standalone',
  poweredByHeader: false,
};

export default nextConfig;
