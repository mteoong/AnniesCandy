// Web app manifest for the phone assistant only (the rest of the site isn't an installable app)
export function GET() {
  return Response.json(
    {
      name: "Annie's Candy Deliveries",
      short_name: 'Deliveries',
      start_url: '/assistant',
      scope: '/assistant',
      display: 'standalone',
      background_color: '#ffffff',
      theme_color: '#ffffff',
      icons: [{ src: '/assistant/apple-icon', sizes: '180x180', type: 'image/png' }],
    },
    { headers: { 'content-type': 'application/manifest+json' } },
  )
}
