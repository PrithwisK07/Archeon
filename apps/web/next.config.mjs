/** @type {import('next').NextConfig} */
const nextConfig = {
  // Loaded from node_modules at run time; bundling it is slow and breaks its file lookups.
  serverExternalPackages: ['typescript'],
  transpilePackages: ['@zero-dollar/compiler', '@zero-dollar/ir-core'],
};

export default nextConfig;
