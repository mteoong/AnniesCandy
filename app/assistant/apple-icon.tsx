import { ImageResponse } from 'next/og'

export const size = { width: 180, height: 180 }
export const contentType = 'image/png'

// Home-screen icon: a truck on the app's blue
export default function AppleIcon() {
  return new ImageResponse(
    (
      <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#166ee1' }}>
        <svg width="116" height="116" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 6h11v9H3z" />
          <path d="M14 9h4l3 3v3h-7z" />
          <circle cx="7" cy="17" r="2" fill="#166ee1" />
          <circle cx="17" cy="17" r="2" fill="#166ee1" />
        </svg>
      </div>
    ),
    size,
  )
}
