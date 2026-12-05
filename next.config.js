/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    // ffmpeg-static ships a 77 MB binary the highlight route
    // (app/api/live/highlight) runs to cut clips and the
    // voice-finalize route runs to transcode voice notes. Kept
    // external so webpack never tries to bundle it, and the
    // tracing includes make sure the binary itself lands in
    // those routes' serverless output.
    serverComponentsExternalPackages: ['ffmpeg-static'],
    outputFileTracingIncludes: {
      '/api/live/highlight': ['./node_modules/ffmpeg-static/ffmpeg'],
      '/api/chat/voice-finalize': ['./node_modules/ffmpeg-static/ffmpeg'],
    },
  },
  images: {
    domains: ['zkvxecqvopalhpgiygbu.supabase.co'],
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          {
            key: 'Permissions-Policy',
            value: 'camera=(self), microphone=(self), geolocation=(self)',
          },
        ],
      },
    ]
  },
}

module.exports = nextConfig
