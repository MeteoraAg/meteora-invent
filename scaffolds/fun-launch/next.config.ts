import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // The AGENTS.md at the root of the repository covers the scaffold too.
  agentRules: false,
  experimental: { agentUpgrade: false },
  // The browser has to know the bucket, to load token images and metadata from it.
  env: { S3_PUBLIC_URL: process.env.S3_PUBLIC_URL },
};

export default nextConfig;
