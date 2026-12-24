import type { NextConfig } from 'next';

const config: NextConfig = {
  turbopack: { root: import.meta.dirname },
  devIndicators: false, // its badge covers the orders table
  allowedDevOrigins: ['127.0.0.1', 'localhost'],
};

export default config;
