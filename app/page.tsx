import TournamentDashboard from "@/components/tournament-dashboard"
import { DialogProvider } from "@/components/dialog"

export default function Page() {
  return <DialogProvider><TournamentDashboard /></DialogProvider>
}
