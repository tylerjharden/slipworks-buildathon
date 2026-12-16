import { ServerView } from "@/components/server-view.tsx"

export default async function ServerPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return <ServerView serverId={id} />
}
