import { redirect } from "next/navigation";
export default function Watchlist() {
  redirect("/portfolio?tab=watchlist");
}
