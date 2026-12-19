import { redirect } from 'next/navigation'

// Formulas moved to Settings; keep old links working
export default function Page() {
  redirect('/settings')
}
