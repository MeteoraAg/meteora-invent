import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The AGENTS.md at the root of the repository covers the scaffold too.
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default nextConfig;
