import type { Metadata, Viewport } from 'next'

export const metadata: Metadata = {
  title: 'Deliveries',
  description: "Annie's Candy delivery assistant",
  manifest: '/assistant/manifest.webmanifest',
  appleWebApp: { capable: true, title: 'Deliveries', statusBarStyle: 'default' },
}

export const viewport: Viewport = {
  themeColor: '#ffffff',
  viewportFit: 'cover',
  interactiveWidget: 'resizes-content',
}

export default function AssistantLayout({ children }: { children: React.ReactNode }) {
  return children
}
