const nextConfig = { async rewrites() { return [{ source: '/api/:path*', destination: `${process.env.API_URL || 'http://127.0.0.1:3000'}/:path*` }]; } };
export default nextConfig;
