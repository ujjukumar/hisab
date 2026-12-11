import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // AGENTS.md is written by hand; Next must not overwrite it with generated rules.
  agentRules: false,
  // Restore from backup uploads a .db through a server action; the action itself rejects files over 25 MB.
  experimental: {
    agentUpgrade: 'security',
    serverActions: { bodySizeLimit: '30mb' },
  },
};

export default nextConfig;
