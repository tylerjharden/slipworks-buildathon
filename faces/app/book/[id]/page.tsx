import { Book } from "@/components/book.tsx"

export default async function BookPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return <Book bookingId={id} />
}
