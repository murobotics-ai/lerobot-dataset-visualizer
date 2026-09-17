import type { NextConfig } from "next";
import packageJson from "./package.json";

const nextConfig: NextConfig = {
  typescript: {
    ignoreBuildErrors: true,
  },
  eslint: {
    ignoreDuringBuilds: true,
  },
  transpilePackages: ["three"],
  // Avoid the 200-800ms cold-start cost of barrel-file imports.
  // react-icons re-exports thousands of icon components from /fa, etc.;
  // recharts and @huggingface/hub also have wide entry surfaces.
  experimental: {
    optimizePackageImports: ["react-icons", "recharts", "@huggingface/hub"],
  },
  // versionUtils.ts reads process.env.DATASET_URL, but the viewer fetches from
  // the browser (episode-viewer.tsx is "use client"), where Next only exposes
  // NEXT_PUBLIC_* by default. Forwarding it here makes the documented
  // DATASET_URL work client-side too.
  env: { DATASET_URL: process.env.DATASET_URL ?? "" },
  generateBuildId: () => packageJson.version,
};

export default nextConfig;
