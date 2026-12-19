import { AssistantChat } from './AssistantChat'

export default async function Page({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const { date } = await searchParams
  return <AssistantChat initialDate={date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null} />
}
