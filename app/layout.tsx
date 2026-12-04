import { Analytics } from '@vercel/analytics/next'
import type { Metadata, Viewport } from 'next'
import './globals.css'

export const metadata: Metadata = {
  title: 'Cricket Tournament',
  description: 'Follow live matches, tournament standings, fixtures, and player stats.',
  generator: 'v0.app',
  icons: {
    icon: [{ url: '/cricket-ball.svg', type: 'image/svg+xml' }],
    apple: '/cricket-ball-apple.png',
  },
}

export const viewport: Viewport = {
  colorScheme: 'light',
  themeColor: '#f5f7fa',
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <html lang="en">
      <body className="antialiased">
        {children}
        {process.env.NODE_ENV === 'production' && <Analytics />}
      </body>
    </html>
  )
}
