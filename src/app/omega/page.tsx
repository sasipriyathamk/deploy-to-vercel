import { redirect } from "next/navigation";
// Omega Score is now the home page; keep old /omega links working.
export default function Page() {
  redirect("/");
}
