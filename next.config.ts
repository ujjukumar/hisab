import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // AGENTS.md is written by hand; Next must not overwrite it with generated rules.
  agentRules: false,
  // Restore from backup uploads the whole .db file through a server action (1 MB by default).
  experimental: {
    agentUpgrade: 'security',
    serverActions: { bodySizeLimit: '200mb' },
  },
};

export default nextConfig;
