"use client"

import Link from "next/link"
import { usePathname, useRouter } from "next/navigation"
import { useEffect, useRef, useState, type ReactNode } from "react"
import { Mark } from "./mark.tsx"

const LINKS = [
  { href: "/", label: "Catalog" },
  { href: "/concierge", label: "Concierge" },
  { href: "/servers", label: "Servers" },
  { href: "/account", label: "Account" },
]

export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname()
  const router = useRouter()
  const dialog = useRef<HTMLDialogElement>(null)
  const [open, setOpen] = useState(false)
  const face = path.startsWith("/stage") ? "STAGE" : "YARD"

  useEffect(() => {
    let gone = false
    void fetch("/api/session", { method: "POST" }).then(() => {
      if (gone) return
      document.documentElement.dataset.session = "ready"
      router.refresh()
    })
    return () => {
      gone = true
    }
  }, [router])

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target
      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
      ) {
        return
      }
      event.preventDefault()
      dialog.current?.showModal()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  function current(href: string): boolean {
    if (href === "/") return path === "/"
    return path === href || path.startsWith(`${href}/`)
  }

  return (
    <>
      <header className="bar">
        <Link className="lockup" href={face === "STAGE" ? "/stage" : "/"}>
          <Mark />
          <span className="wm">Slipworks</span>
          <span className="face">{face}</span>
        </Link>
        <nav className={open ? "nav open" : "nav"} aria-label="Yard">
          {LINKS.map((link) => (
            <Link key={link.href} className={current(link.href) ? "on" : ""} href={link.href} onClick={() => setOpen(false)}>
              {link.label}
            </Link>
          ))}
        </nav>
        <div className="grow" />
        <button className="btn out sm ask-search" type="button" onClick={() => dialog.current?.showModal()}>
          Ask the yard <span className="kbd">/</span>
        </button>
        <button className="btn out sm menu-btn" type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
          Menu
        </button>
        <Link className="av" href="/account" aria-label="Account">
          YO
        </Link>
      </header>
      <dialog className="palette" ref={dialog} aria-label="Ask the yard">
        <form method="dialog">
          {LINKS.map((link) => (
            <Link key={link.href} href={link.href} onClick={() => dialog.current?.close()}>
              {link.label}
            </Link>
          ))}
          <Link href="/stage" onClick={() => dialog.current?.close()}>
            Stage
          </Link>
          <Link href="/runs/example" onClick={() => dialog.current?.close()}>
            Example timing
          </Link>
          <button className="link" type="submit">
            Close
          </button>
        </form>
      </dialog>
      <main id="content">{children}</main>
    </>
  )
}
