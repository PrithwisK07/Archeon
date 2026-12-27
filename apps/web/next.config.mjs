/** @type {import('next').NextConfig} */
const nextConfig = {
  // Loaded from node_modules at run time; bundling it is slow and breaks its file lookups.
  serverExternalPackages: ['typescript'],
  transpilePackages: ['@zero-dollar/compiler', '@zero-dollar/ir-core'],
  webpack(config, { isServer, webpack }) {
    if (!isServer) {
      // PGlite, which checks SQL in the browser, names Node modules that it only uses in Node.
      config.plugins.push(
        new webpack.NormalModuleReplacementPlugin(/^node:/, (resource) => {
          resource.request = resource.request.slice('node:'.length);
        })
      );
      config.resolve.fallback = { ...config.resolve.fallback, fs: false, module: false, path: false, url: false, crypto: false, util: false, zlib: false };
    }
    return config;
  },
};

export default nextConfig;
