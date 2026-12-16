import type { Metadata } from "next"
import type { ReactNode } from "react"
import { Barlow_Condensed, IBM_Plex_Mono, IBM_Plex_Sans } from "next/font/google"
import { Toaster } from "sonner"
import { Shell } from "@/components/shell.tsx"
import "./globals.css"

const display = Barlow_Condensed({ subsets: ["latin"], weight: "600", variable: "--font-barlow-condensed" })
const sans = IBM_Plex_Sans({ subsets: ["latin"], weight: ["400", "500", "600"], variable: "--font-plex-sans" })
const mono = IBM_Plex_Mono({ subsets: ["latin"], weight: ["400", "500"], variable: "--font-plex-mono" })

export const metadata: Metadata = {
  title: "Slipworks",
  description: "Ask for a server, get a quote, pay, and join.",
}

export const dynamic = "force-dynamic"

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${sans.variable} ${mono.variable}`}>
      <body>
        <a className="skip" href="#content">
          Skip to content
        </a>
        <Shell>{children}</Shell>
        <Toaster
          theme="dark"
          toastOptions={{
            style: { background: "#1A232C", color: "#E8E4DC", border: "1px solid #2A3540" },
          }}
        />
      </body>
    </html>
  )
}
